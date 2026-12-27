//! Kimi CLI by Moonshot AI (`kimi --print --output-format stream-json`).
//!
//! Print mode is Kimi's non-interactive mode: the prompt is read from piped
//! stdin, and it can't stop to ask for approval, so it approves tool calls
//! itself. Noai therefore offers one mode and never uses Kimi for read-only
//! work like the digest (`read_only_is_enforced` is false).
//!
//! Output lines are chat messages: `{"role":"assistant","content":…,
//! "tool_calls":[{"function":{"name","arguments"}}]}` and
//! `{"role":"tool","content":…}`. `content` is a string or a list of parts
//! (`{"type":"text","text"}`, `{"type":"think","think"}`). Lines that aren't
//! JSON are shown as text rather than dropped.
//!
//! Not yet verified against an installed CLI: token usage isn't reported,
//! and a session ID is only picked up if a line carries one
//! (`session_id`/`sessionId`), so a chat continues only when Kimi says which
//! session it used. Transcripts aren't imported.

use super::{tool_call_text, BoxFuture, Harness, Permission};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::path::Path;

pub struct Kimi;

const PERMISSIONS: &[Permission] = &[Permission {
    id: JobPermissions::ProviderDefault,
    label: "Kimi print mode (approves its own actions)",
    description: "Kimi CLI's non-interactive mode can't stop to ask, so it can edit files and run shell commands in the project without approval.",
}];

