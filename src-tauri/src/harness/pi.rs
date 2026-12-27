//! Pi (`pi`, by Earendil, formerly @mariozechner) and its fork Oh My Pi
//! (`omp`, by can1357). Both run headless with `--mode json <prompt>`: one
//! session header (`{"type":"session","id",…}`), then session events as JSONL
//! (documented in Pi's docs/json.md). Noai reads the completed messages
//! (`message_end`) rather than rebuilding text from deltas, and tool results
//! from `tool_execution_end`.
//!
//! The prompt goes in as an argument (piped stdin is only prepended to it), a
//! chat continues with `--session <id>`, and a model is `provider/model`
//! (`--model`), so a Pi model shows nested under its maker in Noai.
//!
//! Pi has no approval prompts: its tools run as asked. Its read-only mode
//! limits the tools to reading (`--tools read,grep,find,ls`). Oh My Pi has
//! approvals, but with no screen to ask on, a headless run refuses anything
//! that would need one, unless `--approval-mode` or `--auto-approve` allows it.
//! A chat that asks you before acting runs Oh My Pi as `omp --mode acp`
//! instead (`acp.rs`): its `session/request_permission` questions (Allow once,
//! Always allow, Reject…) become approval cards. Its model is the session's
//! `model` config option, and in a read-only chat Noai refuses every question
//! itself, so nothing but reading happens.
//!
//! History: both keep sessions as JSONL trees (Pi's docs/session-format.md)
//! under `<agent dir>/sessions/<cwd>/<time>_<id>.jsonl`; Noai reads them for
//! the Sessions tab and metrics like Claude Code's transcripts.
//!
//! Verified on 2026-12-16 with Pi 1.9.1 and Oh My Pi 19.4.11 running
//! qwen3:0.6b-32k on Ollama: chat, resume, read-only modes and the session files.

use super::{
    acp, config_dir, content_text, token_event, tool_call_text, BoxFuture, Harness, HistoryRoot,
    Permission, SessionMessage, SessionMeta, SessionUsage, TokenKeys, Tokens,
};
use crate::adapters::{find_binary, JobPermissions, RunEvent, RunRequest};
use crate::local_metrics::{count, row, timestamp, FileState};
use crate::providers::{
    AccountSection, HarnessModel, ProviderUsageSnapshot, ProviderUsageWindow, SetupStep,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::{process::Command, time::timeout};

pub struct Pi;
pub struct OhMyPi;

const PI_PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Pi tools (no approval prompts)",
        description: "Pi has no approval system: it reads, edits and runs commands in the project as the model asks. Use a git worktree job if you want to review its changes.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Only Pi's reading tools (read, grep, find, ls): it can't edit files or run commands.",
    },
];

const OMP_PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edits allowed, asks refused",
        description: "Oh My Pi may edit files (--approval-mode write). Anything else that would need approval is refused in a job, since nobody is there to ask; a chat asks you.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing Oh My Pi settings",
        description: "Use the approval mode from your Oh My Pi settings. Actions that would ask are refused in a job; a chat asks you.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Every action runs under --approval-mode always-ask, and a headless run can't ask, so edits and commands are refused. Reading files still works.",
    },
];

const READ_TOOLS: &str = "read,grep,find,ls";

/// Oh My Pi's ACP mode: `usage.inputTokens` leaves out `cachedReadTokens`
/// (checked live: input + output + cache read = `totalTokens`).
const OMP_ACP: acp::AcpAgent = acp::AcpAgent {
    label: "Oh My Pi",
    input_counts_cache: false,
};

/// `omp --mode acp` for a chat that asks you. A chat without a chosen mode
/// keeps the user's own approval settings (like Claude's `default` mode); a
/// chosen mode maps as it does for jobs, so only what it would ask reaches you.
fn omp_acp_args(request: &RunRequest) -> Vec<String> {
    let mut args: Vec<String> = vec!["--mode".into(), "acp".into()];
    match request.permissions {
        Some(JobPermissions::ReadOnly) => {
            args.extend(["--approval-mode".into(), "always-ask".into()]);
        }
        Some(JobPermissions::WorkspaceWrite) => {
            args.extend(["--approval-mode".into(), "write".into()]);
        }
        _ => {}
    }
    args
}

/// In a read-only chat Noai turns down every question itself: the reply to
/// one of Oh My Pi's permission requests, picking its Reject option.
fn omp_refusal(value: &Value) -> Option<String> {
    if value["method"] != "session/request_permission" {
        return None;
    }
    let options = value["params"]["options"].as_array()?;
    let reject = ["reject_once", "reject_always"].iter().find_map(|kind| {
        options
            .iter()
            .find(|option| option["kind"] == *kind)
            .and_then(|option| option["optionId"].as_str())
    });
    let outcome = match reject {
        Some(id) => json!({"outcome": "selected", "optionId": id}),
        None => json!({"outcome": "cancelled"}),
    };
    Some(json!({"jsonrpc": "2.0", "id": value["id"], "result": {"outcome": outcome}}).to_string())
}

fn omp_read_only_chat(request: &RunRequest) -> bool {
    acp::wanted(request) && request.permissions == Some(JobPermissions::ReadOnly)
}

/// Pi's usage fields: `input` is fresh input; cache reads and writes are separate.
const KEYS: TokenKeys = TokenKeys {
    input: "input",
    output: "output",
    cache_read: "cacheRead",
    cache_write: "cacheWrite",
    input_includes_cache: true,
};

fn pi_args(request: &RunRequest, fork: bool) -> Vec<String> {
    let mut args: Vec<String> = vec!["--mode".into(), "json".into()];
    if fork {
        // Oh My Pi runs one prompt and exits only in print mode.
        args.push("-p".into());
    }
    let permissions = request
        .permissions
        .unwrap_or_else(|| JobPermissions::for_harness(&request.harness));
    if request.dangerously_bypass_permissions {
        if fork {
            args.push("--auto-approve".into());
        }
    } else if permissions == JobPermissions::ReadOnly {
        if fork {
            // Everything that would ask is refused headless.
            args.extend(["--approval-mode".into(), "always-ask".into()]);
        } else {
            args.extend(["--tools".into(), READ_TOOLS.into()]);
        }
    } else if fork && permissions == JobPermissions::WorkspaceWrite {
        args.extend(["--approval-mode".into(), "write".into()]);
    }
    if let Some(resume_id) = &request.resume_id {
        args.extend([
            if fork { "--resume" } else { "--session" }.into(),
            resume_id.clone(),
        ]);
    }
    if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
        args.extend(["--model".into(), model.to_owned()]);
    }
    // Last, after "--": the prompt (job instructions included), even if it starts with "-".
    args.push("--".into());
    args.push(request.prompt.clone());
    args
}

/// One line of Pi's JSON stream as run events.
fn parse_pi(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    match value["type"].as_str().unwrap_or("") {
        "session" => {
            if let Some(id) = value["id"].as_str() {
                let mut event = RunEvent::new(request, "session", None);
                event.resume_id = Some(id.to_owned());
                events.push(event);
            }
        }
        "message_end" if value["message"]["role"] == "assistant" => {
            let message = &value["message"];
            let model = message["model"]
                .as_str()
                .map(|model| match message["provider"].as_str() {
                    Some(provider) if !model.contains('/') => format!("{provider}/{model}"),
                    _ => model.to_owned(),
                });
            for block in message["content"].as_array().into_iter().flatten() {
                match block["type"].as_str().unwrap_or("") {
                    "text" => {
                        if let Some(text) = block["text"].as_str().filter(|t| !t.trim().is_empty())
                        {
                            events.push(RunEvent::new(request, "text", Some(text.to_owned())));
                        }
                    }
                    "thinking" => {
                        if let Some(text) =
                            block["thinking"].as_str().filter(|t| !t.trim().is_empty())
                        {
                            events.push(RunEvent::new(request, "reasoning", Some(text.to_owned())));
                        }
                    }
                    "toolCall" => events.push(RunEvent::new(
                        request,
                        "activity",
                        Some(tool_call_text(
                            block["name"].as_str().unwrap_or("Tool"),
                            &block["arguments"],
                        )),
                    )),
                    _ => {}
                }
            }
            if let Some(usage) = token_event(request, &message["usage"], &KEYS, false, false) {
                events.push(usage);
            }
            // A failed call (`stopReason: error`) is reported at `agent_end`,
            // once the CLI has stopped retrying it.
            for event in &mut events {
                if event.kind != "session" {
                    event.model = model.clone();
                }
            }
        }
        // Pi marks a run it will retry with `willRetry: true`, Oh My Pi with
        // `isTerminal: false`; only the last `agent_end` carries the outcome.
        "agent_end" if value["willRetry"] != true && value["isTerminal"] != false => {
            let last = value["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .rev()
                .find(|message| message["role"] == "assistant");
            if let Some(message) = last.filter(|message| message["stopReason"] == "error") {
                let text = message["errorMessage"]
                    .as_str()
                    .map(readable_error)
                    .unwrap_or_else(|| "The model returned an error".to_owned());
                let mut event = RunEvent::new(request, "error", Some(text));
                event.model =
                    message["model"]
                        .as_str()
                        .map(|model| match message["provider"].as_str() {
                            Some(provider) if !model.contains('/') => format!("{provider}/{model}"),
                            _ => model.to_owned(),
                        });
                events.push(event);
            }
        }
        // The first automatic retry becomes one notice; the later ones are quiet.
        "auto_retry_start" if value["attempt"].as_u64() == Some(1) => {
            let reason = value["errorMessage"]
                .as_str()
                .map(readable_error)
                .unwrap_or_else(|| "The model call failed.".to_owned());
            let tries = value["maxAttempts"]
                .as_u64()
                .map(|max| format!(" (up to {max} more tries)"))
                .unwrap_or_default();
            events.push(RunEvent::new(
                request,
                "notice",
                Some(format!(
                    "{} is retrying{tries}: {reason}",
                    label_of(request)
                )),
            ));
        }
        // Oh My Pi's own warnings (`{"type":"notice","level":"warning",…}`).
        "notice" if matches!(value["level"].as_str(), Some("warning" | "error")) => {
            if let Some(message) = value["message"].as_str().filter(|m| !m.trim().is_empty()) {
                events.push(RunEvent::new(
                    request,
                    "notice",
                    Some(format!("{}: {}", label_of(request), message.trim())),
                ));
            }
        }
        "tool_execution_end" => {
            let text = result_text(&value["result"]);
            let kind = if value["isError"] == true {
                "tool_error"
            } else {
                "tool_output"
            };
            events.push(RunEvent::new(
                request,
                kind,
                Some(if text.trim().is_empty() {
                    "(no output)".into()
                } else {
                    text
                }),
            ));
        }
        // `auto_retry_end` with `success: false` repeats the error that the
        // final `agent_end` already reported.
        _ => {}
    }
    events
}

fn label_of(request: &RunRequest) -> &'static str {
    if request.harness == "omp" {
        "Oh My Pi"
    } else {
        "Pi"
    }
}

/// What to add to a connection error: the local Ollama server is the usual
/// cause on its default port.
fn connection_hint(text: &str) -> &'static str {
    if text.contains(":11434") {
        " If you use Ollama, start it with `ollama serve` or open the Ollama app."
    } else {
        ""
    }
}

/// Pi's `Connection error.: connect ECONNREFUSED 127.0.0.1:18439` as a sentence.
fn readable_connection_error(raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    if let Some(at) = lower.find("econnrefused") {
        let address = raw[at + "econnrefused".len()..]
            .split_whitespace()
            .next()
            .unwrap_or("the server");
        return Some(format!(
            "Couldn't connect to {address} (connection refused). Check that the model's server is running.{}",
            connection_hint(raw)
        ));
    }
    // Oh My Pi already writes a sentence; add the Ollama hint.
    (lower.starts_with("couldn't connect") && !connection_hint(raw).is_empty())
        .then(|| format!("{}{}", raw.trim(), connection_hint(raw)))
}

