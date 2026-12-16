//! First-run tour: whether the user has finished or skipped it, kept in
//! `~/.noai/tour.json` so it only shows again when they replay it from Settings.
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, path::PathBuf};

fn tour_path() -> Result<PathBuf, String> {
    Ok(crate::platform::home_dir()?.join(".noai").join("tour.json"))
}

fn read(path: &Path) -> Value {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({})),
        Err(_) => json!({}),
    }
}

/// `{ seen, outcome, step, at }`; an unreadable or missing file means "not seen".
fn load_from(path: &Path) -> Value {
    let saved = read(path);
    json!({
        "seen": saved.get("seen").and_then(Value::as_bool).unwrap_or(false),
        "outcome": saved.get("outcome").and_then(Value::as_str).unwrap_or(""),
        "step": saved.get("step").and_then(Value::as_u64).unwrap_or(0),
        "at": saved.get("at").and_then(Value::as_u64).unwrap_or(0),
    })
}

fn save_to(path: &Path, outcome: &str, step: u64) -> Result<Value, String> {
    let outcome = match outcome {
        "finished" | "skipped" => outcome,
        _ => return Err("Tour outcome must be finished or skipped".into()),
    };
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let value = json!({"seen": true, "outcome": outcome, "step": step, "at": at});
    let parent = path.parent().ok_or("Invalid tour path")?;
    fs::create_dir_all(parent).map_err(|error| format!("Cannot create ~/.noai: {error}"))?;
    let bytes = serde_json::to_vec_pretty(&value).map_err(|error| error.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| format!("Cannot save the tour state: {error}"))?;
    Ok(value)
}

fn reset_at(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Cannot reset the tour: {error}")),
    }
}

#[tauri::command]
pub fn get_tour() -> Result<Value, String> {
    Ok(load_from(&tour_path()?))
}

#[tauri::command]
pub fn set_tour(outcome: String, step: u64) -> Result<Value, String> {
    save_to(&tour_path()?, &outcome, step)
}

#[tauri::command]
pub fn reset_tour() -> Result<(), String> {
    reset_at(&tour_path()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tour_state_round_trips_and_resets() {
        let dir = std::env::temp_dir().join(format!("noai-tour-{}", std::process::id()));
        let path = dir.join(".noai").join("tour.json");
        assert_eq!(load_from(&path)["seen"], false);
        save_to(&path, "skipped", 3).unwrap();
        let saved = load_from(&path);
        assert_eq!(saved["seen"], true);
        assert_eq!(saved["outcome"], "skipped");
        assert_eq!(saved["step"], 3);
        assert!(save_to(&path, "bogus", 0).is_err());
        fs::write(&path, b"not json").unwrap();
        assert_eq!(load_from(&path)["seen"], false);
        reset_at(&path).unwrap();
        reset_at(&path).unwrap();
        assert_eq!(load_from(&path)["seen"], false);
        let _ = fs::remove_dir_all(dir);
    }
}
