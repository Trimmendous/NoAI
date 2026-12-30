//! Behaviour shared by macOS and Linux.
use std::{
    fs::{self, File, OpenOptions},
    io::Read,
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

/// Start a child as its own process-group leader so cancelling a run can kill
/// the agent together with every tool it launched.
pub fn isolate_process_group(command: &mut Command) {
    command.process_group(0);
}

/// Keep the pool slots locked across daemon termination. Change CLOEXEC
/// only in the forked child so unrelated concurrent launches cannot inherit them.
pub fn inherit_admission_slots(command: &mut Command, slots: &[File]) {
    use std::os::fd::AsRawFd;
    let descriptors: Vec<_> = slots.iter().map(File::as_raw_fd).collect();
    // SAFETY: the caller retains the files through spawn. The callback uses
    // only fcntl and errno and performs no allocation or locking after fork.
    unsafe {
        command.pre_exec(move || {
            for &fd in &descriptors {
                if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
}

/// Kill a process group created by `isolate_process_group`, with the commands
/// its agent moved into groups of their own (Claude Code does, for its shell).
pub fn kill_process_tree(pid: u32) {
    // Read before the kill: orphans no longer say who started them.
    let moved = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid=,pgid="])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map(|out| {
            moved_descendants(
                &String::from_utf8_lossy(&out.stdout),
                pid,
                std::process::id(),
            )
        })
        .unwrap_or_default();
    // SAFETY: callers pass the PID of a process-group leader they started, and
    // the others were just listed as its descendants.
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
        for child in moved {
            libc::kill(child as i32, libc::SIGKILL);
        }
    }
}

/// Descendants of `pid` outside its process group, from `pid ppid pgid` rows.
/// None unless `pid` is still our own child, so a reused PID is never followed.
fn moved_descendants(rows: &str, pid: u32, own: u32) -> Vec<u32> {
    let rows: Vec<[u32; 3]> = rows
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace().map(|field| field.parse().ok());
            Some([fields.next()??, fields.next()??, fields.next()??])
        })
        .collect();
    if !rows.contains(&[pid, own, pid]) {
        return Vec::new();
    }
    let mut family = vec![pid];
    let mut next = 0;
    while let Some(&parent) = family.get(next) {
        for row in &rows {
            if row[1] == parent && !family.contains(&row[0]) {
                family.push(row[0]);
            }
        }
        next += 1;
    }
    family.retain(|id| rows.iter().any(|row| row[0] == *id && row[2] != pid));
    family
}

/// Ask a process group to stop, as Ctrl+C in a terminal does. The programs
/// decide what to do about it; nothing is killed.
pub fn interrupt_process_tree(pid: u32) -> Result<(), String> {
    // SAFETY: callers pass the PID of a process-group leader they started.
    if unsafe { libc::kill(-(pid as i32), libc::SIGINT) } == 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    // Already gone: it stopped by itself.
    if error.raw_os_error() == Some(libc::ESRCH) {
        return Ok(());
    }
    Err(format!("Couldn’t ask the agent to stop: {error}"))
}

pub const TERMINAL_SUPPORTED: bool = true;

/// Starts `command` in a terminal of its own (a pty), so programs can ask for a
/// password or a yes/no. Returns the child, leader of its own process group,
/// and our end of the terminal: read it for output, write it to type.
pub fn spawn_in_terminal(mut command: Command) -> std::io::Result<(std::process::Child, File)> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let (mut ours, mut theirs) = (0, 0);
    let mut size = libc::winsize {
        ws_row: 30,
        ws_col: 100,
        ws_xpixel: 0,
        ws_ypixel: 0,
    };
    // SAFETY: openpty fills two descriptors we then own; a null name and
    // termios ask for the defaults.
    let (ours, theirs) = unsafe {
        if libc::openpty(
            &mut ours,
            &mut theirs,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::from_mut(&mut size),
        ) != 0
        {
            return Err(std::io::Error::last_os_error());
        }
        (File::from_raw_fd(ours), File::from_raw_fd(theirs))
    };
    for file in [&ours, &theirs] {
        // SAFETY: both descriptors are open; other children must not get them.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    command
        .stdin(theirs.try_clone()?)
        .stdout(theirs.try_clone()?)
        .stderr(theirs);
    // SAFETY: only setsid and ioctl run between fork and exec.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok((command.spawn()?, ours))
}

