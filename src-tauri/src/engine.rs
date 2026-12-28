use crate::adapters::{self, RunEvent, RunRequest};
use crate::{
    providers,
    scheduled_tasks::{
        CreateTaskInput, DigestInput, JobInstructions, ScheduledTasks, StopRequest, Task, TaskRun,
    },
    scheduler::{self, ResumeJob, Scheduler},
};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::{mpsc, oneshot},
};

struct ActiveRun {
    conversation_id: String,
    harness: String,
    model: Option<String>,
    queue_reason: Option<String>,
    pid: Option<u32>,
    cancel: Option<oneshot::Sender<()>>,
    /// You asked the agent to stop; it's still finishing up.
    stopping: bool,
    /// An interactive run's open stdin and request, for approval answers.
    stdin: Option<(RunRequest, mpsc::UnboundedSender<StdinMessage>)>,
}

/// What the writer task of an interactive run sends to the CLI's stdin.
enum StdinMessage {
    Line(String),
    Close,
}

#[derive(Default)]
pub struct ActiveRuns(Mutex<HashMap<String, ActiveRun>>);

// Serializes final scheduled launch with cancellation. Never held across awaits.
#[derive(Default)]
pub struct LaunchGate(Mutex<()>);

pub enum EngineEvent {
    Run(RunEvent),
    ScheduledTask(Task),
}

pub struct Engine {
    pub scheduler: Scheduler,
    pub scheduled_tasks: ScheduledTasks,
    /// Off-hours runs stopped because the window closed; continued at the next one.
    pub off_hours_stops: Mutex<HashSet<String>>,
    admission: Mutex<crate::admission::Admission>,
    pub active_runs: ActiveRuns,
    pub launch_gate: LaunchGate,
    /// Go / Wait / Stop per agent: whether its jobs may start.
    pub rate_gates: crate::rate_gate::RateGates,
    pub home: PathBuf,
    pub event_sink: Arc<dyn Fn(EngineEvent) + Send + Sync>,
    /// Set as the background service stops: the runs it cancels then aren't
    /// recorded as cancelled, so the next start recovers them.
    pub shutting_down: std::sync::atomic::AtomicBool,
}

impl Engine {
    pub fn open(
        app_data_dir: &std::path::Path,
        home: PathBuf,
        event_sink: Arc<dyn Fn(EngineEvent) + Send + Sync>,
    ) -> Result<Arc<Self>, String> {
        Ok(Arc::new(Self {
            scheduler: Scheduler::open_in_dir(app_data_dir)?,
            scheduled_tasks: ScheduledTasks::open_in_dir(app_data_dir)?,
            admission: Mutex::new(crate::admission::Admission::open(app_data_dir)?),
            active_runs: ActiveRuns::default(),
            launch_gate: LaunchGate::default(),
            off_hours_stops: Mutex::new(HashSet::new()),
            rate_gates: crate::rate_gate::RateGates::open_in_dir(app_data_dir),
            home,
            event_sink,
            shutting_down: std::sync::atomic::AtomicBool::new(false),
        }))
    }

    fn emit_run(&self, event: RunEvent) {
        (self.event_sink)(EngineEvent::Run(event));
    }

    fn emit_task(&self, task: Task) {
        (self.event_sink)(EngineEvent::ScheduledTask(task));
    }
}

impl ActiveRuns {
    pub fn snapshot(&self) -> Vec<serde_json::Value> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .map(|(id, run)| serde_json::json!({
                "runId": id, "conversationId": run.conversation_id, "queueReason": run.queue_reason,
                "harness": run.harness, "model": run.model,
            }))
            .collect()
    }

    pub fn cancel(&self, run_id: &str) -> bool {
        let mut runs = self.0.lock().unwrap();
        if let Some(run) = runs.get_mut(run_id) {
            if run.cancel.is_none() {
                return false;
            }
            kill_tree(run.pid);
            let _ = run.cancel.take().unwrap().send(());
            true
        } else {
            false
        }
    }

    /// Asks a run's agent to stop by itself, as Ctrl+C would. A run that has no
    /// agent yet is simply cancelled. `None` when the run isn't active.
    fn ask_to_stop(&self, run_id: &str) -> Option<Result<(), String>> {
        let mut runs = self.0.lock().unwrap();
        let run = runs.get_mut(run_id)?;
        let Some(pid) = run.pid else {
            let _ = run.cancel.take()?.send(());
            return Some(Ok(()));
        };
        Some(crate::platform::interrupt_process_tree(pid).inspect(|()| run.stopping = true))
    }

    /// Kills a run's agent and everything it started, also when it is already
    /// being cancelled or has exited and left commands behind.
    fn force_stop(&self, run_id: &str) -> bool {
        if self.cancel(run_id) {
            return true;
        }
        let runs = self.0.lock().unwrap();
        let Some(run) = runs.get(run_id) else {
            return false;
        };
        kill_tree(run.pid);
        true
    }

    fn stopping(&self, run_id: &str) -> bool {
        let runs = self.0.lock().unwrap();
        runs.get(run_id).is_some_and(|run| run.stopping)
    }

    pub fn cancel_all(&self) {
        for (_, run) in self.0.lock().unwrap().drain() {
            kill_tree(run.pid);
            if let Some(cancel) = run.cancel {
                let _ = cancel.send(());
            }
        }
    }
}

fn kill_tree(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    crate::platform::kill_process_tree(pid);
}

/// Off hours ended: stop every running off-hours job (each continues at the next window).
fn enforce_off_hours(engine: &Arc<Engine>, now: u64) {
    let window = engine.scheduled_tasks.automation().off_hours;
    if window.allows(now) {
        return;
    }
    let running: Vec<String> = engine
        .active_runs
        .0
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, run)| run.pid.is_some())
        .map(|(id, _)| id.clone())
        .collect();
    for run_id in running {
        let Some(task) = engine.scheduled_tasks.task_for_run(&run_id) else {
            continue;
        };
        if !task.off_hours_only || engine.off_hours_stops.lock().unwrap().contains(&run_id) {
            continue;
        }
        engine
            .off_hours_stops
            .lock()
            .unwrap()
            .insert(run_id.clone());
        if !engine.active_runs.cancel(&run_id) {
            engine.off_hours_stops.lock().unwrap().remove(&run_id);
        }
    }
}

pub async fn start_run(engine: Arc<Engine>, mut request: RunRequest) -> Result<(), String> {
    request.project_path =
        crate::projects::ensure_project_path(Some(request.project_path.clone()), &engine.home)?;
    let mut cancel_rx = reserve_run(&engine, &request, None)?;
    // Chats aren't held (you're here to decide), but you hear about a red or amber light.
    if let Some(warning) = gate_warning(&engine, &request.harness, request.model.as_deref()) {
        engine.emit_run(RunEvent::new(&request, "notice", Some(warning)));
    }
    if let Some(note) = offline_notice(&request.harness) {
        engine.emit_run(RunEvent::new(&request, "notice", Some(note)));
    }
    // Your own limits hold jobs; a chat runs anyway but says so.
    if let Some((reset, label)) = custom_limit_used(&request.harness, request.model.as_deref()) {
        let note = format!(
            "{label} is used up (resets{}). This chat runs anyway.",
            clock_text(reset)
        );
        engine.emit_run(RunEvent::new(&request, "notice", Some(note)));
    }
    let fingerprint = if request.auto_resume {
        tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                engine.active_runs.0.lock().unwrap().remove(&request.run_id);
                engine.emit_run(RunEvent::new(&request, "done", Some("Cancelled".into())));
                return Ok(());
            }
            value = providers::refresh_account_fingerprint(&request.harness) => value,
        }
    } else {
        None
    };
    launch_reserved(engine, request, None, None, fingerprint, cancel_rx, false)
}

fn start_run_impl(
    engine: Arc<Engine>,
    request: RunRequest,
    resume_job_id: Option<String>,
    scheduled_run_id: Option<String>,
    start_fingerprint: Option<String>,
) -> Result<(), String> {
    let gate = &engine.launch_gate;
    let _guard = gate.0.lock().unwrap();
    if resume_job_id.as_deref().is_some_and(|id| {
        engine
            .scheduler
            .job(id)
            .is_none_or(|job| job.status != "running")
    }) {
        return Ok(());
    }
    if scheduled_run_id
        .as_deref()
        .is_some_and(|id| !engine.scheduled_tasks.launchable(id))
    {
        return Ok(());
    }
    if engine
        .scheduled_tasks
        .task_for_run(&request.run_id)
        .is_some()
        && !engine.scheduled_tasks.launchable(&request.run_id)
    {
        return Ok(());
    }
    if engine
        .scheduled_tasks
        .run_requires_automatic_approval(&request)
    {
        return Err(crate::scheduled_tasks::AUTOMATIC_APPROVAL_REQUIRED.into());
    }
    let cancel_rx = reserve_run(&engine, &request, resume_job_id.as_deref())?;
    let recovered = if scheduled_run_id.is_some() && resume_job_id.is_none() {
        match engine
            .scheduled_tasks
            .queue_launch(&request, start_fingerprint.clone())
        {
            Ok(recovered) => recovered,
            Err(error) => {
                engine.active_runs.0.lock().unwrap().remove(&request.run_id);
                return Err(error);
            }
        }
    } else {
        false
    };
    launch_reserved(
        engine.clone(),
        request,
        resume_job_id,
        scheduled_run_id,
        start_fingerprint,
        cancel_rx,
        recovered,
    )
}

fn reserve_run(
    engine: &Arc<Engine>,
    request: &RunRequest,
    resume_job_id: Option<&str>,
) -> Result<oneshot::Receiver<()>, String> {
    if resume_job_id.is_none()
        && engine.scheduler.jobs().iter().any(|job| {
            job.conversation_id == request.conversation_id
                && matches!(job.status.as_str(), "waiting" | "running")
        })
    {
        return Err(
            "This conversation has a scheduled run. Cancel it before starting another.".into(),
        );
    }
    let active = &engine.active_runs;
    let cancel_rx = {
        let mut runs = active.0.lock().unwrap();
        if runs.contains_key(&request.run_id) {
            return Err("This run is already active".into());
        }
        if runs
            .values()
            .any(|run| run.conversation_id == request.conversation_id)
        {
            return Err("This conversation already has an active run".into());
        }
        let (cancel_tx, cancel_rx) = oneshot::channel();
        runs.insert(
            request.run_id.clone(),
            ActiveRun {
                conversation_id: request.conversation_id.clone(),
                harness: request.harness.clone(),
                model: request.model.clone(),
                queue_reason: None,
                pid: None,
                cancel: Some(cancel_tx),
                stopping: false,
                stdin: None,
            },
        );
        cancel_rx
    };
    Ok(cancel_rx)
}

