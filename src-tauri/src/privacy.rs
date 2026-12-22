//! Settings › Privacy: what Noai keeps on this computer, and erasing all of it.
//!
//! Erasing removes only what Noai itself wrote: its data folder, ~/.noai (chat
//! workspaces only when asked), the background service, the wake helper and
//! the window's storage. Agents' own history and logins, project folders and
//! the app itself stay.
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::AppHandle;

/// Set once everything is erased, so a late save from the window can't put
/// the chat list back before Noai quits.
static ERASED: AtomicBool = AtomicBool::new(false);

pub fn erased() -> bool {
    ERASED.load(Ordering::SeqCst)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FootprintItem {
    pub id: String,
    pub label: String,
    pub path: String,
    /// The folder to show for it: itself, or the folder a file is in.
    pub folder: String,
    pub bytes: u64,
    /// Folders inside (chat workspaces only).
    pub count: Option<u64>,
    /// Only erased when you tick it (chat workspaces).
    pub optional: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Footprint {
    pub items: Vec<FootprintItem>,
    /// The wake helper and its sudoers rule are installed.
    pub wake_helper: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EraseReport {
    pub removed: Vec<String>,
    /// What couldn't be removed, in plain words.
    pub problems: Vec<String>,
}

/// A folder Noai made for a chat with no project: `~/.noai/<uuid>`.
fn is_workspace(path: &Path) -> bool {
    path.is_dir()
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| uuid::Uuid::parse_str(name).is_ok())
}

/// Never erase anything that isn't plainly Noai's: the last part of the path
/// must name Noai, or it must sit directly inside ~/.noai.
fn safe_to_erase(path: &Path, home: &Path) -> bool {
    if !path.is_absolute() || path == home || path.parent().is_none() || home.starts_with(path) {
        return false;
    }
    let named = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.to_ascii_lowercase().contains("noai"));
    named || path.parent() == Some(&home.join(".noai"))
}

/// Size on disk, without following links, giving up past 200,000 entries.
fn size_of(path: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![path.to_path_buf()];
    let mut seen = 0u32;
    while let Some(next) = stack.pop() {
        seen += 1;
        if seen > 200_000 {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&next) else {
            continue;
        };
        if meta.is_dir() {
            if let Ok(entries) = fs::read_dir(&next) {
                stack.extend(entries.flatten().map(|entry| entry.path()));
            }
        } else {
            total += meta.len();
        }
    }
    total
}

struct Places {
    home: PathBuf,
    data: Option<PathBuf>,
    noai: PathBuf,
}

fn places() -> Result<Places, String> {
    let home = crate::platform::home_dir()?;
    Ok(Places {
        data: crate::platform::app_data_dir().ok(),
        noai: home.join(".noai"),
        home,
    })
}

/// ~/.noai split into chat workspaces and everything else (plugins, digest,
/// insights, the tour).
fn noai_entries(noai: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let entries: Vec<PathBuf> = fs::read_dir(noai)
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default();
    entries.into_iter().partition(|path| is_workspace(path))
}

fn footprint_now() -> Result<Footprint, String> {
    let places = places()?;
    let mut items = Vec::new();
    let mut push = |id: &str, label: &str, path: &Path, bytes: u64, count, optional| {
        let folder = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        items.push(FootprintItem {
            id: id.into(),
            label: label.into(),
            path: path.to_string_lossy().into_owned(),
            folder: folder.to_string_lossy().into_owned(),
            bytes,
            count,
            optional,
        })
    };
    if let Some(data) = places.data.as_deref().filter(|path| path.exists()) {
        push(
            "data",
            "Chats, jobs, run history and settings",
            data,
            size_of(data),
            None,
            false,
        );
    }
    let (workspaces, rest) = noai_entries(&places.noai);
    if !rest.is_empty() {
        let bytes = rest.iter().map(|path| size_of(path)).sum();
        push(
            "noai",
            "Plugins, digests, insights and the tour",
            &places.noai,
            bytes,
            None,
            false,
        );
    }
    if !workspaces.is_empty() {
        let bytes = workspaces.iter().map(|path| size_of(path)).sum();
        push(
            "workspaces",
            "Chat workspaces (for chats without a project)",
            &places.noai,
            bytes,
            Some(workspaces.len() as u64),
            true,
        );
    }
    for (index, (label, path)) in crate::platform::footprint().into_iter().enumerate() {
        if path.exists() {
            push(
                &format!("os-{index}"),
                label,
                &path,
                size_of(&path),
                None,
                false,
            );
        }
    }
    Ok(Footprint {
        items,
        wake_helper: crate::platform::wake_enabled(),
    })
}

/// Everything Noai keeps on this computer, with sizes.
#[tauri::command]
pub async fn privacy_footprint() -> Result<Footprint, String> {
    tauri::async_runtime::spawn_blocking(footprint_now)
        .await
        .map_err(|error| error.to_string())?
}

fn remove(path: &Path, home: &Path, report: &mut EraseReport) {
    if !path.exists() && fs::symlink_metadata(path).is_err() {
        return;
    }
    if !safe_to_erase(path, home) {
        report.problems.push(format!(
            "Left {} alone: it doesn't look like Noai's.",
            path.display()
        ));
        return;
    }
    let result = if fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir()) {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    match result {
        Ok(()) => report.removed.push(path.to_string_lossy().into_owned()),
        Err(error) => report
            .problems
            .push(format!("Couldn't remove {}: {error}", path.display())),
    }
}

/// Stops the background service, removes the wake helper (asking for your
/// password), deletes every file Noai wrote and then quits. Refuses while a
/// chat or job is running.
#[tauri::command]
pub async fn erase_noai_data(
    app: AppHandle,
    include_workspaces: bool,
) -> Result<EraseReport, String> {
    let handle = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || erase(&handle, include_workspaces))
        .await
        .map_err(|error| error.to_string())??;
    // Give the window a moment to say it's done, then quit.
    let exit = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        exit.exit(0);
    });
    Ok(report)
}

