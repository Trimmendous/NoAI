//! Amazon Bedrock: chat with any Bedrock model (Claude, Amazon Nova, Llama,
//! Mistral, Qwen, Kimi…) through the AWS CLI's Converse API, using the AWS
//! credentials and region already set up for `aws` (profiles, SSO, env vars).
//!
//! Runs are `aws bedrock-runtime converse --cli-input-json file:///dev/stdin`:
//! the request (model, earlier turns, the new prompt) goes in on stdin and
//! the reply comes back as one pretty-printed JSON document, which `parse_text`
//! collects line by line and reads once it's complete. Converse is stateless,
//! so like Ollama Noai keeps each conversation itself in
//! `<data dir>/agent-history/bedrock/<session>.jsonl`; Sessions, metrics and
//! resumed chats read those files.
//!
//! The models get no tools here: they can't read or change files or run
//! commands, so there is one permission mode and nothing to bypass. To run
//! Claude Code itself on Bedrock, see the Claude agent's account steps.
//! Reading `/dev/stdin` needs macOS or Linux.

use super::{token_event, BoxFuture, Harness, HistoryRoot, Permission, SessionMessage};
use super::{SessionMeta, SessionUsage, TokenKeys, Tokens};
use crate::adapters::{find_binary, JobPermissions, RunEvent, RunRequest};
use crate::local_metrics::{row, FileState};
use crate::providers::{AccountSection, HarnessModel, ProviderUsageSnapshot, SetupStep};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tokio::{process::Command, time::timeout};

const ID: &str = "bedrock";
const LABEL: &str = "Amazon Bedrock";

pub struct Bedrock;

/// Converse `usage`. `inputTokens` excludes prompt-cache reads and writes.
const TOKENS: TokenKeys = TokenKeys {
    input: "inputTokens",
    output: "outputTokens",
    cache_read: "cacheReadInputTokens",
    cache_write: "cacheWriteInputTokens",
    input_includes_cache: true,
};

const PERMISSIONS: &[Permission] = &[Permission {
    id: JobPermissions::ProviderDefault,
    label: "Chat only",
    description: "The model answers in text. Bedrock gives it no tools here, so it can't read or change files or run commands.",
}];

/// A run between `stdin` (the request) and the complete reply.
#[derive(Default)]
struct Turn {
    session: String,
    prompt: String,
    title: String,
    cwd: String,
    model: String,
    buffer: String,
}

static TURNS: Mutex<BTreeMap<String, Turn>> = Mutex::new(BTreeMap::new());

