//! GitHub Copilot CLI (`copilot --output-format json`).
//!
//! The prompt goes to stdin: with piped input and no `-p`, Copilot runs one
//! prompt headless and exits (`-p` would make it ignore stdin). Every JSONL
//! line is a session event `{type, data, id, timestamp}`, the schema of
//! GitHub's Copilot SDK (`session.start`, `assistant.message`,
//! `assistant.usage`, `tool.execution_start`, `session.error`…), and the run
//! ends with `{type: "result", sessionId, exitCode, usage}`.
//!
//! Headless runs deny any tool request no rule approves.

use super::{token_event, BoxFuture, Harness, Permission, TokenKeys};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::path::Path;

pub struct Copilot;

/// `assistant.usage` data. `inputTokens` already includes cache reads and
/// writes, and `outputTokens` includes reasoning.
const TOKENS: TokenKeys = TokenKeys {
    input: "inputTokens",
    output: "outputTokens",
    cache_read: "cacheReadTokens",
    cache_write: "cacheWriteTokens",
    input_includes_cache: false,
};

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::AutoReview,
        label: "Automatic review",
        description: "Copilot's assisted-approval judge reviews each tool request and approves the ones it finds safe. The judge is probabilistic, not a security boundary.",
    },
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edit files, no commands",
        description: "Read and edit files. Shell commands Copilot recognizes as read-only still run; any other command is refused, since nobody is there to approve it. This is not an operating-system sandbox.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Read and search files. File edits, shell commands and memory writes are refused.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing CLI settings",
        description: "Use the approvals you saved in Copilot CLI. Anything they don't allow is refused, since nobody is there to approve it.",
    },
];

impl Harness for Copilot {
    fn id(&self) -> &'static str {
        "copilot"
    }
    fn label(&self) -> &'static str {
        "GitHub Copilot"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Allow every Copilot tool, path and URL without asking (--allow-all)."
    }

    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mut args: Vec<String> = ["--output-format", "json", "--no-ask-user"]
            .map(str::to_owned)
            .into();
        if request.dangerously_bypass_permissions {
            args.push("--allow-all".into());
        } else {
            match request.permissions {
                Some(JobPermissions::AutoReview) => args.push("--assisted-approval".into()),
                Some(JobPermissions::WorkspaceWrite) => args.push("--allow-tool=write".into()),
                Some(JobPermissions::ReadOnly) => args.extend(
                    [
                        "--deny-tool=write",
                        "--deny-tool=shell",
                        "--deny-tool=memory",
                    ]
                    .map(str::to_owned),
                ),
                _ => {}
            }
        }
        // `--resume` takes an optional value, so it must be joined with `=`.
        if let Some(resume_id) = &request.resume_id {
            args.push(format!("--resume={resume_id}"));
        }
        if let Some(model) = &request.model {
            args.push(format!("--model={model}"));
        }
        args
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_copilot(request, value)
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(super::copilot_usage::models())
    }

    fn configured_models(&self, home: &Path) -> Vec<String> {
        let settings = super::config_dir(home, "COPILOT_HOME", ".copilot").join("settings.json");
        let mut models = Vec::new();
        if let Some(model) = std::fs::read_to_string(settings)
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|settings| settings["model"].as_str().map(str::to_owned))
        {
            models.push(model);
        }
        if let Ok(model) = std::env::var("COPILOT_MODEL") {
            models.push(model);
        }
        models.retain(|model| !model.trim().is_empty());
        models.dedup();
        models
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(super::copilot_usage::usage())
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(super::copilot_usage::identity())
    }

    fn usage_sources(&self) -> Vec<SetupStep> {
        vec![
            SetupStep::run(
                "Noai asks the Copilot CLI’s own server (session.quota.get, what /usage shows). The CLI doesn’t say which GitHub address it uses.",
                "copilot --headless --no-auto-update --stdio",
            ),
            SetupStep::link("Compare them on your GitHub Copilot page.", "https://github.com/settings/copilot"),
        ]
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Check the account",
                "Copilot CLI signs in with a GitHub account that has a Copilot plan.",
                vec![
                    SetupStep::run("Start Copilot CLI and type /usage to see your plan and its limits.", "copilot"),
                    SetupStep::say("A COPILOT_GITHUB_TOKEN, GH_TOKEN or GITHUB_TOKEN in your environment takes precedence over the saved sign-in."),
                ],
            ),
            AccountSection::new(
                "Change account",
                "Sign Copilot CLI in to another GitHub account. Noai uses it from the next run.",
                vec![
                    SetupStep::run("Sign in. Your browser opens.", "copilot login"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Copilot CLI keeps its settings in ~/.copilot/settings.json (or $COPILOT_HOME). Noai reads model from there, and COPILOT_MODEL.",
                vec![
                    SetupStep::run("Start Copilot CLI and type /model to see and pick models.", "copilot"),
                    SetupStep::run("Show every setting.", "copilot config --list"),
                ],
            ),
            AccountSection::new(
                "Sign out",
                "Copilot jobs stop with a sign-in error until you sign in again.",
                vec![
                    SetupStep::run("Start Copilot CLI and type /logout.", "copilot"),
                    SetupStep::say("Using a token? Also remove COPILOT_GITHUB_TOKEN, GH_TOKEN or GITHUB_TOKEN from your user environment."),
                ],
            ),
        ]
    }
}

