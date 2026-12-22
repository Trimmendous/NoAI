//! Agent Client Protocol (ACP) driver for interactive chats: JSON-RPC 2.0 over
//! the agent's stdin/stdout. Used by agents with an ACP mode (Gemini CLI's
//! `--acp`, Antigravity's `agy acp`) when a chat asks you before acting.
//!
//! One run is one prompt turn:
//! `initialize` (1) → `session/new` or `session/load` (2; a failed load falls
//! back to a new session, 5) → `session/set_model` (3, when a model is chosen)
//! (or `session/set_config_option` with `configId: "model"`, for agents such
//! as Oh My Pi that offer the model as a config option instead) → `session/prompt` (4). The prompt's response ends the turn, and stdin is
//! closed so the agent exits.
//!
//! Along the way the agent sends `session/update` notifications (message and
//! thought chunks, tool calls and their results), which are gathered into
//! whole paragraphs so the chat shows them like other agents' output, and
//! `session/request_permission` requests, which become approval questions.
//! A loaded session replays its history as updates before answering; those
//! are skipped. Requests Noai doesn't serve (files, terminals) are refused.
//!
//! Checked against Gemini CLI 0.70 and Antigravity 1.5 (`agy acp`).

use super::{approval_event, commands, token_event, tool_call_text, ApprovalOption, TokenKeys};
use crate::adapters::{RunEvent, RunRequest};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Mutex};

const INITIALIZE: u64 = 1;
const SESSION: u64 = 2;
const SET_MODEL: u64 = 3;
const PROMPT: u64 = 4;
const NEW_AFTER_FAILED_LOAD: u64 = 5;

/// Whether this run goes through ACP: a chat that asks you, unless you've
/// bypassed permissions (then the normal one-shot mode is used).
pub fn wanted(request: &RunRequest) -> bool {
    request.interactive && !request.dangerously_bypass_permissions
}

/// How one agent's ACP mode differs.
pub struct AcpAgent {
    pub label: &'static str,
    /// Whether `usage.inputTokens` already counts `cachedReadTokens`.
    pub input_counts_cache: bool,
}

#[derive(Default)]
struct Turn {
    prompt: String,
    cwd: String,
    model: Option<String>,
    resume: Option<String>,
    session: Option<String>,
    /// Until the session is ready: a loaded session's replayed history is skipped.
    loading: bool,
    load_failed: bool,
    retry_noticed: bool,
    /// Choose the model with `session/set_config_option` rather than `session/set_model`.
    model_by_config: bool,
    text: String,
    thought: String,
}

static TURNS: Mutex<BTreeMap<String, Turn>> = Mutex::new(BTreeMap::new());

fn turns() -> std::sync::MutexGuard<'static, BTreeMap<String, Turn>> {
    TURNS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn call(id: u64, method: &str, params: Value) -> String {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}).to_string()
}

/// The first line on stdin: `initialize`. Remembers the turn for the rest.
pub fn start(request: &RunRequest, prompt: &str) -> String {
    begin(request, prompt, false)
}

/// Like `start`, for agents whose model is the `model` config option (Oh My Pi:
/// `session/set_model` is "Unknown ACP ext method" there).
pub fn start_with_config_model(request: &RunRequest, prompt: &str) -> String {
    begin(request, prompt, true)
}

