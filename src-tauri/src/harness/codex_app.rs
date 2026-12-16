//! Codex `app-server` driver for interactive chats: JSON-RPC (without the
//! `jsonrpc` field) over the CLI's stdin/stdout, which is what Codex's own
//! IDE clients use, and the only Codex mode that asks before acting.
//!
//! One run is one turn: `initialize` (1, then the `initialized`
//! notification) → `thread/start` or `thread/resume` (2; a failed resume
//! starts a new thread, 5) → `turn/start` (3). The `turn/completed`
//! notification ends the turn and stdin is closed so the server exits.
//!
//! Output comes as `item/started` / `item/completed` notifications (agent
//! messages, reasoning, shell commands, file changes, MCP tool calls) and
//! `thread/tokenUsage/updated`. Approval requests
//! (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
//! and the older `execCommandApproval` / `applyPatchApproval`) become approval
//! questions answered with `{decision}`.
//!
//! Not yet verified against an installed Codex: written from the app-server
//! protocol documentation. Check method names and payloads with a real
//! `codex app-server` before relying on it.

use super::{approval_event, token_event, tool_call_text, ApprovalOption, TokenKeys};
use crate::adapters::{JobPermissions, RunEvent, RunRequest};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Mutex};

const INITIALIZE: u64 = 1;
const THREAD: u64 = 2;
const TURN: u64 = 3;
const NEW_AFTER_FAILED_RESUME: u64 = 5;

/// Cumulative thread totals: `inputTokens` already includes `cachedInputTokens`.
const TOKENS: TokenKeys = TokenKeys {
    input: "inputTokens",
    output: "outputTokens",
    cache_read: "cachedInputTokens",
    cache_write: "cacheWriteTokens",
    input_includes_cache: false,
};

const APPROVALS: &[&str] = &[
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "execCommandApproval",
    "applyPatchApproval",
];

#[derive(Default)]
struct Turn {
    prompt: String,
    cwd: String,
    model: Option<String>,
    sandbox: &'static str,
    resume: Option<String>,
    thread: Option<String>,
    resume_failed: bool,
    /// What each started item is, for approval questions about it.
    items: BTreeMap<String, String>,
    usage: Option<Value>,
}

static TURNS: Mutex<BTreeMap<String, Turn>> = Mutex::new(BTreeMap::new());

fn turns() -> std::sync::MutexGuard<'static, BTreeMap<String, Turn>> {
    TURNS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn call(id: u64, method: &str, params: Value) -> String {
    json!({"id": id, "method": method, "params": params}).to_string()
}

/// `codex app-server`.
pub fn args() -> Vec<String> {
    vec!["app-server".into()]
}

/// The first line on stdin: `initialize`. Remembers the turn for the rest.
pub fn start(request: &RunRequest, prompt: &str) -> String {
    let sandbox = if request.permissions == Some(JobPermissions::ReadOnly) {
        "read-only"
    } else {
        "workspace-write"
    };
    turns().insert(
        request.run_id.clone(),
        Turn {
            prompt: prompt.to_owned(),
            cwd: request.project_path.clone(),
            model: request
                .model
                .clone()
                .filter(|model| !model.trim().is_empty()),
            sandbox,
            resume: request.resume_id.clone().filter(|id| !id.trim().is_empty()),
            ..Turn::default()
        },
    );
    format!(
        "{}\n",
        call(
            INITIALIZE,
            "initialize",
            json!({"clientInfo": {"name": "noai", "title": "Noai", "version": env!("NOAI_APP_VERSION")}}),
        )
    )
}

fn response_id(value: &Value) -> Option<u64> {
    if value.get("method").is_some() {
        return None;
    }
    value["id"].as_u64()
}

fn new_thread(id: u64, turn: &Turn) -> String {
    let mut params =
        json!({"cwd": turn.cwd, "approvalPolicy": "on-request", "sandbox": turn.sandbox});
    if let Some(model) = &turn.model {
        params["model"] = json!(model);
    }
    call(id, "thread/start", params)
}

fn turn_start(turn: &Turn) -> String {
    call(
        TURN,
        "turn/start",
        json!({"threadId": turn.thread, "input": [{"type": "text", "text": turn.prompt}]}),
    )
}

