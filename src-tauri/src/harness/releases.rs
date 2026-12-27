//! Public release metadata for the installed agent CLIs.
use crate::providers::{AccountSection, SetupGuide, SetupStep};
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

fn latest_release_url(repo: &str) -> String {
    format!("https://api.github.com/repos/{repo}/releases/latest")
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
    /// A newer release exists, but the installer doesn't have it yet.
    waiting: Option<String>,
}

async fn check(
    client: reqwest::Client,
    installed: InstalledCli,
    repo: &'static str,
) -> Option<CliRelease> {
    let current = version(&installed.version)?;
    let release: Release = client
        .get(latest_release_url(repo))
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
    let plan = update_plan(&installed.id);
    let update_method = plan.as_ref().map(|plan| plan.method);
    let mut available = latest.cmp_precedence(&current).is_gt();
    let mut waiting = None;
    // Offer the update only once the installer can deliver it.
    if available {
        if let Some(source) = plan.and_then(|plan| plan.source) {
            if let Some(packaged) = installable_version(&client, &source).await {
                if !packaged.cmp_precedence(&current).is_gt() {
                    available = false;
                    waiting = Some(format!(
                        "{latest} is out, but {} still has {packaged}.",
                        source.name()
                    ));
                }
            }
        }
    }
    Some(CliRelease {
        id: installed.id,
        installed_version: installed.version,
        version: latest.to_string(),
        url: url.into(),
        available,
        waiting,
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
    /// Where to ask which version this installer would install now.
    source: Option<PackageSource>,
}

/// A package manager's own record of a CLI. GitHub often has a release days
/// before Homebrew (or npm) packages it, and updating then installs the same
/// version again.
#[derive(Clone)]
enum PackageSource {
    Formula(String),
    Cask(String),
    Npm(&'static str),
}

impl PackageSource {
    fn url(&self) -> String {
        match self {
            Self::Formula(name) => format!("https://formulae.brew.sh/api/formula/{name}.json"),
            Self::Cask(name) => format!("https://formulae.brew.sh/api/cask/{name}.json"),
            Self::Npm(package) => format!("https://registry.npmjs.org/{package}/latest"),
        }
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Formula(_) | Self::Cask(_) => "Homebrew",
            Self::Npm(_) => "npm",
        }
    }

    /// The version in the package manager's answer (casks may add `,build`).
    fn read(&self, body: &serde_json::Value) -> Option<Version> {
        let raw = match self {
            Self::Formula(_) => body["versions"]["stable"].as_str()?,
            Self::Cask(_) => body["version"].as_str()?.split(',').next()?,
            Self::Npm(_) => body["version"].as_str()?,
        };
        version(raw)
    }
}

async fn installable_version(client: &reqwest::Client, source: &PackageSource) -> Option<Version> {
    let body: serde_json::Value = client
        .get(source.url())
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    source.read(&body)
}

/// Where Noai looks for an agent's new versions and release notes, and where
/// this computer's copy is updated from. Shown in its Account window.
pub fn release_sources(id: &str, installed: bool) -> AccountSection {
    let title = "Where new versions and release notes come from";
    let Some(repo) = repository(id) else {
        return AccountSection::new(
            title,
            "Noai doesn’t check for new versions of this agent.",
            vec![],
        );
    };
    let mut steps = vec![
        SetupStep::link(
            "The latest version number and its release notes.",
            &latest_release_url(repo),
        ),
        SetupStep::link(
            "Every release, to read in your browser.",
            &format!("https://github.com/{repo}/releases"),
        ),
    ];
    if let Some(plan) = installed.then(|| update_plan(id)).flatten() {
        steps.push(match &plan.source {
            Some(source) => SetupStep::link(
                &format!(
                    "Your copy was installed with {}, so an update is only offered once it’s here.",
                    source.name()
                ),
                &source.url(),
            ),
            None => SetupStep::run(
                "Your copy updates itself with its built-in updater.",
                &format!(
                    "{} {}",
                    plan.program
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy(),
                    plan.args.join(" ")
                ),
            ),
        });
    }
    AccountSection::new(
        title,
        "Noai compares your installed version with the agent’s latest release on GitHub.",
        steps,
    )
}

/// The npm packages an agent's CLI ships as, newest name first.
fn npm_packages(id: &str) -> &'static [&'static str] {
    match id {
        "codex" => &["@openai/codex"],
        "claude" => &["@anthropic-ai/claude-code"],
        "gemini" => &["@google/gemini-cli"],
        "copilot" => &["@github/copilot"],
        // OpenCode moved to @opencode/cli at 2.0; opencode-ai stopped at 1.19.
        "opencode" => &["@opencode/cli", LEGACY_OPENCODE],
        "qwen" => &["@qwen-code/qwen-code"],
        _ => &[],
    }
}

/// The old OpenCode package. `npm install -g opencode-ai@latest` can't reach
/// 2.x, so Noai doesn't offer it as an update: moving needs
/// `npm uninstall -g opencode-ai && npm install -g @opencode/cli`.
const LEGACY_OPENCODE: &str = "opencode-ai";

/// Which of `packages` installed `target`, and its `node_modules` folder.
fn npm_package_of<'a>(target: &Path, packages: &[&'a str]) -> Option<(PathBuf, &'a str)> {
    packages.iter().find_map(|package| {
        target
            .ancestors()
            .find(|directory| {
                directory.ends_with("node_modules") && target.starts_with(directory.join(package))
            })
            .map(|root| (root.to_owned(), *package))
    })
}

