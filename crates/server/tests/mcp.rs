//! MCP over HTTP, over stdio and through the bridge, against the real program.

mod support;

use serde_json::{Value, json};
use std::sync::Arc;
use support::*;

const READER: &[&str] = &["memory_open", "memory_search", "memory_read", "memory_close"];
const CONTRIBUTOR: &[&str] = &["memory_open", "memory_search", "memory_read", "memory_save", "memory_close"];
const CURATOR: &[&str] =
    &["memory_open", "memory_search", "memory_read", "memory_save", "memory_upkeep", "memory_change", "memory_close"];

/// Open, save, search, read, close, with one tool function for each transport.
macro_rules! full_flow {
    ($tool:expr) => {{
        let (error, context) = $tool("memory_open", json!({ "workspace": "flow", "task": "Choose a database" }));
        assert!(!error, "{context}");
        assert!(context.contains("workspace: flow (new"), "{context}");
        let session = session_of(&context);
        let save = json!({ "session": session, "type": "decision", "title": "Use SQLite",
                           "content": "One file, no other service.", "topic": "database" });
        let (error, receipt) = $tool("memory_save", save);
        assert!(!error, "{receipt}");
        let receipt: Value = serde_json::from_str(&receipt).unwrap();
        assert_eq!(receipt["outcome"], "created");
        let id = receipt["id"].as_str().unwrap().to_string();
        let (error, found) = $tool("memory_search", json!({ "session": session, "query": "sqlite" }));
        assert!(!error && found.contains(&id), "{found}");
        let (error, text) = $tool("memory_read", json!({ "session": session, "items": [id] }));
        assert!(!error && text.contains("One file, no other service."), "{text}");
        let close = json!({ "session": session, "summary": "Chose SQLite.", "used": [id] });
        let (error, closed) = $tool("memory_close", close);
        assert!(!error, "{closed}");
        assert!(serde_json::from_str::<Value>(&closed).unwrap()["summary"].is_string(), "{closed}");
        let (error, late) = $tool("memory_search", json!({ "session": session, "query": "sqlite" }));
        assert_eq!((error, error_code(&late).as_str()), (true, "wrong_state"));
        id
    }};
}

