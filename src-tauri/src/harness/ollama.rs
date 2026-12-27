//! Ollama: models running on this computer through the local Ollama server.
//!
//! `ollama run` only prints plain text and keeps no conversations, so runs go
//! to the server's chat API instead (`POST /api/chat`, streamed as one JSON
//! object per line), sent with `curl`. The `ollama` CLI still has to be
//! installed: it is what Noai detects, and what the account steps use.
//!
//! The chat API is stateless, so Noai keeps each conversation itself, in
//! `<data dir>/agent-history/ollama/<session>.jsonl`. A run reads the earlier
//! turns from there and sends them with the new prompt; when the reply is
//! finished both turns are appended. Those files are what the Sessions tab,
//! the metrics importer and resumed chats read.
//!
//! The models have no tools here: they can't read or change files or run
//! commands, so there is only one permission mode and nothing to bypass.

use super::{token_event, BoxFuture, Harness, HistoryRoot, Permission, SessionMessage};
use super::{SessionMeta, SessionUsage, TokenKeys, Tokens};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::local_metrics::{row, FileState};
use crate::providers::{
    AccountSection, HarnessModel, ProviderUsageSnapshot, SetupGuide, SetupStep,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

const ID: &str = "ollama";
const LABEL: &str = "Ollama";
const DEFAULT_HOST: &str = "127.0.0.1:11434";

pub struct Ollama;

/// The final chat chunk's counts. `prompt_eval_count` already includes the
/// prompt tokens Ollama reused from its cache (`prompt_eval_cached_count`).
const TOKENS: TokenKeys = TokenKeys {
    input: "prompt_eval_count",
    output: "eval_count",
    cache_read: "prompt_eval_cached_count",
    cache_write: "cache_write",
    input_includes_cache: false,
};

const PERMISSIONS: &[Permission] = &[Permission {
    id: JobPermissions::ProviderDefault,
    label: "Chat only",
    description: "The model answers in text. Ollama gives it no tools here, so it can't read or change files or run commands.",
}];

/// A run between `stdin` (which sends the conversation) and the final chunk.
#[derive(Default)]
struct Turn {
    session: String,
    prompt: String,
    title: String,
    cwd: String,
    reply: String,
    thinking: String,
    started: bool,
}

/// Turns in flight, keyed by run ID.
static TURNS: Mutex<BTreeMap<String, Turn>> = Mutex::new(BTreeMap::new());
/// Context window per loaded model, from `/api/ps`.
static CONTEXT_LIMITS: Mutex<BTreeMap<String, u64>> = Mutex::new(BTreeMap::new());

fn turns() -> std::sync::MutexGuard<'static, BTreeMap<String, Turn>> {
    TURNS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Harness for Ollama {
    fn uses_local_server(&self) -> bool {
        true
    }
    fn id(&self) -> &'static str {
        ID
    }
    fn models_run_locally(&self) -> bool {
        true
    }
    fn label(&self) -> &'static str {
        LABEL
    }
    fn runner(&self) -> Option<&'static str> {
        Some("curl")
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ProviderDefault
    }
    fn bypass_description(&self) -> &'static str {
        "Ollama models have no tools here, so there is nothing to approve or bypass."
    }

    fn args(&self, _request: &RunRequest) -> Vec<String> {
        [
            "--silent",
            "--show-error",
            "--no-buffer",
            "--fail-with-body",
            "--connect-timeout",
            "10",
            "--noproxy",
            "127.0.0.1,localhost,::1",
            "--header",
            "Content-Type: application/json",
            "--data-binary",
            "@-",
        ]
        .into_iter()
        .map(str::to_owned)
        .chain([format!("{}/api/chat", base_url())])
        .collect()
    }

    fn stdin(&self, request: &RunRequest, prompt: &str) -> String {
        let session = session_id(request);
        // Noai's standing instructions (scheduled jobs) go first in the prompt.
        // Small local models follow them better as a system message, with the
        // user's own words as the turn.
        let (system, prompt) = split_instructions(prompt, &request.prompt);
        let mut messages: Vec<Value> = system
            .map(|text| json!({"role": "system", "content": text}))
            .into_iter()
            .collect();
        messages.extend(
            session
                .as_deref()
                .and_then(transcript_path)
                .map(|path| history(&path))
                .unwrap_or_default(),
        );
        messages.push(json!({"role": "user", "content": prompt}));
        let model = request
            .model
            .clone()
            .filter(|model| !model.trim().is_empty())
            .or_else(default_model)
            .unwrap_or_default();
        turns().insert(
            request.run_id.clone(),
            Turn {
                session: session.unwrap_or_default(),
                prompt: prompt.to_owned(),
                title: title(&request.prompt),
                cwd: request.project_path.clone(),
                ..Turn::default()
            },
        );
        format!(
            "{}\n",
            json!({"model": model, "messages": messages, "stream": true})
        )
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_chat(request, value)
    }

    fn stderr_notice(&self, _request: &RunRequest, line: &str) -> Option<String> {
        let lower = line.to_ascii_lowercase();
        (lower.contains("couldn't connect") || lower.contains("connection refused") || lower.contains("curl: (7)"))
            .then(|| format!("The Ollama server isn't answering at {}. Start it with `ollama serve` or open the Ollama app, then try again.", base_url()))
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(async {
            let names = match get_json("/api/tags").await {
                Some(tags) => tag_names(&tags),
                None => installed_models(&models_dir()),
            };
            names
                .into_iter()
                .map(|name| HarnessModel {
                    label: name.clone(),
                    id: name,
                    source: "agent",
                })
                .collect()
        })
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            let url = base_url();
            let Some(version) = get_json("/api/version").await else {
                let mut snapshot = crate::providers::unavailable(
                    ID,
                    LABEL,
                    &format!("The Ollama server isn't answering at {url}"),
                );
                snapshot.status = "error";
                snapshot.setup = Some(SetupGuide {
                    title: "Start Ollama".into(),
                    summary: format!("Noai talks to the Ollama server at {url}. Start it and keep it running while Ollama jobs and chats run. Set OLLAMA_HOST before starting Noai to use another address."),
                    steps: vec![
                        SetupStep::run("Start the server in a terminal (or open the Ollama app).", "ollama serve"),
                        SetupStep::link("Get Ollama for your operating system.", "https://ollama.com/download"),
                        SetupStep::say("Come back here and press Check again."),
                    ],
                });
                return snapshot;
            };
            let loaded = get_json("/api/ps")
                .await
                .map(|ps| {
                    remember_context_limits(&ps);
                    tag_names(&ps)
                })
                .unwrap_or_default();
            let installed = get_json("/api/tags")
                .await
                .map(|tags| tag_names(&tags).len())
                .unwrap_or(0);
            let mut detail = format!(
                "Local server. Ollama {} at {url} · {installed} model{} installed",
                version["version"]
                    .as_str()
                    .unwrap_or("(version not reported)"),
                if installed == 1 { "" } else { "s" },
            );
            if !loaded.is_empty() {
                detail.push_str(&format!(" · loaded now: {}", loaded.join(", ")));
            }
            ProviderUsageSnapshot {
                id: ID,
                label: LABEL,
                account_label: None,
                plan: Some("Local".into()),
                source: "local server",
                status: "available",
                fetched_at: Some(crate::providers::now()),
                windows: vec![],
                detail: Some(detail),
                setup: None,
            }
        })
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }

    fn usage_sources(&self) -> Vec<SetupStep> {
        vec![SetupStep::run(
            "Noai asks your Ollama server for its version, and /api/tags and /api/ps for its models. Ollama has no usage limits.",
            &format!("{}/api/version", base_url()),
        )]
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Check the server",
                "Local models need no account. Noai only needs the Ollama server running on this computer.",
                vec![
                    SetupStep::run("See which models are installed.", "ollama list"),
                    SetupStep::run("See which models are loaded right now.", "ollama ps"),
                ],
            ),
            AccountSection::new(
                "Change models",
                "Any model you pull shows up in Noai's Models tab and model pickers.",
                vec![
                    SetupStep::run("Pull a small model to try.", "ollama pull qwen3:0.6b"),
                    SetupStep::run("Remove a model you no longer need.", "ollama rm qwen3:0.6b"),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Noai uses http://127.0.0.1:11434, or OLLAMA_HOST when it is set for Noai. Without a chosen model, a run uses the model you pulled most recently.",
                vec![
                    SetupStep::run("Start the server if it isn't running.", "ollama serve"),
                    SetupStep::say("To use another server, set OLLAMA_HOST (for example 192.168.1.5:11434) before starting Noai, then restart Noai and any background service using the same environment."),
                ],
            ),
            AccountSection::new(
                "Sign out",
                "Only cloud models use an ollama.com account. Local models keep working after you sign out.",
                vec![SetupStep::run("Sign out of ollama.com.", "ollama signout")],
            ),
        ]
    }

    fn history_roots(&self, _home: &Path) -> Vec<HistoryRoot> {
        history_dir()
            .map(|path| HistoryRoot {
                path,
                archived: false,
            })
            .into_iter()
            .collect()
    }

    fn prepare_history(&self) -> BoxFuture<()> {
        Box::pin(async {
            if let Some(ps) = get_json("/api/ps").await {
                remember_context_limits(&ps);
            }
        })
    }

    fn session_meta(&self, line: &Value) -> SessionMeta {
        match line["type"].as_str() {
            Some("session_meta") => SessionMeta {
                session_id: line["sessionId"].as_str().map(str::to_owned),
                title: line["title"].as_str().map(str::to_owned),
                project_path: line["cwd"].as_str().map(str::to_owned),
                model: None,
            },
            Some("assistant") => SessionMeta {
                model: line["model"].as_str().map(str::to_owned),
                ..SessionMeta::default()
            },
            _ => SessionMeta::default(),
        }
    }

    fn session_message(&self, line: &Value) -> Option<SessionMessage> {
        let role = match line["type"].as_str()? {
            role @ ("user" | "assistant") => role,
            _ => return None,
        };
        let activities = line["thinking"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .map(|text| vec![json!({"kind": "thinking", "text": text})])
            .unwrap_or_default();
        Some(SessionMessage {
            role: role.into(),
            text: line["text"].as_str().unwrap_or("").to_owned(),
            activities,
        })
    }

    fn session_usage(&self, line: &Value, usage: &mut SessionUsage) {
        if line["type"] != "assistant" {
            return;
        }
        let (Some(id), Some(tokens)) = (line["id"].as_str(), saved_tokens(line)) else {
            return;
        };
        usage.calls.insert(id.to_owned(), tokens);
        usage.context_used = Some(tokens.total());
        usage.context_window = line["model"].as_str().and_then(|model| {
            CONTEXT_LIMITS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .get(model)
                .copied()
        });
    }

    fn metrics_line(&self, v: &Value, s: &mut FileState) {
        if let Some(session) = v["sessionId"].as_str() {
            s.session = session.into();
        }
        if v["type"] != "assistant" {
            return;
        }
        let (Some(call), Some(at), Some(tokens)) = (
            v["id"].as_str(),
            v["timestamp"]
                .as_str()
                .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                .map(|at| at.timestamp()),
            saved_tokens(v),
        ) else {
            return;
        };
        if let Some(model) = v["model"].as_str() {
            s.model = model.into();
        }
        let id = format!("local:{ID}:{call}");
        let mut r = row(&id, ID, &s.session, &s.model, at, "usage");
        r["usage"] = json!({"kind":"tokens","scope":"turn","inputTokens":tokens.input + tokens.cache_read,"outputTokens":tokens.output,"cacheReadTokens":tokens.cache_read});
        s.rows.insert(id, r);
    }
}

