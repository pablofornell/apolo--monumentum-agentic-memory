//! The HTTP API, the live events and the web interface, against the real program.

mod support;

use futures_util::StreamExt;
use monumentum_core::model::{Actor, EntryType, NewEntry};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use support::*;

const ROUTES: &[(&str, &str)] = &[
    ("GET", "/api/status"),
    ("GET", "/api/workspaces"),
    ("POST", "/api/workspaces"),
    ("PATCH", "/api/workspaces/shared"),
    ("DELETE", "/api/workspaces/nowhere"),
    ("GET", "/api/overview"),
    ("GET", "/api/graph"),
    ("GET", "/api/entries"),
    ("POST", "/api/entries"),
    ("GET", "/api/entries/e_0000000000"),
    ("PATCH", "/api/entries/e_0000000000"),
    ("DELETE", "/api/entries/e_0000000000"),
    ("DELETE", "/api/pages/p_0000000000"),
    ("GET", "/api/pages"),
    ("GET", "/api/pages/p_0000000000"),
    ("GET", "/api/pages/p_0000000000/revisions/1"),
    ("PATCH", "/api/pages/p_0000000000"),
    ("GET", "/api/changes"),
    ("GET", "/api/changes/c_0000000000"),
    ("POST", "/api/changes"),
    ("POST", "/api/changes/c_0000000000/approve"),
    ("POST", "/api/changes/c_0000000000/reject"),
    ("POST", "/api/changes/c_0000000000/undo"),
    ("GET", "/api/search?q=x"),
    ("GET", "/api/sessions"),
    ("GET", "/api/sessions/s_0000000000"),
    ("GET", "/api/health"),
    ("GET", "/api/activity"),
    ("GET", "/api/keys"),
    ("POST", "/api/keys"),
    ("DELETE", "/api/keys/k_0000000000"),
    ("GET", "/api/events"),
];

/// A body that is correct enough to reach the permission check of the engine.
fn body_for(method: &str, path: &str) -> Option<Value> {
    Some(match (method, path) {
        ("POST", "/api/workspaces") => json!({ "name": "other", "purpose": "" }),
        ("PATCH", "/api/workspaces/shared") => json!({ "purpose": "x" }),
        ("POST", "/api/entries") => json!({ "workspace": "w", "type": "note", "title": "t", "content": "c" }),
        ("POST", "/api/changes") => json!({ "workspace": "shared", "note": "n",
            "operations": [{ "op": "skip", "entry": "e_0000000000", "reason": "r" }] }),
        ("POST", "/api/keys") => json!({ "name": "new", "kind": "agent", "role": "reader", "workspaces": null }),
        ("POST", path) if path.ends_with("/approve") => json!({ "fingerprint": "0" }),
        ("POST", _) => json!({ "comment": "" }),
        ("PATCH", _) => json!({ "pinned": true }),
        _ => return None,
    })
}

fn code(value: &Value) -> &str {
    assert!(value["error"]["message"].is_string() && value["error"]["hint"].is_string(), "{value}");
    value["error"]["code"].as_str().unwrap()
}

#[tokio::test]
async fn every_route_needs_the_key_of_a_person() {
    let server = Server::start();
    let agent = server.key("bot", "agent", "curator", Value::Null).await;
    let reader = server.key("ana", "person", "reader", Value::Null).await;
    for &(method, path) in ROUTES {
        let body = body_for(method, path);
        for (key, status, expected) in [
            (None, 401, "unauthorized"),
            (Some("mm_wrong"), 401, "unauthorized"),
            (Some(agent.as_str()), 403, "forbidden"),
        ] {
            let (got, value) = server.call(method, path, key, body.clone()).await;
            assert_eq!((got, code(&value)), (status, expected), "{method} {path} with {key:?}");
        }
        // The stream does not end, so it has its own test.
        if path == "/api/events" {
            continue;
        }
        for key in [&reader, &server.owner] {
            let request = server.request(method, path, Some(key));
            let request = match &body {
                Some(body) => request.body(body.to_string()),
                None => request,
            };
            let response = request.send().await.unwrap();
            let status = response.status().as_u16();
            assert_eq!(response.headers()["access-control-allow-origin"], "*");
            let value: Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
            if key == &server.owner {
                assert!(![401, 403, 405, 500].contains(&status), "{method} {path}: {status} {value}");
            } else {
                // For an item that does not exist, the engine can say that before it says "forbidden".
                let writes = method != "GET" || path == "/api/keys";
                let refused = status == 403 || (writes && path.contains("_0000000000") && status == 404);
                assert_ne!(status, 401, "{method} {path}: {value}");
                assert_eq!(refused, writes, "{method} {path} for a reader: {status} {value}");
            }
        }
    }
}