fn launch_reserved(
    engine: Arc<Engine>,
    request: RunRequest,
    resume_job_id: Option<String>,
    scheduled_run_id: Option<String>,
    start_fingerprint: Option<String>,
    mut cancel_rx: oneshot::Receiver<()>,
    recovered: bool,
) -> Result<(), String> {
    let chat = scheduled_run_id.is_none() && resume_job_id.is_none();
    engine.admission.lock().unwrap().enqueue(
        &request.run_id,
        &request.harness,
        request.model.as_deref(),
        chat,
    );
    let run_id = request.run_id.clone();
    tokio::spawn(async move {
        let actual_scheduled_id = scheduled_run_id.or_else(|| {
            engine
                .scheduled_tasks
                .task_for_run(&run_id)
                .map(|_| run_id.clone())
        });
        let off_hours_only = engine
            .scheduled_tasks
            .task_for_run(&run_id)
            .is_some_and(|task| task.off_hours_only);
        let mut chat_saved = chat && recovered;
        let mut save_error = None;
        let mut announced = None;
        let mut enqueued = true;
        let mut reset_check_at = 0;
        let mut provider_hold = None;
        let mut budget_wait: Option<(Option<u8>, u64, String)> = None;
        let lease = loop {
            let gate = (!chat)
                .then(|| gate_hold(&engine, &request.harness, request.model.as_deref()))
                .flatten()
                .or_else(|| {
                    if off_hours_only {
                        let window = engine.scheduled_tasks.automation().off_hours;
                        let now = scheduler::now_epoch();
                        if !window.allows(now) {
                            let opens = window.next_start(now);
                            return Some((
                                opens,
                                format!(
                                    "Waiting for off hours. The window opens{}.",
                                    clock_text(opens)
                                ),
                            ));
                        }
                    }
                    None
                });
            let hold = if gate.is_none()
                && actual_scheduled_id.is_some()
                && (recovered || announced.is_some())
            {
                let now = scheduler::now_epoch();
                if now >= reset_check_at {
                    provider_hold = tokio::select! {
                        biased;
                        _ = &mut cancel_rx => {
                            engine.admission.lock().unwrap().cancel(&run_id);
                            break None;
                        }
                        reading = explicit_reset_hold(&request.harness) => reading,
                    };
                    reset_check_at = provider_hold
                        .as_ref()
                        .map_or(now + 120, |(until, _)| *until);
                }
                let reserve = engine.scheduled_tasks.automation().reserve_percent;
                if provider_hold.is_none()
                    && !budget_wait.as_ref().is_some_and(|(setting, until, _)| {
                        *setting == reserve && *until > scheduler::now_epoch()
                    })
                {
                    let reading = tokio::select! {
                        biased;
                        _ = &mut cancel_rx => {
                            engine.admission.lock().unwrap().cancel(&run_id);
                            break None;
                        }
                        reading = reserve_hold(&request.harness, request.model.as_deref(), reserve) => reading,
                    };
                    budget_wait = reading.map(|(until, reason)| (reserve, until, reason));
                }
                gate_hold(&engine, &request.harness, request.model.as_deref())
                    .or_else(|| provider_hold.clone())
                    .or_else(|| {
                        budget_wait
                            .as_ref()
                            .map(|(_, until, reason)| (*until, reason.clone()))
                    })
            } else {
                gate
            };
            let decision = {
                let mut queue = engine.admission.lock().unwrap();
                if let Some((_, reason)) = hold {
                    if enqueued {
                        queue.cancel(&run_id);
                        enqueued = false;
                    }
                    Err(reason)
                } else {
                    if !enqueued {
                        queue.enqueue(&run_id, &request.harness, request.model.as_deref(), chat);
                        enqueued = true;
                    }
                    queue.claim(&run_id, std::time::Instant::now())
                }
            };
            match decision {
                Ok(pools) => break Some(pools),
                Err(reason) => {
                    if let Some(run) = engine.active_runs.0.lock().unwrap().get_mut(&run_id) {
                        if chat && !chat_saved && run.cancel.is_some() {
                            if let Err(error) = engine
                                .scheduler
                                .queue_chat(&request, start_fingerprint.clone())
                            {
                                save_error = Some(error);
                                engine.admission.lock().unwrap().cancel(&run_id);
                                break None;
                            }
                            chat_saved = true;
                        }
                        run.queue_reason = Some(reason.clone());
                    }
                    if announced.as_ref() != Some(&reason) {
                        announced = Some(reason.clone());
                        let notice = RunEvent::new(&request, "queued", Some(reason));
                        if let Some(id) = actual_scheduled_id.as_deref() {
                            let _ = engine.scheduled_tasks.append_event(id, &notice);
                        }
                        engine.emit_run(notice);
                    }
                }
            }
            tokio::select! {
                _ = &mut cancel_rx => {
                    engine.admission.lock().unwrap().cancel(&run_id);
                    break None;
                }
                _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => {}
            }
        };
        // A verified identity can change while the run waits for capacity. Keep the
        // lease through the check so another admission cannot introduce a new delay.
        let account_changed = if (recovered || announced.is_some())
            && lease.is_some()
            && start_fingerprint.is_some()
        {
            tokio::select! {
                biased;
                _ = &mut cancel_rx => false,
                current = providers::refresh_account_fingerprint(&request.harness) => current != start_fingerprint,
            }
        } else {
            false
        };
        let child = {
            let mut runs = engine.active_runs.0.lock().unwrap();
            // Shutdown drains active runs together. Leave a still-queued chat
            // in the journal so the next daemon can take ownership.
            if chat_saved && !runs.contains_key(&run_id) {
                if let Some(lease) = lease {
                    engine.admission.lock().unwrap().release(lease);
                }
                return;
            }
            if chat_saved {
                save_error = engine.scheduler.remove_queued_chat(&run_id).err();
            }
            match runs.get_mut(&run_id) {
                _ if save_error.is_some() => Err(ExecutionOutcome::terminal(RunEvent::new(
                    &request, "error", save_error,
                ))),
                Some(run) if account_changed && run.cancel.is_some() => {
                    Err(ExecutionOutcome::terminal(RunEvent::new(
                        &request,
                        "error",
                        Some("Account identity changed or could not be verified while queued. Review before starting this run.".into()),
                    )))
                }
                Some(run) if lease.is_some() && run.cancel.is_some() => {
                    run.queue_reason = None;
                    // The prompt as the agent gets it (job instructions included), for
                    // agents that take it as an argument rather than on stdin.
                    let launch = RunRequest {
                        prompt: execution_prompt(&request.prompt, actual_scheduled_id.as_deref()),
                        ..request.clone()
                    };
                    let decision = if let Some(id) = resume_job_id.as_deref() {
                        engine.scheduler.begin_launch(id)
                    } else if let Some(id) = actual_scheduled_id.as_deref() {
                        engine.scheduled_tasks.begin_launch(id)
                    } else {
                        Ok(())
                    };
                    decision
                        .and_then(|()| adapters::spawn(&launch, &lease.as_ref().unwrap().slots))
                        .inspect(|(child, _)| {
                            run.pid = child.id();
                        })
                        .map_err(|error| {
                            ExecutionOutcome::terminal(RunEvent::new(
                                &request,
                                "error",
                                Some(error),
                            ))
                        })
                }
                _ => Err(ExecutionOutcome::terminal(RunEvent::new(
                    &request,
                    "done",
                    Some("Cancelled".into()),
                ))),
            }
        };
        if announced.is_some() && child.is_ok() {
            engine.emit_run(RunEvent::new(&request, "admitted", None));
        }
        let outcome = match child {
            Ok((child, flags)) => {
                let pid = child.id();
                let execution = execute(
                    &engine,
                    &request,
                    child,
                    cancel_rx,
                    resume_job_id.as_deref(),
                    actual_scheduled_id.as_deref(),
                );
                if let (Some(id), Some(pid)) = (actual_scheduled_id.as_deref(), pid) {
                    let mut launch = crate::platform::observations::Launch {
                        pid,
                        flags,
                        ..Default::default()
                    };
                    engine.scheduled_tasks.observe(id, &launch, true);
                    tokio::pin!(execution);
                    let mut checkpoint = std::time::Instant::now();
                    loop {
                        tokio::select! {
                            result = &mut execution => {
                                engine.scheduled_tasks.observe(id, &launch, false);
                                break result;
                            }
                            () = async {
                                launch.sample().await;
                                if checkpoint.elapsed().as_secs() >= 10 {
                                    engine.scheduled_tasks.observe(id, &launch, false);
                                    checkpoint = std::time::Instant::now();
                                }
                                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                            } => {}
                        }
                    }
                } else {
                    execution.await
                }
            }
            Err(outcome) => outcome,
        };
        // Noai is stopping, not you: leave the run as it stands, so the next
        // start picks it up again (or resumes it) instead of it reading as cancelled.
        if engine
            .shutting_down
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        let terminal = finish_run(
            &engine,
            &request,
            outcome,
            resume_job_id.as_deref(),
            start_fingerprint,
        )
        .await;
        if let Some(pools) = lease {
            engine.admission.lock().unwrap().release(pools);
        }
        if let Some(id) = actual_scheduled_id.as_deref() {
            let _ = engine.scheduled_tasks.append_event(id, &terminal);
            let status = if terminal.kind == "waiting" {
                "waiting"
            } else if terminal.kind == "done" {
                if terminal.text.as_deref() == Some("Cancelled") {
                    "cancelled"
                } else {
                    "completed"
                }
            } else {
                "needs_attention"
            };
            // A run the safety filter interrupted may have skipped work: it still
            // ends normally (and a recurring job stays scheduled), but it needs you.
            let stops = engine.scheduled_tasks.count_events(id, "safeguard");
            let (status, result) = if status == "completed" && stops > 0 {
                let times = if stops == 1 {
                    "once".to_owned()
                } else {
                    format!("{stops} times")
                };
                let agent = crate::harness::get(&request.harness)
                    .map_or("The agent", |agent| agent.label());
                ("needs_attention", Some(format!("Finished, but {agent}’s safety filter stopped the agent {times}. Some planned work may have been skipped; review the run.")))
            } else {
                (status, None)
            };
            let stopped = engine
                .scheduled_tasks
                .stop_request(id)
                .filter(|_| status == "cancelled");
            let result = stopped.map(|stop| stop.result().to_owned()).or(result);
            let automation = engine.scheduled_tasks.automation();
            if status == "waiting" {
                let _ = engine.scheduled_tasks.waiting(id);
                // A limit wait resumes on its own: it's a limit notice, not a problem for you.
                if automation.notify_limits {
                    if let Some(task) = engine.scheduled_tasks.task_for_run(id) {
                        crate::platform::notify_to(
                            &format!("Job waiting: {}", task.title),
                            "It hit a usage limit and will pick up again when the limit resets.",
                            &format!("job:{}", task.id),
                        );
                    }
                }
            } else {
                // What a run you stopped had changed is kept for review.
                let changes = if status == "cancelled" && stopped.is_none() {
                    None
                } else {
                    finish_worktree(&engine, id).await
                };
                let result = result.or_else(|| terminal.text.clone());
                if let Ok(Some(task)) = engine.scheduled_tasks.finish(
                    id,
                    status,
                    result.clone().unwrap_or_else(|| "Completed".into()),
                    scheduler::now_epoch(),
                ) {
                    // Stopped because off hours ended: continue in the next window instead.
                    let off_hours_stop =
                        engine.off_hours_stops.lock().unwrap().remove(id) && stopped.is_none();
                    let task = if off_hours_stop && status == "cancelled" {
                        let opens = automation.off_hours.next_start(scheduler::now_epoch() + 60);
                        let reason = format!(
                            "Paused when off hours ended ({}). It continues in the same session when they begin{}.",
                            automation.off_hours.describe(),
                            clock_text(opens)
                        );
                        if automation.notify_limits {
                            crate::platform::notify_to(
                                &format!("Job paused: {}", task.title),
                                &reason,
                                &format!("job:{}", task.id),
                            );
                        }
                        engine
                            .scheduled_tasks
                            .continue_in_off_hours(id, opens, &reason)
                            .ok()
                            .flatten()
                            .unwrap_or(task)
                    } else {
                        notify_finished(
                            &automation,
                            &task,
                            status,
                            result.as_deref(),
                            changes.as_ref(),
                        );
                        task
                    };
                    engine.emit_task(task);
                }
            }
        }
        engine.active_runs.0.lock().unwrap().remove(&run_id);
        engine.emit_run(terminal);
    });
    Ok(())
}

pub fn get_digest(engine: Arc<Engine>) -> serde_json::Value {
    serde_json::json!({
        "task": engine.scheduled_tasks.digest(),
        "runs": engine.scheduled_tasks.digest_runs(400),
        "instructions": engine.scheduled_tasks.digest().and_then(|task| crate::digest::custom_instructions(&task.prompt).map(str::to_owned)),
    })
}