fn turns() -> std::sync::MutexGuard<'static, BTreeMap<String, Turn>> {
    TURNS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Harness for Bedrock {
    fn id(&self) -> &'static str {
        ID
    }
    fn label(&self) -> &'static str {
        LABEL
    }
    fn executable(&self) -> &'static str {
        "aws"
    }
    fn permissions(&self) -> &'static [Permission] {
        PERMISSIONS
    }
    fn read_only(&self) -> JobPermissions {
        JobPermissions::ProviderDefault
    }
    fn bypass_description(&self) -> &'static str {
        "Bedrock models have no tools here, so there is nothing to approve or bypass."
    }

    fn args(&self, _request: &RunRequest) -> Vec<String> {
        [
            "bedrock-runtime",
            "converse",
            "--cli-input-json",
            "file:///dev/stdin",
            "--output",
            "json",
        ]
        .map(str::to_owned)
        .into()
    }

    fn stdin(&self, request: &RunRequest, prompt: &str) -> String {
        let session = session_id(request);
        let (system, prompt) = split_instructions(prompt, &request.prompt);
        let mut messages = session
            .as_deref()
            .and_then(transcript_path)
            .map(|path| history(&path))
            .unwrap_or_default();
        messages.push(json!({"role": "user", "content": [{"text": prompt}]}));
        let model = request
            .model
            .clone()
            .filter(|model| !model.trim().is_empty())
            .unwrap_or_default();
        turns().insert(
            request.run_id.clone(),
            Turn {
                session: session.unwrap_or_default(),
                prompt: prompt.to_owned(),
                title: title(&request.prompt),
                cwd: request.project_path.clone(),
                model: model.clone(),
                buffer: String::new(),
            },
        );
        let mut input = json!({"modelId": model, "messages": messages});
        if let Some(system) = system {
            input["system"] = json!([{"text": system}]);
        }
        format!("{input}\n")
    }

    fn parse_text(&self, request: &RunRequest, line: &str) -> Option<Vec<RunEvent>> {
        // The CLI prints the reply indented over many lines: gather them, and
        // read the document once it parses.
        let complete = {
            let mut turns = turns();
            let turn = turns.entry(request.run_id.clone()).or_insert_with(|| Turn {
                session: session_id(request).unwrap_or_default(),
                model: request.model.clone().unwrap_or_default(),
                ..Turn::default()
            });
            turn.buffer.push_str(line);
            turn.buffer.push('\n');
            if !line.trim_end().ends_with('}') {
                return Some(Vec::new());
            }
            match serde_json::from_str::<Value>(&turn.buffer) {
                Ok(value) => value,
                Err(_) => return Some(Vec::new()), // a nested `}`: keep gathering
            }
        };
        let turn = turns().remove(&request.run_id).unwrap_or_default();
        Some(reply_events(request, &turn, &complete))
    }

    fn parse(&self, _request: &RunRequest, _value: &Value) -> Vec<RunEvent> {
        // Every line goes through `parse_text`.
        Vec::new()
    }

    fn stderr_notice(&self, _request: &RunRequest, line: &str) -> Option<String> {
        explain_error(line)
    }

    fn models(&self) -> BoxFuture<Vec<HarnessModel>> {
        Box::pin(async {
            // Newer models are only reachable through an inference profile
            // (`us.…`, `eu.…`, `global.…`), so those come first.
            let profiles = aws_json(&["bedrock", "list-inference-profiles"]).await;
            let foundation = aws_json(&[
                "bedrock",
                "list-foundation-models",
                "--by-output-modality",
                "TEXT",
                "--by-inference-type",
                "ON_DEMAND",
            ])
            .await;
            model_list(profiles.as_ref(), foundation.as_ref())
        })
    }

    fn usage(&self) -> BoxFuture<ProviderUsageSnapshot> {
        Box::pin(async {
            let mut snapshot = crate::providers::unavailable(
                ID,
                LABEL,
                "Bedrock bills per token through your AWS account, with no usage windows. Noai doesn't read AWS billing.",
            );
            if let Some(arn) = caller_arn().await {
                snapshot.account_label = Some(arn);
                snapshot.plan = Some("Pay as you go".into());
            }
            snapshot
        })
    }

    fn identity(&self) -> BoxFuture<Option<String>> {
        Box::pin(caller_arn())
    }

    fn account_guide(&self) -> Vec<AccountSection> {
        vec![
            AccountSection::new(
                "Check the account",
                "Noai uses the AWS CLI's own credentials and region (a profile, SSO or environment variables).",
                vec![
                    SetupStep::run("See which AWS identity the CLI uses.", "aws sts get-caller-identity"),
                    SetupStep::run("See the region it uses.", "aws configure get region"),
                ],
            ),
            AccountSection::new(
                "Change account",
                "Sign in with another profile or SSO. Noai uses it from the next run.",
                vec![
                    SetupStep::run("Set up keys or a profile.", "aws configure"),
                    SetupStep::run("Or sign in with IAM Identity Center (SSO).", "aws sso login"),
                    SetupStep::say("To use a named profile, set AWS_PROFILE before starting Noai, then reinstall the background service so it picks it up."),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            AccountSection::new(
                "Configure",
                "Models must be enabled for your account in the Bedrock console's Model access page, in the region the CLI uses. Noai lists the models and inference profiles the CLI reports.",
                vec![
                    SetupStep::run("List the inference profiles you can call.", "aws bedrock list-inference-profiles"),
                    SetupStep::say("Pick a model in Noai. Newer models need their inference profile ID, such as us.anthropic.… or global.…"),
                ],
            ),
            AccountSection::new(
                "Sign out",
                "Ends the CLI's SSO session. Bedrock runs stop with a sign-in error until you sign in again.",
                vec![SetupStep::run("Sign out of SSO.", "aws sso logout")],
            ),
        ]
    }

    fn history_roots(&self, _home: &Path) -> Vec<HistoryRoot> {
        history_dir()
            .map(|path| HistoryRoot {
                path,
                archived: false,
            })
            .into_iter()
            .collect()
    }

    fn session_meta(&self, line: &Value) -> SessionMeta {
        match line["type"].as_str() {
            Some("session_meta") => SessionMeta {
                session_id: line["sessionId"].as_str().map(str::to_owned),
                title: line["title"].as_str().map(str::to_owned),
                project_path: line["cwd"].as_str().map(str::to_owned),
                model: None,
            },
            Some("assistant") => SessionMeta {
                model: line["model"].as_str().map(str::to_owned),
                ..SessionMeta::default()
            },
            _ => SessionMeta::default(),
        }
    }

    fn session_message(&self, line: &Value) -> Option<SessionMessage> {
        let role = match line["type"].as_str()? {
            role @ ("user" | "assistant") => role,
            _ => return None,
        };
        let activities = line["thinking"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .map(|text| vec![json!({"kind": "thinking", "text": text})])
            .unwrap_or_default();
        Some(SessionMessage {
            role: role.into(),
            text: line["text"].as_str().unwrap_or("").to_owned(),
            activities,
        })
    }

    fn session_usage(&self, line: &Value, usage: &mut SessionUsage) {
        if line["type"] != "assistant" {
            return;
        }
        if let (Some(id), Some(tokens)) = (line["id"].as_str(), saved_tokens(line)) {
            usage.calls.insert(id.to_owned(), tokens);
            usage.context_used = Some(tokens.total());
        }
    }

    fn metrics_line(&self, v: &Value, s: &mut FileState) {
        if let Some(session) = v["sessionId"].as_str() {
            s.session = session.into();
        }
        if v["type"] != "assistant" {
            return;
        }
        let (Some(call), Some(at), Some(tokens)) = (
            v["id"].as_str(),
            v["timestamp"]
                .as_str()
                .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                .map(|at| at.timestamp()),
            saved_tokens(v),
        ) else {
            return;
        };
        if let Some(model) = v["model"].as_str() {
            s.model = model.into();
        }
        let id = format!("local:{ID}:{call}");
        let mut r = row(&id, ID, &s.session, &s.model, at, "usage");
        r["usage"] = json!({"kind":"tokens","scope":"turn","inputTokens":tokens.input + tokens.cache_read + tokens.cache_write,"outputTokens":tokens.output,"cacheReadTokens":tokens.cache_read});
        s.rows.insert(id, r);
    }
}

/// Events for a complete Converse reply (or the error document the CLI printed).
fn reply_events(request: &RunRequest, turn: &Turn, reply: &Value) -> Vec<RunEvent> {
    let mut events = Vec::new();
    if !turn.session.is_empty() {
        let mut event = RunEvent::new(request, "session", None);
        event.resume_id = Some(turn.session.clone());
        events.push(event);
    }
    let blocks = reply["output"]["message"]["content"].as_array();
    let Some(blocks) = blocks else {
        let message = reply["message"]
            .as_str()
            .or(reply["Message"].as_str())
            .unwrap_or("Bedrock returned no reply.");
        events.push(RunEvent::new(request, "error", Some(message.to_owned())));
        return events;
    };
    let mut text = Vec::new();
    let mut thinking = Vec::new();
    for block in blocks {
        if let Some(part) = block["text"].as_str() {
            text.push(part.to_owned());
        }
        if let Some(part) = block["reasoningContent"]["reasoningText"]["text"].as_str() {
            thinking.push(part.to_owned());
        }
    }
    let (text, thinking) = (text.join("\n\n"), thinking.join("\n\n"));
    if !thinking.trim().is_empty() {
        events.push(RunEvent::new(
            request,
            "reasoning",
            Some(thinking.trim().to_owned()),
        ));
    }
    if !text.trim().is_empty() {
        events.push(RunEvent::new(request, "text", Some(text.trim().to_owned())));
    }
    if let Some(mut event) = token_event(request, &reply["usage"], &TOKENS, false, false) {
        event.model = Some(turn.model.clone()).filter(|model| !model.is_empty());
        events.push(event);
    }
    match reply["stopReason"].as_str().unwrap_or("") {
        "max_tokens" => events.push(RunEvent::new(
            request,
            "notice",
            Some("The reply stopped at the model's length limit, so it may be cut short.".into()),
        )),
        "guardrail_intervened" | "content_filtered" => events.push(RunEvent::new(
            request,
            "safeguard",
            Some("A Bedrock guardrail or content filter stopped part of this reply.".into()),
        )),
        _ => {}
    }
    if let Some(path) = transcript_path(&turn.session) {
        save_turn(&path, request, turn, text.trim(), thinking.trim(), reply);
    }
    events
}

/// Plain-English help for the AWS CLI's common errors.
fn explain_error(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if lower.contains("unable to locate credentials") || lower.contains("no credentials") {
        Some("The AWS CLI has no credentials. Run `aws configure` or `aws sso login`, then try again.".into())
    } else if lower.contains("expiredtoken")
        || lower.contains("token has expired")
        || lower.contains("sso session")
    {
        Some("Your AWS sign-in has expired. Run `aws sso login` (or refresh your keys), then try again.".into())
    } else if lower.contains("on-demand throughput") || lower.contains("inference profile") {
        Some("This model needs its inference profile ID (for example us.… or global.… instead of the bare model ID). Pick it from the model list.".into())
    } else if lower.contains("accessdeniedexception")
        || lower.contains("don't have access to the model")
    {
        Some("This AWS account can't use that model in this region. Enable it in the Bedrock console's Model access page, or pick another model.".into())
    } else if lower.contains("modelid")
        && (lower.contains("invalid length") || lower.contains("must not be"))
    {
        Some("Choose a Bedrock model first: Bedrock has no default model.".into())
    } else if lower.contains("could not connect to the endpoint")
        || lower.contains("you must specify a region")
    {
        Some("The AWS CLI has no usable region. Set one with `aws configure set region us-east-1` (or AWS_REGION), then try again.".into())
    } else if lower.contains("throttlingexception") || lower.contains("too many requests") {
        Some("Bedrock is throttling this account (too many requests or tokens per minute). Wait a little, then try again.".into())
    } else {
        None
    }
}

/// `aws … --output json`, parsed; `None` when the CLI is missing or fails.
async fn aws_json(args: &[&str]) -> Option<Value> {
    let binary = find_binary("aws")?;
    let output = timeout(
        Duration::from_secs(20),
        Command::new(&binary)
            .args(args)
            .args(["--output", "json"])
            .env("PATH", crate::platform::child_path(&binary))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

/// The signed-in AWS identity's ARN (never a key).
async fn caller_arn() -> Option<String> {
    aws_json(&["sts", "get-caller-identity"])
        .await?
        .get("Arn")?
        .as_str()
        .map(str::to_owned)
}

/// Active inference profiles, then on-demand text models, without repeats.
fn model_list(profiles: Option<&Value>, foundation: Option<&Value>) -> Vec<HarnessModel> {
    let mut models: Vec<HarnessModel> = Vec::new();
    let mut push = |id: &str, label: String| {
        if !id.is_empty() && !models.iter().any(|model| model.id == id) {
            models.push(HarnessModel {
                id: id.to_owned(),
                label,
                source: "agent",
            });
        }
    };
    for profile in profiles
        .and_then(|value| value["inferenceProfileSummaries"].as_array())
        .into_iter()
        .flatten()
        .filter(|profile| {
            profile["status"]
                .as_str()
                .is_none_or(|status| status == "ACTIVE")
        })
    {
        let id = profile["inferenceProfileId"].as_str().unwrap_or("");
        let name = profile["inferenceProfileName"].as_str().unwrap_or(id);
        push(id, name.to_owned());
    }
    for model in foundation
        .and_then(|value| value["modelSummaries"].as_array())
        .into_iter()
        .flatten()
        .filter(|model| {
            model["modelLifecycle"]["status"]
                .as_str()
                .is_none_or(|status| status == "ACTIVE")
        })
    {
        let id = model["modelId"].as_str().unwrap_or("");
        let label = match (model["providerName"].as_str(), model["modelName"].as_str()) {
            (Some(provider), Some(name)) => format!("{provider} {name}"),
            (_, Some(name)) => name.to_owned(),
            _ => id.to_owned(),
        };
        push(id, label);
    }
    models
}

/// The conversation this run belongs to: the one it resumes, or a new one
/// named after the run. `None` for IDs that aren't safe as a file name.
fn session_id(request: &RunRequest) -> Option<String> {
    let id = request
        .resume_id
        .clone()
        .unwrap_or_else(|| format!("{ID}-{}", request.run_id));
    let safe = !id.is_empty()
        && id.len() <= 200
        && !id.starts_with('.')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    safe.then_some(id)
}

fn history_dir() -> Option<PathBuf> {
    crate::platform::app_data_dir()
        .ok()
        .map(|dir| dir.join("agent-history").join(ID))
}

fn transcript_path(session: &str) -> Option<PathBuf> {
    if session.is_empty() {
        return None;
    }
    history_dir().map(|dir| dir.join(format!("{session}.jsonl")))
}

/// Earlier turns as Converse messages. Only complete exchanges are sent
/// (a question with a non-empty answer), since Converse needs the roles to
/// alternate, starting with the user.
fn history(path: &Path) -> Vec<Value> {
    let Ok(file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let lines: Vec<Value> = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
        .collect();
    exchanges(&lines)
}

fn exchanges(lines: &[Value]) -> Vec<Value> {
    let mut messages = Vec::new();
    let mut question: Option<&str> = None;
    for line in lines {
        match line["type"].as_str() {
            Some("user") => question = line["text"].as_str(),
            Some("assistant") => {
                let answer = line["text"].as_str().unwrap_or("");
                if let Some(asked) = question.take().filter(|asked| !asked.trim().is_empty()) {
                    if !answer.trim().is_empty() {
                        messages.push(json!({"role": "user", "content": [{"text": asked}]}));
                        messages.push(json!({"role": "assistant", "content": [{"text": answer}]}));
                    }
                }
            }
            _ => {}
        }
    }
    messages
}

fn save_turn(
    path: &Path,
    request: &RunRequest,
    turn: &Turn,
    text: &str,
    thinking: &str,
    reply: &Value,
) {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut lines = Vec::new();
    if !path.exists() {
        lines.push(json!({"type":"session_meta","sessionId":turn.session,"title":turn.title,"cwd":turn.cwd,"timestamp":now}));
    }
    lines.push(json!({"type":"user","sessionId":turn.session,"text":turn.prompt,"timestamp":now}));
    let usage = &reply["usage"];
    lines.push(json!({
        "type": "assistant",
        "sessionId": turn.session,
        "id": request.run_id,
        "model": turn.model,
        "text": text,
        "thinking": thinking,
        "timestamp": now,
        "stopReason": reply["stopReason"],
        "durationMs": reply["metrics"]["latencyMs"],
        "tokens": {
            "input": usage["inputTokens"],
            "cacheRead": usage["cacheReadInputTokens"],
            "cacheWrite": usage["cacheWriteInputTokens"],
            "output": usage["outputTokens"],
        },
    }));
    let Some(dir) = path.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = file.write_all(text.as_bytes());
    }
}

/// A saved reply's tokens. Converse's `inputTokens` already excludes the cache.
fn saved_tokens(line: &Value) -> Option<Tokens> {
    let tokens = &line["tokens"];
    Some(Tokens {
        input: tokens["input"].as_u64()?,
        cache_read: tokens["cacheRead"].as_u64().unwrap_or(0),
        cache_write: tokens["cacheWrite"].as_u64().unwrap_or(0),
        output: tokens["output"].as_u64()?,
    })
}

/// Splits Noai's instructions off the front of the prompt it sends, leaving
/// what the user asked; the instructions become the system prompt.
fn split_instructions<'a>(sent: &'a str, asked: &'a str) -> (Option<&'a str>, &'a str) {
    match sent.strip_suffix(asked) {
        Some(head) if !asked.trim().is_empty() && !head.trim().is_empty() => {
            (Some(head.trim()), asked)
        }
        _ => (None, sent),
    }
}

/// The session's name: the first line of what the user asked, shortened.
fn title(prompt: &str) -> String {
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    if line.chars().count() > 80 {
        format!("{}…", line.chars().take(79).collect::<String>())
    } else {
        line.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(run: &str) -> RunRequest {
        RunRequest {
            run_id: run.into(),
            conversation_id: "c".into(),
            harness: ID.into(),
            model: Some("us.anthropic.claude-sonnet-5-5".into()),
            project_path: "/p".into(),
            prompt: "Say hi".into(),
            resume_id: Some("not a safe id/..".into()),
            auto_resume: false,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        }
    }

    #[test]
    fn request_carries_model_system_and_prompt() {
        let r = request("bedrock-test-request");
        let sent = Bedrock.stdin(&r, "Standing instructions.\n\nSay hi");
        let input: Value = serde_json::from_str(sent.trim()).unwrap();
        assert_eq!(input["modelId"], "us.anthropic.claude-sonnet-5-5");
        assert_eq!(input["system"][0]["text"], "Standing instructions.");
        let messages = input["messages"].as_array().unwrap();
        assert_eq!(messages.last().unwrap()["content"][0]["text"], "Say hi");
        turns().remove(&r.run_id);
    }

    #[test]
    fn pretty_printed_reply_is_read_once_complete() {
        // An unsafe resume ID keeps this test from writing a transcript.
        let r = request("bedrock-test-reply");
        let reply = json!({
            "output": {"message": {"role": "assistant", "content": [
                {"reasoningContent": {"reasoningText": {"text": "Greet them."}}},
                {"text": "Hi!"}
            ]}},
            "stopReason": "end_turn",
            "usage": {"inputTokens": 10, "outputTokens": 3, "totalTokens": 23, "cacheReadInputTokens": 8, "cacheWriteInputTokens": 2},
            "metrics": {"latencyMs": 420}
        });
        let pretty = serde_json::to_string_pretty(&reply).unwrap();
        let mut events = Vec::new();
        let lines: Vec<&str> = pretty.lines().collect();
        for (index, line) in lines.iter().enumerate() {
            let batch = Bedrock.parse_text(&r, line).expect("every line is handled");
            if index + 1 < lines.len() {
                assert!(batch.is_empty(), "nothing until the document is complete");
            }
            events.extend(batch);
        }
        let kinds: Vec<_> = events.iter().map(|event| event.kind).collect();
        assert_eq!(kinds, ["reasoning", "text", "usage"]);
        assert_eq!(events[1].text.as_deref(), Some("Hi!"));
        let usage = events[2].usage.as_ref().unwrap();
        assert_eq!(usage["inputTokens"], 20);
        assert_eq!(usage["cacheReadTokens"], 8);
    }

    #[test]
    fn history_sends_only_complete_alternating_exchanges() {
        let lines = [
            json!({"type":"session_meta"}),
            json!({"type":"user","text":"First"}),
            json!({"type":"assistant","text":"Answer one"}),
            json!({"type":"user","text":"Unanswered"}),
            json!({"type":"assistant","text":""}),
            json!({"type":"user","text":"Second"}),
            json!({"type":"assistant","text":"Answer two"}),
        ];
        let roles: Vec<_> = exchanges(&lines)
            .iter()
            .map(|m| m["role"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(roles, ["user", "assistant", "user", "assistant"]);
    }

    #[test]
    fn models_prefer_active_profiles_without_repeats() {
        let profiles = json!({"inferenceProfileSummaries":[
            {"inferenceProfileId":"us.anthropic.claude-x","inferenceProfileName":"US Claude X","status":"ACTIVE"},
            {"inferenceProfileId":"us.old","inferenceProfileName":"Old","status":"LEGACY"}
        ]});
        let foundation = json!({"modelSummaries":[
            {"modelId":"amazon.nova-pro-v1:0","modelName":"Nova Pro","providerName":"Amazon","modelLifecycle":{"status":"ACTIVE"}},
            {"modelId":"us.anthropic.claude-x","modelName":"Claude X","providerName":"Anthropic"},
            {"modelId":"old.model","modelName":"Old","modelLifecycle":{"status":"LEGACY"}}
        ]});
        let ids: Vec<_> = model_list(Some(&profiles), Some(&foundation))
            .into_iter()
            .map(|m| m.id)
            .collect();
        assert_eq!(ids, ["us.anthropic.claude-x", "amazon.nova-pro-v1:0"]);
    }

    #[test]
    fn common_aws_errors_are_explained() {
        assert!(explain_error("Unable to locate credentials. You can configure credentials by running \"aws configure\".").unwrap().contains("aws configure"));
        assert!(explain_error("An error occurred (ValidationException) when calling the Converse operation: Invocation of model ID x with on-demand throughput isn't supported.").unwrap().contains("inference profile"));
        assert!(explain_error("An error occurred (AccessDeniedException) when calling the Converse operation: You don't have access to the model").unwrap().contains("Model access"));
        assert!(explain_error("all good").is_none());
    }
}