#[tokio::test]
async fn workspaces_entries_and_looking_at_the_memory() {
    let server = Server::start();
    let status = server.get("/api/status").await;
    assert_eq!(status["name"], "monumentum");
    assert_eq!(status["actor"]["name"], "owner");
    assert_eq!(status["mcp_url"], format!("{}/mcp", server.url));
    assert_eq!(status["data_dir"], server.data().to_str().unwrap());
    let command = status["stdio_command"].as_str().unwrap();
    let program = format!("monumentum-server{} mcp --data ", std::env::consts::EXE_SUFFIX);
    assert!(command.contains(&program), "{command}");

    let made = server.post("/api/workspaces", json!({ "name": "My App", "purpose": "An app." })).await;
    assert_eq!(made["name"], "my-app");
    let (_, patched) = server
        .call("PATCH", "/api/workspaces/my-app", Some(&server.owner), Some(json!({ "lifetimes": { "note": 5 } })))
        .await;
    assert_eq!(patched["lifetimes"]["note"], 5);
    assert_eq!(server.get("/api/workspaces").await["total"], 2);

    let entry =
        json!({ "workspace": "my-app", "type": "decision", "title": "Use SQLite", "content": "One file is enough." });
    let receipt = server.post("/api/entries", entry).await;
    assert_eq!(receipt["outcome"], "created");
    let id = receipt["id"].as_str().unwrap();
    let detail = server.get(&format!("/api/entries/{id}")).await;
    assert_eq!(detail["title"], "Use SQLite");
    assert_eq!(detail["revisions"].as_array().unwrap().len(), 1);
    let (status, pinned) =
        server.call("PATCH", &format!("/api/entries/{id}"), Some(&server.owner), Some(json!({ "pinned": true }))).await;
    assert_eq!((status, &pinned["pinned"]), (200, &json!(true)));

    let list = server.get("/api/entries?workspace=my-app&type=decision&state=all&sort=useful&limit=1&offset=0").await;
    assert_eq!((&list["total"], &list["items"][0]["id"]), (&json!(1), &json!(id)));
    let found = server.get("/api/search?q=sqlite&workspace=my-app&include_hidden=true&limit=5").await;
    assert_eq!(found["hits"][0]["id"], id);
    assert!(found["hits"][0]["snippet"].as_str().unwrap().len() > 3);
    assert_eq!(server.get("/api/overview?workspace=my-app").await["counts"]["entries"], 1);
    assert_eq!(server.get("/api/graph").await["nodes"].as_array().unwrap().len(), 1);
    assert!(server.get("/api/health?workspace=my-app").await["waiting"].is_array());
    assert!(server.get("/api/activity?workspace=my-app").await["total"].as_i64().unwrap() >= 1);
    assert_eq!(server.get("/api/sessions").await["total"], 0);
}

