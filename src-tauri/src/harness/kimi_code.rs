//! Kimi Code (`~/.kimi-code`, the newer Kimi CLI): the parts that differ from
//! the older Kimi CLI. The same `kimi` command; which one is installed is told
//! by `~/.kimi-code/config.toml` (or `KIMI_CODE_HOME`).
//!
//! - Runs: `kimi --output-format stream-json --prompt=<prompt>` (it doesn't read
//!   stdin), `-S <id>` to continue. The stream is the older CLI's messages plus
//!   `{"role":"meta","type":"session.resume_hint","session_id"}` at the end of
//!   a successful turn. Prompt mode approves its own actions.
//! - Models: `default_model` and `[models."<alias>"]` (with `display_name`) in
//!   config.toml.
//! - Usage: `GET <base>/usages` and `/me` with the sign-in Kimi Code keeps in
//!   `credentials/kimi-code.json`, only while that token is still valid (Noai
//!   never refreshes it, so it can't sign the CLI out). The plan name only:
//!   never the account's name or email.
//! - A failed turn only says "failed" on stderr; the reason is in the
//!   session's `wire.jsonl` (`turn.ended.error.message`).
//!
//! Checked against Kimi Code 2.9.1 on this machine (help, config, the usage
//! and profile endpoints, and a turn refused for the plan).

use crate::adapters::RunRequest;
use crate::providers::{HarnessModel, ProviderUsageSnapshot, ProviderUsageWindow, SetupStep};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

const DEFAULT_BASE: &str = "https://api.kimi.com/coding/v1";

/// Kimi Code's folder, when Kimi Code (not the older Kimi CLI) is set up.
pub fn home() -> Option<PathBuf> {
    let dir = std::env::var_os("KIMI_CODE_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            crate::platform::home_dir()
                .ok()
                .map(|home| home.join(".kimi-code"))
        })?;
    dir.join("config.toml").is_file().then_some(dir)
}

pub fn args(request: &RunRequest) -> Vec<String> {
    let mut args: Vec<String> = vec!["--output-format".into(), "stream-json".into()];
    if let Some(resume_id) = &request.resume_id {
        args.extend(["-S".into(), resume_id.clone()]);
    }
    if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
        args.extend(["-m".into(), model.to_owned()]);
    }
    // One argument, so a prompt starting with "-" isn't read as a flag.
    args.push(format!("--prompt={}", request.prompt));
    args
}

/// Models from config.toml: `[models."alias"]` sections with `display_name`.
pub fn models_from_config(config: &str) -> Vec<HarnessModel> {
    let mut models: Vec<HarnessModel> = Vec::new();
    let mut in_model = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_model = false;
            if let Some(alias) = line
                .strip_prefix("[models.")
                .and_then(|rest| rest.strip_suffix(']'))
            {
                let alias = alias.trim_matches('"').to_owned();
                models.push(HarnessModel {
                    label: alias.clone(),
                    id: alias,
                    source: "settings",
                });
                in_model = true;
            }
        } else if let (true, Some(model), Some((key, value))) =
            (in_model, models.last_mut(), line.split_once('='))
        {
            if key.trim() == "display_name" {
                model.label = value.trim().trim_matches('"').to_owned();
            }
        }
    }
    // The default model first.
    if let Some(default) = config.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        (key.trim() == "default_model").then(|| value.trim().trim_matches('"').to_owned())
    }) {
        if let Some(index) = models.iter().position(|model| model.id == default) {
            let model = models.remove(index);
            models.insert(0, model);
        }
    }
    models
}

pub fn models(home: &Path) -> Vec<HarnessModel> {
    std::fs::read_to_string(home.join("config.toml"))
        .map(|text| models_from_config(&text))
        .unwrap_or_default()
}

/// The stored sign-in, when it's still valid for at least a minute.
fn access_token(home: &Path, now: u64) -> Option<String> {
    let text = std::fs::read_to_string(home.join("credentials").join("kimi-code.json")).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let expires = value["expires_at"].as_u64().unwrap_or(0);
    (expires > now + 60)
        .then(|| value["access_token"].as_str().map(str::to_owned))
        .flatten()
}

fn base_url() -> String {
    std::env::var("KIMI_CODE_BASE_URL")
        .unwrap_or_else(|_| DEFAULT_BASE.into())
        .trim_end_matches('/')
        .to_owned()
}