fn parse_chat(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let mut turns = turns();
    if let Some(error) = value["error"].as_str() {
        turns.remove(&request.run_id);
        events.push(RunEvent::new(request, "error", Some(explain_error(error))));
        return events;
    }
    let turn = turns.entry(request.run_id.clone()).or_insert_with(|| Turn {
        session: session_id(request).unwrap_or_default(),
        ..Turn::default()
    });
    if !turn.started {
        turn.started = true;
        if !turn.session.is_empty() {
            let mut event = RunEvent::new(request, "session", None);
            event.resume_id = Some(turn.session.clone());
            events.push(event);
        }
    }
    let message = &value["message"];
    if let Some(text) = message["thinking"].as_str() {
        turn.thinking.push_str(text);
    }
    if let Some(text) = message["content"].as_str() {
        turn.reply.push_str(text);
    }
    if value["done"] != true {
        return events;
    }
    let turn = turns.remove(&request.run_id).unwrap_or_default();
    let model = value["model"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| request.model.clone());
    let thinking = turn.thinking.trim();
    if !thinking.is_empty() {
        events.push(RunEvent::new(
            request,
            "reasoning",
            Some(thinking.to_owned()),
        ));
    }
    let reply = turn.reply.trim();
    if !reply.is_empty() {
        events.push(RunEvent::new(request, "text", Some(reply.to_owned())));
    }
    if let Some(mut event) = token_event(request, value, &TOKENS, false, false) {
        event.model = model.clone();
        events.push(event);
    }
    if value["done_reason"] == "length" {
        events.push(RunEvent::output_limit(request));
    }
    if let Some(path) = transcript_path(&turn.session) {
        save_turn(&path, request, &turn, model.as_deref().unwrap_or(""), value);
    }
    events
}

