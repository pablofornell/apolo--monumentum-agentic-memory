//! The window: the interface of `ui`, with the server of the local memory in the same process.

use crate::local::{Endpoint, Local};
use crate::splash::{self, Splash};
use monumentum_server::{DEFAULT_BIND, data_dir, init_logging};
use std::process::ExitCode;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, State, Url, WebviewWindowBuilder};
use tauri_plugin_window_state::StateFlags;
use tokio::sync::OnceCell;

pub const MAIN: &str = "main";

/// The server of the window. It starts one time; a start that fails can be tried again.
#[derive(Default)]
struct Memory(OnceCell<Local>);

impl Memory {
    async fn local(&self) -> Result<&Local, String> {
        self.0
            .get_or_try_init(|| async {
                let bind = DEFAULT_BIND.parse().map_err(|e| format!("{DEFAULT_BIND}: {e}"))?;
                Local::start(data_dir(None), bind, monumentum_server::program()).await
            })
            .await
    }
}

pub fn run() -> ExitCode {
    // Without a display Tauri does not return an error: it panics.
    if !has_display() {
        eprintln!(
            "monumentum: cannot open the window: there is no display.\n\
             The command line works without one: `monumentum --help` shows its commands, and `monumentum serve` \
             runs the server with the interface for a browser."
        );
        return ExitCode::FAILURE;
    }
    init_logging();
    let app = tauri::Builder::default()
        // This one first: a second start shows the window of the first one and ends before it does anything.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| focus(app)))
        // Not `VISIBLE`: a window that was closed must show again.
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .with_denylist(&[splash::LABEL])
                .build(),
        )
        .manage(Memory::default())
        .manage(Splash::default())
        .invoke_handler(tauri::generate_handler![connection, open_url, splash::ready, splash::shown])
        .setup(|app| {
            stop_on_signal(app.handle().clone())?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // The page asks for the same, and it shows why if this fails.
                if let Err(why) = handle.state::<Memory>().local().await {
                    eprintln!("monumentum: {why}");
                }
            });
            open_window(app.handle())?;
            // The last one: its limit of time needs the main window.
            splash::open(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!());
    match app {
        Ok(app) => {
            app.run(|app, event| {
                // All ways to end come here: the close of the window and a stop from the system.
                if let RunEvent::Exit = event {
                    // The plugin for the window wrote its file just before.
                    app.state::<Splash>().at_exit();
                    if let Some(local) = app.state::<Memory>().0.get() {
                        tauri::async_runtime::block_on(local.stop());
                    }
                }
            });
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("monumentum: cannot open the window: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Can GTK, which draws the window here, reach a display? A second initialization by Tauri does nothing.
#[cfg(any(
    target_os = "linux",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
))]
fn has_display() -> bool {
    gtk::init().is_ok()
}

/// Windows and macOS always have one for a program that a person starts.
#[cfg(not(any(
    target_os = "linux",
    target_os = "freebsd",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
)))]
fn has_display() -> bool {
    true
}

/// It stays hidden until `splash::ready`.
fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let config = app.config().app.windows.iter().find(|w| w.label == MAIN).ok_or(tauri::Error::WindowNotFound)?;
    WebviewWindowBuilder::from_config(app, config)?
        // No other page replaces the interface, and no page gets a window of its own.
        .on_navigation(inside)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

fn focus(app: &AppHandle) {
    if !app.state::<Splash>().is_over() {
        return; // The window comes in a moment.
    }
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// A stop from the system (logout, `kill`, Ctrl+C in a terminal) ends the app in order.
#[cfg(unix)]
fn stop_on_signal(app: AppHandle) -> std::io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};
    // The app listens before this function ends, so a stop in the first moment also counts.
    let (mut terminate, mut interrupt, mut hangup) = tauri::async_runtime::block_on(async {
        std::io::Result::Ok((
            signal(SignalKind::terminate())?,
            signal(SignalKind::interrupt())?,
            signal(SignalKind::hangup())?,
        ))
    })?;
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
            _ = hangup.recv() => {}
        }
        app.exit(0);
    });
    Ok(())
}

#[cfg(not(unix))]
fn stop_on_signal(app: AppHandle) -> std::io::Result<()> {
    tauri::async_runtime::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            app.exit(0);
        }
    });
    Ok(())
}

/// The pages that the window can show: the interface in the app.
pub fn inside(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        // Windows uses this form. `localhost:5173` is the server of `cargo tauri dev`.
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions) && url.origin().ascii_serialization() == "http://localhost:5173")
        }
        "about" => true,
        _ => false,
    }
}

/// A link that the system can open: a web page or a mail. Never a file, never a program.
fn external(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    match url.scheme() {
        "http" | "https" => url.has_host().then_some(url),
        "mailto" => Some(url),
        _ => None,
    }
}

/// The server in this process, and the key of the owner.
#[tauri::command]
async fn connection(memory: State<'_, Memory>) -> Result<Endpoint, String> {
    Ok(memory.local().await?.endpoint.clone())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let url = external(&url).ok_or("Only web and mail links can be opened.")?;
    open::that_detached(url.as_str()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_open() {
        for good in ["https://example.org/a?b=1", "http://example.org", "HTTPS://EXAMPLE.ORG", "mailto:me@example.org"]
        {
            assert!(external(good).is_some(), "{good}");
        }
        for bad in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "tauri://localhost",
            "smb://nas/share",
            "ssh://host",
            "example.org",
            "http://",
            "",
        ] {
            assert!(external(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn the_window_stays_on_its_own_pages() {
        let ok = |url: &str| inside(&Url::parse(url).unwrap());
        assert!(ok("tauri://localhost/"));
        assert!(ok("tauri://localhost/#/graph"));
        assert!(ok("http://tauri.localhost/"));
        assert!(ok("about:blank"));
        for bad in [
            "https://example.org/",
            "http://127.0.0.1:4748/",
            "http://tauri.localhost.example.org/",
            "tauri://other/",
            "file:///etc/passwd",
            "data:text/html,hi",
            "mailto:a@b.c",
        ] {
            assert!(!ok(bad), "{bad}");
        }
    }
}
