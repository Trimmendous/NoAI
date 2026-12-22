use crate::adapters::{RunEvent, RunRequest};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

pub const RESET_GRACE_SECONDS: u64 = 60;

pub fn after_reset(reset: u64) -> u64 {
    reset.saturating_add(RESET_GRACE_SECONDS)
}

pub const MAX_ATTEMPTS: u32 = 8;
pub const MAX_AGE_SECONDS: u64 = 7 * 24 * 60 * 60;

pub fn now_epoch() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeJob {
    pub id: String,
    pub run_id: String,
    pub conversation_id: String,
    pub harness: String,
    pub model: Option<String>,
    pub project_path: String,
    #[serde(default)]
    pub dangerously_bypass_permissions: bool,
    #[serde(default)]
    pub permissions: Option<crate::adapters::JobPermissions>,
    pub status: String,
    pub reason: String,
    pub retry_at: Option<u64>,
    pub attempts: u32,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub events: Vec<ResumeLogEvent>,
    #[serde(default)]
    pub events_truncated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeLogEvent {
    pub event_id: u64,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<serde_json::Value>,
    pub at: u64,
}

impl ResumeLogEvent {
    fn from_event(event_id: u64, event: &RunEvent) -> Self {
        Self {
            event_id,
            kind: event.kind.into(),
            text: event.text.clone(),
            resume_id: event.resume_id.clone(),
            retry_at: event.retry_at,
            usage: event.usage.clone(),
            at: now_epoch(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredJob {
    #[serde(flatten)]
    public: ResumeJob,
    request: RunRequest,
    account_fingerprint: String,
    activity_seen: bool,
    #[serde(default)]
    awaiting_launch: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    interrupted_by: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Journal {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    queued_chats: Vec<crate::scheduled_tasks::QueuedLaunch>,
    jobs: Vec<StoredJob>,
}

const RETRY_SPACING_SECONDS: u64 = 10;

impl Journal {
    // A wake or daemon restart can put several previously spaced deadlines
    // in the past. Preserve their order and each provider's earliest time.
    fn space_waiting_retries(&mut self, now: u64) {
        let mut waiting: Vec<_> = self
            .jobs
            .iter_mut()
            .filter(|job| job.public.status == "waiting" && job.public.retry_at.is_some())
            .collect();
        waiting.sort_by_key(|job| job.public.retry_at);
        let mut next_slot = std::collections::HashMap::new();
        for job in waiting {
            let earliest = next_slot
                .entry((&job.public.harness, &job.account_fingerprint))
                .or_insert(now);
            let scheduled = job.public.retry_at.unwrap();
            let slot = scheduled.max(*earliest);
            if slot > now && slot != scheduled {
                job.public.retry_at = Some(slot);
                job.public.updated_at = now;
            }
            *earliest = slot.saturating_add(RETRY_SPACING_SECONDS);
        }
    }

    // Leave one scheduler tick between automatic retries for the same agent account.
    fn retry_slot(&self, id: &str, harness: &str, account: &str, earliest: u64) -> u64 {
        let mut occupied: Vec<_> = self
            .jobs
            .iter()
            .filter(|job| {
                job.public.status == "waiting"
                    && job.public.id != id
                    && job.public.harness == harness
                    && job.account_fingerprint == account
            })
            .filter_map(|job| job.public.retry_at)
            .collect();
        occupied.sort_unstable();
        let mut slot = earliest;
        for time in occupied {
            if slot.saturating_add(RETRY_SPACING_SECONDS) <= time {
                break;
            }
            slot = slot.max(time.saturating_add(RETRY_SPACING_SECONDS));
        }
        slot
    }
}

#[derive(Clone)]
pub struct RetryClaim {
    pub job: ResumeJob,
    pub request: RunRequest,
    pub account_fingerprint: String,
}

pub struct WaitingInput<'a> {
    pub request: &'a RunRequest,
    pub resume_id: Option<String>,
    pub activity_seen: bool,
    pub fingerprint: String,
    pub reason: String,
    pub retry_at: u64,
    pub initial_events: &'a [RunEvent],
}

pub struct Scheduler {
    path: PathBuf,
    _lock_file: File,
    journal: Mutex<Journal>,
    background_mode: AtomicBool,
}

impl Scheduler {
    pub fn open_in_dir(dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(dir).map_err(|error| format!("Cannot create app data: {error}"))?;
        crate::platform::restrict_dir(dir)
            .map_err(|error| format!("Cannot protect app data: {error}"))?;
        let lock_file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("resume-jobs.lock"))
            .map_err(|error| format!("Cannot open scheduler lock: {error}"))?;
        // A lock released a moment ago can still be held briefly: a process
        // being started elsewhere shares this file until it finishes starting.
        // So a closed scheduler reopened at once (a quick restart) waits a little.
        let mut tries = 0;
        while lock_file.try_lock().is_err() {
            tries += 1;
            if tries == 20 {
                return Err("Noai is already running or the scheduler lock is unavailable".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        let path = dir.join("resume-jobs.json");
        let mut journal = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<Journal>(&bytes)
                .map_err(|error| format!("Cannot parse resume journal: {error}"))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Journal::default(),
            Err(error) => return Err(format!("Cannot read resume journal: {error}")),
        };
        let now = now_epoch();
        let mut recovered = false;
        let booted = crate::platform::boot_time();
        for job in &mut journal.jobs {
            if job.public.status == "running" {
                if job.awaiting_launch {
                    job.awaiting_launch = false;
                    job.public.status = "waiting".into();
                    job.public.retry_at = Some(now);
                    job.public.attempts = job.public.attempts.saturating_sub(1);
                    job.public.updated_at = now;
                    recovered = true;
                    continue;
                }
                job.public.status = "needs_attention".into();
                job.public.reason = format!(
                    "{} Review before retrying.",
                    crate::scheduled_tasks::interrupted_cause(booted, job.public.updated_at)
                );
                job.public.retry_at = None;
                job.public.updated_at = now;
                recovered = true;
            }
        }
        if recovered {
            save_journal(&path, &journal)?;
        }
        Ok(Self {
            path,
            _lock_file: lock_file,
            journal: Mutex::new(journal),
            background_mode: AtomicBool::new(true),
        })
    }

    pub fn queued_chats(&self) -> Vec<crate::scheduled_tasks::QueuedLaunch> {
        self.journal.lock().unwrap().queued_chats.clone()
    }

    pub fn queue_chat(
        &self,
        request: &RunRequest,
        fingerprint: Option<String>,
    ) -> Result<(), String> {
        self.update(|journal| {
            journal
                .queued_chats
                .push(crate::scheduled_tasks::QueuedLaunch {
                    request: request.clone(),
                    fingerprint,
                });
            Ok(())
        })
    }

    pub fn remove_queued_chat(&self, id: &str) -> Result<(), String> {
        if !self
            .journal
            .lock()
            .unwrap()
            .queued_chats
            .iter()
            .any(|q| q.request.run_id == id)
        {
            return Ok(());
        }
        self.update(|journal| {
            journal.queued_chats.retain(|q| q.request.run_id != id);
            Ok(())
        })
    }

    fn update<T>(
        &self,
        operation: impl FnOnce(&mut Journal) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut current = self.journal.lock().unwrap();
        let mut candidate = current.clone();
        let result = operation(&mut candidate)?;
        save_journal(&self.path, &candidate)?;
        *current = candidate;
        Ok(result)
    }

    pub fn jobs(&self) -> Vec<ResumeJob> {
        self.journal
            .lock()
            .unwrap()
            .jobs
            .iter()
            .map(|job| job.public.clone())
            .collect()
    }

    pub fn job(&self, id: &str) -> Option<ResumeJob> {
        self.journal
            .lock()
            .unwrap()
            .jobs
            .iter()
            .find(|job| job.public.id == id)
            .map(|job| job.public.clone())
    }

    pub fn waiting(&self, input: WaitingInput<'_>) -> Result<ResumeJob, String> {
        let WaitingInput {
            request,
            resume_id,
            activity_seen,
            fingerprint,
            reason,
            retry_at,
            initial_events,
        } = input;
        let now = now_epoch();
        self.update(|journal| {
            let retry_at =
                journal.retry_slot(&request.run_id, &request.harness, &fingerprint, retry_at);
            let existing = journal
                .jobs
                .iter_mut()
                .find(|job| job.public.id == request.run_id);
            if let Some(job) = existing {
                if job.public.status != "running" {
                    return Err("Resume job is no longer running".into());
                }
                if job.public.attempts >= MAX_ATTEMPTS
                    || retry_at > job.public.created_at.saturating_add(MAX_AGE_SECONDS)
                {
                    return Err("Automatic resume limit reached".into());
                }
                if job.account_fingerprint != fingerprint {
                    return Err("Account changed before retry".into());
                }
                job.public.status = "waiting".into();
                job.interrupted_by = None;
                job.public.reason = reason;
                job.public.retry_at = Some(retry_at);
                job.public.updated_at = now;
                job.activity_seen |= activity_seen;
                if let Some(id) = resume_id {
                    job.request.resume_id = Some(id);
                }
                return Ok(job.public.clone());
            }
            if retry_at > now.saturating_add(MAX_AGE_SECONDS) {
                return Err("Reset time is too far away".into());
            }
            let mut saved_request = request.clone();
            if let Some(id) = resume_id {
                saved_request.resume_id = Some(id);
            }
            let public = ResumeJob {
                id: request.run_id.clone(),
                run_id: request.run_id.clone(),
                conversation_id: request.conversation_id.clone(),
                harness: request.harness.clone(),
                model: request.model.clone(),
                project_path: request.project_path.clone(),
                dangerously_bypass_permissions: request.dangerously_bypass_permissions,
                permissions: request.permissions,
                status: "waiting".into(),
                reason,
                retry_at: Some(retry_at),
                attempts: 1,
                created_at: now,
                updated_at: now,
                events: initial_events
                    .iter()
                    .enumerate()
                    .map(|(index, event)| {
                        ResumeLogEvent::from_event(
                            event.event_id.unwrap_or(index as u64 + 1),
                            event,
                        )
                    })
                    .collect(),
                events_truncated: initial_events
                    .first()
                    .and_then(|event| event.event_id)
                    .is_some_and(|id| id > 1),
            };
            journal.jobs.push(StoredJob {
                public: public.clone(),
                request: saved_request,
                account_fingerprint: fingerprint,
                activity_seen,
                awaiting_launch: false,
                interrupted_by: None,
            });
            prune(journal);
            Ok(public)
        })
    }

    pub fn append_event(&self, id: &str, event: &mut RunEvent) -> Result<(), String> {
        self.update(|journal| {
            let Some(job) = journal.jobs.iter_mut().find(|job| job.public.id == id) else {
                return Err("Resume job not found while recording event".into());
            };
            let next_id = job.public.events.last().map_or(1, |last| last.event_id + 1);
            event.event_id = Some(next_id);
            job.public
                .events
                .push(ResumeLogEvent::from_event(next_id, event));
            job.public.updated_at = now_epoch();
            Ok(())
        })
    }

    pub fn claim_due(&self, now: u64) -> Result<Vec<RetryClaim>, String> {
        if !self.journal.lock().unwrap().jobs.iter().any(|job| {
            job.public.status == "waiting" && job.public.retry_at.is_some_and(|at| at <= now)
        }) {
            return Ok(Vec::new());
        }
        self.update(|journal| {
            journal.space_waiting_retries(now);
            let mut claimed = Vec::new();
            for job in &mut journal.jobs {
                if job.public.status != "waiting" || job.public.retry_at.is_none_or(|at| at > now) {
                    continue;
                }
                if job.public.attempts >= MAX_ATTEMPTS
                    || now > job.public.created_at.saturating_add(MAX_AGE_SECONDS)
                {
                    job.public.status = "needs_attention".into();
                    job.public.reason = "Automatic resume limit reached".into();
                    job.public.retry_at = None;
                } else if job.request.resume_id.is_none() && job.activity_seen {
                    job.public.status = "needs_attention".into();
                    job.public.reason =
                        "This run had activity but no native session to resume safely".into();
                    job.public.retry_at = None;
                } else {
                    job.awaiting_launch = true;
                    job.public.status = "running".into();
                    job.public.retry_at = None;
                    job.public.attempts += 1;
                    let mut request = job.request.clone();
                    if request.resume_id.is_some() {
                        let reason = job.interrupted_by.as_ref().unwrap_or(&job.public.reason);
                        let cause = if reason.starts_with(crate::adapters::CONNECTION_REASON) {
                            "a lost connection"
                        } else {
                            "a usage limit"
                        };
                        request.prompt = format!("Continue the request interrupted by {cause}. Reconcile completed actions and do not repeat completed work.");
                    }
                    claimed.push(RetryClaim {
                        job: job.public.clone(),
                        request,
                        account_fingerprint: job.account_fingerprint.clone(),
                    });
                }
                job.public.updated_at = now;
            }
            Ok(claimed)
        })
    }

    /// Commit the launch boundary before spawning. A crash after this write
    /// requires review because the child may have executed.
    pub fn begin_launch(&self, id: &str) -> Result<(), String> {
        self.update(|journal| {
            let job = journal
                .jobs
                .iter_mut()
                .find(|job| job.public.id == id)
                .ok_or("Resume job not found")?;
            if job.public.status != "running" || !job.awaiting_launch {
                return Err("Retry is no longer awaiting launch".into());
            }
            job.awaiting_launch = false;
            Ok(())
        })
    }

    pub fn finish(&self, id: &str, status: &str, reason: String) -> Result<(), String> {
        let now = now_epoch();
        self.update(|journal| {
            let job = journal
                .jobs
                .iter_mut()
                .find(|job| job.public.id == id)
                .ok_or_else(|| "Resume job not found".to_string())?;
            if job.public.status == "cancelled" {
                return Ok(());
            }
            job.public.status = status.into();
            job.public.reason = reason;
            job.public.retry_at = None;
            job.public.updated_at = now;
            prune(journal);
            Ok(())
        })
    }

    pub fn defer_claim(
        &self,
        id: &str,
        retry_at: u64,
        reason: String,
    ) -> Result<ResumeJob, String> {
        let now = now_epoch();
        self.update(|journal| {
            let index = journal
                .jobs
                .iter()
                .position(|job| job.public.id == id)
                .ok_or_else(|| "Resume job not found".to_string())?;
            let job = &journal.jobs[index];
            let retry_at =
                journal.retry_slot(id, &job.public.harness, &job.account_fingerprint, retry_at);
            let job = &mut journal.jobs[index];
            if job.public.status != "running" {
                return Err("Resume job is no longer claimed".into());
            }
            if retry_at <= now || retry_at > job.public.created_at.saturating_add(MAX_AGE_SECONDS) {
                return Err("Updated reset time is outside the automatic resume window".into());
            }
            job.interrupted_by
                .get_or_insert_with(|| job.public.reason.clone());
            job.public.status = "waiting".into();
            job.public.reason = reason;
            job.public.retry_at = Some(retry_at);
            job.public.attempts = job.public.attempts.saturating_sub(1);
            job.public.updated_at = now;
            Ok(job.public.clone())
        })
    }

    /// Brings a waiting job's retry forward to now (for example, when the
    /// computer is back online); the scheduler picks it up on its next tick.
    pub fn retry_soon(&self, id: &str) -> Result<ResumeJob, String> {
        let now = now_epoch();
        self.update(|journal| {
            let job = journal
                .jobs
                .iter_mut()
                .find(|job| job.public.id == id)
                .ok_or_else(|| "Resume job not found".to_string())?;
            if job.public.status != "waiting" {
                return Err("Resume job is not waiting".into());
            }
            if job.public.retry_at.is_some_and(|at| at > now) {
                // Connectivity can recover early and the user can change a reserve.
                // Both are checked again at launch. Keep provider reset deadlines.
                if !job
                    .public
                    .reason
                    .starts_with(crate::adapters::CONNECTION_REASON)
                    && !job.public.reason.starts_with("Held by your usage budget:")
                {
                    return Err("This retry is waiting for its scheduled reset time".into());
                }
                job.public.retry_at = Some(now);
                job.public.updated_at = now;
            }
            Ok(job.public.clone())
        })
    }

    pub fn cancel(&self, id: &str) -> Result<ResumeJob, String> {
        let now = now_epoch();
        self.update(|journal| {
            let job = journal
                .jobs
                .iter_mut()
                .find(|job| job.public.id == id)
                .ok_or_else(|| "Resume job not found".to_string())?;
            if !matches!(
                job.public.status.as_str(),
                "waiting" | "running" | "needs_attention"
            ) {
                return Err("Resume job is not active".into());
            }
            let old = job.public.clone();
            job.public.status = "cancelled".into();
            job.public.reason = "Cancelled".into();
            job.public.retry_at = None;
            job.public.updated_at = now;
            Ok(old)
        })
    }

    pub fn set_background_mode(&self, enabled: bool) {
        self.background_mode.store(enabled, Ordering::Relaxed);
    }

    pub fn background_mode(&self) -> bool {
        self.background_mode.load(Ordering::Relaxed)
    }
}

fn prune(journal: &mut Journal) {
    let mut finished = journal
        .jobs
        .iter()
        .filter(|job| matches!(job.public.status.as_str(), "completed" | "cancelled"))
        .count();
    if finished <= 100 {
        return;
    }
    journal.jobs.retain(|job| {
        if finished > 100 && matches!(job.public.status.as_str(), "completed" | "cancelled") {
            finished -= 1;
            false
        } else {
            true
        }
    });
}

fn save_journal(path: &Path, journal: &Journal) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(journal).map_err(|error| error.to_string())?;
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let temp = path.with_extension(format!("{}.{unique}.tmp", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        crate::platform::restrict_new_file(&mut options);
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)?;
        crate::platform::sync_parent_dir(path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| format!("Cannot save resume journal: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    static TEST_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn test_dir() -> PathBuf {
        let sequence = TEST_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "noai-scheduler-test-{}-{sequence}",
            std::process::id()
        ))
    }

    fn request() -> RunRequest {
        RunRequest {
            run_id: "run-1".into(),
            conversation_id: "conversation-1".into(),
            harness: "codex".into(),
            model: None,
            project_path: "/tmp".into(),
            prompt: "Do a task".into(),
            resume_id: None,
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn automatic_retries_share_slots_only_with_the_same_agent_account() {
        let directory = tempfile::tempdir().unwrap();
        let scheduler = Scheduler::open_in_dir(directory.path()).unwrap();
        let base = now_epoch() + 300;
        for (id, account, delay) in [("a", "one", 0), ("b", "one", 10), ("c", "two", 0)] {
            let mut request = request();
            request.run_id = id.into();
            let saved = scheduler
                .waiting(WaitingInput {
                    request: &request,
                    resume_id: None,
                    activity_seen: false,
                    fingerprint: account.into(),
                    reason: "Provider reset".into(),
                    retry_at: base,
                    initial_events: &[],
                })
                .unwrap();
            assert_eq!(saved.retry_at, Some(base + delay));
        }
        drop(scheduler);
        let scheduler = Scheduler::open_in_dir(directory.path()).unwrap();
        assert_eq!(scheduler.claim_due(base).unwrap().len(), 2);
        let moved = scheduler
            .defer_claim("a", base + 8, "Later reset".into())
            .unwrap();
        assert_eq!(moved.retry_at, Some(base + 20));
    }

    #[test]
    fn overdue_retries_remain_spaced_after_wake_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let scheduler = Scheduler::open_in_dir(dir.path()).unwrap();
        let base = now_epoch() + 300;
        for (id, account, at) in [
            ("second", "one", base + 15),
            ("first", "one", base),
            ("other", "two", base),
            ("later", "one", base + 65),
        ] {
            let mut request = request();
            request.run_id = id.into();
            scheduler
                .waiting(WaitingInput {
                    request: &request,
                    resume_id: None,
                    activity_seen: false,
                    fingerprint: account.into(),
                    reason: "Provider reset".into(),
                    retry_at: at,
                    initial_events: &[],
                })
                .unwrap();
        }
        let wake = base + 60;
        let claims = scheduler.claim_due(wake).unwrap();
        assert_eq!(claims.len(), 2);
        for claim in claims {
            assert!(matches!(claim.job.id.as_str(), "first" | "other"));
            scheduler.begin_launch(&claim.job.id).unwrap();
        }
        drop(scheduler);
        let scheduler = Scheduler::open_in_dir(dir.path()).unwrap();
        assert!(scheduler.claim_due(wake + 9).unwrap().is_empty());
        assert_eq!(scheduler.claim_due(wake + 10).unwrap()[0].job.id, "second");
        assert!(scheduler.claim_due(wake + 19).unwrap().is_empty());
        assert_eq!(scheduler.claim_due(wake + 20).unwrap()[0].job.id, "later");
    }

    #[test]
    fn waiting_job_survives_restart_with_events_and_running_is_not_replayed() {
        let dir = test_dir();
        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        assert!(Scheduler::open_in_dir(&dir).is_err());
        let mut original = request();
        original.dangerously_bypass_permissions = true;
        original.permissions = Some(crate::adapters::JobPermissions::WorkspaceWrite);
        let mut text = RunEvent::new(&original, "text", Some("Partial response".into()));
        text.event_id = Some(1);
        let retry_at = now_epoch() + 60;
        let job = scheduler
            .waiting(WaitingInput {
                request: &original,
                resume_id: Some("session".into()),
                activity_seen: true,
                fingerprint: "account-1".into(),
                reason: "Timed quota".into(),
                retry_at,
                initial_events: &[text],
            })
            .unwrap();
        assert_eq!(job.events[0].text.as_deref(), Some("Partial response"));
        assert!(job.dangerously_bypass_permissions);
        assert_eq!(job.permissions, original.permissions);
        assert!(scheduler.claim_due(retry_at - 1).unwrap().is_empty());
        drop(scheduler);

        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        assert_eq!(scheduler.jobs()[0].status, "waiting");
        let claims = scheduler.claim_due(retry_at).unwrap();
        assert_eq!(claims.len(), 1);
        assert_eq!(claims[0].request.resume_id.as_deref(), Some("session"));
        assert!(claims[0].request.dangerously_bypass_permissions);
        assert_eq!(claims[0].request.permissions, original.permissions);
        assert_ne!(claims[0].request.prompt, "Do a task");
        assert!(claims[0]
            .request
            .prompt
            .contains("do not repeat completed work"));
        assert_eq!(claims[0].job.attempts, 2);
        drop(scheduler);

        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        let recovered = scheduler.claim_due(retry_at).unwrap();
        assert_eq!(recovered.len(), 1);
        assert_eq!(recovered[0].job.attempts, 2);
        assert_eq!(recovered[0].request.resume_id.as_deref(), Some("session"));
        scheduler.begin_launch(&job.id).unwrap();
        assert!(scheduler.begin_launch(&job.id).is_err());
        drop(scheduler);

        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        assert_eq!(scheduler.jobs()[0].status, "needs_attention");
        assert!(scheduler.claim_due(retry_at + 10).unwrap().is_empty());
        drop(scheduler);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn due_job_without_session_after_activity_needs_attention() {
        let dir = test_dir();
        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        let retry_at = now_epoch() + 30;
        scheduler
            .waiting(WaitingInput {
                request: &request(),
                resume_id: None,
                activity_seen: true,
                fingerprint: "account-1".into(),
                reason: "Timed quota".into(),
                retry_at,
                initial_events: &[],
            })
            .unwrap();
        assert!(scheduler.claim_due(retry_at).unwrap().is_empty());
        assert_eq!(scheduler.jobs()[0].status, "needs_attention");
        drop(scheduler);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn newer_confirmed_reset_defers_without_spending_an_attempt() {
        let dir = test_dir();
        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        let retry_at = now_epoch() + 30;
        scheduler
            .waiting(WaitingInput {
                request: &request(),
                resume_id: Some("session".into()),
                activity_seen: true,
                fingerprint: "account-1".into(),
                reason: "Timed quota".into(),
                retry_at,
                initial_events: &[],
            })
            .unwrap();
        assert_eq!(scheduler.claim_due(retry_at).unwrap()[0].job.attempts, 2);
        let updated = scheduler
            .defer_claim("run-1", retry_at + 90, "Later reset".into())
            .unwrap();
        assert_eq!(updated.status, "waiting");
        assert_eq!(updated.attempts, 1);
        assert!(scheduler.claim_due(retry_at + 89).unwrap().is_empty());
        assert_eq!(scheduler.claim_due(retry_at + 90).unwrap().len(), 1);
        drop(scheduler);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn retry_soon_brings_only_waiting_jobs_forward() {
        let dir = test_dir();
        let scheduler = Scheduler::open_in_dir(&dir).unwrap();
        let retry_at = now_epoch() + 1800;
        let job = scheduler
            .waiting(WaitingInput {
                request: &request(),
                resume_id: Some("session".into()),
                activity_seen: true,
                fingerprint: "account-1".into(),
                reason: "Connection problem: offline".into(),
                retry_at,
                initial_events: &[],
            })
            .unwrap();
        assert!(scheduler.claim_due(now_epoch()).unwrap().is_empty());
        let sooner = scheduler.retry_soon(&job.id).unwrap();
        assert!(sooner.retry_at.unwrap() <= now_epoch());
        assert_eq!(scheduler.claim_due(now_epoch()).unwrap().len(), 1);
        assert!(scheduler.retry_soon(&job.id).is_err());
        assert!(scheduler.retry_soon("missing").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