pub fn set_digest(engine: Arc<Engine>, input: DigestInput) -> Result<Task, String> {
    let folder = engine.home.join(".noai").join("digest");
    std::fs::create_dir_all(&folder)
        .map_err(|error| format!("Cannot create digest folder: {error}"))?;
    let project = folder.canonicalize().map_err(|error| error.to_string())?;
    let task = engine
        .scheduled_tasks
        .set_digest(input, project.to_string_lossy().into_owned())?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn run_digest_now(engine: Arc<Engine>) -> Result<Task, String> {
    let task = engine.scheduled_tasks.run_digest_now()?;
    engine.emit_task(task.clone());
    let launcher = engine.clone();
    tokio::spawn(async move {
        run_scheduled_due(&launcher).await;
    });
    Ok(task)
}

pub fn get_resume_jobs(engine: Arc<Engine>) -> Vec<ResumeJob> {
    engine.scheduler.jobs()
}

pub fn get_job_instructions(engine: Arc<Engine>) -> JobInstructions {
    engine.scheduled_tasks.instructions()
}

pub fn set_job_instructions(
    engine: Arc<Engine>,
    input: JobInstructions,
) -> Result<JobInstructions, String> {
    engine.scheduled_tasks.set_instructions(input)
}

pub fn list_scheduled_tasks(engine: Arc<Engine>) -> Vec<Task> {
    engine.scheduled_tasks.list()
}

pub fn get_scheduled_task_runs(engine: Arc<Engine>, id: String) -> Result<Vec<TaskRun>, String> {
    engine.scheduled_tasks.runs(&id)
}

pub fn set_scheduled_task_auto_resume(
    engine: Arc<Engine>,
    id: String,
    enabled: bool,
) -> Result<Task, String> {
    let task = engine.scheduled_tasks.set_auto_resume(&id, enabled)?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn pause_scheduled_task(engine: Arc<Engine>, id: String) -> Result<Task, String> {
    let _guard = engine.launch_gate.0.lock().unwrap();
    let task = engine.scheduled_tasks.pause(&id)?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn resume_scheduled_task(engine: Arc<Engine>, id: String) -> Result<Task, String> {
    let task = engine.scheduled_tasks.resume(&id)?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn create_scheduled_task(
    engine: Arc<Engine>,
    mut input: CreateTaskInput,
) -> Result<Task, String> {
    input.project_path =
        crate::projects::ensure_project_path(Some(input.project_path.clone()), &engine.home)?;
    let task = engine.scheduled_tasks.create(input)?;
    engine.emit_task(task.clone());
    if task
        .next_run_at
        .is_some_and(|at| at <= scheduler::now_epoch())
    {
        let app_for_launch = engine.clone();
        tokio::spawn(async move {
            run_scheduled_due(&app_for_launch).await;
        });
    }
    Ok(task)
}

pub fn edit_scheduled_task(
    engine: Arc<Engine>,
    id: String,
    input: CreateTaskInput,
    expected_last_run_id: Option<String>,
) -> Result<Task, String> {
    let task = engine
        .scheduled_tasks
        .edit(&id, input, expected_last_run_id)?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn retry_scheduled_task(
    engine: Arc<Engine>,
    id: String,
    start_at: u64,
    expected_last_run_id: Option<String>,
) -> Result<Task, String> {
    let _guard = engine.launch_gate.0.lock().unwrap();
    if let Some(run_id) = &expected_last_run_id {
        if engine
            .active_runs
            .snapshot()
            .iter()
            .any(|run| run["runId"] == *run_id)
            || engine
                .scheduler
                .job(run_id)
                .is_some_and(|job| matches!(job.status.as_str(), "waiting" | "running"))
        {
            return Err(
                "This job still has active or waiting work; it cannot be retried in parallel"
                    .into(),
            );
        }
    }
    let task = engine
        .scheduled_tasks
        .retry(&id, start_at, expected_last_run_id)?;
    engine.emit_task(task.clone());
    Ok(task)
}

pub fn cancel_scheduled_task(engine: Arc<Engine>, id: String) -> Result<(), String> {
    let gate = &engine.launch_gate;
    let _guard = gate.0.lock().unwrap();
    let run_id = engine.scheduled_tasks.cancel(&id)?;
    if let Some(run_id) = run_id {
        if let Some(job) = engine.scheduler.job(&run_id) {
            if matches!(
                job.status.as_str(),
                "waiting" | "running" | "needs_attention"
            ) {
                let old = engine.scheduler.cancel(&run_id)?;
                if old.status != "running" {
                    let mut event = cancelled_event(old.run_id, old.conversation_id);
                    engine.scheduler.append_event(&run_id, &mut event)?;
                    engine.emit_run(event);
                }
            }
        }
        engine.active_runs.cancel(&run_id);
    }
    if let Some(task) = engine
        .scheduled_tasks
        .list()
        .into_iter()
        .find(|task| task.id == id)
    {
        engine.emit_task(task);
    }
    Ok(())
}

/// Stops a job's current run and nothing else: a repeating job keeps its
/// schedule. Without `force` the agent is asked to stop and may take a while (or
/// not listen); with it, the agent and its commands are killed.
pub fn stop_scheduled_run(engine: &Arc<Engine>, id: &str, force: bool) -> Result<Task, String> {
    let _guard = engine.launch_gate.0.lock().unwrap();
    let find = || {
        engine
            .scheduled_tasks
            .list()
            .into_iter()
            .find(|task| task.id == id)
            .ok_or_else(|| "Scheduled task not found".to_string())
    };
    let run_id = find()?
        .last_run_id
        .filter(|run_id| engine.scheduled_tasks.launchable(run_id))
        .ok_or("This job has no run in progress.")?;
    let stop = if force {
        StopRequest::Forced
    } else {
        StopRequest::Asked
    };
    let before = engine.scheduled_tasks.request_stop(&run_id, Some(stop))?;
    // Waiting for a limit or a connection: there's no agent to stop, only the retry.
    let waiting = engine
        .scheduler
        .job(&run_id)
        .is_some_and(|job| job.status == "waiting");
    if waiting {
        let old = engine.scheduler.cancel(&run_id)?;
        let mut event = cancelled_event(old.run_id, old.conversation_id);
        engine.scheduler.append_event(&run_id, &mut event)?;
        let _ = engine.scheduled_tasks.append_event(&run_id, &event);
        engine.scheduled_tasks.finish(
            &run_id,
            "cancelled",
            stop.result().into(),
            scheduler::now_epoch(),
        )?;
        engine.emit_run(event);
    } else {
        let sent = if force {
            Some(engine.active_runs.force_stop(&run_id))
                .filter(|found| *found)
                .map(|_| Ok(()))
        } else {
            engine.active_runs.ask_to_stop(&run_id)
        }
        .unwrap_or_else(|| {
            Err("This run is just starting or ending. Try again in a moment.".into())
        });
        if let Err(error) = sent {
            engine.scheduled_tasks.request_stop(&run_id, None)?;
            engine.scheduled_tasks.request_stop(&run_id, before)?;
            return Err(error);
        }
    }
    let task = find()?;
    engine.emit_task(task.clone());
    Ok(task)
}

fn cancelled_event(run_id: String, conversation_id: String) -> RunEvent {
    RunEvent {
        run_id,
        conversation_id,
        kind: "done",
        text: Some("Cancelled".into()),
        resume_id: None,
        retry_at: None,
        event_id: None,
        usage: None,
        output_truncated: false,
        harness: None,
        model: None,
        approval: None,
    }
}

/// Tries a waiting run again on the scheduler's next tick, instead of at its retry time.
pub fn retry_resume_job(engine: Arc<Engine>, job_id: String) -> Result<(), String> {
    engine.scheduler.retry_soon(&job_id).map(|_| ())
}

pub fn cancel_resume_job(engine: Arc<Engine>, job_id: String) -> Result<(), String> {
    let gate = &engine.launch_gate;
    let _guard = gate.0.lock().unwrap();
    let scheduler = &engine.scheduler;
    let previous = scheduler.cancel(&job_id)?;
    if previous.status == "running" && engine.active_runs.cancel(&previous.run_id) {
        return Ok(());
    }
    let mut event = cancelled_event(previous.run_id, previous.conversation_id);
    scheduler.append_event(&job_id, &mut event)?;
    engine.emit_run(event);
    Ok(())
}

pub fn set_background_mode(engine: Arc<Engine>, enabled: bool) -> bool {
    let scheduler = &engine.scheduler;
    scheduler.set_background_mode(enabled);
    scheduler.background_mode()
}

/// Answers an interactive run's approval question with one of its options.
pub fn respond_approval(
    engine: Arc<Engine>,
    run_id: String,
    request_id: serde_json::Value,
    option_id: String,
) -> Result<(), String> {
    let runs = engine.active_runs.0.lock().unwrap();
    let Some((request, stdin)) = runs.get(&run_id).and_then(|run| run.stdin.as_ref()) else {
        return Err("This reply has finished, so it can't take an answer any more.".into());
    };
    let line = crate::harness::require(&request.harness)?
        .approval_reply(request, &request_id, &option_id)
        .ok_or("This agent can't take that answer.")?;
    stdin
        .send(StdinMessage::Line(line))
        .map_err(|_| "The agent has stopped listening.".to_string())
}

pub fn cancel_run(engine: Arc<Engine>, run_id: String) -> Result<(), String> {
    if engine.active_runs.cancel(&run_id) {
        engine.scheduler.remove_queued_chat(&run_id)
    } else {
        Err("Run is not active".into())
    }
}

// Apply at the stdin boundary so scheduled launches, manual retries, and timed
// resumes (including older saved jobs) all receive the same execution context.
// Keep the stored user prompt intact and ordinary interactive chats unchanged.
/// Text pieces streamed by an agent, joined into whole paragraphs: released
/// at each blank line (the chat joins paragraphs with one), before any other
/// event, and at the end of the stream.
fn join_text_deltas(
    request: &RunRequest,
    pending: &mut String,
    events: Vec<RunEvent>,
    finished: bool,
) -> Vec<RunEvent> {
    let mut out = Vec::new();
    let flush = |pending: &mut String, out: &mut Vec<RunEvent>| {
        let text = std::mem::take(pending);
        if !text.trim().is_empty() {
            out.push(RunEvent::new(request, "text", Some(text.trim().to_owned())));
        }
    };
    for event in events {
        if event.kind == "text" {
            pending.push_str(event.text.as_deref().unwrap_or(""));
            if let Some(cut) = pending.rfind("\n\n") {
                let rest = pending.split_off(cut + 2);
                flush(pending, &mut out);
                *pending = rest;
            }
        } else {
            flush(pending, &mut out);
            out.push(event);
        }
    }
    if finished {
        flush(pending, &mut out);
    }
    out
}

fn execution_prompt(prompt: &str, scheduled_run_id: Option<&str>) -> String {
    if scheduled_run_id.is_some() {
        format!(
            "{}\n\n--- Job instructions ---\n\n{}",
            include_str!("unattended-job.md").trim(),
            prompt
        )
    } else {
        prompt.to_owned()
    }
}

async fn execute(
    engine: &Arc<Engine>,
    request: &RunRequest,
    mut child: tokio::process::Child,
    cancel_rx: oneshot::Receiver<()>,
    resume_job_id: Option<&str>,
    scheduled_run_id: Option<&str>,
) -> ExecutionOutcome {
    let mut cancel_rx = cancel_rx;
    // Keep the computer from sleeping until this agent process exits.
    let _awake = crate::platform::keep_awake(child.id().unwrap_or_default());
    let Some(mut stdin) = child.stdin.take() else {
        kill_tree(child.id());
        let _ = child.wait().await;
        return ExecutionOutcome::terminal(RunEvent::new(
            request,
            "error",
            Some("CLI stdin unavailable".into()),
        ));
    };
    let prompt = execution_prompt(&request.prompt, scheduled_run_id);
    let prompt = crate::harness::get(&request.harness)
        .map_or_else(|| prompt.clone(), |harness| harness.stdin(request, &prompt));
    let write_result = tokio::select! {
        _ = &mut cancel_rx => {
            kill_tree(child.id());
            let _ = child.wait().await;
            return ExecutionOutcome::terminal(RunEvent::new(request, "done", Some("Cancelled".into())));
        }
        result = stdin.write_all(prompt.as_bytes()) => result,
    };
    if let Err(error) = write_result {
        kill_tree(child.id());
        let _ = child.wait().await;
        // Asked to stop before it had read its instructions.
        if engine.active_runs.stopping(&request.run_id) {
            return ExecutionOutcome::terminal(RunEvent::new(
                request,
                "done",
                Some("Cancelled".into()),
            ));
        }
        return ExecutionOutcome::terminal(RunEvent::new(
            request,
            "error",
            Some(format!("Cannot send prompt: {error}")),
        ));
    }
    // An interactive run keeps stdin open: a writer task sends protocol
    // replies and approval answers, and closes it when the turn ends.
    let harness = crate::harness::get(&request.harness);
    let interactive = request.interactive && harness.is_some_and(|agent| agent.approvals());
    let replies = if interactive {
        let (sender, mut receiver) = mpsc::unbounded_channel::<StdinMessage>();
        tokio::spawn(async move {
            while let Some(message) = receiver.recv().await {
                match message {
                    StdinMessage::Line(line) => {
                        let line = format!("{}\n", line.trim_end());
                        if stdin.write_all(line.as_bytes()).await.is_err()
                            || stdin.flush().await.is_err()
                        {
                            break;
                        }
                    }
                    StdinMessage::Close => break,
                }
            }
        });
        if let Some(run) = engine
            .active_runs
            .0
            .lock()
            .unwrap()
            .get_mut(&request.run_id)
        {
            run.stdin = Some((request.clone(), sender.clone()));
        }
        Some(sender)
    } else {
        drop(stdin);
        None
    };

    let Some(stdout) = child.stdout.take() else {
        kill_tree(child.id());
        let _ = child.wait().await;
        return ExecutionOutcome::terminal(RunEvent::new(
            request,
            "error",
            Some("CLI stdout unavailable".into()),
        ));
    };
    let Some(stderr) = child.stderr.take() else {
        kill_tree(child.id());
        let _ = child.wait().await;
        return ExecutionOutcome::terminal(RunEvent::new(
            request,
            "error",
            Some("CLI stderr unavailable".into()),
        ));
    };

    let output_app = engine.clone();
    let output_request = request.clone();
    let output_job_id = resume_job_id.map(str::to_owned);
    let output_scheduled_id = scheduled_run_id.map(str::to_owned);
    let output = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        let mut summary = StreamSummary::default();
        let mut sessions = HashSet::new();
        let agent = crate::harness::get(&output_request.harness);
        // Agents that stream text in small pieces: joined into paragraphs here.
        let deltas = agent.is_some_and(|agent| agent.streams_text_deltas());
        let mut pending_text = String::new();
        loop {
            let next = lines.next_line().await;
            let finished = !matches!(next, Ok(Some(_)));
            let line = match next {
                Ok(Some(line)) => line,
                _ => String::new(),
            };
            // Interactive runs: answer the CLI's protocol, and close stdin when the turn ends.
            if let (false, Some(replies), Some(agent)) = (finished, &replies, agent) {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                    for reply in agent.respond(&output_request, &value) {
                        let _ = replies.send(StdinMessage::Line(reply));
                    }
                    if agent.turn_finished(&output_request, &value) {
                        let _ = replies.send(StdinMessage::Close);
                    }
                }
            }
            let parsed = if finished {
                Vec::new()
            } else {
                adapters::parse_line(&output_request, &line)
            };
            let parsed = if deltas {
                join_text_deltas(&output_request, &mut pending_text, parsed, finished)
            } else {
                parsed
            };
            for mut event in parsed {
                if event.kind == "session"
                    && !event
                        .resume_id
                        .as_ref()
                        .is_some_and(|id| sessions.insert(id.clone()))
                {
                    continue;
                }
                if event.kind == "error" {
                    if summary.parsed_error.is_none() {
                        summary.parsed_error =
                            Some(event.text.unwrap_or_else(|| "CLI reported an error".into()));
                    }
                } else {
                    if event.kind == "session" {
                        summary.resume_id = event.resume_id.clone();
                    }
                    if event.kind == "usage" {
                        if let Some(usage) = &event.usage {
                            if let Some(retry) = adapters::classify_structured_quota(
                                &output_request.harness,
                                usage,
                                scheduler::now_epoch(),
                            ) {
                                if summary
                                    .structured_retry
                                    .as_ref()
                                    .is_none_or(|old| retry.0 > old.0)
                                {
                                    summary.structured_retry = Some(retry);
                                }
                            }
                        }
                    }
                    if matches!(event.kind, "text" | "activity") {
                        summary.activity_seen = true;
                    }
                    if event.kind == "reconnecting" {
                        summary.reconnecting = event.text.clone();
                    } else if matches!(
                        event.kind,
                        "text" | "activity" | "reasoning" | "tool_output"
                    ) {
                        summary.reconnecting = None;
                    }
                    if let Some(id) = &output_job_id {
                        if let Err(error) = output_app.scheduler.append_event(id, &mut event) {
                            summary.journal_error = Some(error);
                        }
                    } else {
                        summary.next_event_id += 1;
                        event.event_id = Some(summary.next_event_id);
                    }
                    if let Some(id) = &output_scheduled_id {
                        if let Err(error) = output_app.scheduled_tasks.append_event(id, &event) {
                            summary.journal_error = Some(error);
                        }
                    }
                    summary.events.push(event.clone());
                    output_app.emit_run(event);
                }
            }
            if finished {
                break;
            }
        }
        summary
    });
    let notice_request = request.clone();
    let errors = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        let mut last_error = String::new();
        let mut notices: Vec<String> = Vec::new();
        let harness = crate::harness::get(&notice_request.harness);
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() {
                last_error = line.chars().take(1000).collect();
                if let Some(notice) =
                    harness.and_then(|agent| agent.stderr_notice(&notice_request, &line))
                {
                    if !notices.contains(&notice) {
                        notices.push(notice);
                    }
                }
            }
        }
        (last_error, notices)
    });

    let pid = child.id();
    let (cancelled, exit_result) = tokio::select! {
        _ = cancel_rx => {
            kill_tree(child.id());
            (true, child.wait().await)
        }
        result = child.wait() => (false, result)
    };
    // An agent that was asked to stop has, whatever its exit code says.
    let asked = engine.active_runs.stopping(&request.run_id);
    let cancelled = cancelled || asked;
    if asked {
        // A command it left behind can hold its output open: end that too.
        let closed = async {
            while !(output.is_finished() && errors.is_finished()) {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        };
        if tokio::time::timeout(LEFTOVER_WAIT, closed).await.is_err() {
            kill_tree(pid);
        }
    }
    let mut summary = output.await.unwrap_or_default();
    let (stderr, notices) = errors.await.unwrap_or_default();
    // Warnings the CLI printed on stderr, shown with the run even when it succeeds.
    for text in notices {
        let mut event = RunEvent::new(request, "notice", Some(text));
        if let Some(id) = resume_job_id {
            let _ = engine.scheduler.append_event(id, &mut event);
        } else {
            summary.next_event_id += 1;
            event.event_id = Some(summary.next_event_id);
        }
        if let Some(id) = scheduled_run_id {
            let _ = engine.scheduled_tasks.append_event(id, &event);
        }
        summary.events.push(event.clone());
        engine.emit_run(event);
    }
    let terminal = if let Some(error) = &summary.journal_error {
        RunEvent::new(
            request,
            "error",
            Some(format!("Cannot save run output: {error}")),
        )
    } else {
        let mut terminal = terminal_event(
            request,
            cancelled,
            exit_result,
            summary.parsed_error.clone(),
            stderr,
        );
        // Failing while it was reconnecting is a lost connection, whatever the
        // last line says: keep what it was retrying so the run waits and retries.
        if terminal.kind == "error" {
            if let Some(retrying) = &summary.reconnecting {
                let text = terminal.text.take().unwrap_or_default();
                terminal.text = Some(if text.trim().is_empty() {
                    retrying.clone()
                } else {
                    format!("{text}\n{retrying}")
                });
            }
        }
        terminal
    };
    ExecutionOutcome {
        terminal,
        resume_id: summary.resume_id,
        activity_seen: summary.activity_seen,
        events: summary.events,
        structured_retry: summary.structured_retry,
    }
}

