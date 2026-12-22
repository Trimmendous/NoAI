//! Qwen Code (`qwen -p "" --output-format stream-json`).
//!
//! Qwen Code is a fork of Gemini CLI: it reads the prompt from piped stdin
//! when `-p` is empty, and takes `--approval-mode plan|default|auto-edit|yolo`,
//! `--resume <session>` and `--model`. Its `stream-json` output copies Claude
//! Code's (`system` init with `session_id`, `assistant` / `user` messages with
//! content blocks, a final `result` with `usage`), so lines go through the
//! same parser as Claude's.
//!
//! Checked with Qwen Code 0.30.3 on a local Ollama model (qwen3:0.6b-32k):
//! reply, resume, tool steps, tokens, plan mode and errors. Transcripts aren't
//! imported (no Sessions or metrics history), and there is no model list
//! command, so the models offered are those in ~/.qwen/settings.json
//! (`model.name` and every `modelProviders` entry) and `OPENAI_MODEL`.

use super::{claude::parse_claude, BoxFuture, Harness, Permission};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::path::Path;

pub struct Qwen;

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edit files, no commands",
        description: "Read and edit files in the project (Qwen Code's auto-edit mode). Shell commands and other tools that need approval are unavailable, since nobody is there to approve them. This is not an operating-system sandbox.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Read and search files without changing them (Qwen Code's plan mode).",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing CLI settings",
        description: "Use the rules in Qwen Code's settings. Anything they don't allow outright is unavailable, since nobody is there to approve it.",
    },
];

