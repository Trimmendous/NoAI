//! Gemini API usage and daily limits, read from Google Cloud Monitoring through
//! the Google Cloud CLI's own sign-in (`gcloud`).
//!
//! A Gemini API key can only call the models; usage numbers belong to the key's
//! Google Cloud project and need a Google sign-in to read. Noai never stores
//! that sign-in: it asks `gcloud` for a short-lived access token for each
//! check, keeps it in memory for that one request, and never logs or saves it.

use crate::adapters::find_binary;
use crate::providers::{
    now, unavailable, ProviderUsageSnapshot, ProviderUsageWindow, SetupGuide, SetupStep,
};
use chrono::{Datelike, NaiveDate, TimeZone, Utc, Weekday};
use serde_json::Value;
use std::{collections::BTreeMap, path::Path, process::Stdio, time::Duration};
use tokio::{process::Command, time::timeout};

const ID: &str = "gemini";
const LABEL: &str = "Gemini CLI";
const SERVICE: &str = "generativelanguage.googleapis.com";

const PROJECT_HINT: &str = "Use the project your Gemini API key belongs to. Find its ID in Google AI Studio under Projects (it often starts with gen-lang-client-).";

/// A card that says what's missing, with the full steps behind "Needs attention".
fn needs_setup(
    status: &str,
    title: &str,
    summary: &str,
    steps: Vec<SetupStep>,
) -> ProviderUsageSnapshot {
    let mut snapshot = unavailable(ID, LABEL, status);
    snapshot.setup = Some(SetupGuide {
        title: title.into(),
        summary: summary.into(),
        steps,
    });
    snapshot
}

fn install_guide() -> ProviderUsageSnapshot {
    needs_setup(
        "Install the Google Cloud CLI to see usage",
        "See your Gemini usage",
        "Your Gemini API key can't read its own usage. Google keeps those numbers in Google Cloud, which Noai reads through the Google Cloud CLI's sign-in. Noai never stores that sign-in.",
        vec![
            SetupStep::link("Install the Google Cloud CLI for your operating system.", "https://cloud.google.com/sdk/docs/install"),
            SetupStep::run("Sign in with the Google account that owns your API key. Your browser opens.", "gcloud auth login"),
            SetupStep::run(PROJECT_HINT, "gcloud config set project PROJECT_ID"),
            SetupStep::say("Come back here and press Check again."),
        ],
    )
}

fn login_guide() -> ProviderUsageSnapshot {
    needs_setup(
        "Sign in to the Google Cloud CLI to see usage",
        "Sign in to Google Cloud",
        "The Google Cloud CLI is installed but not signed in, so Noai can't read your Gemini usage yet.",
        vec![
            SetupStep::run("Sign in with the Google account that owns your API key. Your browser opens.", "gcloud auth login"),
            SetupStep::run(PROJECT_HINT, "gcloud config set project PROJECT_ID"),
            SetupStep::say("Come back here and press Check again."),
        ],
    )
}

fn project_guide() -> ProviderUsageSnapshot {
    needs_setup(
        "Choose your Google Cloud project to see usage",
        "Choose your project",
        "You're signed in to Google Cloud. Noai needs to know which project your Gemini API key belongs to.",
        vec![
            SetupStep::run(PROJECT_HINT, "gcloud config set project PROJECT_ID"),
            SetupStep::say("Come back here and press Check again."),
        ],
    )
}

pub async fn usage() -> ProviderUsageSnapshot {
    let Some(gcloud) = find_binary("gcloud") else {
        return install_guide();
    };
    let account = run(&gcloud, &["config", "get-value", "account"]).await;
    if account.is_none() {
        return login_guide();
    }
    let Some(project) = run(&gcloud, &["config", "get-value", "project"]).await else {
        return project_guide();
    };
    let Some(token) = run(&gcloud, &["auth", "print-access-token"]).await else {
        return needs_setup(
            "Google Cloud sign-in needs renewing",
            "Renew your Google Cloud sign-in",
            "Your Google Cloud CLI sign-in has expired.",
            vec![
                SetupStep::run("Sign in again. Your browser opens.", "gcloud auth login"),
                SetupStep::say("Come back here and press Check again."),
            ],
        );
    };
    let now = now();
    let result = read_quotas(&token, &project, now).await;
    drop(token);
    let (limits, usage) = match result {
        Ok(found) => found,
        Err(error) => return error.guide(&project),
    };
    let windows = daily_windows(&usage, &limits, next_pacific_midnight(now));
    let plan = tier_label(&limits);
    ProviderUsageSnapshot {
        id: ID,
        label: LABEL,
        account_label: account,
        plan,
        source: "provider",
        status: "available",
        fetched_at: Some(now),
        detail: Some(if windows.is_empty() {
            format!("Google Cloud project {project} has no Gemini API requests in the last {LOOKBACK_DAYS} days, so Google hasn't reported its daily limits")
        } else {
            format!("Google Cloud project {project}")
        }),
        windows,
        setup: None,
    }
}

