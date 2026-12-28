//! The log. No line of it can contain a secret.

use tracing::Level;
use tracing_subscriber::filter::{EnvFilter, filter_fn};
use tracing_subscriber::layer::{Layer, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;

/// Writes the log to stderr. `RUST_LOG` sets what it shows, within a limit that it cannot change:
/// the libraries log full messages and headers at the detailed levels, and these can contain keys and secrets.
/// `rmcp` also logs them with its warnings, so nothing of it is shown.
///
/// Does nothing if the program already has a log.
pub fn init_logging() {
    let wanted = EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn,monumentum_server=info".into());
    let limit = filter_fn(|meta| {
        let target = meta.target();
        target.starts_with("monumentum") || (!target.starts_with("rmcp") && *meta.level() <= Level::WARN)
    });
    let lines = tracing_subscriber::fmt::layer().with_writer(std::io::stderr).with_target(false);
    let _ = tracing_subscriber::registry().with(lines.with_filter(limit)).with(wanted).try_init();
}