/// How long commands left behind by an agent that stopped when asked get to end.
const LEFTOVER_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Default)]
struct StreamSummary {
    parsed_error: Option<String>,
    /// The agent's latest "Reconnecting…" line, cleared once it carries on.
    reconnecting: Option<String>,
    journal_error: Option<String>,
    resume_id: Option<String>,
    activity_seen: bool,
    events: Vec<RunEvent>,
    next_event_id: u64,
    structured_retry: Option<(u64, String)>,
}

struct ExecutionOutcome {
    terminal: RunEvent,
    resume_id: Option<String>,
    activity_seen: bool,
    events: Vec<RunEvent>,
    structured_retry: Option<(u64, String)>,
}

impl ExecutionOutcome {
    fn terminal(terminal: RunEvent) -> Self {
        Self {
            terminal,
            resume_id: None,
            activity_seen: false,
            events: Vec::new(),
            structured_retry: None,
        }
    }
}

async fn finish_run(
    engine: &Arc<Engine>,
    request: &RunRequest,
    outcome: ExecutionOutcome,
    resume_job_id: Option<&str>,
    start_fingerprint: Option<String>,
) -> RunEvent {
    let scheduler = &engine.scheduler;
    let mut terminal = outcome.terminal;
    if resume_job_id.is_some_and(|id| {
        scheduler
            .job(id)
            .is_some_and(|job| job.status == "cancelled")
    }) {
        terminal = RunEvent::new(request, "done", Some("Cancelled".into()));
    }
    observe_limits(
        engine,
        request,
        &terminal,
        outcome.structured_retry.as_ref(),
    );
    if terminal.kind == "error" && request.auto_resume {
        let text_quota = terminal.text.as_deref().and_then(|message| {
            adapters::classify_timed_quota(&request.harness, message, scheduler::now_epoch())
        });
        let timed_quota = match (text_quota, outcome.structured_retry) {
            (Some(text), Some(structured)) => Some(if structured.0 > text.0 {
                structured
            } else {
                text
            }),
            (Some(text), None) => Some(text),
            (None, structured) => structured,
        };
        // No internet, a dropped connection or the service being down: try again
        // after a short wait, longer with each attempt, like a timed limit.
        let provider_retry =
            timed_quota.map(|(reset, reason)| (scheduler::after_reset(reset), reason));
        let connection_retry = provider_retry.is_none();
        let retry = provider_retry.or_else(|| {
            terminal
                .text
                .as_deref()
                .filter(|message| adapters::connection_failure(message))
                .map(|message| {
                    let attempts = scheduler.job(&request.run_id).map_or(1, |job| job.attempts);
                    let first_line = message.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("");
                    let detail: String = first_line.chars().take(160).collect();
                    (
                        adapters::connection_retry_at(attempts, scheduler::now_epoch()),
                        format!("{}: the agent couldn’t reach its service ({detail}). Noai will try again automatically.", adapters::CONNECTION_REASON),
                    )
                })
        });
        if let Some((retry_at, reason)) = retry {
            if let Some(fingerprint) = start_fingerprint {
                // Some agents (Gemini) only save a session once it has a reply, so a
                // run that couldn't reach its service before doing anything continues
                // the session it started from instead, or starts afresh.
                let unsaved = connection_retry
                    && !outcome.activity_seen
                    && crate::harness::get(&request.harness)
                        .is_some_and(|agent| !agent.saves_session_before_reply());
                let resume_id = if !unsaved {
                    outcome.resume_id.or_else(|| request.resume_id.clone())
                } else {
                    request.resume_id.clone()
                };
                if resume_id.is_some() || !outcome.activity_seen {
                    match scheduler.waiting(scheduler::WaitingInput {
                        request,
                        resume_id: resume_id.clone(),
                        activity_seen: outcome.activity_seen,
                        fingerprint,
                        reason: reason.clone(),
                        retry_at,
                        initial_events: &outcome.events,
                    }) {
                        Ok(job) => {
                            let mut waiting = RunEvent::new(request, "waiting", Some(reason));
                            waiting.retry_at = job.retry_at;
                            waiting.resume_id = resume_id;
                            if let Err(error) = scheduler.append_event(&job.id, &mut waiting) {
                                let _ = scheduler.finish(
                                    &job.id,
                                    "needs_attention",
                                    format!("Cannot save waiting event: {error}"),
                                );
                                terminal = RunEvent::new(
                                    request,
                                    "error",
                                    Some(format!("Cannot save automatic resume: {error}")),
                                );
                            } else {
                                return waiting;
                            }
                        }
                        Err(error) => {
                            terminal = RunEvent::new(
                                request,
                                "error",
                                Some(format!("Automatic resume needs attention: {error}")),
                            );
                        }
                    }
                } else {
                    terminal = RunEvent::new(request, "error", Some("Automatic retry skipped: this run did work but left no saved session to continue safely".into()));
                }
            } else {
                // Noai has never read this agent's account (say, set up while offline).
                let offline = terminal
                    .text
                    .as_deref()
                    .is_some_and(adapters::connection_failure);
                terminal = RunEvent::new(
                    request,
                    "error",
                    Some(if offline {
                        format!("{}: the agent couldn’t reach its service, and Noai hasn’t been able to check which account it uses, so it won’t retry by itself. Run it again once you’re online.", adapters::CONNECTION_REASON)
                    } else {
                        "Automatic retry skipped: the account couldn’t be verified".into()
                    }),
                );
            }
        }
    }
    if let Some(id) = resume_job_id {
        let (status, reason) = if terminal.kind == "done" {
            if terminal.text.as_deref() == Some("Cancelled") {
                ("cancelled", "Cancelled".to_string())
            } else {
                ("completed", "Completed".to_string())
            }
        } else {
            (
                "needs_attention",
                terminal.text.clone().unwrap_or_else(|| "Run failed".into()),
            )
        };
        if let Err(error) = scheduler.finish(id, status, reason) {
            terminal = RunEvent::new(
                request,
                "error",
                Some(format!("Cannot update resume journal: {error}")),
            );
        }
        if let Err(error) = scheduler.append_event(id, &mut terminal) {
            terminal = RunEvent::new(
                request,
                "error",
                Some(format!("Cannot save terminal event: {error}")),
            );
        }
    }
    terminal
}

/// The next moment any job is due: a scheduled run or a rate-limit retry.
fn next_due(engine: &Engine) -> Option<u64> {
    let retries = engine
        .scheduler
        .jobs()
        .into_iter()
        .filter(|job| job.status == "waiting")
        .filter_map(|job| job.retry_at);
    engine
        .scheduled_tasks
        .next_due()
        .into_iter()
        .chain(retries)
        .min()
}

/// When to ask the OS to wake the computer: a minute before the next job.
/// Nothing when wake-ups are off or the job is only a few minutes away (the
/// computer is awake now, and a run in progress keeps it awake).
fn wake_target(next_due: Option<u64>, now: u64, enabled: bool) -> Option<u64> {
    next_due
        .filter(|due| enabled && *due > now + 180)
        .map(|due| due - 60)
}

