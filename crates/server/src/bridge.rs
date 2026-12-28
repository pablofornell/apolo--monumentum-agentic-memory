//! `monumentum mcp --server URL`: each message of stdio goes to `/mcp` of a server, and its answer comes back.

use crate::GRACE;
use crate::api::MAX_BODY;
use monumentum_core::{Code, Error};
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue};
use reqwest::{Client, StatusCode, Url};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_util::sync::CancellationToken;

struct Bridge {
    client: Client,
    url: Url,
    key: HeaderValue,
}

/// The address of a server, as the value of the option `option`. The errors never repeat the value: it can have a
/// password.
pub fn server_url(option: &str, value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| format!("{option} needs a URL such as http://192.168.1.10:4748"))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(format!("{option} needs a URL that starts with http:// or https://"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(format!("{option} cannot have a user name or a password in the URL. A key is never part of it."));
    }
    Ok(url)
}

/// The address of MCP. A server without a path means its `/mcp`.
pub fn endpoint(server: &str) -> Result<Url, String> {
    let mut url = server_url("--server", server)?;
    if matches!(url.path(), "" | "/") {
        url.set_path("/mcp");
    }
    Ok(url)
}

/// Runs until the input ends or `stop` is cancelled. The messages go one after the other, so the server gets them
/// in the order of their arrival: a `memory_close` cannot pass the save before it.
pub async fn run(url: Url, key: &str, stop: CancellationToken) -> Result<(), String> {
    let mut key = HeaderValue::from_str(&format!("Bearer {}", key.trim()))
        .map_err(|_| "MONUMENTUM_KEY has characters that a key cannot have")?;
    key.set_sensitive(true);
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(120))
        // The server is in the own network. A proxy of the environment would not reach it.
        .no_proxy()
        .build()
        .map_err(|e| format!("cannot start the HTTP client: {e}"))?;
    let bridge = Bridge { client, url, key };

    let mut input = BufReader::new(tokio::io::stdin());
    let mut line = Vec::new();
    // The version of the protocol that `initialize` agreed on.
    let mut version: Option<String> = None;
    loop {
        line.clear();
        let read = tokio::select! {
            biased;
            () = stop.cancelled() => break,
            read = input.read_until(b'\n', &mut line) => read.map_err(|e| format!("cannot read the input: {e}"))?,
        };
        if read == 0 {
            break;
        }
        if line.trim_ascii().is_empty() {
            continue;
        }
        // Bytes, not text: a line that is not UTF-8 is one bad message, not the end of the input.
        let Ok(message @ Value::Object(_)) = serde_json::from_slice::<Value>(&line) else {
            let error = json!({ "code": -32700, "message": "This line is not a JSON-RPC message." });
            write(&json!({ "jsonrpc": "2.0", "id": null, "error": error })).await;
            continue;
        };
        // A stateless server asks nothing, so there is nothing to answer.
        if message.get("method").and_then(Value::as_str).is_none() {
            continue;
        }
        let initialize = message["method"] == "initialize";
        let exchange = async {
            let answers = bridge.forward(&message, version.as_deref().filter(|_| !initialize)).await;
            for answer in &answers {
                write(answer).await;
            }
            answers
        };
        // The call that runs can have written already: after a signal it has the grace period to give its answer.
        let answers = tokio::select! {
            answers = exchange => answers,
            () = async { stop.cancelled().await; tokio::time::sleep(GRACE).await } => break,
        };
        let agreed = answers.iter().find_map(|answer| answer.pointer("/result/protocolVersion")?.as_str());
        if let (true, Some(agreed)) = (initialize, agreed) {
            version = Some(agreed.to_string());
        }
    }
    Ok(())
}

/// One message on stdout. A client that does not read any more gets nothing, and its input ends soon.
async fn write(answer: &Value) {
    let mut stdout = tokio::io::stdout();
    if stdout.write_all(format!("{answer}\n").as_bytes()).await.is_ok() {
        let _ = stdout.flush().await;
    }
}

impl Bridge {
    /// The messages for the client. None for a notification.
    async fn forward(&self, message: &Value, version: Option<&str>) -> Vec<Value> {
        let id = message.get("id").filter(|id| !id.is_null());
        let answers = self.post(message, version).await;
        let problem = match answers {
            Ok(answers) if id.is_some() => return answers,
            Ok(_) => return Vec::new(),
            Err(problem) => problem,
        };
        eprintln!("monumentum: {}", problem.message);
        id.map(|id| failure(message, id, problem)).into_iter().collect()
    }

