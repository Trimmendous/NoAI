use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    env,
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsageWindow {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remaining: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
    /// How long the window lasts, as the provider reports it (a 5-hour or a
    /// weekly limit today, but never assumed). `None` when it isn't reported.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_seconds: Option<u64>,
    /// The saved reading is from before the window's reset time, which has
    /// passed: nothing is used in it now until the agent is used again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub expired: bool,
}

/// Readings are only taken when an agent runs, so a window can reset with no
/// new reading. Once its reset time has passed, it counts as unused.
pub fn expire_windows(snapshots: &mut [ProviderUsageSnapshot], now: u64) {
    for window in snapshots
        .iter_mut()
        .flat_map(|snapshot| snapshot.windows.iter_mut())
    {
        if window.resets_at.is_some_and(|at| at <= now) {
            window.used_percent = window.used_percent.map(|_| 0.0);
            window.remaining = window.limit.or(window.remaining);
            window.resets_at = None;
            window.expired = true;
        }
    }
}

/// "5-hour limit", "Weekly limit", "3-day limit" from a window's length.
pub fn window_label(seconds: u64) -> String {
    const HOUR: u64 = 3_600;
    const DAY: u64 = 86_400;
    match seconds {
        s if s == 7 * DAY => "Weekly limit".into(),
        s if s == DAY => "Daily limit".into(),
        s if s % (7 * DAY) == 0 => format!("{}-week limit", s / (7 * DAY)),
        s if s % DAY == 0 => format!("{}-day limit", s / DAY),
        s if s % HOUR == 0 => format!("{}-hour limit", s / HOUR),
        s => format!("{}-minute limit", (s / 60).max(1)),
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUsageSnapshot {
    pub id: &'static str,
    pub label: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    pub source: &'static str,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<u64>,
    pub windows: Vec<ProviderUsageWindow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// What you need to do before this account's usage can be read, shown as
    /// a step-by-step window behind a "Needs attention" button.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setup: Option<SetupGuide>,
}

/// One part of an agent's account window ("Change account", "Sign out"…):
/// a heading, a sentence, and steps with copyable commands.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSection {
    pub title: &'static str,
    pub summary: &'static str,
    pub steps: Vec<SetupStep>,
}

impl AccountSection {
    pub fn new(title: &'static str, summary: &'static str, steps: Vec<SetupStep>) -> Self {
        Self {
            title,
            summary,
            steps,
        }
    }
}

/// A short, ordered checklist with copyable commands.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupGuide {
    pub title: String,
    pub summary: String,
    pub steps: Vec<SetupStep>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStep {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl SetupStep {
    pub fn say(text: &str) -> Self {
        Self {
            text: text.into(),
            command: None,
            url: None,
        }
    }
    pub fn link(text: &str, url: &str) -> Self {
        Self { url: Some(url.into()), ..Self::say(text) }
    }
    pub fn run(text: &str, command: &str) -> Self {
        Self {
            text: text.into(),
            command: Some(command.into()),
            url: None,
        }
    }
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn identities() -> &'static Mutex<HashMap<String, String>> {
    static IDENTITIES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    IDENTITIES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn cache_identity(harness: &str, value: Option<String>) {
    let mut cache = identities().lock().unwrap();
    if let Some(value) = value {
        cache.insert(harness.into(), value);
    } else {
        cache.remove(harness);
    }
}

#[cfg(test)]
pub fn account_fingerprint(harness: &str) -> Option<String> {
    identities().lock().unwrap().get(harness).cloned()
}

/// Reads the current signed-in identity. Nothing from a credential store is opened by Noai.
///
/// Many agents can only tell who is signed in by asking their service, so with
/// no internet the answer is `None`. Then the last identity seen for that agent
/// stands in, so a job that failed for want of a connection can still wait and
/// retry. A different account still reads as a mismatch; a signed-out one makes
/// the retry fail and ask for you.
pub async fn refresh_account_fingerprint(harness: &str) -> Option<String> {
    let identity = match crate::harness::get(harness) {
        Some(agent) => agent.identity().await,
        None => None,
    };
    let identity = match identity {
        Some(identity) => {
            known_identities::remember(harness, &identity);
            Some(identity)
        }
        None => known_identities::last(harness),
    };
    cache_identity(harness, identity.clone());
    identity
}

/// The last identity read for each agent, in `<data dir>/known-accounts.json`
/// (readable by you only), so it survives restarting Noai while offline.
mod known_identities {
    use std::{collections::HashMap, path::PathBuf, sync::Mutex};

    static LOCK: Mutex<()> = Mutex::new(());

    fn path() -> Option<PathBuf> {
        // Tests never touch the real data folder.
        if cfg!(test) && std::env::var_os("NOAI_DATA_DIR").is_none() {
            return None;
        }
        crate::platform::app_data_dir()
            .ok()
            .map(|dir| dir.join("known-accounts.json"))
    }

    fn read(path: &std::path::Path) -> HashMap<String, String> {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn last(harness: &str) -> Option<String> {
        let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        read(&path()?).remove(harness)
    }

    pub fn remember(harness: &str, identity: &str) {
        let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(path) = path() else { return };
        let mut known = read(&path);
        if known.get(harness).map(String::as_str) == Some(identity) {
            return;
        }
        known.insert(harness.to_owned(), identity.to_owned());
        let Ok(bytes) = serde_json::to_vec_pretty(&known) else {
            return;
        };
        let Some(parent) = path.parent() else { return };
        let _ = std::fs::create_dir_all(parent);
        let temp = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        crate::platform::restrict_new_file(&mut options);
        let written = options
            .open(&temp)
            .and_then(|mut file| std::io::Write::write_all(&mut file, &bytes));
        if written.is_ok() {
            let _ = std::fs::rename(&temp, &path);
        } else {
            let _ = std::fs::remove_file(&temp);
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_last_identity_survives_and_follows_account_changes() {
            let dir = std::env::temp_dir().join(format!("noai-known-{}", uuid::Uuid::new_v4()));
            let path = dir.join("known-accounts.json");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(&path, r#"{"codex":"a@example.com"}"#).unwrap();
            let mut known = super::read(&path);
            assert_eq!(known.remove("codex").as_deref(), Some("a@example.com"));
            assert!(super::read(&dir.join("missing.json")).is_empty());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}

pub(crate) fn unavailable(
    id: &'static str,
    label: &'static str,
    detail: &str,
) -> ProviderUsageSnapshot {
    ProviderUsageSnapshot {
        id,
        label,
        account_label: None,
        plan: None,
        source: "unavailable",
        status: "unavailable",
        fetched_at: None,
        windows: vec![],
        detail: Some(detail.into()),
        setup: None,
    }
}

/// Only fresh, explicitly exhausted provider windows can postpone a due retry.
pub async fn refresh_timed_limit_reset(harness: &str, now_epoch: u64) -> Option<u64> {
    crate::harness::get(harness)?
        .exhausted_reset(now_epoch)
        .await
}

/// Every account's usage, or only `provider`'s (the Refresh button on one
/// account card), so one check doesn't wait on every other agent.
#[tauri::command]
pub async fn get_provider_usage(provider: Option<String>) -> Vec<ProviderUsageSnapshot> {
    if let Some(id) = provider.as_deref() {
        let mut snapshots = match crate::harness::get(id) {
            Some(agent) => vec![agent.usage().await],
            None if id == "openrouter" => vec![openrouter_usage().await],
            None => Vec::new(),
        };
        expire_windows(&mut snapshots, now());
        for snapshot in &mut snapshots {
            snapshot.account_label = None;
        }
        return snapshots;
    }
    let agents: Vec<_> = crate::harness::all()
        .iter()
        .map(|agent| tokio::spawn(agent.usage()))
        .collect();
    let openrouter = openrouter_usage().await;
    let mut snapshots = Vec::new();
    for (agent, task) in crate::harness::all().iter().zip(agents) {
        snapshots.push(task.await.unwrap_or_else(|_| {
            unavailable(agent.id(), agent.label(), "Usage could not be read.")
        }));
    }
    snapshots.extend([
        unavailable(
            "cursor",
            "Cursor",
            "Verified account usage is not available.",
        ),
        openrouter,
    ]);
    expire_windows(&mut snapshots, now());
    // Accounts show the plan only: no email or account name reaches the app.
    for snapshot in &mut snapshots {
        snapshot.account_label = None;
    }
    snapshots
}

#[derive(Serialize)]
pub struct HarnessModel {
    pub(crate) id: String,
    pub(crate) label: String,
    /// Where it was found: "agent" (the CLI listed it) or "settings" (the
    /// user's own CLI configuration). Models seen in history are added by the UI.
    pub(crate) source: &'static str,
}

/// The agent's own list, then models configured in its settings, without
/// duplicates. Nothing here is a preset: an agent that reports nothing gets
/// an empty list.
pub fn merge_models(listed: Vec<HarnessModel>, configured: Vec<String>) -> Vec<HarnessModel> {
    let mut models = Vec::new();
    for model in listed
        .into_iter()
        .chain(configured.into_iter().map(|id| HarnessModel {
            label: id.clone(),
            id,
            source: "settings",
        }))
    {
        let id = model.id.trim();
        if id.is_empty() || models.iter().any(|known: &HarnessModel| known.id == id) {
            continue;
        }
        models.push(HarnessModel {
            id: id.to_owned(),
            ..model
        });
    }
    models
}

#[tauri::command]
pub async fn get_harness_models(harness: String) -> Vec<HarnessModel> {
    match crate::harness::get(&harness) {
        Some(agent) => {
            let configured = crate::platform::home_dir()
                .map(|home| agent.configured_models(&home))
                .unwrap_or_default();
            merge_models(agent.models().await, configured)
        }
        None => vec![],
    }
}

async fn openrouter_usage() -> ProviderUsageSnapshot {
    let Ok(key) = env::var("OPENROUTER_API_KEY") else {
        return unavailable(
            "openrouter",
            "OpenRouter",
            "Set OPENROUTER_API_KEY to read this key's usage.",
        );
    };
    if key.trim().is_empty() {
        return unavailable(
            "openrouter",
            "OpenRouter",
            "Set OPENROUTER_API_KEY to read this key's usage.",
        );
    }
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
    {
        Ok(client) => client,
        Err(_) => {
            return unavailable(
                "openrouter",
                "OpenRouter",
                "Cannot prepare the usage request.",
            )
        }
    };
    let result = client
        .get("https://openrouter.ai/api/v1/key")
        .bearer_auth(&key)
        .send()
        .await;
    let Ok(response) = result else {
        return unavailable("openrouter", "OpenRouter", "Usage request failed.");
    };
    if !response.status().is_success() {
        return unavailable(
            "openrouter",
            "OpenRouter",
            "OpenRouter did not return key usage.",
        );
    }
    let Ok(payload) = response.json::<Value>().await else {
        return unavailable(
            "openrouter",
            "OpenRouter",
            "Invalid OpenRouter usage response.",
        );
    };
    openrouter_snapshot(&payload)
}

fn openrouter_snapshot(payload: &Value) -> ProviderUsageSnapshot {
    let data = &payload["data"];
    let limit = data["limit"].as_f64();
    let remaining = data["limit_remaining"].as_f64();
    let mut windows = Vec::new();
    if let (Some(limit), Some(remaining)) = (limit, remaining) {
        if limit > 0.0 && remaining >= 0.0 {
            windows.push(ProviderUsageWindow {
                label: match data["limit_reset"].as_str() {
                    Some("daily") => "Daily key spend",
                    Some("weekly") => "Weekly key spend",
                    Some("monthly") => "Monthly key spend",
                    _ => "Key spend limit",
                }
                .into(),
                unit: Some("USD"),
                used_percent: Some(((limit - remaining) / limit * 100.0).clamp(0.0, 100.0)),
                remaining: Some(remaining),
                limit: Some(limit),
                resets_at: None,
                window_seconds: match data["limit_reset"].as_str() {
                    Some("daily") => Some(86_400),
                    Some("weekly") => Some(604_800),
                    _ => None,
                },
                expired: false,
            });
        }
    }
    ProviderUsageSnapshot {
        id: "openrouter",
        label: "OpenRouter",
        account_label: data["label"].as_str().map(str::to_owned),
        plan: None,
        source: "provider",
        status: if data.is_object() {
            "available"
        } else {
            "error"
        },
        fetched_at: Some(now()),
        windows,
        detail: Some(
            "Usage and limit are for this API key in USD; no reset timestamp is supplied.".into(),
        ),
        setup: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merged_models_keep_agent_entries_first_and_drop_duplicates() {
        let listed = vec![HarnessModel {
            id: "opus".into(),
            label: "Opus (latest)".into(),
            source: "agent",
        }];
        let merged = merge_models(listed, vec!["opus".into(), " my-model ".into(), "".into()]);
        let ids: Vec<_> = merged
            .iter()
            .map(|model| (model.id.as_str(), model.source))
            .collect();
        assert_eq!(ids, [("opus", "agent"), ("my-model", "settings")]);
    }
    use serde_json::json;

    #[test]
    fn openrouter_does_not_invent_reset_time_or_a_limit() {
        let snapshot = openrouter_snapshot(
            &json!({"data":{"limit":100.0,"limit_remaining":75.0,"limit_reset":"monthly"}}),
        );
        assert_eq!(snapshot.windows[0].used_percent, Some(25.0));
        assert_eq!(snapshot.windows[0].resets_at, None);
        assert!(openrouter_snapshot(&json!({"data":{"usage":5.0}}))
            .windows
            .is_empty());
    }
}

#[cfg(test)]
mod expire_tests {
    use super::*;

    #[test]
    fn a_window_past_its_reset_counts_as_unused() {
        let window = |used: f64, resets_at: u64| ProviderUsageWindow {
            label: "5-hour limit".into(),
            unit: None,
            used_percent: Some(used),
            remaining: None,
            limit: None,
            resets_at: Some(resets_at),
            window_seconds: Some(18_000),
            expired: false,
        };
        let mut snapshots = vec![ProviderUsageSnapshot {
            id: "claude",
            label: "Claude Code",
            account_label: None,
            plan: None,
            source: "cli",
            status: "available",
            fetched_at: Some(0),
            windows: vec![window(100.0, 900), window(40.0, 2_000)],
            detail: None,
            setup: None,
        }];
        expire_windows(&mut snapshots, 1_000);
        let [past, current] = &snapshots[0].windows[..] else {
            panic!()
        };
        assert_eq!(
            (past.used_percent, past.resets_at, past.expired),
            (Some(0.0), None, true)
        );
        assert_eq!(
            (current.used_percent, current.resets_at, current.expired),
            (Some(40.0), Some(2_000), false)
        );
    }
}