#[tokio::test]
async fn pages_changes_sessions_and_keys() {
    let server = Server::start();
    let agent = server.key("bot", "agent", "curator", Value::Null).await;
    let (error, context) = server.tool(Some(&agent), "memory_open", json!({ "workspace": "w", "task": "t" })).await;
    assert!(!error, "{context}");
    let session = session_of(&context);
    let save = json!({ "session": session, "type": "fact", "title": "Port", "content": "The port is 4748." });
    let (_, receipt) = server.tool(Some(&agent), "memory_save", save).await;
    let source = serde_json::from_str::<Value>(&receipt).unwrap()["id"].as_str().unwrap().to_string();

    let create = json!({ "op": "create_page", "address": "net/port", "type": "reference", "title": "Port",
                         "body": "4748", "sources": [source] });
    let change =
        server.post("/api/changes", json!({ "workspace": "w", "note": "first", "operations": [create] })).await;
    assert_eq!(change["state"], "applied");
    let pages = server.get("/api/pages?workspace=w&status=stable").await;
    let page = pages["items"][0]["id"].as_str().unwrap().to_string();
    assert!(pages["items"][0].get("body").is_none());
    let detail = server.get(&format!("/api/pages/{page}")).await;
    assert_eq!((&detail["body"], &detail["sources"][0]["state"]), (&json!("4748"), &json!("ok")));
    assert_eq!(server.get(&format!("/api/pages/{page}/revisions/1")).await["body"], "4748");
    let (status, patched) = server
        .call("PATCH", &format!("/api/pages/{page}"), Some(&server.owner), Some(json!({ "protected": true })))
        .await;
    assert_eq!((status, &patched["protected"]), (200, &json!(true)));

    // A change of an agent to a protected page waits for a person.
    let update = |body: &str| {
        json!({ "session": session, "note": "n",
                "operations": [{ "op": "update_page", "address": "net/port", "base_revision": 1, "body": body }] })
    };
    let (_, first) = server.tool(Some(&agent), "memory_change", update("one")).await;
    let (_, second) = server.tool(Some(&agent), "memory_change", update("two")).await;
    let id_of = |text: &str| serde_json::from_str::<Value>(text).unwrap()["id"].as_str().unwrap().to_string();
    let held = server.get("/api/changes?workspace=w&state=held").await;
    assert_eq!(held["total"], 2);
    let detail = server.get(&format!("/api/changes/{}", id_of(&first))).await;
    assert_eq!(detail["diffs"][0]["after"]["body"], "one");
    let (status, wrong) = server
        .call(
            "POST",
            &format!("/api/changes/{}/approve", id_of(&first)),
            Some(&server.owner),
            Some(json!({ "fingerprint": "no" })),
        )
        .await;
    assert_eq!((status, code(&wrong)), (409, "changed_since"));
    let approve = json!({ "fingerprint": detail["fingerprint"] });
    assert_eq!(server.post(&format!("/api/changes/{}/approve", id_of(&first)), approve).await["state"], "applied");
    let rejected = server.post(&format!("/api/changes/{}/reject", id_of(&second)), json!({ "comment": "no" })).await;
    assert_eq!(rejected["state"], "rejected");
    let undone =
        server.post(&format!("/api/changes/{}/undo", id_of(&first)), json!({ "comment": "it was right" })).await;
    assert_eq!(undone["state"], "undone");

    let (_, closed) =
        server.tool(Some(&agent), "memory_close", json!({ "session": session, "summary": "Done." })).await;
    assert!(closed.contains("\"summary\""), "{closed}");
    let sessions = server.get("/api/sessions?workspace=w").await;
    assert_eq!((&sessions["total"], &sessions["items"][0]["agent"]), (&json!(1), &json!("bot")));
    let detail = server.get(&format!("/api/sessions/{session}")).await;
    assert!(!detail["activity"].as_array().unwrap().is_empty());

    let keys = server.get("/api/keys").await;
    assert_eq!(keys["items"][0]["name"], "bot");
    assert!(keys["items"][0].get("secret").is_none());
    let id = keys["items"][0]["id"].as_str().unwrap();
    let (status, removed) = server.call("DELETE", &format!("/api/keys/{id}"), Some(&server.owner), None).await;
    assert_eq!((status, removed), (200, json!({ "ok": true })));
    let (error, text) = server.tool(Some(&agent), "memory_open", json!({ "workspace": "w" })).await;
    assert_eq!((error, error_code(&text).as_str()), (true, "unauthorized"));
}