#[tokio::test(flavor = "multi_thread")]
async fn http_full_flow_without_sessions_of_the_transport() {
    let server = Server::start();
    let key = server.key("claude", "agent", "curator", Value::Null).await;
    let params =
        json!({ "protocolVersion": VERSION, "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } });
    let response = server
        .request("POST", "/mcp", Some(&key))
        .header("Accept", "application/json, text/event-stream")
        .header("Content-Type", "application/json")
        .body(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": params }).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 200);
    assert!(response.headers().get("mcp-session-id").is_none());
    let init: Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "monumentum");
    assert!(init["result"]["instructions"].as_str().unwrap().contains("Start with `memory_open`"));
    assert!(init["result"]["capabilities"]["tools"].is_object());
    assert!(init["result"]["capabilities"]["prompts"].is_object());

    let runtime = tokio::runtime::Handle::current();
    let id = tokio::task::block_in_place(|| {
        full_flow!(|name, arguments| runtime.block_on(server.tool(Some(&key), name, arguments)))
    });
    let entry = server.get(&format!("/api/entries/{id}")).await;
    // Through MCP the caller is an agent, with the name of its key.
    assert_eq!((&entry["author"], &entry["author_kind"]), (&json!("claude"), &json!("agent")));
    assert_eq!(entry["used_count"], 0, "an item that the session wrote does not count");

    // A key of a person is an agent here.
    let owner = server.owner.clone();
    let (_, context) = server.tool(Some(&owner), "memory_open", json!({ "workspace": "flow" })).await;
    let save = json!({ "session": session_of(&context), "type": "note", "title": "n", "content": "by the owner" });
    let (_, receipt) = server.tool(Some(&owner), "memory_save", save).await;
    let id = serde_json::from_str::<Value>(&receipt).unwrap()["id"].as_str().unwrap().to_string();
    assert_eq!(server.get(&format!("/api/entries/{id}")).await["author_kind"], "agent");
}

#[tokio::test]
async fn http_tools_by_role_and_bad_keys() {
    let server = Server::start();
    for (role, expected) in [("reader", READER), ("contributor", CONTRIBUTOR), ("curator", CURATOR)] {
        let key = server.key(role, "agent", role, Value::Null).await;
        let listed = server.rpc(Some(&key), "tools/list", json!({})).await;
        assert_eq!(tool_names(&listed), expected, "{role}");
        for tool in listed["result"]["tools"].as_array().unwrap() {
            assert!(tool["description"].as_str().unwrap().len() > 40, "{tool}");
            assert_eq!(tool["inputSchema"]["type"], "object", "{tool}");
            assert!(tool["annotations"]["readOnlyHint"].is_boolean(), "{tool}");
            assert!(tool.get("outputSchema").is_none());
            assert!(!tool.to_string().contains("\"format\""), "{tool}");
        }
    }
    let reader = server.key("r2", "agent", "reader", Value::Null).await;
    server.post("/api/workspaces", json!({ "name": "w", "purpose": "" })).await;
    let (error, context) = server.tool(Some(&reader), "memory_open", json!({ "workspace": "w" })).await;
    assert!(!error, "{context}");
    let save = json!({ "session": session_of(&context), "type": "note", "title": "t", "content": "c" });
    let (error, text) = server.tool(Some(&reader), "memory_save", save).await;
    assert_eq!((error, error_code(&text).as_str()), (true, "forbidden"));
    let (error, text) = server.tool(Some(&reader), "memory_open", json!({ "workspace": "w", "nope": 1 })).await;
    assert_eq!((error, error_code(&text).as_str()), (true, "invalid"));
    let (error, text) = server.tool(Some(&reader), "memory_forget", json!({})).await;
    assert_eq!((error, error_code(&text).as_str()), (true, "not_found"));

    // No 401: a client would start OAuth. All tools are listed, and each tells what is wrong.
    for key in [None, Some("mm_wrong")] {
        let listed = server.rpc(key, "tools/list", json!({})).await;
        assert_eq!(tool_names(&listed), CURATOR);
        for name in CURATOR {
            let (error, text) = server.tool(key, name, json!({})).await;
            assert_eq!((error, error_code(&text).as_str()), (true, "unauthorized"), "{name}");
        }
    }
}

#[tokio::test]
async fn http_refuses_browsers_but_not_the_network() {
    let server = Server::start();
    let request = |method: &str| {
        server
            .request(method, "/mcp", Some(&server.owner))
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .body(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }).to_string())
    };
    for origin in ["http://evil.example", "null", server.url.as_str()] {
        for method in ["POST", "GET", "OPTIONS"] {
            let (status, value) = Server::send(request(method).header("Origin", origin)).await;
            assert_eq!((status, &value["error"]["code"]), (403, &json!("forbidden")), "{method} {origin}");
        }
    }
    // Another device uses its own name for this machine.
    let (status, value) = Server::send(request("POST").header("Host", "nas.local:4748")).await;
    assert_eq!(status, 200, "{value}");
    // There is no stream to open and no session to end.
    for method in ["GET", "DELETE"] {
        assert_eq!(request(method).send().await.unwrap().status(), 405, "{method}");
    }
}

#[tokio::test]
async fn prompts_compile_and_sleep() {
    let server = Server::start();
    let listed = server.rpc(Some(&server.owner), "prompts/list", json!({})).await;
    let prompts = listed["result"]["prompts"].as_array().unwrap();
    let names: Vec<_> = prompts.iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["compile", "sleep"]);
    assert_eq!(prompts[0]["arguments"][0]["name"], "workspace");
    assert_eq!(prompts[0]["arguments"][0]["required"], true);
    for name in names {
        let params = json!({ "name": name, "arguments": { "workspace": "My App" } });
        let got = server.rpc(Some(&server.owner), "prompts/get", params).await;
        let text = got["result"]["messages"][0]["content"]["text"].as_str().unwrap();
        assert!(text.contains("`my-app`") && text.contains("memory_upkeep"), "{text}");
    }
}

#[test]
fn stdio_full_flow_and_the_name_of_the_client() {
    let dir = tempfile::tempdir().unwrap();
    let mut mcp = Mcp::local(dir.path(), &[]);
    let init = mcp.initialize("claude-code");
    assert_eq!(init["result"]["serverInfo"]["name"], "monumentum");
    assert_eq!(mcp.tool_names(), CURATOR);
    let id = full_flow!(|name, arguments| mcp.tool(name, arguments));
    let engine = monumentum_server::open(dir.path()).unwrap();
    let owner = monumentum_core::model::Actor::owner();
    let entry = engine.entry(&owner, &id).unwrap().entry;
    assert_eq!((entry.author.as_str(), entry.author_kind.as_str()), ("claude-code", "agent"));
    assert!(mcp.end().success());
}