impl Harness for Qwen {
    fn id(&self) -> &'static str {
        "qwen"
    }
    fn price_prefixes(&self) -> &'static [&'static str] {
        &["dashscope/"]
    }
    fn label(&self) -> &'static str {
        "Qwen Code"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Qwen Code tool call without asking (--approval-mode yolo)."
    }

    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mode = if request.dangerously_bypass_permissions {
            "yolo"
        } else {
            match request.permissions {
                Some(JobPermissions::ReadOnly) => "plan",
                Some(JobPermissions::WorkspaceWrite) => "auto-edit",
                _ => "default",
            }
        };
        let mut args: Vec<String> = [
            "-p",
            "",
            "--output-format",
            "stream-json",
            "--approval-mode",
            mode,
        ]
        .map(str::to_owned)
        .into();
        if let Some(resume_id) = &request.resume_id {
            args.extend(["--resume".into(), resume_id.clone()]);
        }
        if let Some(model) = &request.model {
            args.extend(["--model".into(), model.clone()]);
        }
        args
    }

    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_qwen(request, value)
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        // Qwen Code has no command that lists models; configured ones come from `configured_models`.
        Box::pin(async { Vec::new() })
    }

    fn configured_models(&self, home: &Path) -> Vec<String> {
        let settings = std::fs::read_to_string(home.join(".qwen").join("settings.json"))
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        let env = std::env::var("OPENAI_MODEL").ok();
        qwen_configured_models(settings.as_ref(), env.as_deref())
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        let snapshot = crate::providers::unavailable(
            self.id(),
            self.label(),
            "Qwen Code doesn't report account usage or limits to other programs.",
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
                "Qwen Code signs in with a Qwen account (a Plus or Pro subscription) or uses an API key for an OpenAI-compatible provider, which can be a local Ollama with no account.",
                vec![
                    SetupStep::run("Start Qwen Code in a terminal.", "qwen"),
                    SetupStep::say("Type /auth to see and change how it signs in."),
                ],
            ),
            AccountSection::new(
                "Change account",
                "Pick Qwen OAuth, or set an OpenAI-compatible key and endpoint. Noai uses it from the next run.",
                vec![
                    SetupStep::say("In qwen, type /auth and choose a sign-in method."),
                    SetupStep::say("Or set OPENAI_API_KEY, OPENAI_BASE_URL and OPENAI_MODEL in your user environment."),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Use a local model (Ollama)",
                "Runs on a model on this computer, with no sign-in. Headless runs can't use the browser sign-in anyway.",
                vec![
                    SetupStep::run("Download a model that can call tools, and give it at least a 32K context (Context length in the Ollama app, or OLLAMA_CONTEXT_LENGTH=32768).", "ollama pull qwen3:0.6b"),
                    SetupStep::say("In ~/.qwen/settings.json add \"modelProviders\": {\"openai\": [{\"id\": \"MODEL\", \"baseUrl\": \"http://localhost:11434/v1\", \"envKey\": \"OLLAMA_API_KEY\"}]}, \"env\": {\"OLLAMA_API_KEY\": \"ollama\"} (any placeholder key works), \"security\": {\"auth\": {\"selectedType\": \"openai\"}} and \"model\": {\"name\": \"MODEL\"}."),
                    SetupStep::say("Come back here and press Check again: the model appears in Noai's list. A model that isn't in modelProviders is replaced by model.name."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Qwen Code keeps its settings in ~/.qwen/settings.json. Noai offers model.name, the models under modelProviders and OPENAI_MODEL.",
                vec![SetupStep::say("Set the model under \"model\" in ~/.qwen/settings.json, or pick one with /model in qwen.")],
            ),
            AccountSection::new(
                "Sign out",
                "Switching sign-in method in /auth replaces the old one. Jobs using Qwen Code stop with a sign-in error until it's set up again.",
                vec![SetupStep::say("In qwen, type /auth and choose another method, or remove the key from your user environment.")],
            ),
        ]
    }
}

/// Claude-style lines, plus what Qwen Code 0.30 does differently (seen with
/// qwen3 on Ollama):
/// - Most tools sit behind a `tool_call` bridge (`{name, arguments}`), so a
///   step is shown as the tool it calls.
/// - A failed model call (Ollama down) is also sent as reply text
///   "[API Error: …]"; the run's error carries it instead, from `result`.
/// - A `--model` that isn't in its settings is silently replaced by the
///   configured one, which `system/init` names.
fn parse_qwen(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let bridged = value["message"]["content"]
        .as_array()
        .is_some_and(|blocks| {
            blocks
                .iter()
                .any(|block| block["type"] == "tool_use" && block["name"] == "tool_call")
        });
    let mut events = if bridged {
        let mut value = value.clone();
        for block in value["message"]["content"]
            .as_array_mut()
            .into_iter()
            .flatten()
        {
            if block["type"] != "tool_use" || block["name"] != "tool_call" {
                continue;
            }
            if let Some(name) = block["input"]["name"].as_str().map(str::to_owned) {
                let arguments = block["input"]["arguments"].clone();
                block["name"] = Value::String(name);
                block["input"] = if arguments.is_object() {
                    arguments
                } else {
                    Value::Object(Default::default())
                };
            }
        }
        parse_claude(request, &value)
    } else {
        parse_claude(request, value)
    };
    if value["type"] == "assistant" {
        events.retain(|event| {
            !(event.kind == "text"
                && event
                    .text
                    .as_deref()
                    .is_some_and(|text| text.trim_start().starts_with("[API Error:")))
        });
    }
    if value["type"] == "system" && value["subtype"] == "init" {
        if let (Some(asked), Some(used)) = (request.model.as_deref(), value["model"].as_str()) {
            if asked != used {
                events.push(RunEvent::new(
                    request,
                    "notice",
                    Some(format!(
                        "Qwen Code has no model {asked} in its settings, so it used {used}. Add it under modelProviders in ~/.qwen/settings.json."
                    )),
                ));
            }
        }
    }
    events
}

/// `model.name` (or an older plain `model` string) from settings, then `OPENAI_MODEL`.
fn qwen_configured_models(settings: Option<&Value>, env: Option<&str>) -> Vec<String> {
    let mut models = Vec::new();
    if let Some(settings) = settings {
        let model = &settings["model"];
        if let Some(name) = model["name"].as_str().or(model.as_str()) {
            models.push(name.trim().to_owned());
        }
        // Every model of every provider set up in settings (e.g. Ollama's).
        for providers in settings["modelProviders"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.values())
        {
            for entry in providers.as_array().into_iter().flatten() {
                if let Some(id) = entry["id"].as_str() {
                    let id = id.trim().to_owned();
                    if !models.contains(&id) {
                        models.push(id);
                    }
                }
            }
        }
    }
    if let Some(name) = env {
        models.push(name.trim().to_owned());
    }
    models.retain(|model| !model.is_empty());
    models.dedup();
    models
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "qwen".into(),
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

    fn mode(r: &RunRequest) -> String {
        let args = Qwen.args(r);
        let at = args
            .iter()
            .position(|arg| arg == "--approval-mode")
            .unwrap();
        args[at + 1].clone()
    }

    #[test]
    fn args_map_permissions_resume_and_model() {
        let mut r = request();
        assert_eq!(
            &Qwen.args(&r)[..4],
            ["-p", "", "--output-format", "stream-json"]
        );
        assert_eq!(mode(&r), "default");
        r.permissions = Some(JobPermissions::ReadOnly);
        assert_eq!(mode(&r), "plan");
        r.permissions = Some(JobPermissions::WorkspaceWrite);
        assert_eq!(mode(&r), "auto-edit");
        r.dangerously_bypass_permissions = true;
        assert_eq!(mode(&r), "yolo");
        r.resume_id = Some("s1".into());
        r.model = Some("qwen3-coder-plus".into());
        let args = Qwen.args(&r);
        assert!(args.windows(2).any(|pair| pair == ["--resume", "s1"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--model", "qwen3-coder-plus"]));
    }

    #[test]
    fn claude_style_stream_json_becomes_run_events() {
        let r = request();
        let lines = [
            json!({"type":"system","subtype":"init","session_id":"s1","model":"qwen3-coder-plus"}),
            json!({"type":"assistant","session_id":"s1","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","name":"read_file","input":{"path":"a.rs"}}]}}),
            json!({"type":"user","session_id":"s1","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"fn main() {}"}]}}),
        ];
        let kinds: Vec<_> = lines
            .iter()
            .flat_map(|line| Qwen.parse(&r, line))
            .map(|event| event.kind)
            .collect();
        assert!(kinds.contains(&"session"));
        assert!(kinds.contains(&"text"));
        assert!(kinds.contains(&"activity"));
        assert!(kinds.contains(&"tool_output"));
    }

    #[test]
    fn configured_models_read_settings_and_env() {
        let nested = json!({"model":{"name":"qwen3-coder-plus"}});
        assert_eq!(
            qwen_configured_models(Some(&nested), Some("qwen-max")),
            ["qwen3-coder-plus", "qwen-max"]
        );
        let flat = json!({"model":"qwen3-coder-flash"});
        assert_eq!(
            qwen_configured_models(Some(&flat), None),
            ["qwen3-coder-flash"]
        );
        assert!(qwen_configured_models(None, Some("  ")).is_empty());
    }
}
