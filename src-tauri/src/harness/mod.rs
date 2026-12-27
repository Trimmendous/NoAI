//! Every agent CLI Noai can drive, behind one interface.
//!
//! To add an agent, write a module implementing [`Harness`] and list it in
//! [`ALL`]. Nothing outside this folder names a specific CLI: the engine,
//! scheduler, usage view, history import, digest and UI all read from here.

mod acp;
mod antigravity;
mod antigravity_history;
mod bedrock;
mod claude;
mod codebuddy;
mod codex;
mod codex_app;
pub mod commands;
mod copilot;
mod copilot_usage;
mod gemini;
mod gemini_usage;
mod grok;
mod kimi;
mod kimi_code;
mod ollama;
mod opencode;
mod pi;
mod plugin_agent;
mod qwen;
pub(crate) mod releases;
mod vibe;

use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::local_metrics::FileState;
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
};

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// A permission mode a job may use with this agent.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Permission {
    pub id: JobPermissions,
    pub label: &'static str,
    pub description: &'static str,
}

/// A folder of the agent's own session transcripts (`.jsonl`).
pub struct HistoryRoot {
    pub path: PathBuf,
    pub archived: bool,
}

/// Session facts an agent records in its transcript lines.
#[derive(Default)]
pub struct SessionMeta {
    pub session_id: Option<String>,
    /// The agent's own name for the session, when it keeps one.
    pub title: Option<String>,
    pub project_path: Option<String>,
    pub model: Option<String>,
}

/// One readable transcript entry.
pub struct SessionMessage {
    pub role: String,
    pub text: String,
    pub activities: Vec<Value>,
}

/// Token counts of one model call. `input` excludes cache reads and writes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tokens {
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
}

impl Tokens {
    pub fn total(&self) -> u64 {
        self.input + self.cache_read + self.cache_write + self.output
    }
    /// Field-wise maximum: transcripts can repeat one call with growing counts.
    pub fn max(self, other: Tokens) -> Tokens {
        Tokens {
            input: self.input.max(other.input),
            cache_read: self.cache_read.max(other.cache_read),
            cache_write: self.cache_write.max(other.cache_write),
            output: self.output.max(other.output),
        }
    }
    pub fn add(self, other: Tokens) -> Tokens {
        Tokens {
            input: self.input + other.input,
            cache_read: self.cache_read + other.cache_read,
            cache_write: self.cache_write + other.cache_write,
            output: self.output + other.output,
        }
    }
}

/// Token use and context fill read from one transcript file.
#[derive(Default)]
pub struct SessionUsage {
    /// Calls keyed by the agent's own call id, so repeated lines count once.
    pub calls: HashMap<String, Tokens>,
    /// Tokens in the context window after the latest main-thread call.
    pub context_used: Option<u64>,
    pub context_window: Option<u64>,
    /// Times the agent compacted (summarised) the conversation to free context.
    pub compactions: u32,
}

impl SessionUsage {
    pub fn tokens(&self) -> Tokens {
        self.calls
            .values()
            .fold(Tokens::default(), |sum, call| sum.add(*call))
    }
}