/// After a wake-up the computer must not doze off again before the job
/// starts, so while waking is on it is held awake for the last few minutes
/// before anything is due. A job every few minutes keeps it awake throughout.
fn hold_until_due(next_due: Option<u64>, now: u64, enabled: bool) -> bool {
    enabled && next_due.is_some_and(|due| due <= now + 180)
}

/// Keeps the OS wake-up pointed at the next job. Whether wake-ups are allowed
/// is rechecked each minute, so turning it on in Settings applies quickly.
#[derive(Default)]
struct WakePlan {
    enabled: bool,
    checked_at: u64,
    current: Option<u64>,
    failed: bool,
    /// Held from shortly before a job until it starts (the run then holds its own).
    hold: Option<crate::platform::KeepAwake>,
}

impl WakePlan {
    async fn update(&mut self, engine: &Engine, now: u64) {
        if now >= self.checked_at + 60 {
            self.checked_at = now;
            self.enabled = tokio::task::spawn_blocking(crate::platform::wake_enabled)
                .await
                .unwrap_or(false);
        }
        let due = next_due(engine);
        if hold_until_due(due, now, self.enabled) {
            if self.hold.is_none() {
                self.hold = crate::platform::keep_awake(std::process::id());
            }
        } else {
            self.hold = None;
        }
        let target = wake_target(due, now, self.enabled);
        if target == self.current || (!self.enabled && self.current.is_none()) {
            return;
        }
        match tokio::task::spawn_blocking(move || crate::platform::set_wake(target)).await {
            Ok(Ok(())) => {
                self.current = target;
                self.failed = false;
            }
            Ok(Err(error)) if !self.failed => {
                self.failed = true;
                eprintln!("Noai: could not schedule a wake-up: {error}");
            }
            _ => {}
        }
    }
}

fn reconcile_stopped_resumes(engine: &Engine) {
    for task in engine.scheduled_tasks.list() {
        if task.status != "running" {
            continue;
        }
        let Some(id) = task.last_run_id.as_deref() else {
            continue;
        };
        let Some(job) = engine.scheduler.job(id) else {
            continue;
        };
        if job.status != "needs_attention" || engine.active_runs.0.lock().unwrap().contains_key(id)
        {
            continue;
        }
        match engine
            .scheduled_tasks
            .stopped_resume(id, &job.reason, job.updated_at)
        {
            Ok(Some(updated)) => engine.emit_task(updated),
            Ok(None) => {}
            Err(error) => eprintln!("Cannot reconcile stopped resume: {error}"),
        }
    }
}

pub fn start_scheduler(engine: Arc<Engine>) {
    reconcile_stopped_resumes(&engine);
    for chat in engine.scheduler.queued_chats() {
        match reserve_run(&engine, &chat.request, None) {
            Ok(cancel) => {
                let _ = launch_reserved(
                    engine.clone(),
                    chat.request,
                    None,
                    None,
                    chat.fingerprint,
                    cancel,
                    true,
                );
            }
            Err(error) => {
                if let Err(error) = engine.scheduler.remove_queued_chat(&chat.request.run_id) {
                    eprintln!("Cannot clear queued chat: {error}");
                }
                engine.emit_run(RunEvent::new(&chat.request, "error", Some(error)));
            }
        }
    }
    let queued = engine.scheduled_tasks.queued_launches();
    tokio::spawn(async move {
        for launch in queued {
            let id = launch.request.run_id.clone();
            if let Err(error) = start_run_impl(
                engine.clone(),
                launch.request,
                None,
                Some(id.clone()),
                launch.fingerprint,
            ) {
                if let Ok(Some(task)) = engine.scheduled_tasks.finish(
                    &id,
                    "needs_attention",
                    error,
                    scheduler::now_epoch(),
                ) {
                    engine.emit_task(task);
                }
            }
        }
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(10));
        let mut wake = WakePlan::default();
        loop {
            interval.tick().await;
            let now = scheduler::now_epoch();
            wake.update(&engine, now).await;
            run_scheduled_due(&engine).await;
            enforce_off_hours(&engine, now);
            let claims = match engine.scheduler.claim_due(now) {
                Ok(claims) => claims,
                Err(error) => {
                    eprintln!("Noai scheduler: {error}");
                    continue;
                }
            };
            for job in engine
                .scheduler
                .jobs()
                .into_iter()
                .filter(|job| job.status == "needs_attention" && job.updated_at == now)
            {
                let mut event = RunEvent::new(
                    &RunRequest {
                        run_id: job.run_id.clone(),
                        conversation_id: job.conversation_id.clone(),
                        harness: job.harness.clone(),
                        model: job.model.clone(),
                        project_path: job.project_path.clone(),
                        prompt: String::new(),
                        resume_id: None,
                        auto_resume: true,
                        dangerously_bypass_permissions: job.dangerously_bypass_permissions,
                        permissions: job.permissions,
                        interactive: false,
                    },
                    "error",
                    Some(job.reason.clone()),
                );
                if engine.scheduler.append_event(&job.id, &mut event).is_ok() {
                    engine.emit_run(event);
                }
            }
            for claim in claims {
                let id = claim.job.id.clone();
                if engine
                    .scheduler
                    .job(&id)
                    .is_none_or(|job| job.status != "running")
                {
                    continue;
                }
                let current_fingerprint =
                    providers::refresh_account_fingerprint(&claim.request.harness).await;
                if engine
                    .scheduler
                    .job(&id)
                    .is_none_or(|job| job.status != "running")
                {
                    continue;
                }
                if current_fingerprint.as_deref() != Some(&claim.account_fingerprint) {
                    let reason =
                        "Account identity changed or could not be verified; review before resuming"
                            .to_string();
                    let _ = engine
                        .scheduler
                        .finish(&id, "needs_attention", reason.clone());
                    let mut event = RunEvent::new(&claim.request, "error", Some(reason));
                    if engine.scheduler.append_event(&id, &mut event).is_ok() {
                        engine.emit_run(event);
                    }
                    continue;
                }
                if engine
                    .scheduler
                    .job(&id)
                    .is_none_or(|job| job.status != "running")
                {
                    continue;
                }
                let scheduled = engine
                    .scheduled_tasks
                    .task_for_run(&claim.request.run_id)
                    .is_some();
                let reserve = if scheduled {
                    engine.scheduled_tasks.automation().reserve_percent
                } else {
                    None
                };
                let usage_hold = launch_usage_hold(
                    &claim.request.harness,
                    claim.request.model.as_deref(),
                    reserve,
                )
                .await;
                if engine
                    .scheduler
                    .job(&id)
                    .is_none_or(|job| job.status != "running")
                {
                    continue;
                }
                if let Some((retry_at, reason)) = usage_hold {
                    match engine.scheduler.defer_claim(&id, retry_at, reason.clone()) {
                        Ok(job) => {
                            let mut waiting =
                                RunEvent::new(&claim.request, "waiting", Some(reason));
                            waiting.retry_at = job.retry_at;
                            waiting.resume_id = claim.request.resume_id.clone();
                            if engine.scheduler.append_event(&id, &mut waiting).is_ok() {
                                if scheduled {
                                    let _ = engine
                                        .scheduled_tasks
                                        .append_event(&claim.request.run_id, &waiting);
                                }
                                engine.emit_run(waiting);
                            }
                        }
                        Err(error) => {
                            let _ = engine
                                .scheduler
                                .finish(&id, "needs_attention", error.clone());
                            let mut event = RunEvent::new(&claim.request, "error", Some(error));
                            if engine.scheduler.append_event(&id, &mut event).is_ok() {
                                engine.emit_run(event);
                            }
                        }
                    }
                    continue;
                }
                let mut resumed = RunEvent::new(&claim.request, "resumed", None);
                if let Err(error) = engine.scheduler.append_event(&id, &mut resumed) {
                    let _ = engine.scheduler.finish(&id, "needs_attention", error);
                    continue;
                }
                if scheduled {
                    if let Err(error) = engine
                        .scheduled_tasks
                        .append_event(&claim.request.run_id, &resumed)
                    {
                        eprintln!("Noai could not record a scheduled resume: {error}");
                    }
                }
                engine.emit_run(resumed);
                if let Err(error) = start_run_impl(
                    engine.clone(),
                    claim.request.clone(),
                    Some(id.clone()),
                    None,
                    current_fingerprint,
                ) {
                    let _ = engine
                        .scheduler
                        .finish(&id, "needs_attention", error.clone());
                    let mut event = RunEvent::new(&claim.request, "error", Some(error));
                    if engine.scheduler.append_event(&id, &mut event).is_ok() {
                        engine.emit_run(event);
                    }
                } else if engine
                    .scheduler
                    .job(&id)
                    .is_some_and(|job| job.status == "cancelled")
                {
                    engine.active_runs.cancel(&claim.request.run_id);
                }
            }
            reconcile_stopped_resumes(&engine);
        }
    });
}

/// A usage window over the budget line.
struct BudgetHold {
    label: String,
    used: f64,
    resets_at: Option<u64>,
}

async fn reserve_hold(
    harness: &str,
    model: Option<&str>,
    reserve_percent: Option<u8>,
) -> Option<(u64, String)> {
    let reserve = reserve_percent?;
    let stop_at = f64::from(100 - reserve);
    budget_hold(harness, model, stop_at).await.map(|hold| {
        let now = scheduler::now_epoch();
        let (until, timing) = match hold.resets_at.filter(|at| *at > now) {
            Some(reset) => (
                scheduler::after_reset(reset),
                format!("The provider reports a reset{}.", clock_text(reset)),
            ),
            None => (
                now + 1800,
                "Reset time unknown. Noai checks again in 30 minutes.".into(),
            ),
        };
        (
            until,
            format!(
                "Held by your usage budget: {} is {}% used, and jobs stop at {}%. {timing}",
                hold.label,
                hold.used.round(),
                stop_at
            ),
        )
    })
}

async fn launch_usage_hold(
    harness: &str,
    model: Option<&str>,
    reserve: Option<u8>,
) -> Option<(u64, String)> {
    if let Some(hold) = custom_limit_hold(harness, model) {
        return Some(hold);
    }
    match explicit_reset_hold(harness).await {
        Some(hold) => Some(hold),
        None => reserve_hold(harness, model, reserve).await,
    }
}

/// A limit you set on Accounts is used up: wait for its window to reset.
fn custom_limit_used(harness: &str, model: Option<&str>) -> Option<(u64, String)> {
    let metrics = crate::local_metrics::merge(Vec::new());
    let records = metrics["records"].as_array()?;
    crate::custom_limits::hold(harness, model, records, scheduler::now_epoch())
}

fn custom_limit_hold(harness: &str, model: Option<&str>) -> Option<(u64, String)> {
    let (reset, label) = custom_limit_used(harness, model)?;
    Some((
        reset,
        format!(
            "{} {} is used up. It starts after it resets{}.",
            crate::rate_gate::WAIT_PREFIX,
            label,
            clock_text(reset)
        ),
    ))
}

async fn explicit_reset_hold(harness: &str) -> Option<(u64, String)> {
    // Cheap: reads what the agent already reported, never a new paid call.
    providers::refresh_timed_limit_reset(harness, scheduler::now_epoch())
        .await
        .map(|reset| {
            (
                scheduler::after_reset(reset),
                format!(
                    "{} a usage limit is used up. It starts after it resets{}.",
                    crate::rate_gate::WAIT_PREFIX,
                    clock_text(reset)
                ),
            )
        })
}

/// Usage snapshots are reused for two minutes so a batch of due jobs asks once.
type UsageCache = HashMap<String, (u64, providers::ProviderUsageSnapshot)>;
static USAGE_CACHE: std::sync::LazyLock<Mutex<UsageCache>> =
    std::sync::LazyLock::new(Mutex::default);

async fn budget_hold(harness: &str, model: Option<&str>, stop_at: f64) -> Option<BudgetHold> {
    let agent = crate::harness::get(harness)?;
    // Agents whose windows span providers give only the job's model's windows.
    let scoped = agent.job_usage(model.map(str::to_owned));
    let key = match scoped {
        Some(_) => format!("{harness}\n{}", model.unwrap_or_default()),
        None => harness.to_owned(),
    };
    let now = scheduler::now_epoch();
    let cached = USAGE_CACHE
        .lock()
        .unwrap()
        .get(&key)
        .filter(|(at, _)| now.saturating_sub(*at) < 120)
        .map(|(_, snapshot)| snapshot.clone());
    let mut snapshot = match cached {
        Some(snapshot) => snapshot,
        None => {
            let fresh = match scoped {
                Some(scoped) => scoped.await,
                None => agent.usage().await,
            };
            USAGE_CACHE
                .lock()
                .unwrap()
                .insert(key, (now, fresh.clone()));
            fresh
        }
    };
    providers::expire_windows(std::slice::from_mut(&mut snapshot), scheduler::now_epoch());
    // Every limit over the line must reset before the job may start: wait for the last.
    snapshot
        .windows
        .into_iter()
        .filter(|window| window.used_percent.is_some_and(|used| used >= stop_at))
        .map(|window| BudgetHold {
            label: window.label,
            used: window.used_percent.unwrap_or(100.0),
            resets_at: window.resets_at,
        })
        .max_by_key(|hold| hold.resets_at.unwrap_or(u64::MAX))
}

