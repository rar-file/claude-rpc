//! Claude RPC desktop app: a thin shell around the CLI it bundles.
//!
//! Everything in the window is the CLI's own web page (`claude-rpc serve`,
//! /settings), so this app and `claude-rpc settings` can't drift apart. What
//! lives here is only what a browser tab can't do: first-run `setup` (the reason
//! the installer exists), a tray icon with daemon controls, and updates.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod updates;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{Color, NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// Closing the window hides it while there is a tray icon to bring it back.
static HAS_TRAY: AtomicBool = AtomicBool::new(false);

fn main() {
    tauri::Builder::default()
        // One app per user: a second launch brings this one's window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            show_window(app)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app = app.handle();
            create_window(app)?;
            match create_tray(app) {
                Ok(()) => HAS_TRAY.store(true, Relaxed),
                Err(e) => eprintln!("[tray] {e}"),
            }
            if !cfg!(debug_assertions) {
                let app = app.clone();
                thread::spawn(move || {
                    first_run_setup(&app);
                    updates::watch(&app);
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if HAS_TRAY.load(Relaxed) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("the app could not start")
        .run(|app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_window(app), // Dock icon
            RunEvent::Exit => {
                cli::stop_serve();
                updates::install_on_quit();
            }
            _ => {}
        });
}

// ── Window ──────────────────────────────────────────────────────────────────

/// The window only ever shows the start page or the local dashboard. Any other
/// link opens in the browser. The page gets no access to the app (no
/// capabilities are granted): it is the same page a browser tab would get.
fn create_window(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Claude RPC")
        .inner_size(960.0, 860.0)
        .background_color(Color(0xf4, 0xed, 0xe0, 0xff)) // the page's own, so it never flashes
        .on_navigation(|url| {
            let ours = is_ours(url);
            if !ours {
                open_in_browser(url);
            }
            ours
        })
        .on_new_window(|url, _| {
            open_in_browser(&url);
            NewWindowResponse::Deny
        })
        .build()?;
    load_settings(app);
    Ok(())
}

fn is_ours(url: &Url) -> bool {
    url.scheme() == "tauri"
        || url.scheme() == "about"
        || url.host_str() == Some("tauri.localhost") // the start page on Windows
        || url.as_str().starts_with(&format!("{}/", cli::base_url()))
}

/// Only ever hand web links to the system: a page must not be able to launch
/// file:// or other apps' links.
fn open_in_browser(url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

fn show_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        let _ = create_window(app);
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    // The server may have stopped since the page loaded. Bring it back rather
    // than show a dead page.
    let app = app.clone();
    thread::spawn(move || {
        if !cli::serve_is_up() {
            load_settings(&app);
        }
    });
}

/// Start the local server if needed and show its settings page, or say why not.
fn load_settings(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        let port = cli::port();
        let problem = if !cli::is_installed(&app) {
            Some((
                "The claude-rpc program is missing",
                "Reinstall Claude RPC to restore it.".into(),
            ))
        } else if !cli::ensure_serve(&app) {
            Some((
                "Couldn't start the dashboard",
                format!("Nothing answered on port {port}. Quit Claude RPC from the tray and open it again."),
            ))
        } else if !cli::has_settings_page() {
            Some((
                "An older dashboard is still running",
                format!("Something from a previous claude-rpc version is using port {port}. Close it (or restart your computer), then reopen Claude RPC."),
            ))
        } else {
            None
        };
        let url = match problem {
            None => format!("{}/settings", cli::base_url()).parse(),
            Some((title, detail)) => {
                let page = if cfg!(windows) {
                    "http://tauri.localhost/index.html"
                } else {
                    "tauri://localhost/index.html"
                };
                Url::parse_with_params(page, [("title", title), ("detail", detail.as_str())])
            }
        };
        if let (Ok(url), Some(window)) = (url, app.get_webview_window("main")) {
            let _ = window.navigate(url);
        }
    });
}

// ── Tray ────────────────────────────────────────────────────────────────────

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let line = || PredefinedMenuItem::separator(app);

    let status = MenuItem::with_id(app, "status", "", false, None::<&str>)?;
    let start = item("start", "Start daemon")?;
    let stop = item("stop", "Stop daemon")?;
    let restart = item("restart", "Restart daemon")?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &line()?,
            &item("settings", "Settings")?,
            &item("stats", "Open stats in browser")?,
            &line()?,
            &start,
            &stop,
            &restart,
            &item("setup", "Run setup again")?,
            &line()?,
            &item("quit", "Quit Claude RPC")?,
        ],
    )?;

    TrayIconBuilder::with_id("main")
        .icon(tauri::include_image!("icons/tray.png"))
        .tooltip("Claude RPC")
        .menu(&menu)
        // A Mac menu bar icon opens its menu. On Windows a click opens the
        // window, and a right-click the menu.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            let left_click = matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            );
            if left_click && !cfg!(target_os = "macos") {
                show_window(tray.app_handle());
            }
        })
        .build(app)?;

    watch_daemon(status, start, [stop, restart]);
    Ok(())
}

