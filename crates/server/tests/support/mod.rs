//! Runs the real program: a server on a free port, and `mcp` on stdio.

#![allow(dead_code)]

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tempfile::TempDir;

/// Only the limit of a failure. It is long, because a busy disk can hold the start of a server for many seconds.
pub const WAIT: Duration = Duration::from_secs(60);
pub const VERSION: &str = "2025-11-25";

pub fn program() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_monumentum-server"));
    command.env_remove("MONUMENTUM_DATA").env_remove("MONUMENTUM_KEY").env_remove("RUST_LOG");
    command
}

/// Lines of an output of a child, and all of its text.
fn follow(output: impl Read + Send + 'static) -> (Receiver<String>, Arc<Mutex<String>>) {
    let (sender, lines) = channel();
    let all = Arc::new(Mutex::new(String::new()));
    let copy = all.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            copy.lock().unwrap().push_str(&format!("{line}\n"));
            let _ = sender.send(line);
        }
    });
    (lines, all)
}

pub fn wait(child: &mut Child) -> ExitStatus {
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return status;
        }
        assert!(start.elapsed() < WAIT, "the program does not end");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Windows has no such signals, so the tests that use this are for Unix.
#[cfg(unix)]
pub fn signal(child: &Child, name: &str) {
    let status = Command::new("sh").arg("-c").arg(format!("kill -{name} {}", child.id())).status().unwrap();
    assert!(status.success());
}

pub struct Server {
    pub dir: Arc<TempDir>,
    pub url: String,
    pub owner: String,
    pub child: Child,
    pub stdout: Arc<Mutex<String>>,
    pub stderr: Arc<Mutex<String>>,
    pub http: reqwest::Client,
}

impl Server {
    pub fn start() -> Self {
        Self::start_with(Arc::new(tempfile::tempdir().unwrap()), &[])
    }

    pub fn start_with(dir: Arc<TempDir>, env: &[(&str, &str)]) -> Self {
        Self::launch(dir, env, &[])
    }

    /// A server with more options of `serve`.
    pub fn start_args(args: &[&str]) -> Self {
        Self::launch(Arc::new(tempfile::tempdir().unwrap()), &[], args)
    }

    fn launch(dir: Arc<TempDir>, env: &[(&str, &str)], args: &[&str]) -> Self {
        let mut command = program();
        command.args(["serve", "--bind", "127.0.0.1:0", "--data"]).arg(dir.path()).args(args);
        command.envs(env.iter().copied()).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().unwrap();
        let (lines, stdout) = follow(child.stdout.take().unwrap());
        let (_, stderr) = follow(child.stderr.take().unwrap());
        let first = lines
            .recv_timeout(WAIT)
            .unwrap_or_else(|_| panic!("the server does not start: {}", stderr.lock().unwrap()));
        let url = first.strip_prefix("Monumentum runs at ").expect(&first).trim_end_matches('/').to_string();
        let owner = std::fs::read_to_string(dir.path().join("owner.key")).unwrap().trim().to_string();
        let http = reqwest::Client::builder().no_proxy().timeout(WAIT).build().unwrap();
        Self { dir, url, owner, child, stdout, stderr, http }
    }

    pub fn data(&self) -> &Path {
        self.dir.path()
    }

    pub fn request(&self, method: &str, path: &str, key: Option<&str>) -> reqwest::RequestBuilder {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let request = self.http.request(method, format!("{}{path}", self.url));
        match key {
            Some(key) => request.header("Authorization", format!("Bearer {key}")),
            None => request,
        }
    }

    /// The status and the JSON of an answer.
    pub async fn send(request: reqwest::RequestBuilder) -> (u16, Value) {
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        let value = serde_json::from_str(&text).unwrap_or_else(|_| panic!("status {status}, not JSON: {text}"));
        (status, value)
    }

    pub async fn call(&self, method: &str, path: &str, key: Option<&str>, body: Option<Value>) -> (u16, Value) {
        let mut request = self.request(method, path, key);
        if let Some(body) = body {
            request = request.header("Content-Type", "application/json").body(body.to_string());
        }
        Self::send(request).await
    }

    /// A call of the owner that must succeed.
    pub async fn get(&self, path: &str) -> Value {
        let (status, value) = self.call("GET", path, Some(&self.owner), None).await;
        assert_eq!(status, 200, "GET {path}: {value}");
        value
    }

    pub async fn post(&self, path: &str, body: Value) -> Value {
        let (status, value) = self.call("POST", path, Some(&self.owner), Some(body)).await;
        assert_eq!(status, 200, "POST {path}: {value}");
        value
    }

    /// The secret of a new key.
    pub async fn key(&self, name: &str, kind: &str, role: &str, workspaces: Value) -> String {
        let body = json!({ "name": name, "kind": kind, "role": role, "workspaces": workspaces });
        self.post("/api/keys", body).await["secret"].as_str().unwrap().to_string()
    }

    /// One JSON-RPC request to `/mcp`.
    pub async fn rpc(&self, key: Option<&str>, method: &str, params: Value) -> Value {
        let request = self
            .request("POST", "/mcp", key)
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .header("MCP-Protocol-Version", VERSION)
            .body(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string());
        let (status, value) = Self::send(request).await;
        assert_eq!(status, 200, "{method}: {value}");
        value
    }