fn parse_copilot(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let data = &value["data"];
    // Subagents report through their parent's tool call; show only the main reply.
    let subagent = data["parentToolCallId"].is_string();
    let session = |id: Option<&str>| {
        id.map(|id| {
            let mut event = RunEvent::new(request, "session", None);
            event.resume_id = Some(id.to_owned());
            event
        })
    };
    match value["type"].as_str().unwrap_or("") {
        "session.start" | "session.resume" => {
            events.extend(session(data["sessionId"].as_str()));
        }
        "assistant.message" if !subagent => {
            if let Some(text) = data["content"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
            {
                events.push(RunEvent::new(request, "text", Some(text.to_owned())));
            }
        }
        "tool.execution_start" if !subagent => {
            events.push(RunEvent::new(
                request,
                "activity",
                data["toolName"].as_str().map(str::to_owned),
            ));
        }
        "assistant.usage" => {
            if let Some(mut event) = token_event(request, data, &TOKENS, false, true) {
                event.model = data["model"].as_str().map(str::to_owned);
                events.push(event);
            }
        }
        "session.error" => {
            let message = data["message"]
                .as_str()
                .unwrap_or("Copilot CLI reported an error.");
            events.push(RunEvent::new(request, "error", Some(message.to_owned())));
        }
        "result" => {
            events.extend(session(value["sessionId"].as_str()));
        }
        _ => {}
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "copilot".into(),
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
        assert_eq!(
            Copilot.args(&r),
            ["--output-format", "json", "--no-ask-user"]
        );
        r.permissions = Some(JobPermissions::AutoReview);
        assert!(Copilot.args(&r).contains(&"--assisted-approval".to_owned()));
        r.permissions = Some(JobPermissions::WorkspaceWrite);
        assert!(Copilot.args(&r).contains(&"--allow-tool=write".to_owned()));
        r.permissions = Some(JobPermissions::ReadOnly);
        let args = Copilot.args(&r);
        assert!(args.contains(&"--deny-tool=shell".to_owned()));
        assert!(args.contains(&"--deny-tool=write".to_owned()));
        r.dangerously_bypass_permissions = true;
        r.resume_id = Some("abc".into());
        r.model = Some("gpt-x".into());
        let args = Copilot.args(&r);
        assert!(args.contains(&"--allow-all".to_owned()));
        assert!(!args.iter().any(|arg| arg.starts_with("--deny-tool")));
        assert!(args.contains(&"--resume=abc".to_owned()));
        assert!(args.contains(&"--model=gpt-x".to_owned()));
        assert!(!args.contains(&"-p".to_owned()));
    }

    #[test]
    fn session_events_become_run_events() {
        let r = request();
        let lines = [
            json!({"type":"session.start","id":"1","timestamp":"t","data":{"sessionId":"s1","copilotVersion":"1","producer":"copilot-agent","startTime":"t","version":1}}),
            json!({"type":"tool.execution_start","id":"2","data":{"toolCallId":"t1","toolName":"view"}}),
            json!({"type":"tool.execution_start","id":"3","data":{"toolCallId":"t2","toolName":"grep","parentToolCallId":"t0"}}),
            json!({"type":"assistant.message","id":"4","data":{"messageId":"m0","content":"sub","parentToolCallId":"t0"}}),
            json!({"type":"assistant.message","id":"5","data":{"messageId":"m1","content":"All done."}}),
            json!({"type":"assistant.usage","id":"6","data":{"model":"claude-x","inputTokens":100,"outputTokens":5,"cacheReadTokens":40}}),
            json!({"type":"session.error","id":"7","data":{"errorType":"rate_limit","message":"You've hit your session rate limit."}}),
            json!({"type":"result","sessionId":"s1","exitCode":1,"usage":{"premiumRequests":1}}),
        ];
        let events: Vec<RunEvent> = lines
            .iter()
            .flat_map(|line| Copilot.parse(&r, line))
            .collect();
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(
            kinds,
            ["session", "activity", "text", "usage", "error", "session"]
        );
        assert_eq!(events[0].resume_id.as_deref(), Some("s1"));
        assert_eq!(events[1].text.as_deref(), Some("view"));
        assert_eq!(events[2].text.as_deref(), Some("All done."));
        let usage = events[3].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 100);
        assert_eq!(usage["cacheReadTokens"], 40);
        assert_eq!(events[3].model.as_deref(), Some("claude-x"));
        assert_eq!(events[5].resume_id.as_deref(), Some("s1"));
    }
}
