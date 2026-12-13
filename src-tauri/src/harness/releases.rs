//! Public release metadata for the installed agent CLIs.
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

fn repository(id: &str) -> Option<&'static str> {
    match id {
        "codex" => Some("openai/codex"),
        "claude" => Some("anthropics/claude-code"),
        "gemini" => Some("google-gemini/gemini-cli"),
        "copilot" => Some("github/copilot-cli"),
        "opencode" => Some("anomalyco/opencode"),
        "qwen" => Some("QwenLM/qwen-code"),
        "ollama" => Some("ollama/ollama"),
        "vibe" => Some("mistralai/mistral-vibe"),
        _ => None,
    }
}

fn version(raw: &str) -> Option<Version> {
    raw.split_whitespace().find_map(|word| {
        let word = word.trim_matches(['(', ')', ',', ':']);
        let word = word.strip_prefix("rust-").unwrap_or(word);
        Version::parse(word.trim_start_matches(['v', 'V'])).ok()
    })
}

#[derive(Deserialize)]
pub struct InstalledCli {
    pub id: String,
    pub version: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    body: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliRelease {
    id: String,
    installed_version: String,
    version: String,
    url: String,
    available: bool,
    notes: String,
    update_method: Option<&'static str>,
}

async fn check(
    client: reqwest::Client,
    installed: InstalledCli,
    repo: &'static str,
) -> Option<CliRelease> {
    let current = version(&installed.version)?;
    let release: Release = client
        .get(format!(
            "https://api.github.com/repos/{repo}/releases/latest"
        ))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let latest = version(&release.tag_name)?;
    if release.draft || release.prerelease || !latest.pre.is_empty() {
        return None;
    }
    let mut url = reqwest::Url::parse(&format!("https://github.com/{repo}/releases/tag")).ok()?;
    url.path_segments_mut().ok()?.push(&release.tag_name);
    let update_method = update_plan(&installed.id).map(|plan| plan.method);
    Some(CliRelease {
        id: installed.id,
        installed_version: installed.version,
        version: latest.to_string(),
        url: url.into(),
        available: latest.cmp_precedence(&current).is_gt(),
        notes: release
            .body
            .unwrap_or_default()
            .chars()
            .take(16_000)
            .collect(),
        update_method,
    })
}

#[tauri::command]
pub async fn check_cli_releases(installed: Vec<InstalledCli>) -> Result<Vec<CliRelease>, String> {
    let client = reqwest::Client::builder()
        .user_agent("Noai-cli-release-check")
        .https_only(true)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|error| error.to_string())?;
    let mut requests = tokio::task::JoinSet::new();
    let mut seen = HashSet::new();
    for item in installed {
        if let Some(repo) = repository(&item.id) {
            if seen.insert(repo) {
                requests.spawn(check(client.clone(), item, repo));
            }
        }
    }
    let mut releases = Vec::new();
    while let Some(result) = requests.join_next().await {
        if let Ok(Some(release)) = result {
            releases.push(release);
        }
    }
    Ok(releases)
}

struct UpdatePlan {
    method: &'static str,
    program: PathBuf,
    args: Vec<String>,
    npm_package_root: Option<(PathBuf, &'static str)>,
}

fn npm_package(id: &str) -> Option<&'static str> {
    match id {
        "codex" => Some("@openai/codex"),
        "claude" => Some("@anthropic-ai/claude-code"),
        "gemini" => Some("@google/gemini-cli"),
        "copilot" => Some("@github/copilot"),
        "opencode" => Some("opencode-ai"),
        "qwen" => Some("@qwen-code/qwen-code"),
        _ => None,
    }
}

fn brew_package(id: &str, name: &str) -> bool {
    match id {
        "codex" => name == "codex",
        "claude" => matches!(name, "claude-code" | "claude-code@latest"),
        "gemini" => name == "gemini-cli",
        "copilot" => matches!(name, "copilot-cli" | "copilot"),
        "opencode" => name == "opencode",
        "qwen" => name == "qwen-code",
        "ollama" => matches!(name, "ollama" | "ollama-app"),
        "vibe" => name == "mistral-vibe",
        _ => false,
    }
}