/// How far back to look for the models a project uses, like AI Studio's
/// rate-limit page. Google only records a model's limit while it's in use.
const LOOKBACK_DAYS: u64 = 28;

/// Gemini writes each quota to Cloud Monitoring as its own pair of metrics,
/// `generativelanguage.googleapis.com/quota/<name>/limit` and `/usage`, labelled
/// with the model and the limit's name (such as
/// `GenerateRequestsPerDayPerProjectPerModel-FreeTier`). Monitoring reads one
/// metric per request, so: list the request quotas, read their limits, then
/// read today's usage only for the quotas that have a daily limit.
async fn read_quotas(
    token: &str,
    project: &str,
    now: u64,
) -> Result<(Vec<Value>, Vec<Value>), QueryError> {
    let base = format!("https://monitoring.googleapis.com/v3/projects/{project}");
    let descriptors = query(
        token,
        &format!("{base}/metricDescriptors"),
        &[(
            "filter",
            format!("metric.type = starts_with(\"{SERVICE}/quota/generate_content_\")"),
        )],
        "metricDescriptors",
    )
    .await?;
    let types: Vec<String> = descriptors
        .iter()
        .filter_map(|item| item["type"].as_str().map(str::to_owned))
        .collect();
    let quotas = request_quotas(&types);
    let lookback = now.saturating_sub(LOOKBACK_DAYS * 86_400);
    let limits = for_each(token, &base, &quotas, "limit", limit_params(lookback, now)).await?;
    let limited: Vec<String> = quotas
        .into_iter()
        .filter(|quota| {
            limits
                .iter()
                .any(|series| quota_of(series) == Some(quota.as_str()))
        })
        .collect();
    let start = pacific_midnight_before(now);
    let usage = for_each(token, &base, &limited, "usage", usage_params(start, now)).await?;
    Ok((limits, usage))
}

/// The request quotas for generating content, one per tier. Google also keeps
/// `_internal` twins; those count only when the tier has no public quota.
fn request_quotas(types: &[String]) -> Vec<String> {
    let prefix = format!("{SERVICE}/quota/");
    let names: Vec<&str> = types
        .iter()
        .filter_map(|kind| kind.strip_prefix(&prefix)?.strip_suffix("/limit"))
        .filter(|name| name.starts_with("generate_content_"))
        .collect();
    let mut quotas: Vec<String> = names
        .iter()
        .filter(|name| match name.strip_suffix("_internal") {
            Some(public) => public.ends_with("_requests") && !names.contains(&public),
            None => name.ends_with("_requests"),
        })
        .map(|name| name.to_string())
        .collect();
    quotas.sort();
    quotas
}

/// Reads `<quota>/<kind>` for every quota at once.
async fn for_each(
    token: &str,
    base: &str,
    quotas: &[String],
    kind: &str,
    params: Vec<(&'static str, String)>,
) -> Result<Vec<Value>, QueryError> {
    let mut tasks = tokio::task::JoinSet::new();
    for quota in quotas {
        let mut params = params.clone();
        params.push((
            "filter",
            format!("metric.type = \"{SERVICE}/quota/{quota}/{kind}\" AND resource.type = \"{SERVICE}/Location\""),
        ));
        let (token, url) = (token.to_owned(), format!("{base}/timeSeries"));
        tasks.spawn(async move { query(&token, &url, &params, "timeSeries").await });
    }
    let mut series = Vec::new();
    while let Some(done) = tasks.join_next().await {
        series.extend(done.map_err(|error| QueryError::Failed(error.to_string()))??);
    }
    Ok(series)
}

/// One `gcloud` call's trimmed output, or `None` when it fails or prints nothing.
async fn run(gcloud: &Path, args: &[&str]) -> Option<String> {
    let output = timeout(
        Duration::from_secs(20),
        Command::new(gcloud)
            .args(args)
            .arg("--quiet")
            .env("PATH", crate::platform::child_path(gcloud))
            .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "1")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && !text.is_empty() && text != "(unset)").then_some(text)
}