/// The conversation this run belongs to: the one it resumes, or a new one
/// named after the run. `None` for IDs that aren't safe as a file name.
fn session_id(request: &RunRequest) -> Option<String> {
    let id = request
        .resume_id
        .clone()
        .unwrap_or_else(|| format!("ollama-{}", request.run_id));
    let safe = !id.is_empty()
        && id.len() <= 200
        && !id.starts_with('.')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    safe.then_some(id)
}

fn history_dir() -> Option<PathBuf> {
    crate::platform::app_data_dir()
        .ok()
        .map(|dir| dir.join("agent-history").join(ID))
}

fn transcript_path(session: &str) -> Option<PathBuf> {
    if session.is_empty() {
        return None;
    }
    history_dir().map(|dir| dir.join(format!("{session}.jsonl")))
}

/// Earlier turns of a saved conversation, as chat messages.
fn history(path: &Path) -> Vec<Value> {
    let Ok(file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
        .filter_map(|line| {
            let role = line["type"]
                .as_str()
                .filter(|role| matches!(*role, "user" | "assistant"))?;
            Some(json!({"role": role, "content": line["text"].as_str().unwrap_or("")}))
        })
        .collect()
}

fn save_turn(path: &Path, request: &RunRequest, turn: &Turn, model: &str, done: &Value) {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut lines = Vec::new();
    if !path.exists() {
        lines.push(json!({"type":"session_meta","sessionId":turn.session,"title":turn.title,"cwd":turn.cwd,"timestamp":now}));
    }
    lines.push(json!({"type":"user","sessionId":turn.session,"text":turn.prompt,"timestamp":now}));
    let count = |key: &str| done[key].as_u64();
    lines.push(json!({
        "type": "assistant",
        "sessionId": turn.session,
        "id": request.run_id,
        "model": model,
        "text": turn.reply.trim(),
        "thinking": turn.thinking.trim(),
        "timestamp": now,
        "doneReason": done["done_reason"],
        "durationMs": count("total_duration").map(|ns| ns / 1_000_000),
        "tokens": {
            "input": count("prompt_eval_count"),
            "cacheRead": count("prompt_eval_cached_count"),
            "output": count("eval_count"),
        },
    }));
    let Some(dir) = path.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = file.write_all(text.as_bytes());
    }
}

