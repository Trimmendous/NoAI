//! Shell commands the user runs from a code block in a chat. Nothing here
//! starts on its own: the window asks after a click on Run. Each command gets a
//! terminal of its own, so `sudo` can ask for a password. What is typed goes
//! straight to that terminal; neither it nor the output is logged or saved.
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command},
    sync::{Mutex, MutexGuard, PoisonError},
    thread,
    time::{Duration, Instant},
};
use tauri::Emitter;

const EVENT: &str = "noai:chat-command";
const MAX_SCRIPT: usize = 64 * 1024;
const MAX_INPUT: usize = 2000;
/// Output is sent in batches, so a chatty command can't flood the window.
const BATCH: usize = 64 * 1024;
const BATCH_EVERY: Duration = Duration::from_millis(40);
/// Stop presses Ctrl+C, then ends the command, then lets go of its terminal.
const KILL_AFTER: Duration = Duration::from_millis(1500);
const LET_GO_AFTER: Duration = Duration::from_secs(4);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Update {
    Output {
        text: String,
    },
    /// The command hides (or shows again) what is typed: a password prompt.
    Secret {
        on: bool,
    },
    /// `code` is missing when a signal ended the command.
    Exit {
        code: Option<i32>,
        stopped: bool,
    },
}

#[derive(Clone, Serialize)]
struct Payload {
    id: String,
    #[serde(flatten)]
    update: Update,
}

struct Running {
    window: String,
    pid: u32,
    terminal: File,
    stopping: Option<Instant>,
}

static RUNNING: Mutex<Option<HashMap<String, Running>>> = Mutex::new(None);

fn running() -> MutexGuard<'static, Option<HashMap<String, Running>>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The shell a block asks for. Anything but zsh, fish and sh gets bash.
fn shell(name: &str) -> PathBuf {
    let wanted: &[&str] = match name {
        "zsh" => &["zsh"],
        "fish" => &["fish"],
        "sh" => &[],
        _ => &["bash"],
    };
    wanted
        .iter()
        .find_map(|name| crate::platform::find_executable(name))
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

fn start(
    id: &str,
    window: &str,
    script: &str,
    shell_name: &str,
    folder: &Path,
) -> Result<Child, String> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Invalid command id".into());
    }
    if script.trim().is_empty() || script.len() > MAX_SCRIPT || script.contains('\0') {
        return Err("This command can’t be run from here".into());
    }
    if !folder.is_dir() {
        return Err(format!("The folder {} is missing", folder.display()));
    }
    let mut command = Command::new(shell(shell_name));
    command
        .arg("-c")
        .arg(script)
        .current_dir(folder)
        // The usual PATH first, then the folders where CLIs get installed.
        .env("PATH", crate::platform::child_path(Path::new("")))
        .env("TERM", "dumb")
        .env("NO_COLOR", "1")
        .env("PAGER", "cat")
        .env("GIT_PAGER", "cat")
        .env("SYSTEMD_PAGER", "cat");
    let mut all = running();
    let all = all.get_or_insert_with(HashMap::new);
    if all.contains_key(id) {
        return Err("This command is already running".into());
    }
    let (child, terminal) = crate::platform::spawn_in_terminal(command)
        .map_err(|error| format!("Could not start the command: {error}"))?;
    all.insert(
        id.to_owned(),
        Running {
            window: window.to_owned(),
            pid: child.id(),
            terminal,
            stopping: None,
        },
    );
    Ok(child)
}

/// The complete characters in `bytes`; a character cut off at the end stays.
fn take_text(bytes: &mut Vec<u8>) -> String {
    let keep = match std::str::from_utf8(bytes) {
        Err(error) if error.error_len().is_none() => bytes.len() - error.valid_up_to(),
        _ => 0,
    };
    let rest = bytes.split_off(bytes.len() - keep);
    let text = String::from_utf8_lossy(bytes).into_owned();
    *bytes = rest;
    text
}

/// Keeps the line the output is on now, without growing for ever.
fn keep_last_line(line: &mut Vec<u8>, bytes: &[u8]) {
    if let Some(end) = bytes.iter().rposition(|byte| *byte == b'\n') {
        line.clear();
        line.extend_from_slice(&bytes[end + 1..]);
    } else {
        line.extend_from_slice(bytes);
    }
    let extra = line.len().saturating_sub(400);
    line.drain(..extra);
}

