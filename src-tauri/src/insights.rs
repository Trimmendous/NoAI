//! Insight reports: an agent's read of how your work with coding agents went,
//! over a time frame (Dashboard), one session or one job. Like the digest,
//! Noai gathers the facts (job runs, sessions, tokens, tools, outcomes) and
//! puts them in the prompt; the agent runs read-only in `~/.noai/insights`
//! and only writes prose. Its output streams back as an ordinary run, which
//! the app shows as the report.
use crate::adapters::RunRequest;
use crate::digest::{
    encode_component, folder_name, is_report_session, job_summary, local_time, run_summary,
    session_summary, truncate, usage_summary,
};
use crate::engine::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

const MAX_PROMPT_DATA: usize = 90_000;
const MAX_JOB_RUNS: usize = 30;
const TRANSCRIPT_TAIL: usize = 40;

/// What a report covers.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Scope {
    /// Everything between two moments (Unix seconds).
    Range { from: u64, to: u64 },
    /// One session from the Sessions tab (its `id`, the transcript path).
    Session { id: String },
    /// One job and its runs.
    Job { id: String },
}

const RULES: &str = r#"You are writing a Noai insight report from the JSON data below: an honest, useful read of how the user's work with coding agents went.

Rules:
- Use only the data provided. Never invent work, runs, numbers, causes, links or outcomes. If something isn't in the data, say it isn't reported.
- Do not run tools, read files or change anything. Reply with the report only, in Markdown.
- Name jobs and sessions by their title, and link a session only with its `link` value, as [title](link). Each `link` is an in-app link starting with `#session=`: copy it character for character, even though it looks encoded. Never replace it with a web address, and never make up a link.
- Be specific: point to the sessions, jobs, runs, numbers and tools behind each insight. Prefer a few sharp insights over many vague ones."#;

const FORMAT: &str = r#"Write for a busy developer. Plain, direct and concise; no filler.

Format:
# <title given in the data>
One or two sentences: the overall picture.

## Highlights
What went well and what got done, with the sessions or jobs behind it.

## Problems and patterns
Failures, errors, refusals, usage-limit waits, retries, compactions and anything that keeps going wrong, with likely causes only when the data shows them. Write "Nothing stood out." if there is nothing.

## Usage and efficiency
Tokens by agent and model, how much input was served from cache, the most used tools, and anything unusual (a costly session, a job that runs long, a lot of context used).

## Recommendations
Three to five concrete next steps grounded in the data, most useful first: for example a prompt or job to change, a model better suited to a task, a job to split, a session to follow up, or a setting to try.

If there is no activity in the data, say so in one short paragraph instead."#;

fn session_link(session: &Value) -> String {
    format!(
        "#session={}",
        encode_component(session["id"].as_str().unwrap_or(""))
    )
}

fn range_data(
    engine: &Engine,
    from: u64,
    to: u64,
    records: &[Value],
    sessions: &[Value],
) -> (String, Value) {
    let (tasks, runs) = engine.scheduled_tasks.activity_since(from);
    let runs: Vec<_> = runs
        .into_iter()
        .filter(|run| run.started_at <= to)
        .collect();
    let jobs: Vec<Value> = tasks
        .iter()
        .filter_map(|task| {
            let task_runs: Vec<_> = runs.iter().filter(|run| run.task_id == task.id).collect();
            (!task_runs.is_empty()).then(|| job_summary(task, &task_runs))
        })
        .collect();
    let days = (to.saturating_sub(from) as f64 / 86_400.0).round().max(1.0) as u64;
    let title = format!(
        "Insights: {} to {}",
        local_time(from).split(' ').next().unwrap_or(""),
        local_time(to).split(' ').next().unwrap_or("")
    );
    let data = json!({
        "title": title,
        "timeFrame": {"from": local_time(from), "to": local_time(to), "days": days},
        "jobsWithRuns": jobs,
        "sessions": session_summary(sessions, from, to),
        "agentUsage": usage_summary(records, from, to),
    });
    (title, data)
}