/// Waits up to `wait` for output. `None` when there was none, `Some(0)` once
/// the terminal is closed.
pub fn read_terminal(
    terminal: &File,
    buffer: &mut [u8],
    wait: Duration,
) -> std::io::Result<Option<usize>> {
    use std::os::fd::AsRawFd;
    let mut poll = libc::pollfd {
        fd: terminal.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: one valid pollfd.
    match unsafe { libc::poll(&mut poll, 1, wait.as_millis() as libc::c_int) } {
        0 => return Ok(None),
        n if n < 0 => {
            let error = std::io::Error::last_os_error();
            return if error.kind() == std::io::ErrorKind::Interrupted {
                Ok(None)
            } else {
                Err(error)
            };
        }
        _ => {}
    }
    let mut reader = terminal;
    match reader.read(buffer) {
        Ok(count) => Ok(Some(count)),
        // Linux reports a terminal nobody has open any more as EIO.
        Err(error) if error.raw_os_error() == Some(libc::EIO) => Ok(Some(0)),
        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => Ok(None),
        Err(error) => Err(error),
    }
}

/// Whether what is typed stays invisible right now, as at a password prompt.
/// `asks_password` is whether the output ends in one: full-screen programs and
/// line editors also turn echo off, to draw what is typed themselves.
pub fn terminal_hides_input(terminal: &File, asks_password: bool) -> bool {
    use std::os::fd::AsRawFd;
    // SAFETY: tcgetattr only fills the zeroed struct.
    unsafe {
        let mut mode: libc::termios = std::mem::zeroed();
        libc::tcgetattr(terminal.as_raw_fd(), &mut mode) == 0
            && mode.c_lflag & libc::ECHO == 0
            // Most programs keep reading whole lines. sudo-rs (Ubuntu's sudo)
            // reads key by key to print a * for each, but still echoes Enter.
            && (mode.c_lflag & (libc::ICANON | libc::ECHONL) != 0 || asks_password)
    }
}

/// Deletes these paths a few seconds after Noai quits, from a process of its
/// own, to catch anything written while the app closed. Callers pass only
/// paths they have checked are Noai's.
pub fn remove_after_exit(paths: &[PathBuf]) {
    if paths.is_empty() {
        return;
    }
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", "sleep 3; rm -rf -- \"$@\"", "noai-erase"])
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    isolate_process_group(&mut command);
    let _ = command.spawn();
}

/// New files holding agent output or job state are readable by the user only.
pub fn restrict_new_file(options: &mut OpenOptions) {
    options.mode(0o600);
}

pub fn restrict_dir(path: &Path) -> std::io::Result<()> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

/// Make a completed rename durable by syncing its directory entry.
pub fn sync_parent_dir(path: &Path) -> std::io::Result<()> {
    match path.parent() {
        Some(parent) => File::open(parent)?.sync_all(),
        None => Ok(()),
    }
}

/// Stable identity used to notice a log file replaced at the same path.
pub fn file_identity(meta: &fs::Metadata) -> u64 {
    meta.ino()
}

pub fn is_executable(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|meta| meta.permissions().mode() & 0o111 != 0)
}

/// Ask the user's login + interactive shell where `name` is, which picks up PATH
/// changes made in ~/.zshrc, ~/.bashrc, version managers, etc. Bounded to 4s.
pub fn login_shell_lookup(name: &str) -> Option<PathBuf> {
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|shell| shell.starts_with('/'))
        .unwrap_or_else(|| "/bin/sh".into());
    let mut command = Command::new(shell);
    command
        .args(["-l", "-i", "-c", &format!("command -v {name}")])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    isolate_process_group(&mut command);
    let mut child = command.spawn().ok()?;
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(25)),
            _ => {
                kill_process_tree(child.id());
                let _ = child.wait();
                return None;
            }
        }
    }
    let mut output = String::new();
    child
        .stdout
        .take()?
        .take(64 * 1024)
        .read_to_string(&mut output)
        .ok()?;
    // Interactive shells may print banners; the answer is the last absolute path.
    output
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| line.starts_with('/'))
        .map(PathBuf::from)
}

/// Holds the computer awake until dropped or until the watched process exits.
/// It wraps the OS helper process (caffeinate / systemd-inhibit).
pub struct KeepAwake(std::process::Child);

