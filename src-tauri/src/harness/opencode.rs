//! OpenCode (`opencode run --format json`).
//!
//! The prompt goes to stdin: `opencode run` reads piped stdin as the message
//! when no message argument is given. Every JSON line is
//! `{type, timestamp, sessionID, …}`: `text` (a finished reply part),
//! `tool_use` (a finished tool call), `step_start`, `step_finish` (tokens and
//! cost of one model call), `reasoning` (only with `--thinking`) and `error`.
//!
//! Headless runs reject any permission OpenCode would ask about, unless
//! `--auto` approves them. OpenCode keeps sessions in SQLite, which Noai
//! doesn't read, so there is no history import.

use super::{
    clip, token_event, tool_call_text, tool_output_text, BoxFuture, Harness, Permission, TokenKeys,
};
use crate::adapters::{find_binary, JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

pub struct OpenCode;

/// `step_finish` tokens, flattened by [`step_tokens`]. OpenCode's `input`
/// excludes cache reads and writes.
const TOKENS: TokenKeys = TokenKeys {
    input: "input",
    output: "output",
    cache_read: "cache_read",
    cache_write: "cache_write",
    input_includes_cache: true,
};

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing OpenCode settings",
        description: "Use your default OpenCode agent and its permission rules. OpenCode's built-in rules let it edit files and run shell commands without asking. Anything your rules set to ask is refused, since nobody is there to approve it.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "No file edits (plan agent)",
        description: "Use OpenCode's plan agent, which can't edit project files. It can still run shell commands unless your OpenCode rules deny them, so this is not a sandbox.",
    },
];

impl Harness for OpenCode {
    fn id(&self) -> &'static str {
        "opencode"
    }
    fn label(&self) -> &'static str {
        "OpenCode"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every OpenCode permission request that your rules don't deny outright (--auto)."
    }

    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mut args: Vec<String> = ["run", "--format", "json"].map(str::to_owned).into();
        if request.permissions == Some(JobPermissions::ReadOnly) {
            args.extend(["--agent".into(), "plan".into()]);
        }
        if request.dangerously_bypass_permissions {
            args.push("--auto".into());
        }
        if let Some(resume_id) = &request.resume_id {
            args.extend(["--session".into(), resume_id.clone()]);
        }
        if let Some(model) = &request.model {
            args.extend(["--model".into(), model.clone()]);
        }
        args
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_opencode(request, value)
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(opencode_models())
    }

    fn configured_models(&self, home: &Path) -> Vec<String> {
        let dir = std::env::var_os("XDG_CONFIG_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join("opencode");
        let mut models = Vec::new();
        for file in ["opencode.json", "opencode.jsonc"] {
            let Some(config) = std::fs::read_to_string(dir.join(file))
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            else {
                continue;
            };
            for key in ["model", "small_model"] {
                if let Some(model) = config[key].as_str() {
                    models.push(model.to_owned());
                }
            }
        }
        // `{env:…}` and `{file:…}` substitutions aren't model IDs.
        models.retain(|model| !model.trim().is_empty() && !model.contains('{'));
        models.dedup();
        models
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        let snapshot = crate::providers::unavailable(
            self.id(),
            self.label(),
            "OpenCode doesn't report account usage or limits.",
        );
        Box::pin(async move { snapshot })
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Check the account",
                "OpenCode signs in to model providers (OpenCode Zen, Anthropic, OpenAI, GitHub Copilot and others) one at a time.",
                vec![SetupStep::run("List the providers OpenCode has credentials for.", "opencode auth list")],
            ),
            AccountSection::new(
                "Change account",
                "Add or replace a provider's sign-in. Noai uses it from the next run.",
                vec![
                    SetupStep::run("Pick a provider and sign in or paste its API key.", "opencode auth login"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "OpenCode keeps its settings in ~/.config/opencode/opencode.json. Noai reads model and small_model from there. Models are written provider/model.",
                vec![
                    SetupStep::run("See every model your providers offer.", "opencode models"),
                    SetupStep::say("Set \"model\": \"provider/model\" in ~/.config/opencode/opencode.json to change the default."),
                ],
            ),
            AccountSection::new(
                "Use a local model (Ollama)",
                "OpenCode can run on a model on this computer without any sign-in. Add Ollama as an OpenAI-compatible provider in ~/.config/opencode/opencode.json, then pick it in Noai.",
                vec![
                    SetupStep::run("Download a model that can call tools.", "ollama pull qwen3:0.6b"),
                    SetupStep::say("Give it at least a 32K context: OpenCode's instructions alone fill Ollama's default 4K. Set Context length in the Ollama app, or start the server with OLLAMA_CONTEXT_LENGTH=32768."),
                    SetupStep::say("Add to opencode.json: \"provider\": {\"ollama\": {\"npm\": \"@ai-sdk/openai-compatible\", \"options\": {\"baseURL\": \"http://localhost:11434/v1\"}, \"models\": {\"MODEL\": {}}}}, with MODEL the name Ollama lists."),
                    SetupStep::say("Optionally set \"model\": \"ollama/MODEL\" to make it the default."),
                    SetupStep::run("Check that OpenCode lists it as ollama/MODEL.", "opencode models"),
                ],
            ),
            AccountSection::new(
                "Sign out",
                "Removes a provider's credentials from OpenCode. Jobs using that provider stop with a sign-in error.",
                vec![SetupStep::run("Pick the provider to sign out of.", "opencode auth logout")],
            ),
        ]
    }
}

