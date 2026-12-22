//! Mistral Vibe (`vibe`, by Mistral AI, France). Headless runs are
//! `vibe --output streaming -p` with the prompt on stdin: one JSON entry a
//! line, `{"type":"message","sessionId",…,"role","content":[…]}`. Assistant
//! content parts are `text`, `reasoning` (`content: [{type:"text",text}]`) and
//! `tool_call` (`name`, `arguments: {type:"json", value}`); tool messages carry
//! `name`, `outcome` ("success" / "failure") and content blocks. A chat
//! continues with `--resume <sessionId>`. Usage isn't in the stream.
//!
//! Without approval, a headless run refuses tool calls that would ask; the
//! default policy accepts edits, and `--auto-approve` approves everything.
//!
//! Checked against Vibe 3.2.2: an unauthenticated run's user entry (field
//! names and session ID) and its message model definitions; a signed-in turn
//! hasn't been run on this machine.

use super::{tool_call_text, BoxFuture, Harness, Permission};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::path::Path;

pub struct Vibe;

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edits allowed, asks refused",
        description: "Vibe may edit files (accept-edits). Other actions that would ask are refused, since a headless run can't ask.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing Vibe settings",
        description: "Use the default approval policy from ~/.vibe/config.toml.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Ask for everything (refused headless)",
        description: "Every action that needs approval is refused (approval policy “ask”), so Vibe mostly reads. Not a guarantee: tools Vibe treats as safe still run.",
    },
];

