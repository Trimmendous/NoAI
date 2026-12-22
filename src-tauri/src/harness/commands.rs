//! The agent's own slash commands, for the chat composer's `/` menu. Nothing
//! here names a command: each CLI is asked, so new, renamed or custom commands
//! (and skills) show up as the CLI has them.
//!
//! - Claude Code: the `initialize` control request of its stream-json
//!   protocol answers with `commands` (`name`, `description`, `argumentHint`,
//!   `aliases`). No model call, and with `--no-session-persistence` nothing is
//!   saved. Asked in the chat's project, so its custom commands are included.
//! - ACP agents (Gemini CLI, Antigravity): `initialize`, then `session/new`,
//!   after which the agent sends an `available_commands_update`. No model call,
//!   but some save an empty session, so this runs in a scratch folder of
//!   Noai's (never your project). A chat's own ACP run also reports its
//!   commands (a `commands` run event), which adds the project's own ones.
use crate::adapters::find_binary;
use serde::Serialize;
use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// How a CLI lists its commands.
pub enum Probe {
    /// Claude Code's stream-json control protocol, started with these arguments.
    ClaudeControl(&'static [&'static str]),
    /// Agent Client Protocol, started with these arguments.
    Acp(&'static [&'static str]),
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentCommand {
    pub name: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// What goes after the command, e.g. "<optional instructions>".
    #[serde(skip_serializing_if = "String::is_empty")]
    pub hint: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

const TIMEOUT: Duration = Duration::from_secs(15);
const LIMIT: usize = 500;

fn text(value: &Value, cap: usize) -> String {
    value
        .as_str()
        .unwrap_or("")
        .trim()
        .chars()
        .take(cap)
        .collect()
}

/// A command name the composer can offer: no leading "/", no control characters.
fn name(value: &Value) -> Option<String> {
    let name = text(value, 80);
    let name = name.trim_start_matches('/').to_owned();
    (!name.is_empty() && !name.chars().any(char::is_control)).then_some(name)
}

/// Claude Code's `initialize` response → commands.
pub fn from_claude(response: &Value) -> Vec<AgentCommand> {
    response["commands"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(AgentCommand {
                name: name(&item["name"])?,
                description: text(&item["description"], 300),
                hint: text(&item["argumentHint"], 120),
                aliases: item["aliases"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(name)
                    .collect(),
            })
        })
        .take(LIMIT)
        .collect()
}

/// ACP `availableCommands` → the list as JSON for a `commands` run event.
pub fn from_acp(list: &Value) -> Option<String> {
    let commands = acp_commands(list);
    serde_json::to_string(&commands).ok()
}

fn acp_commands(list: &Value) -> Vec<AgentCommand> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            Some(AgentCommand {
                name: name(&item["name"])?,
                description: text(&item["description"], 300),
                hint: text(&item["input"]["hint"], 120),
                aliases: Vec::new(),
            })
        })
        .take(LIMIT)
        .collect()
}