fn parse_opencode(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let part = &value["part"];
    match value["type"].as_str().unwrap_or("") {
        "step_start" => {
            if let Some(id) = value["sessionID"].as_str() {
                let mut event = RunEvent::new(request, "session", None);
                event.resume_id = Some(id.to_owned());
                events.push(event);
            }
        }
        "text" => {
            if let Some(text) = part["text"].as_str().filter(|text| !text.trim().is_empty()) {
                events.push(RunEvent::new(request, "text", Some(text.to_owned())));
            }
        }
        "tool_use" => {
            let state = &part["state"];
            let name = part["tool"].as_str().unwrap_or("tool");
            events.push(RunEvent::new(
                request,
                "activity",
                Some(tool_call_text(name, &state["input"])),
            ));
            // A refused or failed call (the plan agent's blocked edits, a
            // missing file) says why in `state.error`.
            if state["status"] == "error" {
                let error = state["error"].as_str().unwrap_or("The tool failed.");
                events.push(RunEvent::new(
                    request,
                    "tool_error",
                    Some(clip(error, 1500)),
                ));
            } else if let Some(output) = tool_output_text(&state["output"]) {
                events.push(RunEvent::new(request, "tool_output", Some(output)));
            }
        }
        // OpenCode retries a failed model call by itself (about 90 seconds of
        // backoff before its final `error`). A transport failure (Ollama or
        // the provider unreachable) shows as reconnecting; any other retry,
        // such as a rate limit, as a notice, never as a connection problem.
        "retry" => {
            let error = &value["error"];
            let message = error["message"].as_str().unwrap_or("The model call failed");
            let attempt = value["attempt"].as_u64().unwrap_or(0);
            let transport = error["type"]
                .as_str()
                .is_some_and(|kind| kind.contains("transport"))
                || crate::adapters::connection_failure(message);
            events.push(if transport {
                RunEvent::new(
                    request,
                    "reconnecting",
                    Some(format!("Reconnecting... attempt {attempt} ({message})")),
                )
            } else {
                RunEvent::new(
                    request,
                    "notice",
                    Some(format!(
                        "OpenCode is retrying (attempt {attempt}): {message}"
                    )),
                )
            });
        }
        "step_finish" => {
            if let Some(mut event) = token_event(request, &step_tokens(part), &TOKENS, false, false)
            {
                event.model = request.model.clone();
                events.push(event);
            }
        }
        "error" => {
            let error = &value["error"];
            let message = error["data"]["message"]
                .as_str()
                .or(error["message"].as_str())
                .or(error["name"].as_str())
                .unwrap_or("OpenCode reported an error.");
            events.push(RunEvent::new(request, "error", Some(message.to_owned())));
        }
        _ => {}
    }
    events
}

/// One model call's tokens. Reasoning tokens count as output.
fn step_tokens(part: &Value) -> Value {
    let tokens = &part["tokens"];
    let count = |value: &Value| value.as_u64().unwrap_or(0);
    if !tokens["input"].is_u64() || !tokens["output"].is_u64() {
        return Value::Null;
    }
    json!({
        "input": count(&tokens["input"]),
        "output": count(&tokens["output"]) + count(&tokens["reasoning"]),
        "cache_read": count(&tokens["cache"]["read"]),
        "cache_write": count(&tokens["cache"]["write"]),
    })
}

