//! Grok Build (`grok`, by xAI). Headless runs are
//! `grok -p <prompt> --output-format streaming-json`: one JSON object a line,
//! `{"type":"text","data":…}` for reply text, `{"type":"thought","data":…}` for
//! reasoning, `{"type":"error","message":…}`, and a last
//! `{"type":"end","sessionId",…,"usage":{…}}` with the session to resume
//! (`-r <sessionId>`) and the tokens used. Other event types (tool calls,
//! compaction) aren't documented and are shown only when they carry text.
//!
//! The prompt is an argument (headless mode doesn't read stdin). Without
//! approval, a headless run refuses tools that would ask; `--yolo` approves all.
//!
//! Built from Grok Build's headless documentation; not yet run on this
//! machine (it needs an xAI sign-in or XAI_API_KEY).

use super::{BoxFuture, Harness, Permission};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::{json, Value};
use std::path::Path;

pub struct Grok;

const PERMISSIONS: &[Permission] = &[
    Permission {
        id: JobPermissions::ProviderDefault,
        label: "Existing Grok Build settings",
        description: "Use your Grok Build permission rules. Anything that would ask is refused, since a headless run can't ask.",
    },
    Permission {
        id: JobPermissions::ReadOnly,
        label: "Read only",
        description: "Shell commands and edits are denied (--disallowed-tools).",
    },
];

/// Grok's text deltas arrive as many small events; they're joined into one
/// text event per run of deltas by the parser state below.
fn parse_grok(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let text = |key: &str| {
        value[key]
            .as_str()
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
    };
    match value["type"].as_str().unwrap_or("") {
        "text" => text("data")
            .map(|t| vec![delta(request, "text", t)])
            .unwrap_or_default(),
        "thought" => text("data")
            .map(|t| vec![delta(request, "reasoning", t)])
            .unwrap_or_default(),
        "error" => vec![RunEvent::new(
            request,
            "error",
            Some(text("message").unwrap_or_else(|| "Grok Build reported an error".into())),
        )],
        "end" => {
            let mut events = Vec::new();
            if let Some(id) = value["sessionId"].as_str() {
                let mut event = RunEvent::new(request, "session", None);
                event.resume_id = Some(id.to_owned());
                events.push(event);
            }
            let usage = &value["usage"];
            if let (Some(fresh), Some(output)) = (
                usage["input_tokens"].as_u64(),
                usage["output_tokens"].as_u64(),
            ) {
                let cached = usage["cache_read_input_tokens"].as_u64().unwrap_or(0);
                let mut event = RunEvent::new(request, "usage", None);
                event.usage = Some(json!({
                    "kind": "tokens", "scope": "turn",
                    "inputTokens": fresh + cached, "outputTokens": output, "cacheReadTokens": cached,
                    "perModel": false, "resumed": request.resume_id.is_some(),
                }));
                // The model that did most of the work, when reported.
                event.model = value["modelUsage"].as_object().and_then(|models| {
                    models
                        .iter()
                        .max_by_key(|(_, m)| m["outputTokens"].as_u64().unwrap_or(0))
                        .map(|(name, _)| name.clone())
                });
                events.push(event);
            }
            if value["stopReason"]
                .as_str()
                .is_some_and(|reason| reason.eq_ignore_ascii_case("maxturns"))
            {
                events.push(RunEvent::new(
                    request,
                    "notice",
                    Some("Grok Build stopped at its turn limit.".into()),
                ));
            }
            events
        }
        other if other.contains("tool") => {
            // Not documented: show the tool's name when there is one.
            let name = value["name"]
                .as_str()
                .or(value["tool"].as_str())
                .or(value["toolName"].as_str());
            name.map(|name| vec![RunEvent::new(request, "activity", Some(name.to_owned()))])
                .unwrap_or_default()
        }
        _ => Vec::new(),
    }
}

/// A piece of streamed text. `delta` events are joined by the frontend.
fn delta(request: &RunRequest, kind: &'static str, text: String) -> RunEvent {
    RunEvent::new(request, kind, Some(text))
}