enum QueryError {
    Disabled,
    Denied,
    Failed(String),
}

impl QueryError {
    fn guide(&self, project: &str) -> ProviderUsageSnapshot {
        match self {
            QueryError::Disabled => needs_setup(
                "Turn on Cloud Monitoring to see usage",
                "Turn on Cloud Monitoring",
                &format!("Google keeps Gemini usage in Cloud Monitoring, which is off for project {project}. Turning it on is free for this."),
                vec![
                    SetupStep::run("Turn it on.", &format!("gcloud services enable monitoring.googleapis.com --project {project}")),
                    SetupStep::say("Wait a minute, then press Check again."),
                ],
            ),
            QueryError::Denied => needs_setup(
                "Can't read usage for this project",
                "Check your project",
                &format!("Your Google account can't read monitoring data for project {project}. It may not be the project your API key belongs to."),
                vec![
                    SetupStep::run(PROJECT_HINT, "gcloud config set project PROJECT_ID"),
                    SetupStep::say("Come back here and press Check again."),
                ],
            ),
            QueryError::Failed(why) => unavailable(
                ID,
                LABEL,
                &format!("Couldn't read Gemini usage from Google Cloud: {why}"),
            ),
        }
    }
}

async fn query(
    token: &str,
    url: &str,
    params: &[(&str, String)],
    key: &str,
) -> Result<Vec<Value>, QueryError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|error| QueryError::Failed(error.to_string()))?;
    let mut items = Vec::new();
    let mut page_token: Option<String> = None;
    for _ in 0..10 {
        let mut request = client.get(url).bearer_auth(token).query(params);
        if let Some(page) = &page_token {
            request = request.query(&[("pageToken", page)]);
        }
        let response = request
            .send()
            .await
            .map_err(|_| QueryError::Failed("the request didn't go through".into()))?;
        let status = response.status();
        let body: Value = response.json().await.unwrap_or_default();
        if !status.is_success() {
            let message = body["error"]["message"].as_str().unwrap_or("").to_owned();
            let text = format!("{message} {}", body["error"]["details"]).to_ascii_lowercase();
            return Err(
                if text.contains("service_disabled") || text.contains("has not been used") {
                    QueryError::Disabled
                } else if status.as_u16() == 403 {
                    QueryError::Denied
                } else {
                    QueryError::Failed(if message.is_empty() {
                        format!("HTTP {status}")
                    } else {
                        message
                    })
                },
            );
        }
        items.extend(body[key].as_array().cloned().unwrap_or_default());
        page_token = body["nextPageToken"]
            .as_str()
            .filter(|page| !page.is_empty())
            .map(str::to_owned);
        if page_token.is_none() {
            break;
        }
    }
    Ok(items)
}

fn rfc3339(epoch: u64) -> String {
    Utc.timestamp_opt(epoch as i64, 0)
        .single()
        .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}

/// Requests used since midnight Pacific: one sum per series.
fn usage_params(start: u64, now: u64) -> Vec<(&'static str, String)> {
    vec![
        ("interval.startTime", rfc3339(start)),
        ("interval.endTime", rfc3339(now)),
        (
            "aggregation.alignmentPeriod",
            format!("{}s", now.saturating_sub(start).max(60)),
        ),
        ("aggregation.perSeriesAligner", "ALIGN_SUM".into()),
    ]
}

/// Each limit's highest value per day; the newest day comes first.
fn limit_params(start: u64, now: u64) -> Vec<(&'static str, String)> {
    vec![
        ("interval.startTime", rfc3339(start)),
        ("interval.endTime", rfc3339(now)),
        ("aggregation.alignmentPeriod", "86400s".into()),
        ("aggregation.perSeriesAligner", "ALIGN_MAX".into()),
    ]
}

fn point_value(series: &Value) -> Option<f64> {
    let value = &series["points"].as_array()?.first()?["value"];
    value["int64Value"]
        .as_str()
        .and_then(|text| text.parse::<f64>().ok())
        .or_else(|| value["int64Value"].as_f64())
        .or_else(|| value["doubleValue"].as_f64())
}

