//! Copilot account facts from the CLI's own headless JSON-RPC server
//! (`copilot --headless --no-auto-update --stdio`, the protocol GitHub's
//! Copilot SDK speaks). Messages are framed with `Content-Length` headers,
//! like the Language Server Protocol. Nothing here runs a model, so checking
//! costs no credits, and no call used here returns a sign-in token
//! (`account.getCurrentAuth` can, so it is never used).
//!
//! - `auth.getStatus`: who is signed in.
//! - `session.quota.get`: what `/usage` shows (plan tier and quotas). It only
//!   answers for a session, so usage opens an empty one (`session.create`,
//!   no prompt) and deletes it again (`session.delete`).
//! - `models.list`: the models the account can use.

use crate::adapters::find_binary;
use crate::providers::{
    now, unavailable, HarnessModel, ProviderUsageSnapshot, ProviderUsageWindow, SetupGuide,
    SetupStep,
};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

const ID: &str = "copilot";
const LABEL: &str = "GitHub Copilot";
const TIMEOUT: Duration = Duration::from_secs(30);

/// One headless Copilot CLI process; calls are answered one at a time.
struct Rpc {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl Rpc {
    fn start() -> Result<Self, String> {
        let binary = find_binary("copilot").ok_or("Copilot CLI isn't installed.")?;
        let mut child = Command::new(&binary)
            .args(["--headless", "--no-auto-update", "--stdio"])
            .env("PATH", crate::platform::child_path(&binary))
            // Outside any project, so no repository settings are loaded.
            .current_dir(std::env::temp_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("Cannot start Copilot CLI: {error}"))?;
        let stdin = child.stdin.take().ok_or("Copilot CLI stdin unavailable")?;
        let stdout = BufReader::new(
            child
                .stdout
                .take()
                .ok_or("Copilot CLI stdout unavailable")?,
        );
        Ok(Self {
            child,
            stdin,
            stdout,
            next_id: 0,
        })
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        let body = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string();
        self.stdin
            .write_all(format!("Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes())
            .await
            .map_err(|error| error.to_string())?;
        self.stdin
            .flush()
            .await
            .map_err(|error| error.to_string())?;
        loop {
            let message = read_message(&mut self.stdout).await?;
            // Skip notifications, the server's own requests and other replies.
            if message.get("method").is_some() || message["id"].as_u64() != Some(id) {
                continue;
            }
            return match message.get("result") {
                Some(result) => Ok(result.clone()),
                None => Err(message["error"]["message"]
                    .as_str()
                    .unwrap_or("Copilot CLI returned an error.")
                    .to_owned()),
            };
        }
    }

    async fn stop(mut self) {
        let _ = self.child.kill().await;
    }
}

async fn read_message<R: AsyncBufReadExt + AsyncReadExt + Unpin>(
    reader: &mut R,
) -> Result<Value, String> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if reader
            .read_line(&mut line)
            .await
            .map_err(|error| error.to_string())?
            == 0
        {
            return Err("Copilot CLI closed the connection.".into());
        }
        let line = line.trim();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let length = length.ok_or("Copilot CLI sent a message without a length.")?;
    let mut body = vec![0; length];
    reader
        .read_exact(&mut body)
        .await
        .map_err(|error| error.to_string())?;
    serde_json::from_slice(&body).map_err(|error| error.to_string())
}

/// One call with no parameters on a fresh process.
async fn single(method: &str) -> Result<Value, String> {
    let mut rpc = Rpc::start()?;
    let outcome = timeout(TIMEOUT, rpc.call(method, json!({}))).await;
    rpc.stop().await;
    outcome.map_err(|_| "Copilot CLI didn't answer in time.".to_owned())?
}

/// The signed-in status, then (when signed in) the quota of an empty session
/// that is deleted again whatever the quota call returned.
async fn status_and_quota(rpc: &mut Rpc) -> Result<(Value, Option<Value>), String> {
    let status = rpc.call("auth.getStatus", json!({})).await?;
    if status["isAuthenticated"] != true {
        return Ok((status, None));
    }
    let session = uuid::Uuid::new_v4().to_string();
    rpc.call("session.create", json!({"sessionId": session}))
        .await?;
    let quota = rpc
        .call("session.quota.get", json!({"sessionId": session}))
        .await;
    let _ = rpc
        .call("session.delete", json!({"sessionId": session}))
        .await;
    Ok((status, Some(quota?)))
}

pub async fn usage() -> ProviderUsageSnapshot {
    let mut rpc = match Rpc::start() {
        Ok(rpc) => rpc,
        Err(message) => return unavailable(ID, LABEL, &message),
    };
    let outcome = timeout(TIMEOUT, status_and_quota(&mut rpc)).await;
    rpc.stop().await;
    match outcome {
        Ok(Ok((status, Some(quota)))) => snapshot(login(&status), &quota, now()),
        Ok(Ok((_, None))) => sign_in_guide(),
        Ok(Err(message)) => unavailable(ID, LABEL, &message),
        Err(_) => unavailable(ID, LABEL, "Copilot CLI didn't answer in time."),
    }
}

pub async fn identity() -> Option<String> {
    single("auth.getStatus")
        .await
        .ok()
        .and_then(|status| login(&status))
}

pub async fn models() -> Vec<HarnessModel> {
    let Ok(list) = single("models.list").await else {
        return Vec::new();
    };
    list["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let id = model["id"].as_str()?;
            Some(HarnessModel {
                id: id.into(),
                label: model["name"].as_str().unwrap_or(id).into(),
                source: "agent",
            })
        })
        .collect()
}

fn login(status: &Value) -> Option<String> {
    status["login"].as_str().map(str::to_owned)
}

fn sign_in_guide() -> ProviderUsageSnapshot {
    let mut snapshot = unavailable(ID, LABEL, "Copilot CLI isn't signed in.");
    snapshot.setup = Some(SetupGuide {
        title: "Sign in to GitHub Copilot".into(),
        summary: "Noai reads your Copilot quota through Copilot CLI's own sign-in. It never sees or stores the token.".into(),
        steps: vec![
            SetupStep::run("Sign in. Your browser opens.", "copilot login"),
            SetupStep::say("Come back here and press Check again."),
        ],
    });
    snapshot
}

/// GitHub's name for each plan tier Copilot reports. Unknown tiers get no name.
fn plan_name(tier: &str) -> Option<&'static str> {
    Some(match tier {
        "free" => "Copilot Free",
        "pro" => "Copilot Pro",
        "pro_plus" => "Copilot Pro+",
        "business" => "Copilot Business",
        "enterprise" => "Copilot Enterprise",
        _ => return None,
    })
}

