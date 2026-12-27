//! Google Antigravity CLI (`agy`).
//!
//! Runs as `agy --input-format stream-json --output-format stream-json`: `agy`
//! never reads a plain prompt from stdin (`--print` only takes it as an
//! argument), so the prompt goes to stdin as one stream-json input message,
//! `{"event":"user","message":{"content":…}}`, and the CLI exits after that turn.
//!
//! Output lines are `{event, …}`: `init` (conversation id), `step_update`
//! (one per step change: `user_input`, `agent_response` with `text_delta`
//! chunks and per-call `usage`, `tool` with `tool_info`), and `result`
//! (status, response, total `usage`, `finished_reason`). `input_tokens`
//! excludes `cache_read_tokens`; `thinking_tokens` is reported apart from output.
//!
//! Account quota comes from the CLI's own `/usage` command, which answers
//! locally in print mode (`num_turns: 0`) without running a model. History
//! lives in SQLite and protobuf, so Noai copies it through `agy acp` instead
//! (see `antigravity_history`).

/// Antigravity's ACP mode reports input tokens without the cached part.
const ACP: acp::AcpAgent = acp::AcpAgent {
    label: "Antigravity",
    input_counts_cache: false,
};

use super::{
    acp, antigravity_history, token_event, tool_call_text, tool_output_text, BoxFuture, Harness,
    HistoryRoot, Permission, SessionMessage, SessionMeta, SessionUsage, TokenKeys,
};
use crate::adapters::{find_binary, JobPermissions, RunEvent, RunRequest};
use crate::local_metrics::{row, FileState};
use crate::providers::{
    now, unavailable, AccountSection, HarnessModel, ProviderUsageSnapshot, ProviderUsageWindow,
    SetupGuide, SetupStep,
};
use serde_json::{json, Map, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::{process::Command, time::timeout};

pub struct Antigravity;

pub(super) const ID: &str = "antigravity";
const LABEL: &str = "Antigravity";
pub(super) const EXECUTABLE: &str = "agy";

/// Reply text streamed so far, per run, until its step finishes.
static REPLIES: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

/// Thinking streamed as `thinking_delta`, per run, and the runs that streamed any.
static THOUGHTS: Mutex<BTreeMap<String, (String, bool)>> = Mutex::new(BTreeMap::new());

/// How long a finished run waits to read its saved thinking back.
const THOUGHTS_TIMEOUT: Duration = Duration::from_secs(15);

/// The latest `/usage` report and when it was read, so limit messages without
/// a reset time can be matched to the exhausted window's reset.
static LAST_USAGE: Mutex<Option<(u64, Value)>> = Mutex::new(None);

/// `result.usage`, flattened by [`result_tokens`]: `input` excludes cache reads.
const TOKENS: TokenKeys = TokenKeys {
    input: "input",
    output: "output",
    cache_read: "cache_read",
    cache_write: "cache_write",
    input_includes_cache: true,
};

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edit files, no commands",
        description: "Edit files in the project without asking (Antigravity’s accept-edits mode). Commands and anything else that needs approval are refused, since nobody is there to approve them. This is not an operating-system sandbox.",
    },
    Permission {
        id: JobPermissions::AutoReview,
        label: "Automatic review",
        description: "Antigravity’s auto mode approves edits and commands it judges safe, and refuses irreversible ones. Not every account has it: without it Antigravity says so and runs in its default mode, where anything needing approval is refused.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Read and search files. Every edit and command needs approval under Antigravity’s strict tool permission, so they’re refused. Allow rules in your Antigravity settings still apply.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing CLI settings",
        description: "Use the mode and permission rules in Antigravity’s settings. Anything they don’t allow outright is refused, since nobody is there to approve it.",
    },
];