    async fn post(&self, message: &Value, version: Option<&str>) -> Result<Vec<Value>, Error> {
        let mut request = self
            .client
            .post(self.url.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .header(CONTENT_TYPE, "application/json")
            .header(AUTHORIZATION, self.key.clone())
            .body(message.to_string());
        // The newest protocol has no `initialize`: each message names its version, and headers repeat it.
        let own = message.pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion").and_then(Value::as_str);
        if let Some(version) = own.or(version) {
            request = request.header("MCP-Protocol-Version", version);
        }
        if own.is_some() {
            let method = message.get("method").and_then(Value::as_str).unwrap_or_default();
            request = request.header("Mcp-Method", method);
            if let Some(name) = message.pointer("/params/name").and_then(Value::as_str) {
                request = request.header("Mcp-Name", name);
            }
        }
        let server = &self.url;
        let response = request.send().await.map_err(|error| {
            if error.is_connect() {
                unavailable(format!(
                    "The Monumentum server at {server} does not answer. Start it with `monumentum serve`, or check \
                     the address."
                ))
            } else {
                lost(server, message)
            }
        })?;
        let status = response.status();
        if status == StatusCode::PAYLOAD_TOO_LARGE {
            return Err(Error::invalid(
                format!("The message is too large for the server: the maximum is {} MiB.", MAX_BODY / (1024 * 1024)),
                "Nothing was saved. Send less text in one call.",
            ));
        }
        let events = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("text/event-stream"));
        let body = response.text().await.map_err(|_| lost(server, message))?;
        if status.as_u16() == 202 || (status.is_success() && body.is_empty()) {
            return Ok(Vec::new());
        }
        let parts: Vec<&str> = if events {
            body.lines().filter_map(|line| line.strip_prefix("data:")).map(str::trim).collect()
        } else {
            vec![body.as_str()]
        };
        let answers: Vec<Value> = parts
            .iter()
            .filter_map(|part| serde_json::from_str::<Value>(part).ok())
            .filter(|answer| answer.get("jsonrpc").is_some())
            .collect();
        if answers.is_empty() {
            return Err(unavailable(format!("{server} answered with the status {status}. Is it a Monumentum server?")));
        }
        Ok(answers)
    }
}

fn unavailable(message: String) -> Error {
    Error::new(Code::Internal, message, "Tell the person. The memory is not available until the server answers.")
}

/// The message went out, so the server can have done what it asks.
fn lost(server: &Url, message: &Value) -> Error {
    let hint = if message.pointer("/params/name").and_then(Value::as_str) == Some("memory_save") {
        "The save can be complete. Repeat it with the same `request_key`; without one, search for it first."
    } else {
        "The call can be complete. Look at the memory before you repeat it; repeat a save with the same `request_key`."
    };
    let problem = format!("The connection to {server} was lost after the message was sent, so no answer came.");
    Error::new(Code::Internal, problem, hint)
}

/// A tool call that fails gives a result that the model can read. All others give a protocol error.
fn failure(message: &Value, id: &Value, error: Error) -> Value {
    if message.get("method").and_then(Value::as_str) == Some("tools/call") {
        let result = json!({ "content": [{ "type": "text", "text": error.body().to_string() }], "isError": true });
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    } else {
        let code = if error.code == Code::Invalid { -32600 } else { -32603 };
        let text = format!("{} {}", error.message, error.hint);
        json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": text } })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_without_a_path_means_its_mcp() {
        assert_eq!(endpoint("http://nas:4748").unwrap().as_str(), "http://nas:4748/mcp");
        assert_eq!(endpoint("http://nas:4748/").unwrap().as_str(), "http://nas:4748/mcp");
        assert_eq!(endpoint("https://x.io/memory/mcp").unwrap().as_str(), "https://x.io/memory/mcp");
        assert!(endpoint("nas:4748").is_err());
        assert!(endpoint("ftp://nas").is_err());
        assert!(endpoint("http://a:b@nas").is_err() && endpoint("http://a@nas").is_err());
    }
}