pub trait Harness: Send + Sync {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    fn uses_local_server(&self) -> bool {
        false
    }
    /// Whether the session a run reports exists before the agent's first reply.
    /// When it doesn't, a run that failed to connect is retried without it.
    fn saves_session_before_reply(&self) -> bool {
        true
    }
    /// Command looked up on PATH, in common install folders and via the login shell.
    fn executable(&self) -> &'static str {
        self.id()
    }
    /// The program started for a run when it isn't `executable()` itself,
    /// such as an HTTP client for an agent served locally. Found the same way;
    /// `executable()` must still be installed.
    fn runner(&self) -> Option<&'static str> {
        None
    }

    /// Modes a job may choose, the default first.
    fn permissions(&self) -> &'static [Permission];
    /// The most restrictive headless mode, used by read-only jobs like the digest.
    fn read_only(&self) -> JobPermissions;
    /// Whether `read_only()` really stops the agent changing files. Agents
    /// that can't run restricted (their headless mode approves everything)
    /// can't write the digest.
    fn read_only_is_enforced(&self) -> bool {
        true
    }
    fn unattended_auto_approves(&self) -> bool {
        false
    }
    fn bypass_description(&self) -> &'static str;

    /// CLI arguments for a headless run; the prompt is written to stdin.
    fn args(&self, request: &RunRequest) -> Vec<String>;
    /// What is written to the CLI's stdin for this prompt. Most CLIs read the
    /// prompt as plain text; some want it wrapped in their own input format.
    fn stdin(&self, _request: &RunRequest, prompt: &str) -> String {
        prompt.to_owned()
    }
    /// Whether `text` events are small streamed pieces rather than whole
    /// paragraphs; the engine joins them into paragraphs.
    fn streams_text_deltas(&self) -> bool {
        false
    }
    /// Whether chats can run this agent so it asks before acting (`RunRequest::interactive`).
    /// Such runs keep stdin open; `respond`, `turn_finished` and `approval_reply`
    /// drive the conversation.
    fn approvals(&self) -> bool {
        false
    }
    /// Lines to write to stdin after this output line in an interactive run
    /// (protocol handshakes, refusing requests Noai can't serve).
    fn respond(&self, _request: &RunRequest, _value: &Value) -> Vec<String> {
        Vec::new()
    }
    /// Whether this output line ends an interactive run's turn: stdin is then
    /// closed so the CLI exits.
    fn turn_finished(&self, _request: &RunRequest, _value: &Value) -> bool {
        false
    }
    /// The stdin line answering an `approval` event with one of its options.
    fn approval_reply(
        &self,
        _request: &RunRequest,
        _request_id: &Value,
        _option_id: &str,
    ) -> Option<String> {
        None
    }
    /// Normalizes one JSON line of the CLI's output.
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent>;
    /// For CLIs that print plain text: handles a raw output line instead of
    /// JSON parsing. `None` (the default) means "parse it as JSON".
    fn parse_text(&self, _request: &RunRequest, _line: &str) -> Option<Vec<RunEvent>> {
        None
    }
    /// When the limit named in this agent's own error message resets, for
    /// messages the shared parser can't read (wording or fixed reset times
    /// only this provider uses). `None` falls back to the shared parser.
    fn limit_reset(&self, _message: &str, _now: u64) -> Option<u64> {
        None
    }
    /// Whether the provider explicitly attributes this quota failure to the selected model.
    fn quota_on_model(&self, message: &str, _model: &str) -> bool {
        message.to_ascii_lowercase().contains("quota on this model")
    }
    /// Whether "try again at 3:23 PM" (host local time) reset messages are trusted.
    fn local_clock_resets(&self) -> bool {
        false
    }

    /// How to ask the CLI for its own slash commands (built-in, custom and
    /// skills), for the chat composer's `/` menu. `None`: it can't say.
    /// Never a hardcoded list: see `commands.rs`.
    fn command_probe(&self) -> Option<commands::Probe> {
        None
    }

    /// Prefixes this agent's model names take in the LiteLLM price list
    /// (`xai/` for `grok-4`), for cost estimates. See `pricing.rs`.
    fn price_prefixes(&self) -> &'static [&'static str] {
        &[]
    }

    /// Its models run on this computer, so they cost nothing.
    fn models_run_locally(&self) -> bool {
        false
    }
    /// Models the CLI itself reports. Never a hardcoded list.
    fn models(&self) -> BoxFuture<Vec<HarnessModel>>;
    /// Model IDs the user configured for this CLI (settings files, env vars),
    /// including custom or proxied ones the CLI doesn't list.
    /// A plain-English warning for a stderr line the user should act on even
    /// when the run succeeds, such as settings the CLI ignored.
    fn stderr_notice(&self, _request: &RunRequest, _line: &str) -> Option<String> {
        None
    }
    fn configured_models(&self, _home: &Path) -> Vec<String> {
        Vec::new()
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot>;
    /// Stable signed-in account identity, never a credential.
    fn identity(&self) -> BoxFuture<Option<String>>;
    /// How to check, change, configure and sign out of this agent's account,
    /// shown when the account is clicked. Steps only; Noai never runs them.
    fn account_guide(&self) -> Vec<AccountSection>;
    /// Where `usage` gets its numbers: the exact command or address Noai asks
    /// (`SetupStep::run`, shown with Copy) and the provider's own usage page
    /// (`SetupStep::link`). Only list what the code really uses. Empty: this
    /// agent reports no usage.
    fn usage_sources(&self) -> Vec<SetupStep> {
        Vec::new()
    }
    /// Latest reset of an exhausted usage window, when the CLI reports one.
    fn exhausted_reset(&self, _now: u64) -> BoxFuture<Option<u64>> {
        Box::pin(async { None })
    }
    /// The usage windows that limit a job on `model`, for agents whose `usage`
    /// reports several providers' windows at once (a full Anthropic limit says
    /// nothing about a job on Ollama). `None`, the default: every window
    /// `usage` reports limits this agent's jobs.
    fn job_usage(&self, _model: Option<String>) -> Option<BoxFuture<ProviderUsageSnapshot>> {
        None
    }

    fn history_roots(&self, _home: &Path) -> Vec<HistoryRoot> {
        Vec::new()
    }
    /// For CLIs that don't keep `.jsonl` transcripts: brings Noai's own
    /// read-only copy in `history_roots` up to date. Blocking; called before
    /// the Sessions tab and the metrics importer read history.
    fn sync_history(&self, _home: &Path) {}
    fn session_meta(&self, _line: &Value) -> SessionMeta {
        SessionMeta::default()
    }
    fn session_message(&self, _line: &Value) -> Option<SessionMessage> {
        None
    }
    /// Adds usage, tool and outcome rows from one transcript line to the metrics state.
    fn metrics_line(&self, _line: &Value, _state: &mut FileState) {}
    /// Adds one transcript line's token use and context fill to a session total.
    fn session_usage(&self, _line: &Value, _usage: &mut SessionUsage) {}
    /// Whether `session_usage` counts context compactions, so a session with
    /// none shows 0 rather than "Not reported".
    fn counts_compactions(&self) -> bool {
        false
    }
    /// Fetches what `session_usage` needs from the CLI before transcripts are
    /// read, such as each model's context window. Runs once per process at most.
    fn prepare_history(&self) -> BoxFuture<()> {
        Box::pin(async {})
    }
    /// The parent session's transcript when `path` is a subagent's transcript.
    fn subagent_parent(&self, _path: &Path) -> Option<PathBuf> {
        None
    }
    /// The subagent's type ("Explore", "web-fetch"…) when `path` is a subagent's
    /// transcript. Agents that mark subagents inside the transcript instead set
    /// `FileState::subagent` from `metrics_line`.
    fn subagent_type(&self, path: &Path) -> Option<String> {
        self.subagent_parent(path).map(|_| "subagent".into())
    }
}