/// A provider error such as `404: {"message":"model 'x' not found",…}` as a
/// sentence: the provider's own message, its status, and what to do about a
/// model the provider doesn't have.
fn readable_error(raw: &str) -> String {
    if let Some(text) = readable_connection_error(raw) {
        return text;
    }
    let Some(start) = raw.find('{') else {
        return readable_status_line(raw).unwrap_or_else(|| raw.trim().to_owned());
    };
    let Ok(body) = serde_json::from_str::<Value>(&raw[start..]) else {
        return raw.trim().to_owned();
    };
    let Some(message) = body["message"]
        .as_str()
        .or(body["error"]["message"].as_str())
        .or(body["error"].as_str())
        .filter(|message| !message.trim().is_empty())
    else {
        return raw.trim().to_owned();
    };
    let status = raw[..start].trim().trim_end_matches(':').trim();
    let mut text = message.trim().to_owned();
    if let Some(first) = text.get(..1) {
        text = first.to_uppercase() + &text[1..];
    }
    if !status.is_empty() && status.chars().all(|c| c.is_ascii_digit()) {
        text.push_str(&format!(" (error {status})"));
    }
    if !text.ends_with('.') {
        text.push('.');
    }
    if body["type"] == "not_found_error" || status == "404" {
        text.push_str(" Choose another model in the model picker, or install this one with its provider (for Ollama: `ollama pull`).");
    }
    text
}

/// Oh My Pi's own wording of a provider error: `429 Rate limit reached…
/// (type=rate_limit_error param=…) retry-after-ms=41000` → `Rate limit
/// reached… (error 429).`, like Pi's.
fn readable_status_line(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let (status, rest) = raw.split_once(' ')?;
    if status.len() != 3 || !status.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut text = rest.trim();
    if let Some((before, after)) = text.rsplit_once(" retry-after-ms=") {
        if after.chars().all(|c| c.is_ascii_digit()) {
            text = before.trim_end();
        }
    }
    if let Some((before, details)) = text.rsplit_once(" (type=") {
        if details.ends_with(')') {
            text = before.trim_end();
        }
    }
    let mut text = text.to_owned();
    if let Some(first) = text.get(..1) {
        text = first.to_uppercase() + &text[1..];
    }
    if !text.ends_with('.') {
        text.push('.');
    }
    Some(format!("{text} (error {status})."))
}

fn result_text(result: &Value) -> String {
    result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Thinking levels both CLIs accept as a `:<level>` model suffix.
const THINKING_LEVELS: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/// A configured model as a model ID: `provider/model`, its thinking suffix
/// dropped. Globs and bare names are patterns the CLI fuzzy-matches, not IDs.
fn configured_model_id(entry: &str) -> Option<String> {
    let entry = entry.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if !entry.contains('/') || entry.contains(['*', '?', '[', '{', '!', ',', ' ']) {
        return None;
    }
    let id = match entry.rsplit_once(':') {
        Some((model, level)) if THINKING_LEVELS.contains(&level) => model,
        _ => entry,
    };
    (!id.starts_with('/') && !id.ends_with('/')).then(|| id.to_owned())
}

fn push_unique(models: &mut Vec<String>, id: Option<String>) {
    if let Some(id) = id {
        if !models.contains(&id) {
            models.push(id);
        }
    }
}

/// Models named in Pi's `settings.json`: `defaultProvider` + `defaultModel`,
/// and exact `provider/model` entries of `enabledModels` (Pi's docs/settings.md).
fn pi_configured_models(settings: &Value) -> Vec<String> {
    let mut models = Vec::new();
    if let Some(model) = settings["defaultModel"].as_str().map(str::trim) {
        let provider = settings["defaultProvider"].as_str().map(str::trim);
        let id = match provider {
            Some(provider)
                if !provider.is_empty() && !model.starts_with(&format!("{provider}/")) =>
            {
                format!("{provider}/{model}")
            }
            _ => model.to_owned(),
        };
        push_unique(&mut models, configured_model_id(&id));
    }
    for entry in settings["enabledModels"].as_array().into_iter().flatten() {
        push_unique(&mut models, entry.as_str().and_then(configured_model_id));
    }
    models
}

/// Models named in Oh My Pi's `config.yml` (`modelRoles` values, exact
/// `enabledModels` entries) and its role variables (`PI_SMOL_MODEL`, …).
/// Only the two top-level keys are read, in block or flow style, so this
/// needs no YAML library.
fn omp_configured_models(config: &str, env: &[(String, String)]) -> Vec<String> {
    let mut models = Vec::new();
    let mut section = "";
    for raw in config.lines() {
        let line = match raw.find(" #") {
            Some(at) => &raw[..at],
            None => raw,
        };
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        if !line.starts_with([' ', '\t', '-']) {
            let (key, rest) = line.split_once(':').unwrap_or((line, ""));
            section = match key.trim().trim_matches('"') {
                "modelRoles" => "roles",
                "enabledModels" => "enabled",
                _ => "",
            };
            let rest = rest.trim();
            let inner = rest
                .strip_prefix('{')
                .and_then(|rest| rest.strip_suffix('}'))
                .or_else(|| {
                    rest.strip_prefix('[')
                        .and_then(|rest| rest.strip_suffix(']'))
                });
            for item in inner.into_iter().flat_map(|inner| inner.split(',')) {
                let value = match section {
                    "roles" => item.split_once(": ").map_or("", |(_, value)| value),
                    _ => item,
                };
                if !section.is_empty() {
                    push_unique(&mut models, configured_model_id(value));
                }
            }
            continue;
        }
        let item = line.trim();
        match section {
            "roles" => {
                if let Some((_, value)) = item.split_once(": ") {
                    push_unique(&mut models, configured_model_id(value));
                }
            }
            "enabled" => {
                if let Some(value) = item.strip_prefix("- ") {
                    push_unique(&mut models, configured_model_id(value));
                }
            }
            _ => {}
        }
    }
    for name in ["PI_SMOL_MODEL", "PI_SLOW_MODEL", "PI_PLAN_MODEL"] {
        let value = env
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value);
        push_unique(
            &mut models,
            value.and_then(|value| configured_model_id(value)),
        );
    }
    models
}

/// `pi --list-models`: a table (provider, model, context, …) → `provider/model`.
fn models_from_table(text: &str) -> Vec<HarnessModel> {
    let mut lines = text.lines().map(str::trim).filter(|line| !line.is_empty());
    let Some(header) = lines.next() else {
        return Vec::new();
    };
    if !header.starts_with("provider") {
        return Vec::new();
    }
    lines
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let provider = columns.next()?;
            let model = columns.next()?;
            let id = format!("{provider}/{model}");
            if let Some(window) = columns.next().and_then(parse_size) {
                remember_context(&id, window);
            }
            Some(HarnessModel {
                label: id.clone(),
                id,
                source: "agent",
            })
        })
        .collect()
}

/// `omp models --json`: `{"models":[{"provider","id","selector","name","kind"}]}` → chat models.
fn models_from_json(text: &str) -> Vec<HarnessModel> {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|model| model["kind"].as_str().is_none_or(|kind| kind == "chat"))
        .filter_map(|model| {
            let id = model["selector"].as_str().map(str::to_owned).or_else(|| {
                Some(format!(
                    "{}/{}",
                    model["provider"].as_str()?,
                    model["id"].as_str()?
                ))
            })?;
            if let Some(window) = model["contextWindow"].as_u64() {
                remember_context(&id, window);
            }
            let label = model["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| id.clone());
            Some(HarnessModel {
                id,
                label,
                source: "agent",
            })
        })
        .collect()
}

async fn list_models(executable: &'static str) -> Vec<HarnessModel> {
    let Some(binary) = find_binary(executable) else {
        return Vec::new();
    };
    // Pi prints a table (`--list-models`); Oh My Pi lists JSON (`models --json`).
    let omp = executable == "omp";
    let output = timeout(
        Duration::from_secs(30),
        Command::new(&binary)
            .args(if omp {
                &["models", "--json"][..]
            } else {
                &["--list-models"][..]
            })
            .env("PATH", crate::platform::child_path(&binary))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    match output {
        Ok(Ok(output)) if omp => models_from_json(&String::from_utf8_lossy(&output.stdout)),
        Ok(Ok(output)) => models_from_table(&String::from_utf8_lossy(&output.stdout)),
        _ => Vec::new(),
    }
}

fn no_usage(id: &'static str, label: &'static str) -> ProviderUsageSnapshot {
    crate::providers::unavailable(
        id,
        label,
        "It signs in to other providers (Anthropic, OpenAI, Google…), so their limits apply; it doesn't report them to other programs.",
    )
}

/// Oh My Pi's own usage report (`omp usage --json`): the limits of every
/// account it's signed in to, read from the providers' usage endpoints. It
/// never runs a model.
async fn omp_usage() -> ProviderUsageSnapshot {
    match omp_usage_report().await {
        Some(report) => omp_usage_snapshot(&report),
        None => no_usage("omp", "Oh My Pi"),
    }
}

/// Only the limits a job on `model` (`provider/model`) runs into, so the
/// usage budget holds it on those alone. No model: Oh My Pi picks one
/// itself, so no window is known to apply and nothing holds the job.
async fn omp_job_usage(model: Option<String>) -> ProviderUsageSnapshot {
    let Some(model) = model else {
        return omp_usage_snapshot(&serde_json::json!({ "reports": [] }));
    };
    match omp_usage_report().await {
        Some(report) => omp_usage_snapshot(&omp_report_for_model(&report, &model)),
        None => no_usage("omp", "Oh My Pi"),
    }
}

/// Keeps the limits that apply to `model`, the way Oh My Pi matches them:
/// the limit's `scope.provider` (else its report's provider) is the model's
/// provider, and a limit scoped to one model (`scope.modelId`, not
/// `scope.shared`) is that model.
fn omp_report_for_model(report: &Value, model: &str) -> Value {
    let (provider, id) = model.split_once('/').unwrap_or(("", model));
    let reports: Vec<Value> = report
        .get("reports")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let owner = entry
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let limits: Vec<Value> = entry
                .get("limits")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|limit| {
                    let scope = |key: &str| limit.pointer(&format!("/scope/{key}"));
                    let limit_provider = scope("provider").and_then(Value::as_str).unwrap_or(owner);
                    let shared = scope("shared").and_then(Value::as_bool) == Some(true);
                    limit_provider == provider
                        && (shared
                            || scope("modelId")
                                .and_then(Value::as_str)
                                .is_none_or(|m| m == id))
                })
                .cloned()
                .collect();
            (!limits.is_empty()).then(|| {
                let mut entry = entry.clone();
                entry["limits"] = Value::Array(limits);
                entry
            })
        })
        .collect();
    serde_json::json!({ "reports": reports })
}