fn begin(request: &RunRequest, prompt: &str, model_by_config: bool) -> String {
    turns().insert(
        request.run_id.clone(),
        Turn {
            prompt: prompt.to_owned(),
            cwd: request.project_path.clone(),
            model: request
                .model
                .clone()
                .filter(|model| !model.trim().is_empty()),
            resume: request.resume_id.clone().filter(|id| !id.trim().is_empty()),
            loading: true,
            model_by_config,
            ..Turn::default()
        },
    );
    format!(
        "{}\n",
        call(
            INITIALIZE,
            "initialize",
            json!({"protocolVersion": 1, "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false}}),
        )
    )
}

fn response_id(value: &Value) -> Option<u64> {
    if value.get("method").is_some() {
        return None;
    }
    value["id"].as_u64()
}

fn after_session(turn: &Turn) -> String {
    let session = turn.session.clone().unwrap_or_default();
    match &turn.model {
        Some(model) if turn.model_by_config => call(
            SET_MODEL,
            "session/set_config_option",
            json!({"sessionId": session, "configId": "model", "value": model}),
        ),
        Some(model) => call(
            SET_MODEL,
            "session/set_model",
            json!({"sessionId": session, "modelId": model}),
        ),
        None => prompt_call(turn),
    }
}

fn prompt_call(turn: &Turn) -> String {
    call(
        PROMPT,
        "session/prompt",
        json!({"sessionId": turn.session, "prompt": [{"type": "text", "text": turn.prompt}]}),
    )
}

/// What to send after this line: the next handshake step, or a refusal for
/// requests Noai doesn't serve. Permission requests wait for you.
pub fn respond(request: &RunRequest, value: &Value) -> Vec<String> {
    if let (Some(method), Some(id)) = (value["method"].as_str(), value.get("id")) {
        if method == "session/request_permission" {
            return Vec::new();
        }
        return vec![json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Noai doesn't provide this."}}).to_string()];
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
            let params = json!({"cwd": turn.cwd, "mcpServers": []});
            vec![match &turn.resume {
                Some(session) => call(
                    SESSION,
                    "session/load",
                    json!({"sessionId": session, "cwd": turn.cwd, "mcpServers": []}),
                ),
                None => call(SESSION, "session/new", params),
            }]
        }
        SESSION if failed && turn.resume.is_some() => {
            // The earlier session is gone (or belongs to another folder): start fresh.
            turn.resume = None;
            turn.load_failed = true;
            vec![call(
                NEW_AFTER_FAILED_LOAD,
                "session/new",
                json!({"cwd": turn.cwd, "mcpServers": []}),
            )]
        }
        SESSION | NEW_AFTER_FAILED_LOAD if !failed => {
            turn.session = value["result"]["sessionId"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| turn.resume.clone());
            turn.loading = false;
            vec![after_session(turn)]
        }
        SET_MODEL => vec![prompt_call(turn)],
        _ => Vec::new(),
    }
}

/// The turn ends with the prompt's response, or with a failed handshake.
pub fn turn_finished(request: &RunRequest, value: &Value) -> bool {
    let Some(id) = response_id(value) else {
        return false;
    };
    let failed = value.get("error").is_some();
    match id {
        PROMPT => true,
        INITIALIZE | NEW_AFTER_FAILED_LOAD => failed,
        // A failed load retries as a new session (see `respond`), which has
        // already cleared `resume` by the time this runs.
        SESSION => {
            failed
                && !turns()
                    .get(&request.run_id)
                    .is_some_and(|turn| turn.load_failed)
        }
        _ => false,
    }
}

/// The answer to a permission request: the option you picked.
pub fn approval_reply(request_id: &Value, option_id: &str) -> Option<String> {
    if option_id.is_empty() {
        return None;
    }
    Some(json!({"jsonrpc": "2.0", "id": request_id, "result": {"outcome": {"outcome": "selected", "optionId": option_id}}}).to_string())
}

/// Gathered message and thought chunks, as whole paragraphs.
fn flush(request: &RunRequest, turn: &mut Turn, events: &mut Vec<RunEvent>) {
    let thought = std::mem::take(&mut turn.thought);
    if !thought.trim().is_empty() {
        events.push(RunEvent::new(
            request,
            "reasoning",
            Some(thought.trim().to_owned()),
        ));
    }
    let text = std::mem::take(&mut turn.text);
    if !text.trim().is_empty() {
        events.push(RunEvent::new(request, "text", Some(text.trim().to_owned())));
    }
}

fn error_text(value: &Value) -> String {
    let error = &value["error"];
    let message = error["message"]
        .as_str()
        .unwrap_or("The agent reported an error.");
    match error["data"]["details"].as_str().or(error["data"].as_str()) {
        Some(details) if !details.trim().is_empty() => format!("{message}: {}", details.trim()),
        _ => message.to_owned(),
    }
}

/// Text of a tool call's `content` (text blocks; edits name their file).
fn tool_content(content: &Value) -> String {
    content
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| match block["type"].as_str() {
            Some("content") => block["content"]["text"].as_str().map(str::to_owned),
            Some("diff") => block["path"].as_str().map(|path| format!("Edited {path}")),
            _ => None,
        })
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// Text blocks of a finished tool's `rawOutput.content`, if it has any.
fn raw_output(raw: &Value) -> Option<String> {
    let text = raw["content"]
        .as_array()?
        .iter()
        .filter_map(|block| block["text"].as_str())
        .filter(|text| !text.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    (!text.is_empty()).then_some(text)
}

/// The tool's name and input, for activity rows and approval questions.
fn tool_call(call: &Value) -> String {
    let name = call["name"]
        .as_str()
        .or(call["title"].as_str())
        .or(call["kind"].as_str())
        .unwrap_or("Tool");
    let input = if call["rawInput"].is_object() {
        &call["rawInput"]
    } else {
        &call["args"]
    };
    if input.is_object() {
        let text = tool_call_text(name, input);
        // Oh My Pi titles a call with its own command ("touch a.txt"), so
        // "title, then input" would show the same line twice.
        match text.split_once('\n') {
            Some((first, rest)) if first.trim() == rest.trim() => first.to_owned(),
            _ => text,
        }
    } else {
        call["title"].as_str().unwrap_or(name).to_owned()
    }
}

pub fn parse(agent: &AcpAgent, request: &RunRequest, value: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    let mut turns = turns();
    let Some(turn) = turns.get_mut(&request.run_id) else {
        return events;
    };
    match value["method"].as_str() {
        Some("session/update") => {
            let update = &value["params"]["update"];
            // The agent's slash commands, for the composer's `/` menu (also
            // sent while a loaded session replays).
            if update["sessionUpdate"] == "available_commands_update" {
                if let Some(list) = commands::from_acp(&update["availableCommands"]) {
                    events.push(RunEvent::new(request, "commands", Some(list)));
                }
                return events;
            }
            if turn.loading {
                return events;
            }
            let text = update["content"]["text"].as_str().unwrap_or("");
            match update["sessionUpdate"].as_str().unwrap_or("") {
                "agent_message_chunk" => turn.text.push_str(text),
                "agent_thought_chunk" => {
                    // A retry notice from the CLI isn't the model's thinking:
                    // say once that it's waiting on a busy service.
                    if text.starts_with("[Retry ") {
                        if !turn.retry_noticed {
                            turn.retry_noticed = true;
                            events.push(RunEvent::new(request, "notice", Some(format!("{}'s service is busy, so it's retrying. The reply may take a few minutes.", agent.label))));
                        }
                    } else {
                        turn.thought.push_str(text);
                    }
                }
                "tool_call" => {
                    flush(request, turn, &mut events);
                    events.push(RunEvent::new(request, "activity", Some(tool_call(update))));
                }
                "tool_call_update" => {
                    let status = update["status"].as_str().unwrap_or("");
                    // Oh My Pi's `content` only repeats the command; the tool's
                    // own result is in `rawOutput.content` when it sends one.
                    let output = raw_output(&update["rawOutput"])
                        .unwrap_or_else(|| tool_content(&update["content"]));
                    if matches!(status, "completed" | "failed") && !output.is_empty() {
                        flush(request, turn, &mut events);
                        let kind = if status == "failed" {
                            "tool_error"
                        } else {
                            "tool_output"
                        };
                        events.push(RunEvent::new(request, kind, Some(output)));
                    }
                }
                _ => {}
            }
        }
        Some("session/request_permission") => {
            flush(request, turn, &mut events);
            let params = &value["params"];
            let call = &params["toolCall"];
            let options: Vec<(String, String, String)> = params["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|option| {
                    Some((
                        option["optionId"].as_str()?.to_owned(),
                        option["name"].as_str().unwrap_or("Choose").to_owned(),
                        option["kind"].as_str().unwrap_or("").to_owned(),
                    ))
                })
                .collect();
            let options: Vec<ApprovalOption> = options
                .iter()
                .map(|(id, label, kind)| ApprovalOption { id, label, kind })
                .collect();
            let title = call["title"]
                .as_str()
                .filter(|title| !title.trim().is_empty())
                .unwrap_or("Allow this action?");
            events.push(approval_event(
                request,
                value["id"].clone(),
                title,
                &tool_call(call),
                &options,
            ));
        }
        Some(_) => {}
        None => match response_id(value) {
            Some(SESSION | NEW_AFTER_FAILED_LOAD) if value.get("error").is_none() => {
                if turn.load_failed {
                    events.push(RunEvent::new(request, "notice", Some(format!("{} couldn't reopen the earlier session, so this reply starts a new one.", agent.label))));
                }
                if let Some(session) = &turn.session {
                    let mut event = RunEvent::new(request, "session", None);
                    event.resume_id = Some(session.clone());
                    events.push(event);
                }
            }
            Some(SET_MODEL) if value.get("error").is_some() => {
                events.push(RunEvent::new(
                    request,
                    "notice",
                    Some(format!(
                        "{} couldn't switch to {} here, so it used its current model.",
                        agent.label,
                        turn.model.as_deref().unwrap_or("that model")
                    )),
                ));
            }
            Some(PROMPT) => {
                flush(request, turn, &mut events);
                if value.get("error").is_some() {
                    events.push(RunEvent::new(request, "error", Some(error_text(value))));
                } else {
                    let result = &value["result"];
                    let usage = &result["usage"];
                    let count = |key: &str| usage[key].as_u64().unwrap_or(0);
                    if usage["inputTokens"].is_u64() && usage["outputTokens"].is_u64() {
                        // Thinking counts as output, as for every agent.
                        let counts = json!({"input": count("inputTokens"), "output": count("outputTokens") + count("thoughtTokens"), "cache_read": count("cachedReadTokens"), "cache_write": count("cachedWriteTokens")});
                        let keys = TokenKeys {
                            input: "input",
                            output: "output",
                            cache_read: "cache_read",
                            cache_write: "cache_write",
                            input_includes_cache: !agent.input_counts_cache,
                        };
                        if let Some(mut event) = token_event(request, &counts, &keys, false, false)
                        {
                            event.model = turn.model.clone().or_else(|| request.model.clone());
                            events.push(event);
                        }
                    }
                    match result["stopReason"].as_str().unwrap_or("") {
                        "refusal" => events.push(RunEvent::new(
                            request,
                            "safeguard",
                            Some(format!("{} declined to continue this reply.", agent.label)),
                        )),
                        "max_tokens" => events.push(RunEvent::output_limit(request)),
                        _ => {}
                    }
                }
                turns.remove(&request.run_id);
            }
            Some(INITIALIZE | SESSION | NEW_AFTER_FAILED_LOAD)
                if value.get("error").is_some()
                    && !(response_id(value) == Some(SESSION) && turn.load_failed) =>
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

    const AGENT: AcpAgent = AcpAgent {
        label: "Test agent",
        input_counts_cache: false,
    };

    fn request(run: &str, resume: Option<&str>, model: Option<&str>) -> RunRequest {
        RunRequest {
            run_id: run.into(),
            conversation_id: "c".into(),
            harness: "gemini".into(),
            model: model.map(str::to_owned),
            project_path: "/p".into(),
            prompt: "hi".into(),
            resume_id: resume.map(str::to_owned),
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: true,
        }
    }

    /// Feeds a line the way the engine does: `respond`, then `parse`.
    fn feed(r: &RunRequest, line: Value) -> (Vec<String>, Vec<RunEvent>, bool) {
        let replies = respond(r, &line);
        let finished = turn_finished(r, &line);
        (replies, parse(&AGENT, r, &line), finished)
    }

    fn method(line: &str) -> String {
        serde_json::from_str::<Value>(line).unwrap()["method"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    }

    #[test]
    fn new_session_with_a_permission_question_and_usage() {
        let r = request("acp-new", None, Some("flash"));
        assert_eq!(method(start(&r, "Do it").trim()), "initialize");
        let (replies, ..) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}),
        );
        assert_eq!(method(&replies[0]), "session/new");
        let (replies, events, _) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":2,"result":{"sessionId":"s1"}}),
        );
        assert_eq!(method(&replies[0]), "session/set_model");
        assert_eq!(events[0].resume_id.as_deref(), Some("s1"));
        let (replies, ..) = feed(&r, json!({"jsonrpc":"2.0","id":3,"result":{}}));
        assert_eq!(method(&replies[0]), "session/prompt");
        feed(
            &r,
            json!({"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Run"}}}}),
        );
        feed(
            &r,
            json!({"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ning it."}}}}),
        );
        let (replies, events, _) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":0,"method":"session/request_permission","params":{"options":[{"optionId":"proceed_once","name":"Allow","kind":"allow_once"},{"optionId":"cancel","name":"Reject","kind":"reject_once"}],"toolCall":{"title":"touch a.txt","rawInput":{"command":"touch a.txt"}}}}),
        );
        assert!(replies.is_empty(), "you answer permission requests");
        assert_eq!(events[0].text.as_deref(), Some("Running it."));
        let approval = events[1].approval.as_ref().unwrap();
        assert_eq!(approval["requestId"], 0);
        assert_eq!(approval["options"][0]["id"], "proceed_once");
        let reply: Value =
            serde_json::from_str(&approval_reply(&json!(0), "proceed_once").unwrap()).unwrap();
        assert_eq!(reply["result"]["outcome"]["optionId"], "proceed_once");
        let (_, events, finished) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn","usage":{"inputTokens":100,"outputTokens":5,"cachedReadTokens":60,"thoughtTokens":7}}}),
        );
        assert!(finished);
        let usage = events
            .iter()
            .find(|event| event.kind == "usage")
            .unwrap()
            .usage
            .clone()
            .unwrap();
        // This agent reports input without its cached part, so the cache is added.
        assert_eq!(usage["inputTokens"], 160);
        assert_eq!(usage["outputTokens"], 12);
    }

    #[test]
    fn loaded_session_skips_replayed_history_and_failed_load_starts_fresh() {
        let r = request("acp-load", Some("old"), None);
        start(&r, "Again");
        let (replies, ..) = feed(&r, json!({"jsonrpc":"2.0","id":1,"result":{}}));
        assert_eq!(method(&replies[0]), "session/load");
        let (_, events, _) = feed(
            &r,
            json!({"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old reply"}}}}),
        );
        assert!(events.is_empty());
        let (replies, events, finished) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":2,"error":{"code":-32603,"message":"Internal error","data":{"details":"Invalid session"}}}),
        );
        assert!(!finished);
        assert!(events.is_empty());
        assert_eq!(method(&replies[0]), "session/new");
        let (replies, events, _) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":5,"result":{"sessionId":"fresh"}}),
        );
        assert_eq!(method(&replies[0]), "session/prompt");
        assert_eq!(events[0].kind, "notice");
        assert_eq!(events[1].resume_id.as_deref(), Some("fresh"));
    }

    #[test]
    fn unsupported_agent_requests_are_refused_and_errors_end_the_turn() {
        let r = request("acp-errors", None, None);
        start(&r, "x");
        let (replies, ..) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":"9","method":"fs/read_text_file","params":{}}),
        );
        let reply: Value = serde_json::from_str(&replies[0]).unwrap();
        assert_eq!(reply["id"], "9");
        assert!(reply["error"].is_object());
        let (_, events, finished) = feed(
            &r,
            json!({"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"Authentication required"}}),
        );
        assert!(finished);
        assert_eq!(events[0].kind, "error");
    }
}