static BUILT_IN: &[&dyn Harness] = &[
    &codex::Codex,
    &claude::Claude,
    &gemini::Gemini,
    &copilot::Copilot,
    &opencode::OpenCode,
    &antigravity::Antigravity,
    &ollama::Ollama,
    &qwen::Qwen,
    &kimi::Kimi,
    &bedrock::Bedrock,
    &grok::Grok,
    &pi::Pi,
    &pi::OhMyPi,
    &codebuddy::CodeBuddy,
    &vibe::Vibe,
];

/// Agents added by enabled plugins. Each reload leaks the few small agent
/// descriptions it replaces, which only happens when plugins are switched.
static PLUGIN_AGENTS: std::sync::RwLock<Vec<&'static dyn Harness>> =
    std::sync::RwLock::new(Vec::new());
static PLUGINS_LOADED: std::sync::Once = std::sync::Once::new();

/// Re-reads plugin agents after plugins are turned on or off.
pub fn reload_plugins() {
    let agents: Vec<&'static dyn Harness> = crate::plugins::agents()
        .into_iter()
        .filter(|spec| !BUILT_IN.iter().any(|harness| harness.id() == spec.id))
        .map(|spec| {
            &*Box::leak(Box::new(plugin_agent::PluginAgent::new(spec))) as &'static dyn Harness
        })
        .collect();
    *PLUGIN_AGENTS.write().unwrap() = agents;
}

/// Lets every agent refresh history it copies from elsewhere (see `Harness::sync_history`).
pub fn sync_history(home: &Path) {
    for agent in all() {
        agent.sync_history(home);
    }
}

/// Lets every agent fetch what reading its history needs (see `Harness::prepare_history`).
pub async fn prepare_history() {
    for agent in all() {
        agent.prepare_history().await;
    }
}

pub fn all() -> Vec<&'static dyn Harness> {
    PLUGINS_LOADED.call_once(reload_plugins);
    BUILT_IN
        .iter()
        .copied()
        .chain(PLUGIN_AGENTS.read().unwrap().iter().copied())
        .collect()
}

pub fn get(id: &str) -> Option<&'static dyn Harness> {
    all().into_iter().find(|harness| harness.id() == id)
}

pub fn require(id: &str) -> Result<&'static dyn Harness, String> {
    get(id).ok_or_else(|| format!("Unsupported harness: {id}"))
}

/// One button of an approval question: the CLI's own option ID, what it says,
/// and its ACP-style kind (`allow_once`, `allow_always`, `reject_once`…).
pub struct ApprovalOption<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub kind: &'a str,
}

/// An `approval` event: the agent waits until you pick one of `options`.
/// `request_id` is the CLI's own ID for the question, echoed back unchanged.
pub fn approval_event(
    request: &RunRequest,
    request_id: Value,
    title: &str,
    detail: &str,
    options: &[ApprovalOption],
) -> RunEvent {
    let mut event = RunEvent::new(request, "approval", Some(title.to_owned()));
    event.approval = Some(serde_json::json!({
        "requestId": request_id,
        "title": title,
        "detail": detail.chars().take(8000).collect::<String>(),
        "options": options.iter().map(|option| serde_json::json!({"id": option.id, "label": option.label, "kind": option.kind})).collect::<Vec<_>>(),
    }));
    event
}