    /// The text of a tool, and if it is an error.
    pub async fn tool(&self, key: Option<&str>, name: &str, arguments: Value) -> (bool, String) {
        tool_result(&self.rpc(key, "tools/call", json!({ "name": name, "arguments": arguments })).await)
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn tool_result(answer: &Value) -> (bool, String) {
    let result = &answer["result"];
    let content = result["content"].as_array().unwrap_or_else(|| panic!("no result: {answer}"));
    assert_eq!(content.len(), 1, "{answer}");
    assert!(result.get("structuredContent").is_none(), "{answer}");
    (result["isError"] == json!(true), content[0]["text"].as_str().unwrap().to_string())
}

pub fn error_code(text: &str) -> String {
    let value: Value = serde_json::from_str(text).unwrap_or_else(|_| panic!("not an error: {text}"));
    let error = &value["error"];
    assert!(error["message"].is_string() && error["hint"].is_string(), "{text}");
    error["code"].as_str().unwrap().to_string()
}

/// `session: s_…` is the first line of a context.
pub fn session_of(context: &str) -> String {
    let first = context.lines().next().unwrap();
    first.strip_prefix("session: ").expect(context).to_string()
}

pub fn tool_names(answer: &Value) -> Vec<String> {
    let tools = answer["result"]["tools"].as_array().unwrap_or_else(|| panic!("no tools: {answer}"));
    tools.iter().map(|tool| tool["name"].as_str().unwrap().to_string()).collect()
}

/// `monumentum-server mcp` with its pipes.
pub struct Mcp {
    pub child: Child,
    input: Option<ChildStdin>,
    lines: Receiver<String>,
    pub stdout: Arc<Mutex<String>>,
    pub stderr: Arc<Mutex<String>>,
    next: i64,
}

impl Mcp {
    pub fn spawn(args: &[&str], env: &[(&str, &str)]) -> Self {
        let mut command = program();
        command.arg("mcp").args(args).envs(env.iter().copied());
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().unwrap();
        let (lines, stdout) = follow(child.stdout.take().unwrap());
        let (_, stderr) = follow(child.stderr.take().unwrap());
        Self { input: child.stdin.take(), child, lines, stdout, stderr, next: 0 }
    }

    pub fn local(dir: &Path, args: &[&str]) -> Self {
        let dir = dir.to_str().unwrap().to_string();
        let mut all = vec!["--data", dir.as_str()];
        all.extend_from_slice(args);
        Self::spawn(&all, &[])
    }

    pub fn write(&mut self, line: &str) {
        self.write_bytes(line.as_bytes());
    }

    /// One line, which does not have to be text.
    pub fn write_bytes(&mut self, line: &[u8]) {
        let input = self.input.as_mut().unwrap();
        input.write_all(line).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
    }

    /// A request without a wait for its answer. Gives its id.
    pub fn send(&mut self, method: &str, params: Value) -> i64 {
        self.next += 1;
        self.write(&json!({ "jsonrpc": "2.0", "id": self.next, "method": method, "params": params }).to_string());
        self.next
    }

    /// Closes the input, and leaves the answers to read.
    pub fn close_input(&mut self) {
        self.input = None;
    }

    pub fn read(&self) -> Value {
        let line =
            self.lines.recv_timeout(WAIT).unwrap_or_else(|_| panic!("no answer: {}", self.stderr.lock().unwrap()));
        serde_json::from_str(&line).unwrap_or_else(|_| panic!("stdout has a line that is not a message: {line}"))
    }

    pub fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.send(method, params);
        let answer = self.read();
        assert_eq!(answer["id"], json!(id), "{answer}");
        answer
    }

    pub fn initialize(&mut self, client: &str) -> Value {
        let params =
            json!({ "protocolVersion": VERSION, "capabilities": {}, "clientInfo": { "name": client, "version": "1" } });
        let answer = self.request("initialize", params);
        self.write(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string());
        answer
    }

    pub fn tool(&mut self, name: &str, arguments: Value) -> (bool, String) {
        tool_result(&self.request("tools/call", json!({ "name": name, "arguments": arguments })))
    }

    pub fn tool_names(&mut self) -> Vec<String> {
        tool_names(&self.request("tools/list", json!({})))
    }

    /// Closes the input, as a client that ends.
    pub fn end(mut self) -> ExitStatus {
        self.input = None;
        wait(&mut self.child)
    }
}

impl Drop for Mcp {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// All files of a folder, as bytes.
pub fn files(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            found.extend(files(&path));
        } else {
            found.push((path.clone(), std::fs::read(path).unwrap()));
        }
    }
    found
}

/// Holds the write lock of the memory, so that a call that writes stays in progress.
pub struct WriteLock(rusqlite::Connection);

impl WriteLock {
    pub fn take(data: &Path) -> Self {
        let connection = rusqlite::Connection::open(data.join("memory.db")).unwrap();
        connection.busy_timeout(WAIT).unwrap();
        connection.execute_batch("BEGIN IMMEDIATE").unwrap();
        Self(connection)
    }

    pub fn release(self) {
        self.0.execute_batch("COMMIT").unwrap();
    }
}

/// A server that answers each request of a client with what `answer` gives. `None` closes the connection
/// without an answer. Gives its address.
pub fn fake_server(answer: impl Fn(Value) -> Option<(u16, String)> + Send + Sync + 'static) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let answer = Arc::new(answer);
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            let Ok(mut connection) = connection else { break };
            let answer = answer.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(connection.try_clone().unwrap());
                loop {
                    let mut length = 0;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 {
                            return;
                        }
                        if line == "\r\n" {
                            break;
                        }
                        if let Some((name, value)) = line.split_once(':')
                            && name.eq_ignore_ascii_case("content-length")
                        {
                            length = value.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; length];
                    reader.read_exact(&mut body).unwrap();
                    let Some((status, body)) = answer(serde_json::from_slice(&body).unwrap()) else { return };
                    let head = format!(
                        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
                        body.len()
                    );
                    if connection.write_all(format!("{head}{body}").as_bytes()).is_err() {
                        return;
                    }
                }
            });
        }
    });
    url
}