#[test]
fn stdio_options_limit_the_agent() {
    let dir = tempfile::tempdir().unwrap();
    let mut mcp = Mcp::local(dir.path(), &["--name", "nightly", "--role", "reader", "--workspace", "Only This"]);
    mcp.initialize("claude-code");
    assert_eq!(mcp.tool_names(), READER);
    let (error, text) = mcp.tool("memory_open", json!({ "workspace": "other" }));
    assert_eq!((error, error_code(&text).as_str()), (true, "forbidden"), "{text}");
    drop(mcp);

    let mut mcp = Mcp::local(dir.path(), &["--name", "nightly", "--role", "contributor"]);
    mcp.initialize("claude-code");
    assert_eq!(mcp.tool_names(), CONTRIBUTOR);
    let (_, context) = mcp.tool("memory_open", json!({ "workspace": "w" }));
    let save = json!({ "session": session_of(&context), "type": "note", "title": "t", "content": "c" });
    let (error, receipt) = mcp.tool("memory_save", save);
    assert!(!error, "{receipt}");
    let engine = monumentum_server::open(dir.path()).unwrap();
    let owner = monumentum_core::model::Actor::owner();
    let entries = engine.entries(&owner, Default::default()).unwrap();
    assert_eq!(entries.items[0].author, "nightly");
    assert!(mcp.end().success());
}

/// The newest protocol has no `initialize`: each request says who the client is.
fn inline(client: &str) -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { "name": client, "version": "1" },
        "io.modelcontextprotocol/clientCapabilities": {},
    })
}

fn newest_protocol(mcp: &mut Mcp) {
    let listed = mcp.request("tools/list", json!({ "_meta": inline("new-client") }));
    assert_eq!(tool_names(&listed), CURATOR);
    let arguments = json!({ "workspace": "new", "task": "t" });
    let params = json!({ "name": "memory_open", "arguments": arguments, "_meta": inline("new-client") });
    let (error, context) = tool_result(&mcp.request("tools/call", params));
    assert!(!error, "{context}");
}

#[test]
fn stdio_speaks_the_newest_protocol() {
    let dir = tempfile::tempdir().unwrap();
    let mut mcp = Mcp::local(dir.path(), &[]);
    newest_protocol(&mut mcp);
    assert!(mcp.end().success());
}

#[test]
fn two_stdio_processes_use_one_memory_at_the_same_time() {
    let dir = Arc::new(tempfile::tempdir().unwrap());
    let agents: Vec<_> = ["one", "two"]
        .into_iter()
        .map(|name| {
            let dir = dir.clone();
            std::thread::spawn(move || {
                let mut mcp = Mcp::local(dir.path(), &["--name", name]);
                mcp.initialize("x");
                let (error, context) = mcp.tool("memory_open", json!({ "workspace": "both" }));
                assert!(!error, "{context}");
                let session = session_of(&context);
                for number in 0..25 {
                    let save = json!({ "session": session, "type": "fact", "title": format!("{name} {number}"),
                                       "content": format!("{name} wrote {number} here."), "topic": format!("{name}-{number}") });
                    let (error, receipt) = mcp.tool("memory_save", save);
                    assert!(!error, "{receipt}");
                }
                let (error, closed) = mcp.tool("memory_close", json!({ "session": session, "summary": name }));
                assert!(!error, "{closed}");
                assert!(mcp.end().success());
            })
        })
        .collect();
    for agent in agents {
        agent.join().unwrap();
    }
    let engine = monumentum_server::open(dir.path()).unwrap();
    let entries = engine.entries(&monumentum_core::model::Actor::owner(), Default::default()).unwrap();
    assert_eq!(entries.total, 52);
}

#[tokio::test]
async fn bridge_forwards_to_the_server() {
    let server = Server::start();
    let key = server.key("remote", "agent", "curator", Value::Null).await;
    let url = server.url.clone();
    let id = tokio::task::spawn_blocking(move || {
        let mut mcp = Mcp::spawn(&["--server", &url], &[("MONUMENTUM_KEY", &key)]);
        let init = mcp.initialize("laptop");
        assert!(init["result"]["instructions"].is_string());
        assert_eq!(mcp.tool_names(), CURATOR);
        let id = full_flow!(|name, arguments| mcp.tool(name, arguments));
        let listed = mcp.request("prompts/list", json!({}));
        assert_eq!(listed["result"]["prompts"].as_array().unwrap().len(), 2);
        newest_protocol(&mut mcp);
        assert!(mcp.end().success());
        id
    })
    .await
    .unwrap();
    assert_eq!(server.get(&format!("/api/entries/{id}")).await["author"], "remote");
}