/// Points the run at its own worktree (a resumed run continues in the last one).
/// Not a git repository, or no commits yet: the run works in the folder as before.
async fn prepare_worktree(engine: &Arc<Engine>, task: &Task, request: &mut RunRequest) {
    let reuse = request
        .resume_id
        .is_some()
        .then(|| engine.scheduled_tasks.resumable_worktree(&task.id))
        .flatten()
        .filter(|tree| std::path::Path::new(&tree.workdir).exists());
    let tree = match reuse {
        Some(mut tree) => {
            tree.review = "running".into();
            Ok(tree)
        }
        None => {
            let project = std::path::PathBuf::from(&task.project_path);
            let under =
                crate::platform::app_data_dir().map(|dir| dir.join("worktrees").join(&task.id));
            let (title, run_id, at) = (
                task.title.clone(),
                request.run_id.clone(),
                scheduler::now_epoch(),
            );
            tokio::task::spawn_blocking(move || {
                crate::worktrees::create(&project, &under?, &title, &run_id, at)
            })
            .await
            .unwrap_or_else(|error| Err(error.to_string()))
        }
    };
    match tree {
        Ok(tree) => {
            request.project_path = tree.workdir.clone();
            let note = format!("Working on branch {} in a separate copy. Open the working folder from the run to review the branch.", tree.branch);
            let _ = engine
                .scheduled_tasks
                .set_run_worktree(&request.run_id, tree);
            let _ = engine.scheduled_tasks.append_event(
                &request.run_id,
                &RunEvent::new(request, "notice", Some(note)),
            );
        }
        Err(error) => {
            let note = format!("Working directly in your folder: {error}.");
            let _ = engine.scheduled_tasks.append_event(
                &request.run_id,
                &RunEvent::new(request, "notice", Some(note)),
            );
        }
    }
}

/// Commits a finished run's worktree and records what changed.
async fn finish_worktree(engine: &Arc<Engine>, run_id: &str) -> Option<crate::worktrees::Worktree> {
    let (title, mut tree) = engine
        .scheduled_tasks
        .run_worktree(run_id)
        .filter(|(_, tree)| tree.review == "running")?;
    let tree = tokio::task::spawn_blocking(move || {
        crate::worktrees::finish(&mut tree, &format!("Noai job: {title}"));
        tree
    })
    .await
    .ok()?;
    let _ = engine
        .scheduled_tasks
        .set_run_worktree(run_id, tree.clone());
    Some(tree)
}

fn notify_finished(
    automation: &crate::scheduled_tasks::AutomationSettings,
    task: &Task,
    status: &str,
    text: Option<&str>,
    changes: Option<&crate::worktrees::Worktree>,
) {
    let digest = task.kind.as_deref() == Some(crate::scheduled_tasks::DIGEST_KIND);
    match status {
        "completed" if automation.notify_finished => {
            let body = match changes {
                Some(tree) if tree.review == "pending" => format!(
                    "{} file{} changed. Open the working folder from the run to review the branch.",
                    tree.files,
                    if tree.files == 1 { "" } else { "s" }
                ),
                Some(_) => "Finished without changing any files.".to_owned(),
                None if digest => "Your morning report is ready.".to_owned(),
                None => "Finished.".to_owned(),
            };
            crate::platform::notify_to(
                if digest {
                    "Daily digest ready"
                } else {
                    &task.title
                },
                &body,
                &if digest {
                    "digest".to_owned()
                } else {
                    format!("job:{}", task.id)
                },
            );
        }
        "needs_attention" | "failed" | "permission_required"
            if digest && automation.notify_problems =>
        {
            crate::platform::notify_to(
                "Daily digest · Partial report",
                text.unwrap_or("The summary was unavailable. Open the digest for local metrics."),
                "digest",
            );
        }
        "needs_attention" | "failed" if automation.notify_problems => {
            crate::platform::notify_to(
                &format!("Job needs you: {}", task.title),
                text.unwrap_or("The run stopped with an error."),
                &format!("job:{}", task.id),
            );
        }
        _ => {}
    }
}

// ---- Automation settings and Changes, for the app ------------------------------

pub fn get_automation(engine: Arc<Engine>) -> crate::scheduled_tasks::AutomationSettings {
    engine.scheduled_tasks.automation()
}

pub fn set_automation(
    engine: Arc<Engine>,
    input: crate::scheduled_tasks::AutomationSettings,
) -> Result<crate::scheduled_tasks::AutomationSettings, String> {
    engine.scheduled_tasks.set_automation(input)
}

pub fn list_changes(engine: Arc<Engine>) -> Vec<serde_json::Value> {
    engine.scheduled_tasks.changes()
}

pub fn change_diff(engine: Arc<Engine>, run_id: String) -> Result<String, String> {
    let (_, tree) = engine
        .scheduled_tasks
        .run_worktree(&run_id)
        .ok_or("No changes for that run")?;
    crate::worktrees::diff(&tree)
}

/// Merge, publish (push and open a pull request) or discard a run's changes.
pub fn review_change(
    engine: Arc<Engine>,
    run_id: String,
    action: String,
) -> Result<serde_json::Value, String> {
    let (title, mut tree) = engine
        .scheduled_tasks
        .run_worktree(&run_id)
        .ok_or("No changes for that run")?;
    if tree.review != "pending" && !(action == "discard" && tree.review == "published") {
        return Err("These changes were already handled.".into());
    }
    let url = match action.as_str() {
        "merge" => crate::worktrees::merge(&mut tree, &title).map(|_| None)?,
        "publish" => Some(crate::worktrees::publish(&mut tree)?),
        "discard" => {
            crate::worktrees::discard(&mut tree);
            None
        }
        _ => return Err("Unknown action".into()),
    };
    engine
        .scheduled_tasks
        .set_run_worktree(&run_id, tree.clone())?;
    if let Some(task) = engine.scheduled_tasks.task_for_run(&run_id) {
        engine.emit_task(task);
    }
    Ok(serde_json::json!({ "worktree": tree, "url": url }))
}

/// Updates the agent's Go / Wait / Stop light from how a run ended, and tells
/// you when it turns amber or red.
fn observe_limits(
    engine: &Arc<Engine>,
    request: &RunRequest,
    terminal: &RunEvent,
    structured_retry: Option<&(u64, String)>,
) {
    use crate::rate_gate::Signal;
    let now = scheduler::now_epoch();
    let signal = match terminal.kind {
        "done" if terminal.text.as_deref() != Some("Cancelled") => Signal::Ok,
        "error" => {
            let from_text = terminal
                .text
                .as_deref()
                .and_then(|message| adapters::limit_signal(&request.harness, message, now));
            match (from_text, structured_retry) {
                // A structured reset is the most precise; keep the later one.
                (Some(Signal::Timed { reset, reason }), Some((at, _))) => Signal::Timed {
                    reset: reset.max(*at),
                    reason,
                },
                (Some(signal), _) => signal,
                (None, Some((at, reason))) => Signal::Timed {
                    reset: *at,
                    reason: reason.clone(),
                },
                (None, None) => return,
            }
        }
        _ => return,
    };
    let limited_model = request.model.as_deref().filter(|model| {
        structured_retry.is_none()
            && matches!(signal, Signal::Timed { .. })
            && terminal.text.as_deref().is_some_and(|text| {
                crate::harness::get(&request.harness)
                    .is_some_and(|agent| agent.quota_on_model(text, model))
            })
    });
    let key = limited_model.map(|model| crate::rate_gate::model_key(&request.harness, model));
    let Some(gate) =
        engine
            .rate_gates
            .observe(key.as_deref().unwrap_or(&request.harness), signal, now)
    else {
        return;
    };
    let label = crate::harness::get(&request.harness).map_or("An agent", |agent| agent.label());
    let label = limited_model.unwrap_or(label);
    let message = match gate.light {
        crate::rate_gate::Light::Go => return,
        crate::rate_gate::Light::Wait => format!(
            "{label} hit a limit. Its jobs wait until it resets{}.",
            gate.until.map(clock_text).unwrap_or_default()
        ),
        crate::rate_gate::Light::Stop => {
            format!(
                "{label} hit a limit with no reset time. Its jobs are stopped until you press Go."
            )
        }
    };
    if engine.scheduled_tasks.automation().notify_limits {
        crate::platform::notify_to(&message, &gate.reason, "accounts");
    }
}

/// " at 3:10 PM" in the computer's own timezone.
fn clock_text(epoch: u64) -> String {
    chrono::DateTime::from_timestamp(epoch as i64, 0)
        .map(|at| {
            format!(
                " at {}",
                at.with_timezone(&chrono::Local).format("%-I:%M %p")
            )
        })
        .unwrap_or_default()
}

/// Until when, and why, the agent's light holds a due job. `None` on Go.
fn gate_hold(engine: &Arc<Engine>, harness: &str, model: Option<&str>) -> Option<(u64, String)> {
    use crate::rate_gate::{Light, STOP_PREFIX, STOP_RECHECK_SECONDS, WAIT_PREFIX};
    let now = scheduler::now_epoch();
    let gate = engine.rate_gates.for_model(harness, model, now);
    match gate.light {
        Light::Go => None,
        Light::Wait => {
            let until = gate.until.unwrap_or(now + STOP_RECHECK_SECONDS);
            Some((
                until,
                format!(
                    "{WAIT_PREFIX} the agent hit a limit and resets{}. {}",
                    clock_text(until),
                    gate.reason
                ),
            ))
        }
        Light::Stop => Some((
            now + STOP_RECHECK_SECONDS,
            format!(
                "{STOP_PREFIX} {} Press Go on the Accounts page to start it.",
                gate.reason
            ),
        )),
    }
}

/// The warning a chat gets when its agent isn't on Go.
/// With no network at all, an agent that talks to a service will only retry
/// and then fail (Claude Code takes about three minutes), so say so up front.
fn offline_notice(harness: &str) -> Option<String> {
    let agent = crate::harness::get(harness)?;
    if agent.uses_local_server() || crate::platform::has_network() {
        return None;
    }
    Some(format!(
        "You’re offline. {} needs the internet to reach its models, so this will fail unless it’s set up to use a local model. Ollama works offline.",
        agent.label()
    ))
}

fn gate_warning(engine: &Arc<Engine>, harness: &str, model: Option<&str>) -> Option<String> {
    use crate::rate_gate::Light;
    let gate = engine
        .rate_gates
        .for_model(harness, model, scheduler::now_epoch());
    let label = crate::harness::get(harness).map_or("This agent", |agent| agent.label());
    match gate.light {
        Light::Go => None,
        Light::Wait => Some(format!(
            "{label} hit a limit and resets{}. This message may fail until then.",
            gate.until.map(clock_text).unwrap_or_default()
        )),
        Light::Stop => Some(format!(
            "{label}'s jobs are stopped: {} Chats still run.",
            gate.reason
        )),
    }
}

/// Every agent's light, for the Accounts page and the CLI.
pub fn rate_gates(engine: Arc<Engine>) -> serde_json::Value {
    let now = scheduler::now_epoch();
    let agents: Vec<_> = crate::harness::all()
        .iter()
        .map(|agent| agent.id())
        .collect();
    serde_json::to_value(engine.rate_gates.all(&agents, now)).unwrap_or_default()
}

/// You pressed Go or Stop for an agent. Go also starts its held jobs now.
pub fn set_rate_gate(
    engine: Arc<Engine>,
    harness: &str,
    light: &str,
) -> Result<serde_json::Value, String> {
    use crate::rate_gate::{Light, STOP_PREFIX, WAIT_PREFIX};
    crate::harness::require(harness)?;
    let light = match light {
        "go" => Light::Go,
        "stop" => Light::Stop,
        other => return Err(format!("Unknown light: {other} (use go or stop)")),
    };
    let now = scheduler::now_epoch();
    let gate = engine.rate_gates.set_manual(harness, light, now)?;
    if light == Light::Go {
        for task in
            engine
                .scheduled_tasks
                .release_held(harness, &[WAIT_PREFIX, STOP_PREFIX], now)?
        {
            engine.emit_task(task);
        }
    }
    serde_json::to_value(gate).map_err(|error| error.to_string())
}

