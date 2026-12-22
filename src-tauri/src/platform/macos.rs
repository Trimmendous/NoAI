//! macOS: Application Support data, launchd LaunchAgent, Homebrew locations.
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

// Keep in sync with `scripts/service/launchd.mjs`.
const LAUNCHD_LABEL: &str = "dev.noai.daemon";
const BUNDLE_ID: &str = "dev.noai.desktop";

pub fn install_find_menu(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{MenuItem, MenuItemKind, PredefinedMenuItem},
        Manager,
    };

    let Some(menu) = app.menu() else {
        return Ok(());
    };
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        if submenu.text()? != "Edit" {
            continue;
        }
        let find = MenuItem::with_id(
            app,
            "find-on-page",
            "Find on Page…",
            true,
            Some("CmdOrCtrl+F"),
        )?;
        submenu.append_items(&[&PredefinedMenuItem::separator(app)?, &find])?;
        app.on_menu_event(|app, event| {
            if event.id().as_ref() == "find-on-page" {
                if let Some(window) = app
                    .webview_windows()
                    .into_values()
                    .find(|window| window.is_focused().unwrap_or(false))
                {
                    let _ = window.eval("window.dispatchEvent(new Event('noai:find-page'))");
                }
            }
        });
        break;
    }
    Ok(())
}

pub fn data_dir(home: &Path) -> PathBuf {
    home.join("Library/Application Support/dev.noai.desktop")
}

pub fn extra_executable_dirs(home: &Path) -> Vec<PathBuf> {
    vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/share/google-cloud-sdk/bin"),
        PathBuf::from("/usr/local/share/google-cloud-sdk/bin"),
        PathBuf::from("/Applications/Ollama.app/Contents/Resources"),
        PathBuf::from("/usr/local/bin"),
        home.join("Library/pnpm"),
        home.join("Library/Application Support/Herd/bin"),
        PathBuf::from("/Applications/Codex.app/Contents/Resources"),
        PathBuf::from("/opt/local/bin"),
    ]
}

pub fn executable_names(name: &str) -> Vec<String> {
    vec![name.to_owned()]
}