#[test]
fn bridge_tells_that_the_server_is_not_there_or_the_key_is_wrong() {
    // A port that was free a moment ago.
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let url = format!("http://127.0.0.1:{port}");
    let mut mcp = Mcp::spawn(&["--server", &url], &[("MONUMENTUM_KEY", "mm_x")]);
    let answer = mcp.request(
        "initialize",
        json!({ "protocolVersion": VERSION, "capabilities": {},
                                                    "clientInfo": { "name": "x", "version": "1" } }),
    );
    let message = answer["error"]["message"].as_str().unwrap();
    assert!(message.contains("does not answer") && message.contains("monumentum serve"), "{message}");
    let (error, text) = mcp.tool("memory_open", json!({ "workspace": "w" }));
    assert_eq!((error, error_code(&text).as_str()), (true, "internal"));
    assert!(text.contains("does not answer"), "{text}");
    mcp.write("not json");
    assert_eq!(mcp.read()["error"]["code"], -32700);
    assert!(mcp.stderr.lock().unwrap().contains("does not answer"));
    assert!(mcp.end().success());

    let server = Server::start();
    let mut mcp = Mcp::spawn(&["--server", &server.url], &[("MONUMENTUM_KEY", "mm_wrong")]);
    mcp.initialize("x");
    let (error, text) = mcp.tool("memory_open", json!({ "workspace": "w" }));
    assert_eq!((error, error_code(&text).as_str()), (true, "unauthorized"));
    assert!(mcp.end().success());
}

#[tokio::test]
async fn secrets_are_not_in_the_log_or_in_the_files() {
    let dir = Arc::new(tempfile::tempdir().unwrap());
    let server = Server::start_with(dir.clone(), &[("RUST_LOG", "trace")]);
    let key = server.key("bot", "agent", "curator", Value::Null).await;
    // Each word is in one place only, so a failure tells which way it leaked.
    let secrets: Vec<String> = (0..8).map(|n| format!("ghp_{}{n}", "Zq9Xw8Ce7Rv6Tb5Ny4Um3Ik2Ol1Pa0Sd")).collect();
    let owner = server.owner.clone();
    server.post("/api/workspaces", json!({ "name": "w", "purpose": "" })).await;
    let entry = json!({ "workspace": "w", "type": "note", "title": format!("t {}", secrets[0]),
                        "content": format!("password={}", secrets[1]), "request_key": secrets[2] });
    server.post("/api/entries", entry).await;
    server.get(&format!("/api/search?q={}", secrets[3])).await;
    server.call("GET", &format!("/api/entries/{}", secrets[4]), Some(&owner), None).await;
    server.call("POST", "/api/entries", Some(&owner), Some(json!({ "workspace": secrets[5] }))).await;

    let (_, context) = server
        .tool(Some(&key), "memory_open", json!({ "workspace": "w", "task": format!("use {}", secrets[6]) }))
        .await;
    let save = json!({ "session": session_of(&context), "type": "note", "title": "key", "content": secrets[7] });
    let (error, receipt) = server.tool(Some(&key), "memory_save", save).await;
    assert!(!error && receipt.contains("\"redacted\":1"), "{receipt}");
    server.tool(Some(&key), "memory_save", json!({ "session": secrets[7], "type": secrets[7] })).await;

    // The same through stdio, also at the most detailed level.
    let data = dir.path().to_str().unwrap().to_string();
    let extra = secrets[0].clone();
    let stdio_log = tokio::task::spawn_blocking(move || {
        let mut mcp = Mcp::spawn(&["--data", &data], &[("RUST_LOG", "trace,rmcp=trace,rmcp::service=trace")]);
        mcp.initialize(&format!("client {extra}"));
        let (_, context) = mcp.tool("memory_open", json!({ "workspace": "w", "task": extra }));
        let save = json!({ "session": session_of(&context), "type": "note", "title": "s", "content": extra });
        mcp.tool("memory_save", save);
        let log = mcp.stderr.clone();
        let out = mcp.stdout.clone();
        assert!(mcp.end().success());
        std::thread::sleep(std::time::Duration::from_millis(100));
        let text = format!("{}{}", log.lock().unwrap(), out.lock().unwrap());
        text
    })
    .await
    .unwrap();

    std::thread::sleep(std::time::Duration::from_millis(300));
    let log = format!("{}{}{stdio_log}", server.stderr.lock().unwrap(), server.stdout.lock().unwrap());
    // The log works at all: the filter did not remove everything.
    assert!(log.contains("/api/entries"), "{log}");
    for (number, secret) in secrets.iter().enumerate() {
        assert!(!log.contains(secret), "secret {number} is in the log:\n{log}");
        for (path, bytes) in files(dir.path()) {
            let found = bytes.windows(secret.len()).any(|window| window == secret.as_bytes());
            assert!(!found, "secret {number} is in {}", path.display());
        }
    }
    for actor_key in [&key, &owner] {
        assert!(!log.contains(actor_key.as_str()), "a key is in the log:\n{log}");
    }
}

