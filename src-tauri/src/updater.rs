//! Update check against the project's GitHub releases. It finds the newest
//! release, picks this computer's installer (`platform::installer_rank`),
//! and on request downloads it to ~/Downloads and opens it
//! (`platform::open_installer`), so the person finishes the install with
//! their OS's usual installer. Nothing is installed silently.
use serde_json::{json, Value};
use std::path::PathBuf;

/// The repository whose releases are checked.
pub const REPOSITORY: &str = "Trimmendous/NoAI";

fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// `v1.2.3`, `1.2.3-beta.1` → (1, 2, 3). Pre-release suffixes are ignored.
fn parse_version(text: &str) -> Option<(u64, u64, u64)> {
    let core = text.trim().trim_start_matches(['v', 'V']);
    let core = core.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
    let major = parts.next()??;
    let minor = parts.next().unwrap_or(Some(0))?;
    let patch = parts.next().unwrap_or(Some(0))?;
    Some((major, minor, patch))
}

/// How big a jump `latest` is from `current`: "major", "minor", "patch", or None if not newer.
fn update_level(current: &str, latest: &str) -> Option<&'static str> {
    let (current, latest) = (parse_version(current)?, parse_version(latest)?);
    if latest <= current {
        None
    } else if latest.0 != current.0 {
        Some("major")
    } else if latest.1 != current.1 {
        Some("minor")
    } else {
        Some("patch")
    }
}

/// Whether an asset name fits this computer's processor (`universal` fits all;
/// a name without an architecture is accepted, ranked lower).
fn arch_rank(name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    let arm = ["aarch64", "arm64"].iter().any(|tag| name.contains(tag));
    let intel = ["x86_64", "x64", "amd64"]
        .iter()
        .any(|tag| name.contains(tag));
    let ours = match std::env::consts::ARCH {
        "aarch64" => arm,
        "x86_64" => intel,
        _ => false,
    };
    if name.contains("universal") || ours {
        Some(2)
    } else if !arm && !intel {
        Some(1)
    } else {
        None
    }
}

/// The best installer among a release's assets for this OS and processor.
fn pick_asset(assets: &[Value]) -> Option<(String, String)> {
    assets
        .iter()
        .filter_map(|asset| {
            let name = asset["name"].as_str()?;
            let url = asset["browser_download_url"].as_str()?;
            let rank = crate::platform::installer_rank(name)? as u16 * 10 + arch_rank(name)? as u16;
            Some((rank, name.to_owned(), url.to_owned()))
        })
        .max_by_key(|(rank, ..)| *rank)
        .map(|(_, name, url)| (name, url))
}

fn summarize_release(release: &Value) -> Value {
    let tag = release["tag_name"].as_str().unwrap_or("");
    let level = update_level(current_version(), tag);
    let asset = release["assets"]
        .as_array()
        .and_then(|assets| pick_asset(assets));
    json!({
        "current": current_version(),
        "latest": tag.trim_start_matches(['v', 'V']),
        "level": level,
        "name": release["name"].as_str().unwrap_or(tag),
        "notes": release["body"].as_str().unwrap_or("").chars().take(20_000).collect::<String>(),
        "url": release["html_url"].as_str().unwrap_or(""),
        "publishedAt": release["published_at"].as_str().unwrap_or(""),
        "asset": asset.map(|(name, url)| json!({"name": name, "url": url})),
    })
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Noai-updater")
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|error| error.to_string())
}

/// The newest published release and whether it's newer than this build.
/// `level` is null when this build is up to date, or no release was found.
#[tauri::command]
pub async fn check_for_update() -> Result<Value, String> {
    let response = client()?
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases/latest"
        ))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("Could not reach GitHub: {error}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // No published release yet (or the repository isn't public).
        return Ok(json!({"current": current_version(), "latest": null, "level": null}));
    }
    if !response.status().is_success() {
        return Err(format!("GitHub answered {}", response.status()));
    }
    let release: Value = response.json().await.map_err(|error| error.to_string())?;
    Ok(summarize_release(&release))
}

/// Every published release, newest first (drafts left out), each with this
/// computer's installer and whether it's newer than this build. The changelog
/// lists them so a person can pick the build to install.
#[tauri::command]
pub async fn list_releases() -> Result<Value, String> {
    let response = client()?
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases?per_page=30"
        ))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("Could not reach GitHub: {error}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(json!([]));
    }
    if !response.status().is_success() {
        return Err(format!("GitHub answered {}", response.status()));
    }
    let releases: Value = response.json().await.map_err(|error| error.to_string())?;
    Ok(Value::Array(
        releases
            .as_array()
            .map(|list| {
                list.iter()
                    .filter(|release| !release["draft"].as_bool().unwrap_or(false))
                    .map(|release| {
                        let mut summary = summarize_release(release);
                        summary["prerelease"] =
                            json!(release["prerelease"].as_bool().unwrap_or(false));
                        summary
                    })
                    .collect()
            })
            .unwrap_or_default(),
    ))
}

