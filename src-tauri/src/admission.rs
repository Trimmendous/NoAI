//! Launch admission is atomic across all matching capacity pools.
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashSet, VecDeque},
    num::NonZeroUsize,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pool {
    name: String,
    harnesses: Vec<String>,
    model: Option<String>,
    concurrency: Option<NonZeroUsize>,
    #[serde(default)]
    spacing_seconds: u32,
    #[serde(skip)]
    active: usize,
    #[serde(skip)]
    eligible_at: Option<(Instant, SystemTime)>,
}

#[derive(Debug)]
pub struct Lease {
    pools: Vec<usize>,
    pub slots: Vec<std::fs::File>,
}

struct Ticket {
    id: String,
    chat: bool,
    save_retry: Option<(Instant, String)>,
    pools: Vec<usize>,
}

#[derive(Default)]
pub struct Admission {
    pools: Vec<Pool>,
    waiting: VecDeque<Ticket>,
    chat_streak: usize,
    journal: Option<PathBuf>,
    launches: BTreeMap<String, SystemTime>,
}

impl Admission {
    pub fn open(directory: &Path) -> Result<Self, String> {
        let mut pools = match std::fs::read(directory.join("admission-pools.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid admission-pools.json: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![Pool {
                name: "Local server".into(),
                harnesses: crate::harness::all()
                    .into_iter()
                    .filter(|h| h.uses_local_server())
                    .map(|h| h.id().into())
                    .collect(),
                concurrency: NonZeroUsize::new(1),
                model: None,
                spacing_seconds: 0,
                active: 0,
                eligible_at: None,
            }],
            Err(e) => return Err(format!("Cannot read admission-pools.json: {e}")),
        };
        let journal = directory.join("admission-launches.json");
        let launches: BTreeMap<String, SystemTime> = match std::fs::read(&journal) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid admission-launches.json: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(e) => return Err(format!("Cannot read admission-launches.json: {e}")),
        };
        let mut names = HashSet::new();
        let now = Instant::now();
        let wall = SystemTime::now();
        for pool in &mut pools {
            if !names.insert(pool.name.clone()) {
                return Err(format!("Duplicate admission pool name: {}", pool.name));
            }
            if let Some(last) = launches.get(&pool.name) {
                let elapsed = wall.duration_since(*last).unwrap_or_default();
                let remaining =
                    Duration::from_secs(pool.spacing_seconds.into()).saturating_sub(elapsed);
                pool.eligible_at = Some((now + remaining, wall + remaining));
            }
        }
        Ok(Self {
            journal: Some(journal),
            launches,
            pools,
            ..Self::default()
        })
    }

    pub fn enqueue(&mut self, id: &str, harness: &str, model: Option<&str>, chat: bool) {
        let pools = self
            .pools
            .iter()
            .enumerate()
            .filter(|(_, pool)| {
                pool.harnesses.iter().any(|h| h == harness)
                    && (pool.model.is_none() || pool.model.as_deref() == model)
            })
            .map(|(index, _)| index)
            .collect();
        self.waiting.push_back(Ticket {
            id: id.into(),
            chat,
            save_retry: None,
            pools,
        });
    }

    fn hold(&self, ticket: &Ticket, now: Instant) -> Option<String> {
        if let Some((retry, reason)) = &ticket.save_retry {
            if now < *retry {
                return Some(reason.clone());
            }
        }
        let mut latest = None;
        for index in &ticket.pools {
            let pool = &self.pools[*index];
            if pool.concurrency.is_some_and(|max| pool.active >= max.get()) {
                return Some(format!(
                    "Waiting for capacity in {}. Start time unknown.",
                    pool.name
                ));
            }
            if let Some((deadline, wall)) = pool.eligible_at {
                if deadline > now && latest.is_none_or(|(previous, _, _)| deadline > previous) {
                    latest = Some((deadline, wall, &pool.name));
                }
            }
        }
        latest.map(|(_, wall, name)| {
            let at: chrono::DateTime<chrono::Local> = wall.into();
            format!(
                "Waiting for {name} launch spacing. Eligible at {}.",
                at.format("%Y-%m-%d %H:%M:%S %Z")
            )
        })
    }

    pub fn claim(&mut self, id: &str, now: Instant) -> Result<Lease, String> {
        let eligible = self.waiting.iter().filter(|t| self.hold(t, now).is_none());
        let prefer_chat = self.chat_streak < 3;
        let next = eligible.min_by_key(|t| t.chat != prefer_chat);
        let position = self
            .waiting
            .iter()
            .position(|t| t.id == id)
            .expect("queued ticket");
        if next.is_none_or(|t| t.id != id) {
            return Err(self
                .hold(&self.waiting[position], now)
                .unwrap_or_else(|| "Waiting for the next launch turn.".into()));
        }
        let mut slots = Vec::new();
        if let Some(directory) = self.journal.as_deref().and_then(Path::parent) {
            for index in &self.waiting[position].pools {
                let pool = &self.pools[*index];
                if let Some(max) = pool.concurrency {
                    match lock_slot(directory, &pool.name, max) {
                        Ok(Some(file)) => slots.push(file),
                        result => {
                            let reason = match result {
                                Ok(_) => format!(
                                    "Waiting for capacity in {}. Start time unknown.",
                                    pool.name
                                ),
                                Err(error) => format!(
                                    "Cannot acquire capacity in {}: {error}. Retrying.",
                                    pool.name
                                ),
                            };
                            self.waiting[position].save_retry =
                                Some((now + Duration::from_secs(1), reason.clone()));
                            return Err(reason);
                        }
                    }
                }
            }
        }
        let spaced = self.waiting[position]
            .pools
            .iter()
            .map(|i| &self.pools[*i])
            .filter(|p| p.spacing_seconds > 0);
        if let Some(path) = &self.journal {
            let mut launches = self.launches.clone();
            let wall = SystemTime::now();
            let mut changed = false;
            for pool in spaced {
                launches.insert(pool.name.clone(), wall);
                changed = true;
            }
            if changed {
                let persist = || -> std::io::Result<()> {
                    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
                    serde_json::to_writer(file.as_file_mut(), &launches)?;
                    file.as_file().sync_all()?;
                    file.persist(path)?;
                    crate::platform::sync_parent_dir(path)
                };
                if let Err(error) = persist() {
                    let reason =
                        format!("Cannot save launch spacing: {error}. Retrying in five seconds.");
                    self.waiting[position].save_retry =
                        Some((now + Duration::from_secs(5), reason.clone()));
                    return Err(reason);
                }
                self.launches = launches;
            }
        }
        let ticket = self.waiting.remove(position).unwrap();
        self.chat_streak = if ticket.chat {
            (self.chat_streak + 1).min(3)
        } else {
            0
        };
        let wall = SystemTime::now();
        for index in &ticket.pools {
            let pool = &mut self.pools[*index];
            pool.active += 1;
            pool.eligible_at = {
                let spacing = Duration::from_secs(pool.spacing_seconds.into());
                Some((now + spacing, wall + spacing))
            };
        }
        Ok(Lease {
            pools: ticket.pools,
            slots,
        })
    }

    pub fn cancel(&mut self, id: &str) {
        self.waiting.retain(|t| t.id != id);
    }

    pub fn release(&mut self, lease: Lease) {
        for index in lease.pools {
            self.pools[index].active -= 1;
        }
    }
}

