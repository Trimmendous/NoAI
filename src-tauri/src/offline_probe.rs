//! `cargo test offline_probe -- --ignored --nocapture`, run inside a sandbox
//! with no network (scripts/offline-check.sh), times everything Noai does at
//! startup and on the Accounts and Models pages. Nothing may hang: each call
//! must answer (with "Unavailable" or a setup guide) within its budget.
use std::time::{Duration, Instant};

async fn timed<T>(
    label: &str,
    budget: u64,
    work: impl std::future::Future<Output = T>,
) -> Option<T> {
    let start = Instant::now();
    let result = tokio::time::timeout(Duration::from_secs(budget), work).await;
    let took = start.elapsed().as_secs_f32();
    match result {
        Ok(value) => {
            println!("ok    {took:6.1}s  {label}");
            Some(value)
        }
        Err(_) => {
            println!("HANG  {took:6.1}s  {label} (gave up after {budget}s)");
            None
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "run by scripts/offline-check.sh inside a no-network sandbox"]
async fn offline_probe() {
    let mut hung = Vec::new();
    let status = timed(
        "detect agents (runtime_status)",
        30,
        crate::runtime::runtime_status(),
    )
    .await
    .expect("agent detection hung")
    .expect("agent detection failed");
    let installed: Vec<_> = status.harnesses.iter().filter(|h| h.installed).collect();
    println!(
        "      installed: {}",
        installed
            .iter()
            .map(|h| h.id)
            .collect::<Vec<_>>()
            .join(", ")
    );
    for agent in &installed {
        let id = agent.id.to_owned();
        let label = format!("{id}: usage");
        match timed(
            &label,
            45,
            crate::providers::get_provider_usage(Some(id.clone())),
        )
        .await
        {
            Some(snapshots) => {
                for snapshot in snapshots {
                    let value = serde_json::to_value(&snapshot).unwrap_or_default();
                    let note = ["detail", "error", "status"]
                        .iter()
                        .filter_map(|key| value[*key].as_str())
                        .collect::<Vec<_>>()
                        .join(" | ");
                    println!("            {}", note.chars().take(140).collect::<String>());
                }
            }
            None => hung.push(label),
        }
        let label = format!("{id}: models");
        match timed(&label, 45, crate::providers::get_harness_models(id.clone())).await {
            Some(models) => println!("            {} models", models.len()),
            None => hung.push(label),
        }
    }
    for (label, budget) in [("openrouter: usage", 30), ("cursor: usage", 30)] {
        let id = label.split(':').next().unwrap().to_owned();
        if timed(
            label,
            budget,
            crate::providers::get_provider_usage(Some(id)),
        )
        .await
        .is_none()
        {
            hung.push(label.to_owned());
        }
    }
    let clis = installed
        .iter()
        .filter_map(|h| {
            Some(crate::harness::releases::InstalledCli {
                id: h.id.to_owned(),
                version: h.version.clone()?,
            })
        })
        .collect();
    if timed(
        "CLI release check",
        30,
        crate::harness::releases::check_cli_releases(clis),
    )
    .await
    .is_none()
    {
        hung.push("CLI release check".into());
    }
    if timed("Noai update check", 30, crate::updater::check_for_update())
        .await
        .is_none()
    {
        hung.push("Noai update check".into());
    }
    if timed("Noai releases list", 30, crate::updater::list_releases())
        .await
        .is_none()
    {
        hung.push("Noai releases list".into());
    }
    assert!(hung.is_empty(), "these hung offline: {hung:?}");
}

/// Run online with `NOAI_DATA_DIR` set: reads each agent's account once, as
/// the app does before a job, so the offline check can retry as a returning
/// user would. Prints only whether an account was found.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "run by scripts/offline-check.sh before going offline"]
async fn remember_accounts_online() {
    assert!(
        std::env::var_os("NOAI_DATA_DIR").is_some(),
        "set NOAI_DATA_DIR"
    );
    for id in ["codex", "claude", "gemini", "copilot"] {
        let found = crate::providers::refresh_account_fingerprint(id)
            .await
            .is_some();
        println!(
            "{id}: {}",
            if found { "account known" } else { "no account" }
        );
    }
}
