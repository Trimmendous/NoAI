//! A read-only copy of Antigravity CLI conversations for the Sessions tab and
//! the metrics importer.
//!
//! Antigravity keeps conversations in SQLite databases of protobuf steps,
//! which aren't a stable format. Its Agent Client Protocol server
//! (`agy acp`) is: `session/list` names every conversation with its folder,
//! title and last update, and `session/load` replays one as `session/update`
//! notifications (user and agent text, thoughts, tool calls with their input
//! and output, and a final `usage_update` with the context fill and window).
//! Loading doesn't change the conversation; `session/close` then frees it.
//!
//! Each conversation is written to `<mirror>/<id>.jsonl` (whole file, atomic
//! rename), and re-read only when its `updatedAt` changes. Nothing runs a
//! model, and Antigravity's own files are never written. Saved conversations
//! report no per-step times or token counts, so neither is invented here.

use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError},
        Mutex,
    },
    time::{Duration, Instant, SystemTime},
};

/// When Antigravity's conversation files last changed, as of the last full sync.
static LAST_STAMP: Mutex<Option<Vec<u128>>> = Mutex::new(None);

/// A sync stops here and carries on next time; a request waits at most this long.
const SYNC_BUDGET: Duration = Duration::from_secs(90);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Bumped when mirror files gain something; older copies are then made again.
const MIRROR_VERSION: u32 = 2;

/// The account's tier name ("Antigravity Starter Quota"), as last reported while loading.
pub(super) fn tier() -> Option<String> {
    let mirror = crate::platform::app_data_dir()
        .ok()?
        .join("agent-history")
        .join(super::antigravity::ID);
    read_index(&mirror).tier
}

pub(super) fn sync(data: &Path, mirror: &Path) {
    let Ok(mut last) = LAST_STAMP.lock() else {
        return;
    };
    let Some(stamp) = stamp(data) else {
        return;
    };
    if last.as_ref() == Some(&stamp) {
        return;
    }
    let Some(binary) = crate::adapters::find_binary(super::antigravity::EXECUTABLE) else {
        return;
    };
    if fs::create_dir_all(mirror).is_err() {
        return;
    }
    match copy_conversations(&binary, mirror) {
        // Loading rewrites Antigravity's own summary index, so stamp after.
        Ok(true) => *last = self::stamp(data),
        Ok(false) => {}
        Err(error) => eprintln!("Noai Antigravity history: {error}"),
    }
}