/// Where ACP probes run: their empty sessions stay out of your projects.
fn scratch() -> Result<PathBuf, String> {
    let dir = crate::platform::app_data_dir()?.join("command-probe");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

/// Asks `harness` for its commands. `Ok(None)`: this agent can't list them.
pub async fn list(
    harness: &str,
    project: Option<&str>,
) -> Result<Option<Vec<AgentCommand>>, String> {
    let agent = crate::harness::require(harness)?;
    let Some(probe) = agent.command_probe() else {
        return Ok(None);
    };
    let binary = find_binary(agent.executable())
        .ok_or_else(|| format!("{} isn't installed", agent.label()))?;
    let (args, cwd, acp) = match probe {
        Probe::ClaudeControl(args) => {
            let project = project
                .map(PathBuf::from)
                .filter(|path| path.is_dir())
                .map_or_else(scratch, Ok)?;
            (args, project, false)
        }
        Probe::Acp(args) => (args, scratch()?, true),
    };
    let mut command = tokio::process::Command::new(&binary);
    command
        .args(args)
        .current_dir(&cwd)
        .env("PATH", crate::platform::child_path(&binary))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::platform::isolate_process_group(command.as_std_mut());
    let mut child = command
        .spawn()
        .map_err(|error| format!("Cannot start {}: {error}", agent.label()))?;
    let mut stdin = child.stdin.take().ok_or("No stdin")?;
    let stdout = child.stdout.take().ok_or("No stdout")?;
    let mut lines = BufReader::new(stdout).lines();
    let send = |value: Value| format!("{value}\n");
    let first = if acp {
        send(
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}}),
        )
    } else {
        send(
            json!({"type":"control_request","request_id":"noai-commands","request":{"subtype":"initialize"}}),
        )
    };
    let pid = child.id();
    let result = tokio::time::timeout(TIMEOUT, async {
        stdin.write_all(first.as_bytes()).await.map_err(|e| e.to_string())?;
        stdin.flush().await.map_err(|e| e.to_string())?;
        let mut session_ready = false;
        loop {
            // Once the session is open the list comes at once; an agent that
            // has none says nothing, so don't wait the full timeout for it.
            let next = if session_ready {
                match tokio::time::timeout(Duration::from_secs(4), lines.next_line()).await {
                    Ok(line) => line,
                    Err(_) => return Ok(Vec::new()),
                }
            } else {
                lines.next_line().await
            };
            let Some(line) = next.map_err(|e| e.to_string())? else {
                break;
            };
            let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            if !acp {
                if value["type"] == "control_response"
                    && value["response"]["request_id"] == "noai-commands"
                {
                    if value["response"]["subtype"] == "error" {
                        return Err(text(&value["response"]["error"], 300));
                    }
                    return Ok(from_claude(&value["response"]["response"]));
                }
                continue;
            }
            if value["id"] == 1 {
                if value.get("error").is_some() {
                    return Err(text(&value["error"]["message"], 300));
                }
                let new = send(json!({"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":cwd,"mcpServers":[]}}));
                stdin.write_all(new.as_bytes()).await.map_err(|e| e.to_string())?;
                stdin.flush().await.map_err(|e| e.to_string())?;
            } else if value["id"] == 2 {
                if value.get("error").is_some() {
                    return Err(text(&value["error"]["message"], 300));
                }
                session_ready = true;
            } else if value["method"] == "session/update"
                && value["params"]["update"]["sessionUpdate"] == "available_commands_update"
            {
                return Ok(acp_commands(&value["params"]["update"]["availableCommands"]));
            } else if value.get("id").is_some() && value.get("method").is_some() {
                // A request we don't serve (files, permissions): refuse it.
                let refuse = send(json!({"jsonrpc":"2.0","id":value["id"],"error":{"code":-32601,"message":"Not supported"}}));
                let _ = stdin.write_all(refuse.as_bytes()).await;
            }
        }
        Err("It closed without listing its commands.".to_owned())
    })
    .await;
    if let Some(pid) = pid {
        crate::platform::kill_process_tree(pid);
    }
    let _ = child.kill().await;
    match result {
        Ok(Ok(commands)) => Ok(Some(commands)),
        Ok(Err(error)) => Err(error),
        Err(_) => Err(format!(
            "{} took too long to list its commands.",
            agent.label()
        )),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandList {
    pub commands: Vec<AgentCommand>,
    /// The commands only run in chats that ask you before acting (those talk
    /// ACP); with permissions bypassed the text goes to the model as a message.
    pub asking_only: bool,
}

/// The chat composer's `/` menu: the agent's commands, or `null` when it can't list them.
#[tauri::command]
pub async fn get_agent_commands(
    harness: String,
    project: Option<String>,
) -> Result<Option<CommandList>, String> {
    let asking_only = crate::harness::get(&harness)
        .and_then(|agent| agent.command_probe())
        .is_some_and(|probe| matches!(probe, Probe::Acp(_)));
    Ok(list(&harness, project.as_deref())
        .await?
        .map(|commands| CommandList {
            commands,
            asking_only,
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_commands_keep_hints_and_aliases() {
        // Trimmed from Claude Code 2.1's `initialize` response.
        let response = json!({"commands":[
            {"name":"compact","description":"Free up context by summarizing the conversation so far","argumentHint":"<optional custom summarization instructions>","builtin":true},
            {"name":"clear","description":"Start a new session with empty context","argumentHint":"[name]","aliases":["reset","new"]},
            {"name":"/my-skill","description":"From ~/.claude/skills"},
            {"name":"","description":"no name"},
        ]});
        let commands = from_claude(&response);
        assert_eq!(commands.len(), 3);
        assert_eq!(
            commands[0].hint,
            "<optional custom summarization instructions>"
        );
        assert_eq!(commands[1].aliases, ["reset", "new"]);
        assert_eq!(commands[2].name, "my-skill");
    }

    #[test]
    fn acp_commands_become_a_run_event_list() {
        // Gemini CLI 0.73's `available_commands_update`.
        let list = json!([{"name":"memory","description":"Manage memory."},{"name":"memory show","description":"Shows the current memory contents."},{"name":"init","description":"Analyzes the project","input":{"hint":"[focus]"}}]);
        let parsed: Vec<Value> = serde_json::from_str(&from_acp(&list).unwrap()).unwrap();
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[1]["name"], "memory show");
        assert_eq!(parsed[2]["hint"], "[focus]");
        assert_eq!(from_acp(&json!(null)).as_deref(), Some("[]"));
    }

    /// Free: no model call. `cargo test live_agent_commands -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_agent_commands() {
        for harness in ["claude", "gemini", "antigravity"] {
            match list(harness, None).await {
                Ok(Some(commands)) => println!(
                    "{harness}: {} commands, e.g. {:?}",
                    commands.len(),
                    commands.iter().take(5).map(|c| &c.name).collect::<Vec<_>>()
                ),
                Ok(None) => println!("{harness}: can't list commands"),
                Err(error) => println!("{harness}: {error}"),
            }
        }
    }
}