/// `omp usage --json`, parsed; `None` when it can't be read.
async fn omp_usage_report() -> Option<Value> {
    let binary = find_binary("omp")?;
    let output = timeout(
        Duration::from_secs(30),
        Command::new(&binary)
            .args(["usage", "--json"])
            .env("PATH", crate::platform::child_path(&binary))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await;
    match output {
        Ok(Ok(output)) if output.status.success() => serde_json::from_slice(&output.stdout).ok(),
        _ => None,
    }
}

/// A provider ID as people write it ("openai-codex" → "OpenAI Codex").
fn provider_name(id: &str) -> String {
    id.split(['-', '_'])
        .filter(|word| !word.is_empty())
        .map(|word| match word {
            "openai" => "OpenAI".into(),
            "github" => "GitHub".into(),
            "xai" => "xAI".into(),
            "zai" => "Z.ai".into(),
            "api" | "ai" | "cli" => word.to_uppercase(),
            _ => {
                let mut chars = word.chars();
                chars
                    .next()
                    .map(|first| first.to_uppercase().chain(chars).collect())
                    .unwrap_or_default()
            }
        })
        .collect::<Vec<String>>()
        .join(" ")
}

/// Seconds since the epoch; Oh My Pi writes milliseconds.
fn epoch_seconds(value: &Value) -> Option<u64> {
    let raw = value.as_f64().filter(|at| at.is_finite() && *at > 0.0)?;
    Some(if raw > 1e11 {
        (raw / 1000.0) as u64
    } else {
        raw as u64
    })
}

fn omp_usage_window(
    provider: &str,
    account: Option<&str>,
    limit: &Value,
) -> Option<ProviderUsageWindow> {
    let amount = limit.get("amount")?;
    let number = |key: &str| {
        amount
            .get(key)
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite())
    };
    let unit = amount
        .get("unit")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let used_percent = number("usedFraction")
        .map(|fraction| fraction * 100.0)
        .or_else(|| number("remainingFraction").map(|fraction| (1.0 - fraction) * 100.0))
        .or_else(|| (unit == "percent").then(|| number("used")).flatten())
        .or_else(|| match (number("used"), number("limit")) {
            (Some(used), Some(limit)) if limit > 0.0 => Some(used / limit * 100.0),
            _ => None,
        })
        .map(|percent| percent.clamp(0.0, 100.0));
    let unit = match unit {
        "tokens" => Some("tokens"),
        "requests" => Some("requests"),
        "credits" => Some("credits"),
        "usd" => Some("USD"),
        "minutes" => Some("minutes"),
        _ => None,
    };
    let remaining =
        unit.and(number("remaining"))
            .or_else(|| match (unit, number("used"), number("limit")) {
                (Some(_), Some(used), Some(limit)) => Some((limit - used).max(0.0)),
                _ => None,
            });
    // Nothing to draw: no share used and no amount left.
    if used_percent.is_none() && remaining.is_none() {
        return None;
    }
    let window = limit.get("window");
    let window_seconds = window
        .and_then(|window| window.get("durationMs"))
        .and_then(Value::as_f64)
        .filter(|ms| ms.is_finite() && *ms >= 1000.0)
        .map(|ms| (ms / 1000.0) as u64);
    let name = limit
        .get("label")
        .and_then(Value::as_str)
        .filter(|label| !label.trim().is_empty())
        .map(str::to_owned)
        .or_else(|| window_seconds.map(crate::providers::window_label))
        .unwrap_or_else(|| "Usage".into());
    let mut label = format!("{} · {name}", provider_name(provider));
    if let Some(account) = account {
        label.push_str(&format!(" ({account})"));
    }
    Some(ProviderUsageWindow {
        label,
        unit,
        used_percent,
        remaining,
        limit: unit.and(number("limit")),
        resets_at: window
            .and_then(|window| window.get("resetsAt"))
            .and_then(epoch_seconds),
        window_seconds,
        expired: false,
    })
}

/// Windows are named "Provider · limit"; when one provider has several
/// signed-in accounts, each window also names its account.
fn omp_usage_snapshot(report: &Value) -> ProviderUsageSnapshot {
    let reports = report
        .get("reports")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let provider_of = |entry: &Value| {
        entry
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let mut accounts: HashMap<String, usize> = HashMap::new();
    for entry in reports {
        *accounts.entry(provider_of(entry)).or_default() += 1;
    }
    let mut windows = Vec::new();
    let mut fetched_at = None;
    for entry in reports {
        let provider = provider_of(entry);
        if provider.is_empty() {
            continue;
        }
        fetched_at = fetched_at.max(entry.get("fetchedAt").and_then(epoch_seconds));
        for limit in entry
            .get("limits")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let account = (accounts[&provider] > 1)
                .then(|| limit.pointer("/scope/accountId").and_then(Value::as_str))
                .flatten();
            windows.extend(omp_usage_window(&provider, account, limit));
        }
    }
    let unreported = report
        .get("accountsWithoutUsage")
        .and_then(Value::as_array)
        .map(|accounts| {
            let mut names: Vec<String> = accounts
                .iter()
                .map(provider_of)
                .filter(|p| !p.is_empty())
                .map(|p| provider_name(&p))
                .collect();
            names.sort();
            names.dedup();
            names
        })
        .unwrap_or_default();
    let detail = match (windows.is_empty(), unreported.is_empty()) {
        (true, true) => Some(
            "No signed-in account reports usage limits. Local models (Ollama) have none; for an account's limits, sign in with /login in Oh My Pi."
                .to_owned(),
        ),
        (_, false) => Some(format!(
            "Signed in without usage limits to report: {}.",
            unreported.join(", ")
        )),
        (false, true) => None,
    };
    ProviderUsageSnapshot {
        id: "omp",
        label: "Oh My Pi",
        account_label: None,
        plan: None,
        source: "agent",
        status: if windows.is_empty() {
            "unavailable"
        } else {
            "available"
        },
        fetched_at: Some(fetched_at.unwrap_or_else(crate::providers::now)),
        windows,
        detail,
        setup: None,
    }
}

fn account_guide(command: &'static str) -> Vec<AccountSection> {
    vec![
        AccountSection::new(
            "Sign in to a provider",
            "It uses the providers you sign in to (with an account or an API key) and offers their models.",
            vec![
                SetupStep::run("Start it in a terminal and type /login.", command),
                SetupStep::say("Pick a provider and follow the prompts, then press Check again here."),
            ],
        ),
        AccountSection::new(
            "Models",
            "Noai lists the models it reports (--list-models) as provider/model.",
            vec![SetupStep::run("See them in a terminal.", if command == "pi" { "pi --list-models" } else { "omp --list-models" })],
        ),
    ]
}

/// Context windows of the models the CLIs listed, by `provider/model`.
static CONTEXT_LIMITS: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

fn remember_context(id: &str, window: u64) {
    if window == 0 {
        return;
    }
    let mut limits = CONTEXT_LIMITS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    limits
        .get_or_insert_with(HashMap::new)
        .insert(id.to_owned(), window);
}

fn context_limit(id: &str) -> Option<u64> {
    CONTEXT_LIMITS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .as_ref()?
        .get(id)
        .copied()
}

/// Pi's table sizes: `32.8K`, `1M`, `4096` → tokens.
fn parse_size(text: &str) -> Option<u64> {
    let (number, scale) = match text.chars().last()? {
        'K' | 'k' => (&text[..text.len() - 1], 1_000.0),
        'M' | 'm' => (&text[..text.len() - 1], 1_000_000.0),
        _ => (text, 1.0),
    };
    let value = number.parse::<f64>().ok()? * scale;
    (value.is_finite() && value > 0.0).then(|| value.round() as u64)
}

/// Where each CLI keeps its sessions: `<agent dir>/sessions/<cwd>/<time>_<id>.jsonl`.
fn session_root(home: &Path, omp: bool) -> PathBuf {
    if omp {
        return omp_dirs(home, |name| std::env::var(name).ok()).1;
    }
    std::env::var_os("PI_CODING_AGENT_SESSION_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| config_dir(home, "PI_CODING_AGENT_DIR", ".pi/agent").join("sessions"))
}

/// Oh My Pi's agent folder (where `config.yml` lives) and sessions folder, as
/// Oh My Pi 19.4.11 resolves them (read from its bundled source):
/// - the root is `~/<PI_CONFIG_DIR or .omp>`, plus `profiles/<name>` for an
///   `OMP_PROFILE` / `PI_PROFILE` profile (`default` means none);
/// - the agent folder is `PI_CODING_AGENT_DIR` (ignored under a profile), else
///   `<root>/agent`;
/// - sessions are `<agent>/sessions`, except that an unmoved agent folder keeps
///   its data in `$XDG_DATA_HOME/omp` (`…/profiles/<name>`) when that exists;
/// - `PI_CODING_AGENT_SESSION_DIR` (the `--session-dir` default) overrides
///   them all and holds the files directly, with no per-folder subfolders
///   (seen live).
fn omp_dirs(home: &Path, env: impl Fn(&str) -> Option<String>) -> (PathBuf, PathBuf) {
    let var = |name: &str| env(name).filter(|value| !value.trim().is_empty());
    let profile = var("OMP_PROFILE")
        .or_else(|| var("PI_PROFILE"))
        .map(|name| name.trim().to_owned())
        .filter(|name| name != "default" && !name.contains(['/', '\\']) && name != "..");
    let mut root = home.join(var("PI_CONFIG_DIR").unwrap_or_else(|| ".omp".into()));
    if let Some(name) = &profile {
        root = root.join("profiles").join(name);
    }
    let default_agent = root.join("agent");
    let agent = match (&profile, var("PI_CODING_AGENT_DIR")) {
        (None, Some(dir)) => PathBuf::from(dir),
        _ => default_agent.clone(),
    };
    let data = if agent == default_agent {
        var("XDG_DATA_HOME")
            .map(|dir| Path::new(&dir).join("omp"))
            .map(|dir| match &profile {
                Some(name) => dir.join("profiles").join(name),
                None => dir,
            })
            .filter(|dir| dir.is_dir())
            .unwrap_or_else(|| agent.clone())
    } else {
        agent.clone()
    };
    let sessions = var("PI_CODING_AGENT_SESSION_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("sessions"));
    (agent, sessions)
}

/// The top-level session a subagent's transcript belongs to. Oh My Pi keeps a
/// session's artifacts in a folder named after its file (`<time>_<id>/`), and a
/// `task` subagent's transcript there as `<agent>.jsonl` (its header's
/// `parentSession` names the parent file). Nested subagents sit one folder
/// deeper, so this walks up to the session the user started.
fn omp_subagent_parent(path: &Path) -> Option<PathBuf> {
    let mut parent = None;
    let mut current = path.to_path_buf();
    while let Some(folder) = current.parent() {
        let mut file = folder.as_os_str().to_owned();
        file.push(".jsonl");
        let file = PathBuf::from(file);
        if folder.file_name().is_none() || !file.is_file() {
            break;
        }
        parent = Some(file.clone());
        current = file;
    }
    parent
}

/// The subagent's type from its `session_init` line (`agent`: "task",
/// "explore"…), which comes right after the header.
fn omp_subagent_kind(path: &Path) -> Option<String> {
    use std::io::BufRead;
    let file = std::fs::File::open(path).ok()?;
    std::io::BufReader::new(file)
        .lines()
        .take(8)
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
        .find(|line| line["type"] == "session_init")
        .and_then(|line| line["agent"].as_str().map(str::to_owned))
}

/// Whether Oh My Pi has written session `id` under `root`
/// (`<root>/<cwd>/<time>_<id>.jsonl`). Oh My Pi creates the file only once the
/// first message is saved, so a run stopped right away leaves none. True when
/// the folder can't be read, so an unknown layout still resumes.
fn omp_session_saved(root: &Path, id: &str) -> bool {
    let suffix = format!("_{id}.jsonl");
    let Ok(folders) = std::fs::read_dir(root) else {
        return true;
    };
    let named = |path: &Path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(&suffix))
    };
    folders.flatten().any(|entry| {
        let path = entry.path();
        named(&path)
            || std::fs::read_dir(&path)
                .map(|files| files.flatten().any(|file| named(&file.path())))
                .unwrap_or(false)
    })
}

/// `provider/model` of an assistant message, a `model_change` entry (Pi:
/// `provider` + `modelId`; Oh My Pi: `model`) or a usage entry.
fn entry_model(line: &Value) -> Option<String> {
    let source = if line["type"] == "message" {
        &line["message"]
    } else {
        line
    };
    let model = source["modelId"].as_str().or(source["model"].as_str())?;
    Some(match source["provider"].as_str() {
        Some(provider) if !model.contains('/') => format!("{provider}/{model}"),
        _ => model.to_owned(),
    })
}

fn usage_tokens(usage: &Value) -> Option<Tokens> {
    usage.as_object()?;
    let tokens = Tokens {
        input: count(usage, "input"),
        cache_read: count(usage, "cacheRead"),
        cache_write: count(usage, "cacheWrite"),
        output: count(usage, "output"),
    };
    (tokens.total() > 0).then_some(tokens)
}

/// Usage recorded outside assistant messages: Pi's `usage` entries, Oh My Pi's
/// `model_usage` side calls, and the summary call of a `compaction`.
fn side_usage(line: &Value) -> Option<Tokens> {
    match line["type"].as_str()? {
        "usage" | "model_usage" | "compaction" => usage_tokens(&line["usage"]),
        _ => None,
    }
}