/// A saved reply's tokens. `input` excludes the cached part, like every agent's.
fn saved_tokens(line: &Value) -> Option<Tokens> {
    let tokens = &line["tokens"];
    let input = tokens["input"].as_u64()?;
    let cache_read = tokens["cacheRead"].as_u64().unwrap_or(0).min(input);
    Some(Tokens {
        input: input - cache_read,
        cache_read,
        cache_write: 0,
        output: tokens["output"].as_u64()?,
    })
}

/// Splits Noai's instructions off the front of the prompt it sends, leaving
/// what the user asked. `None` when nothing was added.
fn split_instructions<'a>(sent: &'a str, asked: &'a str) -> (Option<&'a str>, &'a str) {
    match sent.strip_suffix(asked) {
        Some(head) if !asked.trim().is_empty() && !head.trim().is_empty() => {
            (Some(head.trim()), asked)
        }
        _ => (None, sent),
    }
}

/// The session's name: the first line of what the user asked, shortened.
fn title(prompt: &str) -> String {
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    if line.chars().count() > 80 {
        format!("{}…", line.chars().take(79).collect::<String>())
    } else {
        line.to_owned()
    }
}

fn explain_error(error: &str) -> String {
    let lower = error.to_ascii_lowercase();
    if lower.contains("maximum pending requests exceeded") {
        "The Ollama server’s request queue is full. Try again when a running request finishes."
            .into()
    } else if lower.contains("model is required") || lower.contains("model ''") {
        "No Ollama model is installed, so there is nothing to run. Pull one first, for example `ollama pull qwen3:0.6b`.".into()
    } else if lower.contains("not found") && lower.contains("model") {
        format!("{error}. Pull it with `ollama pull <model>`, or pick an installed model.")
    } else {
        error.to_owned()
    }
}