/// What to send after this line: the next handshake step, or a refusal for
/// server requests Noai doesn't serve. Approval requests wait for you.
pub fn respond(request: &RunRequest, value: &Value) -> Vec<String> {
    if let (Some(method), Some(id)) = (value["method"].as_str(), value.get("id")) {
        if APPROVALS.contains(&method) {
            return Vec::new();
        }
        return vec![
            json!({"id": id, "error": {"code": -32601, "message": "Noai doesn't provide this."}})
                .to_string(),
        ];
    }
    let Some(id) = response_id(value) else {
        return Vec::new();
    };
    let mut turns = turns();
    let Some(turn) = turns.get_mut(&request.run_id) else {
        return Vec::new();
    };
    let failed = value.get("error").is_some();
    match id {
        INITIALIZE if !failed => {
            let next = match &turn.resume {
                Some(thread) => call(THREAD, "thread/resume", json!({"threadId": thread})),
                None => new_thread(THREAD, turn),
            };
            vec![json!({"method": "initialized"}).to_string(), next]
        }
        THREAD if failed && turn.resume.is_some() => {
            turn.resume = None;
            turn.resume_failed = true;
            vec![new_thread(NEW_AFTER_FAILED_RESUME, turn)]
        }
        THREAD | NEW_AFTER_FAILED_RESUME if !failed => {
            let result = &value["result"];
            turn.thread = result["thread"]["id"]
                .as_str()
                .or(result["threadId"].as_str())
                .map(str::to_owned)
                .or_else(|| turn.resume.clone());
            vec![turn_start(turn)]
        }
        _ => Vec::new(),
    }
}

/// The turn ends with `turn/completed`, or with a failed handshake.
pub fn turn_finished(request: &RunRequest, value: &Value) -> bool {
    if value["method"] == "turn/completed" {
        return true;
    }
    let Some(id) = response_id(value) else {
        return false;
    };
    let failed = value.get("error").is_some();
    match id {
        INITIALIZE | TURN | NEW_AFTER_FAILED_RESUME => failed,
        THREAD => {
            failed
                && !turns()
                    .get(&request.run_id)
                    .is_some_and(|turn| turn.resume_failed)
        }
        _ => false,
    }
}

/// The answer to an approval request: the decision you picked.
pub fn approval_reply(request_id: &Value, option_id: &str) -> Option<String> {
    let known = [
        "accept",
        "acceptForSession",
        "decline",
        "approved",
        "approved_for_session",
        "denied",
    ];
    known
        .contains(&option_id)
        .then(|| json!({"id": request_id, "result": {"decision": option_id}}).to_string())
}

fn error_text(value: &Value) -> String {
    value["error"]["message"]
        .as_str()
        .unwrap_or("Codex reported an error.")
        .to_owned()
}

/// A command as text, whether Codex sends a string or an argv list.
fn command_text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned).or_else(|| {
        value.as_array().map(|parts| {
            parts
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(" ")
        })
    })
}