/// "generate_content_free_tier_requests" from a series' metric type.
fn quota_of(series: &Value) -> Option<&str> {
    let kind = series["metric"]["type"].as_str()?;
    let name = kind.strip_prefix(SERVICE)?.strip_prefix("/quota/")?;
    Some(name.rsplit_once('/')?.0)
}

/// A series' identity: its quota, model and limit name.
fn series_key(series: &Value) -> Option<(String, String, String)> {
    let labels = &series["metric"]["labels"];
    Some((
        quota_of(series)?.to_owned(),
        labels["model"].as_str().unwrap_or("").to_owned(),
        labels["limit_name"].as_str()?.to_owned(),
    ))
}

fn is_daily(limit_name: &str) -> bool {
    limit_name.to_ascii_lowercase().contains("perday")
}

/// One window per model with a daily request limit, with today's use against it.
fn daily_windows(usage: &[Value], limits: &[Value], resets_at: u64) -> Vec<ProviderUsageWindow> {
    let mut used: BTreeMap<(String, String, String), f64> = BTreeMap::new();
    for series in usage {
        if let (Some(key), Some(value)) = (series_key(series), point_value(series)) {
            *used.entry(key).or_default() += value;
        }
    }
    let mut windows = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for series in limits {
        let (Some(key), Some(limit)) = (series_key(series), point_value(series)) else {
            continue;
        };
        // -1 means unlimited; 0 means this tier can't use the model at all.
        if !is_daily(&key.2) || limit <= 0.0 || !seen.insert(key.clone()) {
            continue;
        }
        let spent = used.get(&key).copied().unwrap_or(0.0);
        windows.push(ProviderUsageWindow {
            label: if key.1.is_empty() {
                "Requests today".into()
            } else {
                format!("{} · requests today", key.1)
            },
            unit: Some("requests"),
            used_percent: Some((spent / limit * 100.0).min(100.0)),
            remaining: Some((limit - spent).max(0.0)),
            limit: Some(limit),
            resets_at: Some(resets_at),
            window_seconds: None,
            expired: false,
        });
    }
    windows.sort_by(|a, b| a.label.cmp(&b.label));
    windows
}

/// The tier Google names in its daily limits: "…PerModel-FreeTier" → "Free tier".
fn tier_label(limits: &[Value]) -> Option<String> {
    let mut tiers: Vec<String> = limits
        .iter()
        .filter_map(series_key)
        .filter(|key| is_daily(&key.2))
        .filter_map(|key| {
            let tier = key.2.rsplit_once('-')?.1.to_owned();
            let mut words = String::new();
            for (at, ch) in tier.chars().enumerate() {
                if at > 0
                    && (ch.is_ascii_uppercase()
                        || (ch.is_ascii_digit() && !words.ends_with(|c: char| c.is_ascii_digit())))
                {
                    words.push(' ');
                }
                words.push(if at == 0 { ch } else { ch.to_ascii_lowercase() });
            }
            Some(words)
        })
        .collect();
    tiers.sort();
    tiers.dedup();
    (!tiers.is_empty()).then(|| tiers.join(" · "))
}

/// Pacific offset from UTC in seconds at `epoch` (US daylight-saving rules).
fn pacific_offset(epoch: u64) -> i64 {
    let at = Utc
        .timestamp_opt(epoch as i64, 0)
        .single()
        .unwrap_or_default();
    let year = at.year();
    let sunday = |month, nth| {
        NaiveDate::from_weekday_of_month_opt(year, month, Weekday::Sun, nth)
            .and_then(|day| day.and_hms_opt(0, 0, 0))
            .map(|day| day.and_utc().timestamp())
            .unwrap_or(0)
    };
    // 2:00 local: 10:00 UTC in March (PST), 9:00 UTC in November (PDT).
    let starts = sunday(3, 2) + 10 * 3600;
    let ends = sunday(11, 1) + 9 * 3600;
    let now = epoch as i64;
    if now >= starts && now < ends {
        -7 * 3600
    } else {
        -8 * 3600
    }
}

/// The last midnight Pacific at or before `epoch`.
pub(super) fn pacific_midnight_before(epoch: u64) -> u64 {
    let offset = pacific_offset(epoch);
    let local = epoch as i64 + offset;
    (local - local.rem_euclid(86_400) - offset).max(0) as u64
}

