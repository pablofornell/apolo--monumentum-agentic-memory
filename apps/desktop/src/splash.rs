//! The start: a wide banner with the name of the app, until the main window has something to show.
//!
//! The main window is hidden at first. Its page calls `ready` when the memory, or a message, is there. Then the main
//! window comes and the banner goes. After `LIMIT` the main window comes in any case. The page of the banner is
//! `ui/splash.html`, and it can call no command.

use crate::window::{MAIN, inside};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::webview::{Color, NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_window_state::AppHandleExt;
use tokio::sync::watch;

pub const LABEL: &str = "splash";
/// The banner is in view at least this long. A window that only flashes looks like a fault.
const LEAST: Duration = Duration::from_millis(1600);
/// The longest wait for the page of the main window.
const LIMIT: Duration = Duration::from_secs(15);

pub struct Splash {
    /// When the page of the banner was there.
    painted: Mutex<Option<Instant>>,
    /// Is the main window in view?
    shown: watch::Sender<bool>,
    /// The file with the size and the place of the main window, and its content at the start.
    remembered: OnceLock<(PathBuf, Option<Vec<u8>>)>,
}

impl Default for Splash {
    fn default() -> Self {
        Self { painted: Mutex::new(None), shown: watch::Sender::new(false), remembered: OnceLock::new() }
    }
}

impl Splash {
    pub fn is_over(&self) -> bool {
        *self.shown.borrow()
    }

    /// At the end, the app remembers its window. One that never came into view has no size that a person chose: the
    /// file gets its content from before.
    pub fn at_exit(&self) {
        if self.is_over() {
            return;
        }
        let result = match self.remembered.get() {
            Some((path, Some(content))) => std::fs::write(path, content),
            Some((path, None)) if path.exists() => std::fs::remove_file(path),
            _ => Ok(()),
        };
        if let Err(e) = result {
            eprintln!("monumentum: the size of the window is not the one from before: {e}");
        }
    }
}

/// The size of the banner in logical pixels: the shape of a cinema screen, half as wide as a Full HD one. It grows on
/// a screen with more pixels that the system does not enlarge.
fn banner_size(screen: LogicalSize<f64>, factor: f64) -> LogicalSize<f64> {
    let short = screen.width.min(screen.height);
    let wide = if factor <= 1.0 && short >= 1400.0 { short * 8.0 / 9.0 } else { 960.0 };
    let width = wide.min(screen.width * 0.9).round();
    LogicalSize::new(width, (width / 2.39).round())
}

/// The size of the first main window. On a screen where the interface is larger (`ui/src/lib/size.ts`), the window
/// has the same part of the screen as on a Full HD one. `None` keeps the size of `tauri.conf.json`.
fn first_size(screen: PhysicalSize<u32>, factor: f64) -> Option<PhysicalSize<u32>> {
    let short = screen.width.min(screen.height);
    (factor <= 1.0 && short >= 1400)
        .then(|| PhysicalSize { width: (short * 4 / 3).min(screen.width), height: short * 5 / 6 })
}

fn screen(app: &AppHandle) -> Option<Monitor> {
    // Wayland has no primary monitor.
    let primary = app.primary_monitor().ok().flatten();
    primary.or_else(|| app.available_monitors().ok()?.into_iter().next())
}

pub fn open(app: &AppHandle) {
    if let Ok(folder) = app.path().app_config_dir() {
        let path = folder.join(app.filename());
        let content = std::fs::read(&path).ok();
        let _ = app.state::<Splash>().remembered.set((path, content));
    }
    if let Err(e) = build(app) {
        eprintln!("monumentum: the start has no banner: {e}");
        return show_main(app, None);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LIMIT).await;
        if !app.state::<Splash>().is_over() {
            eprintln!("monumentum: the window was not ready after {} seconds", LIMIT.as_secs());
            show_main(&app, None);
        }
    });
}

fn build(app: &AppHandle) -> tauri::Result<()> {
    // The address carries the version, because the page can ask for nothing.
    let page = format!("splash.html?v={}", app.package_info().version);
    let size = screen(app).map_or(LogicalSize::new(960.0, 402.0), |monitor| {
        let factor = monitor.scale_factor();
        banner_size(monitor.size().to_logical(factor), factor)
    });
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(page.into()))
        .title("Monumentum (starting)")
        .inner_size(size.width, size.height)
        .center()
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .background_color(Color(0, 0, 0, 255))
        .disable_drag_drop_handler()
        .on_navigation(inside)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(|window, page| {
            if page.event() == PageLoadEvent::Finished {
                window.state::<Splash>().painted.lock().unwrap().get_or_insert_with(Instant::now);
            }
        })
        .build()?;
    let app = app.clone();
    window.on_window_event(move |event| {
        // The person closes the app. Without this, the main window would come later.
        if let WindowEvent::CloseRequested { .. } = event {
            app.exit(0);
        }
    });
    Ok(())
}