/// The CLI's own list (`opencode models`, one `provider/model` per line).
async fn opencode_models() -> Vec<HarnessModel> {
    let Some(binary) = find_binary("opencode") else {
        return vec![];
    };
    let output = timeout(
        Duration::from_secs(20),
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
        .map(str::trim)
        .filter(|line| {
            line.contains('/') && !line.contains(char::is_whitespace) && !line.starts_with('/')
        })
        .map(|id| HarnessModel {
            id: id.into(),
            label: id.into(),
            source: "agent",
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
            harness: "opencode".into(),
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

    #[test]
    fn args_map_permissions_resume_and_model() {
        let mut r = request();
        assert_eq!(OpenCode.args(&r), ["run", "--format", "json"]);
        r.permissions = Some(JobPermissions::ReadOnly);
        r.resume_id = Some("ses_1".into());
        r.model = Some("anthropic/claude-sonnet-5-5".into());
        let args = OpenCode.args(&r);
        assert!(args.windows(2).any(|pair| pair == ["--agent", "plan"]));
        assert!(args.windows(2).any(|pair| pair == ["--session", "ses_1"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--model", "anthropic/claude-sonnet-5-5"]));
        assert!(!args.contains(&"--auto".to_owned()));
        r.dangerously_bypass_permissions = true;
        assert!(OpenCode.args(&r).contains(&"--auto".to_owned()));
    }

    #[test]
    fn json_events_become_run_events() {
        let r = request();
        let lines = [
            json!({"type":"step_start","timestamp":1,"sessionID":"ses_1","part":{"type":"step-start"}}),
            json!({"type":"tool_use","timestamp":2,"sessionID":"ses_1","part":{"type":"tool","tool":"read","state":{"status":"completed"}}}),
            json!({"type":"text","timestamp":3,"sessionID":"ses_1","part":{"type":"text","text":"Done.","time":{"start":1,"end":3}}}),
            json!({"type":"step_finish","timestamp":4,"sessionID":"ses_1","part":{"type":"step-finish","cost":0.01,"tokens":{"input":60,"output":5,"reasoning":2,"cache":{"read":40,"write":10}}}}),
            json!({"type":"error","timestamp":5,"sessionID":"ses_1","error":{"name":"APIError","data":{"message":"Rate limit exceeded"}}}),
        ];
        let events: Vec<RunEvent> = lines
            .iter()
            .flat_map(|line| OpenCode.parse(&r, line))
            .collect();
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(kinds, ["session", "activity", "text", "usage", "error"]);
        assert_eq!(events[0].resume_id.as_deref(), Some("ses_1"));
        assert_eq!(events[1].text.as_deref(), Some("read"));
        assert_eq!(events[2].text.as_deref(), Some("Done."));
        let usage = events[3].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 110);
        assert_eq!(usage["outputTokens"], 7);
        assert_eq!(usage["cacheReadTokens"], 40);
        assert_eq!(events[4].text.as_deref(), Some("Rate limit exceeded"));
    }

    #[test]
    fn real_output_from_a_local_ollama_model() {
        // Captured from OpenCode 2.5.1 (@opencode/cli) running qwen3:0.6b-32k on
        // Ollama: a read tool call, the plan agent refusing a write, a model
        // Ollama doesn't have, and a retry while Ollama was down.
        let r = request();
        let events: Vec<RunEvent> = include_str!("fixtures/opencode-ollama-qwen3.jsonl")
            .lines()
            .flat_map(|line| OpenCode.parse(&r, &serde_json::from_str(line).unwrap()))
            .collect();
        let find = |kind: &'static str| events.iter().filter(move |e| e.kind == kind);
        assert_eq!(find("session").count(), 3);
        assert_eq!(
            find("activity").next().unwrap().text.as_deref(),
            Some("read\nnote.txt")
        );
        assert!(find("tool_output")
            .next()
            .unwrap()
            .text
            .as_deref()
            .unwrap()
            .contains("secret word: mango"));
        assert!(find("text").any(|e| e.text.as_deref().unwrap().contains("mango")));
        let usage = find("usage").next().unwrap().usage.clone().unwrap();
        assert!(usage["inputTokens"].as_u64().unwrap() > 0);
        assert!(find("tool_error")
            .next()
            .unwrap()
            .text
            .as_deref()
            .unwrap()
            .contains("outside the Plan directory"));
        assert_eq!(
            find("error").next().unwrap().text.as_deref(),
            Some("Model unavailable: ollama/nope:1b")
        );
        let retry = find("reconnecting").next().unwrap().text.clone().unwrap();
        assert!(crate::adapters::is_reconnecting(&retry), "{retry}");
        assert!(crate::adapters::connection_failure(&retry), "{retry}");
    }

    #[test]
    fn a_retry_that_is_not_a_connection_problem_is_a_notice() {
        let line = json!({"type":"retry","attempt":2,"error":{"type":"provider.rate-limit","message":"Rate limit exceeded"}});
        let events = OpenCode.parse(&request(), &line);
        assert_eq!(events[0].kind, "notice");
        assert!(events[0]
            .text
            .as_deref()
            .unwrap()
            .contains("Rate limit exceeded"));
    }

    #[test]
    fn step_without_tokens_reports_nothing() {
        let line = json!({"type":"step_finish","sessionID":"s","part":{"type":"step-finish"}});
        assert!(OpenCode.parse(&request(), &line).is_empty());
    }

    #[test]
    fn model_list_keeps_only_model_ids() {
        let models =
            models_from_list("opencode/big-pickle\n\nanthropic/claude-x\nWARN something / else\n");
        let ids: Vec<_> = models.iter().map(|model| model.id.as_str()).collect();
        assert_eq!(ids, ["opencode/big-pickle", "anthropic/claude-x"]);
    }
}