fn describe(item: &Value) -> Option<String> {
    match item["type"].as_str()? {
        "commandExecution" => command_text(&item["command"])
            .map(|command| tool_call_text("Shell", &json!({"command": command}))),
        "fileChange" => {
            let paths: Vec<&str> = item["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|change| change["path"].as_str())
                .collect();
            Some(format!("Edit files\n{}", paths.join("\n")))
        }
        "mcpToolCall" => Some(tool_call_text(
            &format!(
                "{}.{}",
                item["server"].as_str().unwrap_or("mcp"),
                item["tool"].as_str().unwrap_or("tool")
            ),
            &item["arguments"],
        )),
        "webSearch" => Some(format!(
            "Web search\n{}",
            item["query"].as_str().unwrap_or("")
        )),
        _ => None,
    }
}

pub fn parse(request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let mut turns = turns();
    let Some(turn) = turns.get_mut(&request.run_id) else {
        return events;
    };
    let params = &value["params"];
    match value["method"].as_str() {
        Some("item/started") => {
            let item = &params["item"];
            if let Some(text) = describe(item) {
                if let Some(id) = item["id"].as_str() {
                    turn.items.insert(id.to_owned(), text.clone());
                }
                events.push(RunEvent::new(request, "activity", Some(text)));
            }
        }
        Some("item/completed") => {
            let item = &params["item"];
            match item["type"].as_str().unwrap_or("") {
                "agentMessage" => {
                    if let Some(text) = item["text"].as_str().filter(|text| !text.trim().is_empty())
                    {
                        events.push(RunEvent::new(request, "text", Some(text.trim().to_owned())));
                    }
                }
                "reasoning" => {
                    let summary = item["summary"]
                        .as_array()
                        .map(|parts| {
                            parts
                                .iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join("\n\n")
                        })
                        .or_else(|| item["text"].as_str().map(str::to_owned))
                        .unwrap_or_default();
                    if !summary.trim().is_empty() {
                        events.push(RunEvent::new(
                            request,
                            "reasoning",
                            Some(summary.trim().to_owned()),
                        ));
                    }
                }
                "commandExecution" => {
                    if let Some(output) = item["aggregatedOutput"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                    {
                        let failed = item["status"] == "failed"
                            || item["exitCode"].as_i64().is_some_and(|code| code != 0);
                        events.push(RunEvent::new(
                            request,
                            if failed { "tool_error" } else { "tool_output" },
                            Some(output.to_owned()),
                        ));
                    }
                }
                _ => {}
            }
        }
        Some("thread/tokenUsage/updated") => {
            turn.usage = Some(params["tokenUsage"]["total"].clone());
        }
        Some("error") => {
            if let Some(message) = params["error"]["message"]
                .as_str()
                .or(params["message"].as_str())
            {
                // Retry progress ("Reconnecting... 2/5") isn't the turn failing.
                let kind =
                    if crate::adapters::is_reconnecting(message) || params["willRetry"] == true {
                        "reconnecting"
                    } else {
                        "error"
                    };
                events.push(RunEvent::new(request, kind, Some(message.to_owned())));
            }
        }
        Some("turn/completed") => {
            let status = params["turn"]["status"].as_str().unwrap_or("");
            if status == "failed" {
                let message = params["turn"]["error"]["message"]
                    .as_str()
                    .unwrap_or("The Codex turn failed.");
                events.push(RunEvent::new(request, "error", Some(message.to_owned())));
            }
            if let Some(usage) = turn.usage.take() {
                if let Some(mut event) = token_event(request, &usage, &TOKENS, true, false) {
                    event.resume_id = turn.thread.clone();
                    events.push(event);
                }
            }
            turns.remove(&request.run_id);
        }
        Some(method) if APPROVALS.contains(&method) => {
            let legacy = !method.starts_with("item/");
            let about = params["itemId"]
                .as_str()
                .and_then(|id| turn.items.get(id).cloned())
                .or_else(|| {
                    command_text(&params["command"])
                        .map(|command| tool_call_text("Shell", &json!({"command": command})))
                })
                .unwrap_or_else(|| {
                    if method.contains("ileChange") || method.contains("Patch") {
                        "Edit files".into()
                    } else {
                        "Run a command".into()
                    }
                });
            let title = params["reason"]
                .as_str()
                .filter(|reason| !reason.trim().is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    about
                        .lines()
                        .next()
                        .unwrap_or("Allow this action?")
                        .to_owned()
                });
            let options = if legacy {
                [
                    ApprovalOption {
                        id: "approved",
                        label: "Allow",
                        kind: "allow_once",
                    },
                    ApprovalOption {
                        id: "approved_for_session",
                        label: "Allow for this session",
                        kind: "allow_always",
                    },
                    ApprovalOption {
                        id: "denied",
                        label: "Deny",
                        kind: "reject_once",
                    },
                ]
            } else {
                [
                    ApprovalOption {
                        id: "accept",
                        label: "Allow",
                        kind: "allow_once",
                    },
                    ApprovalOption {
                        id: "acceptForSession",
                        label: "Allow for this session",
                        kind: "allow_always",
                    },
                    ApprovalOption {
                        id: "decline",
                        label: "Deny",
                        kind: "reject_once",
                    },
                ]
            };
            events.push(approval_event(
                request,
                value["id"].clone(),
                &title,
                &about,
                &options,
            ));
        }
        Some(_) => {}
        None => match response_id(value) {
            Some(THREAD | NEW_AFTER_FAILED_RESUME) if value.get("error").is_none() => {
                if turn.resume_failed {
                    events.push(RunEvent::new(request, "notice", Some("Codex couldn't reopen the earlier thread, so this reply starts a new one.".into())));
                }
                if let Some(thread) = &turn.thread {
                    let mut event = RunEvent::new(request, "session", None);
                    event.resume_id = Some(thread.clone());
                    events.push(event);
                }
            }
            Some(THREAD) if turn.resume_failed => {}
            Some(INITIALIZE | THREAD | TURN | NEW_AFTER_FAILED_RESUME)
                if value.get("error").is_some() =>
            {
                events.push(RunEvent::new(request, "error", Some(error_text(value))));
                turns.remove(&request.run_id);
            }
            _ => {}
        },
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(run: &str, resume: Option<&str>) -> RunRequest {
        RunRequest {
            run_id: run.into(),
            conversation_id: "c".into(),
            harness: "codex".into(),
            model: Some("gpt-5-codex".into()),
            project_path: "/p".into(),
            prompt: "hi".into(),
            resume_id: resume.map(str::to_owned),
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: true,
        }
    }

    fn feed(r: &RunRequest, line: Value) -> (Vec<String>, Vec<RunEvent>, bool) {
        let replies = respond(r, &line);
        let finished = turn_finished(r, &line);
        (replies, parse(r, &line), finished)
    }

    fn method(line: &str) -> String {
        serde_json::from_str::<Value>(line).unwrap()["method"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    }

    #[test]
    fn thread_turn_approval_and_usage() {
        let r = request("codex-app", None);
        assert_eq!(method(start(&r, "Do it").trim()), "initialize");
        let (replies, ..) = feed(&r, json!({"id":1,"result":{"userAgent":"codex"}}));
        assert_eq!(method(&replies[0]), "initialized");
        assert_eq!(method(&replies[1]), "thread/start");
        let (replies, events, _) = feed(&r, json!({"id":2,"result":{"thread":{"id":"t1"}}}));
        assert_eq!(method(&replies[0]), "turn/start");
        assert_eq!(events[0].resume_id.as_deref(), Some("t1"));
        let (_, events, _) = feed(
            &r,
            json!({"method":"item/started","params":{"item":{"id":"i1","type":"commandExecution","command":"touch a.txt"}}}),
        );
        assert_eq!(events[0].kind, "activity");
        let (replies, events, _) = feed(
            &r,
            json!({"id":7,"method":"item/commandExecution/requestApproval","params":{"threadId":"t1","itemId":"i1"}}),
        );
        assert!(replies.is_empty());
        let approval = events[0].approval.as_ref().unwrap();
        assert_eq!(approval["requestId"], 7);
        assert!(approval["detail"].as_str().unwrap().contains("touch a.txt"));
        let reply: Value =
            serde_json::from_str(&approval_reply(&json!(7), "accept").unwrap()).unwrap();
        assert_eq!(reply["result"]["decision"], "accept");
        assert!(approval_reply(&json!(7), "anything").is_none());
        feed(
            &r,
            json!({"method":"item/completed","params":{"item":{"id":"m1","type":"agentMessage","text":"Done."}}}),
        );
        feed(
            &r,
            json!({"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"total":{"inputTokens":50,"cachedInputTokens":20,"outputTokens":4}}}}),
        );
        let (_, events, finished) = feed(
            &r,
            json!({"method":"turn/completed","params":{"turn":{"id":"u1","status":"completed"}}}),
        );
        assert!(finished);
        assert_eq!(events[0].kind, "usage");
    }

    #[test]
    fn failed_resume_starts_a_new_thread() {
        let r = request("codex-resume", Some("gone"));
        start(&r, "Again");
        let (replies, ..) = feed(&r, json!({"id":1,"result":{}}));
        assert_eq!(method(&replies[1]), "thread/resume");
        let (replies, events, finished) = feed(
            &r,
            json!({"id":2,"error":{"code":-32600,"message":"thread not found"}}),
        );
        assert!(!finished && events.is_empty());
        assert_eq!(method(&replies[0]), "thread/start");
        let (_, events, _) = feed(&r, json!({"id":5,"result":{"thread":{"id":"t2"}}}));
        assert_eq!(events[0].kind, "notice");
        assert_eq!(events[1].resume_id.as_deref(), Some("t2"));
    }
}
