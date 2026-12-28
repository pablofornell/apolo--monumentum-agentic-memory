//! The command line, `docs/CONTRACT.md`, section 8. Exit codes: 0 done, 1 error, 2 wrong use.

use crate::mcp::{Channel, Mcp};
use crate::{ServeOptions, bridge, data_dir, default_data_dir, init_logging, open};
use clap::{Args, Parser, Subcommand};
use monumentum_core::model::*;
use monumentum_core::{Clock, DAY_MS, Engine, SystemClock};
use rmcp::ServiceExt;
use rmcp::service::ServerInitializeError;
use serde_json::json;
use std::ffi::OsString;
use std::future::Future;
use std::io::{IsTerminal, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

/// A shared, curated memory for AI agents.
#[derive(Parser)]
#[command(name = "monumentum", version, arg_required_else_help = true)]
struct Cli {
    /// The folder of the memory [$MONUMENTUM_DATA, or the data folder of the user]
    #[arg(long, global = true, value_name = "DIR")]
    data: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the server, with the web interface
    Serve {
        /// The address to listen on. 0.0.0.0:4748 lets other devices connect, without encryption
        #[arg(long, default_value = crate::DEFAULT_BIND, value_name = "ADDRESS")]
        bind: SocketAddr,
        /// The address under which others reach this server, for example through a proxy
        #[arg(long, value_name = "URL")]
        public_url: Option<String>,
    },
    /// Serve MCP on stdio, for one agent
    Mcp(McpArgs),
    /// Manage the keys of agents and people
    #[command(subcommand)]
    Key(KeyCommand),
    /// Search the memory
    Search {
        #[arg(required = true)]
        query: Vec<String>,
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long)]
        json: bool,
    },
    /// Show what the memory holds
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Delete entries, pages or a workspace for ever, with all their revisions
    Delete {
        /// Ids of entries (`e_…`) and pages (`p_…`)
        #[arg(required_unless_present = "workspace", conflicts_with = "workspace")]
        ids: Vec<String>,
        /// The workspace to delete, with all that is in it
        #[arg(long)]
        workspace: Option<String>,
        /// Delete. Without it, only show what would go
        #[arg(long)]
        yes: bool,
    },
    /// Write the pages as Markdown files
    Export {
        dir: PathBuf,
        #[arg(long)]
        workspace: Option<String>,
    },
}

#[derive(Args)]
struct McpArgs {
    /// The name of the agent [the name that the client gives]
    #[arg(long, conflicts_with = "server")]
    name: Option<String>,
    /// reader, contributor or curator [curator]
    #[arg(long, value_parser = role, conflicts_with = "server")]
    role: Option<Role>,
    /// Only this workspace (and `shared`). Can be given more than one time
    #[arg(long = "workspace", conflicts_with = "server")]
    workspaces: Vec<String>,
    /// Forward to this server, with the key in MONUMENTUM_KEY
    #[arg(long, value_name = "URL")]
    server: Option<String>,
}

#[derive(Subcommand)]
enum KeyCommand {
    /// Make a key. Its secret is shown one time, on stdout
    Add {
        name: String,
        /// reader, contributor or curator
        #[arg(long, value_parser = role, default_value = "curator")]
        role: Role,
        /// A key for a person (the web interface and the API), not for an agent
        #[arg(long)]
        person: bool,
        /// Only this workspace (and `shared`). Can be given more than one time
        #[arg(long = "workspace")]
        workspaces: Vec<String>,
    },
    /// Show the keys
    List,
    /// Remove a key
    Remove { id: String },
}

fn role(text: &str) -> Result<Role, String> {
    Role::parse(text).ok_or_else(|| "use reader, contributor or curator".into())
}

/// Why a command ends without success.
enum Failure {
    /// Exit code 1.
    Error(String),
    /// Exit code 2.
    Usage(String),
}

impl From<monumentum_core::Error> for Failure {
    fn from(error: monumentum_core::Error) -> Self {
        Failure::Error(error.to_string())
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        Failure::Error(error.to_string())
    }
}