/// Stable slot files stay in place. Removing a locked file would allow a
/// second launch to lock a different inode for the same slot.
fn lock_slot(
    directory: &Path,
    name: &str,
    max: NonZeroUsize,
) -> std::io::Result<Option<std::fs::File>> {
    use sha2::{Digest, Sha256};
    let key = Sha256::digest(name.as_bytes());
    for slot in 0..max.get() {
        let path = directory.join(format!("admission-slot-{key:x}-{slot}"));
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)?;
        match file.try_lock() {
            Ok(()) => return Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => continue,
            Err(std::fs::TryLockError::Error(error)) => return Err(error),
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_restores_spacing_across_pool_members() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("admission-pools.json"),
            r#"[{"name":"account","harnesses":["a","b"],"spacingSeconds":60}]"#,
        )
        .unwrap();
        let mut queue = Admission::open(dir.path()).unwrap();
        queue.enqueue("chat", "a", None, true);
        queue.claim("chat", Instant::now()).unwrap();
        drop(queue);
        let mut queue = Admission::open(dir.path()).unwrap();
        queue.enqueue("job", "b", None, false);
        let now = Instant::now();
        assert!(queue.claim("job", now).unwrap_err().contains("spacing"));
        assert!(queue.claim("job", now + Duration::from_secs(60)).is_ok());
    }

    #[test]
    fn spacing_save_failure_yields_to_an_independent_run() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("admission-pools.json"),
            r#"[{"name":"shared","harnesses":["a"],"spacingSeconds":60}]"#,
        )
        .unwrap();
        let mut queue = Admission::open(dir.path()).unwrap();
        let journal = dir.path().join("admission-launches.json");
        std::fs::create_dir(&journal).unwrap();
        let now = Instant::now();
        queue.enqueue("chat", "a", None, true);
        queue.enqueue("job", "b", None, false);
        let reason = queue.claim("chat", now).unwrap_err();
        assert!(reason.contains("Cannot save launch spacing"));
        assert!(queue.claim("job", now).is_ok());
        std::fs::remove_dir(&journal).unwrap();
        assert_eq!(queue.claim("chat", now).unwrap_err(), reason);
        let retry = now + Duration::from_secs(5);
        assert!(queue.claim("chat", retry).is_ok());
        queue.enqueue("next", "a", None, true);
        assert!(queue
            .claim("next", retry)
            .unwrap_err()
            .contains("Eligible at"));
        drop(queue);
        let mut reopened = Admission::open(dir.path()).unwrap();
        reopened.enqueue("next", "a", None, true);
        assert!(reopened
            .claim("next", Instant::now())
            .unwrap_err()
            .contains("Eligible at"));
    }

    #[test]
    fn overlapping_waits_report_capacity_then_the_longest_spacing() {
        let mut queue = Admission {
            pools: serde_json::from_str(r#"[{"name":"short","harnesses":["a"],"spacingSeconds":2},{"name":"long","harnesses":["a"],"spacingSeconds":10,"concurrency":1}]"#).unwrap(),
            ..Admission::default()
        };
        let now = Instant::now();
        queue.enqueue("first", "a", None, true);
        let lease = queue.claim("first", now).unwrap();
        queue.enqueue("next", "a", None, true);
        assert!(queue
            .claim("next", now)
            .unwrap_err()
            .contains("Start time unknown"));
        queue.release(lease);
        let reason = queue.claim("next", now).unwrap_err();
        assert!(reason.contains("long launch spacing. Eligible at"));
        assert_eq!(
            reason,
            queue
                .claim("next", now + Duration::from_secs(4))
                .unwrap_err()
        );
    }

    #[test]
    fn competing_chats_yield_to_a_job() {
        let mut queue = Admission::default();
        let now = Instant::now();
        queue.enqueue("job", "a", None, false);
        for id in ["1", "2", "3", "4"] {
            queue.enqueue(id, "a", None, true);
        }
        for id in ["1", "2", "3"] {
            assert!(queue.claim(id, now).is_ok());
        }
        assert!(queue.claim("4", now).is_err());
        assert!(queue.claim("job", now).is_ok());
        assert!(queue.claim("4", now).is_ok());
    }

    #[test]
    fn overlapping_pools_release_independently_and_preserve_spacing() {
        let mut q = Admission { pools: serde_json::from_str(r#"[{"name":"account","harnesses":["a","b"],"concurrency":2},{"name":"model","harnesses":["a"],"model":"m","concurrency":1,"spacingSeconds":5}]"#).unwrap(), ..Admission::default() };
        let now = Instant::now();
        for (id, h) in [("one", "a"), ("two", "a"), ("three", "b")] {
            q.enqueue(id, h, Some("m"), true);
        }
        let first = q.claim("one", now).unwrap();
        assert!(q.claim("two", now).unwrap_err().contains("capacity"));
        assert!(q.claim("three", now).is_ok());
        q.release(first);
        assert!(q
            .claim("two", now)
            .unwrap_err()
            .contains("model launch spacing"));
        assert!(q.claim("two", now + Duration::from_secs(5)).is_ok());
    }
}