fn session_data(
    id: &str,
    records: &[Value],
    sessions: &[Value],
) -> Result<(String, Value), String> {
    let session = sessions.iter().find(|session| session["id"] == id).ok_or(
        "That session is no longer in your local history. Refresh Sessions and try again.",
    )?;
    let title = format!(
        "Insights: {}",
        truncate(session["title"].as_str().unwrap_or("Untitled session"), 80)
    );
    let harness = session["harness"].as_str().unwrap_or("");
    let session_id = session["sessionId"].as_str().unwrap_or("");
    let own: Vec<Value> = records
        .iter()
        .filter(|row| row["harness"] == harness && row["sessionId"] == session_id)
        .cloned()
        .collect();
    // The start (what was asked) and the latest messages of the conversation.
    let first = crate::local_sessions::detail(id.to_owned(), 0)?;
    let total = first["total"].as_u64().unwrap_or(0) as usize;
    let tail_from = total.saturating_sub(TRANSCRIPT_TAIL);
    let tail = if tail_from == 0 {
        first.clone()
    } else {
        crate::local_sessions::detail(id.to_owned(), tail_from)?
    };
    let excerpt = |data: &Value, take: usize| -> Vec<Value> {
        data["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .take(take)
            .map(|message| {
                let tools: Vec<String> = message["activities"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|activity| activity["text"].as_str())
                    .map(|text| truncate(text.lines().next().unwrap_or(""), 80))
                    .collect();
                json!({
                    "role": message["role"],
                    "at": message["at"].as_u64().map(local_time),
                    "text": truncate(message["text"].as_str().unwrap_or(""), 600),
                    "tools": tools,
                })
            })
            .collect()
    };
    let data = json!({
        "title": title,
        "session": {
            "title": session["title"],
            "link": session_link(session),
            "agent": harness,
            "model": session["model"],
            "project": folder_name(session["projectPath"].as_str().unwrap_or("")),
            "started": session["startedAt"].as_u64().map(local_time),
            "lastActive": session["updatedAt"].as_u64().map(local_time),
            "messages": total,
            "tokens": session["tokens"],
            "contextUsed": session["context"],
            "compactions": session["compactions"],
            "subagents": session["subagents"],
        },
        "usage": usage_summary(&own, 0, u64::MAX),
        "conversationStart": excerpt(&first, 6),
        "latestMessages": if tail_from == 0 { Value::Null } else { json!(excerpt(&tail, TRANSCRIPT_TAIL)) },
    });
    Ok((title, data))
}

fn job_data(
    engine: &Engine,
    id: &str,
    records: &[Value],
    sessions: &[Value],
) -> Result<(String, Value), String> {
    let task = engine
        .scheduled_tasks
        .list()
        .into_iter()
        .find(|task| task.id == id)
        .ok_or("That job no longer exists.")?;
    let mut runs = engine.scheduled_tasks.runs(id)?;
    runs.sort_by_key(|run| run.started_at);
    let recent: Vec<_> = runs.iter().rev().take(MAX_JOB_RUNS).rev().collect();
    let run_ids: std::collections::HashSet<&str> =
        runs.iter().map(|run| run.run_id.as_str()).collect();
    let session_ids: std::collections::HashSet<String> = runs
        .iter()
        .flat_map(|run| {
            run.events
                .iter()
                .filter_map(|event| event.resume_id.clone())
        })
        .collect();
    let own: Vec<Value> = records
        .iter()
        .filter(|row| {
            row["runId"]
                .as_str()
                .is_some_and(|run| run_ids.contains(run))
                || (row["harness"] == task.harness.as_str()
                    && row["sessionId"]
                        .as_str()
                        .is_some_and(|session| session_ids.contains(session)))
        })
        .cloned()
        .collect();
    let job_sessions: Vec<Value> = sessions
        .iter()
        .filter(|session| {
            session["harness"] == task.harness.as_str()
                && session["sessionId"].as_str().is_some_and(|id| session_ids.contains(id))
        })
        .map(|session| json!({"title": session["title"], "link": session_link(session), "compactions": session["compactions"], "contextUsed": session["context"]}))
        .collect();
    let title = format!("Insights: {}", truncate(&task.title, 80));
    let mut summary = job_summary(&task, &recent);
    summary["runs"] = json!(recent
        .iter()
        .map(|run| run_summary(run))
        .collect::<Vec<_>>());
    summary["totalRuns"] = json!(runs.len());
    let data = json!({
        "title": title,
        "job": summary,
        "sessions": job_sessions,
        "usage": usage_summary(&own, 0, u64::MAX),
    });
    Ok((title, data))
}

/// The report's title, the prompt for the agent and the data it was given.
pub fn compose(
    engine: &Engine,
    scope: &Scope,
    now: u64,
) -> Result<(String, String, Value), String> {
    let merged = crate::local_metrics::merge(Vec::new());
    let records = merged["records"].as_array().cloned().unwrap_or_default();
    let sessions: Vec<Value> = crate::local_sessions::list(engine.home.clone())
        .ok()
        .and_then(|data| data["sessions"].as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(|session| !is_report_session(session))
        .collect();
    let (title, data) = match scope {
        Scope::Range { from, to } => {
            let to = (*to).min(now);
            if *from >= to {
                return Err("Choose a time frame that ends after it starts.".into());
            }
            range_data(engine, *from, to, &records, &sessions)
        }
        Scope::Session { id } => session_data(id, &records, &sessions)?,
        Scope::Job { id } => job_data(engine, id, &records, &sessions)?,
    };
    let mut text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| "{}".into());
    if text.len() > MAX_PROMPT_DATA {
        text = serde_json::to_string(&data).unwrap_or_default();
        let mut cut = MAX_PROMPT_DATA.min(text.len());
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n…(data truncated)");
    }
    let prompt = format!("{RULES}\n\n{FORMAT}\n\nData:\n```json\n{text}\n```");
    Ok((title, prompt, data))
}

/// A few counts for the report's header, from the same data the agent sees.
fn facts(data: &Value) -> Value {
    let usage = data
        .get("agentUsage")
        .or(data.get("usage"))
        .cloned()
        .unwrap_or(Value::Null);
    let tokens: u64 = usage["tokensByAgentAndModel"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|row| {
            let count = |key: &str| row["tokens"][key].as_u64().unwrap_or(0);
            count("inputTokens") + count("outputTokens")
        })
        .sum();
    let sessions = data["sessions"]
        .as_array()
        .map_or(usize::from(data.get("session").is_some()), Vec::len);
    let runs = data["jobsWithRuns"]
        .as_array()
        .map(|jobs| {
            jobs.iter()
                .map(|job| job["runsInWindow"].as_u64().unwrap_or(0))
                .sum::<u64>()
        })
        .or_else(|| data["job"]["totalRuns"].as_u64())
        .unwrap_or(0);
    json!({"sessions": sessions, "jobRuns": runs, "tokens": tokens})
}

/// Starts the agent writing a report. Returns its run ID, title and header facts.
pub async fn start(
    engine: Arc<Engine>,
    scope: Scope,
    harness: String,
    model: Option<String>,
) -> Result<Value, String> {
    let agent = crate::harness::require(&harness)?;
    if !agent.read_only_is_enforced() {
        return Err(format!(
            "{} can't run read-only, so it can't write insight reports. Choose another agent.",
            agent.label()
        ));
    }
    let now = crate::scheduler::now_epoch();
    let compose_engine = engine.clone();
    let (title, prompt, data) =
        tokio::task::spawn_blocking(move || compose(&compose_engine, &scope, now))
            .await
            .map_err(|error| error.to_string())??;
    let folder = engine.home.join(".noai").join("insights");
    std::fs::create_dir_all(&folder)
        .map_err(|error| format!("Cannot create ~/.noai/insights: {error}"))?;
    let run_id = uuid::Uuid::new_v4().to_string();
    let request = RunRequest {
        run_id: run_id.clone(),
        conversation_id: format!("insight-{run_id}"),
        harness,
        model: model.filter(|model| !model.trim().is_empty()),
        project_path: folder.to_string_lossy().into_owned(),
        prompt,
        resume_id: None,
        auto_resume: false,
        dangerously_bypass_permissions: false,
        permissions: Some(agent.read_only()),
        interactive: false,
    };
    crate::engine::start_run(engine, request).await?;
    Ok(json!({"runId": run_id, "title": title, "facts": facts(&data), "generatedAt": now}))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds reports' data from this computer's real history (no agent run):
    /// `cargo test --manifest-path src-tauri/Cargo.toml compose_real_history -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn compose_real_history() {
        let data_dir = std::env::temp_dir().join(format!("noai-insight-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();
        let home = crate::platform::home_dir().unwrap();
        let engine = Engine::open(&data_dir, home.clone(), Arc::new(|_| {})).unwrap();
        // Import local history the way the daemon does, and wait for it.
        crate::local_metrics::start(data_dir.clone(), home.clone());
        for _ in 0..240 {
            if crate::local_metrics::merge(Vec::new())["records"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let now = crate::scheduler::now_epoch();
        let (title, prompt, data) = compose(
            &engine,
            &Scope::Range {
                from: now - 7 * 86_400,
                to: now,
            },
            now,
        )
        .unwrap();
        println!(
            "RANGE {title}: {} chars, facts {}",
            prompt.len(),
            facts(&data)
        );
        println!(
            "  sessions {}, outcomes {}",
            data["sessions"].as_array().map_or(0, Vec::len),
            data["agentUsage"]["outcomes"]
        );
        let sessions = crate::local_sessions::list(home).unwrap();
        if let Some(id) = sessions["sessions"]
            .as_array()
            .and_then(|list| {
                list.iter()
                    .find(|s| s["messageCount"].as_u64().unwrap_or(0) > 50)
            })
            .and_then(|s| s["id"].as_str())
        {
            let (title, prompt, data) =
                compose(&engine, &Scope::Session { id: id.into() }, now).unwrap();
            println!(
                "SESSION {title}: {} chars, facts {}, latest {}",
                prompt.len(),
                facts(&data),
                data["latestMessages"].as_array().map_or(0, Vec::len)
            );
        }
        let _ = std::fs::remove_dir_all(&data_dir);
    }

    /// Writes one real report with Claude Haiku over the last 24 hours (spends
    /// a few cents): `cargo test --manifest-path src-tauri/Cargo.toml live_insight_report -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_insight_report() {
        use std::sync::{mpsc, Mutex};
        let data_dir =
            std::env::temp_dir().join(format!("noai-insight-live-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data_dir).unwrap();
        let home = crate::platform::home_dir().unwrap();
        let (sender, receiver) = mpsc::channel();
        let sender = Mutex::new(sender);
        let engine = Engine::open(
            &data_dir,
            home.clone(),
            Arc::new(move |event| {
                if let crate::engine::EngineEvent::Run(event) = event {
                    let _ = sender.lock().unwrap().send(event);
                }
            }),
        )
        .unwrap();
        crate::local_metrics::start(data_dir.clone(), home);
        for _ in 0..240 {
            if crate::local_metrics::merge(Vec::new())["records"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _guard = runtime.enter();
        let now = crate::scheduler::now_epoch();
        let started = runtime
            .block_on(start(
                engine,
                Scope::Range {
                    from: now - 86_400,
                    to: now,
                },
                "claude".into(),
                Some("haiku".into()),
            ))
            .unwrap();
        println!("STARTED {started}");
        let mut text = String::new();
        loop {
            let event = receiver
                .recv_timeout(std::time::Duration::from_secs(300))
                .expect("report timed out");
            match event.kind {
                "text" => text.push_str(event.text.as_deref().unwrap_or("")),
                "done" | "error" => {
                    println!("ENDED {} {}", event.kind, event.text.unwrap_or_default());
                    break;
                }
                _ => {}
            }
        }
        println!(
            "REPORT ({} chars)\n{}",
            text.len(),
            text.chars().take(1500).collect::<String>()
        );
        assert!(text.contains("# "), "the report has a heading");
        let _ = std::fs::remove_dir_all(&data_dir);
    }

    #[test]
    fn scopes_parse_from_the_app() {
        let range: Scope = serde_json::from_value(json!({"kind":"range","from":1,"to":2})).unwrap();
        assert!(matches!(range, Scope::Range { from: 1, to: 2 }));
        let session: Scope =
            serde_json::from_value(json!({"kind":"session","id":"/a.jsonl"})).unwrap();
        assert!(matches!(session, Scope::Session { .. }));
        assert!(serde_json::from_value::<Scope>(json!({"kind":"everything"})).is_err());
    }

    #[test]
    fn facts_count_sessions_runs_and_tokens() {
        let data = json!({
            "jobsWithRuns": [{"runsInWindow": 2}, {"runsInWindow": 1}],
            "sessions": [{}, {}],
            "agentUsage": {"tokensByAgentAndModel": [{"tokens": {"inputTokens": 100, "outputTokens": 20}}]},
        });
        assert_eq!(
            facts(&data),
            json!({"sessions": 2, "jobRuns": 3, "tokens": 120})
        );
        let job = json!({"job": {"totalRuns": 4}, "sessions": [], "usage": {"tokensByAgentAndModel": []}});
        assert_eq!(
            facts(&job),
            json!({"sessions": 0, "jobRuns": 4, "tokens": 0})
        );
    }
}