impl Harness for Antigravity {
    fn id(&self) -> &'static str {
        ID
    }
    fn price_prefixes(&self) -> &'static [&'static str] {
        &["gemini/"]
    }
    fn label(&self) -> &'static str {
        LABEL
    }
    fn executable(&self) -> &'static str {
        EXECUTABLE
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Antigravity tool request without asking (--dangerously-skip-permissions)."
    }

    fn args(&self, request: &RunRequest) -> Vec<String> {
        // A chat that asks you before acting talks ACP instead (`acp.rs`).
        if acp::wanted(request) {
            return vec!["acp".into()];
        }
        // A prompt that starts with "/" is the user's text, not a CLI command.
        let mut args: Vec<String> = [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
        ]
        .map(str::to_owned)
        .into();
        if request.dangerously_bypass_permissions {
            args.push("--dangerously-skip-permissions".into());
        } else {
            match request.permissions {
                Some(JobPermissions::WorkspaceWrite) => {
                    args.extend(["--mode".into(), "accept-edits".into()])
                }
                Some(JobPermissions::AutoReview) => args.extend(["--mode".into(), "auto".into()]),
                // Plan mode hands its plan to an execution model, so it isn't read-only.
                Some(JobPermissions::ReadOnly) => args.extend([
                    "--settings".into(),
                    r#"{"toolPermission":"strict","agentMode":""}"#.into(),
                ]),
                _ => {}
            }
        }
        if let Some(resume_id) = &request.resume_id {
            args.extend(["--conversation".into(), resume_id.clone()]);
        }
        if let Some(model) = &request.model {
            args.extend(["--model".into(), model.clone()]);
        }
        args
    }

    fn stdin(&self, request: &RunRequest, prompt: &str) -> String {
        if acp::wanted(request) {
            return acp::start(request, prompt);
        }
        format!(
            "{}\n",
            json!({"event": "user", "message": {"content": prompt}})
        )
    }

    fn approvals(&self) -> bool {
        true
    }

    fn respond(&self, request: &RunRequest, value: &Value) -> Vec<String> {
        if acp::wanted(request) {
            acp::respond(request, value)
        } else {
            Vec::new()
        }
    }

    fn turn_finished(&self, request: &RunRequest, value: &Value) -> bool {
        acp::wanted(request) && acp::turn_finished(request, value)
    }

    fn approval_reply(
        &self,
        _request: &RunRequest,
        request_id: &Value,
        option_id: &str,
    ) -> Option<String> {
        acp::approval_reply(request_id, option_id)
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        if acp::wanted(request) {
            return acp::parse(&ACP, request, value);
        }
        parse_antigravity(request, value)
    }

    fn stderr_notice(&self, _request: &RunRequest, line: &str) -> Option<String> {
        let lower = line.to_ascii_lowercase();
        (lower.contains("--mode auto is not available") || lower.contains("auto mode is unavailable"))
            .then(|| "Antigravity’s auto mode isn’t available for this account, so this run used its default mode: anything that needs approval was refused. Choose Edit files, no commands to let it edit without asking.".into())
    }

    fn quota_on_model(&self, message: &str, model: &str) -> bool {
        let lower = message.to_ascii_lowercase();
        lower.contains("quota on this model")
            || lower.find(" is out of quota until ").is_some_and(|end| {
                let mut words = message[..end].split_whitespace().rev();
                words.next() == Some(model)
                    && words
                        .next()
                        .is_some_and(|word| word.eq_ignore_ascii_case("model"))
            })
    }

    fn limit_reset(&self, message: &str, now: u64) -> Option<u64> {
        let lower = message.to_ascii_lowercase();
        if let Some(at) = until_time(message) {
            return Some(at);
        }
        let limited = [
            "exhausted your quota",
            "out of quota",
            "resource_exhausted",
            "quota",
        ]
        .iter()
        .any(|word| lower.contains(word));
        if !limited || lower.contains("prepaid") || lower.contains("credits") {
            return None;
        }
        // The message names no time: the exhausted window in /usage does.
        exhausted_window_reset(&fresh_usage_blocking(now)?, now)
    }

    fn command_probe(&self) -> Option<super::commands::Probe> {
        Some(super::commands::Probe::Acp(&["acp"]))
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(agy_models())
    }

    fn configured_models(&self, home: &Path) -> Vec<String> {
        let settings = std::fs::read_to_string(data_dir(home).join("settings.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        settings
            .and_then(|settings| settings["model"].as_str().map(str::to_owned))
            .filter(|model| !model.trim().is_empty())
            .into_iter()
            .collect()
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            match read_usage().await {
                Ok(report) => snapshot(&report, antigravity_history::tier(), now()),
                Err(Problem::SignedOut) => sign_in_guide(),
                Err(Problem::Other(message)) => unavailable(ID, LABEL, &message),
            }
        })
    }

    fn exhausted_reset(&self, now_epoch: u64) -> BoxFuture<Option<u64>> {
        Box::pin(async move {
            let report = read_usage().await.ok()?;
            exhausted_window_reset(&report, now_epoch)
        })
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        // The CLI reports no account name; its tier isn't an identity.
        Box::pin(async { None })
    }

    fn usage_sources(&self) -> Vec<SetupStep> {
        vec![SetupStep::run(
            "Noai runs Antigravity’s own /usage command. It doesn’t run a model, and the CLI doesn’t say which Google address it uses.",
            "agy --output-format json --print=/usage",
        )]
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Check the account",
                "Antigravity signs in with a Google account, Gemini Enterprise, a Gemini API key or the Gemini Enterprise Agent Platform. Noai shows the quota Antigravity reports with /usage.",
                vec![
                    SetupStep::run("See your quota windows and when they reset.", "agy -p=/usage"),
                    SetupStep::run("Start Antigravity and type /config to see the account and settings in use.", "agy"),
                ],
            ),
            AccountSection::new(
                "Change account",
                "Sign in again with another account. Noai uses it from the next run.",
                vec![
                    SetupStep::run("Start Antigravity; when it isn't signed in it asks how to sign in. Pick Log in with Google or another method.", "agy"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Antigravity keeps its settings in ~/.gemini/antigravity-cli/settings.json. Noai reads model from there. Model IDs include the reasoning effort, like gemini-3.8-flash-low.",
                vec![
                    SetupStep::run("See every model your account can use.", "agy models"),
                    SetupStep::run("Start Antigravity and type /model to change the default, or /config for other settings.", "agy"),
                ],
            ),
            AccountSection::new(
                "Sign out",
                "Antigravity jobs stop with a sign-in error until you sign in again.",
                vec![SetupStep::run("Start Antigravity, type /config and choose to sign out.", "agy")],
            ),
        ]
    }

    fn history_roots(&self, _home: &Path) -> Vec<HistoryRoot> {
        mirror_dir()
            .map(|path| HistoryRoot {
                path,
                archived: false,
            })
            .into_iter()
            .collect()
    }

    fn sync_history(&self, home: &Path) {
        if let Some(mirror) = mirror_dir() {
            antigravity_history::sync(&data_dir(home), &mirror);
        }
    }

    fn session_meta(&self, line: &Value) -> SessionMeta {
        if line["type"] != "session_meta" {
            return SessionMeta::default();
        }
        SessionMeta {
            session_id: line["sessionId"].as_str().map(str::to_owned),
            title: line["title"].as_str().map(str::to_owned),
            project_path: line["cwd"].as_str().map(str::to_owned),
            model: None,
        }
    }

    fn session_message(&self, line: &Value) -> Option<SessionMessage> {
        match line["type"].as_str()? {
            "user" => Some(SessionMessage {
                role: "user".into(),
                text: line["text"].as_str().unwrap_or("").to_owned(),
                activities: Vec::new(),
            }),
            "assistant" => {
                let mut activities: Vec<Value> = line["thoughts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .filter(|text| !text.trim().is_empty())
                    .map(|text| json!({"kind":"thinking","text":text}))
                    .collect();
                for tool in line["tools"].as_array().into_iter().flatten() {
                    let name = tool["name"].as_str().unwrap_or("Tool");
                    activities.push(json!({"kind":"tool","text":tool_call_text(name, &lower_keys(&tool["input"]))}));
                    if let Some(output) = tool_output_text(&tool["output"]) {
                        let kind = if tool["status"] == "failed" {
                            "tool_error"
                        } else {
                            "tool_output"
                        };
                        activities.push(json!({"kind":kind,"text":output}));
                    }
                }
                Some(SessionMessage {
                    role: "assistant".into(),
                    text: line["text"].as_str().unwrap_or("").to_owned(),
                    activities,
                })
            }
            _ => None,
        }
    }

    fn session_usage(&self, line: &Value, usage: &mut SessionUsage) {
        // Antigravity reports the context fill, not per-call tokens, for saved conversations.
        if line["type"] == "context" {
            usage.context_used = line["used"].as_u64();
            usage.context_window = line["size"].as_u64().filter(|size| *size > 0);
        }
    }

    fn metrics_line(&self, v: &Value, s: &mut FileState) {
        let Some(session) = v["sessionId"].as_str() else {
            return;
        };
        s.session = session.into();
        if v["type"] != "assistant" {
            return;
        }
        // Saved conversations carry no per-step times; the conversation's last update stands in.
        let Some(at) = v["sessionUpdatedAt"]
            .as_str()
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.timestamp())
        else {
            return;
        };
        for tool in v["tools"].as_array().into_iter().flatten() {
            let Some(call) = tool["id"].as_str() else {
                continue;
            };
            let id = format!("local:{ID}:tool:{session}:{call}");
            let mut r = row(&id, ID, session, "", at, "activity");
            r["tool"] = tool["name"].clone();
            s.rows.insert(id, r);
            let outcome = match tool["status"].as_str() {
                Some("completed") => "tool_ok",
                Some("failed") => "tool_error",
                _ => continue,
            };
            let id = format!("local:{ID}:result:{session}:{call}");
            let mut r = row(&id, ID, session, "", at, "outcome");
            r["outcome"] = json!(outcome);
            s.rows.insert(id, r);
        }
    }
}

