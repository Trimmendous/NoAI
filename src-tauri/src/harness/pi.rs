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
//! that would need one, unless `--approval-mode` or `--yolo` allows it.
//!
//! Verified against Pi 1.9.0's documentation and an unauthenticated run (the
//! session header); a signed-in turn hasn't been checked on this machine.

use super::{token_event, tool_call_text, BoxFuture, Harness, Permission, TokenKeys};
use crate::adapters::{find_binary, JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::process::Stdio;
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
        description: "Oh My Pi may edit files (--approval-mode write). Anything else that would need your approval is refused, since a headless run can't ask.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing Oh My Pi settings",
        description: "Use the approval mode from your Oh My Pi settings. Actions that would ask are refused in a headless run.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Only reading tools (read, grep, find, ls).",
    },
];

const READ_TOOLS: &str = "read,grep,find,ls";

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
            if message["stopReason"] == "error" {
                let text = message["errorMessage"]
                    .as_str()
                    .unwrap_or("The model returned an error")
                    .to_owned();
                events.push(RunEvent::new(request, "error", Some(text)));
            }
            for event in &mut events {
                if event.kind != "session" {
                    event.model = model.clone();
                }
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
        "auto_retry_end" if value["success"] == false => {
            let text = value["finalError"]
                .as_str()
                .unwrap_or("The model kept failing")
                .to_owned();
            events.push(RunEvent::new(request, "error", Some(text)));
        }
        _ => {}
    }
    events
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
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async { no_usage("pi", "Pi") })
    }
    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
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
        "Approve every Oh My Pi action without asking (--yolo)."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        pi_args(request, true)
    }
    fn stdin(&self, _request: &RunRequest, _prompt: &str) -> String {
        String::new()
    }
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_pi(request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(list_models("omp"))
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async { no_usage("omp", "Oh My Pi") })
    }
    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
    fn account_guide(&self) -> Vec<AccountSection> {
        account_guide("omp")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        let failed = parse_pi(
            &r,
            &json!({"type":"message_end","message":{"role":"assistant","content":[],"usage":{"input":0,"output":0},"stopReason":"error","errorMessage":"401 invalid key"}}),
        );
        assert_eq!(
            failed.last().unwrap().text.as_deref(),
            Some("401 invalid key")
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
}