/// The daemon can also be started or stopped from the settings page or a
/// terminal, so keep the menu in step with what is really running.
fn watch_daemon(
    status: MenuItem<Wry>,
    when_stopped: MenuItem<Wry>,
    when_running: [MenuItem<Wry>; 2],
) {
    thread::spawn(move || {
        let mut shown = None;
        loop {
            let running = cli::daemon_is_running();
            if shown != Some(running) {
                shown = Some(running);
                let _ = status.set_text(if running {
                    "● Daemon running"
                } else {
                    "○ Daemon stopped"
                });
                let _ = when_stopped.set_enabled(!running);
                for item in &when_running {
                    let _ = item.set_enabled(running);
                }
            }
            thread::sleep(Duration::from_secs(2));
        }
    });
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "settings" => show_window(app),
        "quit" => app.exit(0),
        _ => {
            // These wait for the CLI, so keep them off the UI thread.
            let (app, id) = (app.clone(), id.to_owned());
            thread::spawn(move || match id.as_str() {
                "stats" => {
                    if cli::ensure_serve(&app) {
                        let _ = tauri_plugin_opener::open_url(cli::base_url(), None::<&str>);
                    }
                }
                "setup" => run_setup(&app, Setup::Asked),
                daemon_command => {
                    cli::run(&app, &[daemon_command]);
                }
            });
        }
    }
}

// ── First-run setup ─────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq)]
enum Setup {
    First,
    Update,
    Asked,
}

/// Run the CLI's `setup` (it wires the hooks into Claude Code, adds login
/// autostart and starts the daemon) on first launch, and again whenever the
/// bundled CLI changes version. A marker file remembers the last one done.
fn first_run_setup(app: &AppHandle) {
    let (_, version) = cli::run(app, &["--version"]);
    let done = marker(app).and_then(|path| std::fs::read_to_string(path).ok());
    let same = done.as_deref().is_some_and(|text| {
        serde_json::from_str::<serde_json::Value>(text)
            .is_ok_and(|m| m["version"] == version.trim())
    });
    if same {
        return;
    }
    let updated = done.is_some() || used_the_electron_app(app);
    run_setup(app, if updated { Setup::Update } else { Setup::First });
}

fn marker(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("setup-done.json"))
}

/// The app was Electron up to 2.0.x and kept its marker under its own name.
fn used_the_electron_app(app: &AppHandle) -> bool {
    let dir = app.path().data_dir();
    dir.is_ok_and(|d| {
        d.join("claude-rpc-dashboard")
            .join("setup-done.json")
            .exists()
    })
}

/// Quiet when it works on its own (the page already shows the daemon running),
/// confirmed when the user asked for it. A failure always says what went wrong.
fn run_setup(app: &AppHandle, why: Setup) {
    // `--auto` keeps an update from undoing a `claude-rpc stop`.
    let args: &[&str] = if why == Setup::Update {
        &["setup", "--auto"]
    } else {
        &["setup"]
    };
    let (ok, output) = cli::run(app, args);
    if ok {
        mark_setup_done(app);
        load_settings(app); // so the page shows the daemon setup just started
        if why != Setup::Asked {
            return;
        }
    }
    let tail: Vec<char> = output.trim().chars().rev().take(1500).collect();
    let tail: String = tail.into_iter().rev().collect();
    let (kind, title, text) = if ok {
        (
            MessageDialogKind::Info,
            "Setup finished",
            "Hooks are wired into Claude Code and the daemon is running.".into(),
        )
    } else {
        let why = if tail.is_empty() {
            "It printed nothing.".into()
        } else {
            tail
        };
        (MessageDialogKind::Error, "Setup didn't finish", why)
    };
    app.dialog()
        .message(text)
        .title(title)
        .kind(kind)
        .show(|_| {});
}

fn mark_setup_done(app: &AppHandle) {
    let (ok, version) = cli::run(app, &["--version"]);
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let text = serde_json::json!({ "version": version.trim(), "at": at }).to_string();
    // Only saves time: setup can safely run again.
    if let (true, Some(path)) = (ok, marker(app)) {
        let _ = path.parent().map(std::fs::create_dir_all);
        let _ = std::fs::write(path, text);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_own_pages_open_in_the_window() {
        let ours = |u: &str| is_ours(&u.parse().unwrap());
        assert!(ours("tauri://localhost/index.html?title=x"));
        assert!(ours(&format!("{}/settings", cli::base_url())));
        assert!(!ours("https://github.com/rar-file/claude-rpc"));
        assert!(!ours("http://127.0.0.1.evil.com:47474/settings"));
        assert!(!ours("http://127.0.0.1:4747/settings"));
        assert!(!ours("file:///etc/passwd"));
    }
}