/// Antigravity CLI's own data folder.
pub(super) fn data_dir(home: &Path) -> PathBuf {
    home.join(".gemini").join("antigravity-cli")
}

/// Noai's read-only copy of Antigravity conversations, one `.jsonl` each.
fn mirror_dir() -> Option<PathBuf> {
    crate::platform::app_data_dir()
        .ok()
        .map(|dir| dir.join("agent-history").join(ID))
}

/// Tool parameters use Go field names (`Path`, `CommandLine`); the shared
/// formatter looks for lowercase keys.
fn lower_keys(input: &Value) -> Value {
    let Some(map) = input.as_object() else {
        return input.clone();
    };
    let mut out = Map::new();
    for (key, value) in map {
        let key = match key.as_str() {
            "CommandLine" => "command".to_owned(),
            "AbsolutePath" | "TargetFile" | "Path" | "SearchPath" | "DirectoryPath" => {
                "path".to_owned()
            }
            "Url" | "URL" => "url".to_owned(),
            "Query" | "Pattern" => key.to_ascii_lowercase(),
            other => other.to_owned(),
        };
        out.entry(key).or_insert_with(|| value.clone());
    }
    Value::Object(out)
}

/// Words in a response's end reason or error that mean the model's safety
/// filter withheld it (Gemini's PROHIBITED_CONTENT, SAFETY and RECITATION).
fn is_refusal(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    [
        "PROHIBITED_CONTENT",
        "SAFETY",
        "RECITATION",
        "BLOCKLIST",
        "SPII",
    ]
    .iter()
    .any(|word| upper.contains(word))
}

