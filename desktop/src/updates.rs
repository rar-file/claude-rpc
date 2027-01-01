//! Updates: check shortly after launch and then hourly, download in the
//! background, and install when the user says so or else on the next quit.

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_updater::{Update, UpdaterExt};

/// A downloaded update whose signature has been checked.
static READY: Mutex<Option<(Update, Vec<u8>)>> = Mutex::new(None);

pub fn watch(app: &AppHandle) {
    thread::sleep(Duration::from_secs(10)); // let the window come up first
    loop {
        match tauri::async_runtime::block_on(download(app)) {
            Ok(Some(version)) => return ask(app, &version),
            Ok(None) => {}
            Err(e) => eprintln!("[updater] {e}"), // offline, most likely
        }
        thread::sleep(Duration::from_secs(60 * 60));
    }
}

async fn download(app: &AppHandle) -> tauri_plugin_updater::Result<Option<String>> {
    let Some(update) = app.updater()?.check().await? else {
        return Ok(None);
    };
    let version = update.version.clone();
    let bytes = update.download(|_, _| {}, || {}).await?;
    *READY.lock().unwrap() = Some((update, bytes));
    Ok(Some(version))
}

fn ask(app: &AppHandle, version: &str) {
    let now = app
        .dialog()
        .message(format!(
            "Claude RPC {version} is ready to install. The app will restart."
        ))
        .title("Update ready")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Restart now".into(),
            "Later".into(),
        ))
        .blocking_show();
    if now {
        crate::cli::stop_serve(); // Windows can't replace a program that is running
        install(true);
        app.restart(); // not reached on Windows, where the installer restarts us
    }
}

pub fn install_on_quit() {
    install(false);
}

fn install(restart: bool) {
    let ready = READY.lock().unwrap().take();
    if let Some((update, bytes)) = ready {
        if let Err(e) = update.restart_after_install(restart).install(bytes) {
            eprintln!("[updater] install failed: {e}");
        }
    }
}