/// Modification times of the files a new or changed conversation touches.
fn stamp(data: &Path) -> Option<Vec<u128>> {
    let time = |path: PathBuf| {
        fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map_or(0, |at| at.as_nanos())
    };
    let stamp = vec![
        time(data.join("conversation_summaries.db")),
        time(data.join("conversation_summaries.db-wal")),
        time(data.join("conversations")),
    ];
    stamp.iter().any(|at| *at > 0).then_some(stamp)
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Index {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    sessions: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tier: Option<String>,
}

fn read_index(mirror: &Path) -> Index {
    fs::read(mirror.join("index.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_atomic(path: &Path, bytes: &[u8], modified: Option<SystemTime>) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        if let Some(at) = modified {
            let _ = file.set_modified(at);
        }
    }
    fs::rename(tmp, path)
}

/// Copies new and changed conversations. `Ok(true)` when every one is current.
fn copy_conversations(binary: &Path, mirror: &Path) -> Result<bool, String> {
    let started = Instant::now();
    let mut acp = Acp::start(binary)?;
    let outcome = (|| {
        acp.request(
            "initialize",
            json!({"protocolVersion": 1, "clientCapabilities": {}}),
        )?;
        let mut sessions = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let params = match &cursor {
                Some(cursor) => json!({"cursor": cursor}),
                None => json!({}),
            };
            let (page, _) = acp.request("session/list", params)?;
            sessions.extend(page["sessions"].as_array().cloned().unwrap_or_default());
            cursor = page["nextCursor"]
                .as_str()
                .filter(|next| !next.is_empty())
                .map(str::to_owned);
            if cursor.is_none() {
                break;
            }
        }
        let mut index = read_index(mirror);
        if index.version != MIRROR_VERSION {
            index.sessions.clear();
            index.version = MIRROR_VERSION;
        }
        let mut complete = true;
        for session in &sessions {
            let (Some(id), Some(updated)) =
                (session["sessionId"].as_str(), session["updatedAt"].as_str())
            else {
                continue;
            };
            if !safe_id(id) || index.sessions.get(id).is_some_and(|seen| seen == updated) {
                continue;
            }
            if started.elapsed() > SYNC_BUDGET {
                complete = false;
                break;
            }
            let cwd = session["cwd"].as_str().unwrap_or("");
            let (result, updates) = load_session(&mut acp, id, cwd);
            if let Some(tier) = result["_meta"]["antigravity"]["tier"]["name"].as_str() {
                index.tier = Some(tier.to_owned());
            }
            let lines = mirror_lines(session, &updates);
            let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
            let modified = chrono::DateTime::parse_from_rfc3339(updated)
                .ok()
                .and_then(|at| u64::try_from(at.timestamp()).ok())
                .map(|at| SystemTime::UNIX_EPOCH + Duration::from_secs(at));
            write_atomic(
                &mirror.join(format!("{id}.jsonl")),
                text.as_bytes(),
                modified,
            )
            .map_err(|error| error.to_string())?;
            index.sessions.insert(id.to_owned(), updated.to_owned());
        }
        // Conversations Antigravity no longer lists (cleaned up) leave the Sessions tab too.
        let listed: std::collections::HashSet<&str> = sessions
            .iter()
            .filter_map(|session| session["sessionId"].as_str())
            .collect();
        index.sessions.retain(|id, _| listed.contains(id.as_str()));
        if let Ok(entries) = fs::read_dir(mirror) {
            for entry in entries.flatten() {
                let path = entry.path();
                let stale = path.extension().is_some_and(|ext| ext == "jsonl")
                    && path
                        .file_stem()
                        .and_then(|stem| stem.to_str())
                        .is_some_and(|stem| !listed.contains(stem));
                if stale {
                    let _ = fs::remove_file(path);
                }
            }
        }
        let bytes = serde_json::to_vec_pretty(&index).map_err(|error| error.to_string())?;
        write_atomic(&mirror.join("index.json"), &bytes, None)
            .map_err(|error| error.to_string())?;
        Ok(complete)
    })();
    acp.stop();
    outcome
}

/// Replays one conversation: the load's result and its own `session/update`s.
fn load_session(acp: &mut Acp, id: &str, cwd: &str) -> (Value, Vec<Value>) {
    let (result, updates) = match acp.request(
        "session/load",
        json!({"sessionId": id, "cwd": cwd, "mcpServers": []}),
    ) {
        Ok(loaded) => loaded,
        // A conversation that can't be loaded (its folder is gone…) keeps its title.
        Err(_) => (Value::Null, Vec::new()),
    };
    // The context fill (`usage_update`) arrives just after the load's response.
    let mut after = acp.wait_for(id, "usage_update", Duration::from_secs(3));
    let (_, closing) = acp
        .request("session/close", json!({"sessionId": id}))
        .unwrap_or_default();
    after.extend(closing);
    let updates = updates
        .into_iter()
        .chain(after)
        .filter(|update| update["params"]["sessionId"] == id)
        .map(|update| update["params"]["update"].clone())
        .collect();
    (result, updates)
}

/// The thinking Antigravity saved for a conversation's latest turn. Its headless
/// stream reports only the thinking token count, so a finished run reads its own
/// thoughts back from the saved conversation.
pub(super) fn latest_thoughts(id: &str, cwd: &str) -> Vec<String> {
    if !safe_id(id) {
        return Vec::new();
    }
    let Some(binary) = crate::adapters::find_binary(super::antigravity::EXECUTABLE) else {
        return Vec::new();
    };
    let Ok(mut acp) = Acp::start(&binary) else {
        return Vec::new();
    };
    let updates = acp
        .request(
            "initialize",
            json!({"protocolVersion": 1, "clientCapabilities": {}}),
        )
        .map(|_| load_session(&mut acp, id, cwd).1)
        .unwrap_or_default();
    acp.stop();
    turn_thoughts(&mirror_lines(&json!({"sessionId": id}), &updates))
}

/// Thoughts recorded after the last user message.
fn turn_thoughts(lines: &[Value]) -> Vec<String> {
    let start = lines
        .iter()
        .rposition(|line| line["type"] == "user")
        .map_or(0, |at| at + 1);
    lines[start..]
        .iter()
        .filter(|line| line["type"] == "assistant")
        .flat_map(|line| line["thoughts"].as_array().cloned().unwrap_or_default())
        .filter_map(|thought| thought.as_str().map(|text| text.trim().to_owned()))
        .filter(|text| !text.is_empty())
        .collect()
}

