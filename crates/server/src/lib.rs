//! The server of Monumentum: the HTTP API, MCP, the command line and the web interface.
//!
//! All rules are in `monumentum_core`. This crate only carries messages. The program and the desktop app use
//! [`serve`], [`cli`], [`data_dir`] and [`init_logging`].

mod api;
mod app;
mod bridge;
mod command;
mod events;
mod logging;
mod mcp;
mod ui;
mod unread;

pub use command::cli;
pub use logging::init_logging;
pub use monumentum_core;

use monumentum_core::{Engine, SystemClock};
use std::future::{Future, IntoFuture};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

/// The address of the server, if nothing else is given.
pub const DEFAULT_BIND: &str = "127.0.0.1:4748";

/// The longest time that open connections can delay the end of the server.
const GRACE: Duration = Duration::from_secs(3);

/// What the server must know and the engine does not tell.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct ServeOptions {
    /// The folder of the memory that the engine has open.
    pub data_dir: PathBuf,
    /// The program that has the command `mcp`. `GET /api/status` gives it in `stdio_command`.
    pub binary: PathBuf,
    /// The address under which others reach the server, for example through a proxy. It gives `mcp_url` in
    /// `GET /api/status`. Without it, `mcp_url` has the address that the caller used.
    pub public_url: Option<String>,
}

impl ServeOptions {
    /// Options with the program that runs now as the binary.
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        Self { data_dir: data_dir.into(), binary: program(), public_url: None }
    }
}

/// The program that a client starts for `mcp`. In an AppImage, the program that runs is in a mount that goes away
/// with it, so the answer is the AppImage file.
pub fn program() -> PathBuf {
    let program = std::env::current_exe().unwrap_or_else(|_| "monumentum".into());
    appimage(program, std::env::var_os("APPIMAGE").map(PathBuf::from), std::env::var_os("APPDIR").map(PathBuf::from))
}

/// `$APPIMAGE` counts only if this program is inside `$APPDIR`: an other AppImage, such as an editor with a
/// terminal, leaves these variables to all that it starts.
fn appimage(program: PathBuf, image: Option<PathBuf>, mount: Option<PathBuf>) -> PathBuf {
    match (image, mount) {
        (Some(image), Some(mount)) if !mount.as_os_str().is_empty() && program.starts_with(&mount) => image,
        _ => program,
    }
}

/// The folder of the memory: the option, else `$MONUMENTUM_DATA`, else `monumentum` in the data folder of the user.
pub fn data_dir(option: Option<PathBuf>) -> PathBuf {
    let dir = option
        .or_else(|| std::env::var_os("MONUMENTUM_DATA").filter(|v| !v.is_empty()).map(PathBuf::from))
        .unwrap_or_else(default_data_dir);
    std::path::absolute(&dir).unwrap_or(dir)
}

fn default_data_dir() -> PathBuf {
    dirs::data_dir().map_or_else(|| ".monumentum".into(), |dir| dir.join("monumentum"))
}

/// Opens the memory of a data folder, and makes it if it does not exist.
pub fn open(data_dir: &Path) -> monumentum_core::Result<Engine> {
    Engine::open(data_dir.join("memory.db"), Arc::new(SystemClock))
}

/// Serves the HTTP API, MCP and the web interface on `listener`, until `shutdown` ends.
///
/// The owner key is made if it does not exist. The future must run in a Tokio runtime with time and IO.
pub async fn serve(
    engine: Engine,
    listener: TcpListener,
    options: ServeOptions,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let owner = engine.clone();
    tokio::task::spawn_blocking(move || owner.owner_key()).await?.map_err(std::io::Error::other)?;
    let stop = CancellationToken::new();
    // Ends the event streams also when the caller drops this future.
    let _guard = stop.clone().drop_guard();
    let router = app::router(app::App::new(engine, options, listener.local_addr()?, stop.clone()));
    let signal = stop.clone();
    let server = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            shutdown.await;
            signal.cancel();
        })
        .into_future();
    tokio::select! {
        result = server => result,
        _ = async { stop.cancelled().await; tokio::time::sleep(GRACE).await } => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_appimage_is_the_program_only_when_this_program_is_in_it() {
        let path = |text: &str| Some(PathBuf::from(text));
        let program = |image, mount| appimage("/tmp/.mount_abc/usr/bin/monumentum".into(), image, mount);
        assert_eq!(program(path("/home/a/M.AppImage"), path("/tmp/.mount_abc")), PathBuf::from("/home/a/M.AppImage"));
        // The variables of an other AppImage.
        let own = PathBuf::from("/tmp/.mount_abc/usr/bin/monumentum");
        assert_eq!(program(path("/home/a/Editor.AppImage"), path("/tmp/.mount_xyz")), own);
        assert_eq!(program(path("/home/a/Editor.AppImage"), path("")), own);
        assert_eq!(program(None, None), own);
    }
}
