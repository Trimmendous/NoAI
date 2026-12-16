//! CodeBuddy Code (`codebuddy`, by Tencent). Its headless mode
//! (`codebuddy -p --output-format stream-json`, prompt on stdin) writes Claude
//! Code's stream-json: a `system`/`init` line with `session_id`, `assistant` and
//! `user` messages, and a final `result` (with `is_error` and `errors`). So the
//! Claude Code parser reads it. A chat continues with `--resume <session_id>`.
//!
//! Checked against CodeBuddy Code 2.191.0 (an unauthenticated run gives the
//! init line, an assistant message and an error result); a signed-in turn
//! hasn't been run on this machine.

use super::{claude::parse_claude, BoxFuture, Harness, Permission};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::Value;
use std::path::Path;

pub struct CodeBuddy;

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::WorkspaceWrite,
        label: "Edits allowed, asks refused",
        description: "CodeBuddy may edit files (--permission-mode acceptEdits). Commands that would ask are refused, since a headless run can't ask.",
    },
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing CodeBuddy settings",
        description: "Use your CodeBuddy permission settings. Anything that would ask is refused in a headless run.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Plan mode: CodeBuddy reads and plans but doesn't change files (--permission-mode plan).",
    },
];

impl Harness for CodeBuddy {
    fn id(&self) -> &'static str {
        "codebuddy"
    }
    fn label(&self) -> &'static str {
        "CodeBuddy"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Skip CodeBuddy's permission prompts (-y). Its most dangerous commands can still be refused."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mut args: Vec<String> = ["-p", "--output-format", "stream-json"]
            .map(str::to_owned)
            .into();
        let permissions = request
            .permissions
            .unwrap_or_else(|| JobPermissions::for_harness(&request.harness));
        if request.dangerously_bypass_permissions {
            args.push("-y".into());
        } else {
            match permissions {
                JobPermissions::WorkspaceWrite => {
                    args.extend(["--permission-mode".into(), "acceptEdits".into()])
                }
                JobPermissions::ReadOnly => {
                    args.extend(["--permission-mode".into(), "plan".into()])
                }
                _ => {}
            }
        }
        if let Some(resume_id) = &request.resume_id {
            args.extend(["--resume".into(), resume_id.clone()]);
        }
        if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
            args.extend(["--model".into(), model.to_owned()]);
        }
        args
    }
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_claude(request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        // No command lists models; configured ones come from settings.
        Box::pin(async { Vec::new() })
    }
    fn configured_models(&self, home: &Path) -> Vec<String> {
        // Custom models in ~/.codebuddy/models.json, and CODEBUDDY_MODEL.
        let mut models: Vec<String> =
            std::fs::read_to_string(home.join(".codebuddy").join("models.json"))
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .map(|config| {
                    let list = config["models"]
                        .as_array()
                        .cloned()
                        .or_else(|| config.as_array().cloned())
                        .unwrap_or_default();
                    list.iter()
                        .filter_map(|model| {
                            model["id"]
                                .as_str()
                                .or(model["name"].as_str())
                                .or(model.as_str())
                                .map(str::to_owned)
                        })
                        .collect()
                })
                .unwrap_or_default();
        if let Ok(model) = std::env::var("CODEBUDDY_MODEL") {
            models.push(model);
        }
        models.retain(|model| !model.trim().is_empty());
        models.dedup();
        models
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            crate::providers::unavailable(
                "codebuddy",
                "CodeBuddy",
                "CodeBuddy doesn't report plan limits to other programs. Each run's tokens are counted from its own report.",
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
                "CodeBuddy signs in with your CodeBuddy (Tencent) account, or uses CODEBUDDY_API_KEY.",
                vec![
                    SetupStep::run("Start it in a terminal and type /login.", "codebuddy"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Install",
                "CodeBuddy Code is an npm package (Node 18.20 or later).",
                vec![SetupStep::run("Install it.", "npm install -g @tencent-ai/codebuddy-code")],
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
            harness: "codebuddy".into(),
            model: Some("sonnet".into()),
            project_path: "/p".into(),
            prompt: "hi".into(),
            resume_id: Some("s1".into()),
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn args_use_stream_json_resume_and_permission_modes() {
        let args = CodeBuddy.args(&request());
        assert_eq!(&args[..3], ["-p", "--output-format", "stream-json"]);
        assert!(args.windows(2).any(|pair| pair == ["--resume", "s1"]));
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--permission-mode", "acceptEdits"]));
        let mut bypass = request();
        bypass.dangerously_bypass_permissions = true;
        assert!(CodeBuddy.args(&bypass).contains(&"-y".to_owned()));
    }

    #[test]
    fn its_stream_reads_like_claude_code() {
        // Captured from CodeBuddy Code 2.191.0 (signed out).
        let r = request();
        let init = CodeBuddy.parse(
            &r,
            &json!({"type":"system","subtype":"init","session_id":"01a2","model":"default-model"}),
        );
        assert!(init
            .iter()
            .any(|e| e.kind == "session" && e.resume_id.as_deref() == Some("01a2")));
        let result = CodeBuddy.parse(&r, &json!({"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"01a2","errors":["Authentication required. Please use /login command to sign in to your account"]}));
        assert_eq!(result.last().unwrap().kind, "error");
        assert!(result
            .last()
            .unwrap()
            .text
            .as_deref()
            .unwrap()
            .contains("/login"));
    }
}