fn history_meta(line: &Value) -> SessionMeta {
    let mut meta = SessionMeta::default();
    match line["type"].as_str().unwrap_or("") {
        "session" => {
            meta.session_id = line["id"].as_str().map(str::to_owned);
            meta.project_path = line["cwd"].as_str().map(str::to_owned);
        }
        // Pi's `--name` / `/name`, and Oh My Pi's generated title.
        "session_info" => meta.title = line["name"].as_str().map(str::to_owned),
        "title" => meta.title = line["title"].as_str().map(str::to_owned),
        "model_change" => meta.model = entry_model(line),
        "message" if line["message"]["role"] == "assistant" => meta.model = entry_model(line),
        _ => {}
    }
    meta
}

fn history_message(line: &Value) -> Option<SessionMessage> {
    let say = |role: &str, text: String, activities: Vec<Value>| {
        Some(SessionMessage {
            role: role.into(),
            text,
            activities,
        })
    };
    if line["type"] == "compaction" {
        return say(
            "notice",
            "The conversation was compacted.".into(),
            Vec::new(),
        );
    }
    if line["type"] != "message" {
        return None;
    }
    let message = &line["message"];
    match message["role"].as_str()? {
        "user" => say("user", content_text(&message["content"]), Vec::new()),
        "assistant" => {
            let mut texts = Vec::new();
            let mut activities = Vec::new();
            for block in message["content"].as_array().into_iter().flatten() {
                match block["type"].as_str().unwrap_or("") {
                    "text" => texts.extend(block["text"].as_str().map(str::to_owned)),
                    "thinking" => {
                        if let Some(text) =
                            block["thinking"].as_str().filter(|t| !t.trim().is_empty())
                        {
                            activities.push(json!({"kind":"thinking","text":text}));
                        }
                    }
                    "toolCall" => activities.push(json!({"kind":"tool","text":tool_call_text(
                        block["name"].as_str().unwrap_or("Tool"),
                        &block["arguments"],
                    )})),
                    _ => {}
                }
            }
            if message["stopReason"] == "error" {
                if let Some(error) = message["errorMessage"].as_str() {
                    activities.push(json!({"kind":"output","isError":true,"text":error}));
                }
            }
            say("assistant", texts.join("\n\n"), activities)
        }
        // Tool results follow the call, like Claude Code's user-side `tool_result`.
        "toolResult" => {
            let text = content_text(&message["content"]);
            say(
                "user",
                String::new(),
                vec![json!({"kind":"output","isError":message["isError"] == true,
                    "text":if text.trim().is_empty() { "(no output)".into() } else { text }})],
            )
        }
        // A command the user ran with `!`.
        "bashExecution" => {
            let command = message["command"].as_str().unwrap_or("");
            let output = message["output"].as_str().unwrap_or("");
            let failed = message["exitCode"].as_i64().is_some_and(|code| code != 0);
            say(
                "user",
                String::new(),
                vec![
                    json!({"kind":"tool","text":tool_call_text("bash", &json!({"command":command}))}),
                    json!({"kind":"output","isError":failed,"text":if output.trim().is_empty() { "(no output)" } else { output }}),
                ],
            )
        }
        _ => None,
    }
}

fn history_usage(line: &Value, usage: &mut SessionUsage) {
    if line["type"] == "compaction" {
        usage.compactions += 1;
    }
    let Some(id) = line["id"].as_str() else {
        return;
    };
    if let Some(tokens) = side_usage(line) {
        usage.calls.insert(id.to_owned(), tokens);
        return;
    }
    let message = &line["message"];
    if line["type"] != "message" || message["role"] != "assistant" {
        return;
    }
    let Some(tokens) = usage_tokens(&message["usage"]) else {
        return;
    };
    usage.calls.insert(id.to_owned(), tokens);
    // What the next call carries: this prompt (cache included) and its answer.
    usage.context_used = Some(tokens.total());
    usage.context_window = entry_model(line).as_deref().and_then(context_limit);
}

/// A recorded USD cost, when the CLI priced the call (never estimated by Noai).
fn recorded_cost(usage: &Value) -> Option<Value> {
    let amount = usage["cost"]["total"]
        .as_f64()
        .filter(|amount| *amount > 0.0)?;
    Some(json!({"kind":"recorded","scope":"turn","currency":"USD","amount":amount}))
}

/// The session ID in an Oh My Pi or Pi session file name (`<time>_<id>.jsonl`).
fn session_file_id(path: &str) -> Option<&str> {
    let name = path.rsplit(['/', '\\']).next()?.strip_suffix(".jsonl")?;
    name.rsplit_once('_')
        .map(|(_, id)| id)
        .filter(|id| !id.is_empty())
}

/// A subagent's launch row (Insights › Subagents) from Oh My Pi's `task`
/// tool result: one per spawned agent, in `details.progress` (running in the
/// background) or `details.results` (finished in the call).
fn subagent_launches(harness: &str, message: &Value, at: i64, s: &mut FileState) {
    let session = s.session.clone();
    let details = &message["details"];
    let background = details["async"]["state"] == "running";
    for agent in ["results", "progress"]
        .iter()
        .flat_map(|key| details[*key].as_array().into_iter().flatten())
    {
        let Some(name) = agent["id"].as_str().or_else(|| agent["agentId"].as_str()) else {
            continue;
        };
        let id = format!("local:{harness}:subagent:{session}:{name}");
        let mut r = row(&id, harness, &session, &s.model, at, "subagent");
        r["subagentType"] = json!(agent["agent"].as_str().unwrap_or("task"));
        r["status"] = json!(
            if message["isError"] == true || agent["status"] == "failed" {
                "failed"
            } else if background {
                "background"
            } else {
                "completed"
            }
        );
        for key in ["durationMs", "tokens"] {
            if let Some(value) = agent[key].as_u64().filter(|value| *value > 0) {
                r[key] = json!(value);
            }
        }
        if let Some(model) = agent["model"].as_str() {
            r["subagentModel"] = json!(model);
        }
        s.rows.entry(id).or_insert(r);
    }
}

/// A background subagent's result (`custom_message` `async-result`) finishes
/// its launch row: final status and run time.
fn subagent_results(harness: &str, v: &Value, s: &mut FileState) {
    for job in v["details"]["jobs"].as_array().into_iter().flatten() {
        let Some(name) = job["agentId"].as_str() else {
            continue;
        };
        let id = format!("local:{harness}:subagent:{}:{name}", s.session);
        let Some(launch) = s.rows.get_mut(&id) else {
            continue;
        };
        launch["status"] = json!(if job["status"] == "completed" {
            "completed"
        } else {
            "failed"
        });
        if let Some(ms) = job["durationMs"].as_u64().filter(|ms| *ms > 0) {
            launch["durationMs"] = json!(ms);
        }
    }
}

fn history_metrics(harness: &str, v: &Value, s: &mut FileState) {
    if v["type"] == "session" {
        // A subagent's rows count toward the session that started it, as Claude's do.
        let parent = v["parentSession"].as_str().and_then(session_file_id);
        if let Some(id) = parent.or_else(|| v["id"].as_str()) {
            s.session = id.to_owned();
        }
        return;
    }
    if v["type"] == "custom_message" && v["customType"] == "async-result" {
        subagent_results(harness, v, s);
        return;
    }
    let (Some(entry), Some(at)) = (v["id"].as_str(), timestamp(v)) else {
        return;
    };
    let session = s.session.clone();
    let usage_row = |s: &mut FileState, model: &str, tokens: Tokens, usage: &Value| {
        let id = format!("local:{harness}:{session}:{entry}");
        let mut r = row(&id, harness, &session, model, at, "usage");
        r["usage"] = json!({"kind":"tokens","scope":"turn",
            "inputTokens":tokens.input + tokens.cache_read + tokens.cache_write,
            "outputTokens":tokens.output,"cacheReadTokens":tokens.cache_read});
        if let Some(cost) = recorded_cost(usage) {
            r["cost"] = cost;
        }
        s.rows.insert(id, r);
    };
    if let Some(tokens) = side_usage(v) {
        let model = entry_model(v).unwrap_or_else(|| s.model.clone());
        usage_row(s, &model, tokens, &v["usage"]);
        return;
    }
    if v["type"] != "message" {
        return;
    }
    let message = &v["message"];
    match message["role"].as_str() {
        Some("assistant") => {
            if let Some(model) = entry_model(v) {
                s.model = model;
            }
            let model = s.model.clone();
            if let Some(tokens) = usage_tokens(&message["usage"]) {
                usage_row(s, &model, tokens, &message["usage"]);
            }
            for block in message["content"].as_array().into_iter().flatten() {
                if block["type"] != "toolCall" {
                    continue;
                }
                let Some(call) = block["id"].as_str() else {
                    continue;
                };
                let id = format!("local:{harness}:tool:{session}:{call}");
                let mut r = row(&id, harness, &session, &model, at, "activity");
                r["tool"] = block["name"].clone();
                s.rows.insert(id, r);
            }
            if message["stopReason"] == "error" {
                let error = message["errorMessage"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase();
                let outcome = if error.contains("429") || error.contains("rate limit") {
                    "rate_limit"
                } else if crate::adapters::connection_failure(&error) {
                    "connection_error"
                } else {
                    "api_error"
                };
                let id = format!("local:{harness}:error:{session}:{entry}");
                let mut r = row(&id, harness, &session, &model, at, "outcome");
                r["outcome"] = json!(outcome);
                s.rows.insert(id, r);
            }
        }
        Some("toolResult") => {
            let Some(call) = message["toolCallId"].as_str() else {
                return;
            };
            let id = format!("local:{harness}:result:{session}:{call}");
            let mut r = row(&id, harness, &session, &s.model, at, "outcome");
            r["outcome"] = json!(if message["isError"] == true {
                "tool_error"
            } else {
                "tool_ok"
            });
            s.rows.insert(id, r);
            if message["toolName"] == "task" {
                subagent_launches(harness, message, at, s);
            }
        }
        _ => {}
    }
}

impl Harness for Pi {
    fn id(&self) -> &'static str {
        "pi"
    }
    fn label(&self) -> &'static str {
        "Pi"
    }
    fn permissions(&self) -> &'static [Permission] {
        PI_PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn unattended_auto_approves(&self) -> bool {
        true
    }
    fn bypass_description(&self) -> &'static str {
        "Pi never asks before acting, so there is nothing to bypass."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        pi_args(request, false)
    }
    /// `Warning: Model "x" not found for provider "ollama". Using custom model id.`
    fn stderr_notice(&self, _request: &RunRequest, line: &str) -> Option<String> {
        line.trim()
            .strip_prefix("Warning: ")
            .filter(|rest| !rest.trim().is_empty())
            .map(|rest| format!("Pi: {}", rest.trim()))
    }
    fn stdin(&self, _request: &RunRequest, _prompt: &str) -> String {
        // The prompt is an argument; piped text would be prepended to it.
        String::new()
    }
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_pi(request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(list_models("pi"))
    }
    fn configured_models(&self, home: &Path) -> Vec<String> {
        std::fs::read_to_string(
            config_dir(home, "PI_CODING_AGENT_DIR", ".pi/agent").join("settings.json"),
        )
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|settings| pi_configured_models(&settings))
        .unwrap_or_default()
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async { no_usage("pi", "Pi") })
    }
    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
    fn history_roots(&self, home: &Path) -> Vec<HistoryRoot> {
        vec![HistoryRoot {
            path: session_root(home, false),
            archived: false,
        }]
    }
    fn session_meta(&self, line: &Value) -> SessionMeta {
        history_meta(line)
    }
    fn session_message(&self, line: &Value) -> Option<SessionMessage> {
        history_message(line)
    }
    fn session_usage(&self, line: &Value, usage: &mut SessionUsage) {
        history_usage(line, usage)
    }
    fn counts_compactions(&self) -> bool {
        true
    }
    fn metrics_line(&self, line: &Value, state: &mut FileState) {
        history_metrics(self.id(), line, state)
    }
    fn prepare_history(&self) -> BoxFuture<()> {
        Box::pin(async {
            static FETCHED: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
            FETCHED
                .get_or_init(|| async {
                    list_models("pi").await;
                })
                .await;
        })
    }
    fn account_guide(&self) -> Vec<AccountSection> {
        account_guide("pi")
    }
}