/// The server's address: `OLLAMA_HOST` (`host`, `host:port`, `:port` or a
/// URL), else 127.0.0.1:11434. A server listening on every address
/// (`0.0.0.0`) is reached on this computer.
fn base_url() -> String {
    host_url(std::env::var("OLLAMA_HOST").ok().as_deref())
}

fn host_url(host: Option<&str>) -> String {
    let host = host
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .unwrap_or(DEFAULT_HOST);
    let (scheme, rest) = match host.split_once("://") {
        Some((scheme, rest)) => (scheme, rest),
        None => ("http", host),
    };
    let rest = rest.trim_end_matches('/');
    let (address, path) = match rest.find('/') {
        Some(at) => rest.split_at(at),
        None => (rest, ""),
    };
    let (name, port) = match address.rsplit_once(':') {
        Some((name, port))
            if !name.ends_with(':')
                && !port.is_empty()
                && port.chars().all(|c| c.is_ascii_digit()) =>
        {
            (name, port.to_owned())
        }
        _ => (
            address,
            if scheme == "https" {
                "443".into()
            } else {
                "11434".into()
            },
        ),
    };
    let name = match name {
        "" | "0.0.0.0" => "127.0.0.1",
        "[::]" | "::" => "[::1]",
        name => name,
    };
    format!("{scheme}://{name}:{port}{path}")
}

async fn get_json(path: &str) -> Option<Value> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .no_proxy()
        .build()
        .ok()?;
    let response = client
        .get(format!("{}{path}", base_url()))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    response.json::<Value>().await.ok()
}

/// Model names from `/api/tags` or `/api/ps`.
fn tag_names(value: &Value) -> Vec<String> {
    value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| model["name"].as_str().or(model["model"].as_str()))
        .map(str::to_owned)
        .collect()
}

fn remember_context_limits(ps: &Value) {
    let mut limits = CONTEXT_LIMITS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    for model in ps["models"].as_array().into_iter().flatten() {
        if let (Some(name), Some(size)) = (model["name"].as_str(), model["context_length"].as_u64())
        {
            limits.insert(name.to_owned(), size);
        }
    }
}

/// Ollama's model store: `OLLAMA_MODELS`, else `~/.ollama/models`.
fn models_dir() -> PathBuf {
    std::env::var_os("OLLAMA_MODELS")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            crate::platform::home_dir()
                .ok()
                .map(|home| home.join(".ollama").join("models"))
        })
        .unwrap_or_default()
}

