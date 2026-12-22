use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

static SAVE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn workspace_path() -> Result<PathBuf, String> {
    Ok(crate::platform::app_data_dir()?.join("workspace.json"))
}

pub fn load() -> Result<Option<Value>, String> {
    let path = workspace_path()?;
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| format!("Cannot parse saved workspace: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Cannot read workspace: {error}")),
    }
}

pub fn save(workspace: Value) -> Result<(), String> {
    // Settings › Privacy just erased everything; Noai is about to quit.
    if crate::privacy::erased() {
        return Ok(());
    }
    let path = workspace_path()?;
    let parent = path.parent().ok_or("Invalid workspace path")?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Cannot create app data directory: {error}"))?;
    let bytes = serde_json::to_vec_pretty(&workspace)
        .map_err(|error| format!("Cannot serialize workspace: {error}"))?;
    let sequence = SAVE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let temp = path.with_extension(format!("{}.{}.tmp", std::process::id(), sequence));
    let write_result = (|| -> std::io::Result<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        crate::platform::restrict_new_file(&mut options);
        let mut file = options.open(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, &path)?;
        crate::platform::sync_parent_dir(&path)
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    write_result.map_err(|error| format!("Cannot save workspace: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_isolation() {
        if let Ok(expected) = std::env::var("NOAI_TEST_WORKSPACE_VALUE") {
            assert_eq!(load().unwrap(), None);
            let value = serde_json::json!({"fixture": expected});
            save(value.clone()).unwrap();
            assert_eq!(load().unwrap(), Some(value));
            return;
        }
        let root = tempfile::tempdir().unwrap();
        for label in ["one", "two"] {
            let directory = root.path().join(label);
            let result = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "storage::tests::workspace_isolation"])
                .env("NOAI_DATA_DIR", &directory)
                .env("NOAI_TEST_WORKSPACE_VALUE", label)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stdout)
            );
            assert!(directory.join("workspace.json").is_file());
        }
        let first = fs::read(root.path().join("one/workspace.json")).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&first).unwrap(),
            serde_json::json!({"fixture": "one"})
        );
    }
}