/// Conversation ids become file names: only UUID-like ids are copied.
fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// One conversation's replay as Noai transcript lines: `session_meta`, then
/// `user` and `assistant` messages in order, and the last `context` fill.
pub(super) fn mirror_lines(session: &Value, updates: &[Value]) -> Vec<Value> {
    let id = session["sessionId"].as_str().unwrap_or("");
    let updated = session["updatedAt"].as_str().unwrap_or("");
    let mut lines = vec![json!({
        "type": "session_meta",
        "sessionId": id,
        "title": session["title"],
        "cwd": session["cwd"],
        "sessionUpdatedAt": updated,
    })];
    let mut user: Option<String> = None;
    let mut reply: Option<Value> = None;
    let mut context: Option<Value> = None;
    let new_reply = || json!({"type":"assistant","sessionId":id,"sessionUpdatedAt":updated,"text":"","thoughts":[],"tools":[]});
    fn flush_user(lines: &mut Vec<Value>, user: &mut Option<String>, id: &str) {
        if let Some(text) = user.take().filter(|text| !text.trim().is_empty()) {
            lines.push(json!({"type":"user","sessionId":id,"text":text}));
        }
    }
    fn flush_reply(lines: &mut Vec<Value>, reply: &mut Option<Value>) {
        if let Some(reply) = reply.take() {
            let empty = reply["text"]
                .as_str()
                .is_none_or(|text| text.trim().is_empty())
                && reply["tools"].as_array().is_none_or(Vec::is_empty)
                && reply["thoughts"].as_array().is_none_or(Vec::is_empty);
            if !empty {
                lines.push(reply);
            }
        }
    }
    let text_of = |update: &Value| -> String {
        match update["content"].as_array() {
            Some(blocks) => blocks
                .iter()
                .filter_map(|block| block["text"].as_str())
                .collect(),
            None => update["content"]["text"].as_str().unwrap_or("").to_owned(),
        }
    };
    for update in updates {
        match update["sessionUpdate"].as_str().unwrap_or("") {
            "user_message_chunk" => {
                flush_reply(&mut lines, &mut reply);
                user.get_or_insert_with(String::new)
                    .push_str(&text_of(update));
            }
            "agent_message_chunk" => {
                flush_user(&mut lines, &mut user, id);
                // Text after tool calls starts the next reply, as each model turn does.
                if reply.as_ref().is_some_and(|reply| {
                    reply["tools"]
                        .as_array()
                        .is_some_and(|tools| !tools.is_empty())
                }) {
                    flush_reply(&mut lines, &mut reply);
                }
                let current = reply.get_or_insert_with(new_reply);
                let text = format!(
                    "{}{}",
                    current["text"].as_str().unwrap_or(""),
                    text_of(update)
                );
                current["text"] = json!(text);
            }
            "agent_thought_chunk" => {
                flush_user(&mut lines, &mut user, id);
                let current = reply.get_or_insert_with(new_reply);
                let thought = text_of(update);
                if let Some(thoughts) = current["thoughts"].as_array_mut() {
                    thoughts.push(json!(thought));
                }
            }
            "tool_call" => {
                flush_user(&mut lines, &mut user, id);
                let current = reply.get_or_insert_with(new_reply);
                let tool = tool_entry(update, None);
                if let Some(tools) = current["tools"].as_array_mut() {
                    tools.push(tool);
                }
            }
            "tool_call_update" => {
                let call = update["toolCallId"].as_str();
                let found = reply.as_mut().and_then(|current| {
                    current["tools"]
                        .as_array_mut()?
                        .iter_mut()
                        .find(|tool| tool["id"].as_str() == call)
                });
                if let Some(tool) = found {
                    *tool = tool_entry(update, Some(tool));
                }
            }
            "usage_update" => {
                if let (Some(used), Some(size)) = (update["used"].as_u64(), update["size"].as_u64())
                {
                    context =
                        Some(json!({"type":"context","sessionId":id,"used":used,"size":size}));
                }
            }
            _ => {}
        }
    }
    flush_user(&mut lines, &mut user, id);
    flush_reply(&mut lines, &mut reply);
    lines.extend(context);
    lines
}