/// Whether the output ends in a question for a password, with or without a *
/// for each character typed so far.
fn asks_password(line: &[u8]) -> bool {
    let line = String::from_utf8_lossy(line).to_lowercase();
    let line = line.trim_end().trim_end_matches('*').trim_end();
    line.ends_with([':', '：'])
        && [
            "password",
            "passphrase",
            "passcode",
            "passwort",
            "contraseña",
            "mot de passe",
            "senha",
            "parola",
            "wachtwoord",
        ]
        .iter()
        .any(|word| line.contains(word))
}

/// Relays a started command to `send` until it ends.
fn follow(id: &str, mut child: Child, send: impl Fn(Update)) {
    let terminal = running()
        .as_ref()
        .and_then(|all| all.get(id)?.terminal.try_clone().ok());
    let mut open = terminal.is_some();
    let (mut pending, mut buffer) = (Vec::new(), vec![0; 16 * 1024]);
    let (mut sent, mut secret) = (Instant::now(), false);
    let mut line = Vec::new();
    let mut ended: Option<(Option<i32>, bool, Instant)> = None;
    loop {
        let mut quiet = true;
        match terminal.as_ref().filter(|_| open) {
            Some(terminal) => {
                match crate::platform::read_terminal(terminal, &mut buffer, BATCH_EVERY) {
                    Ok(Some(count)) if count > 0 => {
                        pending.extend_from_slice(&buffer[..count]);
                        keep_last_line(&mut line, &buffer[..count]);
                        quiet = false;
                    }
                    Ok(None) => {}
                    _ => open = false,
                }
                let hides =
                    open && crate::platform::terminal_hides_input(terminal, asks_password(&line));
                if hides != secret {
                    secret = hides;
                    send(Update::Secret { on: secret });
                }
            }
            None => thread::sleep(BATCH_EVERY),
        }
        if pending.len() >= BATCH {
            thread::sleep(BATCH_EVERY.saturating_sub(sent.elapsed()));
        }
        if !pending.is_empty() && (quiet || sent.elapsed() >= BATCH_EVERY) {
            let text = take_text(&mut pending);
            if !text.is_empty() {
                send(Update::Output { text });
            }
            sent = Instant::now();
        }
        if let Some((code, stopped, at)) = ended {
            // Read what is left, but don't wait for something it left running.
            if quiet || at.elapsed() > Duration::from_millis(500) {
                send(Update::Exit { code, stopped });
                return;
            }
            continue;
        }
        // The lock is held from reaping to removal, so Stop never signals a
        // process ID that already belongs to something else.
        let mut all = running();
        let Some(entry) = all.as_mut().and_then(|all| all.get(id)) else {
            return;
        };
        let stopping = entry.stopping.map(|since| since.elapsed());
        let status = child.try_wait();
        let gave_up = stopping.is_some_and(|for_| for_ > LET_GO_AFTER);
        if !matches!(status, Ok(None)) || gave_up {
            ended = Some((
                status.ok().flatten().and_then(|status| status.code()),
                stopping.is_some(),
                Instant::now(),
            ));
            if let Some(all) = all.as_mut() {
                all.remove(id);
            }
            drop(all);
            if gave_up {
                // Out of our hands (a root process, say): closing the terminal
                // hangs it up, and someone still has to collect it.
                thread::spawn(move || child.wait());
                send(Update::Exit {
                    code: None,
                    stopped: true,
                });
                return;
            }
        } else if stopping.is_some_and(|for_| for_ > KILL_AFTER) {
            crate::platform::kill_process_tree(entry.pid);
        }
    }
}

fn press(id: &str, window: &str, keys: &[u8], stop: bool) -> Result<(), String> {
    let mut terminal = {
        let mut all = running();
        let entry = all
            .as_mut()
            .and_then(|all| all.get_mut(id))
            .filter(|entry| entry.window == window)
            .ok_or("This command has already ended")?;
        if stop {
            entry.stopping.get_or_insert_with(Instant::now);
        }
        entry.terminal.try_clone().map_err(|e| e.to_string())?
    };
    // Outside the lock: a program that isn't reading can block this.
    terminal
        .write_all(keys)
        .map_err(|_| "The command isn’t taking input".to_owned())
}