fn erase(app: &AppHandle, include_workspaces: bool) -> Result<EraseReport, String> {
    let places = places()?;
    // 1. The daemon refuses to stop while it's running anything; so do we.
    let daemon_up =
        crate::ipc::request::<serde_json::Value>(app, serde_json::json!({"command": "ping"}))
            .is_ok();
    if daemon_up
        && crate::ipc::request::<serde_json::Value>(app, serde_json::json!({"command": "shutdown"}))
            .is_err()
    {
        return Err(
            "A chat or job is still running. Stop it (or wait for it to finish), then erase again."
                .into(),
        );
    }
    // 2. Unload the service so nothing starts the daemon again.
    crate::platform::remove_user_service();
    std::thread::sleep(Duration::from_millis(300));

    let mut report = EraseReport {
        removed: Vec::new(),
        problems: Vec::new(),
    };
    // 3. The wake helper lives in system folders and needs your password.
    if crate::platform::wake_enabled() {
        if let Err(error) = crate::platform::disable_wake() {
            report.problems.push(format!(
                "The wake helper is still installed ({error}). Turn off \"Wake the computer\" in a fresh copy of Noai, or remove it by hand."
            ));
        }
    }
    ERASED.store(true, Ordering::SeqCst);

    // 4. Files.
    let mut targets: Vec<PathBuf> = Vec::new();
    if let Some(data) = places.data.clone() {
        targets.push(data);
    }
    if include_workspaces {
        targets.push(places.noai.clone());
    } else {
        targets.extend(noai_entries(&places.noai).1);
    }
    targets.extend(
        crate::platform::footprint()
            .into_iter()
            .map(|(_, path)| path),
    );
    for path in &targets {
        remove(path, &places.home, &mut report);
    }
    // ~/.noai itself, once nothing is left in it.
    let _ = fs::remove_dir(&places.noai);
    // The window may write its storage once more as it closes, so sweep the
    // same places again just after Noai quits.
    let sweep: Vec<PathBuf> = targets
        .into_iter()
        .filter(|path| safe_to_erase(path, &places.home))
        .collect();
    crate::platform::remove_after_exit(&sweep);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_that_are_plainly_noais_are_erased() {
        let home = Path::new("/Users/me");
        assert!(safe_to_erase(
            Path::new("/Users/me/Library/Application Support/dev.noai.desktop"),
            home
        ));
        assert!(safe_to_erase(Path::new("/Users/me/.noai"), home));
        assert!(safe_to_erase(Path::new("/Users/me/.noai/plugins"), home));
        assert!(safe_to_erase(
            Path::new("/Users/me/Library/Logs/noai"),
            home
        ));
        assert!(!safe_to_erase(Path::new("/Users/me"), home));
        assert!(!safe_to_erase(Path::new("/Users"), home));
        assert!(!safe_to_erase(Path::new("/"), home));
        assert!(!safe_to_erase(Path::new("/Users/me/Documents"), home));
        assert!(!safe_to_erase(Path::new("relative/noai"), home));
        // NOAI_DATA_DIR pointed somewhere that isn't Noai's.
        assert!(!safe_to_erase(
            Path::new("/Users/me/Library/Application Support"),
            home
        ));
    }

    #[test]
    fn workspaces_are_told_apart_from_the_rest_of_dot_noai() {
        let root = std::env::temp_dir().join(format!("noai-privacy-{}", uuid::Uuid::new_v4()));
        let noai = root.join(".noai");
        let workspace = noai.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(noai.join("plugins")).unwrap();
        fs::write(noai.join("tour.json"), "{}").unwrap();
        fs::write(workspace.join("notes.md"), "hello").unwrap();
        let (workspaces, rest) = noai_entries(&noai);
        assert_eq!(workspaces, vec![workspace.clone()]);
        assert_eq!(rest.len(), 2);
        assert_eq!(size_of(&workspace), 5);
        fs::remove_dir_all(&root).unwrap();
    }
}