/// A tool call's name, input, status and output, updated field by field.
fn tool_entry(update: &Value, previous: Option<&Value>) -> Value {
    let mut tool = previous
        .cloned()
        .unwrap_or_else(|| json!({"id": update["toolCallId"]}));
    let name = update["name"].as_str().or(update["title"].as_str());
    if let Some(name) = name {
        tool["name"] = json!(name);
    }
    let input = if update["rawInput"].is_null() {
        &update["args"]
    } else {
        &update["rawInput"]
    };
    if !input.is_null() {
        tool["input"] = input.clone();
    }
    if let Some(status) = update["status"].as_str() {
        tool["status"] = json!(status);
    }
    let output = match &update["rawOutput"] {
        Value::String(text) => Some(text.clone()),
        Value::Null => update["content"].as_array().map(|blocks| {
            blocks
                .iter()
                .filter_map(|block| block["content"]["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        }),
        other => Some(other.to_string()),
    };
    if let Some(output) = output.filter(|text| !text.is_empty()) {
        tool["output"] = json!(super::clip(&output, 1500));
    }
    tool
}

/// A minimal blocking JSON-RPC client for `agy acp` (newline-delimited JSON).
struct Acp {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<Value>,
    next_id: u64,
}

impl Acp {
    fn start(binary: &Path) -> Result<Self, String> {
        let home = crate::platform::home_dir()?;
        let mut child = Command::new(binary)
            .arg("acp")
            .current_dir(home)
            .env("PATH", crate::platform::child_path(binary))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("cannot start agy acp: {error}"))?;
        let stdout = child.stdout.take().ok_or("agy acp has no stdout")?;
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
                    if send.send(value).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Self {
            stdin: child.stdin.take(),
            child,
            lines,
            next_id: 1,
        })
    }

    fn send(&mut self, message: &Value) -> Result<(), String> {
        let stdin = self.stdin.as_mut().ok_or("agy acp closed its input")?;
        writeln!(stdin, "{message}")
            .and_then(|()| stdin.flush())
            .map_err(|error| format!("agy acp: {error}"))
    }

    /// Sends one request; returns its result and the notifications that came before it.
    fn request(&mut self, method: &str, params: Value) -> Result<(Value, Vec<Value>), String> {
        let id = self.next_id;
        self.next_id += 1;
        self.send(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))?;
        let deadline = Instant::now() + REQUEST_TIMEOUT;
        let mut notes = Vec::new();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let message = match self.lines.recv_timeout(left) {
                Ok(message) => message,
                Err(RecvTimeoutError::Timeout) => {
                    return Err(format!("agy acp didn't answer {method} in time"))
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(format!("agy acp exited during {method}"))
                }
            };
            if message["id"] == id && message.get("method").is_none() {
                if let Some(error) = message.get("error") {
                    return Err(format!(
                        "{method}: {}",
                        error["message"].as_str().unwrap_or("failed")
                    ));
                }
                return Ok((message["result"].clone(), notes));
            }
            match (message.get("method"), message.get("id")) {
                // The agent asking Noai something (permission, files): refuse, nothing runs here.
                (Some(_), Some(request)) => {
                    let request = request.clone();
                    self.send(&json!({"jsonrpc":"2.0","id":request,"error":{"code":-32601,"message":"Noai only reads history"}}))?;
                }
                (Some(_), None) => notes.push(message),
                _ => {}
            }
        }
    }

    /// Collects notifications until one of `kind` arrives for this session, or `wait` passes.
    fn wait_for(&mut self, session: &str, kind: &str, wait: Duration) -> Vec<Value> {
        let deadline = Instant::now() + wait;
        let mut notes = Vec::new();
        while let Ok(message) = self
            .lines
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            if message.get("method").is_none() {
                continue;
            }
            if message.get("id").is_some() {
                let request = message["id"].clone();
                let _ = self.send(&json!({"jsonrpc":"2.0","id":request,"error":{"code":-32601,"message":"Noai only reads history"}}));
                continue;
            }
            let done = message["params"]["sessionId"] == session
                && message["params"]["update"]["sessionUpdate"] == kind;
            notes.push(message);
            if done {
                break;
            }
        }
        notes
    }

    fn stop(mut self) {
        drop(self.stdin.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What `agy acp` 1.5.20 replayed for a one-tool conversation.
    #[test]
    fn replay_becomes_transcript_lines() {
        let session = json!({"sessionId":"d42","cwd":"/code","title":"Read a file","updatedAt":"2026-11-30T01:02:57Z"});
        let updates = [
            json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"Read a.txt"}}),
            json!({"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"Reading it."}}),
            json!({"sessionUpdate":"tool_call","toolCallId":"call_1","name":"read_file","args":{"Path":"/code/a.txt"},"status":"completed","kind":"read","title":"File a.txt","rawInput":{"Path":"/code/a.txt"},"rawOutput":"Showing lines 1-1 of 1\n1: hi","content":[{"type":"content","content":{"type":"text","text":"Showing lines 1-1 of 1\n1: hi"}}]}),
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"h"}}),
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"i"}}),
            json!({"sessionUpdate":"available_commands_update","availableCommands":[]}),
            json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"Thanks"}}),
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Any time."}}),
            json!({"sessionUpdate":"usage_update","used":9456,"size":1048576}),
        ];
        let lines = mirror_lines(&session, &updates);
        let kinds: Vec<_> = lines
            .iter()
            .map(|line| line["type"].as_str().unwrap())
            .collect();
        assert_eq!(
            kinds,
            [
                "session_meta",
                "user",
                "assistant",
                "assistant",
                "user",
                "assistant",
                "context"
            ]
        );
        assert_eq!(lines[0]["title"], "Read a file");
        assert_eq!(lines[1]["text"], "Read a.txt");
        assert_eq!(lines[2]["tools"][0]["name"], "read_file");
        assert_eq!(lines[2]["tools"][0]["status"], "completed");
        assert_eq!(lines[2]["tools"][0]["input"]["Path"], "/code/a.txt");
        assert_eq!(lines[2]["thoughts"][0], "Reading it.");
        assert_eq!(lines[3]["text"], "hi");
        assert_eq!(lines[5]["text"], "Any time.");
        assert_eq!(lines[6]["used"], 9456);
        assert!(lines.iter().all(|line| line["sessionId"] == "d42"));
    }

    #[test]
    fn tool_updates_fill_in_status_and_output() {
        let updates = [
            json!({"sessionUpdate":"tool_call","toolCallId":"t","name":"run_command","rawInput":{"CommandLine":"ls"},"status":"in_progress"}),
            json!({"sessionUpdate":"tool_call_update","toolCallId":"t","status":"failed","content":[{"type":"content","content":{"type":"text","text":"denied"}}]}),
        ];
        let lines = mirror_lines(&json!({"sessionId":"s"}), &updates);
        let tool = &lines[1]["tools"][0];
        assert_eq!(tool["status"], "failed");
        assert_eq!(tool["output"], "denied");
        assert_eq!(tool["input"]["CommandLine"], "ls");
    }

    /// Copies this computer's real Antigravity history into a temporary folder.
    /// Needs `agy` signed in; runs no model. `cargo test antigravity_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn antigravity_real_history_sync() {
        let home = crate::platform::home_dir().unwrap();
        let mirror = std::env::temp_dir().join(format!("noai-agy-{}", std::process::id()));
        sync(&super::super::antigravity::data_dir(&home), &mirror);
        let index = read_index(&mirror);
        assert!(!index.sessions.is_empty(), "no conversations copied");
        for id in index.sessions.keys() {
            let text = fs::read_to_string(mirror.join(format!("{id}.jsonl"))).unwrap();
            println!("--- {id}\n{text}");
        }
        println!("tier: {:?}", index.tier);
        let _ = fs::remove_dir_all(mirror);
    }

    #[test]
    fn latest_turn_thoughts_follow_the_last_user_message() {
        let lines = vec![
            json!({"type":"user","text":"first"}),
            json!({"type":"assistant","thoughts":["old"]}),
            json!({"type":"user","text":"second"}),
            json!({"type":"assistant","thoughts":["plan ", " "]}),
            json!({"type":"assistant","thoughts":["check"]}),
        ];
        assert_eq!(turn_thoughts(&lines), ["plan", "check"]);
    }

    /// Reads a real conversation's latest thinking: `NOAI_AGY_THOUGHTS=id:cwd`.
    #[test]
    #[ignore]
    fn antigravity_real_latest_thoughts() {
        let target = std::env::var("NOAI_AGY_THOUGHTS").expect("NOAI_AGY_THOUGHTS=id:cwd");
        let (id, cwd) = target.split_once(':').unwrap();
        let thoughts = latest_thoughts(id, cwd);
        eprintln!("{thoughts:#?}");
        assert!(!thoughts.is_empty());
    }

    #[test]
    fn only_plain_ids_become_file_names() {
        assert!(safe_id("0679ed61-7624-4427-b4e3-c97693b96fb7"));
        assert!(!safe_id("../x"));
        assert!(!safe_id(""));
    }
}