async fn get(client: &reqwest::Client, token: &str, path: &str) -> Result<Value, u16> {
    let response = client
        .get(format!("{}{path}", base_url()))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| 0u16)?;
    if !response.status().is_success() {
        return Err(response.status().as_u16());
    }
    response.json::<Value>().await.map_err(|_| 0)
}

/// `/usages` → windows: 5-hour, weekly and monthly limits that are reported.
pub fn usage_windows(payload: &Value) -> Vec<ProviderUsageWindow> {
    let usages = &payload["usages"];
    [
        ("limit_5h", "5-hour limit", Some(5 * 3600)),
        ("limit_7d", "Weekly limit", Some(7 * 86_400)),
        ("limit_month_total", "Monthly limit", None),
        ("limit_month_code", "Monthly · Kimi Code", None),
    ]
    .into_iter()
    .filter_map(|(key, label, seconds)| {
        let entry = &usages[key];
        let ratio = entry["used_ratio"].as_f64()?;
        let resets_at = entry["reset_time"]
            .as_str()
            .and_then(|time| chrono::DateTime::parse_from_rfc3339(time).ok())
            .map(|time| time.timestamp().max(0) as u64);
        Some(ProviderUsageWindow {
            label: label.into(),
            unit: None,
            used_percent: Some((ratio * 100.0).clamp(0.0, 100.0)),
            remaining: None,
            limit: None,
            resets_at,
            window_seconds: seconds,
            expired: false,
        })
    })
    .collect()
}

pub fn usage_sources() -> Vec<SetupStep> {
    vec![
        SetupStep::run(
            "Noai asks Kimi for your limits, with the sign-in Kimi Code keeps on this computer.",
            &format!("{}/usages", base_url()),
        ),
        SetupStep::run(
            "Your plan’s name comes from here.",
            &format!("{}/me", base_url()),
        ),
    ]
}

pub async fn usage(id: &'static str, label: &'static str) -> ProviderUsageSnapshot {
    let Some(home) = home() else {
        return crate::providers::unavailable(
            id,
            label,
            "Kimi Code isn't set up on this computer.",
        );
    };
    let now = crate::providers::now();
    let Some(token) = access_token(&home, now) else {
        return crate::providers::unavailable(
            id,
            label,
            "Kimi Code renews its sign-in when you use it. Start a Kimi chat or run kimi once, then press Check again.",
        );
    };
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
    else {
        return crate::providers::unavailable(id, label, "Cannot prepare the usage request.");
    };
    let (me, usages) = tokio::join!(get(&client, &token, "/me"), get(&client, &token, "/usages"));
    if matches!(me, Err(401)) || matches!(usages, Err(401)) {
        return crate::providers::unavailable(
            id,
            label,
            "Kimi Code isn't signed in. Run kimi login in a terminal.",
        );
    }
    let plan = me
        .ok()
        .and_then(|me| me["user_level_name"].as_str().map(str::to_owned));
    let windows = usages.as_ref().map(usage_windows).unwrap_or_default();
    let detail = if usages.is_err() {
        "Kimi Code didn't return usage just now.".to_owned()
    } else if windows.is_empty() {
        "Kimi Code reports no usage limits for this plan.".to_owned()
    } else {
        "From Kimi Code.".to_owned()
    };
    ProviderUsageSnapshot {
        id,
        label,
        account_label: None,
        plan,
        source: "provider",
        status: "available",
        fetched_at: Some(now),
        windows,
        detail: Some(detail),
        setup: None,
    }
}

/// A stable account fingerprint (never shown), for continuing held runs.
pub async fn identity() -> Option<String> {
    let home = home()?;
    let token = access_token(&home, crate::providers::now())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .ok()?;
    let me = get(&client, &token, "/me").await.ok()?;
    me["user_id"].as_str().map(|id| format!("kimi-code:{id}"))
}