/// Runs a command. `args` starts with the name of the program, as `std::env::args_os` gives it.
/// It makes its own runtime, so do not call it from one.
pub fn cli(args: impl IntoIterator<Item = OsString>) -> ExitCode {
    let cli = match Cli::try_parse_from(args) {
        Ok(cli) => cli,
        Err(error) => {
            // `--help` and `--version` are not errors: clap gives them the code 0.
            let _ = error.print();
            return ExitCode::from(u8::try_from(error.exit_code()).unwrap_or(2));
        }
    };
    match run(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(Failure::Error(message)) => {
            eprintln!("monumentum: {message}");
            ExitCode::FAILURE
        }
        Err(Failure::Usage(message)) => {
            eprintln!("monumentum: {message}");
            ExitCode::from(2)
        }
    }
}

fn write_line(text: impl std::fmt::Display) -> std::io::Result<()> {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{text}")?;
    stdout.flush()
}

/// Writes to stdout. A reader that goes away, such as `head`, is not an error. All other failures are.
fn say(text: impl std::fmt::Display) -> Result<(), Failure> {
    match write_line(text) {
        Err(error) if error.kind() != std::io::ErrorKind::BrokenPipe => {
            Err(Failure::Error(format!("cannot write the output: {error}")))
        }
        _ => Ok(()),
    }
}

fn memory(dir: &Path) -> Result<Engine, Failure> {
    open(dir).map_err(|e| Failure::Error(format!("cannot open the memory in {}: {e}", dir.display())))
}

fn run(cli: Cli) -> Result<(), Failure> {
    let dir = data_dir(cli.data);
    let owner = Actor::owner();
    match cli.command {
        Command::Serve { bind, public_url } => {
            let public_url = public_url.as_deref().map(public_address).transpose().map_err(Failure::Usage)?;
            init_logging();
            asynchronous(serve_command(dir, bind, public_url))
        }
        Command::Mcp(args) => {
            init_logging();
            asynchronous(mcp_command(dir, args))
        }
        Command::Key(command) => key_command(&memory(&dir)?, command),
        Command::Search { query, workspace, json } => {
            let query = FindQuery { q: query.join(" "), workspace, ..FindQuery::default() };
            let result = memory(&dir)?.find(&owner, query)?;
            if json { say(json!(result)) } else { print_hits(&result) }
        }
        Command::Status { json } => status_command(&memory(&dir)?, &dir, json),
        Command::Delete { ids, workspace, yes } => delete_command(&memory(&dir)?, &ids, workspace.as_deref(), yes),
        Command::Export { dir: target, workspace } => {
            let report = memory(&dir)?.export(&owner, &target, workspace.as_deref())?;
            say(format!(
                "Exported {} pages of {} workspaces to {}.",
                report.pages,
                report.workspaces.len(),
                target.display()
            ))
        }
    }
}

fn asynchronous(work: impl Future<Output = Result<(), Failure>>) -> Result<(), Failure> {
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    let result = runtime.block_on(work);
    // A read of stdin that waits cannot be cancelled, and it must not keep the program open. Calls of the
    // engine that write get time to end.
    runtime.shutdown_timeout(Duration::from_millis(500));
    result
}

/// Ends at SIGINT, SIGTERM or SIGHUP. The signals are caught from the call on, not from the first await.
#[cfg(unix)]
fn stop_signal() -> std::io::Result<impl Future<Output = ()> + Send + 'static> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let mut hangup = signal(SignalKind::hangup())?;
    Ok(async move {
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
            _ = hangup.recv() => {}
        }
    })
}

#[cfg(not(unix))]
fn stop_signal() -> std::io::Result<impl Future<Output = ()> + Send + 'static> {
    Ok(async {
        let _ = tokio::signal::ctrl_c().await;
    })
}

/// The address for a client on this machine.
pub fn reachable(addr: SocketAddr) -> SocketAddr {
    let ip = match addr.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.into(),
        IpAddr::V6(ip) if ip.is_unspecified() => Ipv6Addr::LOCALHOST.into(),
        ip => ip,
    };
    SocketAddr::new(ip, addr.port())
}