impl Harness for Kimi {
    fn id(&self) -> &'static str {
        "kimi"
    }
    fn price_prefixes(&self) -> &'static [&'static str] {
        &["moonshot/"]
    }
    fn label(&self) -> &'static str {
        "Kimi"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ProviderDefault
    }
    fn read_only_is_enforced(&self) -> bool {
        false
    }
    fn unattended_auto_approves(&self) -> bool {
        true
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Kimi CLI action without asking (--yolo). Print mode already does this."
    }

    fn args(&self, request: &RunRequest) -> Vec<String> {
        // Kimi Code (the newer CLI) takes the prompt as an argument.
        if super::kimi_code::home().is_some() {
            return super::kimi_code::args(request);
        }
        legacy_args(request)
    }

    fn stdin(&self, _request: &RunRequest, prompt: &str) -> String {
        if super::kimi_code::home().is_some() {
            String::new()
        } else {
            prompt.to_owned()
        }
    }

    fn stderr_notice(&self, request: &RunRequest, line: &str) -> Option<String> {
        // Kimi Code says only "Prompt turn ended with reason: failed"; its log says why.
        if !line.contains("Prompt turn ended with reason") {
            return None;
        }
        let home = super::kimi_code::home()?;
        super::kimi_code::failure_reason(&home, &request.project_path)
            .map(|reason| format!("Kimi Code: {reason}"))
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_kimi(request, value)
    }

    fn parse_text(&self, request: &RunRequest, line: &str) -> Option<Vec<RunEvent>> {
        // JSON lines go to `parse`; anything else Kimi prints is kept as text.
        let trimmed = line.trim();
        if trimmed.starts_with('{') || trimmed.is_empty() {
            return None;
        }
        Some(vec![RunEvent::new(
            request,
            "text",
            Some(trimmed.to_owned()),
        )])
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        // Kimi Code lists its models (with names) in config.toml; the older CLI
        // has no list, and its configured models come from `configured_models`.
        Box::pin(async {
            super::kimi_code::home()
                .map(|home| super::kimi_code::models(&home))
                .unwrap_or_default()
        })
    }

    fn configured_models(&self, home: &Path) -> Vec<String> {
        let config = std::fs::read_to_string(home.join(".kimi").join("config.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        config
            .as_ref()
            .map(kimi_configured_models)
            .unwrap_or_default()
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        if super::kimi_code::home().is_some() {
            return Box::pin(super::kimi_code::usage("kimi", "Kimi"));
        }
        let snapshot = crate::providers::unavailable(
            self.id(),
            self.label(),
            "Kimi CLI doesn't report account usage or limits to other programs.",
        );
        Box::pin(async move { snapshot })
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(super::kimi_code::identity())
    }

    fn usage_sources(&self) -> Vec<SetupStep> {
        if super::kimi_code::home().is_some() {
            super::kimi_code::usage_sources()
        } else {
            vec![]
        }
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        if super::kimi_code::home().is_some() {
            return vec![
                AccountSection::new(
                    "Sign in",
                    "Kimi Code signs in with your Kimi account. Kimi Code needs a paid Kimi plan; the Free plan can sign in but not run.",
                    vec![
                        SetupStep::run("Sign in (or switch account) in a terminal.", "kimi login"),
                        SetupStep::say("Come back here and press Check again."),
                    ],
                ),
                AccountSection::new(
                    "Plans",
                    "See which plans include Kimi Code.",
                    vec![SetupStep::say("Visit kimi.com/code to compare plans.")],
                ),
                AccountSection::new(
                    "Configure",
                    "Kimi Code keeps its settings in ~/.kimi-code. Noai offers the models in ~/.kimi-code/config.toml.",
                    vec![SetupStep::run("Check the configuration.", "kimi doctor")],
                ),
            ];
        }
        vec![
            AccountSection::new(
                "Check the account",
                "Kimi CLI uses a Moonshot AI (Kimi) platform API key that you set up inside the CLI.",
                vec![
                    SetupStep::run("Start Kimi CLI in a terminal.", "kimi"),
                    SetupStep::say("Type /setup to see or change the platform and API key."),
                ],
            ),
            AccountSection::new(
                "Change account",
                "Enter a different platform or API key. Noai uses it from the next run.",
                vec![
                    SetupStep::say("In kimi, type /setup and follow the prompts."),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Kimi CLI keeps its settings in ~/.kimi. Noai offers the models listed in ~/.kimi/config.json.",
                vec![SetupStep::say("Run /setup in kimi to choose the default model.")],
            ),
            AccountSection::new(
                "Sign out",
                "Removing the key stops Kimi runs with a sign-in error until it's set up again.",
                vec![SetupStep::say("Run /setup in kimi and replace the key, or remove it from ~/.kimi/config.json.")],
            ),
        ]
    }
}

/// The older Kimi CLI: print mode, prompt on stdin.
fn legacy_args(request: &RunRequest) -> Vec<String> {
    let mut args: Vec<String> = ["--print", "--output-format", "stream-json"]
        .map(str::to_owned)
        .into();
    if request.dangerously_bypass_permissions {
        args.push("--yolo".into());
    }
    if let Some(resume_id) = &request.resume_id {
        args.extend(["--session".into(), resume_id.clone()]);
    }
    if let Some(model) = &request.model {
        args.extend(["--model".into(), model.clone()]);
    }
    args
}

/// `default_model`, then the names under `models`, from ~/.kimi/config.json.
fn kimi_configured_models(config: &Value) -> Vec<String> {
    let mut models: Vec<String> = config["default_model"]
        .as_str()
        .map(str::to_owned)
        .into_iter()
        .collect();
    if let Some(listed) = config["models"].as_object() {
        models.extend(listed.keys().cloned());
    }
    models.retain(|model| !model.trim().is_empty());
    models.dedup();
    models
}

/// The text and thinking in a message's `content` (a string or a list of parts).
fn content_parts(content: &Value) -> (Vec<String>, Vec<String>) {
    let (mut text, mut thinking) = (Vec::new(), Vec::new());
    if let Some(plain) = content.as_str() {
        text.push(plain.to_owned());
    }
    for part in content.as_array().into_iter().flatten() {
        match part["type"].as_str().unwrap_or("") {
            "text" => text.extend(part["text"].as_str().map(str::to_owned)),
            "think" | "thinking" => thinking.extend(
                part["think"]
                    .as_str()
                    .or(part["thinking"].as_str())
                    .map(str::to_owned),
            ),
            _ => {}
        }
    }
    let keep = |items: Vec<String>| {
        items
            .into_iter()
            .filter(|item| !item.trim().is_empty())
            .collect()
    };
    (keep(text), keep(thinking))
}

fn parse_kimi(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    if let Some(id) = value["session_id"].as_str().or(value["sessionId"].as_str()) {
        let mut event = RunEvent::new(request, "session", None);
        event.resume_id = Some(id.to_owned());
        events.push(event);
    }
    match value["role"].as_str().unwrap_or("") {
        "assistant" => {
            let (text, thinking) = content_parts(&value["content"]);
            for item in thinking {
                events.push(RunEvent::new(request, "reasoning", Some(item)));
            }
            for item in text {
                events.push(RunEvent::new(request, "text", Some(item)));
            }
            for call in value["tool_calls"].as_array().into_iter().flatten() {
                let function = &call["function"];
                let name = function["name"].as_str().unwrap_or("Tool");
                // Arguments arrive as a JSON string; show them parsed when they are.
                let input = function["arguments"]
                    .as_str()
                    .and_then(|text| serde_json::from_str::<Value>(text).ok())
                    .unwrap_or_else(|| function["arguments"].clone());
                events.push(RunEvent::new(
                    request,
                    "activity",
                    Some(tool_call_text(name, &input)),
                ));
            }
        }
        "tool" => {
            let (text, _) = content_parts(&value["content"]);
            if !text.is_empty() {
                events.push(RunEvent::new(request, "tool_output", Some(text.join("\n"))));
            }
        }
        _ => {
            if let Some(message) = value["error"]["message"]
                .as_str()
                .or(value["error"].as_str())
            {
                events.push(RunEvent::new(request, "error", Some(message.to_owned())));
            }
        }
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
            harness: "kimi".into(),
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
    fn args_use_print_mode_with_resume_and_model() {
        let mut r = request();
        assert_eq!(
            legacy_args(&r),
            ["--print", "--output-format", "stream-json"]
        );
        r.resume_id = Some("s1".into());
        r.model = Some("kimi-k2".into());
        r.dangerously_bypass_permissions = true;
        let args = legacy_args(&r);
        assert!(args.contains(&"--yolo".to_owned()));
        assert!(args.windows(2).any(|pair| pair == ["--session", "s1"]));
        assert!(args.windows(2).any(|pair| pair == ["--model", "kimi-k2"]));
    }

    #[test]
    fn messages_become_run_events() {
        let r = request();
        let lines = [
            json!({"role":"assistant","content":[{"type":"think","think":"Plan it."},{"type":"text","text":"Reading."}],"tool_calls":[{"id":"t1","type":"function","function":{"name":"ReadFile","arguments":"{\"path\":\"a.rs\"}"}}]}),
            json!({"role":"tool","tool_call_id":"t1","content":"fn main() {}"}),
            json!({"role":"assistant","content":"Done."}),
            json!({"error":{"message":"Invalid API key"}}),
        ];
        let events: Vec<RunEvent> = lines.iter().flat_map(|line| Kimi.parse(&r, line)).collect();
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(
            kinds,
            [
                "reasoning",
                "text",
                "activity",
                "tool_output",
                "text",
                "error"
            ]
        );
        assert!(events[2].text.as_deref().unwrap().starts_with("ReadFile"));
        assert_eq!(events[4].text.as_deref(), Some("Done."));
    }

    #[test]
    fn plain_lines_are_kept_as_text_and_json_goes_to_parse() {
        let r = request();
        assert!(Kimi.parse_text(&r, "{\"role\":\"assistant\"}").is_none());
        assert_eq!(Kimi.parse_text(&r, "Hello").unwrap()[0].kind, "text");
        assert!(!Kimi.read_only_is_enforced());
    }

    #[test]
    fn configured_models_read_default_and_list() {
        let config = json!({"default_model":"kimi-k2","models":{"kimi-k2":{},"kimi-latest":{}}});
        assert_eq!(kimi_configured_models(&config), ["kimi-k2", "kimi-latest"]);
    }
}