#[tokio::test]
async fn all_errors_are_json() {
    let server = Server::start();
    let owner = Some(server.owner.as_str());
    let post = |body: &str| server.request("POST", "/api/entries", owner).body(body.to_string());

    for (body, what) in [("{", "malformed"), ("[]", "wrong form"), ("", "empty")] {
        let (status, value) = Server::send(post(body)).await;
        assert_eq!((status, code(&value)), (400, "invalid"), "{what}");
    }
    // The text of the parser quotes the input: a secret in it must not come back.
    let secret = format!("mm_{}", "a1B2c3D4e5".repeat(4));
    let body = json!({ "workspace": "w", "type": secret, "title": "t", "content": "c" }).to_string();
    let (status, value) = Server::send(post(&body)).await;
    assert_eq!(status, 400);
    assert!(!value.to_string().contains(&secret) && value.to_string().contains("[redacted]"), "{value}");

    let large = format!("\"{}\"", "x".repeat(5 * 1024 * 1024));
    let (status, value) = Server::send(post(&large)).await;
    assert_eq!((status, code(&value)), (413, "invalid"));

    for path in ["/api/entries?limit=many", "/api/entries?state=gone", "/api/pages/p_x/revisions/first"] {
        let (status, value) = server.call("GET", path, owner, None).await;
        assert_eq!((status, code(&value)), (400, "invalid"), "{path}");
    }
    for path in ["/api", "/api/", "/api/nothing", "/api/entries/a/b/c"] {
        let (status, value) = server.call("GET", path, owner, None).await;
        assert_eq!((status, code(&value)), (404, "not_found"), "{path}");
        assert_eq!(server.call("GET", path, None, None).await.0, 401, "{path}");
    }
    for (method, path) in [("PUT", "/api/entries"), ("DELETE", "/api/status"), ("POST", "/api/search")] {
        let (status, value) = server.call(method, path, owner, None).await;
        assert_eq!((status, code(&value)), (405, "invalid"), "{method} {path}");
    }
    for (method, path) in [
        ("GET", "/.well-known/oauth-protected-resource"),
        ("GET", "/.well-known/oauth-authorization-server/mcp"),
        ("POST", "/.well-known/x"),
        ("GET", "/mcp/.well-known/openid-configuration"),
        ("POST", "/register"),
    ] {
        let (status, value) = server.call(method, path, None, None).await;
        assert_eq!((status, code(&value)), (404, "not_found"), "{method} {path}");
    }

    let preflight = server
        .request("OPTIONS", "/api/entries", None)
        .header("Origin", "http://example.com")
        .header("Access-Control-Request-Method", "PATCH")
        .send()
        .await
        .unwrap();
    assert_eq!(preflight.status(), 204);
    let headers = preflight.headers();
    assert_eq!(headers["access-control-allow-origin"], "*");
    assert!(headers["access-control-allow-headers"].to_str().unwrap().contains("Authorization"));
    assert!(headers["access-control-allow-methods"].to_str().unwrap().contains("PATCH"));
    let denied = server.request("GET", "/api/status", None).send().await.unwrap();
    assert_eq!(denied.headers()["access-control-allow-origin"], "*");
}

/// A client that is still sending must get the answer, not a broken connection.
#[test]
fn an_early_answer_waits_for_the_rest_of_the_body() {
    use std::io::{Read, Write};
    let server = Server::start();
    let address = server.url.strip_prefix("http://").unwrap();
    let key = format!("Authorization: Bearer {}\r\n", server.owner);
    let origin = "Origin: http://example.com\r\n".to_string();
    for (path, header, status) in
        [("/api/entries", &key, 413), ("/api/entries", &String::new(), 401), ("/mcp", &origin, 403)]
    {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(WAIT)).unwrap();
        let part = vec![b'x'; 1024 * 1024];
        let head = format!(
            "POST {path} HTTP/1.1\r\nHost: {address}\r\n{header}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            6 * part.len()
        );
        stream.write_all(head.as_bytes()).unwrap();
        for n in 0..6 {
            stream.write_all(&part).unwrap_or_else(|error| panic!("{path} {status}, part {n}: {error}"));
            // Time for a server that does not wait to answer and close.
            std::thread::sleep(Duration::from_millis(50));
        }
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        assert!(answer.starts_with(&format!("HTTP/1.1 {status} ")), "{path}: {answer}");
        assert!(answer.to_lowercase().contains("connection: close") && answer.contains("\"error\""), "{answer}");
    }
}

#[tokio::test]
async fn the_web_interface_has_a_strict_policy() {
    let server = Server::start();
    for path in ["/", "/index.html", "/pages/anything"] {
        let response = server.request("GET", path, None).send().await.unwrap();
        assert_eq!(response.status(), 200, "{path}");
        let headers = response.headers().clone();
        let policy = headers["content-security-policy"].to_str().unwrap();
        for part in [
            "default-src 'self'",
            "script-src 'self';",
            "worker-src 'self'",
            "object-src 'none'",
            "frame-ancestors 'none'",
        ] {
            assert!(policy.contains(part), "{policy}");
        }
        assert_eq!(headers["x-content-type-options"], "nosniff");
        assert_eq!(headers["referrer-policy"], "no-referrer");
        assert!(headers["content-type"].to_str().unwrap().starts_with("text/html"));
        assert!(response.text().await.unwrap().contains("Monumentum"));
    }
    assert_eq!(server.request("GET", "/assets/none-1.js", None).send().await.unwrap().status(), 404);
}

/// Reads an event stream until it has `events` events, or it ends.
struct Stream {
    body: futures_util::stream::BoxStream<'static, reqwest::Result<Vec<u8>>>,
    text: String,
}

