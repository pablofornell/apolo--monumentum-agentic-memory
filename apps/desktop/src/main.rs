//! Monumentum: one program. Without arguments it opens the window, with the server of the local memory in it.
//! With arguments it is the command line of `docs/CONTRACT.md`, section 8, and nothing of the window starts,
//! so it also works where there is no display.

// A release on Windows is a window program: no console opens with the window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod local;
mod splash;
mod window;

use std::process::ExitCode;

fn main() -> ExitCode {
    if std::env::args_os().len() > 1 {
        attach_console();
        return monumentum_server::cli(std::env::args_os());
    }
    window::run()
}

/// A window program has no console of its own. This takes the one of the terminal that started it, so that the
/// command line shows its text. Pipes that the caller gave, as `mcp` has them, stay as they are.
#[cfg(windows)]
fn attach_console() {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn AttachConsole(process: u32) -> i32;
    }
    const PARENT: u32 = u32::MAX;
    // SAFETY: it takes a number and returns a number. Without a console of the parent it only fails.
    unsafe { AttachConsole(PARENT) };
}

#[cfg(not(windows))]
fn attach_console() {}