/// Field names of one CLI's token counters.
pub struct TokenKeys {
    pub input: &'static str,
    pub output: &'static str,
    pub cache_read: &'static str,
    pub cache_write: &'static str,
    /// Report input as fresh + cached + cache-written tokens.
    pub input_includes_cache: bool,
}

pub fn token_event(
    request: &RunRequest,
    counts: &Value,
    keys: &TokenKeys,
    cumulative: bool,
    per_model: bool,
) -> Option<RunEvent> {
    let input = counts.get(keys.input)?.as_u64()?;
    let output = counts.get(keys.output)?.as_u64()?;
    let cached = counts
        .get(keys.cache_read)
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let written = counts
        .get(keys.cache_write)
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let input = if keys.input_includes_cache {
        input.saturating_add(cached).saturating_add(written)
    } else {
        input
    };
    let mut event = RunEvent::new(request, "usage", None);
    event.usage = Some(json!({
        "kind": "tokens",
        "inputTokens": input,
        "outputTokens": output,
        "cacheReadTokens": cached,
        "cacheWriteTokens": written,
        "scope": if cumulative { "session" } else { "turn" },
        "perModel": per_model,
        "resumed": request.resume_id.is_some(),
    }));
    Some(event)
}

/// Readable text of a transcript content value (string or content blocks).
pub fn content_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.into();
    }
    value
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|block| {
                    block["text"].as_str().map(str::to_owned).or_else(|| {
                        match block["type"].as_str() {
                            Some("tool_use") => Some(format!(
                                "{}\n{}",
                                block["name"].as_str().unwrap_or("Tool"),
                                block["input"]
                            )),
                            Some("tool_result") => Some(content_text(&block["content"])),
                            _ => None,
                        }
                    })
                })
                .collect::<Vec<_>>()
                .join("\n\n")
        })
        .unwrap_or_default()
}

/// Saved tool text is kept short: every run event is rewritten into one journal file.
const TOOL_INPUT_CHARS: usize = 2000;
const TOOL_OUTPUT_CHARS: usize = 1500;

/// Keeps the start and the end of long text, since a command's last lines
/// (test results, errors) matter as much as its first.
pub fn clip(text: &str, max: usize) -> String {
    let text = text.trim_end();
    let count = text.chars().count();
    if count <= max {
        return text.to_owned();
    }
    let head: String = text.chars().take(max * 2 / 3).collect();
    let tail: String = text.chars().skip(count - max / 3).collect();
    format!(
        "{head}\n… {} characters left out …\n{tail}",
        count - head.chars().count() - tail.chars().count()
    )
}

/// A tool call for a run's saved conversation: the tool's name on the first
/// line, then what it was given (the command, file, pattern or address).
pub fn tool_call_text(name: &str, input: &Value) -> String {
    let main = [
        "command",
        "file_path",
        "path",
        "pattern",
        "url",
        "query",
        "description",
        "prompt",
    ]
    .iter()
    .find_map(|key| {
        input[*key]
            .as_str()
            .filter(|value| !value.trim().is_empty())
    });
    let detail = match main {
        Some(value) => value.to_owned(),
        None if input.as_object().is_some_and(|map| !map.is_empty()) => input.to_string(),
        None => String::new(),
    };
    if detail.is_empty() {
        name.to_owned()
    } else {
        format!("{name}\n{}", clip(&detail, TOOL_INPUT_CHARS))
    }
}

/// A tool's result, clipped; `None` when it returned nothing.
pub fn tool_output_text(content: &Value) -> Option<String> {
    let text = content_text(content);
    (!text.trim().is_empty()).then(|| clip(&text, TOOL_OUTPUT_CHARS))
}

/// An agent's config folder: `$<ENV>` when set, else `~/<fallback>`.
pub fn config_dir(home: &Path, env: &str, fallback: &str) -> PathBuf {
    std::env::var_os(env)
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(fallback))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_ids_are_unique_and_every_agent_is_complete() {
        let mut ids: Vec<_> = all().iter().map(|harness| harness.id()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all().len());
        for harness in all() {
            assert!(!harness.label().is_empty());
            assert!(!harness.permissions().is_empty(), "{}", harness.id());
            let guide = harness.account_guide();
            assert!(!guide.is_empty(), "{}", harness.id());
            assert!(
                guide.iter().all(|section| !section.steps.is_empty()),
                "{}",
                harness.id()
            );
            assert!(harness
                .permissions()
                .iter()
                .any(|mode| mode.id == harness.read_only()));
            assert_eq!(
                get(harness.id()).map(|found| found.id()),
                Some(harness.id())
            );
        }
        assert!(get("not-an-agent").is_none());
    }
}