impl Stream {
    async fn open(server: &Server, key: &str) -> Self {
        // Its own client: the stream has no end, so no time limit for the whole answer.
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let request = client.get(format!("{}/api/events", server.url)).bearer_auth(key);
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        let body = response.bytes_stream().map(|part| part.map(|bytes| bytes.to_vec())).boxed();
        Self { body, text: String::new() }
    }

    fn activities(&self) -> Vec<Value> {
        self.text
            .split("\n\n")
            .filter(|block| block.contains("event: activity"))
            .filter_map(|block| block.lines().find_map(|line| line.strip_prefix("data: ")))
            .filter_map(|data| serde_json::from_str(data).ok())
            .collect()
    }

    /// `false` when the stream ended.
    async fn read(&mut self, limit: Duration) -> bool {
        match tokio::time::timeout(limit, self.body.next()).await {
            Ok(Some(Ok(bytes))) => {
                self.text.push_str(&String::from_utf8(bytes).unwrap());
                true
            }
            Ok(_) => false,
            Err(_) => true,
        }
    }

    async fn until(&mut self, count: usize) -> Vec<Value> {
        let start = Instant::now();
        while self.activities().len() < count {
            assert!(start.elapsed() < WAIT, "not enough events: {}", self.text);
            assert!(self.read(Duration::from_millis(200)).await, "the stream ended: {}", self.text);
        }
        self.activities()
    }

    async fn ends(&mut self) {
        let start = Instant::now();
        while self.read(Duration::from_millis(200)).await {
            assert!(start.elapsed() < WAIT, "the stream does not end");
        }
    }
}

fn entry(workspace: &str, title: &str) -> NewEntry {
    NewEntry {
        workspace: workspace.into(),
        r#type: EntryType::Fact,
        title: title.into(),
        content: format!("About {title}."),
        topic: None,
        about: None,
        pinned: None,
        request_key: None,
    }
}

#[tokio::test]
async fn events_of_other_processes_reach_each_person_who_can_see_them() {
    #[cfg_attr(not(unix), expect(unused_mut))]
    let mut server = Server::start();
    server.post("/api/workspaces", json!({ "name": "a", "purpose": "" })).await;
    server.post("/api/workspaces", json!({ "name": "b", "purpose": "" })).await;
    let narrow = server.key("ana", "person", "curator", json!(["a"])).await;
    let mut all = Stream::open(&server, &server.owner).await;
    let mut some = Stream::open(&server, &narrow).await;

    // A second engine on the same file, as an agent with `mcp` on stdio is.
    let other = monumentum_server::open(server.data()).unwrap();
    other.create_entry(&Actor::owner(), entry("b", "hidden from ana")).unwrap();
    let first = all.until(1).await;
    assert_eq!((&first[0]["workspace"], &first[0]["action"]), (&json!("b"), &json!("save")));
    other.create_entry(&Actor::owner(), entry("a", "for ana")).unwrap();
    assert_eq!(all.until(2).await[1]["workspace"], "a");
    let seen = some.until(1).await;
    assert_eq!((seen.len(), &seen[0]["workspace"]), (1, &json!("a")));
    // The comment that pushes the last event through the buffer of a web view.
    let start = Instant::now();
    while !all.text.ends_with(":\n\n") && !all.text.ends_with(": \n\n") {
        assert!(start.elapsed() < WAIT, "no comment after the events: {:?}", all.text);
        all.read(Duration::from_millis(100)).await;
    }

    // A removed key ends its stream.
    let keys = server.get("/api/keys").await;
    let id = keys["items"][0]["id"].as_str().unwrap();
    server.call("DELETE", &format!("/api/keys/{id}"), Some(&server.owner), None).await;
    other.create_entry(&Actor::owner(), entry("a", "after the key")).unwrap();
    some.ends().await;
    assert_eq!(some.activities().len(), 1);
    all.until(3).await;

    // The server ends at once, also with an open stream.
    #[cfg(unix)]
    {
        let start = Instant::now();
        signal(&server.child, "TERM");
        all.ends().await;
        assert!(wait(&mut server.child).success());
        assert!(start.elapsed() < Duration::from_secs(3), "{:?}", start.elapsed());
    }
}

