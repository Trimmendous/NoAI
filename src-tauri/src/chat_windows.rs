//! Chats torn off into their own windows. The main window stays the owner of
//! every chat: a chat window only shows one conversation and forwards what the
//! user does (send, stop, dock back) to the main window as events.
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

fn label(conversation_id: &str) -> Result<String, String> {
    let valid = !conversation_id.is_empty()
        && conversation_id.len() <= 64
        && conversation_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-');
    if valid {
        Ok(format!("chat-{conversation_id}"))
    } else {
        Err("Invalid conversation id".into())
    }
}

/// Opens (or brings forward) the window for one chat, near `x`,`y` when given.
#[tauri::command]
pub fn open_chat_window(
    app: AppHandle,
    conversation_id: String,
    title: String,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    let label = label(&conversation_id)?;
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        return window.set_focus().map_err(|error| error.to_string());
    }
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let mut builder = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("chat-window.html?id={conversation_id}").into()),
    )
    .title(if title.is_empty() {
        "Noai chat".to_owned()
    } else {
        title
    })
    .inner_size(560.0, 720.0)
    .min_inner_size(360.0, 420.0);
    if let (Some(x), Some(y)) = (x, y) {
        if x.is_finite() && y.is_finite() {
            builder = builder.position(x, y);
        }
    }
    let window = builder.build().map_err(|error| error.to_string())?;
    // Tell the main window when the chat window goes away, however it closed.
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            crate::chat_commands::stop_window(&label);
            let _ = handle.emit_to("main", "noai:chat-window-closed", &conversation_id);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn focus_chat_window(app: AppHandle, conversation_id: String) -> Result<bool, String> {
    let Some(window) = app.get_webview_window(&label(&conversation_id)?) else {
        return Ok(false);
    };
    let _ = window.unminimize();
    window.set_focus().map_err(|error| error.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn close_chat_window(app: AppHandle, conversation_id: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&label(&conversation_id)?) {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// Percent-encodes a query value (everything but unreserved characters).
fn query_value(text: &str) -> String {
    text.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

/// Opens (or brings forward) a window showing the whole SUMMARY.md / README.md
/// that `read_summary` finds in `dirs`. The window reads it the same way, so it
/// can't be pointed at any other file.
#[tauri::command]
pub fn open_summary_window(app: AppHandle, dirs: Vec<String>, title: String) -> Result<(), String> {
    use std::hash::{Hash, Hasher};
    if dirs.is_empty() || dirs.len() > 8 {
        return Err("No folder to read".into());
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    dirs.hash(&mut hasher);
    let label = format!("doc-{:016x}", hasher.finish());
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        return window.set_focus().map_err(|error| error.to_string());
    }
    let encoded = serde_json::to_string(&dirs).map_err(|error| error.to_string())?;
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(format!("summary-window.html?dirs={}", query_value(&encoded)).into()),
    )
    .title(if title.is_empty() {
        "Noai".to_owned()
    } else {
        title
    })
    .inner_size(760.0, 820.0)
    .min_inner_size(360.0, 360.0)
    .build()
    .map(|_| ())
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn window_labels_only_accept_plain_ids() {
        assert_eq!(super::label("1f2e-ab").unwrap(), "chat-1f2e-ab");
        assert!(super::label("../x").is_err());
        assert!(super::label("").is_err());
    }

    #[test]
    fn query_values_are_percent_encoded() {
        assert_eq!(
            super::query_value(r#"["/a b/ü"]"#),
            "%5B%22%2Fa%20b%2F%C3%BC%22%5D"
        );
    }
}