fn blocks_text(blocks: &Value) -> String {
    blocks
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn parse_vibe(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    if let Some(id) = value["sessionId"].as_str() {
        let mut event = RunEvent::new(request, "session", None);
        event.resume_id = Some(id.to_owned());
        events.push(event);
    }
    if value["type"] != "message" {
        if let Some(message) = value["error"]["message"]
            .as_str()
            .or(value["error"].as_str())
        {
            events.push(RunEvent::new(request, "error", Some(message.to_owned())));
        }
        return events;
    }
    match value["role"].as_str().unwrap_or("") {
        "assistant" => {
            for part in value["content"].as_array().into_iter().flatten() {
                match part["type"].as_str().unwrap_or("") {
                    "text" => {
                        if let Some(text) = part["text"].as_str().filter(|t| !t.trim().is_empty()) {
                            events.push(RunEvent::new(request, "text", Some(text.to_owned())));
                        }
                    }
                    "reasoning" => {
                        let text = blocks_text(&part["content"]);
                        if !text.trim().is_empty() {
                            events.push(RunEvent::new(request, "reasoning", Some(text)));
                        }
                    }
                    "tool_call" => {
                        let arguments = &part["arguments"];
                        let input = if arguments["value"].is_object() {
                            &arguments["value"]
                        } else {
                            arguments
                        };
                        events.push(RunEvent::new(
                            request,
                            "activity",
                            Some(tool_call_text(
                                part["name"].as_str().unwrap_or("Tool"),
                                input,
                            )),
                        ));
                    }
                    _ => {}
                }
            }
        }
        "tool" => {
            let text = blocks_text(&value["content"]);
            let kind = if value["outcome"] == "failure" {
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
        _ => {}
    }
    events
}

/// `active_model` and every `alias = "…"` under `[[models]]` in ~/.vibe/config.toml.
fn vibe_configured_models(config: &str) -> Vec<String> {
    let mut models = Vec::new();
    let mut in_models = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_models = line == "[[models]]";
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim().trim_matches('"').to_owned();
        match key.trim() {
            "active_model" if !in_models => models.insert(0, value),
            "alias" if in_models => models.push(value),
            _ => {}
        }
    }
    models.retain(|model| !model.is_empty());
    let mut seen = std::collections::HashSet::new();
    models.retain(|model| seen.insert(model.clone()));
    models
}

impl Harness for Vibe {
    fn id(&self) -> &'static str {
        "vibe"
    }
    fn price_prefixes(&self) -> &'static [&'static str] {
        &["mistral/", "codestral/"]
    }
    fn label(&self) -> &'static str {
        "Mistral Vibe"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn read_only_is_enforced(&self) -> bool {
        false
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Vibe tool call without asking (--auto-approve)."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mut args: Vec<String> = vec!["--output".into(), "streaming".into()];
        let permissions = request
            .permissions
            .unwrap_or_else(|| JobPermissions::for_harness(&request.harness));
        if request.dangerously_bypass_permissions {
            args.push("--auto-approve".into());
        } else {
            match permissions {
                JobPermissions::WorkspaceWrite => {
                    args.extend(["--approval-policy".into(), "accept-edits".into()])
                }
                JobPermissions::ReadOnly => args.extend(["--approval-policy".into(), "ask".into()]),
                _ => {}
            }
        }
        if let Some(resume_id) = &request.resume_id {
            args.extend(["--resume".into(), resume_id.clone()]);
        } else if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
            // --model only applies to new sessions.
            args.extend(["--model".into(), model.to_owned()]);
        }
        // Last and without text: the prompt comes on stdin.
        args.push("-p".into());
        args
    }
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_vibe(request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        // No command lists models; they come from ~/.vibe/config.toml.
        Box::pin(async { Vec::new() })
    }
    fn configured_models(&self, home: &Path) -> Vec<String> {
        let dir = std::env::var_os("VIBE_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| home.join(".vibe"));
        std::fs::read_to_string(dir.join("config.toml"))
            .map(|text| vibe_configured_models(&text))
            .unwrap_or_default()
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            crate::providers::unavailable(
                "vibe",
                "Mistral Vibe",
                "Vibe doesn't report plan limits to other programs.",
            )
        })
    }
    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Sign in",
                "Vibe uses your Mistral account or a MISTRAL_API_KEY, set up the first time you run it.",
                vec![
                    SetupStep::run("Start it in a terminal and follow the setup.", "vibe"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Install",
                "Mistral's installer puts vibe on your PATH.",
                vec![SetupStep::link("Check system requirements and install Mistral Vibe.", "https://github.com/mistralai/mistral-vibe#installation")],
            ),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "vibe".into(),
            model: Some("devstral".into()),
            project_path: "/p".into(),
            prompt: "hi".into(),
            resume_id: None,
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn args_end_with_a_bare_prompt_flag_and_resume_without_a_model() {
        let args = Vibe.args(&request());
        assert_eq!(args.last().unwrap(), "-p");
        assert!(args.windows(2).any(|pair| pair == ["--model", "devstral"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--approval-policy", "accept-edits"]));
        let mut resume = request();
        resume.resume_id = Some("52cd".into());
        let args = Vibe.args(&resume);
        assert!(args.windows(2).any(|pair| pair == ["--resume", "52cd"]));
        assert!(!args.contains(&"--model".to_owned()));
    }

    #[test]
    fn entries_become_run_events() {
        let r = request();
        // The user entry, as Vibe 3.2.2 wrote it: only the session is taken.
        let user = parse_vibe(
            &r,
            &json!({"id":"user-turn-1","sessionId":"52cd","type":"message","role":"user","content":[{"type":"text","text":"Say OK"}],"source":"turn_start"}),
        );
        assert_eq!(user.len(), 1);
        assert_eq!(user[0].resume_id.as_deref(), Some("52cd"));
        let reply = parse_vibe(
            &r,
            &json!({"sessionId":"52cd","type":"message","role":"assistant","content":[
            {"type":"reasoning","content":[{"type":"text","text":"Plan"}]},
            {"type":"text","text":"Done."},
            {"type":"tool_call","id":"t","name":"bash","arguments":{"type":"json","value":{"command":"ls"},"raw":"{}"}}]}),
        );
        assert_eq!(
            reply.iter().map(|e| e.kind).collect::<Vec<_>>(),
            ["session", "reasoning", "text", "activity"]
        );
        let tool = parse_vibe(
            &r,
            &json!({"sessionId":"52cd","type":"message","role":"tool","tool_call_id":"t","name":"bash","outcome":"failure","content":[{"type":"text","text":"no such file"}]}),
        );
        assert_eq!(
            (tool[1].kind, tool[1].text.as_deref()),
            ("tool_error", Some("no such file"))
        );
    }

    #[test]
    fn models_come_from_the_config() {
        let config = "active_model = \"devstral-2\"\n\n[[models]]\nname = \"devstral-2512\"\nprovider = \"mistral\"\nalias = \"devstral-2\"\n\n[[models]]\nname = \"mistral-medium\"\nalias = \"medium\"\n";
        assert_eq!(vibe_configured_models(config), ["devstral-2", "medium"]);
    }
}