/// The value of `--public-url`, without a `/` at its end.
fn public_address(value: &str) -> Result<String, String> {
    let url = bridge::server_url("--public-url", value)?;
    if url.query().is_some() || url.fragment().is_some() {
        return Err("--public-url cannot have a `?` or `#` part".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// What `serve` prints. The key goes only to the terminal of a person: an output in a file or in the log
/// of a service could be read by others.
fn banner(addr: SocketAddr, public_url: Option<&str>, key: &str, data_dir: &Path, terminal: bool) -> String {
    let url = format!("http://{}/", reachable(addr));
    let mut text = format!("Monumentum runs at {url}");
    if terminal {
        let link = public_url.map_or_else(|| url.clone(), |public| format!("{public}/"));
        text.push_str(&format!("\nOpen it with your key: {link}#key={key}"));
    } else {
        let file = data_dir.join("owner.key");
        text.push_str(&format!(
            "\nThe link with the key is shown only in a terminal. The owner key is in {}.",
            file.display()
        ));
    }
    if !addr.ip().is_loopback() {
        text.push_str(&format!(
            "\nOther devices can connect to port {} of this machine. The connection is not encrypted: use a private \
             network, or a proxy with TLS.",
            addr.port()
        ));
    }
    text
}

async fn serve_command(dir: PathBuf, bind: SocketAddr, public_url: Option<String>) -> Result<(), Failure> {
    // Catch the signals first: a signal during the start must not end the program in a write.
    let stop = stop_signal()?;
    let engine = memory(&dir)?;
    let key = engine.owner_key()?;
    let listener = TcpListener::bind(bind).await.map_err(|error| match error.kind() {
        std::io::ErrorKind::AddrInUse => Failure::Error(format!(
            "the address {bind} is in use. Is Monumentum already running? Use `--bind` with a different port."
        )),
        _ => Failure::Error(format!("cannot listen on {bind}: {error}")),
    })?;
    let terminal = std::io::stdout().is_terminal();
    say(banner(listener.local_addr()?, public_url.as_deref(), &key, &dir, terminal))?;
    let mut options = ServeOptions::new(dir);
    options.public_url = public_url;
    crate::serve(engine, listener, options, stop).await?;
    Ok(())
}

async fn mcp_command(dir: PathBuf, args: McpArgs) -> Result<(), Failure> {
    let stop = stop_signal()?;
    if let Some(server) = args.server {
        let url = bridge::endpoint(&server).map_err(Failure::Usage)?;
        let key = std::env::var("MONUMENTUM_KEY").unwrap_or_default();
        if key.trim().is_empty() {
            return Err(Failure::Error(
                "set MONUMENTUM_KEY to a key of the server. A person makes it there with `monumentum key add NAME`."
                    .into(),
            ));
        }
        let end = CancellationToken::new();
        let signal = end.clone();
        tokio::spawn(async move {
            stop.await;
            signal.cancel();
        });
        return bridge::run(url, &key, end).await.map_err(Failure::Error);
    }
    let engine = memory(&dir)?;
    let role = args.role.unwrap_or(Role::Curator);
    let workspaces = (!args.workspaces.is_empty()).then_some(args.workspaces);
    // A wrong name of a workspace must show now, not in each call of a tool.
    let actor = Actor { name: "agent".into(), kind: ActorKind::Agent, role, workspaces: workspaces.clone() };
    engine.workspaces(&actor).map_err(|e| Failure::Usage(e.to_string()))?;
    let handler = Mcp::new(engine, Channel::Local { name: args.name, role, workspaces });
    let end = CancellationToken::new();
    let signal = end.clone();
    tokio::spawn(async move {
        stop.await;
        signal.cancel();
    });
    let running = match handler.serve_with_ct(rmcp::transport::io::stdio_pipes(), end).await {
        Ok(running) => running,
        // The client went away before it said anything, or a signal came.
        Err(ServerInitializeError::ConnectionClosed(_) | ServerInitializeError::Cancelled) => return Ok(()),
        // Not the text of the error: it can quote a message.
        Err(_) => return Err(Failure::Error("the client did not start the MCP protocol.".into())),
    };
    running.waiting().await.map_err(|e| Failure::Error(format!("MCP ended: {e}")))?;
    Ok(())
}

/// The command line that starts `mcp` on the same memory. It can be given to a shell.
pub fn stdio_command(binary: &Path, data_dir: &Path) -> String {
    let mut command = format!("{} mcp", quoted(&binary.display().to_string()));
    if data_dir != default_data_dir() {
        command.push_str(&format!(" --data {}", quoted(&data_dir.display().to_string())));
    }
    command
}

fn quoted(word: &str) -> String {
    let plain = |c: char| c.is_alphanumeric() || "/._-+=:@,".contains(c) || (cfg!(windows) && c == '\\');
    if !word.is_empty() && word.chars().all(plain) {
        word.to_string()
    } else if cfg!(windows) {
        format!("\"{word}\"")
    } else {
        format!("'{}'", word.replace('\'', r"'\''"))
    }
}

fn key_command(engine: &Engine, command: KeyCommand) -> Result<(), Failure> {
    let owner = Actor::owner();
    match command {
        KeyCommand::Add { name, role, person, workspaces } => {
            let kind = if person { ActorKind::Person } else { ActorKind::Agent };
            let workspaces = (!workspaces.is_empty()).then_some(workspaces);
            let created = engine.create_key(&owner, NewKey { name, kind, role, workspaces })?;
            let key = &created.key;
            eprintln!("Key {} for the {} `{}`, role {}. The secret is shown one time:", key.id, kind, key.name, role);
            // Nobody can ever see this secret again, so a key without it must not stay. A closed pipe counts here.
            if let Err(error) = write_line(&created.secret) {
                engine.remove_key(&owner, &key.id)?;
                return Err(Failure::Error(format!("cannot write the secret, so the key was removed: {error}")));
            }
        }
        KeyCommand::List => {
            let keys = engine.keys(&owner)?.items;
            if keys.is_empty() {
                say("There is no key. Make one with `monumentum key add NAME`.")?;
            }
            let now = SystemClock.now_ms();
            for key in keys {
                let workspaces = key.workspaces.map_or_else(|| "all".into(), |names| names.join(","));
                let used = key
                    .last_used_at
                    .map_or_else(|| "never used".into(), |at| format!("used {} days ago", (now - at).max(0) / DAY_MS));
                say(format!("{}  {}  {}  {}  {workspaces}  {used}", key.id, key.name, key.kind, key.role))?;
            }
        }
        KeyCommand::Remove { id } => {
            engine.remove_key(&owner, &id)?;
            say("Removed.")?;
        }
    }
    Ok(())
}

fn print_hits(result: &SearchResult) -> Result<(), Failure> {
    if result.hits.is_empty() {
        say("No result.")?;
    }
    for hit in &result.hits {
        let place = hit.address.as_deref().map(|address| format!("  {address}")).unwrap_or_default();
        say(format!("{}  {}  {}{place}  {}", hit.id, hit.r#type, hit.workspace, hit.title))?;
        let snippet = hit.snippet.replace(['\u{2}', '\u{3}'], "");
        say(format!("    {}", snippet.split_whitespace().collect::<Vec<_>>().join(" ")))?;
    }
    if let Some(hint) = &result.hint {
        say(hint)?;
    }
    Ok(())
}

/// The corrections about an item that goes.
fn corrections_that_stay(corrections: &[Entry], cited: bool) -> Result<(), Failure> {
    for correction in corrections.iter().filter(|correction| correction.in_force) {
        say(format!("    The correction {} stays: {}", correction.id, correction.title))?;
    }
    if cited && corrections.iter().any(|correction| correction.in_force) {
        say("    A page that does not know a correction stays marked as outdated.")?;
    }
    Ok(())
}

fn delete_command(engine: &Engine, ids: &[String], workspace: Option<&str>, yes: bool) -> Result<(), Failure> {
    let owner = Actor::owner();
    // All names are checked before the first one goes.
    if let Some(name) = workspace {
        let counts = engine.overview(&owner, Some(name))?.counts;
        say(format!(
            "Workspace {name}: {} entries, {} pages, and its sessions and log.",
            counts.entries, counts.pages
        ))?;
    }
    for id in ids {
        if id.starts_with("p_") {
            let detail = engine.page(&owner, id)?;
            let page = detail.page;
            say(format!("Page {id}  {}  {}  {}", page.workspace, page.address, page.title))?;
            corrections_that_stay(&detail.corrections, false)?;
        } else {
            let detail = engine.entry(&owner, id)?;
            say(format!("Entry {id}  {}  {}", detail.entry.workspace, detail.entry.title))?;
            for page in &detail.cited_by {
                say(format!("    The page {} {} cites it, and can still have its text.", page.id, page.address))?;
            }
            corrections_that_stay(&detail.corrections, !detail.cited_by.is_empty())?;
        }
    }
    if !yes {
        return Err(Failure::Usage("nothing was deleted. Add `--yes` to delete this for ever.".into()));
    }
    if let Some(name) = workspace {
        engine.delete_workspace(&owner, name)?;
    }
    for id in ids {
        if id.starts_with("p_") { engine.delete_page(&owner, id)? } else { engine.delete_entry(&owner, id)? }
    }
    say("Deleted.")
}

fn status_command(engine: &Engine, dir: &Path, as_json: bool) -> Result<(), Failure> {
    let owner = Actor::owner();
    let workspaces = engine.workspaces(&owner)?.items;
    let counts = engine.overview(&owner, None)?.counts;
    let version = env!("CARGO_PKG_VERSION");
    if as_json {
        return say(json!({
            "name": "monumentum",
            "version": version,
            "data_dir": dir,
            "counts": counts,
            "workspaces": workspaces,
        }));
    }
    say(format!("Monumentum {version}\nData: {}", dir.display()))?;
    say(format!(
        "Entries: {} ({} in force). Pages: {}. Waiting: {}. Held changes: {}. Open sessions: {}.",
        counts.entries, counts.in_force, counts.pages, counts.waiting, counts.held, counts.sessions_open
    ))?;
    for info in workspaces {
        say(format!(
            "  {}: {} entries, {} pages, {} waiting, {} held",
            info.workspace.name, info.entries, info.pages, info.waiting, info.held
        ))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_key_is_printed_only_to_a_terminal() {
        let addr = "0.0.0.0:4748".parse().unwrap();
        let shown = banner(addr, None, "mm_secret", Path::new("/data"), true);
        assert!(shown.contains("http://127.0.0.1:4748/#key=mm_secret"), "{shown}");
        assert!(shown.contains("not encrypted"));
        let logged = banner(addr, None, "mm_secret", Path::new("/data"), false);
        assert!(!logged.contains("mm_secret") && logged.contains("owner.key"), "{logged}");
        let local = banner("127.0.0.1:1".parse().unwrap(), None, "k", Path::new("/d"), true);
        assert!(!local.contains("encrypted"));
        let public = public_address("https://x.io/m/").unwrap();
        let shown = banner(addr, Some(&public), "k", Path::new("/d"), true);
        assert!(shown.contains("https://x.io/m/#key=k") && !shown.contains("127.0.0.1:4748/#key"), "{shown}");
    }

    #[test]
    fn the_stdio_command_survives_a_shell() {
        let command = stdio_command(Path::new("/opt/My Apps/it's"), Path::new("/tmp/a b"));
        let expected = if cfg!(windows) {
            r#""/opt/My Apps/it's" mcp --data "/tmp/a b""#
        } else {
            r"'/opt/My Apps/it'\''s' mcp --data '/tmp/a b'"
        };
        assert_eq!(command, expected);
        assert_eq!(stdio_command(Path::new("/usr/bin/monumentum"), &default_data_dir()), "/usr/bin/monumentum mcp");
    }

    #[test]
    fn the_command_line_is_well_formed() {
        use clap::CommandFactory;
        Cli::command().debug_assert();
    }
}