/// Installed models read from the manifests on disk, newest first, for when
/// the server isn't running. `registry.ollama.ai/library/qwen3/0.6b` is
/// `qwen3:0.6b`; other namespaces and registries keep their prefix.
fn installed_models(dir: &Path) -> Vec<String> {
    let root = dir.join("manifests");
    let mut found = Vec::new();
    let mut stack = vec![root.clone()];
    while let Some(folder) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file() {
                let Ok(relative) = path.strip_prefix(&root) else {
                    continue;
                };
                let parts: Vec<_> = relative
                    .iter()
                    .map(|part| part.to_string_lossy().into_owned())
                    .collect();
                if parts.len() < 4 || parts.iter().any(|part| part.starts_with('.')) {
                    continue;
                }
                let (tag, name) = (&parts[parts.len() - 1], parts[..parts.len() - 1].join("/"));
                let name = name
                    .strip_prefix("registry.ollama.ai/library/")
                    .or_else(|| name.strip_prefix("registry.ollama.ai/"))
                    .unwrap_or(&name)
                    .to_owned();
                let modified = entry.metadata().and_then(|meta| meta.modified()).ok();
                found.push((modified, format!("{name}:{tag}")));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    found.into_iter().map(|(_, name)| name).collect()
}

/// The model a run uses when none was chosen: the most recently pulled one.
fn default_model() -> Option<String> {
    installed_models(&models_dir()).into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(run: &str) -> RunRequest {
        RunRequest {
            run_id: run.into(),
            conversation_id: "c".into(),
            harness: ID.into(),
            model: Some("qwen3:0.6b".into()),
            project_path: "/p".into(),
            prompt: "What is 2+2?".into(),
            resume_id: None,
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    /// Against the real Ollama server and Noai data folder:
    /// `NOAI_DATA_DIR=/tmp/x cargo test ollama_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn ollama_live_models_usage_and_sessions() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let models = runtime.block_on(crate::providers::get_harness_models(ID.into()));
        println!(
            "models: {:?}",
            models.iter().map(|m| &m.id).collect::<Vec<_>>()
        );
        assert!(!models.is_empty());
        let usage = runtime.block_on(Ollama.usage());
        println!("usage: {} · {:?}", usage.status, usage.detail);
        assert_eq!(usage.status, "available");
        let status = crate::adapters::status();
        let me = status.harnesses.iter().find(|h| h.id == ID).unwrap();
        println!("installed: {} {:?} {:?}", me.installed, me.version, me.path);
        assert!(me.installed);
        runtime.block_on(crate::harness::prepare_history());
        let home = crate::platform::home_dir().unwrap();
        let list = crate::local_sessions::list(home).unwrap();
        let ours: Vec<_> = list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["harness"] == ID)
            .collect();
        for session in &ours {
            println!(
                "session: {} · {} · {} · {} messages · tokens {} · context {}/{}",
                session["sessionId"],
                session["title"],
                session["model"],
                session["messageCount"],
                session["tokens"],
                session["context"]["used"],
                session["context"]["window"]
            );
        }
        assert!(!ours.is_empty());
    }

    #[test]
    fn job_instructions_become_a_system_message() {
        assert_eq!(
            split_instructions("Rules.\n\n--- Job ---\n\nWhat is 2+2?", "What is 2+2?"),
            (Some("Rules.\n\n--- Job ---"), "What is 2+2?")
        );
        assert_eq!(
            split_instructions("What is 2+2?", "What is 2+2?"),
            (None, "What is 2+2?")
        );
        assert_eq!(split_instructions("Other", "What is 2+2?"), (None, "Other"));
    }

    #[test]
    fn hosts_become_urls() {
        assert_eq!(host_url(None), "http://127.0.0.1:11434");
        assert_eq!(host_url(Some("0.0.0.0")), "http://127.0.0.1:11434");
        assert_eq!(host_url(Some(":8080")), "http://127.0.0.1:8080");
        assert_eq!(host_url(Some("box.lan:11434")), "http://box.lan:11434");
        assert_eq!(
            host_url(Some("https://ollama.example.com/")),
            "https://ollama.example.com:443"
        );
        assert_eq!(
            host_url(Some("http://10.0.0.2:9000/base")),
            "http://10.0.0.2:9000/base"
        );
    }

    #[test]
    fn args_post_the_conversation_from_stdin() {
        let args = Ollama.args(&request("a"));
        assert!(args.windows(2).any(|pair| pair == ["--data-binary", "@-"]));
        assert!(args.last().unwrap().ends_with("/api/chat"));
        assert_eq!(Ollama.runner(), Some("curl"));
    }

    #[test]
    fn unsafe_resume_ids_are_not_used_as_files() {
        let mut r = request("b");
        assert_eq!(session_id(&r).as_deref(), Some("ollama-b"));
        r.resume_id = Some("../etc/passwd".into());
        assert_eq!(session_id(&r), None);
        r.resume_id = Some("ollama-123_x".into());
        assert_eq!(session_id(&r).as_deref(), Some("ollama-123_x"));
    }

    #[test]
    fn streamed_chunks_become_one_reply_with_usage() {
        let r = request("stream");
        let mut events = Vec::new();
        for line in [
            json!({"model":"qwen3:0.6b","message":{"role":"assistant","content":"","thinking":"Add them."},"done":false}),
            json!({"model":"qwen3:0.6b","message":{"role":"assistant","content":"2 + 2"},"done":false}),
            json!({"model":"qwen3:0.6b","message":{"role":"assistant","content":" = 4."},"done":false}),
        ] {
            events.extend(parse_chat(&r, &line));
        }
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "session");
        assert_eq!(events[0].resume_id.as_deref(), Some("ollama-stream"));
        // Keep the test from writing a transcript into the real data folder.
        turns().get_mut("stream").unwrap().session.clear();
        let done = parse_chat(
            &r,
            &json!({"model":"qwen3:0.6b","message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":48,"prompt_eval_cached_count":40,"eval_count":9}),
        );
        let kinds: Vec<_> = done.iter().map(|event| event.kind).collect();
        assert_eq!(kinds, ["reasoning", "text", "usage"]);
        assert_eq!(done[1].text.as_deref(), Some("2 + 2 = 4."));
        let usage = done[2].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 48);
        assert_eq!(usage["cacheReadTokens"], 40);
        assert_eq!(usage["outputTokens"], 9);
        assert_eq!(done[2].model.as_deref(), Some("qwen3:0.6b"));
        assert!(turns().get("stream").is_none());
    }

    #[test]
    fn server_errors_are_explained() {
        let r = request("err");
        let events = parse_chat(&r, &json!({"error":"model 'nope' not found"}));
        assert_eq!(events.last().unwrap().kind, "error");
        assert!(events
            .last()
            .unwrap()
            .text
            .as_deref()
            .unwrap()
            .contains("ollama pull"));
        assert!(explain_error("model is required").contains("No Ollama model"));
    }

    #[test]
    fn transcripts_round_trip() {
        let dir = std::env::temp_dir().join(format!("noai-ollama-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("ollama-t.jsonl");
        let r = request("t");
        let turn = Turn {
            session: "ollama-t".into(),
            prompt: "What is 2+2?".into(),
            title: title("What is 2+2?\nThanks"),
            cwd: "/p".into(),
            reply: "4".into(),
            thinking: "Easy.".into(),
            started: true,
        };
        let done = json!({"done":true,"prompt_eval_count":20,"prompt_eval_cached_count":5,"eval_count":3,"total_duration":2_000_000});
        save_turn(&path, &r, &turn, "qwen3:0.6b", &done);
        let messages = history(&path);
        assert_eq!(
            messages,
            [
                json!({"role":"user","content":"What is 2+2?"}),
                json!({"role":"assistant","content":"4"})
            ]
        );
        let lines: Vec<Value> = std::fs::read_to_string(&path)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let meta = Ollama.session_meta(&lines[0]);
        assert_eq!(meta.session_id.as_deref(), Some("ollama-t"));
        assert_eq!(meta.title.as_deref(), Some("What is 2+2?"));
        assert_eq!(
            Ollama.session_message(&lines[2]).unwrap().activities.len(),
            1
        );
        let mut usage = SessionUsage::default();
        Ollama.session_usage(&lines[2], &mut usage);
        assert_eq!(
            usage.tokens(),
            Tokens {
                input: 15,
                cache_read: 5,
                cache_write: 0,
                output: 3
            }
        );
        assert_eq!(usage.context_used, Some(23));
        let mut state = FileState::default();
        for line in &lines {
            Ollama.metrics_line(line, &mut state);
        }
        let row = state.rows.values().next().unwrap();
        assert_eq!(row["sessionId"], "ollama-t");
        assert_eq!(row["model"], "qwen3:0.6b");
        assert_eq!(row["usage"]["inputTokens"], 20);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manifests_on_disk_name_installed_models() {
        let dir = std::env::temp_dir().join(format!("noai-ollama-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for path in [
            "manifests/registry.ollama.ai/library/qwen3/0.6b",
            "manifests/registry.ollama.ai/someone/tiny/latest",
            "manifests/hf.co/org/model/q4",
        ] {
            let file = dir.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "{}").unwrap();
        }
        let mut names = installed_models(&dir);
        names.sort();
        assert_eq!(
            names,
            ["hf.co/org/model:q4", "qwen3:0.6b", "someone/tiny:latest"]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