impl Harness for OhMyPi {
    fn id(&self) -> &'static str {
        "omp"
    }
    fn label(&self) -> &'static str {
        "Oh My Pi"
    }
    fn permissions(&self) -> &'static [Permission] {
        OMP_PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Oh My Pi action without asking (--auto-approve)."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        if acp::wanted(request) {
            return omp_acp_args(request);
        }
        let root = crate::platform::home_dir()
            .ok()
            .map(|home| session_root(&home, true));
        match (&request.resume_id, root) {
            (Some(id), Some(root)) if !omp_session_saved(&root, id) => {
                // Stopped before Oh My Pi saved anything: `--resume` would fail
                // with "Session not found", and there is nothing to continue.
                let fresh = RunRequest {
                    resume_id: None,
                    ..request.clone()
                };
                pi_args(&fresh, true)
            }
            _ => pi_args(request, true),
        }
    }
    fn stdin(&self, request: &RunRequest, prompt: &str) -> String {
        if acp::wanted(request) {
            return acp::start_with_config_model(request, prompt);
        }
        String::new()
    }
    fn approvals(&self) -> bool {
        true
    }
    fn respond(&self, request: &RunRequest, value: &Value) -> Vec<String> {
        if !acp::wanted(request) {
            return Vec::new();
        }
        if omp_read_only_chat(request) {
            if let Some(refusal) = omp_refusal(value) {
                return vec![refusal];
            }
        }
        acp::respond(request, value)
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
        if !acp::wanted(request) {
            return parse_pi(request, value);
        }
        if omp_read_only_chat(request) && value["method"] == "session/request_permission" {
            let title = value["params"]["toolCall"]["title"]
                .as_str()
                .unwrap_or("an action");
            return vec![RunEvent::new(
                request,
                "notice",
                Some(format!(
                    "Read only: Noai refused \"{title}\". Choose another permission mode to let Oh My Pi edit files or run commands."
                )),
            )];
        }
        acp::parse(&OMP_ACP, request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(list_models("omp"))
    }
    fn configured_models(&self, home: &Path) -> Vec<String> {
        // Oh My Pi reads PI_CODING_AGENT_DIR and profiles too (`omp config path`).
        let agent = omp_dirs(home, |name| std::env::var(name).ok()).0;
        let config = std::fs::read_to_string(agent.join("config.yml")).unwrap_or_default();
        let env: Vec<(String, String)> = std::env::vars().collect();
        omp_configured_models(&config, &env)
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(omp_usage())
    }
    fn job_usage(&self, model: Option<String>) -> Option<BoxFuture<ProviderUsageSnapshot>> {
        // Its windows belong to whichever providers it's signed in to.
        Some(Box::pin(omp_job_usage(model)))
    }
    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
    fn history_roots(&self, home: &Path) -> Vec<HistoryRoot> {
        vec![HistoryRoot {
            path: session_root(home, true),
            archived: false,
        }]
    }
    fn subagent_parent(&self, path: &Path) -> Option<PathBuf> {
        omp_subagent_parent(path)
    }
    fn subagent_type(&self, path: &Path) -> Option<String> {
        omp_subagent_parent(path)?;
        Some(omp_subagent_kind(path).unwrap_or_else(|| "task".into()))
    }
    fn session_meta(&self, line: &Value) -> SessionMeta {
        history_meta(line)
    }
    fn session_message(&self, line: &Value) -> Option<SessionMessage> {
        history_message(line)
    }
    fn session_usage(&self, line: &Value, usage: &mut SessionUsage) {
        history_usage(line, usage)
    }
    fn counts_compactions(&self) -> bool {
        true
    }
    fn metrics_line(&self, line: &Value, state: &mut FileState) {
        history_metrics(self.id(), line, state)
    }
    fn prepare_history(&self) -> BoxFuture<()> {
        Box::pin(async {
            static FETCHED_OMP: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
            FETCHED_OMP
                .get_or_init(|| async {
                    list_models("omp").await;
                })
                .await;
        })
    }
    fn usage_sources(&self) -> Vec<SetupStep> {
        vec![SetupStep::run(
            "Noai asks Oh My Pi, which asks each provider you’re signed in to there.",
            "omp usage --json",
        )]
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        account_guide("omp")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn configured_models_come_from_pi_settings() {
        // ~/.pi/agent/settings.json as written by Pi 1.9.1.
        let settings = json!({"defaultProvider": "ollama", "defaultModel": "qwen3:0.6b-32k"});
        assert_eq!(pi_configured_models(&settings), ["ollama/qwen3:0.6b-32k"]);
        let settings = json!({
            "defaultProvider": "openrouter",
            "defaultModel": "anthropic/claude-x",
            "enabledModels": ["anthropic/*", "sonnet", "openai/gpt-5:high", "ollama/qwen3:0.6b-32k", "openrouter/anthropic/claude-x"]
        });
        assert_eq!(
            pi_configured_models(&settings),
            [
                "openrouter/anthropic/claude-x",
                "openai/gpt-5",
                "ollama/qwen3:0.6b-32k"
            ]
        );
        assert!(pi_configured_models(&json!({})).is_empty());
        // A bare model with no provider is a fuzzy pattern, not an ID.
        assert!(pi_configured_models(&json!({"defaultModel": "opus"})).is_empty());
    }

    #[test]
    fn configured_models_come_from_omp_config_and_role_variables() {
        // ~/.omp/agent/config.yml as written by Oh My Pi 19.4.11.
        let config = "modelRoles:\n  default: ollama/qwen3:0.6b-32k\n";
        assert_eq!(
            omp_configured_models(config, &[]),
            ["ollama/qwen3:0.6b-32k"]
        );
        let config = "theme: dark\nmodelRoles:\n  default: \"anthropic/claude-opus-5:high\" # main\n  smol: ollama/qwen3:0.6b-32k\nenabledModels:\n- openai/*\n- openai/gpt-5.2\nother:\n  default: ignored/model\n";
        let env = vec![
            ("PI_SLOW_MODEL".to_owned(), "openai/o5:max".to_owned()),
            ("PI_MODEL".to_owned(), "set/by-omp-for-shell".to_owned()),
        ];
        assert_eq!(
            omp_configured_models(config, &env),
            [
                "anthropic/claude-opus-5",
                "ollama/qwen3:0.6b-32k",
                "openai/gpt-5.2",
                "openai/o5"
            ]
        );
        let flow = "modelRoles: {default: ollama/qwen3:0.6b-32k, plan: 'openai/gpt-5.2'}\nenabledModels: [sonnet, x/y]\n";
        assert_eq!(
            omp_configured_models(flow, &[]),
            ["ollama/qwen3:0.6b-32k", "openai/gpt-5.2", "x/y"]
        );
        assert!(omp_configured_models("", &[]).is_empty());
    }

    /// Shape of `omp usage --json` as Oh My Pi 19.4.11 writes it (its
    /// `UsageReport` schema); no signed-in account here to record a real one.
    #[test]
    fn oh_my_pi_usage_lists_each_providers_limits_and_holds_jobs_only_on_their_own() {
        let report = json!({
            "generatedAt": 1_797_803_648_218u64,
            "reports": [
                {"provider": "anthropic", "fetchedAt": 1_797_803_640_000u64, "limits": [
                    {"id": "five_hour", "label": "5-hour", "scope": {"provider": "anthropic", "accountId": "a@x"},
                     "window": {"id": "five_hour", "label": "5-hour", "durationMs": 18_000_000, "resetsAt": 1_797_810_000_000u64},
                     "amount": {"usedFraction": 0.42, "remainingFraction": 0.58, "unit": "percent"}, "status": "ok"},
                    {"id": "seven_day", "label": "Weekly", "scope": {"provider": "anthropic", "accountId": "a@x"},
                     "window": {"id": "seven_day", "label": "Weekly", "durationMs": 604_800_000},
                     "amount": {"used": 100, "unit": "percent"}, "status": "exhausted"}
                ]},
                {"provider": "openai-codex", "fetchedAt": 1_797_803_600_000u64, "limits": [
                    {"id": "t", "label": "Tokens", "scope": {"provider": "openai-codex", "accountId": "one"},
                     "amount": {"used": 250, "limit": 1000, "unit": "tokens"}},
                    {"id": "u", "label": "", "scope": {"provider": "openai-codex"},
                     "amount": {"unit": "unknown"}}
                ]},
                {"provider": "openai-codex", "fetchedAt": 1_797_803_600_000u64, "limits": [
                    {"id": "t", "label": "Tokens", "scope": {"provider": "openai-codex", "accountId": "two"},
                     "amount": {"remaining": 10, "limit": 40, "unit": "requests"}}
                ]}
            ],
            "accountsWithoutUsage": [{"provider": "google-gemini-cli", "type": "oauth"}],
            "disabledCredentials": [],
            "capacity": {}
        });
        let snapshot = omp_usage_snapshot(&report);
        assert_eq!(snapshot.status, "available");
        assert_eq!(snapshot.fetched_at, Some(1_797_803_640));
        let labels: Vec<_> = snapshot.windows.iter().map(|w| w.label.as_str()).collect();
        assert_eq!(
            labels,
            [
                "Anthropic · 5-hour",
                "Anthropic · Weekly",
                "OpenAI Codex · Tokens (one)",
                "OpenAI Codex · Tokens (two)"
            ]
        );
        let five = &snapshot.windows[0];
        assert_eq!(five.used_percent, Some(42.0));
        assert_eq!(five.window_seconds, Some(18_000));
        assert_eq!(five.resets_at, Some(1_797_810_000));
        assert_eq!(five.unit, None);
        assert_eq!(snapshot.windows[1].used_percent, Some(100.0));
        let tokens = &snapshot.windows[2];
        assert_eq!(
            (tokens.used_percent, tokens.remaining, tokens.limit),
            (Some(25.0), Some(750.0), Some(1000.0))
        );
        assert_eq!(tokens.unit, Some("tokens"));
        let requests = &snapshot.windows[3];
        assert_eq!(
            (requests.used_percent, requests.remaining),
            (None, Some(10.0))
        );
        assert_eq!(
            snapshot.detail.as_deref(),
            Some("Signed in without usage limits to report: Google Gemini CLI.")
        );
        // Windows span providers: a job is held only by its own provider's
        // limits, and a limit scoped to one model only holds that model.
        let labels_for = |model: &str| -> Vec<String> {
            omp_usage_snapshot(&omp_report_for_model(&report, model))
                .windows
                .into_iter()
                .map(|w| w.label)
                .collect()
        };
        assert_eq!(
            labels_for("anthropic/claude-opus-4-5"),
            ["Anthropic · 5-hour", "Anthropic · Weekly"]
        );
        assert_eq!(
            labels_for("openai-codex/gpt-5.2"),
            ["OpenAI Codex · Tokens (one)", "OpenAI Codex · Tokens (two)"]
        );
        assert!(labels_for("ollama/qwen3:0.6b-32k").is_empty());
        let scoped = json!({"reports": [{"provider": "anthropic", "limits": [
            {"id": "w", "label": "Weekly Opus", "scope": {"provider": "anthropic", "modelId": "claude-opus-4-5"},
             "amount": {"usedFraction": 1.0}},
            {"id": "s", "label": "Weekly all models", "scope": {"provider": "anthropic", "modelId": "claude-opus-4-5", "shared": true},
             "amount": {"usedFraction": 0.5}}
        ]}]});
        let held = |model: &str| -> Vec<String> {
            omp_usage_snapshot(&omp_report_for_model(&scoped, model))
                .windows
                .into_iter()
                .map(|w| w.label)
                .collect()
        };
        assert_eq!(
            held("anthropic/claude-opus-4-5"),
            ["Anthropic · Weekly Opus", "Anthropic · Weekly all models"]
        );
        assert_eq!(
            held("anthropic/claude-sonnet-4-5"),
            ["Anthropic · Weekly all models"]
        );
        assert!(OhMyPi.job_usage(None).is_some());
        assert!(Pi.job_usage(None).is_none());
    }

    /// No model chosen: Oh My Pi picks one itself, so nothing holds the job.
    #[tokio::test]
    async fn oh_my_pi_job_without_a_model_is_not_held_by_usage() {
        let snapshot = omp_job_usage(None).await;
        assert!(snapshot.windows.is_empty());
    }

    /// Free, opt-in: runs the installed `omp usage --json` (no model call).
    #[tokio::test]
    #[ignore]
    async fn live_omp_usage() {
        let snapshot = omp_usage().await;
        println!("{}", serde_json::to_string_pretty(&snapshot).unwrap());
        assert_eq!(snapshot.id, "omp");
        assert!(!snapshot.windows.is_empty() || snapshot.detail.is_some());
        // Ollama reports no usage limits, so nothing holds a job on it.
        let local = omp_job_usage(Some("ollama/qwen3:0.6b-32k".into())).await;
        println!("{}", serde_json::to_string_pretty(&local).unwrap());
        assert!(local.windows.is_empty());
    }

    /// What `omp usage --json` printed live here (19.4.11, nothing signed in).
    #[test]
    fn oh_my_pi_usage_without_accounts_says_why() {
        let snapshot = omp_usage_snapshot(&json!({
            "generatedAt": 1_797_803_648_218u64,
            "reports": [],
            "accountsWithoutUsage": [],
            "disabledCredentials": [],
            "capacity": {}
        }));
        assert_eq!(snapshot.status, "unavailable");
        assert!(snapshot.windows.is_empty());
        assert!(snapshot.detail.unwrap().contains("/login"));
        assert_eq!(provider_name("github-copilot"), "GitHub Copilot");
    }

    fn request(harness: &str) -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: harness.into(),
            model: Some("anthropic/claude-sonnet-5-5".into()),
            project_path: "/p".into(),
            prompt: "--looks-like-a-flag but is the prompt".into(),
            resume_id: Some("01a25ff2".into()),
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn args_put_the_prompt_last_and_resume_by_session_id() {
        let args = pi_args(&request("pi"), false);
        assert_eq!(&args[..2], ["--mode", "json"]);
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--session", "01a25ff2"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--model", "anthropic/claude-sonnet-5-5"]));
        assert_eq!(
            &args[args.len() - 2..],
            ["--", "--looks-like-a-flag but is the prompt"]
        );
        let mut read = request("pi");
        read.permissions = Some(JobPermissions::ReadOnly);
        assert!(pi_args(&read, false)
            .windows(2)
            .any(|pair| pair == ["--tools", READ_TOOLS]));
        let mut omp = request("omp");
        omp.permissions = Some(JobPermissions::WorkspaceWrite);
        assert!(pi_args(&omp, true)
            .windows(2)
            .any(|pair| pair == ["--approval-mode", "write"]));
        assert!(pi_args(&omp, true)
            .windows(2)
            .any(|pair| pair == ["--resume", "01a25ff2"]));
        assert!(pi_args(&omp, true).contains(&"-p".to_owned()));
        omp.dangerously_bypass_permissions = true;
        assert!(pi_args(&omp, true).contains(&"--auto-approve".to_owned()));
    }

    #[test]
    fn the_stream_becomes_run_events() {
        let r = request("pi");
        let session = parse_pi(
            &r,
            &json!({"type":"session","version":3,"id":"abc","cwd":"/p"}),
        );
        assert_eq!(session[0].kind, "session");
        assert_eq!(session[0].resume_id.as_deref(), Some("abc"));
        let message = json!({"type":"message_end","message":{"role":"assistant","provider":"anthropic","model":"claude-sonnet-5-5",
            "content":[{"type":"thinking","thinking":"plan"},{"type":"text","text":"Hello"},{"type":"toolCall","id":"t","name":"bash","arguments":{"command":"ls"}}],
            "usage":{"input":100,"output":20,"cacheRead":400,"cacheWrite":0,"totalTokens":520},"stopReason":"toolUse"}});
        let events = parse_pi(&r, &message);
        let kinds: Vec<_> = events.iter().map(|e| e.kind).collect();
        assert_eq!(kinds, ["reasoning", "text", "activity", "usage"]);
        assert_eq!(
            events[0].model.as_deref(),
            Some("anthropic/claude-sonnet-5-5")
        );
        let usage = events[3].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 500);
        assert_eq!(usage["outputTokens"], 20);
        assert_eq!(usage["scope"], "turn");
        let tool = parse_pi(
            &r,
            &json!({"type":"tool_execution_end","toolCallId":"t","toolName":"bash","result":{"content":[{"type":"text","text":"a.txt"}]},"isError":false}),
        );
        assert_eq!(
            (tool[0].kind, tool[0].text.as_deref()),
            ("tool_output", Some("a.txt"))
        );
        let failed_message = json!({"role":"assistant","content":[],"usage":{"input":0,"output":0},"stopReason":"error","errorMessage":"401 invalid key"});
        // The failed call itself isn't the error yet: the CLI may retry it.
        assert!(
            !parse_pi(&r, &json!({"type":"message_end","message":failed_message}))
                .iter()
                .any(|e| e.kind == "error")
        );
        let failed = parse_pi(
            &r,
            &json!({"type":"agent_end","messages":[failed_message],"willRetry":false}),
        );
        assert_eq!(
            failed.last().unwrap().text.as_deref(),
            Some("Invalid key. (error 401).")
        );
        // User messages and deltas are ignored.
        assert!(parse_pi(
            &r,
            &json!({"type":"message_end","message":{"role":"user","content":"hi"}})
        )
        .is_empty());
        assert!(parse_pi(&r, &json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"x"}})).is_empty());
    }

    #[test]
    fn a_real_local_qwen_turn_reads_cleanly() {
        // Captured from Pi 1.9.1 running qwen3:0.6b on Ollama on this machine.
        let line: Value =
            serde_json::from_str(include_str!("fixtures/pi-ollama-qwen3.json")).unwrap();
        let events = parse_pi(&request("pi"), &line);
        let kinds: Vec<_> = events.iter().map(|e| e.kind).collect();
        assert_eq!(kinds, ["reasoning", "text", "usage"]);
        assert_eq!(events[1].text.as_deref(), Some("hello from qwen /think"));
        assert_eq!(events[1].model.as_deref(), Some("ollama/qwen3:0.6b"));
        assert_eq!(events[2].usage.as_ref().unwrap()["inputTokens"], 1241);
    }

    #[test]
    fn oh_my_pi_lists_models_as_json() {
        // The shape `omp models --json` printed (Oh My Pi 19.4.11) with Ollama running.
        let text = r#"{"models":[{"provider":"apple","kind":"chat","id":"on-device","selector":"apple/on-device","name":"Apple AFM 3 Core Advanced"},{"provider":"ollama","kind":"chat","id":"qwen3:0.6b-32k","selector":"ollama/qwen3:0.6b-32k","name":"qwen3:0.6b-32k"},{"provider":"x","kind":"embedding","id":"e","selector":"x/e"}]}"#;
        let models = models_from_json(text);
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["apple/on-device", "ollama/qwen3:0.6b-32k"]
        );
        assert!(models_from_json("not json").is_empty());
    }

    #[test]
    fn listed_models_are_provider_slash_model() {
        let table = "provider   model              context  max-out  thinking  images\nanthropic  claude-sonnet-5-5  1M       64K      yes       yes\nopenai     gpt-5.5            400K     128K     yes       yes\n";
        let models = models_from_table(table);
        assert_eq!(
            models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            ["anthropic/claude-sonnet-5-5", "openai/gpt-5.5"]
        );
        assert!(models_from_table("No models available. Use /login").is_empty());
    }

    /// Feeds a transcript through the history hooks the Sessions tab and the metrics importer use.
    fn read_history(
        agent: &dyn Harness,
        text: &str,
    ) -> (SessionMeta, Vec<SessionMessage>, SessionUsage, FileState) {
        let mut meta = SessionMeta::default();
        let mut messages = Vec::new();
        let mut usage = SessionUsage::default();
        let mut state = FileState::default();
        for line in text.lines() {
            let value: Value = serde_json::from_str(line).unwrap();
            let found = agent.session_meta(&value);
            meta.session_id = found.session_id.or(meta.session_id);
            meta.project_path = found.project_path.or(meta.project_path);
            meta.model = found.model.or(meta.model);
            meta.title = found.title.filter(|t| !t.is_empty()).or(meta.title);
            messages.extend(agent.session_message(&value));
            agent.session_usage(&value, &mut usage);
            agent.metrics_line(&value, &mut state);
        }
        (meta, messages, usage, state)
    }

    fn rows_of<'a>(state: &'a FileState, kind: &str) -> Vec<&'a Value> {
        state.rows.values().filter(|r| r["type"] == kind).collect()
    }

    #[test]
    fn a_real_pi_session_imports_messages_tokens_and_tools() {
        // Recorded by Pi 1.9.1 with qwen3:0.6b-32k on Ollama (long text trimmed).
        remember_context("ollama/qwen3:0.6b-32k", 32_800);
        let (meta, messages, usage, state) =
            read_history(&Pi, include_str!("fixtures/pi-session.jsonl"));
        assert_eq!(
            meta.session_id.as_deref(),
            Some("01a27eea-b665-707d-afd7-50bd9e15be6d")
        );
        assert_eq!(meta.project_path.as_deref(), Some("/private/tmp/pip"));
        assert_eq!(meta.model.as_deref(), Some("ollama/qwen3:0.6b-32k"));
        let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(
            roles,
            [
                "user",
                "assistant",
                "user",
                "assistant",
                "user",
                "assistant"
            ]
        );
        assert_eq!(messages[0].text, "Say hi in three words");
        // The second reply called `write`; its result follows as an output step.
        assert!(messages[3].activities.iter().any(|a| a["kind"] == "tool"));
        assert_eq!(messages[4].activities[0]["kind"], "output");
        assert_eq!(messages[4].activities[0]["isError"], false);
        assert_eq!(usage.calls.len(), 3);
        assert_eq!(usage.tokens().total(), 5378);
        assert_eq!(usage.context_used, Some(1625));
        assert_eq!(usage.context_window, Some(32_800));
        assert_eq!(state.session, "01a27eea-b665-707d-afd7-50bd9e15be6d");
        let used = rows_of(&state, "usage");
        assert_eq!(used.len(), 3);
        let input: u64 = used.iter().map(|r| count(&r["usage"], "inputTokens")).sum();
        assert_eq!(input, 1522 + 2529);
        assert!(used.iter().all(|r| r["model"] == "ollama/qwen3:0.6b-32k"
            && r["runId"] == "local:pi:01a27eea-b665-707d-afd7-50bd9e15be6d"));
        // Local models cost nothing, so no cost is recorded.
        assert!(used.iter().all(|r| r.get("cost").is_none()));
        let tools = rows_of(&state, "activity");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["tool"], "write");
        let outcomes = rows_of(&state, "outcome");
        assert_eq!(outcomes.len(), 1);
        assert_eq!(outcomes[0]["outcome"], "tool_ok");
    }

    #[test]
    fn a_real_oh_my_pi_session_counts_side_calls_too() {
        // Recorded by Oh My Pi 19.4.11: two turns, plus its own `model_usage` side calls.
        let (meta, messages, usage, state) =
            read_history(&OhMyPi, include_str!("fixtures/omp-session.jsonl"));
        assert_eq!(
            meta.session_id.as_deref(),
            Some("01a27eeb-2fbf-72f8-8b53-f0c0995f3d34")
        );
        assert_eq!(meta.project_path.as_deref(), Some("/tmp/pip"));
        assert_eq!(meta.model.as_deref(), Some("ollama/qwen3:0.6b-32k"));
        // An empty generated title leaves the first message to name the session.
        assert!(meta.title.is_none());
        let roles: Vec<_> = messages.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "user", "assistant"]);
        assert_eq!(messages[1].text, "2026-12-16 /tmp/pip");
        assert_eq!(messages[1].activities[0]["kind"], "thinking");
        // Two replies and one side call with tokens; aborted empty side calls don't count.
        assert_eq!(usage.calls.len(), 3);
        assert_eq!(usage.tokens().total(), 26_755);
        assert_eq!(usage.context_used, Some(8694));
        assert_eq!(rows_of(&state, "usage").len(), 3);
        assert!(OhMyPi.counts_compactions());
    }

    #[test]
    fn compactions_errors_and_costs_are_recorded() {
        let lines = [
            json!({"type":"session","version":3,"id":"s1","timestamp":"2026-12-16T12:00:00.000Z","cwd":"/p"}),
            json!({"type":"session_info","id":"i","timestamp":"2026-12-16T12:00:00.000Z","name":"Refactor auth"}),
            json!({"type":"message","id":"a1","timestamp":"2026-12-16T12:00:01.000Z","message":{"role":"assistant","provider":"anthropic","model":"claude-sonnet-5-5",
                "content":[{"type":"toolCall","id":"t1","name":"bash","arguments":{"command":"false"}}],
                "usage":{"input":10,"output":5,"cacheRead":100,"cacheWrite":20,"cost":{"total":0.0042}},"stopReason":"toolUse"}}),
            json!({"type":"message","id":"r1","timestamp":"2026-12-16T12:00:02.000Z","message":{"role":"toolResult","toolCallId":"t1","toolName":"bash","content":[{"type":"text","text":"exit 1"}],"isError":true}}),
            json!({"type":"compaction","id":"c1","timestamp":"2026-12-16T12:00:03.000Z","summary":"…","firstKeptEntryId":"a1","tokensBefore":900,
                "usage":{"input":900,"output":50,"cacheRead":0,"cacheWrite":0}}),
            json!({"type":"message","id":"a2","timestamp":"2026-12-16T12:00:04.000Z","message":{"role":"assistant","provider":"anthropic","model":"claude-sonnet-5-5",
                "content":[],"usage":{"input":0,"output":0},"stopReason":"error","errorMessage":"429 rate limit exceeded"}}),
            json!({"type":"message","id":"b1","timestamp":"2026-12-16T12:00:05.000Z","message":{"role":"bashExecution","command":"ls","output":"","exitCode":0}}),
        ];
        let text = lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let (meta, messages, usage, state) = read_history(&Pi, &text);
        assert_eq!(meta.title.as_deref(), Some("Refactor auth"));
        assert_eq!(usage.compactions, 1);
        assert_eq!(usage.calls.len(), 2);
        assert!(messages.iter().any(|m| m.role == "notice"));
        let error = messages
            .iter()
            .find(|m| m.role == "assistant" && m.activities.iter().any(|a| a["isError"] == true));
        assert!(error.is_some());
        assert_eq!(
            messages.last().unwrap().activities[1]["text"],
            "(no output)"
        );
        let cost = rows_of(&state, "usage")
            .into_iter()
            .find_map(|r| r.get("cost").cloned())
            .unwrap();
        assert_eq!(cost["amount"], 0.0042);
        assert_eq!(cost["scope"], "turn");
        let outcomes: Vec<_> = rows_of(&state, "outcome")
            .iter()
            .map(|r| r["outcome"].as_str().unwrap().to_owned())
            .collect();
        assert!(outcomes.contains(&"tool_error".to_owned()));
        assert!(outcomes.contains(&"rate_limit".to_owned()));
        // Input in metrics rows includes cache reads and writes.
        let first = &state.rows["local:pi:s1:a1"];
        assert_eq!(first["usage"]["inputTokens"], 130);
    }

    #[test]
    fn table_sizes_and_session_folders() {
        assert_eq!(parse_size("32.8K"), Some(32_800));
        assert_eq!(parse_size("1M"), Some(1_000_000));
        assert_eq!(parse_size("4096"), Some(4096));
        assert_eq!(parse_size("-"), None);
        let home = Path::new("/home/u");
        let moved = [
            "OMP_PROFILE",
            "PI_PROFILE",
            "PI_CONFIG_DIR",
            "XDG_DATA_HOME",
        ];
        if moved.iter().all(|name| std::env::var_os(name).is_none())
            && std::env::var_os("PI_CODING_AGENT_SESSION_DIR").is_none()
            && std::env::var_os("PI_CODING_AGENT_DIR").is_none()
        {
            assert_eq!(
                session_root(home, true),
                Path::new("/home/u/.omp/agent/sessions")
            );
        }
        if std::env::var_os("PI_CODING_AGENT_SESSION_DIR").is_none()
            && std::env::var_os("PI_CODING_AGENT_DIR").is_none()
        {
            assert_eq!(
                session_root(home, false),
                Path::new("/home/u/.pi/agent/sessions")
            );
        }
    }

    #[test]
    fn oh_my_pi_folders_follow_its_profile_agent_dir_and_session_dir_settings() {
        // Each case was checked against Oh My Pi 19.4.11 (`omp config path`,
        // and a live run for the session folders).
        let home = Path::new("/home/u");
        let dirs = |vars: &[(&str, &str)]| {
            let vars: Vec<(String, String)> = vars
                .iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect();
            omp_dirs(home, move |name| {
                vars.iter()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.clone())
            })
        };
        let plain = (
            PathBuf::from("/home/u/.omp/agent"),
            PathBuf::from("/home/u/.omp/agent/sessions"),
        );
        assert_eq!(dirs(&[]), plain);
        assert_eq!(dirs(&[("OMP_PROFILE", "default")]), plain);
        assert_eq!(
            dirs(&[("PI_PROFILE", "work")]).1,
            Path::new("/home/u/.omp/profiles/work/agent/sessions")
        );
        // A profile wins over PI_CODING_AGENT_DIR.
        assert_eq!(
            dirs(&[("OMP_PROFILE", "work"), ("PI_CODING_AGENT_DIR", "/x/agent")]).0,
            Path::new("/home/u/.omp/profiles/work/agent")
        );
        assert_eq!(
            dirs(&[("PI_CODING_AGENT_DIR", "/x/agent")]),
            (PathBuf::from("/x/agent"), PathBuf::from("/x/agent/sessions"))
        );
        assert_eq!(
            dirs(&[("PI_CONFIG_DIR", ".alt")]).0,
            Path::new("/home/u/.alt/agent")
        );
        assert_eq!(
            dirs(&[("PI_CODING_AGENT_SESSION_DIR", "/s")]),
            (plain.0.clone(), PathBuf::from("/s"))
        );
        // $XDG_DATA_HOME/omp holds the sessions only when it exists.
        let xdg = std::env::temp_dir().join(format!("noai-omp-xdg-{}", std::process::id()));
        let xdg_text = xdg.to_string_lossy().into_owned();
        assert_eq!(dirs(&[("XDG_DATA_HOME", &xdg_text)]), plain);
        std::fs::create_dir_all(xdg.join("omp")).unwrap();
        assert_eq!(
            dirs(&[("XDG_DATA_HOME", &xdg_text)]),
            (plain.0.clone(), xdg.join("omp").join("sessions"))
        );
        // A moved agent folder keeps its own sessions.
        assert_eq!(
            dirs(&[("XDG_DATA_HOME", &xdg_text), ("PI_CODING_AGENT_DIR", "/x/agent")]).1,
            Path::new("/x/agent/sessions")
        );
        std::fs::remove_dir_all(&xdg).unwrap();
    }

    fn omp_chat(run: &str, permissions: Option<JobPermissions>) -> RunRequest {
        RunRequest {
            run_id: run.into(),
            model: Some("ollama/qwen3:0.6b-32k".into()),
            resume_id: None,
            permissions,
            interactive: true,
            ..request("omp")
        }
    }

    #[test]
    fn oh_my_pi_chats_that_ask_run_in_acp_mode() {
        let agent = OhMyPi;
        assert!(agent.approvals());
        assert_eq!(agent.args(&omp_chat("a1", None)), ["--mode", "acp"]);
        assert_eq!(
            agent.args(&omp_chat("a2", Some(JobPermissions::ReadOnly))),
            ["--mode", "acp", "--approval-mode", "always-ask"]
        );
        assert_eq!(
            agent.args(&omp_chat("a3", Some(JobPermissions::WorkspaceWrite))),
            ["--mode", "acp", "--approval-mode", "write"]
        );
        // Bypassed chats and jobs keep the one-shot JSON mode.
        let bypassed = RunRequest {
            dangerously_bypass_permissions: true,
            ..omp_chat("a4", None)
        };
        assert!(agent.args(&bypassed).contains(&"--auto-approve".to_owned()));
        assert_eq!(&agent.args(&request("omp"))[..3], ["--mode", "json", "-p"]);
        // Pi has no approvals to ask about.
        assert!(!Pi.approvals());
    }

    /// Feeds a recorded `omp --mode acp` turn the way the engine does.
    fn feed_omp(r: &RunRequest) -> (Vec<String>, Vec<RunEvent>, Vec<bool>) {
        let (mut replies, mut events, mut finished) = (Vec::new(), Vec::new(), Vec::new());
        for line in include_str!("fixtures/omp-acp-approval.jsonl").lines() {
            let value: Value = serde_json::from_str(line).unwrap();
            replies.extend(OhMyPi.respond(r, &value));
            finished.push(OhMyPi.turn_finished(r, &value));
            events.extend(OhMyPi.parse(r, &value));
        }
        (replies, events, finished)
    }

    fn method_of(line: &str) -> Value {
        serde_json::from_str::<Value>(line).unwrap()
    }

    #[test]
    fn a_real_oh_my_pi_acp_turn_asks_before_running_a_command() {
        let r = omp_chat("omp-acp-ask", None);
        let first = method_of(OhMyPi.stdin(&r, "Run it").trim());
        assert_eq!(first["method"], "initialize");
        let (replies, events, finished) = feed_omp(&r);
        let sent: Vec<Value> = replies.iter().map(|line| method_of(line)).collect();
        let methods: Vec<&str> = sent.iter().filter_map(|v| v["method"].as_str()).collect();
        // `session/set_model` is unknown to Oh My Pi: the model is a config option.
        assert_eq!(
            methods,
            ["session/new", "session/set_config_option", "session/prompt"]
        );
        assert_eq!(sent[1]["params"]["configId"], "model");
        assert_eq!(sent[1]["params"]["value"], "ollama/qwen3:0.6b-32k");
        // The permission question waits for you: no automatic answer.
        assert_eq!(sent.len(), 3);
        assert_eq!(finished.iter().filter(|done| **done).count(), 1);
        assert!(finished.last().unwrap());

        let kinds: Vec<&str> = events.iter().map(|e| e.kind).collect();
        assert_eq!(
            kinds,
            [
                "session",
                "reasoning",
                "activity",
                "approval",
                "tool_output",
                "text",
                "usage"
            ]
        );
        assert_eq!(
            events[0].resume_id.as_deref(),
            Some("01a2912c-473e-758e-9b5c-366480a7f692")
        );
        assert_eq!(events[2].text.as_deref(), Some("bash\necho hi > b.txt"));
        let approval = events[3].approval.as_ref().unwrap();
        assert_eq!(approval["title"], "echo hi > b.txt");
        // omp's title is the command itself, so it isn't repeated in the detail
        // (the card hides a detail equal to the title).
        assert_eq!(approval["detail"], "echo hi > b.txt");
        assert_eq!(approval["requestId"], 0);
        let options: Vec<&str> = approval["options"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o["label"].as_str().unwrap())
            .collect();
        assert_eq!(
            options,
            ["Allow once", "Always allow", "Reject", "Always reject"]
        );
        let answer = OhMyPi
            .approval_reply(&r, &approval["requestId"], "allow_once")
            .unwrap();
        assert_eq!(
            method_of(&answer)["result"]["outcome"],
            json!({"outcome": "selected", "optionId": "allow_once"})
        );
        // The tool's own result, not the echoed command.
        assert_eq!(events[4].text.as_deref(), Some("(no output, exit code 0)"));
        assert!(events[5]
            .text
            .as_deref()
            .unwrap()
            .starts_with("The command executed"));
        // Input leaves out the cache here: 742 fresh + 25,593 cached.
        let usage = events[6].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 742 + 25593);
        assert_eq!(usage["outputTokens"], 892);
        assert_eq!(usage["cacheReadTokens"], 25593);
    }

    #[test]
    fn a_read_only_oh_my_pi_chat_refuses_questions_itself() {
        let r = omp_chat("omp-acp-read-only", Some(JobPermissions::ReadOnly));
        OhMyPi.stdin(&r, "Run it");
        let (replies, events, _) = feed_omp(&r);
        let refusal = replies
            .iter()
            .map(|line| method_of(line))
            .find(|v| v["id"] == 0 && v.get("result").is_some())
            .expect("the question is answered");
        assert_eq!(
            refusal["result"]["outcome"],
            json!({"outcome": "selected", "optionId": "reject_once"})
        );
        assert!(events.iter().all(|e| e.kind != "approval"));
        let notice = events.iter().find(|e| e.kind == "notice").unwrap();
        assert!(notice.text.as_deref().unwrap().contains("echo hi > b.txt"));
        // Without a Reject option the question is cancelled.
        let bare = json!({"jsonrpc": "2.0", "id": 9, "method": "session/request_permission", "params": {"options": []}});
        assert_eq!(
            method_of(&omp_refusal(&bare).unwrap())["result"]["outcome"],
            json!({"outcome": "cancelled"})
        );
    }

    #[test]
    fn provider_errors_and_warnings_read_as_sentences() {
        // Recorded from `pi --mode json --model ollama/nope-model` (exit 0).
        let raw = r#"404: {"message":"model 'nope-model' not found","type":"not_found_error","param":null,"code":null}"#;
        let r = request("pi");
        let line = json!({"type": "agent_end", "messages": [{"role": "assistant", "content": [], "stopReason": "error", "errorMessage": raw}], "willRetry": false});
        let events = parse_pi(&r, &line);
        let error = events.iter().find(|e| e.kind == "error").unwrap();
        let text = error.text.as_deref().unwrap();
        assert!(text.starts_with("Model 'nope-model' not found (error 404)."));
        assert!(text.contains("ollama pull"));
        // Plain messages pass through unchanged.
        assert_eq!(readable_error("Connection refused"), "Connection refused");
        assert_eq!(readable_error("500: not json {"), "500: not json {");
        assert_eq!(
            Pi.stderr_notice(&r, r#"Warning: Model "nope-model" not found for provider "ollama". Using custom model id."#)
                .as_deref(),
            Some(r#"Pi: Model "nope-model" not found for provider "ollama". Using custom model id."#)
        );
        assert_eq!(Pi.stderr_notice(&r, "some progress line"), None);
    }

    fn feed(r: &RunRequest, lines: &str) -> Vec<RunEvent> {
        lines
            .lines()
            .filter(|line| !line.trim().is_empty())
            .flat_map(|line| parse_pi(r, &serde_json::from_str(line).unwrap()))
            .collect()
    }

    #[test]
    fn retried_failures_are_reported_once_and_wait_for_the_limit() {
        // Recorded from Pi 1.9.1 against a local server answering 429 with
        // "Please try again in 41s": Pi retried three times, then gave up (exit 0).
        let r = request("pi");
        let events = feed(&r, include_str!("fixtures/pi-retry-429.jsonl"));
        let errors: Vec<_> = events.iter().filter(|e| e.kind == "error").collect();
        assert_eq!(errors.len(), 1, "one error, not one per attempt");
        let text = errors[0].text.as_deref().unwrap();
        assert!(text
            .starts_with("Rate limit reached for requests. Please try again in 41s. (error 429)"));
        assert_eq!(errors[0].model.as_deref(), Some("fake/m"));
        let notices: Vec<_> = events.iter().filter(|e| e.kind == "notice").collect();
        assert_eq!(notices.len(), 1);
        assert!(notices[0]
            .text
            .as_deref()
            .unwrap()
            .starts_with("Pi is retrying (up to 3 more tries): Rate limit reached"));
        // The light and auto-resume wait for the stated reset.
        match crate::adapters::limit_signal("pi", text, 1_000) {
            Some(crate::rate_gate::Signal::Timed { reset, .. }) => assert_eq!(reset, 1_041),
            other => panic!("expected a timed limit, got {other:?}"),
        }
        assert!(!crate::adapters::connection_failure(text));
    }

    #[test]
    fn oh_my_pi_waits_for_a_rate_limit_after_its_own_retries() {
        // Recorded from Oh My Pi 19.4.11 against a local server answering 429
        // with "Please try again in 41s" and `Retry-After: 41`: it retried
        // inside the request for 3 min 25 s (no `auto_retry_start`), then
        // ended with one terminal error and exit 1.
        let r = request("omp");
        let events = feed(&r, include_str!("fixtures/omp-retry-429.jsonl"));
        let errors: Vec<_> = events.iter().filter(|e| e.kind == "error").collect();
        assert_eq!(errors.len(), 1, "{events:?}");
        let text = errors[0].text.as_deref().unwrap();
        assert_eq!(
            text,
            "Rate limit reached for requests. Please try again in 41s. (error 429)."
        );
        assert_eq!(readable_status_line("Rate limited"), None);
        assert_eq!(
            readable_error("503 service unavailable"),
            "Service unavailable. (error 503)."
        );
        match crate::adapters::limit_signal("omp", text, 1_000) {
            Some(crate::rate_gate::Signal::Timed { reset, .. }) => assert_eq!(reset, 1_041),
            other => panic!("expected a timed limit, got {other:?}"),
        }
        assert!(!crate::adapters::connection_failure(text));
    }

    #[test]
    fn a_refused_connection_reads_as_one_retryable_error() {
        // Recorded from Oh My Pi 19.4.11 (`retry.maxRetries: 1`) with nothing
        // listening on the provider's port: exit 1 after one retry.
        let r = request("omp");
        let events = feed(&r, include_str!("fixtures/omp-retry-refused.jsonl"));
        let errors: Vec<_> = events.iter().filter(|e| e.kind == "error").collect();
        assert_eq!(errors.len(), 1);
        let text = errors[0].text.as_deref().unwrap();
        assert!(text.starts_with("Couldn't connect to 127.0.0.1:18439 (connection refused)."));
        assert!(crate::adapters::connection_failure(text));
        let notices: Vec<_> = events
            .iter()
            .filter(|e| e.kind == "notice")
            .filter_map(|e| e.text.as_deref())
            .collect();
        assert_eq!(notices.len(), 2, "{notices:?}");
        assert!(notices[0].starts_with("Oh My Pi: Compaction cannot create headroom"));
        assert!(
            notices[1].starts_with("Oh My Pi is retrying (up to 1 more tries): Couldn't connect")
        );
        // Pi's wording (recorded from Pi 1.9.1), and the Ollama hint on its port.
        let pi = readable_error("Connection error.: connect ECONNREFUSED 127.0.0.1:18439");
        assert_eq!(
            pi,
            "Couldn't connect to 127.0.0.1:18439 (connection refused). Check that the model's server is running."
        );
        assert!(crate::adapters::connection_failure(&pi));
        assert!(
            readable_error("Connection error.: connect ECONNREFUSED ::1:11434")
                .ends_with("start it with `ollama serve` or open the Ollama app.")
        );
        assert!(readable_error("Couldn't connect to localhost:11434 (connection refused). Check that the server is running and reachable.")
            .contains("ollama serve"));
        // A run Oh My Pi stopped (`stopReason: aborted`) isn't an error.
        assert!(feed(&r, r#"{"type":"agent_end","messages":[{"role":"assistant","content":[],"stopReason":"aborted","errorMessage":"Previous OMP process exited before completing the turn."}],"isTerminal":true}"#).is_empty());
    }

    #[test]
    fn oh_my_pi_resumes_only_sessions_it_saved() {
        let root = std::env::temp_dir().join(format!("noai-omp-sessions-{}", std::process::id()));
        let folder = root.join("--tmp-project--");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(
            folder.join("2026-12-20T07-09-18-067Z_01a29248-8d73.jsonl"),
            "{}\n",
        )
        .unwrap();
        assert!(omp_session_saved(&root, "01a29248-8d73"));
        // PI_CODING_AGENT_SESSION_DIR keeps the files directly in the folder.
        std::fs::write(
            root.join("2026-12-21T12-54-54-781Z_01a298ab-543d.jsonl"),
            "{}\n",
        )
        .unwrap();
        assert!(omp_session_saved(&root, "01a298ab-543d"));
        // Stopped before the first message was saved: no file, so a fresh session.
        assert!(!omp_session_saved(&root, "01a29249-80e1"));
        // An unreadable folder keeps `--resume`.
        assert!(omp_session_saved(&root.join("missing"), "01a29249-80e1"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn oh_my_pi_subagents_fold_into_the_session_that_started_them() {
        // Recorded by Oh My Pi 19.4.11 with qwen3:0.6b-32k: one `task` call
        // spawned the background agent ApplicableTarsier (system prompt trimmed).
        let root = std::env::temp_dir().join(format!("noai-omp-subagents-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let project = root.join("--tmp-omp-sub-probe-proj--");
        let name = "2026-12-20T11-55-16-510Z_01a2934e-5e9e-7353-89b3-2c4c0c558e50";
        let parent = project.join(format!("{name}.jsonl"));
        let artifacts = project.join(name);
        let child = artifacts.join("ApplicableTarsier.jsonl");
        let nested = artifacts.join("ApplicableTarsier").join("Inner.jsonl");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&parent, include_str!("fixtures/omp-subagent-parent.jsonl")).unwrap();
        let child_text = include_str!("fixtures/omp-subagent-child.jsonl").replace(
            "\"PARENT_SESSION\"",
            &serde_json::to_string(&parent).unwrap(),
        );
        std::fs::write(&child, &child_text).unwrap();
        std::fs::write(&nested, "{}\n").unwrap();

        assert_eq!(OhMyPi.subagent_parent(&parent), None);
        assert_eq!(OhMyPi.subagent_parent(&child), Some(parent.clone()));
        // A subagent's own subagent belongs to the top-level session.
        assert_eq!(OhMyPi.subagent_parent(&nested), Some(parent.clone()));
        assert_eq!(OhMyPi.subagent_type(&child).as_deref(), Some("task"));
        assert_eq!(OhMyPi.subagent_type(&parent), None);

        // The parent's launch row is finished by the background job's result.
        let rows = crate::local_metrics::file_records(&parent, "omp").unwrap();
        let launch: Vec<_> = rows.iter().filter(|r| r["type"] == "subagent").collect();
        assert_eq!(launch.len(), 1);
        assert_eq!(launch[0]["subagentType"], "task");
        assert_eq!(launch[0]["status"], "completed");
        assert_eq!(launch[0]["durationMs"], 4401);
        assert_eq!(
            launch[0]["sessionId"],
            "01a2934e-5e9e-7353-89b3-2c4c0c558e50"
        );

        // The subagent's own work is tagged and counted in the parent session.
        let rows = crate::local_metrics::file_records(&child, "omp").unwrap();
        let used: Vec<_> = rows.iter().filter(|r| r["type"] == "usage").collect();
        assert!(!used.is_empty());
        for r in &rows {
            assert_eq!(r["subagent"], "task");
            assert_eq!(r["subagentId"], "ApplicableTarsier");
            assert_eq!(r["sessionId"], "01a2934e-5e9e-7353-89b3-2c4c0c558e50");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn session_ids_come_from_session_file_names() {
        assert_eq!(
            session_file_id("/s/p/2026-12-20T11-55-16-510Z_01a2934e-5e9e.jsonl"),
            Some("01a2934e-5e9e")
        );
        assert_eq!(session_file_id("/s/p/no-id.jsonl"), None);
        assert_eq!(session_file_id("/s/p/x_y.md"), None);
    }
}