/// Ask an installed LaunchAgent to start. Missing agents are ignored.
pub fn start_user_service() {
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    let _ = Command::new("launchctl")
        .args(["kickstart", &format!("gui/{uid}/{LAUNCHD_LABEL}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// Stops the background service and unloads it, so launchd doesn't start it
/// again. Its plist is removed with the rest of `footprint`.
pub fn remove_user_service() {
    // SAFETY: getuid has no preconditions and cannot fail.
    let uid = unsafe { libc::getuid() };
    let _ = Command::new("launchctl")
        .args(["bootout", &format!("gui/{uid}/{LAUNCHD_LABEL}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    // cfprefsd keeps preferences in memory; ask it to forget them too.
    let _ = Command::new("/usr/bin/defaults")
        .args(["delete", BUNDLE_ID])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// What Noai leaves on a Mac besides its data folder and ~/.noai.
pub fn footprint(home: &Path) -> Vec<(&'static str, PathBuf)> {
    let library = home.join("Library");
    vec![
        (
            "Background service",
            library.join(format!("LaunchAgents/{LAUNCHD_LABEL}.plist")),
        ),
        ("Background service log", library.join("Logs/noai")),
        (
            "Window storage (WebKit)",
            library.join(format!("WebKit/{BUNDLE_ID}")),
        ),
        ("Caches", library.join(format!("Caches/{BUNDLE_ID}"))),
        (
            "Web caches",
            library.join(format!("HTTPStorages/{BUNDLE_ID}")),
        ),
        (
            "App preferences",
            library.join(format!("Preferences/{BUNDLE_ID}.plist")),
        ),
        (
            "Saved window state",
            library.join(format!("Saved Application State/{BUNDLE_ID}.savedState")),
        ),
    ]
}

/// launchd exports the job label to processes it starts.
pub fn managed_by_service() -> bool {
    std::env::var("XPC_SERVICE_NAME").is_ok_and(|name| name == LAUNCHD_LABEL)
}

/// Opens a web link in the user's default browser.
pub fn open_url(url: &str) -> std::io::Result<()> {
    Command::new("open")
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(drop)
}

// ---- Sleep and wake ----------------------------------------------------

pub use super::unix::KeepAwake;
use super::unix::{
    install_wake_script, remove_wake_script, sudo_allows, sudo_run, user_name, wake_rule,
};

pub const WAKE_SUPPORTED: bool = true;
pub const WAKE_DETAIL: &str = "Noai asks macOS to wake this Mac a minute before the next job. Turning this on asks for your admin password once, so Noai can schedule wake-ups (pmset) by itself afterwards. A MacBook with its lid closed and no power may fall back asleep.";
/// The only command Noai's sudoers rule allows. It lives in a root-owned
/// folder and accepts just `set|cancel <unix time>`.
const WAKE_HELPER: &str = "/Library/PrivilegedHelperTools/dev.noai.wake";
const WAKE_HELPER_BODY: &str = r#"#!/bin/sh
# Noai wake helper: schedules or cancels one pmset wake-up. Installed by Noai;
# its sudoers rule (/etc/sudoers.d/noai-wake) allows only this file.
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
[ "$#" -eq 2 ] || exit 64
case "$2" in ""|*[!0-9]*) exit 64 ;; esac
[ "${#2}" -le 12 ] || exit 64
when=$(date -r "$2" "+%m/%d/%y %H:%M:%S") || exit 65
case "$1" in
  set) exec /usr/bin/pmset schedule wake "$when" ;;
  cancel) exec /usr/bin/pmset schedule cancel wake "$when" ;;
  *) exit 64 ;;
esac"#;
static LAST_WAKE: std::sync::Mutex<Option<u64>> = std::sync::Mutex::new(None);

/// caffeinate holds off idle and system sleep until the agent process exits.
pub fn keep_awake(pid: u32) -> Option<KeepAwake> {
    if pid == 0 {
        return None;
    }
    super::unix::spawn_keep_awake(
        "/usr/bin/caffeinate",
        &["-i".into(), "-s".into(), "-w".into(), pid.to_string()],
    )
}

pub fn wake_enabled() -> bool {
    std::path::Path::new(WAKE_HELPER).exists() && sudo_allows(&[WAKE_HELPER, "set", "1"])
}

/// Replaces the wake-up Noai scheduled last with one at `at` (or none).
pub fn set_wake(at: Option<u64>) -> Result<(), String> {
    let mut last = LAST_WAKE.lock().unwrap();
    if *last == at {
        return Ok(());
    }
    if let Some(previous) = last.take() {
        let _ = sudo_run(&[WAKE_HELPER, "cancel", &previous.to_string()]);
    }
    if let Some(at) = at {
        sudo_run(&[WAKE_HELPER, "set", &at.to_string()])?;
        *last = Some(at);
    }
    Ok(())
}

/// Runs a root shell command after the standard macOS admin password prompt.
fn as_admin(script: &str, prompt: &str) -> Result<(), String> {
    let quote = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let output = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(format!(
            "do shell script \"{}\" with prompt \"{}\" with administrator privileges",
            quote(script),
            quote(prompt)
        ))
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Cannot ask for admin approval: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let message = String::from_utf8_lossy(&output.stderr);
        Err(if message.contains("-128") {
            "Cancelled.".into()
        } else {
            message.trim().to_owned()
        })
    }
}

/// One admin prompt installs the wake helper and a sudoers rule allowing only
/// that helper for this user. It also replaces the older, wildcard pmset rule.
pub fn enable_wake() -> Result<(), String> {
    let user = user_name().ok_or("Cannot tell which user you are")?;
    let rule = wake_rule(&user, WAKE_HELPER);
    as_admin(
        &install_wake_script(WAKE_HELPER, WAKE_HELPER_BODY, &rule, "wheel")?,
        "Noai wants to wake this Mac for scheduled jobs.",
    )?;
    if wake_enabled() {
        Ok(())
    } else {
        Err(
            "The permission was saved, but macOS isn't using it yet. Try again after restarting."
                .into(),
        )
    }
}

pub fn disable_wake() -> Result<(), String> {
    let _ = set_wake(None);
    as_admin(
        &remove_wake_script(WAKE_HELPER),
        "Noai wants to stop waking this Mac for jobs.",
    )
}

/// Installers this Mac can use, best first: a disk image, then a zipped app.
pub fn installer_rank(name: &str) -> Option<u8> {
    let name = name.to_ascii_lowercase();
    if name.ends_with(".dmg") {
        Some(2)
    } else if name.ends_with(".app.zip") || name.ends_with("_macos.zip") {
        Some(1)
    } else {
        None
    }
}

/// Opens the downloaded disk image in Finder, where the new Noai is dragged
/// into Applications.
pub fn open_installer(path: &Path) -> std::io::Result<()> {
    Command::new("/usr/bin/open")
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
}

/// Turns on WebKit's check-spelling-while-typing, which uses the system
/// spell checker (System Settings › Keyboard › Text Input languages). WKWebView
/// leaves it off unless the app's defaults say so, and reads them as it starts.
pub fn enable_spellcheck() {
    let _ = Command::new("/usr/bin/defaults")
        .args([
            "write",
            "dev.noai.desktop",
            "WebContinuousSpellCheckingEnabled",
            "-bool",
            "true",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// At most this many notifications wait for a click at once; later ones are
/// shown without one, so threads can't pile up behind unread notifications.
const CLICK_WAITERS: usize = 16;
static WAITING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Notification Center, as Noai (bundle `dev.noai.desktop`), so it carries
/// Noai's name and icon rather than Script Editor's. In the desktop app each
/// notification waits on its own thread for a click and then opens `target`.
/// If the app bundle can't be found (a bare dev build with Noai not
/// installed), AppleScript shows it instead.
pub fn notify(title: &str, body: &str, target: &str) {
    use mac_notification_sys::{Notification, NotificationResponse};
    use std::sync::atomic::Ordering;
    static APP: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let registered = *APP.get_or_init(|| mac_notification_sys::set_application(BUNDLE_ID).is_ok());
    if !registered {
        return notify_with_applescript(title, body);
    }
    let (title, body, target) = (title.to_owned(), body.to_owned(), target.to_owned());
    let wait = super::wants_clicks() && WAITING.fetch_add(1, Ordering::SeqCst) < CLICK_WAITERS;
    if super::wants_clicks() && !wait {
        WAITING.fetch_sub(1, Ordering::SeqCst);
    }
    let _ = std::thread::Builder::new()
        .name("noai-notification".into())
        .spawn(move || {
            let mut options = Notification::new();
            options.wait_for_click(wait).asynchronous(false);
            let response =
                mac_notification_sys::send_notification(&title, None, &body, Some(&options));
            if wait {
                WAITING.fetch_sub(1, Ordering::SeqCst);
            }
            if matches!(
                response,
                Ok(NotificationResponse::Click | NotificationResponse::ActionButton(_))
            ) {
                super::notification_clicked(target);
            }
        });
}

/// Whether macOS will show Noai's notifications. Only the app bundle can ask
/// (the notification centre refuses a bare binary), so dev builds and the
/// daemon answer `Unknown`. When the user hasn't been asked yet, this asks.
pub fn notification_state() -> super::NotifyState {
    use super::NotifyState;
    use objc2_user_notifications::{
        UNAlertStyle, UNAuthorizationOptions, UNAuthorizationStatus, UNNotificationSetting,
        UNNotificationSettings, UNUserNotificationCenter,
    };
    let ours = objc2_foundation::NSBundle::mainBundle()
        .bundleIdentifier()
        .is_some_and(|id| id.to_string() == BUNDLE_ID);
    if !ours {
        return NotifyState::Unknown;
    }
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let (send, receive) = std::sync::mpsc::channel();
    let block = block2::RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
        // SAFETY: the system passes a valid settings object for the call.
        let settings = unsafe { settings.as_ref() };
        let _ = send.send((
            settings.authorizationStatus(),
            settings.alertStyle(),
            settings.alertSetting(),
        ));
    });
    center.getNotificationSettingsWithCompletionHandler(&block);
    let Ok((status, style, alerts)) = receive.recv_timeout(std::time::Duration::from_secs(3))
    else {
        return NotifyState::Unknown;
    };
    if status == UNAuthorizationStatus::NotDetermined {
        let asked =
            block2::RcBlock::new(|_: objc2::runtime::Bool, _: *mut objc2_foundation::NSError| {});
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
            &asked,
        );
        NotifyState::Asking
    } else if status == UNAuthorizationStatus::Denied {
        NotifyState::Off
    } else if style == UNAlertStyle::None || alerts == UNNotificationSetting::Disabled {
        NotifyState::Quiet
    } else {
        NotifyState::On
    }
}

/// System Settings › Notifications, open at Noai.
pub fn open_notification_settings() -> std::io::Result<()> {
    open_url(&format!(
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={BUNDLE_ID}"
    ))
}

fn notify_with_applescript(title: &str, body: &str) {
    let quote = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let _ = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(format!(
            "display notification \"{}\" with title \"{}\"",
            quote(body),
            quote(title)
        ))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
}

/// A default route exists (`route -n get default`, local only).
pub fn has_network() -> bool {
    Command::new("/sbin/route")
        .args(["-n", "get", "default"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_or(true, |status| status.success())
}

/// When the computer last started (Unix seconds), from `sysctl kern.boottime`.
pub fn boot_time() -> Option<u64> {
    let output = std::process::Command::new("/usr/sbin/sysctl")
        .args(["-n", "kern.boottime"])
        .output()
        .ok()?;
    // "{ sec = 1795042239, usec = 48919 } Wed Nov 18 17:50:39 2026"
    let text = String::from_utf8_lossy(&output.stdout);
    text.split("sec =")
        .nth(1)?
        .split(',')
        .next()?
        .trim()
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs the helper as the current user. Every case here must be refused
    /// before pmset is reached, so nothing is scheduled.
    #[test]
    fn wake_helper_refuses_anything_but_a_plain_time() {
        let refused = [
            vec!["set"],
            vec!["set", "1", "extra"],
            vec!["set", "1 -a"],
            vec!["set", "-1"],
            vec!["set", ""],
            vec!["set", "1234567890123"],
            vec!["sleep", "1"],
            vec!["poweroff", "now"],
        ];
        for args in refused {
            let status = Command::new("/bin/sh")
                .args(["-c", WAKE_HELPER_BODY, "noai-wake"])
                .args(&args)
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(64), "{args:?} was not refused");
        }
    }
}