fn update_plan(id: &str) -> Option<UpdatePlan> {
    repository(id)?;
    let agent = crate::harness::get(id)?;
    let launcher = crate::adapters::find_binary(agent.executable())?;
    let target = launcher.canonicalize().ok()?;
    let home = crate::platform::home_dir().ok()?;

    if launcher == home.join(".local/bin").join(agent.executable()) {
        let native_root = match id {
            "codex" => Some(home.join(".codex/packages/standalone/releases")),
            "claude" => Some(home.join(".local/share/claude/versions")),
            _ => None,
        };
        if native_root.is_some_and(|root| target.starts_with(root)) {
            return Some(UpdatePlan {
                method: "Built-in updater",
                program: launcher,
                args: vec!["update".into()],
                npm_package_root: None,
            });
        }
    }

    for directory in target.ancestors().filter(|path| {
        path.file_name()
            .is_some_and(|name| name == "Cellar" || name == "Caskroom")
    }) {
        let Ok(relative) = target.strip_prefix(directory) else {
            continue;
        };
        let Some(name) = relative.iter().next().and_then(|name| name.to_str()) else {
            continue;
        };
        let program = directory.parent()?.join("bin/brew");
        if brew_package(id, name) && program.is_file() {
            let kind = if directory.ends_with("Cellar") {
                "--formula"
            } else {
                "--cask"
            };
            return Some(UpdatePlan {
                method: "Homebrew",
                program,
                args: vec!["upgrade".into(), kind.into(), name.into()],
                npm_package_root: None,
            });
        }
    }

    let package = npm_package(id)?;
    let root = target.ancestors().find(|directory| {
        directory.ends_with("node_modules") && target.starts_with(directory.join(package))
    })?;
    let local_npm = launcher.parent()?.join("npm");
    let program = if local_npm.is_file() {
        local_npm
    } else {
        crate::adapters::find_binary("npm")?
    };
    Some(UpdatePlan {
        method: "npm",
        program,
        args: vec![
            "install".into(),
            "--global".into(),
            format!("{package}@latest"),
            "--registry=https://registry.npmjs.org".into(),
            "--no-audit".into(),
            "--no-fund".into(),
        ],
        npm_package_root: Some((root.to_owned(), package)),
    })
}

fn command(program: &Path, args: &[String]) -> Result<tokio::process::Command, String> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .current_dir(crate::platform::home_dir()?)
        .env("PATH", crate::platform::child_path(program))
        .stdin(Stdio::null())
        .kill_on_drop(true);
    Ok(command)
}

static UPDATING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn update_installed_cli(app: tauri::AppHandle, id: String) -> Result<String, String> {
    let _lock = UPDATING
        .try_lock()
        .map_err(|_| "Another CLI update is running.")?;
    let plan = update_plan(&id).ok_or("Use the original installer to update this CLI.")?;
    let active = crate::runtime::get_active_runs(app)?;
    if active
        .iter()
        .any(|run| run["harness"].as_str() == Some(&id))
    {
        return Err("Wait for this agent’s active runs to finish before updating.".into());
    }
    if let Some((expected_root, package)) = &plan.npm_package_root {
        let result = tokio::time::timeout(
            Duration::from_secs(10),
            command(&plan.program, &["root".into(), "--global".into()])?.output(),
        )
        .await
        .map_err(|_| "npm did not report its global install directory.")?
        .map_err(|error| error.to_string())?;
        let reported_root =
            PathBuf::from(String::from_utf8_lossy(&result.stdout).trim().to_owned());
        if !result.status.success()
            || reported_root.canonicalize().ok().as_ref() != Some(expected_root)
            || !expected_root.join(package).is_dir()
        {
            return Err(
                "The detected npm executable manages a different install directory.".into(),
            );
        }
    }
    let result = tokio::time::timeout(
        Duration::from_secs(300),
        command(&plan.program, &plan.args)?.output(),
    )
    .await
    .map_err(|_| "The CLI updater timed out.")?
    .map_err(|error| error.to_string())?;
    if !result.status.success() {
        let failure = String::from_utf8_lossy(&result.stderr);
        let detail = failure
            .trim()
            .chars()
            .rev()
            .take(700)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<String>();
        return Err(if detail.is_empty() {
            format!("{} exited with {}.", plan.method, result.status)
        } else {
            detail
        });
    }
    tokio::task::spawn_blocking(move || {
        let agent = crate::harness::get(&id).ok_or("Agent not found after updating.")?;
        let binary = crate::adapters::find_binary(agent.executable())
            .ok_or("CLI not found after updating.")?;
        let raw = crate::adapters::bounded_version(&binary)
            .ok_or("Could not verify the installed version.")?;
        version(&raw)
            .map(|version| version.to_string())
            .ok_or_else(|| "Could not verify the installed version.".into())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cli_versions_and_ignores_build_suffixes_for_ordering() {
        assert_eq!(
            version("claude 2.1.3 (Claude Code)").unwrap().to_string(),
            "2.1.3"
        );
        assert_eq!(version("rust-v0.177.3").unwrap().to_string(), "0.177.3");
        assert!(version("codex-cli 0.177.3-alpha.2")
            .unwrap()
            .cmp_precedence(&version("0.177.3").unwrap())
            .is_lt());
        assert!(version("unreported").is_none());
        assert!(repository("plugin-unknown").is_none());
    }
}