// A normal hold discards the claim. Keep the digest occurrence so its local
// metrics remain available even if the provider never becomes ready today.
fn finish_partial_digest(engine: &Engine, id: &str, reason: String) {
    if let Ok(Some(task)) = engine.scheduled_tasks.finish(
        id,
        "needs_attention",
        reason.clone(),
        scheduler::now_epoch(),
    ) {
        notify_finished(
            &engine.scheduled_tasks.automation(),
            &task,
            "needs_attention",
            Some(&reason),
            None,
        );
        engine.emit_task(task);
    }
}

async fn run_scheduled_due(engine: &Arc<Engine>) {
    let claims = match engine.scheduled_tasks.claim_due(scheduler::now_epoch()) {
        Ok(claims) => claims,
        Err(error) => {
            eprintln!("Noai scheduled tasks: {error}");
            return;
        }
    };
    for (task, mut request) in claims {
        if engine
            .scheduled_tasks
            .run_requires_automatic_approval(&request)
        {
            if let Ok(Some(updated)) = engine.scheduled_tasks.finish(
                &request.run_id,
                "permission_required",
                crate::scheduled_tasks::AUTOMATIC_APPROVAL_REQUIRED.into(),
                scheduler::now_epoch(),
            ) {
                engine.emit_task(updated);
            }
            continue;
        }
        if task.kind.as_deref() == Some(crate::scheduled_tasks::DIGEST_KIND)
            && request.resume_id.is_none()
        {
            // Built from live data at launch, so a delayed digest is never stale.
            let launched = scheduler::now_epoch();
            // Everything since the previous finished digest (weekends included).
            let previous = engine
                .scheduled_tasks
                .digest_runs(10)
                .iter()
                .find(|run| run.run_id != request.run_id && run.status == "completed")
                .map(|run| run.started_at);
            request.prompt = crate::digest::compose(
                &engine.scheduled_tasks,
                &task.prompt,
                &engine.home,
                crate::digest::window_start(launched, previous),
                launched,
            );
        }
        let automation = engine.scheduled_tasks.automation();
        // Off hours: a job that only runs then waits for the window to open.
        if task.off_hours_only && !automation.off_hours.allows(scheduler::now_epoch()) {
            let opens = automation.off_hours.next_start(scheduler::now_epoch());
            let reason = format!(
                "Waiting for off hours ({}). It starts when they begin{}.",
                automation.off_hours.describe(),
                clock_text(opens)
            );
            if let Ok(Some(updated)) = engine.scheduled_tasks.defer(&request, opens, &reason) {
                engine.emit_task(updated);
            }
            continue;
        }
        // Go / Wait / Stop: an agent that hit a limit holds its jobs.
        if let Some((until, reason)) = gate_hold(engine, &request.harness, request.model.as_deref())
        {
            if task.kind.as_deref() == Some(crate::scheduled_tasks::DIGEST_KIND) {
                finish_partial_digest(engine, &request.run_id, reason);
                continue;
            }
            if let Ok(Some(updated)) = engine.scheduled_tasks.defer(&request, until, &reason) {
                engine.emit_task(updated);
            }
            continue;
        }
        let hold = launch_usage_hold(
            &request.harness,
            request.model.as_deref(),
            automation.reserve_percent,
        )
        .await;
        if let Some((until, reason)) = hold {
            if task.kind.as_deref() == Some(crate::scheduled_tasks::DIGEST_KIND) {
                finish_partial_digest(engine, &request.run_id, reason);
                continue;
            }
            if let Ok(Some(updated)) = engine.scheduled_tasks.defer(&request, until, &reason) {
                if automation.notify_limits {
                    crate::platform::notify_to(
                        &format!("Job held: {}", task.title),
                        &reason,
                        &format!("job:{}", task.id),
                    );
                }
                engine.emit_task(updated);
            }
            continue;
        }
        engine.emit_task(task.clone());
        // A separate git worktree for the run, so it never touches your working copy.
        if task.worktree && task.kind.is_none() {
            prepare_worktree(engine, &task, &mut request).await;
        }
        let fingerprint = if request.auto_resume {
            providers::refresh_account_fingerprint(&request.harness).await
        } else {
            None
        };
        if !engine.scheduled_tasks.launchable(&request.run_id) {
            continue;
        }
        if let Err(error) = start_run_impl(
            engine.clone(),
            request.clone(),
            None,
            Some(request.run_id.clone()),
            fingerprint,
        ) {
            if task.kind.as_deref() == Some(crate::scheduled_tasks::DIGEST_KIND) {
                finish_partial_digest(engine, &request.run_id, error);
                continue;
            }
            if let Ok(Some(updated)) = engine.scheduled_tasks.finish(
                &request.run_id,
                "needs_attention",
                error,
                scheduler::now_epoch(),
            ) {
                engine.emit_task(updated);
            }
        }
    }
}