/// One bar per quota the plan includes, named by the unit Copilot reports for
/// it (`providerQuotas[].unit`, e.g. `ai_credits`). A reset is shown only
/// when Copilot gives one (`resetDateEpochMs`).
fn snapshot(login: Option<String>, quota: &Value, now: u64) -> ProviderUsageSnapshot {
    let unit_of = |key: &str| {
        quota["providerQuotas"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["quotaId"] == key)
            .and_then(|entry| entry["unit"].as_str())
    };
    let mut windows = Vec::new();
    for (key, snap) in quota["snapshots"].as_object().into_iter().flatten() {
        let limit = snap["entitlementRequests"].as_f64().unwrap_or(0.0);
        if snap["hasQuota"] == false || snap["isUnlimitedEntitlement"] == true || limit <= 0.0 {
            continue;
        }
        let (label, unit) = match (unit_of(key), key.as_str()) {
            (Some("ai_credits"), _) => ("AI credits".to_owned(), "credits"),
            (Some("premium_requests"), _) | (None, "premium_interactions") => {
                ("Premium requests".to_owned(), "requests")
            }
            (_, other) => (other.replace('_', " "), "requests"),
        };
        let used = snap["usedRequests"].as_f64().unwrap_or(0.0);
        windows.push(ProviderUsageWindow {
            label,
            unit: Some(unit),
            used_percent: snap["remainingPercentage"]
                .as_f64()
                .map(|left| (100.0 - left).clamp(0.0, 100.0)),
            remaining: Some((limit - used).max(0.0)),
            limit: Some(limit),
            resets_at: snap["resetDateEpochMs"]
                .as_f64()
                .map(|ms| (ms / 1000.0) as u64)
                .filter(|at| *at > now),
            window_seconds: None,
            expired: false,
        });
    }
    ProviderUsageSnapshot {
        id: ID,
        label: LABEL,
        account_label: login,
        plan: quota["planTier"]
            .as_str()
            .and_then(plan_name)
            .map(str::to_owned),
        source: "provider",
        status: if windows.is_empty() {
            "unavailable"
        } else {
            "available"
        },
        fetched_at: Some(now),
        detail: windows
            .is_empty()
            .then(|| "Copilot reported no quotas for this plan.".into()),
        windows,
        setup: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shape Copilot CLI 1.0.117 returned for a Copilot Free account.
    fn free_plan() -> Value {
        json!({
            "isFreeUser": true, "isTbbUser": true, "planTier": "free", "premiumRequestsBillable": false,
            "snapshots": {"chat": {"isUnlimitedEntitlement": false, "entitlementRequests": 200.0, "usedRequests": 30.0, "remainingPercentage": 85.0, "hasQuota": true, "tokenBasedBilling": true}},
            "providerQuotas": [{"quotaId": "chat", "unit": "ai_credits", "entitledQuantity": 200, "availableQuantity": 170}]
        })
    }

    #[test]
    fn free_plan_shows_ai_credits_and_no_invented_reset() {
        let snap = snapshot(Some("octo".into()), &free_plan(), 1_790_000_000);
        assert_eq!(snap.status, "available");
        assert_eq!(snap.plan.as_deref(), Some("Copilot Free"));
        assert_eq!(snap.account_label.as_deref(), Some("octo"));
        assert_eq!(snap.windows.len(), 1);
        let credits = &snap.windows[0];
        assert_eq!(credits.label, "AI credits");
        assert_eq!(credits.remaining, Some(170.0));
        assert_eq!(credits.limit, Some(200.0));
        assert_eq!(credits.used_percent, Some(15.0));
        assert_eq!(credits.resets_at, None);
    }

    #[test]
    fn reported_resets_are_kept_and_missing_quotas_skipped() {
        let mut quota = free_plan();
        quota["snapshots"]["chat"]["resetDateEpochMs"] = json!(1_798_761_600_000u64);
        quota["snapshots"]["premium_interactions"] = json!({"entitlementRequests": 0, "usedRequests": 0, "remainingPercentage": 0, "hasQuota": false});
        quota["planTier"] = json!("something_new");
        let snap = snapshot(None, &quota, 1_790_000_000);
        assert_eq!(snap.windows.len(), 1);
        assert_eq!(snap.windows[0].resets_at, Some(1_798_761_600));
        assert_eq!(snap.plan, None, "Unknown tiers aren't renamed");
    }

    #[test]
    fn no_quotas_is_reported_as_unavailable() {
        let snap = snapshot(None, &json!({"snapshots": {}}), 0);
        assert_eq!(snap.status, "unavailable");
        assert!(snap.detail.is_some());
    }

    #[tokio::test]
    async fn reads_framed_messages() {
        let body = r#"{"jsonrpc":"2.0","id":1,"result":{"ok":true}}"#;
        let input = format!("Content-Length: {}\r\n\r\n{body}", body.len());
        let mut reader = BufReader::new(input.as_bytes());
        let message = read_message(&mut reader).await.unwrap();
        assert_eq!(message["result"]["ok"], true);
    }
}