impl Drop for KeepAwake {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Starts a helper that keeps the machine awake; `None` if it isn't installed.
pub fn spawn_keep_awake(program: &str, args: &[String]) -> Option<KeepAwake> {
    Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
        .map(KeepAwake)
}

/// Where Noai's one sudoers rule lives. It allows only the wake helper.
pub const SUDOERS_FILE: &str = "/etc/sudoers.d/noai-wake";

/// The sudoers rule for the wake helper. The rule allows the helper with any
/// arguments; the helper itself accepts only a numeric time, so the rule never
/// ends in a wildcard over the real wake command (where extra flags such as a
/// second `rtcwake -m off` would run as root).
pub fn wake_rule(user: &str, helper: &str) -> String {
    format!("{user} ALL=(root) NOPASSWD: {helper}")
}

/// The login name, checked to be safe to write into a sudoers rule.
pub fn user_name() -> Option<String> {
    let valid = |name: &str| {
        !name.is_empty()
            && name.len() <= 64
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    if let Ok(name) = std::env::var("USER") {
        if valid(&name) {
            return Some(name);
        }
    }
    // SAFETY: getpwuid returns a pointer to static storage or null; it is read
    // immediately and not kept.
    unsafe {
        let entry = libc::getpwuid(libc::getuid());
        if entry.is_null() {
            return None;
        }
        let name = std::ffi::CStr::from_ptr((*entry).pw_name)
            .to_string_lossy()
            .into_owned();
        valid(&name).then_some(name)
    }
}

/// True when `sudo` allows `args` without asking for a password.
pub fn sudo_allows(args: &[&str]) -> bool {
    Command::new("/usr/bin/sudo")
        .arg("-n")
        .arg("-l")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// Runs `args` through `sudo -n`, which fails instead of prompting.
pub fn sudo_run(args: &[&str]) -> Result<(), String> {
    let output = Command::new("/usr/bin/sudo")
        .arg("-n")
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| format!("Cannot run sudo: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_owned())
    }
}

/// A root shell script that installs the wake helper and its sudoers rule.
///
/// - The helper's folder must be owned by root and writable by nobody else, or
///   nothing is installed (a user-writable folder would let any process swap
///   the helper for its own root script).
/// - The helper is written by root into root's own temp file, never copied
///   from a file the user could change mid-install.
/// - The rule is checked with visudo before it is installed.
pub fn install_wake_script(
    helper: &str,
    body: &str,
    rule: &str,
    group: &str,
) -> Result<String, String> {
    let unsafe_text = |text: &str| text.contains('\'') || text.contains('\\');
    if unsafe_text(rule) || rule.contains('\n') || unsafe_text(body) || unsafe_text(helper) {
        return Err("Unexpected characters in the wake helper".into());
    }
    let dir = std::path::Path::new(helper)
        .parent()
        .and_then(|dir| dir.to_str())
        .filter(|dir| dir.starts_with('/') && *dir != "/")
        .ok_or("The wake helper needs an absolute path")?;
    let lines = body
        .lines()
        .map(|line| format!("'{line}'"))
        .collect::<Vec<_>>()
        .join(" ");
    Ok(format!(
        "dir='{dir}'; [ -d \"$dir\" ] || install -d -m 0755 -o root -g {group} \"$dir\"; \
         [ -n \"$(find \"$dir\" -prune -user 0 ! -perm -020 ! -perm -002)\" ] || {{ echo \"$dir is writable by other users\" >&2; exit 1; }}; \
         helper=$(mktemp) && rule=$(mktemp) && \
         printf '%s\\n' {lines} > \"$helper\" && \
         printf '%s\\n' '{rule}' > \"$rule\" && visudo -cf \"$rule\" >/dev/null && \
         install -m 0755 -o root -g {group} \"$helper\" '{helper}' && \
         install -m 0440 -o root -g {group} \"$rule\" {SUDOERS_FILE}; \
         status=$?; rm -f \"$helper\" \"$rule\"; exit $status"
    ))
}

/// Removes the sudoers rule (first, so nothing can use the helper) and then
/// the helper.
pub fn remove_wake_script(helper: &str) -> String {
    format!("rm -f {SUDOERS_FILE} && rm -f '{helper}'")
}

#[cfg(test)]
mod wake_tests {
    use super::*;

    const BODY: &str = "#!/bin/sh\ncase \"$1\" in \"\"|*[!0-9]*) exit 64 ;; esac\necho \"ok $1\"";

    #[test]
    fn wake_script_checks_the_folder_and_rule_before_installing() {
        let script = install_wake_script(
            "/usr/local/libexec/noai-wake",
            "#!/bin/sh\nexit 0",
            &wake_rule("me", "/usr/local/libexec/noai-wake"),
            "wheel",
        )
        .unwrap();
        let owner = script.find("-user 0").unwrap();
        let check = script.find("visudo -cf").unwrap();
        let install = script.find("install -m 0755").unwrap();
        assert!(owner < check && check < install && script.contains(SUDOERS_FILE));
        let parsed = Command::new("/bin/sh")
            .args(["-n", "-c", &script])
            .status()
            .unwrap();
        assert!(parsed.success(), "install script is not valid sh");
        assert!(!wake_rule("me", "/x/noai-wake").contains('*'));
        assert!(install_wake_script("/x/h", "it's", "me ALL", "wheel").is_err());
        assert!(install_wake_script("h", "#!/bin/sh", "me ALL", "wheel").is_err());
    }

    /// The printf in the install script must reproduce the helper exactly.
    #[test]
    fn wake_script_writes_the_helper_byte_for_byte() {
        let script = install_wake_script("/x/h", BODY, "me ALL", "wheel").unwrap();
        let printf = script
            .split("&& ")
            .find(|part| part.starts_with("printf") && part.contains("$helper"))
            .unwrap()
            .replace("> \"$helper\"", "")
            .trim()
            .to_owned();
        let out = Command::new("/bin/sh")
            .args(["-c", &printf])
            .output()
            .unwrap();
        assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("{BODY}\n"));
    }
}

#[cfg(test)]
mod stop_tests {
    use super::moved_descendants;

    #[test]
    fn finds_commands_that_left_the_agents_group_but_nobody_elses() {
        // 10 is ours (1); 11 stayed in its group, 12 moved out and started 13.
        let rows = "10 1 10\n 11 10 10\n12 11 12\n13 12 12\n20 1 20\n21 20 21\nbad row\n";
        assert_eq!(moved_descendants(rows, 10, 1), [12, 13]);
        // The PID now belongs to somebody else's process.
        assert!(moved_descendants(rows, 10, 99).is_empty());
        assert!(moved_descendants(rows, 30, 1).is_empty());
    }
}