/// The main window takes the place of the banner. Only the first call does something.
fn show_main(app: &AppHandle, ground: Option<Color>) {
    let state = app.state::<Splash>();
    if !state.shown.send_if_modified(|shown| !std::mem::replace(shown, true)) {
        return;
    }
    let splash = app.get_webview_window(LABEL);
    if let Some(main) = app.get_webview_window(MAIN) {
        // A hidden window is on no monitor. On Wayland only the banner knows one.
        let monitor = splash.as_ref().and_then(|w| w.current_monitor().ok().flatten());
        let is_new = state.remembered.get().is_some_and(|(_, content)| content.is_none());
        if is_new && let Err(e) = size_first(&main, monitor) {
            eprintln!("monumentum: the first window keeps its usual size: {e}");
        }
        if ground.is_some() {
            // Before the first picture of the page, the window shows this colour.
            let _ = main.set_background_color(ground);
        }
        let _ = main.show();
        // The person can be in a different program now: then the keyboard stays there.
        if splash.as_ref().is_none_or(|w| w.is_focused().unwrap_or(true)) {
            let _ = main.set_focus();
        }
    }
    if let Some(splash) = splash {
        let _ = splash.destroy();
    }
}

fn size_first(window: &WebviewWindow, monitor: Option<Monitor>) -> tauri::Result<()> {
    if let Some(monitor) = monitor.or(window.current_monitor()?)
        && let Some(size) = first_size(*monitor.size(), monitor.scale_factor())
    {
        window.set_size(size)?;
        // Not `center()`: on Linux it still uses the size before this one.
        let (origin, screen) = (monitor.position(), monitor.size());
        window.set_position(PhysicalPosition {
            x: origin.x + (screen.width - size.width) as i32 / 2,
            y: origin.y + (screen.height - size.height) as i32 / 2,
        })?;
    }
    Ok(())
}

/// `--bg` of the grounds in `ui/src/styles/tokens.css`.
fn colour(ground: &str) -> Color {
    match ground {
        "slate" => Color(0x1b, 0x21, 0x26, 255),
        "marble" => Color(0xf7, 0xf7, 0xf5, 255),
        _ => Color(0x0a, 0x0b, 0x0c, 255),
    }
}

/// The page of the main window has something to show.
#[tauri::command]
pub async fn ready(app: AppHandle, splash: State<'_, Splash>, ground: String) -> Result<(), String> {
    if !splash.is_over() {
        // The page can be ready before the one of the banner: then the time starts now.
        let since = splash.painted.lock().unwrap().unwrap_or_else(Instant::now);
        tokio::time::sleep(LEAST.saturating_sub(since.elapsed())).await;
        show_main(&app, Some(colour(&ground)));
    }
    Ok(())
}

/// Waits until the main window is in view.
#[tauri::command]
pub async fn shown(splash: State<'_, Splash>) -> Result<(), String> {
    let mut shown = splash.shown.subscribe();
    let _ = shown.wait_for(|shown| *shown).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_early_end_keeps_the_remembered_window() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("state.json");
        let end = |before: Option<&str>, over: bool| {
            let splash = Splash::default();
            splash.remembered.set((path.clone(), before.map(|text| text.as_bytes().to_vec()))).unwrap();
            splash.shown.send_replace(over);
            std::fs::write(&path, "new").unwrap();
            splash.at_exit();
            std::fs::read_to_string(&path).ok()
        };
        assert_eq!(end(Some("old"), false).as_deref(), Some("old"));
        assert_eq!(end(None, false), None, "the first start");
        assert_eq!(end(Some("old"), true).as_deref(), Some("new"));
    }

    #[test]
    fn the_banner_and_the_first_window_fit_the_screen() {
        let banner = |width, height, factor| {
            let size = banner_size(LogicalSize::new(width, height), factor);
            (size.width, size.height)
        };
        assert_eq!(banner(1920.0, 1080.0, 1.0), (960.0, 402.0));
        assert_eq!(banner(2560.0, 1440.0, 1.0), (1280.0, 536.0));
        assert_eq!(banner(3840.0, 2160.0, 1.0), (1920.0, 803.0));
        assert_eq!(banner(1920.0, 1080.0, 2.0), (960.0, 402.0));
        assert_eq!(banner(800.0, 1280.0, 1.0), (720.0, 301.0), "upright");

        let first =
            |width, height, factor| first_size(PhysicalSize { width, height }, factor).map(|s| (s.width, s.height));
        assert_eq!(first(1920, 1080, 1.0), None);
        assert_eq!(first(2560, 1440, 1.0), Some((1920, 1200)));
        assert_eq!(first(3840, 2160, 1.0), Some((2880, 1800)));
        assert_eq!(first(3840, 2160, 2.0), None, "the system enlarges");
    }
}