#[tokio::test]
async fn reject_and_undo_do_not_need_a_comment() {
    let server = Server::start();
    server.post("/api/workspaces", json!({ "name": "w", "purpose": "" })).await;
    let page = json!({ "op": "create_page", "address": "a/b", "type": "guide", "title": "A", "body": "B",
                       "sources": ["https://example.org/a"] });
    let change = server.post("/api/changes", json!({ "workspace": "w", "note": "n", "operations": [page] })).await;
    for body in ["", "{}", r#"{"comment":null}"#] {
        for action in ["reject", "undo"] {
            let request =
                server.request("POST", &format!("/api/changes/c_0000000000/{action}"), Some(&server.owner)).body(body);
            let (status, value) = Server::send(request).await;
            assert_eq!(status, 404, "{action} with `{body}`: {value}");
        }
    }
    let path = format!("/api/changes/{}/undo", change["id"].as_str().unwrap());
    let (status, value) = server.call("POST", &path, Some(&server.owner), None).await;
    assert_eq!((status, &value["state"], &value["comment"]), (200, &json!("undone"), &Value::Null), "{value}");
}

#[tokio::test]
async fn the_public_address_is_the_address_of_mcp() {
    let server = Server::start_args(&["--public-url", "https://memory.example.org/m/"]);
    assert_eq!(server.get("/api/status").await["mcp_url"], "https://memory.example.org/m/mcp");
}

#[tokio::test]
async fn mcp_answers_a_wrong_method_and_a_large_body_as_json() {
    let server = Server::start();
    for method in ["GET", "DELETE", "PUT"] {
        let response = server.request(method, "/mcp", Some(&server.owner)).send().await.unwrap();
        assert_eq!(response.status(), 405, "{method}");
        assert!(response.headers()["allow"].to_str().unwrap().contains("POST"), "{method}");
        let value: Value = serde_json::from_str(&response.text().await.unwrap()).expect(method);
        assert_eq!(value["error"]["code"], "invalid");
    }
    let request = server
        .request("POST", "/mcp", Some(&server.owner))
        .header("Accept", "application/json, text/event-stream")
        .header("Content-Type", "application/json")
        .body(" ".repeat(4 * 1024 * 1024 + 10));
    let (status, value) = Server::send(request).await;
    assert_eq!((status, &value["error"]["code"]), (413, &json!("invalid")), "{value}");
}

#[tokio::test]
async fn workspaces_and_keys_have_parts() {
    let server = Server::start();
    for name in ["a", "b", "c"] {
        server.post("/api/workspaces", json!({ "name": name, "purpose": "" })).await;
        server.key(name, "agent", "reader", Value::Null).await;
    }
    for path in ["/api/workspaces", "/api/keys"] {
        let all = server.get(path).await;
        let total = all["total"].as_i64().unwrap();
        let part = server.get(&format!("{path}?limit=2&offset=1")).await;
        assert_eq!(part["total"], total, "{path}");
        assert_eq!(part["items"].as_array().unwrap()[..], all["items"].as_array().unwrap()[1..3], "{path}");
        assert_eq!(server.get(&format!("{path}?limit=0")).await["items"], json!([]), "{path}");
        assert_eq!(server.get(&format!("{path}?offset=99")).await["items"], json!([]), "{path}");
    }
}

#[tokio::test]
async fn a_person_deletes_for_ever() {
    let server = Server::start();
    let key = server.owner.as_str();
    let delete = async |path: String| server.call("DELETE", &path, Some(key), None).await;
    server.post("/api/workspaces", json!({ "name": "typo", "purpose": "" })).await;
    let new = |title: &str| json!({ "workspace": "typo", "type": "fact", "title": title, "content": "Text." });
    let entry = server.post("/api/entries", new("One")).await["id"].as_str().unwrap().to_string();
    let create = json!({ "workspace": "typo", "note": "n", "operations": [
        { "op": "create_page", "address": "a", "type": "guide", "title": "A", "body": "A", "sources": [entry] }] });
    server.post("/api/changes", create).await;
    let page = server.get("/api/pages").await["items"][0]["id"].as_str().unwrap().to_string();

    assert_eq!(delete(format!("/api/entries/{entry}")).await, (200, json!({ "ok": true })));
    assert_eq!(server.get(&format!("/api/pages/{page}")).await["sources"][0]["state"], "deleted");
    assert_eq!(delete(format!("/api/entries/{entry}")).await.0, 404);
    assert_eq!(delete(format!("/api/pages/{page}")).await.0, 200);
    assert_eq!(server.get("/api/changes").await["items"][0]["erased"], true);
    assert_eq!(delete("/api/workspaces/shared".into()).await.0, 400);
    assert_eq!(delete("/api/workspaces/typo".into()).await.0, 200);
    assert_eq!(server.get("/api/workspaces").await["total"], 1);
}