/// Only this repository's release downloads may be fetched.
fn allowed_download(url: &str) -> bool {
    url.starts_with(&format!(
        "https://github.com/{REPOSITORY}/releases/download/"
    )) && !url.contains("..")
}

fn safe_file_name(name: &str) -> Option<String> {
    let valid = !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    valid.then(|| name.to_owned())
}

/// Downloads the installer to ~/Downloads and opens it. Returns its path.
#[tauri::command]
pub async fn install_update(url: String, name: String) -> Result<String, String> {
    if !allowed_download(&url) {
        return Err("That download isn't one of Noai's releases.".into());
    }
    let name = safe_file_name(&name).ok_or("The installer has an unexpected name.")?;
    crate::platform::installer_rank(&name).ok_or("That installer isn't for this computer.")?;
    let response = client()?
        .get(&url)
        .send()
        .await
        .map_err(|error| format!("Download failed: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Download failed: GitHub answered {}",
            response.status()
        ));
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    let folder: PathBuf = crate::platform::home_dir()?.join("Downloads");
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let path = folder.join(&name);
    std::fs::write(&path, &bytes).map_err(|error| error.to_string())?;
    crate::platform::open_installer(&path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// A desktop notification from the app (a chat finished while you were away).
#[tauri::command]
pub fn notify_user(title: String, body: String) {
    let clip = |text: String, max: usize| text.chars().take(max).collect::<String>();
    crate::platform::notify(&clip(title, 120), &clip(body, 300));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_levels_follow_semver() {
        assert_eq!(update_level("0.1.0", "v1.0.0"), Some("major"));
        assert_eq!(update_level("0.1.0", "0.2.0"), Some("minor"));
        assert_eq!(update_level("0.1.0", "v0.1.1"), Some("patch"));
        assert_eq!(update_level("0.1.0", "0.1.0"), None);
        assert_eq!(update_level("0.2.0", "0.1.9"), None);
        assert_eq!(update_level("0.1.0", "v0.1.1-beta.2"), Some("patch"));
        assert_eq!(update_level("0.1.0", "nightly"), None);
    }

    #[test]
    fn downloads_are_limited_to_this_repositorys_releases() {
        assert!(allowed_download(&format!(
            "https://github.com/{REPOSITORY}/releases/download/v1.0.0/Noai_1.0.0_aarch64.dmg"
        )));
        assert!(!allowed_download("https://example.com/Noai.dmg"));
        assert!(!allowed_download(&format!(
            "https://github.com/{REPOSITORY}/releases/download/../../evil"
        )));
        assert_eq!(safe_file_name("../Noai.dmg"), None);
        assert_eq!(
            safe_file_name("Noai_1.0.0_x64-setup.exe").as_deref(),
            Some("Noai_1.0.0_x64-setup.exe")
        );
    }

    #[test]
    fn picks_an_installer_for_this_computer() {
        let assets = json!([
            {"name":"latest.json","browser_download_url":"https://x/latest.json"},
            {"name":"Noai_1.0.0_aarch64.dmg","browser_download_url":"https://x/a.dmg"},
            {"name":"Noai_1.0.0_x64.dmg","browser_download_url":"https://x/i.dmg"},
            {"name":"Noai_1.0.0_x64-setup.exe","browser_download_url":"https://x/s.exe"},
            {"name":"Noai_1.0.0_x64_en-US.msi","browser_download_url":"https://x/s.msi"},
            {"name":"Noai_1.0.0_amd64.AppImage","browser_download_url":"https://x/a.AppImage"},
            {"name":"Noai_1.0.0_arm64.AppImage","browser_download_url":"https://x/arm.AppImage"},
            {"name":"Noai_1.0.0_amd64.deb","browser_download_url":"https://x/a.deb"}
        ]);
        let (name, _) = pick_asset(assets.as_array().unwrap()).expect("an installer");
        let arm = std::env::consts::ARCH == "aarch64";
        let expected = if cfg!(target_os = "macos") {
            if arm {
                "Noai_1.0.0_aarch64.dmg"
            } else {
                "Noai_1.0.0_x64.dmg"
            }
        } else if cfg!(windows) {
            "Noai_1.0.0_x64_en-US.msi"
        } else if arm {
            "Noai_1.0.0_arm64.AppImage"
        } else {
            "Noai_1.0.0_amd64.AppImage"
        };
        assert_eq!(name, expected);
    }
}