fn parse_antigravity(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let mut replies = REPLIES
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    fn flush(
        replies: &mut BTreeMap<String, String>,
        request: &RunRequest,
        events: &mut Vec<RunEvent>,
    ) {
        if let Some(text) = replies.remove(&request.run_id) {
            if !text.trim().is_empty() {
                events.push(RunEvent::new(
                    request,
                    "text",
                    Some(text.trim_end().to_owned()),
                ));
            }
        }
    }
    match value["event"].as_str().unwrap_or("") {
        "init" => {
            // A run can start over after a timed wait; drop anything left from before.
            replies.remove(&request.run_id);
            thoughts().remove(&request.run_id);
            if let Some(id) = value["conversation_id"]
                .as_str()
                .filter(|id| !id.is_empty())
            {
                let mut event = RunEvent::new(request, "session", None);
                event.resume_id = Some(id.to_owned());
                events.push(event);
            }
        }
        "step_update" => {
            let step = &value["step_update"];
            let state = step["state"].as_str().unwrap_or("");
            match step["step_type"].as_str().unwrap_or("") {
                "agent_response" => {
                    if let Some(text) = step["thinking_delta"]
                        .as_str()
                        .filter(|text| !text.is_empty())
                    {
                        let mut thoughts = thoughts();
                        let entry = thoughts.entry(request.run_id.clone()).or_default();
                        entry.0.push_str(text);
                        entry.1 = true;
                    }
                    if let Some(text) = step["text_delta"].as_str() {
                        replies
                            .entry(request.run_id.clone())
                            .or_default()
                            .push_str(text);
                    }
                    if state != "ACTIVE" {
                        flush_thoughts(request, &mut events);
                        flush(&mut replies, request, &mut events);
                    }
                    let reason = [&step["finished_reason"], &step["error"]]
                        .iter()
                        .filter_map(|part| part.as_str())
                        .collect::<Vec<_>>()
                        .join(" ");
                    if is_refusal(&reason) {
                        events.push(safeguard(request));
                    }
                }
                "tool" => {
                    let info = &step["tool_info"];
                    let name = info["name"]
                        .as_str()
                        .or(step["tool_name"].as_str())
                        .unwrap_or("Tool");
                    if state == "ACTIVE" {
                        flush_thoughts(request, &mut events);
                        flush(&mut replies, request, &mut events);
                        events.push(RunEvent::new(
                            request,
                            "activity",
                            Some(tool_call_text(name, &lower_keys(&info["parameters"]))),
                        ));
                    } else {
                        // Errors come as text or as `{type, message}`.
                        let error = if info["error"]["message"].is_string() {
                            &info["error"]["message"]
                        } else {
                            &info["error"]
                        };
                        let failed = state == "ERROR" || !error.is_null();
                        let output = if failed && !error.is_null() {
                            error
                        } else {
                            &info["output"]
                        };
                        if let Some(text) = tool_output_text(output) {
                            events.push(RunEvent::new(
                                request,
                                if failed { "tool_error" } else { "tool_output" },
                                Some(text),
                            ));
                        }
                    }
                }
                _ => {}
            }
        }
        "result" => {
            flush_thoughts(request, &mut events);
            flush(&mut replies, request, &mut events);
            let result = &value["result"];
            let conversation = result["conversation_id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .map(str::to_owned);
            let streamed = thoughts()
                .remove(&request.run_id)
                .is_some_and(|(_, any)| any);
            let thought = result["usage"]["thinking_tokens"]
                .as_u64()
                .is_some_and(|tokens| tokens > 0);
            if thought && !streamed && !cfg!(test) {
                if let Some(id) = conversation.as_deref().or(request.resume_id.as_deref()) {
                    let text = saved_thoughts(id, &request.project_path).join("\n\n");
                    if !text.trim().is_empty() {
                        events.push(RunEvent::new(request, "reasoning", Some(text)));
                    }
                }
            }
            if let Some(denied) = denied_notice(&result["denied_actions"]) {
                events.push(RunEvent::new(request, "notice", Some(denied)));
            }
            if let Some(mut event) = token_event(
                request,
                &result_tokens(&result["usage"]),
                &TOKENS,
                false,
                false,
            ) {
                event.resume_id = conversation.or_else(|| request.resume_id.clone());
                events.push(event);
            }
            let reason = [&result["finished_reason"], &result["error"]]
                .iter()
                .filter_map(|part| part.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            if is_refusal(&reason) {
                events.push(safeguard(request));
            } else if result["status"] != "SUCCESS" {
                events.push(RunEvent::new(
                    request,
                    "error",
                    Some(
                        result["error"]
                            .as_str()
                            .filter(|error| !error.trim().is_empty())
                            .unwrap_or("Antigravity reported an error.")
                            .to_owned(),
                    ),
                ));
            }
        }
        _ => {}
    }
    events
}

fn thoughts() -> std::sync::MutexGuard<'static, BTreeMap<String, (String, bool)>> {
    THOUGHTS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Emits streamed thinking (if any) before the step that follows it.
fn flush_thoughts(request: &RunRequest, events: &mut Vec<RunEvent>) {
    if let Some(entry) = thoughts().get_mut(&request.run_id) {
        let text = std::mem::take(&mut entry.0);
        if !text.trim().is_empty() {
            events.push(RunEvent::new(
                request,
                "reasoning",
                Some(text.trim().to_owned()),
            ));
        }
    }
}

/// This run's thinking, read back from the saved conversation (at most [`THOUGHTS_TIMEOUT`]).
fn saved_thoughts(id: &str, cwd: &str) -> Vec<String> {
    let (send, receive) = std::sync::mpsc::channel();
    let (id, cwd) = (id.to_owned(), cwd.to_owned());
    std::thread::spawn(move || {
        let _ = send.send(antigravity_history::latest_thoughts(&id, &cwd));
    });
    receive.recv_timeout(THOUGHTS_TIMEOUT).unwrap_or_default()
}

/// Headless runs can't ask for approval: say which actions were refused.
fn denied_notice(denied: &Value) -> Option<String> {
    let mut names: Vec<String> = denied
        .as_array()?
        .iter()
        .filter_map(|action| {
            action["display_name"]
                .as_str()
                .or(action["action"].as_str())
                .map(str::to_owned)
        })
        .collect();
    names.dedup();
    (!names.is_empty()).then(|| format!(
        "Antigravity wasn’t allowed to use {} in this run, because headless runs can’t ask for approval. Allow it in Antigravity’s settings (permissions.allow), choose another permission mode, or turn on bypass for this job.",
        names.join(", ")
    ))
}

fn safeguard(request: &RunRequest) -> RunEvent {
    RunEvent::new(
        request,
        "safeguard",
        Some("The model’s safety filter stopped one of Antigravity’s responses, so its text was withheld and any work it planned next may not have run.".into()),
    )
}

/// One run's tokens. Thinking tokens count as output.
fn result_tokens(usage: &Value) -> Value {
    let count = |key: &str| usage[key].as_u64().unwrap_or(0);
    if !usage["input_tokens"].is_u64() || !usage["output_tokens"].is_u64() {
        return Value::Null;
    }
    if count("input_tokens") + count("output_tokens") + count("cache_read_tokens") == 0 {
        return Value::Null;
    }
    json!({
        "input": count("input_tokens"),
        "output": count("output_tokens") + count("thinking_tokens"),
        "cache_read": count("cache_read_tokens"),
        "cache_write": 0,
    })
}

/// "model X is out of quota until <time>": the time it names.
fn until_time(message: &str) -> Option<u64> {
    let lower = message.to_ascii_lowercase();
    let at = lower.find("out of quota until ")? + "out of quota until ".len();
    let rest = message[at..].trim();
    let first = rest
        .split(|c: char| c.is_whitespace() || c == ';' || c == ',')
        .next()?
        .trim_end_matches('.');
    if let Ok(date) = chrono::DateTime::parse_from_rfc3339(first) {
        return u64::try_from(date.timestamp()).ok();
    }
    // Go's default time format: "2026-12-07 00:59:31 +0000 UTC".
    let mut parts = rest.split_whitespace();
    let text = [parts.next()?, parts.next()?, parts.next()?].join(" ");
    chrono::DateTime::parse_from_str(&text, "%Y-%m-%d %H:%M:%S%.f %z")
        .ok()
        .and_then(|date| u64::try_from(date.timestamp()).ok())
}

enum Problem {
    SignedOut,
    Other(String),
}

/// Runs the CLI's `/usage` command. It answers locally, without a model call,
/// unless slash commands are turned off, when the text would go to the model
/// as a prompt; Noai never sends it then.
async fn read_usage() -> Result<Value, Problem> {
    let Some(binary) = find_binary(EXECUTABLE) else {
        return Err(Problem::Other("Antigravity CLI isn't installed.".into()));
    };
    let home = crate::platform::home_dir().map_err(Problem::Other)?;
    let disabled = std::fs::read_to_string(data_dir(&home).join("settings.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|settings| settings["disableSlashCommands"] == true);
    if disabled {
        return Err(Problem::Other("Slash commands are turned off in Antigravity’s settings, so Noai can’t read /usage without it reaching the model.".into()));
    }
    let output = timeout(
        Duration::from_secs(30),
        Command::new(&binary)
            .args(["--output-format", "json", "--print=/usage"])
            .current_dir(&home)
            .env("PATH", crate::platform::child_path(&binary))
            .stdin(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let output = match output {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return Err(Problem::Other(format!(
                "Antigravity CLI couldn't start: {error}"
            )))
        }
        Err(_) => {
            return Err(Problem::Other(
                "Antigravity CLI didn't answer in time.".into(),
            ))
        }
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let report = text
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .unwrap_or(Value::Null);
    if report["command"]["name"] == "usage" && report["status"] == "SUCCESS" {
        let data = report["command"]["data"].clone();
        if let Ok(mut last) = LAST_USAGE.lock() {
            *last = Some((now(), data.clone()));
        }
        return Ok(data);
    }
    let error = report["error"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| String::from_utf8_lossy(&output.stderr).trim().to_owned());
    let lower = error.to_ascii_lowercase();
    if [
        "sign in",
        "signed in",
        "log in",
        "logged in",
        "unauthenticated",
        "authenticate",
    ]
    .iter()
    .any(|word| lower.contains(word))
    {
        return Err(Problem::SignedOut);
    }
    Err(Problem::Other(if error.is_empty() {
        "Antigravity didn't report usage.".into()
    } else {
        error
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect()
    }))
}

/// A `/usage` report at most two minutes old, read again when older. Blocking:
/// `limit_reset` is synchronous, and the call costs no tokens.
fn fresh_usage_blocking(now_epoch: u64) -> Option<Value> {
    if let Some((at, data)) = LAST_USAGE.lock().ok()?.clone() {
        if now_epoch.saturating_sub(at) <= 120 {
            return Some(data);
        }
    }
    // Its own thread and runtime, so this works inside or outside an async task.
    std::thread::spawn(|| {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()?
            .block_on(read_usage())
            .ok()
    })
    .join()
    .ok()
    .flatten()
}

/// Every quota bucket in a `/usage` report: (group, bucket).
fn buckets(report: &Value) -> impl Iterator<Item = (&Value, &Value)> {
    report["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|group| {
            group["buckets"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |bucket| (group, bucket))
        })
}

/// A bucket's reset; an unused window reports the Unix epoch, which means none.
fn reset_time(bucket: &Value, now_epoch: u64) -> Option<u64> {
    let at = chrono::DateTime::parse_from_rfc3339(bucket["reset_time"].as_str()?).ok()?;
    u64::try_from(at.timestamp())
        .ok()
        .filter(|at| *at > now_epoch)
}

/// The latest reset of a window Antigravity reports as used up.
fn exhausted_window_reset(report: &Value, now_epoch: u64) -> Option<u64> {
    buckets(report)
        .filter(|(_, bucket)| {
            bucket["remaining_fraction"]
                .as_f64()
                .is_some_and(|left| left <= 0.0)
        })
        .filter_map(|(_, bucket)| reset_time(bucket, now_epoch))
        .filter(|reset| *reset - now_epoch <= 8 * 24 * 3600)
        .max()
}

/// "weekly", "5h", "daily": the window's length, when it's one of those.
fn window_seconds(window: &str) -> Option<u64> {
    let window = window.trim().to_ascii_lowercase();
    match window.as_str() {
        "weekly" | "week" => return Some(7 * 86_400),
        "daily" | "day" => return Some(86_400),
        "hourly" | "hour" => return Some(3_600),
        _ => {}
    }
    let digits: String = window.chars().take_while(char::is_ascii_digit).collect();
    let amount: u64 = digits.parse().ok()?;
    let unit = match &window[digits.len()..] {
        "h" | "hr" | "hour" | "hours" => 3_600,
        "d" | "day" | "days" => 86_400,
        "m" | "min" | "minutes" => 60,
        "w" | "week" | "weeks" => 7 * 86_400,
        _ => return None,
    };
    Some(amount * unit)
}

fn snapshot(report: &Value, plan: Option<String>, now_epoch: u64) -> ProviderUsageSnapshot {
    let windows: Vec<ProviderUsageWindow> = buckets(report)
        .filter_map(|(group, bucket)| {
            let left = bucket["remaining_fraction"].as_f64()?;
            let seconds = bucket["window"].as_str().and_then(window_seconds);
            let kind = seconds.map_or_else(
                || bucket["name"].as_str().unwrap_or("Limit").to_owned(),
                crate::providers::window_label,
            );
            let label = match group["name"].as_str() {
                Some(group) if !group.is_empty() => format!("{group} · {kind}"),
                _ => kind,
            };
            Some(ProviderUsageWindow {
                label,
                unit: None,
                used_percent: Some(((1.0 - left) * 100.0).clamp(0.0, 100.0)),
                remaining: None,
                limit: None,
                resets_at: reset_time(bucket, now_epoch),
                window_seconds: seconds,
                expired: false,
            })
        })
        .collect();
    ProviderUsageSnapshot {
        id: ID,
        label: LABEL,
        account_label: None,
        plan,
        source: "provider",
        status: if windows.is_empty() {
            "unavailable"
        } else {
            "available"
        },
        fetched_at: Some(now_epoch),
        detail: windows
            .is_empty()
            .then(|| "Antigravity reported no quota windows.".into()),
        windows,
        setup: None,
    }
}

fn sign_in_guide() -> ProviderUsageSnapshot {
    let mut snapshot = unavailable(ID, LABEL, "Antigravity CLI isn't signed in.");
    snapshot.setup = Some(SetupGuide {
        title: "Sign in to Antigravity".into(),
        summary: "Noai reads your Antigravity quota through the CLI's own sign-in. It never sees or stores the credentials.".into(),
        steps: vec![
            SetupStep::run("Start Antigravity and pick how to sign in. Your browser opens.", "agy"),
            SetupStep::say("Come back here and press Check again."),
        ],
    });
    snapshot
}

/// The CLI's own list (`agy models`: `id<TAB>label` per line).
async fn agy_models() -> Vec<HarnessModel> {
    let Some(binary) = find_binary(EXECUTABLE) else {
        return vec![];
    };
    let output = timeout(
        Duration::from_secs(30),
        Command::new(&binary)
            .arg("models")
            .env("PATH", crate::platform::child_path(&binary))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    let Ok(Ok(output)) = output else {
        return vec![];
    };
    models_from_list(&String::from_utf8_lossy(&output.stdout))
}

fn models_from_list(text: &str) -> Vec<HarnessModel> {
    text.lines()
        .filter_map(|line| {
            let (id, label) = line.split_once('\t')?;
            let id = id.trim();
            (!id.is_empty() && !id.contains(char::is_whitespace)).then(|| HarnessModel {
                id: id.into(),
                label: label.trim().into(),
                source: "agent",
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: ID.into(),
            model: None,
            project_path: "/p".into(),
            prompt: "hi".into(),
            resume_id: None,
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    fn has(args: &[String], pair: [&str; 2]) -> bool {
        args.windows(2).any(|window| window == pair)
    }

    #[test]
    fn args_map_permissions_resume_and_model() {
        let mut r = request();
        let args = Antigravity.args(&r);
        assert!(has(&args, ["--input-format", "stream-json"]));
        assert!(has(&args, ["--output-format", "stream-json"]));
        assert!(args.contains(&"--disable-slash-commands".to_owned()));
        assert!(!args.iter().any(|arg| arg == "--mode" || arg == "--print"));
        r.permissions = Some(JobPermissions::WorkspaceWrite);
        assert!(has(&Antigravity.args(&r), ["--mode", "accept-edits"]));
        r.permissions = Some(JobPermissions::AutoReview);
        assert!(has(&Antigravity.args(&r), ["--mode", "auto"]));
        r.permissions = Some(JobPermissions::ReadOnly);
        let args = Antigravity.args(&r);
        let settings = args[args.iter().position(|arg| arg == "--settings").unwrap() + 1].clone();
        assert_eq!(
            serde_json::from_str::<Value>(&settings).unwrap()["toolPermission"],
            "strict"
        );
        assert!(!args.contains(&"plan".to_owned()));
        r.resume_id = Some("conv-1".into());
        r.model = Some("gemini-3.8-flash-low".into());
        let args = Antigravity.args(&r);
        assert!(has(&args, ["--conversation", "conv-1"]));
        assert!(has(&args, ["--model", "gemini-3.8-flash-low"]));
        assert!(!args.contains(&"--dangerously-skip-permissions".to_owned()));
        r.dangerously_bypass_permissions = true;
        let args = Antigravity.args(&r);
        assert!(args.contains(&"--dangerously-skip-permissions".to_owned()));
        assert!(!args.contains(&"--settings".to_owned()));
    }

    #[test]
    fn prompt_is_one_stream_json_message() {
        let line = Antigravity.stdin(&request(), "Fix \"it\"\nplease");
        assert!(line.ends_with('\n'));
        assert_eq!(line.matches('\n').count(), 1);
        let value: Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(value["event"], "user");
        assert_eq!(value["message"]["content"], "Fix \"it\"\nplease");
    }

    /// The lines agy 1.5.20 printed for a one-tool run.
    #[test]
    fn stream_events_become_run_events() {
        let r = request();
        let lines = [
            json!({"event":"init","conversation_id":"d42","init":{"model":"gemini-3.8-flash-low","permission_mode":"request-review"}}),
            json!({"event":"step_update","step_update":{"conversation_id":"d42","step_index":0,"state":"DONE","step_type":"user_input"}}),
            json!({"event":"step_update","step_update":{"conversation_id":"d42","step_index":1,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":9289,"output_tokens":80}}}),
            json!({"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/p/a.txt"}}}}),
            json!({"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/p/a.txt"},"output":"1 lines, 3 bytes"}}}),
            json!({"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"hi"}}),
            json!({"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":" there\n"}}),
            json!({"event":"result","result":{"conversation_id":"d42","status":"SUCCESS","response":"hi there\n","num_turns":1,"usage":{"input_tokens":11496,"output_tokens":81,"thinking_tokens":4,"cache_read_tokens":7248,"total_tokens":11577}}}),
        ];
        let events: Vec<RunEvent> = lines
            .iter()
            .flat_map(|line| Antigravity.parse(&r, line))
            .collect();
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(
            kinds,
            ["session", "activity", "tool_output", "text", "usage"]
        );
        assert_eq!(events[0].resume_id.as_deref(), Some("d42"));
        assert_eq!(events[1].text.as_deref(), Some("read_file\n/p/a.txt"));
        assert_eq!(events[3].text.as_deref(), Some("hi there"));
        let usage = events[4].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 11496 + 7248);
        assert_eq!(usage["outputTokens"], 85);
        assert_eq!(usage["cacheReadTokens"], 7248);
        assert_eq!(events[4].resume_id.as_deref(), Some("d42"));
    }

    #[test]
    fn failed_result_is_an_error_and_a_blocked_one_a_safeguard() {
        let r = request();
        let failed = json!({"event":"result","result":{"conversation_id":"","status":"ERROR","error":"You have exhausted your quota on this model.","usage":{"input_tokens":0,"output_tokens":0},"finished_reason":"error"}});
        let events = Antigravity.parse(&r, &failed);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "error");
        assert_eq!(
            events[0].text.as_deref(),
            Some("You have exhausted your quota on this model.")
        );
        let blocked = json!({"event":"result","result":{"conversation_id":"c1","status":"ERROR","error":"response blocked","finished_reason":"FINISH_REASON_PROHIBITED_CONTENT","usage":{"input_tokens":10,"output_tokens":0}}});
        let kinds: Vec<_> = Antigravity
            .parse(&r, &blocked)
            .iter()
            .map(|e| e.kind)
            .collect();
        assert_eq!(kinds, ["usage", "safeguard"]);
    }

    #[test]
    fn auto_mode_fallback_becomes_a_notice() {
        let r = request();
        assert!(Antigravity
            .stderr_notice(&r, "warning: --mode auto is not available for this account; continuing in the default mode.")
            .is_some());
        assert!(Antigravity
            .stderr_notice(&r, "warning: something else")
            .is_none());
    }

    #[test]
    fn quota_message_with_a_time_resets_then() {
        let message = "Model x is out of quota until 2026-12-07T00:59:31Z";
        assert!(Antigravity.quota_on_model(message, "x"));
        assert!(!Antigravity.quota_on_model(message, "other"));
        assert!(!Antigravity.quota_on_model("Account x is out of quota until tomorrow", "x"));
        let at = until_time(
            "model gemini-4-hydrogen-high is out of quota until 2026-12-07T00:59:31Z; pick another",
        )
        .unwrap();
        assert_eq!(at, 1_796_605_171);
        let go = until_time("model x is out of quota until 2026-12-07 00:59:31 +0000 UTC").unwrap();
        assert_eq!(go, 1_796_605_171);
        assert_eq!(
            Antigravity.limit_reset("model x is out of quota until 2026-12-07T00:59:31Z", 0),
            Some(1_796_605_171)
        );
    }

    /// The `/usage` data agy 1.5.20 returned for a free-tier account.
    fn usage_report() -> Value {
        json!({"groups":[
            {"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.9892,"reset_time":"2026-12-07T00:59:31Z"}]},
            {"name":"Claude and GPT models","buckets":[
                {"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},
                {"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0,"reset_time":"2026-11-30T05:00:00Z"}]}]})
    }

    #[test]
    fn usage_report_becomes_windows() {
        let now = 1_796_000_000;
        let report = snapshot(&usage_report(), None, now);
        assert_eq!(report.status, "available");
        let labels: Vec<_> = report.windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Gemini Models · Weekly limit",
                "Claude and GPT models · Weekly limit",
                "Claude and GPT models · 5-hour limit"
            ]
        );
        let gemini = &report.windows[0];
        assert!((gemini.used_percent.unwrap() - 1.08).abs() < 0.01);
        assert_eq!(gemini.resets_at, Some(1_796_605_171));
        assert_eq!(gemini.window_seconds, Some(7 * 86_400));
        // An untouched window reports the epoch: no reset is shown.
        assert_eq!(report.windows[1].resets_at, None);
        assert_eq!(report.windows[2].window_seconds, Some(5 * 3_600));
        assert_eq!(report.windows[2].used_percent, Some(100.0));
        assert_eq!(
            exhausted_window_reset(&usage_report(), now),
            Some(1_796_014_800)
        );
        assert!(snapshot(&json!({"groups":[]}), None, now).detail.is_some());
    }

    #[test]
    fn tool_errors_thinking_and_denied_actions_are_reported() {
        let mut request = request();
        request.run_id = "run-errors".into();
        let step = |update: Value| json!({"event":"step_update","step_update":update});
        let mut events = Vec::new();
        for line in [
            step(
                json!({"state":"ACTIVE","step_type":"agent_response","thinking_delta":"Count the lines."}),
            ),
            step(
                json!({"state":"ACTIVE","step_type":"tool","tool_info":{"name":"run_command","parameters":{"CommandLine":"wc -l a.txt"}}}),
            ),
            step(
                json!({"state":"ERROR","step_type":"tool","tool_info":{"name":"run_command","parameters":{"CommandLine":"wc -l a.txt"},
                "error":{"type":"TOOL_ERROR","message":"user denied permission to run command"}}}),
            ),
            json!({"event":"result","result":{"status":"SUCCESS","usage":{"input_tokens":5,"output_tokens":2,"thinking_tokens":1},
                "denied_actions":[{"action":"command","display_name":"Bash"}]}}),
        ] {
            events.extend(parse_antigravity(&request, &line));
        }
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(
            kinds,
            ["reasoning", "activity", "tool_error", "notice", "usage"]
        );
        assert_eq!(events[0].text.as_deref(), Some("Count the lines."));
        assert!(events[2]
            .text
            .as_deref()
            .unwrap()
            .contains("denied permission"));
        assert!(events[3].text.as_deref().unwrap().contains("Bash"));
    }

    #[test]
    fn model_list_reads_tab_separated_lines() {
        let models = models_from_list("Fetching available models...\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)\nclaude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)\n");
        let ids: Vec<_> = models.iter().map(|model| model.id.as_str()).collect();
        assert_eq!(ids, ["gemini-3.8-flash-low", "claude-sonnet-4-6"]);
        assert_eq!(models[0].label, "Gemini 3.8 Flash (Low)");
    }

    #[test]
    fn mirror_lines_feed_sessions_and_metrics() {
        let meta = json!({"type":"session_meta","sessionId":"s1","title":"Basic addition","cwd":"/code","sessionUpdatedAt":"2026-11-30T00:59:31Z"});
        let found = Antigravity.session_meta(&meta);
        assert_eq!(found.session_id.as_deref(), Some("s1"));
        assert_eq!(found.title.as_deref(), Some("Basic addition"));
        assert_eq!(found.project_path.as_deref(), Some("/code"));
        let reply = json!({"type":"assistant","sessionId":"s1","sessionUpdatedAt":"2026-11-30T00:59:31Z","text":"4","thoughts":["Adding."],
            "tools":[{"id":"call_1","name":"read_file","input":{"Path":"/code/a.txt"},"status":"completed","output":"hi"}]});
        let message = Antigravity.session_message(&reply).unwrap();
        assert_eq!(message.text, "4");
        let kinds: Vec<_> = message
            .activities
            .iter()
            .map(|a| a["kind"].as_str().unwrap())
            .collect();
        assert_eq!(kinds, ["thinking", "tool", "tool_output"]);
        assert_eq!(message.activities[1]["text"], "read_file\n/code/a.txt");
        let mut usage = SessionUsage::default();
        Antigravity.session_usage(
            &json!({"type":"context","sessionId":"s1","used":10656,"size":1048576}),
            &mut usage,
        );
        assert_eq!(
            (usage.context_used, usage.context_window),
            (Some(10656), Some(1048576))
        );
        let mut state = FileState::default();
        Antigravity.metrics_line(&meta, &mut state);
        Antigravity.metrics_line(&reply, &mut state);
        Antigravity.metrics_line(&reply, &mut state);
        assert_eq!(state.rows.len(), 2);
        assert_eq!(
            state.rows["local:antigravity:tool:s1:call_1"]["tool"],
            "read_file"
        );
        assert_eq!(
            state.rows["local:antigravity:result:s1:call_1"]["outcome"],
            "tool_ok"
        );
    }
}
