//! The program `monumentum-server`: the command line of `docs/CONTRACT.md`, section 8, without the window.

use std::process::ExitCode;

fn main() -> ExitCode {
    monumentum_server::cli(std::env::args_os())
}
