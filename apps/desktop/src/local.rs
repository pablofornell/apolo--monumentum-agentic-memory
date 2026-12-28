//! The server of the local memory, inside the window process. The window always has its own one, and it talks to
//! no other: an other program on the usual port gets nothing from it, above all not the key. Other processes on the
//! same memory, such as `monumentum serve`, are no problem: they share the database, and the events come from it.

use monumentum_server::{ServeOptions, open, serve};
use serde::Serialize;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

/// The longest wait for the server to end. It gives its open connections 3 seconds.
const STOP: Duration = Duration::from_secs(5);

/// What the interface connects to: `Endpoint` of `ui/src/api/client.ts`.
#[derive(Clone, Serialize)]
pub struct Endpoint {
    /// Without a slash at the end.
    pub base: String,
    /// The key of the owner. Never write it in a log.
    pub key: String,
}

/// The running server of the window.
pub struct Local {
    pub endpoint: Endpoint,
    stop: CancellationToken,
    task: Mutex<Option<JoinHandle<io::Result<()>>>>,
}

impl Local {
    /// Opens the memory in `data_dir` and serves it on `bind`, or on a free port if `bind` is taken.
    /// `binary` is the program that has the command `mcp`.
    pub async fn start(data_dir: PathBuf, bind: SocketAddr, binary: PathBuf) -> Result<Self, String> {
        let dir = data_dir.clone();
        let (engine, key) = tokio::task::spawn_blocking(move || {
            let engine = open(&dir)?;
            let key = engine.owner_key()?;
            monumentum_server::monumentum_core::Result::Ok((engine, key))
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Cannot open the memory in {}: {e}", data_dir.display()))?;

        let listener = match TcpListener::bind(bind).await {
            Ok(listener) => listener,
            Err(_) => {
                let free = SocketAddr::new(bind.ip(), 0);
                TcpListener::bind(free).await.map_err(|e| format!("Cannot listen on {}: {e}", bind.ip()))?
            }
        };
        let addr = listener.local_addr().map_err(|e| e.to_string())?;
        let mut options = ServeOptions::new(data_dir);
        options.binary = binary;
        let stop = CancellationToken::new();
        let task = tokio::spawn(serve(engine, listener, options, stop.clone().cancelled_owned()));
        eprintln!("monumentum: the server of the window is on {addr}");
        let endpoint = Endpoint { base: format!("http://{addr}"), key };
        Ok(Self { endpoint, stop, task: Mutex::new(Some(task)) })
    }

    /// Ends the server and waits for it. A second call does nothing.
    pub async fn stop(&self) {
        self.stop.cancel();
        let Some(task) = self.task.lock().await.take() else {
            return;
        };
        match tokio::time::timeout(STOP, task).await {
            Ok(Ok(Ok(()))) => eprintln!("monumentum: the server stopped"),
            Ok(Ok(Err(e))) => eprintln!("monumentum: the server ended with an error: {e}"),
            Ok(Err(e)) => eprintln!("monumentum: the server failed: {e}"),
            Err(_) => eprintln!("monumentum: the server did not stop in time"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpStream;

    const ANY: &str = "127.0.0.1:0";

    fn addr(local: &Local) -> SocketAddr {
        local.endpoint.base.strip_prefix("http://").unwrap().parse().unwrap()
    }

    async fn start(dir: &std::path::Path, bind: SocketAddr) -> Local {
        Local::start(dir.to_path_buf(), bind, "monumentum".into()).await.unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_free_port_gets_the_server_and_it_stops() {
        let dir = tempfile::tempdir().unwrap();
        let local = start(dir.path(), ANY.parse().unwrap()).await;
        assert!(TcpStream::connect(addr(&local)).await.is_ok());
        local.stop().await;
        local.stop().await;
        assert!(TcpStream::connect(addr(&local)).await.is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_taken_port_gives_a_free_one_and_gets_no_request() {
        let dir = tempfile::tempdir().unwrap();
        let other = TcpListener::bind(ANY).await.unwrap();
        let taken = other.local_addr().unwrap();
        let local = start(dir.path(), taken).await;
        assert_ne!(addr(&local), taken);
        let asked = tokio::time::timeout(Duration::from_millis(200), other.accept()).await;
        assert!(asked.is_err(), "the window must not talk to the other program");
        local.stop().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_server_of_the_same_memory_does_not_replace_the_own_one() {
        let dir = tempfile::tempdir().unwrap();
        let first = start(dir.path(), ANY.parse().unwrap()).await;
        let second = start(dir.path(), addr(&first)).await;
        assert_ne!(addr(&second), addr(&first));
        assert_eq!(second.endpoint.key, first.endpoint.key);
        first.stop().await;
        assert!(TcpStream::connect(addr(&second)).await.is_ok());
        second.stop().await;
    }
}