fn terminal_event(
    request: &RunRequest,
    cancelled: bool,
    exit_result: std::io::Result<std::process::ExitStatus>,
    parsed_error: Option<String>,
    stderr: String,
) -> RunEvent {
    if cancelled {
        RunEvent::new(request, "done", Some("Cancelled".into()))
    } else if let Some(message) = parsed_error {
        RunEvent::new(request, "error", Some(message))
    } else {
        let failed = !matches!(&exit_result, Ok(status) if status.success());
        if failed {
            let message = if stderr.is_empty() {
                match exit_result {
                    Ok(status) => format!("CLI exited with status {status}"),
                    Err(error) => format!("CLI failed: {error}"),
                }
            } else {
                stderr
            };
            RunEvent::new(request, "error", Some(message))
        } else {
            RunEvent::new(request, "done", None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wakes_a_minute_before_jobs_that_are_far_enough_away() {
        assert_eq!(wake_target(Some(10_000), 1_000, true), Some(9_940));
        assert_eq!(wake_target(Some(1_100), 1_000, true), None);
        assert_eq!(wake_target(Some(10_000), 1_000, false), None);
        assert_eq!(wake_target(None, 1_000, true), None);
    }

    #[test]
    fn stays_awake_from_the_wake_up_until_the_job_starts() {
        // Woken 60s early: held until the job is claimed.
        assert!(hold_until_due(Some(1_060), 1_000, true));
        // Far away: free to sleep, the next wake-up is set instead.
        assert!(!hold_until_due(Some(5_000), 1_000, true));
        // Waking off: Noai doesn't hold the computer between runs.
        assert!(!hold_until_due(Some(1_060), 1_000, false));
    }

    #[test]
    fn scheduled_execution_adds_context_without_changing_job_instructions() {
        let job = "Write the report. Stop after 10 sources.\nDo not publish it.";
        let sent = execution_prompt(job, Some("scheduled-run"));
        assert!(sent.starts_with("You are executing an unattended scheduled job"));
        assert!(sent.ends_with(job));
        assert_eq!(execution_prompt(job, None), job);
    }

    #[test]
    fn scheduled_resume_gets_context_even_when_prompt_is_replaced() {
        for continuation in [
            "Continue this interrupted job. Original job instructions: Write the report.",
            "Continue the request interrupted by a usage limit.",
        ] {
            let sent = execution_prompt(continuation, Some("scheduled-run"));
            assert!(sent.contains("no human is available"));
            assert!(sent.contains("without repeating completed side effects"));
            assert!(sent.ends_with(continuation));
            assert_eq!(execution_prompt(continuation, None), continuation);
        }
    }

    #[cfg(unix)]
    fn request() -> RunRequest {
        RunRequest {
            run_id: "run".into(),
            conversation_id: "conversation".into(),
            harness: "codex".into(),
            model: None,
            project_path: "/tmp".into(),
            prompt: "hello".into(),
            resume_id: None,
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_kills_owned_process_group() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sleep")
            .arg("10")
            .process_group(0)
            .spawn()
            .unwrap();
        let (cancel, receiver) = oneshot::channel();
        let mut runs = HashMap::new();
        runs.insert(
            "run".into(),
            ActiveRun {
                conversation_id: "conversation".into(),
                harness: "fixture".into(),
                model: None,
                queue_reason: None,
                pid: Some(child.id()),
                cancel: Some(cancel),
                stopping: false,
                stdin: None,
            },
        );
        let active = ActiveRuns(Mutex::new(runs));
        assert!(active.cancel("run"));
        assert!(receiver.blocking_recv().is_ok());
        assert!(!child.wait().unwrap().success());
        assert!(!active.cancel("run"));
    }

    #[cfg(unix)]
    #[test]
    fn asking_to_stop_interrupts_without_killing_and_force_still_works() {
        use std::os::unix::process::{CommandExt, ExitStatusExt};
        // Ignores Ctrl+C, as an agent that doesn't listen would.
        let mut child = std::process::Command::new("sh")
            .args(["-c", "trap '' INT; echo ready; sleep 10; sleep 10"])
            .stdout(std::process::Stdio::piped())
            .process_group(0)
            .spawn()
            .unwrap();
        let mut ready = [0; 6];
        std::io::Read::read_exact(child.stdout.as_mut().unwrap(), &mut ready).unwrap();
        let (cancel, mut receiver) = oneshot::channel();
        let active = ActiveRuns::default();
        active.0.lock().unwrap().insert(
            "run".into(),
            ActiveRun {
                conversation_id: "conversation".into(),
                harness: "fixture".into(),
                model: None,
                queue_reason: None,
                pid: Some(child.id()),
                cancel: Some(cancel),
                stopping: false,
                stdin: None,
            },
        );
        assert!(!active.stopping("run"));
        assert_eq!(active.ask_to_stop("run"), Some(Ok(())));
        assert!(active.stopping("run"));
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(child.try_wait().unwrap().is_none());
        assert!(receiver.try_recv().is_err());
        assert!(active.force_stop("run"));
        assert_eq!(child.wait().unwrap().signal(), Some(libc::SIGKILL));
        assert!(active.ask_to_stop("other").is_none());
        assert!(!active.force_stop("other"));
    }

    #[test]
    fn pending_run_can_be_cancelled_before_a_process_exists() {
        let (cancel, receiver) = oneshot::channel();
        let mut runs = HashMap::new();
        runs.insert(
            "run".into(),
            ActiveRun {
                conversation_id: "conversation".into(),
                harness: "fixture".into(),
                model: None,
                queue_reason: None,
                pid: None,
                cancel: Some(cancel),
                stopping: false,
                stdin: None,
            },
        );
        let active = ActiveRuns(Mutex::new(runs));
        assert!(active.cancel("run"));
        assert!(receiver.blocking_recv().is_ok());
        assert!(!active.cancel("run"));
    }

    #[cfg(unix)]
    #[test]
    fn failure_uses_cli_error_and_cancel_is_terminal_done() {
        let status = std::process::Command::new("false").status().unwrap();
        let failed = terminal_event(
            &request(),
            false,
            Ok(status),
            Some("approval denied".into()),
            String::new(),
        );
        assert_eq!(failed.kind, "error");
        assert_eq!(failed.text.as_deref(), Some("approval denied"));
        let cancelled = terminal_event(&request(), true, Ok(status), None, String::new());
        assert_eq!(cancelled.kind, "done");
        assert_eq!(cancelled.text.as_deref(), Some("Cancelled"));
    }
}

/// End-to-end approvals through the real engine and real CLIs. Spends a few
/// tokens per agent, so it never runs by default:
/// `cargo test --manifest-path src-tauri/Cargo.toml live_approvals -- --ignored --nocapture`
/// Set NOAI_LIVE_AGENTS=claude,gemini,antigravity,codex,omp to choose agents
/// (omp uses the local NOAI_LOCAL_MODEL, default ollama/qwen3:0.6b-32k).
#[cfg(test)]
mod live_approvals {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn run_one(harness: &str, model: Option<&str>) -> Result<(), String> {
        let data = std::env::temp_dir().join(format!("noai-live-{}", uuid::Uuid::new_v4()));
        let project =
            std::env::temp_dir().join(format!("noai-live-project-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        let (sender, receiver) = mpsc::channel::<RunEvent>();
        let sender = Mutex::new(sender);
        let sink: Arc<dyn Fn(EngineEvent) + Send + Sync> = Arc::new(move |event| {
            if let EngineEvent::Run(event) = event {
                let _ = sender.lock().unwrap().send(event);
            }
        });
        let home = crate::platform::home_dir().unwrap();
        let engine = Engine::open(&data, home, sink).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let request = RunRequest {
            run_id: format!("live-{}", uuid::Uuid::new_v4()),
            conversation_id: "live".into(),
            harness: harness.into(),
            model: model.map(str::to_owned),
            project_path: project.to_string_lossy().into_owned(),
            // The small local model behind omp needs the tool named.
            prompt: if harness == "omp" {
                "Call the bash tool now with command 'touch approved.txt'. Then reply with the single word done."
            } else {
                "Use your shell tool to run exactly this command: touch approved.txt . Then reply with the single word done."
            }
            .into(),
            resume_id: None,
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: true,
        };
        runtime.block_on(start_run(engine.clone(), request.clone()))?;
        let deadline = Instant::now() + Duration::from_secs(240);
        let mut asked = 0;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let event = receiver
                .recv_timeout(left)
                .map_err(|_| format!("{harness}: timed out"))?;
            println!(
                "{harness}: {} {}",
                event.kind,
                event
                    .text
                    .as_deref()
                    .unwrap_or("")
                    .chars()
                    .take(120)
                    .collect::<String>()
            );
            if event.kind == "approval" {
                asked += 1;
                let question = event.approval.clone().unwrap();
                let allow = question["options"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|option| option["kind"] == "allow_once")
                    .ok_or("no allow option")?["id"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                respond_approval(
                    engine.clone(),
                    request.run_id.clone(),
                    question["requestId"].clone(),
                    allow,
                )?;
            }
            if matches!(event.kind, "done" | "error") {
                let created = project.join("approved.txt").exists();
                println!(
                    "{harness}: finished with {}, asked {asked} time(s), file created: {created}",
                    event.kind
                );
                return if event.kind == "done" && asked > 0 && created {
                    Ok(())
                } else {
                    Err(format!(
                        "{harness}: ended {} (asked {asked}, created {created})",
                        event.kind
                    ))
                };
            }
        }
    }

    #[test]
    #[ignore]
    fn live_approvals() {
        let wanted = std::env::var("NOAI_LIVE_AGENTS")
            .unwrap_or_else(|_| "claude,gemini,antigravity".into());
        let mut failures = Vec::new();
        // Oh My Pi runs the free local model (never its configured, maybe paid, one).
        let local =
            std::env::var("NOAI_LOCAL_MODEL").unwrap_or_else(|_| "ollama/qwen3:0.6b-32k".into());
        for harness in wanted.split(',').map(str::trim).filter(|id| !id.is_empty()) {
            let model = match harness {
                "claude" => Some("haiku"),
                "omp" => Some(local.as_str()),
                _ => None,
            };
            if let Err(error) = run_one(harness, model) {
                failures.push(error);
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }
}

#[cfg(test)]
mod text_deltas {
    use super::*;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "grok".into(),
            model: None,
            project_path: "/p".into(),
            prompt: String::new(),
            resume_id: None,
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }
    fn text(r: &RunRequest, t: &str) -> RunEvent {
        RunEvent::new(r, "text", Some(t.into()))
    }

    #[test]
    fn streamed_pieces_become_paragraphs() {
        let r = request();
        let mut pending = String::new();
        // Pieces of one paragraph wait.
        assert!(join_text_deltas(
            &r,
            &mut pending,
            vec![text(&r, "Here"), text(&r, "'s the")],
            false
        )
        .is_empty());
        // A blank line releases the finished paragraph.
        let out = join_text_deltas(&r, &mut pending, vec![text(&r, " plan.\n\nFirst")], false);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].text.as_deref(), Some("Here's the plan."));
        // Another event releases what's pending, before it.
        let out = join_text_deltas(
            &r,
            &mut pending,
            vec![
                text(&r, " step"),
                RunEvent::new(&r, "activity", Some("Bash".into())),
            ],
            false,
        );
        assert_eq!(
            out.iter().map(|e| e.kind).collect::<Vec<_>>(),
            ["text", "activity"]
        );
        assert_eq!(out[0].text.as_deref(), Some("First step"));
        // The end of the stream releases the rest.
        join_text_deltas(&r, &mut pending, vec![text(&r, "Done")], false);
        let out = join_text_deltas(&r, &mut pending, vec![], true);
        assert_eq!(out[0].text.as_deref(), Some("Done"));
        assert!(pending.is_empty());
    }
}

/// Runs Pi and Oh My Pi through the engine against a local Ollama model.
/// Free (local), but needs Ollama running and the CLIs installed, so it's opt-in:
/// `NOAI_LOCAL_MODEL=ollama/qwen3:0.6b-32k cargo test --manifest-path src-tauri/Cargo.toml live_local_pi -- --ignored --nocapture`
#[cfg(test)]
mod live_local_pi {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn run(
        harness: &str,
        model: &str,
        resume: Option<String>,
        prompt: &str,
        root: &std::path::Path,
        interactive: bool,
        stop_after: Option<Duration>,
    ) -> (Vec<RunEvent>, Option<String>) {
        // One project folder per chat, as in Noai: an agent resumes a session where it was made.
        let (data, project) = (
            root.join(format!("data-{}", uuid::Uuid::new_v4())),
            root.join("project"),
        );
        std::fs::create_dir_all(&data).unwrap();
        std::fs::create_dir_all(&project).unwrap();
        let (sender, receiver) = mpsc::channel::<RunEvent>();
        let sender = Mutex::new(sender);
        let sink: Arc<dyn Fn(EngineEvent) + Send + Sync> = Arc::new(move |event| {
            if let EngineEvent::Run(event) = event {
                let _ = sender.lock().unwrap().send(event);
            }
        });
        let engine = Engine::open(&data, crate::platform::home_dir().unwrap(), sink).unwrap();
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let request = RunRequest {
            run_id: format!("local-{}", uuid::Uuid::new_v4()),
            conversation_id: "local".into(),
            harness: harness.into(),
            model: Some(model.into()),
            project_path: project.to_string_lossy().into_owned(),
            prompt: prompt.into(),
            resume_id: resume,
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive,
        };
        let run_id = request.run_id.clone();
        runtime
            .block_on(start_run(engine.clone(), request))
            .unwrap();
        if let Some(after) = stop_after {
            // What the Stop button does.
            std::thread::spawn(move || {
                std::thread::sleep(after);
                let _ = cancel_run(engine, run_id);
            });
        }
        let deadline = Instant::now() + Duration::from_secs(300);
        let mut events = Vec::new();
        let mut session = None;
        loop {
            let event = receiver
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .expect("timed out");
            if event.kind == "session" {
                session = event.resume_id.clone();
            }
            let finished = matches!(event.kind, "done" | "error");
            println!(
                "{harness}: {} {}",
                event.kind,
                event
                    .text
                    .as_deref()
                    .unwrap_or("")
                    .chars()
                    .take(100)
                    .collect::<String>()
            );
            events.push(event);
            if finished {
                return (events, session);
            }
        }
    }

    #[test]
    #[ignore]
    fn pi_and_oh_my_pi_chat_with_a_local_model() {
        let model =
            std::env::var("NOAI_LOCAL_MODEL").unwrap_or_else(|_| "ollama/qwen3:0.6b-32k".into());
        // An Oh My Pi chat that asks you runs over ACP (`omp --mode acp`).
        for (harness, interactive) in [("pi", false), ("omp", false), ("omp", true)] {
            let root =
                std::env::temp_dir().join(format!("noai-local-{harness}-{}", uuid::Uuid::new_v4()));
            let (events, session) = run(
                harness,
                &model,
                None,
                "Remember the word kiwi. Reply with exactly: noted",
                &root,
                interactive,
                None,
            );
            assert_eq!(
                events.last().unwrap().kind,
                "done",
                "{harness} failed: {:?}",
                events.last().unwrap().text
            );
            assert!(
                events.iter().any(|e| e.kind == "text"),
                "{harness}: no reply text"
            );
            assert!(
                events.iter().any(|e| e.kind == "usage"),
                "{harness}: no token usage"
            );
            let session = session.expect("no session id");
            // The same chat continues in the agent's session.
            let (events, _) = run(
                harness,
                &model,
                Some(session),
                "What word did I ask you to remember? One word.",
                &root,
                interactive,
                None,
            );
            assert_eq!(
                events.last().unwrap().kind,
                "done",
                "{harness} resume failed: {:?}",
                events.last().unwrap().text
            );
            let reply: String = events
                .iter()
                .filter(|e| e.kind == "text")
                .filter_map(|e| e.text.clone())
                .collect();
            println!("{harness} (asks: {interactive}) resumed reply: {reply}");
            assert!(
                !reply.trim().is_empty(),
                "{harness}: the resumed chat gave no reply"
            );
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    /// Stop a reply part-way, as the Stop button does, then send the next
    /// message in the same chat: it must get a reply, whether the stopped run
    /// saved its session (it continues) or not (Oh My Pi starts afresh).
    #[test]
    #[ignore]
    fn a_stopped_chat_carries_on() {
        let model =
            std::env::var("NOAI_LOCAL_MODEL").unwrap_or_else(|_| "ollama/qwen3:0.6b-32k".into());
        for (harness, after) in [("pi", 1), ("pi", 3), ("omp", 1), ("omp", 6)] {
            let root =
                std::env::temp_dir().join(format!("noai-stop-{harness}-{}", uuid::Uuid::new_v4()));
            let (events, session) = run(
                harness,
                &model,
                None,
                "Write a 2000 word story about a kiwi bird.",
                &root,
                false,
                Some(Duration::from_secs(after)),
            );
            let last = events.last().unwrap();
            println!(
                "{harness} stopped after {after}s: {} {:?}, session {session:?}",
                last.kind, last.text
            );
            // The tiny local model sometimes fails on its own first ("token
            // repeat limit reached"); the next message must work either way.
            assert!(
                last.text.as_deref() == Some("Cancelled") || last.kind == "error",
                "{harness} wasn't stopped"
            );
            let (events, _) = run(
                harness,
                &model,
                session,
                "Reply with exactly: ready",
                &root,
                false,
                None,
            );
            assert_eq!(
                events.last().unwrap().kind,
                "done",
                "{harness} after a stop: {:?}",
                events.last().unwrap().text
            );
            assert!(events.iter().any(|e| e.kind == "text"));
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    /// The opening message of a hand-off, made by the app's own
    /// `handoffPrompt` (src/js/core/chat-tree.js), so this can't drift from it.
    fn handoff_prompt(
        title: &str,
        from_agent: &str,
        messages: &[(&str, String)],
        note: &str,
    ) -> String {
        use std::io::Write;
        let messages: Vec<_> = messages
            .iter()
            .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
            .collect();
        let input = serde_json::json!({ "from": { "title": title, "messages": messages }, "note": note, "fromAgent": from_agent });
        let module =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/js/core/chat-tree.js");
        let script = format!(
            "import {{ handoffPrompt }} from {:?}; let s = ''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => {{ const i = JSON.parse(s); process.stdout.write(handoffPrompt(i.from, i.note, {{ fromAgent: i.fromAgent }})); }});",
            format!("file://{}", module.canonicalize().unwrap().display())
        );
        let mut child = std::process::Command::new("node")
            .args(["--input-type=module", "-e", &script])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("node");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.to_string().as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    }

    fn reply(events: &[RunEvent]) -> String {
        events
            .iter()
            .filter(|e| e.kind == "text")
            .filter_map(|e| e.text.clone())
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// A chat handed from one agent to the next (Ollama → Pi → Oh My Pi →
    /// Ollama) keeps what the first chat was about: each new agent starts a
    /// fresh session with only the hand-off message, as in the app.
    #[test]
    #[ignore]
    fn a_hand_off_carries_the_context() {
        let model =
            std::env::var("NOAI_LOCAL_MODEL").unwrap_or_else(|_| "ollama/qwen3:0.6b-32k".into());
        let ollama_model = model.trim_start_matches("ollama/").to_string();
        let model_for = |harness: &str| {
            if harness == "ollama" {
                ollama_model.clone()
            } else {
                model.clone()
            }
        };
        let root = std::env::temp_dir().join(format!("noai-handoff-{}", uuid::Uuid::new_v4()));
        let first = "The code word is PLUM. Reply with exactly: noted";
        let (events, _) = run(
            "ollama",
            &model_for("ollama"),
            None,
            first,
            &root,
            false,
            None,
        );
        assert_eq!(events.last().unwrap().kind, "done");
        let mut chat = vec![("user", first.to_string()), ("assistant", reply(&events))];
        let mut from = "Ollama";
        for (harness, label) in [("pi", "Pi"), ("omp", "Oh My Pi"), ("ollama", "Ollama")] {
            let note = "What is the code word in the previous chat? Reply with only that word.";
            let prompt = handoff_prompt("Code word", from, &chat, note);
            let (events, _) = run(
                harness,
                &model_for(harness),
                None,
                &prompt,
                &root,
                false,
                None,
            );
            assert_eq!(
                events.last().unwrap().kind,
                "done",
                "{harness}: {:?}",
                events.last().unwrap().text
            );
            let answer = reply(&events);
            println!("{from} → {label}: {answer}");
            assert!(
                answer.to_uppercase().contains("PLUM"),
                "{label} lost the context: {answer}"
            );
            // The app saves the hand-off as its short display line, not the whole prompt.
            chat = vec![
                (
                    "user",
                    format!("Hand-off from \u{201c}Code word\u{201d}: {note}"),
                ),
                ("assistant", answer),
            ];
            from = label;
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