/// The next midnight Pacific after `epoch`: when Gemini's daily quotas reset.
pub(super) fn next_pacific_midnight(epoch: u64) -> u64 {
    let offset = pacific_offset(epoch);
    let local = epoch as i64 + offset;
    let candidate = local - local.rem_euclid(86_400) + 86_400 - offset;
    // A daylight-saving change before midnight moves it by an hour.
    let later = pacific_offset(candidate as u64);
    (candidate + offset - later) as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn google_cloud_setup_uses_the_platform_chooser() {
        let guide = install_guide().setup.unwrap();
        assert_eq!(guide.steps[0].url.as_deref(), Some("https://cloud.google.com/sdk/docs/install"));
        assert!(guide.steps[0].command.is_none());
        assert_eq!(guide.steps[1].command.as_deref(), Some("gcloud auth login"));
    }

    #[test]
    fn midnight_pacific_follows_daylight_saving() {
        // 2026-11-24 04:00 UTC = 2026-11-23 20:00 PST → reset at 2026-11-24 08:00 UTC.
        let now = 1_795_492_800;
        assert_eq!(next_pacific_midnight(now), 1_795_507_200);
        assert_eq!(pacific_midnight_before(now), 1_795_507_200 - 86_400);
        // 2026-07-01 12:00 UTC = 05:00 PDT → reset at 2026-07-02 07:00 UTC.
        assert_eq!(next_pacific_midnight(1_782_907_200), 1_782_975_600);
        // 2026-03-08 06:00 UTC = 2026-03-07 22:00 PST; that night is still PST.
        assert_eq!(next_pacific_midnight(1_772_949_600), 1_772_956_800);
    }

    fn series(quota: &str, kind: &str, model: &str, limit: &str, value: &str) -> Value {
        json!({"metric":{"type":format!("{SERVICE}/quota/{quota}/{kind}"),"labels":{"model":model,"limit_name":limit,"method":""}},"points":[{"value":{"int64Value":value}}]})
    }

    #[test]
    fn daily_limits_pair_with_their_usage() {
        let free = "generate_content_free_tier_requests";
        let day = "GenerateRequestsPerDayPerProjectPerModel-FreeTier";
        let minute = "GenerateRequestsPerMinutePerProjectPerModel-FreeTier";
        let usage = [
            series(free, "usage", "gemini-x", day, "4"),
            series(free, "usage", "gemini-x", minute, "2"),
        ];
        let limits = [
            series(free, "limit", "gemini-x", day, "20"),
            series(free, "limit", "gemini-x", minute, "5"),
            series(free, "limit", "gemini-lite", day, "500"),
            series(free, "limit", "gemini-off", day, "-1"),
        ];
        let windows = daily_windows(&usage, &limits, 999);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[1].label, "gemini-x · requests today");
        assert_eq!(windows[1].used_percent, Some(20.0));
        assert_eq!(windows[1].remaining, Some(16.0));
        assert_eq!(windows[1].resets_at, Some(999));
        assert_eq!(windows[0].label, "gemini-lite · requests today");
        assert_eq!(windows[0].remaining, Some(500.0));
        assert_eq!(tier_label(&limits).as_deref(), Some("Free tier"));
        let paid = [series(
            "generate_content_paid_tier_2_requests",
            "limit",
            "m",
            "GenerateRequestsPerDayPerProjectPerModel-PaidTier2",
            "9",
        )];
        assert_eq!(tier_label(&paid).as_deref(), Some("Paid tier 2"));
    }

    #[test]
    fn picks_one_request_quota_per_tier() {
        let types: Vec<String> = [
            "generate_content_free_tier_requests",
            "generate_content_free_tier_requests_internal",
            "generate_content_free_tier_input_token_count",
            "generate_content_paid_tier_1_requests_internal",
            "generate_content_paid_tier_2_requests",
            "generate_content_batch_active_concurrent_batches_paid_tier_1",
        ]
        .iter()
        .flat_map(|name| ["limit", "usage"].map(|kind| format!("{SERVICE}/quota/{name}/{kind}")))
        .collect();
        assert_eq!(
            request_quotas(&types),
            [
                "generate_content_free_tier_requests",
                "generate_content_paid_tier_1_requests_internal",
                "generate_content_paid_tier_2_requests"
            ]
        );
    }
}
