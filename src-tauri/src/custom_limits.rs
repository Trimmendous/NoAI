//! Limits you set yourself on an agent (Accounts › ⋯ › Set limits): a token
//! cap, a request cap or both, over a window that resets on your schedule,
//! optionally for one model, with token types weighted as you like.
//!
//! Usage is counted from the local history the daemon already imports
//! (`local_metrics`), so it covers chats, jobs and the agent's own app. Each
//! cap becomes a usage window on the account card; a job waits while one of
//! its agent's limits is used up, and a chat gets a notice.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Mutex,
};

/// How much each kind of token counts. Input includes cached input in the
/// agents' reports, so `input` applies to the uncached part only.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Weights {
    pub input: f64,
    pub cached: f64,
    pub output: f64,
}

impl Default for Weights {
    fn default() -> Self {
        Self {
            input: 1.0,
            cached: 1.0,
            output: 1.0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub id: String,
    /// Only this model's usage counts (matched loosely: `qwen3` covers `qwen3:0.6b`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requests: Option<u64>,
    /// Window length in seconds (5 hours, a day, a week, or your own).
    pub every_seconds: u64,
    /// A moment a window starts; windows repeat every `every_seconds` from it.
    /// "Reset now" moves it to now.
    pub anchor: u64,
    #[serde(default)]
    pub weights: Weights,
}

type Config = HashMap<String, Vec<Limit>>;

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> Result<PathBuf, String> {
    Ok(crate::platform::app_data_dir()?.join("custom-limits.json"))
}

pub fn load() -> Config {
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read()
}

fn read() -> Config {
    path()
        .ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write(config: &Config) -> Result<(), String> {
    let path = path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(config).map_err(|error| error.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temp, bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&temp, &path).map_err(|error| error.to_string())
}

fn check(limit: &Limit) -> Result<(), String> {
    if limit.tokens.is_none() && limit.requests.is_none() {
        return Err("Set a token limit, a request limit or both.".into());
    }
    if limit.tokens == Some(0) || limit.requests == Some(0) {
        return Err("A limit must be more than zero.".into());
    }
    if !(60..=366 * 86_400).contains(&limit.every_seconds) {
        return Err("A window lasts between a minute and a year.".into());
    }
    let weights = [
        limit.weights.input,
        limit.weights.cached,
        limit.weights.output,
    ];
    if weights
        .iter()
        .any(|w| !w.is_finite() || *w < 0.0 || *w > 1000.0)
    {
        return Err("Token weights go from 0 to 1000.".into());
    }
    Ok(())
}

/// Replaces an agent's limits (an empty list removes them).
pub fn set(harness: &str, limits: Vec<Limit>) -> Result<Vec<Limit>, String> {
    crate::harness::get(harness).ok_or("Unknown agent")?;
    if limits.len() > 20 {
        return Err("At most 20 limits per agent.".into());
    }
    for limit in &limits {
        check(limit)?;
    }
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut config = read();
    if limits.is_empty() {
        config.remove(harness);
    } else {
        config.insert(harness.to_owned(), limits.clone());
    }
    write(&config)?;
    Ok(limits)
}

/// Starts a fresh window now: usage so far no longer counts.
pub fn reset(harness: &str, id: &str, now: u64) -> Result<(), String> {
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut config = read();
    let limit = config
        .get_mut(harness)
        .and_then(|limits| limits.iter_mut().find(|limit| limit.id == id))
        .ok_or("That limit no longer exists.")?;
    limit.anchor = now;
    write(&config)
}

/// The window `now` falls in: `[start, end)`.
pub fn period(limit: &Limit, now: u64) -> (u64, u64) {
    let every = limit.every_seconds.max(60);
    if now < limit.anchor {
        // The first window starts later; the one before it is still running.
        let back = (limit.anchor - now).div_ceil(every);
        let start = limit.anchor - back * every;
        return (start, start + every);
    }
    let start = limit.anchor + (now - limit.anchor) / every * every;
    (start, start + every)
}

/// One model call's tokens, from a usage record. Session totals are turned
/// into differences, as on the Dashboard (`core/metrics.js normalizeMetrics`).
#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Call {
    pub at: u64,
    pub input: u64,
    pub cached: u64,
    pub output: u64,
}

pub fn calls(records: &[Value], harness: &str, model: Option<&str>) -> Vec<Call> {
    let mut rows: Vec<&Value> = records
        .iter()
        .filter(|record| record["harness"].as_str() == Some(harness))
        .filter(|record| record["usage"]["kind"] == "tokens")
        .collect();
    rows.sort_by_key(|record| record["at"].as_u64().unwrap_or(0));
    let wanted = model.map(str::to_ascii_lowercase);
    let mut seen = HashSet::new();
    let mut counters: HashMap<String, [u64; 3]> = HashMap::new();
    let mut out = Vec::new();
    for record in rows {
        let id = record["id"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| record["id"].as_u64().map(|id| id.to_string()))
            .unwrap_or_else(|| format!("{}:{}", record["runId"], record["eventId"]));
        if !seen.insert(id) {
            continue;
        }
        let usage = &record["usage"];
        let (Some(input), Some(output)) = (
            usage["inputTokens"].as_u64(),
            usage["outputTokens"].as_u64(),
        ) else {
            continue;
        };
        let cached = usage["cacheReadTokens"].as_u64().unwrap_or(0);
        let mut counts = [input, output, cached];
        let record_model = record["model"].as_str().unwrap_or("");
        if usage["scope"] == "session" {
            let session = record["sessionId"]
                .as_str()
                .or_else(|| record["runId"].as_str())
                .unwrap_or("");
            let per_model = if usage["perModel"] == true {
                record_model
            } else {
                ""
            };
            let key = format!("{session}\n{per_model}");
            let prior = counters.insert(key, counts);
            match prior {
                Some(prior) => {
                    for (value, before) in counts.iter_mut().zip(prior) {
                        if *value >= before {
                            *value -= before;
                        }
                    }
                }
                // A resumed session's first total covers turns before it.
                None if usage["resumed"] == true => continue,
                None => {}
            }
        }
        if let Some(wanted) = &wanted {
            if !record_model.to_ascii_lowercase().contains(wanted.as_str()) {
                continue;
            }
        }
        let cached = counts[2].min(counts[0]);
        out.push(Call {
            at: record["at"].as_u64().unwrap_or(0),
            input: counts[0] - cached,
            cached,
            output: counts[1],
        });
    }
    out
}

/// Weighted tokens and requests in `[start, end)`.
pub fn used(calls: &[Call], weights: &Weights, start: u64, end: u64) -> (f64, u64) {
    calls
        .iter()
        .filter(|call| call.at >= start && call.at < end)
        .fold((0.0, 0), |(tokens, requests), call| {
            (
                tokens
                    + call.input as f64 * weights.input
                    + call.cached as f64 * weights.cached
                    + call.output as f64 * weights.output,
                requests + 1,
            )
        })
}

fn name(limit: &Limit) -> String {
    let base = crate::providers::window_label(limit.every_seconds).replace(" limit", "");
    match &limit.model {
        Some(model) => format!("Your {} limit for {model}", base.to_lowercase()),
        None => format!("Your {} limit", base.to_lowercase()),
    }
}

/// Each cap as a usage window, with the id of the limit it comes from. `None`
/// gives them all (the account card); `Some(model)` those that apply to a run
/// on that model, `Some("")` meaning the agent's default.
pub fn windows(
    harness: &str,
    model: Option<&str>,
    records: &[Value],
    now: u64,
) -> Vec<(String, crate::providers::ProviderUsageWindow)> {
    let config = load();
    config
        .get(harness)
        .map(|limits| windows_for(limits, harness, model, records, now))
        .unwrap_or_default()
}

fn windows_for(
    limits: &[Limit],
    harness: &str,
    model: Option<&str>,
    records: &[Value],
    now: u64,
) -> Vec<(String, crate::providers::ProviderUsageWindow)> {
    let mut out = Vec::new();
    for limit in limits {
        // A job on another model isn't held by a model's own limit, nor is
        // one with no model chosen (which model runs is the agent's call).
        if let (Some(wanted), Some(job)) = (&limit.model, model) {
            if job.is_empty()
                || !job
                    .to_ascii_lowercase()
                    .contains(&wanted.to_ascii_lowercase())
            {
                continue;
            }
        }
        let (start, end) = period(limit, now);
        let calls = calls(records, harness, limit.model.as_deref());
        let (tokens, requests) = used(&calls, &limit.weights, start, end);
        let mut push = |kind: &'static str, used: f64, cap: u64| {
            out.push((
                limit.id.clone(),
                crate::providers::ProviderUsageWindow {
                    label: format!("{} · {kind}", name(limit)),
                    unit: Some(kind),
                    used_percent: Some((used / cap as f64 * 100.0).min(100.0)),
                    remaining: Some((cap as f64 - used).max(0.0)),
                    limit: Some(cap as f64),
                    resets_at: Some(end),
                    window_seconds: Some(limit.every_seconds),
                    expired: false,
                },
            ))
        };
        if let Some(cap) = limit.tokens {
            push("tokens", tokens, cap);
        }
        if let Some(cap) = limit.requests {
            push("requests", requests as f64, cap);
        }
    }
    out
}

/// The latest reset among this agent's used-up limits, and why.
pub fn hold(
    harness: &str,
    model: Option<&str>,
    records: &[Value],
    now: u64,
) -> Option<(u64, String)> {
    used_up(windows(
        harness,
        Some(model.unwrap_or_default()),
        records,
        now,
    ))
}

fn used_up(windows: Vec<(String, crate::providers::ProviderUsageWindow)>) -> Option<(u64, String)> {
    windows
        .into_iter()
        .map(|(_, window)| window)
        .filter(|window| window.used_percent.is_some_and(|used| used >= 100.0))
        .filter_map(|window| Some((window.resets_at?, window.label)))
        .max_by_key(|(at, _)| *at)
}

/// Every agent's limits with their windows now, for the Accounts page.
pub fn report(metrics: &Value, now: u64) -> Value {
    let records = metrics["records"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let config = load();
    let mut out = serde_json::Map::new();
    for (harness, limits) in &config {
        let windows: Vec<Value> = windows(harness, None, records, now)
            .into_iter()
            .map(|(id, window)| {
                let mut value = serde_json::to_value(window).unwrap_or_default();
                value["limitId"] = Value::String(id);
                value
            })
            .collect();
        out.insert(
            harness.clone(),
            serde_json::json!({"limits": limits, "windows": windows}),
        );
    }
    Value::Object(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn limit(every: u64, anchor: u64) -> Limit {
        Limit {
            id: "a".into(),
            model: None,
            tokens: Some(1000),
            requests: Some(3),
            every_seconds: every,
            anchor,
            weights: Weights::default(),
        }
    }

    #[test]
    fn windows_repeat_from_the_anchor() {
        let five = limit(5 * 3600, 1_000_000);
        assert_eq!(period(&five, 1_000_000), (1_000_000, 1_018_000));
        assert_eq!(period(&five, 1_020_000), (1_018_000, 1_036_000));
        // Before the anchor: the window that ends at it.
        assert_eq!(period(&five, 999_000), (982_000, 1_000_000));
    }

    #[test]
    fn session_totals_become_differences_and_weights_apply() {
        let records = vec![
            json!({"id":1,"at":100,"harness":"ollama","model":"qwen3:0.6b","sessionId":"s","usage":{"kind":"tokens","scope":"turn","inputTokens":100,"outputTokens":10,"cacheReadTokens":40}}),
            json!({"id":2,"at":110,"harness":"codex","model":"gpt","sessionId":"x","usage":{"kind":"tokens","scope":"session","inputTokens":50,"outputTokens":5}}),
            json!({"id":3,"at":120,"harness":"codex","model":"gpt","sessionId":"x","usage":{"kind":"tokens","scope":"session","inputTokens":80,"outputTokens":9}}),
            json!({"id":3,"at":120,"harness":"codex","model":"gpt","sessionId":"x","usage":{"kind":"tokens","scope":"session","inputTokens":80,"outputTokens":9}}),
            json!({"id":4,"at":130,"harness":"ollama","model":"llama3","usage":{"kind":"tokens","scope":"turn","inputTokens":5,"outputTokens":5}}),
        ];
        let codex = calls(&records, "codex", None);
        assert_eq!(
            codex
                .iter()
                .map(|c| (c.input, c.output))
                .collect::<Vec<_>>(),
            [(50, 5), (30, 4)]
        );
        let qwen = calls(&records, "ollama", Some("qwen3"));
        assert_eq!(
            qwen,
            [Call {
                at: 100,
                input: 60,
                cached: 40,
                output: 10
            }]
        );
        let weights = Weights {
            input: 1.0,
            cached: 0.1,
            output: 4.0,
        };
        assert_eq!(used(&qwen, &weights, 0, 200), (60.0 + 4.0 + 40.0, 1));
        assert_eq!(used(&qwen, &weights, 101, 200), (0.0, 0));
    }

    #[test]
    fn a_used_up_cap_holds_jobs_on_its_model_until_the_window_ends() {
        let records: Vec<Value> = (0..3)
            .map(|i| json!({"id":i,"at":1_000_100 + i,"harness":"ollama","model":"llama3:8b","usage":{"kind":"tokens","scope":"turn","inputTokens":100,"outputTokens":300}}))
            .collect();
        let mut capped = limit(5 * 3600, 1_000_000);
        capped.model = Some("Llama".into());
        capped.tokens = Some(5000);
        let now = 1_000_200;
        let windows = windows_for(
            &[capped.clone()],
            "ollama",
            Some("llama3:8b"),
            &records,
            now,
        );
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].1.label, "Your 5-hour limit for Llama · tokens");
        assert_eq!(windows[0].1.remaining, Some(3800.0));
        assert_eq!(windows[1].1.used_percent, Some(100.0));
        assert_eq!(
            used_up(windows),
            Some((1_018_000, "Your 5-hour limit for Llama · requests".into()))
        );
        // Another model's job isn't held, and nothing counts once the window resets.
        assert!(windows_for(&[capped.clone()], "ollama", Some("qwen3"), &records, now).is_empty());
        assert!(windows_for(&[capped.clone()], "ollama", Some(""), &records, now).is_empty());
        capped.anchor = now;
        assert_eq!(
            used_up(windows_for(&[capped], "ollama", None, &records, now + 1)),
            None
        );
    }

    #[test]
    fn caps_must_make_sense() {
        let mut bad = limit(3600, 0);
        bad.tokens = None;
        bad.requests = None;
        assert!(check(&bad).is_err());
        bad.tokens = Some(10);
        bad.every_seconds = 5;
        assert!(check(&bad).is_err());
        bad.every_seconds = 3600;
        bad.weights.cached = -1.0;
        assert!(check(&bad).is_err());
        bad.weights.cached = 0.25;
        assert!(check(&bad).is_ok());
    }
}
