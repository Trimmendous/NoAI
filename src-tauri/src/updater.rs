//! Update check against the project's GitHub releases. It finds the newest
//! release, picks this computer's installer (`platform::installer_rank`),
//! and on request downloads it to ~/Downloads and opens it
//! (`platform::open_installer`), so the person finishes the install with
//! their OS's usual installer. Nothing is installed silently.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::Write;

/// The repository whose releases are checked.
pub const REPOSITORY: &str = "Trimmendous/NoAI";

fn current_version() -> &'static str {
    env!("NOAI_APP_VERSION")
}

/// How big a jump the latest version is from the current build.
fn update_level(current: &str, latest: &str) -> Option<&'static str> {
    let current = semver::Version::parse(current.trim_start_matches(['v', 'V'])).ok()?;
    let latest = semver::Version::parse(latest.trim_start_matches(['v', 'V'])).ok()?;
    if !latest.cmp_precedence(&current).is_gt() {
        None
    } else if latest.major != current.major {
        Some("major")
    } else if latest.minor != current.minor {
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

/// The best verifiable installer among a release's assets for this OS and processor.
fn pick_asset(assets: &[Value]) -> Option<&Value> {
    assets
        .iter()
        .filter_map(|asset| {
            let name = asset["name"].as_str()?;
            asset["id"].as_u64()?;
            asset_digest(asset)?;
            safe_file_name(name)?;
            let rank = crate::platform::installer_rank(name)? as u16 * 10 + arch_rank(name)? as u16;
            Some((rank, asset))
        })
        .max_by_key(|(rank, ..)| *rank)
        .map(|(_, asset)| asset)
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
        "asset": asset.map(|asset| json!({"name": asset["name"], "id": asset["id"]})),
    })
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Noai-updater")
        .https_only(true)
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

fn asset_digest(asset: &Value) -> Option<&str> {
    let digest = asset["digest"].as_str()?.strip_prefix("sha256:")?;
    (digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(digest)
}

/// Resolve the selected asset through this repository, verify the download, then open it.
#[tauri::command]
pub async fn install_update(asset_id: u64) -> Result<String, String> {
    let client = client()?;
    let asset: Value = client
        .get(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases/assets/{asset_id}"
        ))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Could not verify this release asset: {error}"))?
        .json()
        .await
        .map_err(|error| format!("Could not read release asset metadata: {error}"))?;
    let digest = asset_digest(&asset)
        .ok_or("GitHub did not provide a SHA-256 digest for this installer.")?;
    let size = asset["size"]
        .as_u64()
        .filter(|size| *size > 0)
        .ok_or("GitHub did not provide the installer size.")?;
    let url = asset["browser_download_url"]
        .as_str()
        .filter(|url| allowed_download(url))
        .ok_or("That download isn't one of Noai's releases.")?;
    let name = asset["name"]
        .as_str()
        .and_then(safe_file_name)
        .ok_or("The installer has an unexpected name.")?;
    crate::platform::installer_rank(&name)
        .and_then(|_| arch_rank(&name))
        .ok_or("That installer isn't for this computer.")?;

    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|error| format!("Download failed: {error}"))?;
    let folder = crate::platform::home_dir()?.join("Downloads");
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix("Noai-download-")
        .suffix(&format!("-{name}"))
        .tempfile_in(&folder)
        .map_err(|error| error.to_string())?;
    let mut received = 0;
    let mut hash = Sha256::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        received += chunk.len() as u64;
        if received > size {
            return Err("The installer is larger than the release metadata reports.".into());
        }
        hash.update(&chunk);
        file.write_all(&chunk).map_err(|error| error.to_string())?;
    }
    if received != size || !format!("{:x}", hash.finalize()).eq_ignore_ascii_case(digest) {
        return Err("The download did not match the published installer.".into());
    }
    file.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    let path = file
        .into_temp_path()
        .keep()
        .map_err(|error| error.to_string())?;
    crate::platform::open_installer(&path).map_err(|error| error.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// A desktop notification from the app (a chat finished while you were away).
/// Clicking it opens `target` (e.g. `chat:<id>`) in the main window.
#[tauri::command]
pub fn notify_user(title: String, body: String, target: Option<String>) {
    let clip = |text: String, max: usize| text.chars().take(max).collect::<String>();
    crate::platform::notify_to(
        &clip(title, 120),
        &clip(body, 300),
        &target.unwrap_or_default(),
    );
}

/// Whether the system will show Noai's notifications (`on`, `quiet`, `off`,
/// `asking`, `unknown`). Asks for permission if the user never answered.
#[tauri::command]
pub async fn notification_state() -> crate::platform::NotifyState {
    tokio::task::spawn_blocking(crate::platform::notification_state)
        .await
        .unwrap_or(crate::platform::NotifyState::Unknown)
}

/// The system's notification settings, open at Noai where possible.
#[tauri::command]
pub fn open_notification_settings() -> Result<(), String> {
    crate::platform::open_notification_settings()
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
    fn only_assets_with_valid_sha256_metadata_are_installable() {
        assert_eq!(asset_digest(&json!({})), None);
        assert_eq!(
            asset_digest(&json!({"digest": format!("sha256:{}", "z".repeat(64))})),
            None
        );
        assert_eq!(asset_digest(&json!({"digest": "sha256:123"})), None);
        assert_eq!(update_level("0.1.0", "v0.1.0-beta.1"), None);
        assert_eq!(update_level("0.1.0-beta.1", "v0.1.0"), Some("patch"));
    }

    #[test]
    fn picks_an_installer_for_this_computer() {
        let mut assets = json!([
            {"name":"latest.json","browser_download_url":"https://x/latest.json"},
            {"name":"Noai_1.0.0_aarch64.dmg","browser_download_url":"https://x/a.dmg"},
            {"name":"Noai_1.0.0_x64.dmg","browser_download_url":"https://x/i.dmg"},
            {"name":"Noai_1.0.0_x64-setup.exe","browser_download_url":"https://x/s.exe"},
            {"name":"Noai_1.0.0_x64_en-US.msi","browser_download_url":"https://x/s.msi"},
            {"name":"Noai_1.0.0_amd64.AppImage","browser_download_url":"https://x/a.AppImage"},
            {"name":"Noai_1.0.0_arm64.AppImage","browser_download_url":"https://x/arm.AppImage"},
            {"name":"Noai_1.0.0_amd64.deb","browser_download_url":"https://x/a.deb"}
        ]);
        for asset in assets.as_array_mut().unwrap() {
            asset["id"] = json!(1);
            asset["digest"] = json!(format!("sha256:{}", "a".repeat(64)));
        }
        let name = pick_asset(assets.as_array().unwrap()).expect("an installer")["name"]
            .as_str()
            .unwrap();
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