// npm on Windows creates a .cmd launcher beside node_modules rather
// than a symlink into it. Only recognize the agent's known package names.
fn npm_shim_package<'a>(target: &Path, packages: &[&'a str]) -> Option<(PathBuf, &'a str)> {
    if !target.extension()?.eq_ignore_ascii_case("cmd") || target.metadata().ok()?.len() > 65536 {
        return None;
    }
    let script = std::fs::read_to_string(target).ok()?.replace('\\', "/");
    let root = target.parent()?.join("node_modules").canonicalize().ok()?;
    packages.iter().find_map(|package| {
        let entry = format!("/node_modules/{package}/");
        (script.contains(&entry) && root.join(package).join("package.json").is_file())
            .then(|| (root.clone(), *package))
    })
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
                source: None,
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
                source: Some(if kind == "--formula" {
                    PackageSource::Formula(name.to_owned())
                } else {
                    PackageSource::Cask(name.to_owned())
                }),
            });
        }
    }

    let packages = npm_packages(id);
    let (root, package) =
        npm_package_of(&target, packages).or_else(|| npm_shim_package(&target, packages))?;
    if package == LEGACY_OPENCODE {
        return None;
    }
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
        npm_package_root: Some((root, package)),
        source: Some(PackageSource::Npm(package)),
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

#[derive(Serialize)]
#[serde(untagged)]
pub enum CliUpdateError {
    Message(String),
    Guide(SetupGuide),
}

impl From<String> for CliUpdateError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

impl From<&str> for CliUpdateError {
    fn from(message: &str) -> Self {
        Self::Message(message.into())
    }
}

fn permission_guide(plan: &UpdatePlan, output: &str) -> Option<SetupGuide> {
    let output = output.to_ascii_lowercase();
    if ![
        "eacces",
        "eperm",
        "permission denied",
        "access is denied",
        "not writable",
    ]
    .iter()
    .any(|message| output.contains(message))
    {
        return None;
    }

    let (summary, steps) = match &plan.source {
        Some(PackageSource::Npm("@anthropic-ai/claude-code")) => (
            "npm couldn’t write to the Claude Code installation. Anthropic’s native installer can install Claude Code for your user account.",
            vec![SetupStep::link(
                "Open Anthropic’s native installation instructions",
                "https://code.claude.com/docs/en/setup#install-claude-code",
            )],
        ),
        Some(PackageSource::Npm(_)) => (
            "npm couldn’t write to the CLI’s installation. Set up a user-owned global npm directory or use a Node version manager.",
            vec![
                SetupStep::link(
                    "Open npm’s guide to fixing global install permissions",
                    "https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally/",
                ),
                SetupStep::run(
                    "After setting up npm for your user account, run this in a terminal.",
                    &format!("npm {}", plan.args.join(" ")),
                ),
            ],
        ),
        Some(PackageSource::Formula(_) | PackageSource::Cask(_)) => (
            "Homebrew couldn’t write to the CLI’s installation. Run Homebrew’s diagnostics in a terminal for instructions specific to this machine.",
            vec![
                SetupStep::run("Check the Homebrew installation.", "brew doctor"),
                SetupStep::run(
                    "After fixing the reported permissions, retry the update.",
                    &format!("brew {}", plan.args.join(" ")),
                ),
            ],
        ),
        None => return None,
    };
    Some(SetupGuide {
        title: "CLI update needs attention".into(),
        summary: summary.into(),
        steps,
    })
}

fn installed_cli_version(id: &str) -> Option<Version> {
    let agent = crate::harness::get(id)?;
    let binary = crate::adapters::find_binary(agent.executable())?;
    version(&crate::adapters::bounded_version(&binary)?)
}

