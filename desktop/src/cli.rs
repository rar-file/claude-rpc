//! Running the bundled `claude-rpc` program: one-off commands, and the local
//! web server behind the window.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};

const DEFAULT_PORT: u16 = 47474; // same default and override as the CLI

pub fn port() -> u16 {
    let set = std::env::var("CLAUDE_RPC_PORT").ok();
    set.and_then(|p| p.trim().parse().ok())
        .filter(|p| *p != 0)
        .unwrap_or(DEFAULT_PORT)
}

pub fn base_url() -> String {
    format!("http://127.0.0.1:{}", port())
}

/// Packaged: the program next to us in the resources. Dev: the repo's own build.
fn find(app: &AppHandle) -> Option<PathBuf> {
    let name = format!("claude-rpc{}", std::env::consts::EXE_SUFFIX);
    let bundled = app.path().resource_dir().ok()?.join("bin").join(&name);
    let built = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../dist")
        .join(name);
    let dev = cfg!(debug_assertions).then_some(built);
    [Some(bundled), dev]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

fn command(app: &AppHandle, args: &[&str]) -> Option<Command> {
    let mut cmd = Command::new(find(app)?);
    cmd.args(args)
        .env("CLAUDE_RPC_DESKTOP", "1") // feature-usage stamp
        .stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    Some(cmd)
}

pub fn is_installed(app: &AppHandle) -> bool {
    find(app).is_some()
}

/// Run a command to the end. Returns whether it worked, and what it printed.
pub fn run(app: &AppHandle, args: &[&str]) -> (bool, String) {
    let Some(mut cmd) = command(app, args) else {
        return (
            false,
            "The claude-rpc program is missing. Reinstall Claude RPC.".into(),
        );
    };
    match cmd.output() {
        Ok(out) => {
            let text = [out.stdout, out.stderr].concat();
            (
                out.status.success(),
                strip_ansi(&String::from_utf8_lossy(&text)),
            )
        }
        Err(e) => (false, e.to_string()),
    }
}

/// The CLI colours its output; a dialog would show the codes as garbage.
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            chars.by_ref().find(|c| c.is_ascii_alphabetic());
        } else {
            out.push(c);
        }
    }
    out
}

// ── The local server ────────────────────────────────────────────────────────

static SERVE: Mutex<Option<Child>> = Mutex::new(None);

fn connect(timeout: Duration) -> Option<TcpStream> {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port())), timeout).ok()
}

pub fn serve_is_up() -> bool {
    connect(Duration::from_millis(500)).is_some()
}

fn child_is_running() -> bool {
    let mut serve = SERVE.lock().unwrap();
    matches!(serve.as_mut().map(Child::try_wait), Some(Ok(None)))
}

/// Start `claude-rpc serve` unless something already answers on the port (ours,
/// or one the user started). True once it accepts connections, within ~5s.
pub fn ensure_serve(app: &AppHandle) -> bool {
    if serve_is_up() {
        return true;
    }
    if !child_is_running() {
        let Some(mut cmd) = command(app, &["serve"]) else {
            return false;
        };
        cmd.env("CLAUDE_RPC_NO_OPEN", "1") // we decide what to show, not the server
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        match cmd.spawn() {
            Ok(child) => *SERVE.lock().unwrap() = Some(child),
            Err(_) => return false,
        }
    }
    for _ in 0..25 {
        std::thread::sleep(Duration::from_millis(200));
        if serve_is_up() {
            return true;
        }
        if !child_is_running() {
            return false; // it exited without ever listening
        }
    }
    false
}

/// Stop the server if we started it. The daemon is separate and keeps running.
pub fn stop_serve() {
    if let Some(mut child) = SERVE.lock().unwrap().take() {
        #[cfg(unix)]
        // SAFETY: a plain signal to the process group we created for this child.
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGTERM);
        }
        #[cfg(windows)]
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// A server left over from a claude-rpc without a settings page also answers
/// on the port, so ask for something only a new enough one has.
pub fn has_settings_page() -> bool {
    let ask = || -> Option<bool> {
        let wait = Some(Duration::from_secs(2));
        let mut s = connect(Duration::from_secs(2))?;
        s.set_read_timeout(wait).ok()?;
        s.set_write_timeout(wait).ok()?;
        let req = format!(
            "GET /api/settings HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
            port()
        );
        s.write_all(req.as_bytes()).ok()?;
        let mut status = [0; 12]; // "HTTP/1.1 200"
        s.read_exact(&mut status).ok()?;
        Some(status.ends_with(b" 200"))
    };
    ask().unwrap_or(false)
}

// ── The daemon ──────────────────────────────────────────────────────────────

/// Node's os.tmpdir(), which is where the CLI keeps its pid file. Rust's own
/// temp_dir() reads the variables in another order.
fn node_tmpdir() -> PathBuf {
    let keys: &[&str] = if cfg!(windows) {
        &["TEMP", "TMP"]
    } else {
        &["TMPDIR", "TMP", "TEMP"]
    };
    let set = keys
        .iter()
        .filter_map(std::env::var_os)
        .find(|v| !v.is_empty());
    set.map_or_else(std::env::temp_dir, PathBuf::from)
}

pub fn daemon_is_running() -> bool {
    let pid_file = node_tmpdir().join("claude-rpc").join("daemon.pid");
    let pid = std::fs::read_to_string(pid_file)
        .ok()
        .and_then(|s| s.trim().parse().ok());
    pid.is_some_and(|pid| pid != 0 && is_alive(pid))
}

#[cfg(unix)]
fn is_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks that the process exists.
    i32::try_from(pid).is_ok_and(|pid| unsafe { libc::kill(pid, 0) } == 0)
}

#[cfg(windows)]
fn is_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: the handle is checked before use and closed once.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0;
        let ok = GetExitCodeProcess(handle, &mut code) != 0;
        CloseHandle(handle);
        ok && code == STILL_ACTIVE as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colour_codes_are_removed() {
        assert_eq!(
            strip_ansi("\x1b[1m\x1b[32m✓\x1b[0m hooks wired"),
            "✓ hooks wired"
        );
        assert_eq!(strip_ansi("cut off \x1b[3"), "cut off ");
    }

    #[test]
    fn a_process_that_is_gone_is_not_running() {
        assert!(is_alive(std::process::id()));
        assert!(!is_alive(0x7fff_fff0));
    }
}