/// How long a test lets a call wait for the lock, before and after the signal.
#[cfg(unix)]
const WHILE: std::time::Duration = std::time::Duration::from_millis(500);

fn save_call(session: &str, title: &str) -> Value {
    let arguments = json!({ "session": session, "type": "fact", "title": title, "content": format!("About {title}.") });
    json!({ "name": "memory_save", "arguments": arguments })
}

#[cfg(unix)]
#[tokio::test]
async fn an_http_call_in_progress_ends_before_the_server_does() {
    let mut server = Server::start();
    let key = server.key("bot", "agent", "curator", Value::Null).await;
    let (_, context) = server.tool(Some(&key), "memory_open", json!({ "workspace": "w" })).await;
    let lock = WriteLock::take(server.data());
    let call = server.rpc(Some(&key), "tools/call", save_call(&session_of(&context), "late"));
    let stop = async {
        tokio::time::sleep(WHILE).await;
        signal(&server.child, "TERM");
        tokio::time::sleep(WHILE).await;
        lock.release();
    };
    let (answer, ()) = tokio::join!(call, stop);
    let (error, text) = tool_result(&answer);
    assert!(!error, "{text}");
    assert!(wait(&mut server.child).success());
}

/// A call that waits, a signal, and then the answer must still come.
#[cfg(unix)]
fn call_and_signal(mut mcp: Mcp, data: &std::path::Path) {
    mcp.initialize("x");
    let (_, context) = mcp.tool("memory_open", json!({ "workspace": "w" }));
    let lock = WriteLock::take(data);
    let id = mcp.send("tools/call", save_call(&session_of(&context), "late"));
    std::thread::sleep(WHILE);
    signal(&mcp.child, "TERM");
    std::thread::sleep(WHILE);
    lock.release();
    let answer = mcp.read();
    assert_eq!(answer["id"], json!(id));
    let (error, text) = tool_result(&answer);
    assert!(!error, "{text}");
    assert!(wait(&mut mcp.child).success());
}