/// Ends every command started from a window that has closed.
pub fn stop_window(window: &str) {
    if let Some(all) = running().as_mut() {
        for entry in all.values_mut().filter(|entry| entry.window == window) {
            entry.stopping.get_or_insert_with(Instant::now);
        }
    }
}

/// Only windows that show chats may run commands.
fn chat_window(label: &str) -> Result<&str, String> {
    if label == "main" || label.starts_with("chat-") {
        Ok(label)
    } else {
        Err("Commands can only be run from a chat".into())
    }
}

#[tauri::command]
pub fn can_run_chat_commands() -> bool {
    crate::platform::TERMINAL_SUPPORTED
}

/// Runs `script` in `folder` (your home folder when there is none) and
/// reports back to the asking window as `noai:chat-command` events.
#[tauri::command]
pub async fn run_chat_command(
    window: tauri::WebviewWindow,
    id: String,
    script: String,
    shell: String,
    folder: Option<String>,
) -> Result<(), String> {
    let label = chat_window(window.label())?.to_owned();
    let folder = match folder.filter(|folder| !folder.is_empty()) {
        Some(folder) => PathBuf::from(folder),
        None => crate::platform::home_dir()?,
    };
    tokio::task::spawn_blocking(move || {
        let child = start(&id, &label, &script, &shell, &folder)?;
        thread::spawn(move || {
            follow(&id, child, |update| {
                let payload = Payload {
                    id: id.clone(),
                    update,
                };
                let _ = window.emit_to(label.as_str(), EVENT, payload);
            })
        });
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Types one line into a running command.
#[tauri::command]
pub async fn type_into_chat_command(
    window: tauri::WebviewWindow,
    id: String,
    text: String,
) -> Result<(), String> {
    let label = chat_window(window.label())?.to_owned();
    if text.len() > MAX_INPUT || text.chars().any(char::is_control) {
        return Err("That can’t be typed here".into());
    }
    tokio::task::spawn_blocking(move || press(&id, &label, format!("{text}\n").as_bytes(), false))
        .await
        .map_err(|error| error.to_string())?
}

/// Ctrl+C, and the end of the command if that isn't enough.
#[tauri::command]
pub async fn stop_chat_command(window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    let label = chat_window(window.label())?.to_owned();
    tokio::task::spawn_blocking(move || press(&id, &label, b"\x03", true))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::sync::{mpsc, Arc};

    struct Session {
        id: String,
        updates: mpsc::Receiver<Update>,
        output: String,
    }

    fn run(script: &str, folder: &Path) -> Session {
        let id = uuid::Uuid::new_v4().to_string();
        let child = start(&id, "main", script, "bash", folder).unwrap();
        let (sender, updates) = mpsc::channel();
        let name = id.clone();
        thread::spawn(move || follow(&name, child, move |update| drop(sender.send(update))));
        Session {
            id,
            updates,
            output: String::new(),
        }
    }

    impl Session {
        fn until(&mut self, done: impl Fn(&Update, &str) -> bool) -> Update {
            loop {
                let update = self
                    .updates
                    .recv_timeout(Duration::from_secs(15))
                    .expect("an update");
                if let Update::Output { text } = &update {
                    self.output.push_str(text);
                }
                if done(&update, &self.output) {
                    return update;
                }
            }
        }
        fn exit(&mut self) -> Update {
            self.until(|update, _| matches!(update, Update::Exit { .. }))
        }
    }

    #[test]
    fn reports_output_folder_and_exit_code() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().canonicalize().unwrap();
        let mut session = run("pwd; echo oops >&2; test -t 0 && echo tty; exit 3", &path);
        let exit = Update::Exit {
            code: Some(3),
            stopped: false,
        };
        assert_eq!(session.exit(), exit);
        assert!(session.output.contains(&*path.to_string_lossy()));
        assert!(session.output.contains("oops") && session.output.contains("tty"));
        assert!(press(&session.id, "main", b"x", false).is_err());
    }

    #[test]
    fn a_password_prompt_is_hidden_and_answered() {
        let mut session = run(
            "read -r -s -p 'Password: ' p; echo; echo \"got ${#p}\"",
            Path::new("/"),
        );
        session.until(|update, _| *update == Update::Secret { on: true });
        assert!(
            press(&session.id, "chat-other", b"no\n", false).is_err(),
            "another window can't type"
        );
        press(&session.id, "main", b"hunter2\n", false).unwrap();
        session.exit();
        assert!(session.output.contains("got 7"), "{}", session.output);
        assert!(!session.output.contains("hunter2"));
    }

    /// sudo-rs and sudo's `pwfeedback` read key by key, to print a * for each.
    #[test]
    fn a_password_prompt_that_reads_key_by_key_is_hidden_too() {
        for (modes, prompt) in [
            ("-echo -icanon echonl", "[sudo: authenticate] Clave: "),
            ("-echo -icanon -echonl", "[sudo] password for me: "),
        ] {
            let mut session = run(
                &format!(
                    "stty {modes}; printf '{prompt}'; read -r p; stty sane; echo \"got ${{#p}}\""
                ),
                Path::new("/"),
            );
            session.until(|update, _| *update == Update::Secret { on: true });
            press(&session.id, "main", b"hunter2\n", false).unwrap();
            session.until(|update, _| *update == Update::Secret { on: false });
            session.exit();
            assert!(session.output.contains("got 7"), "{}", session.output);
            assert!(!session.output.contains("hunter2"));
        }
        // A menu or line editor turns echo off as well, and isn't a password.
        let mut menu = run(
            "stty -echo -icanon; printf 'Pick one: '; sleep 0.4; stty sane",
            Path::new("/"),
        );
        menu.until(|update, _| {
            assert_ne!(*update, Update::Secret { on: true });
            matches!(update, Update::Exit { .. })
        });
    }

    /// This computer's own sudo. Types nothing, and stops at the prompt.
    #[test]
    #[ignore = "needs sudo that asks for a password"]
    fn the_real_sudo_prompt_is_hidden() {
        let mut session = run("sudo -k true", Path::new("/"));
        session.until(|update, _| *update == Update::Secret { on: true });
        press(&session.id, "main", b"\x03", true).unwrap();
        session.exit();
    }

    #[test]
    fn stop_ends_a_command_that_ignores_ctrl_c_and_its_children() {
        let mut session = run(
            "trap '' INT; sleep 300 & echo child $!; while :; do sleep 1; done",
            Path::new("/"),
        );
        session.until(|_, output| output.contains("child ") && output.ends_with('\n'));
        press(&session.id, "main", b"\x03", true).unwrap();
        assert_eq!(
            session.exit(),
            Update::Exit {
                code: None,
                stopped: true
            }
        );
        let pid: i32 = session
            .output
            .split("child ")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let gone = (0..50).any(|_| {
            thread::sleep(Duration::from_millis(40));
            // SAFETY: signal 0 only asks whether the process exists.
            unsafe { libc::kill(pid, 0) != 0 }
        });
        assert!(gone, "the child is still running");
    }

    #[test]
    fn a_flood_of_output_is_batched_and_can_be_stopped() {
        let id = uuid::Uuid::new_v4().to_string();
        let child = start(&id, "main", "yes", "bash", Path::new("/")).unwrap();
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (seen, name) = (count.clone(), id.clone());
        let relay = thread::spawn(move || {
            follow(&name, child, move |update| {
                if let Update::Output { text } = update {
                    assert!(text.len() <= BATCH + 16 * 1024);
                    seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                }
            })
        });
        thread::sleep(Duration::from_millis(500));
        press(&id, "main", b"\x03", true).unwrap();
        relay.join().unwrap();
        let batches = count.load(std::sync::atomic::Ordering::SeqCst);
        assert!((1..120).contains(&batches), "{batches} batches");
    }

    #[test]
    fn characters_cut_between_reads_stay_whole() {
        let mut bytes = "né".as_bytes()[..2].to_vec();
        assert_eq!(take_text(&mut bytes), "n");
        bytes.push("é".as_bytes()[1]);
        assert_eq!(take_text(&mut bytes), "é");
        assert!(bytes.is_empty());
    }

    #[test]
    fn refuses_bad_requests() {
        assert!(start("a b", "main", "ls", "bash", Path::new("/")).is_err());
        assert!(start("a", "main", "  ", "bash", Path::new("/")).is_err());
        assert!(start("a", "main", "ls", "bash", Path::new("/no/such/folder")).is_err());
        assert!(chat_window("doc-1").is_err());
        assert!(chat_window("main").is_ok() && chat_window("chat-1").is_ok());
    }
}