impl Harness for Grok {
    fn id(&self) -> &'static str {
        "grok"
    }
    fn price_prefixes(&self) -> &'static [&'static str] {
        &["xai/"]
    }
    fn label(&self) -> &'static str {
        "Grok Build"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ReadOnly
    }
    fn bypass_description(&self) -> &'static str {
        "Approve every Grok Build tool without asking (--yolo). Your deny rules still apply."
    }
    fn args(&self, request: &RunRequest) -> Vec<String> {
        let mut args: Vec<String> = ["--output-format", "streaming-json", "--no-auto-update"]
            .map(str::to_owned)
            .into();
        let permissions = request
            .permissions
            .unwrap_or(JobPermissions::ProviderDefault);
        if request.dangerously_bypass_permissions {
            args.push("--yolo".into());
        } else if permissions == JobPermissions::ReadOnly {
            args.extend([
                "--disallowed-tools".into(),
                "run_terminal_cmd,edit_file,write_file".into(),
            ]);
        }
        if let Some(resume_id) = &request.resume_id {
            args.extend(["-r".into(), resume_id.clone()]);
        }
        if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
            args.extend(["-m".into(), model.to_owned()]);
        }
        args.extend(["-p".into(), request.prompt.clone()]);
        args
    }
    fn stdin(&self, _request: &RunRequest, _prompt: &str) -> String {
        String::new()
    }
    fn streams_text_deltas(&self) -> bool {
        true
    }
    fn parse(&self, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
        parse_grok(request, value)
    }
    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        // Grok Build has no documented command that lists models.
        Box::pin(async { Vec::new() })
    }
    fn configured_models(&self, home: &Path) -> Vec<String> {
        // `model = "…"` in ~/.grok/config.toml (GROK_HOME to move it).
        let dir = std::env::var_os("GROK_HOME")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| home.join(".grok"));
        std::fs::read_to_string(dir.join("config.toml"))
            .ok()
            .and_then(|text| {
                text.lines().find_map(|line| {
                    let (key, value) = line.split_once('=')?;
                    (key.trim() == "model").then(|| value.trim().trim_matches('"').to_owned())
                })
            })
            .filter(|model| !model.is_empty())
            .into_iter()
            .collect()
    }
    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            crate::providers::unavailable(
                "grok",
                "Grok Build",
                "Grok Build doesn't report plan limits to other programs. Each run's tokens are counted from its own report.",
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
                "Grok Build signs in with your xAI account in the browser, or uses XAI_API_KEY (billed separately).",
                vec![
                    SetupStep::run("Start it in a terminal and follow the sign-in.", "grok"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Install",
                "xAI's installer puts grok on your PATH.",
                vec![SetupStep::link("Check system requirements and install Grok Build.", "https://x.ai/cli")],
            ),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> RunRequest {
        RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "grok".into(),
            model: Some("grok-build".into()),
            project_path: "/p".into(),
            prompt: "fix it".into(),
            resume_id: Some("s1".into()),
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn args_resume_choose_a_model_and_end_with_the_prompt() {
        let args = Grok.args(&request());
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--output-format", "streaming-json"]));
        assert!(args.windows(2).any(|pair| pair == ["-r", "s1"]));
        assert!(args.windows(2).any(|pair| pair == ["-m", "grok-build"]));
        assert_eq!(&args[args.len() - 2..], ["-p", "fix it"]);
        let mut bypass = request();
        bypass.dangerously_bypass_permissions = true;
        assert!(Grok.args(&bypass).contains(&"--yolo".to_owned()));
    }

    #[test]
    fn documented_events_become_run_events() {
        let r = request();
        assert_eq!(
            parse_grok(&r, &json!({"type":"text","data":"Here's"}))[0]
                .text
                .as_deref(),
            Some("Here's")
        );
        assert_eq!(
            parse_grok(&r, &json!({"type":"thought","data":"hmm"}))[0].kind,
            "reasoning"
        );
        assert_eq!(
            parse_grok(
                &r,
                &json!({"type":"error","message":"Couldn't start session: x"})
            )[0]
            .kind,
            "error"
        );
        let end = parse_grok(
            &r,
            &json!({"type":"end","stopReason":"EndTurn","sessionId":"abc","usage":{"input_tokens":100,"cache_read_input_tokens":400,"output_tokens":20},
            "modelUsage":{"grok-build":{"outputTokens":20}}}),
        );
        assert_eq!(end[0].resume_id.as_deref(), Some("abc"));
        let usage = end[1].usage.as_ref().unwrap();
        assert_eq!(
            (
                usage["inputTokens"].as_u64(),
                usage["cacheReadTokens"].as_u64()
            ),
            (Some(500), Some(400))
        );
        assert_eq!(end[1].model.as_deref(), Some("grok-build"));
        assert!(parse_grok(&r, &json!({"type":"auto_compact_start"})).is_empty());
    }
}