#[cfg(unix)]
#[test]
fn a_stdio_call_in_progress_ends_after_a_signal() {
    let dir = tempfile::tempdir().unwrap();
    call_and_signal(Mcp::local(dir.path(), &[]), dir.path());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_bridge_call_in_progress_ends_after_a_signal() {
    let server = Server::start();
    let key = server.key("remote", "agent", "curator", Value::Null).await;
    let mcp = Mcp::spawn(&["--server", &server.url], &[("MONUMENTUM_KEY", &key)]);
    let data = server.data().to_path_buf();
    tokio::task::spawn_blocking(move || call_and_signal(mcp, &data)).await.unwrap();
}

/// Many calls without a wait, then the end of the input: each call gets its answer. Gives the ids of the
/// answers in the order of their arrival, and the ids that were sent.
fn many_calls_then_eof(mut mcp: Mcp) -> (Vec<i64>, Vec<i64>) {
    mcp.initialize("x");
    let (_, context) = mcp.tool("memory_open", json!({ "workspace": "w" }));
    let session = session_of(&context);
    let sent: Vec<i64> = (0..20).map(|n| mcp.send("tools/call", save_call(&session, &format!("n{n}")))).collect();
    mcp.close_input();
    let answered = sent
        .iter()
        .map(|_| {
            let answer = mcp.read();
            let (error, text) = tool_result(&answer);
            assert!(!error, "{text}");
            answer["id"].as_i64().unwrap()
        })
        .collect();
    assert!(wait(&mut mcp.child).success());
    (answered, sent)
}

#[test]
fn stdio_answers_all_parallel_calls_before_it_ends() {
    let dir = tempfile::tempdir().unwrap();
    let (mut answered, sent) = many_calls_then_eof(Mcp::local(dir.path(), &[]));
    answered.sort_unstable();
    assert_eq!(answered, sent);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_bridge_answers_all_calls_in_their_order_before_it_ends() {
    let server = Server::start();
    let key = server.key("remote", "agent", "curator", Value::Null).await;
    let mcp = Mcp::spawn(&["--server", &server.url], &[("MONUMENTUM_KEY", &key)]);
    let (answered, sent) = tokio::task::spawn_blocking(move || many_calls_then_eof(mcp)).await.unwrap();
    assert_eq!(answered, sent);
}

fn pong(message: &Value) -> Option<(u16, String)> {
    Some((200, json!({ "jsonrpc": "2.0", "id": message["id"], "result": {} }).to_string()))
}

fn bridge_to(url: &str) -> Mcp {
    Mcp::spawn(&["--server", url], &[("MONUMENTUM_KEY", "mm_x")])
}

#[test]
fn the_bridge_forwards_messages_in_the_order_of_their_arrival() {
    let log = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = log.clone();
    let url = fake_server(move |message| {
        let id = message["id"].clone();
        seen.lock().unwrap().push(format!("start {id}"));
        if id == 1 {
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        seen.lock().unwrap().push(format!("end {id}"));
        pong(&message)
    });
    let mut mcp = bridge_to(&url);
    mcp.send("ping", json!({}));
    mcp.send("ping", json!({}));
    assert_eq!((mcp.read()["id"].clone(), mcp.read()["id"].clone()), (json!(1), json!(2)));
    assert_eq!(*log.lock().unwrap(), ["start 1", "end 1", "start 2", "end 2"]);
    assert!(mcp.end().success());
}

#[test]
fn a_line_that_is_not_text_does_not_end_the_bridge() {
    let mut mcp = bridge_to(&fake_server(|message| pong(&message)));
    mcp.write_bytes(b"\xff\xfe not text");
    assert_eq!(mcp.read()["error"]["code"], -32700);
    assert!(mcp.request("ping", json!({}))["result"].is_object());
    assert!(mcp.end().success());
}

#[test]
fn a_lost_answer_says_that_the_save_can_be_complete() {
    let url = fake_server(|message| if message["method"] == "tools/call" { None } else { pong(&message) });
    let mut mcp = bridge_to(&url);
    let (error, text) = mcp.tool("memory_save", json!({ "session": "s_x" }));
    assert_eq!((error, error_code(&text).as_str()), (true, "internal"));
    assert!(text.contains("can be complete") && text.contains("request_key"), "{text}");
    assert!(!text.contains("does not answer"), "{text}");
    assert!(mcp.end().success());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_that_is_too_large_says_the_largest_size() {
    let server = Server::start();
    let key = server.key("remote", "agent", "curator", Value::Null).await;
    let mut mcp = Mcp::spawn(&["--server", &server.url], &[("MONUMENTUM_KEY", &key)]);
    tokio::task::spawn_blocking(move || {
        mcp.initialize("x");
        let (error, text) = mcp.tool("memory_save", json!({ "content": "x".repeat(4 * 1024 * 1024 + 10) }));
        assert_eq!((error, error_code(&text).as_str()), (true, "invalid"), "{text}");
        assert!(text.contains("4 MiB"), "{text}");
        assert!(mcp.end().success());
    })
    .await
    .unwrap();
}

#[test]
fn save_and_close_tell_to_wait_for_the_other_answers() {
    let dir = tempfile::tempdir().unwrap();
    let mut mcp = Mcp::local(dir.path(), &[]);
    mcp.initialize("x");
    let listed = mcp.request("tools/list", json!({}));
    let description = |name: &str| {
        let tools = listed["result"]["tools"].as_array().unwrap();
        tools.iter().find(|tool| tool["name"] == name).unwrap()["description"].as_str().unwrap().to_string()
    };
    assert!(description("memory_close").contains("Wait for the answers of your other calls"));
    assert!(description("memory_save").contains("before you call `memory_close`"));
}