static UPDATING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn update_installed_cli(
    app: tauri::AppHandle,
    id: String,
) -> Result<String, CliUpdateError> {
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
    let before = {
        let id = id.clone();
        tokio::task::spawn_blocking(move || installed_cli_version(&id))
            .await
            .map_err(|error| error.to_string())?
    };
    let result = tokio::time::timeout(
        Duration::from_secs(300),
        command(&plan.program, &plan.args)?.output(),
    )
    .await
    .map_err(|_| "The CLI updater timed out.")?
    .map_err(|error| error.to_string())?;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        let stdout = String::from_utf8_lossy(&result.stdout);
        if let Some(guide) =
            permission_guide(&plan, &stderr).or_else(|| permission_guide(&plan, &stdout))
        {
            return Err(CliUpdateError::Guide(guide));
        }
        let detail = stderr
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
        }
        .into());
    }
    let method = plan.method;
    Ok(tokio::task::spawn_blocking(move || {
        let after = installed_cli_version(&id)
            .ok_or_else(|| "Could not verify the installed version.".to_owned())?;
        if before.as_ref() == Some(&after) {
            return Err(format!(
                "{method} has nothing newer than {after} yet. The new release usually reaches it within a few days."
            ));
        }
        Ok(after.to_string())
    })
    .await
    .map_err(|error| error.to_string())??)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_sources_name_the_addresses_that_are_checked() {
        let urls = |id| -> Vec<String> {
            release_sources(id, false)
                .steps
                .into_iter()
                .filter_map(|step| step.url)
                .collect()
        };
        assert_eq!(
            urls("codex"),
            [
                "https://api.github.com/repos/openai/codex/releases/latest",
                "https://github.com/openai/codex/releases"
            ]
        );
        assert!(urls("grok").is_empty());
    }

    #[test]
    fn npm_permission_errors_use_installer_specific_guidance() {
        let mut plan = UpdatePlan {
            method: "npm",
            program: "npm".into(),
            args: vec![
                "install".into(),
                "--global".into(),
                "@openai/codex@latest".into(),
            ],
            npm_package_root: None,
            source: Some(PackageSource::Npm("@openai/codex")),
        };
        let failure = format!(
            "npm ERR! code EACCES\nnpm ERR! syscall rename\n{}",
            "additional log output".repeat(50)
        );
        let guide = permission_guide(&plan, &failure).unwrap();
        assert_eq!(
            guide.steps[1].command.as_deref(),
            Some("npm install --global @openai/codex@latest")
        );
        assert!(permission_guide(&plan, "npm error code ECONNRESET").is_none());

        plan.source = Some(PackageSource::Npm("@anthropic-ai/claude-code"));
        let guide = permission_guide(&plan, &failure).unwrap();
        assert!(guide.steps[0]
            .url
            .as_deref()
            .unwrap()
            .starts_with("https://code.claude.com/"));
        assert!(guide.steps.iter().all(|step| step.command.is_none()));
    }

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

    #[test]
    fn reads_what_each_package_manager_would_install() {
        let formula = PackageSource::Formula("gemini-cli".into());
        let body = serde_json::json!({"versions": {"stable": "0.73.0", "head": null}});
        assert_eq!(formula.read(&body).unwrap().to_string(), "0.73.0");
        assert_eq!(
            formula.url(),
            "https://formulae.brew.sh/api/formula/gemini-cli.json"
        );
        let cask = PackageSource::Cask("codex".into());
        let body = serde_json::json!({"version": "0.178.0,abc123"});
        assert_eq!(cask.read(&body).unwrap().to_string(), "0.178.0");
        let npm = PackageSource::Npm("@google/gemini-cli");
        assert_eq!(
            npm.read(&serde_json::json!({"version": "0.74.0"}))
                .unwrap()
                .to_string(),
            "0.74.0"
        );
        assert!(formula.read(&serde_json::json!({})).is_none());
    }

    #[test]
    fn npm_shim_requires_a_matching_installed_package() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("node_modules");
        let package = root.join("@openai/codex");
        std::fs::create_dir_all(&package).unwrap();
        let shim = dir.path().join("codex.cmd");
        std::fs::write(&shim, r#""%dp0%\node_modules\@openai\codex\bin\codex.js""#).unwrap();
        assert!(npm_shim_package(&shim, npm_packages("codex")).is_none());
        std::fs::write(package.join("package.json"), "{}").unwrap();
        assert_eq!(
            npm_shim_package(&shim, npm_packages("codex")),
            Some((root.canonicalize().unwrap(), "@openai/codex"))
        );
        assert!(npm_shim_package(&shim, npm_packages("gemini")).is_none());
    }

    #[test]
    fn finds_the_npm_package_that_installed_opencode() {
        let packages = npm_packages("opencode");
        let current = Path::new("/opt/homebrew/lib/node_modules/@opencode/cli/bin/opencode.exe");
        assert_eq!(
            npm_package_of(current, packages),
            Some((
                PathBuf::from("/opt/homebrew/lib/node_modules"),
                "@opencode/cli"
            ))
        );
        let legacy = Path::new("/usr/local/lib/node_modules/opencode-ai/bin/opencode");
        assert_eq!(
            npm_package_of(legacy, packages).map(|(_, package)| package),
            Some(LEGACY_OPENCODE)
        );
        let other = Path::new("/opt/homebrew/Cellar/opencode/2.5.1/bin/opencode");
        assert_eq!(npm_package_of(other, packages), None);
    }
}