/// Why the newest turn in this project's newest session ended, from Kimi
/// Code's own session log, when it failed.
pub fn failure_reason(home: &Path, project: &str) -> Option<String> {
    let project = std::fs::canonicalize(project).unwrap_or_else(|_| PathBuf::from(project));
    let name = project.file_name()?.to_string_lossy().into_owned();
    let mut newest: Option<(u64, PathBuf)> = None;
    for dir in std::fs::read_dir(home.join("sessions")).ok()?.flatten() {
        let dir_name = dir.file_name().to_string_lossy().into_owned();
        if !dir_name.starts_with(&format!("wd_{name}_")) {
            continue;
        }
        for session in std::fs::read_dir(dir.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            let Ok(text) = std::fs::read_to_string(session.path().join("state.json")) else {
                continue;
            };
            let Ok(state) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            let cwd = state["cwd"]
                .as_str()
                .map(PathBuf::from)
                .map(|cwd| std::fs::canonicalize(&cwd).unwrap_or(cwd));
            if cwd.as_deref() != Some(project.as_path()) {
                continue;
            }
            let updated = state["updatedAt"].as_u64().unwrap_or(0);
            if newest.as_ref().is_none_or(|(at, _)| updated > *at) {
                newest = Some((updated, session.path()));
            }
        }
    }
    let wire =
        std::fs::read_to_string(newest?.1.join("agents").join("main").join("wire.jsonl")).ok()?;
    wire.lines().rev().find_map(|line| {
        let value: Value = serde_json::from_str(line).ok()?;
        (value["type"] == "turn.ended")
            .then(|| value["error"]["message"].as_str().map(str::to_owned))
            .flatten()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn models_take_display_names_and_the_default_first() {
        let config = "default_model = \"kimi-code/k3.1-pro\"\n[providers.\"managed:kimi-code\"]\ntype = \"kimi\"\n[models.\"kimi-code/kimi-for-coding\"]\nmodel = \"kimi-for-coding\"\ndisplay_name = \"K2.8 Preview\"\n[models.\"kimi-code/k3.1-pro\"]\ndisplay_name = \"K3.1 Pro\"\n";
        let models = models_from_config(config);
        assert_eq!(
            models
                .iter()
                .map(|m| (m.id.as_str(), m.label.as_str()))
                .collect::<Vec<_>>(),
            [
                ("kimi-code/k3.1-pro", "K3.1 Pro"),
                ("kimi-code/kimi-for-coding", "K2.8 Preview")
            ]
        );
    }

    #[test]
    fn usage_windows_come_from_used_ratios() {
        let payload = json!({"usages":{"limit_5h":{"used_ratio":0.42,"reset_time":"2026-12-11T03:00:00Z"},"limit_7d":{"used_ratio":0.1},"limit_month_total":{}}});
        let windows = usage_windows(&payload);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].label, "5-hour limit");
        assert!((windows[0].used_percent.unwrap() - 42.0).abs() < 1e-9);
        assert!(windows[0].resets_at.is_some());
        assert!(usage_windows(&json!({})).is_empty());
    }

    #[test]
    fn args_pass_the_prompt_as_one_argument() {
        let request = RunRequest {
            run_id: "r".into(),
            conversation_id: "c".into(),
            harness: "kimi".into(),
            model: Some("kimi-code/k3".into()),
            project_path: "/p".into(),
            prompt: "-weird prompt".into(),
            resume_id: Some("session_1".into()),
            auto_resume: true,
            dangerously_bypass_permissions: false,
            permissions: None,
            interactive: false,
        };
        let args = args(&request);
        assert_eq!(args.last().unwrap(), "--prompt=-weird prompt");
        assert!(args.windows(2).any(|pair| pair == ["-S", "session_1"]));
    }

    #[test]
    fn a_failed_turn_says_why() {
        let home = std::env::temp_dir().join(format!("noai-kimi-{}", uuid::Uuid::new_v4()));
        let project = home.join("myproj");
        std::fs::create_dir_all(&project).unwrap();
        let session = home
            .join("sessions")
            .join("wd_myproj_abc123")
            .join("session_1");
        std::fs::create_dir_all(session.join("agents/main")).unwrap();
        std::fs::write(
            session.join("state.json"),
            json!({"cwd": project, "updatedAt": 5}).to_string(),
        )
        .unwrap();
        std::fs::write(session.join("agents/main/wire.jsonl"), "{\"type\":\"turn.prompt\"}\n{\"type\":\"turn.ended\",\"reason\":\"failed\",\"error\":{\"message\":\"Your current subscription does not have access to Kimi Code right now.\"}}\n").unwrap();
        assert_eq!(
            failure_reason(&home, &project.to_string_lossy()).as_deref(),
            Some("Your current subscription does not have access to Kimi Code right now.")
        );
        let _ = std::fs::remove_dir_all(home);
    }
}
