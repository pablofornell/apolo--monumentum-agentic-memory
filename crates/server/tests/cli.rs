//! The command line: what each command does and its exit code.

mod support;

use serde_json::{Value, json};
use std::path::Path;
use std::process::Stdio;
use support::*;

struct Run {
    code: i32,
    out: String,
    err: String,
}

fn run(args: &[&str]) -> Run {
    let output = program().args(args).stdin(Stdio::null()).output().unwrap();
    let text = |bytes: Vec<u8>| String::from_utf8(bytes).unwrap();
    Run { code: output.status.code().unwrap(), out: text(output.stdout), err: text(output.stderr) }
}

fn on(dir: &Path, args: &[&str]) -> Run {
    let mut all = args.to_vec();
    all.extend(["--data", dir.to_str().unwrap()]);
    run(&all)
}

#[test]
fn wrong_use_is_2_and_help_is_0() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().to_str().unwrap();
    for args in [
        &[][..],
        &["nothing"],
        &["serve", "--bind", "somewhere"],
        &["serve", "--port", "1"],
        &["mcp", "--role", "boss"],
        &["mcp", "--server", "http://x", "--name", "n"],
        &["mcp", "--workspace", "!!", "--data", dir],
        &["key"],
        &["key", "add"],
        &["search"],
        &["export"],
        &["delete"],
        &["delete", "e_1", "--workspace", "w"],
    ] {
        let got = run(args);
        assert_eq!(got.code, 2, "{args:?}: {}", got.err);
        assert!(got.out.is_empty(), "{args:?}: {}", got.out);
    }
    for args in [&["--help"][..], &["--version"], &["serve", "--help"], &["help", "key"]] {
        let got = run(args);
        assert_eq!(got.code, 0, "{args:?}: {}", got.err);
        assert!(!got.out.is_empty());
    }
    assert!(run(&["--version"]).out.starts_with("monumentum "));
}

#[test]
fn keys_search_status_and_export() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("data");
    let empty = on(&dir, &["key", "list"]);
    assert_eq!(empty.code, 0, "{}", empty.err);
    assert!(empty.out.contains("no key"));

    let added = on(&dir, &["key", "add", "bot", "--role", "contributor", "--workspace", "My App"]);
    assert_eq!(added.code, 0, "{}", added.err);
    let secret = added.out.trim();
    assert!(secret.starts_with("mm_") && secret.len() == 43, "stdout has only the secret: {}", added.out);
    assert!(added.err.contains("contributor") && added.err.contains("agent"), "{}", added.err);
    assert_eq!(on(&dir, &["key", "add", "ana", "--person"]).code, 0);
    let twice = on(&dir, &["key", "add", "bot"]);
    assert_eq!(twice.code, 1);
    assert!(twice.err.contains("already in use"), "{}", twice.err);

    let engine = monumentum_server::open(&dir).unwrap();
    let actor = engine.actor_for(secret).unwrap();
    assert_eq!(actor.workspaces, Some(vec!["my-app".to_string()]));
    let list = on(&dir, &["key", "list"]);
    assert!(list.out.contains("bot  agent  contributor  my-app"), "{}", list.out);
    assert!(list.out.contains("ana  person  curator  all"), "{}", list.out);
    assert!(!list.out.contains(secret));
    let id = list.out.split_whitespace().find(|word| word.starts_with("k_")).unwrap();
    assert_eq!(on(&dir, &["key", "remove", id]).code, 0);
    let gone = on(&dir, &["key", "remove", id]);
    assert_eq!(gone.code, 1);
    assert!(gone.err.contains("does not exist"), "{}", gone.err);

    let entry = serde_json::from_value(json!({
        "workspace": "my-app", "type": "fact", "title": "The port", "content": "The server uses port 4748."
    }))
    .unwrap();
    let owner = monumentum_core::model::Actor::owner();
    engine.create_workspace(&owner, serde_json::from_value(json!({ "name": "my-app" })).unwrap()).unwrap();
    let id = engine.create_entry(&owner, entry).unwrap().id;
    let found = on(&dir, &["search", "server", "port"]);
    assert_eq!(found.code, 0, "{}", found.err);
    assert!(found.out.contains(&id) && found.out.contains("The port"), "{}", found.out);
    let as_json: Value = serde_json::from_str(&on(&dir, &["search", "port", "--json"]).out).unwrap();
    assert_eq!(as_json["hits"][0]["id"], id.as_str());
    assert!(on(&dir, &["search", "zebra"]).out.contains("No result"));
    assert_eq!(on(&dir, &["search", "port", "--workspace", "nowhere"]).code, 1);

    let status = on(&dir, &["status"]);
    assert!(
        status.out.contains("Entries: 1 (1 in force)") && status.out.contains("my-app: 1 entries"),
        "{}",
        status.out
    );
    let as_json: Value = serde_json::from_str(&on(&dir, &["status", "--json"]).out).unwrap();
    assert_eq!(as_json["counts"]["entries"], 1);
    assert_eq!(as_json["data_dir"], dir.to_str().unwrap());

    let target = temp.path().join("export");
    let exported = on(&dir, &["export", target.to_str().unwrap()]);
    assert_eq!(exported.code, 0, "{}", exported.err);
    assert!(exported.out.contains("Exported 0 pages"), "{}", exported.out);

    let file = temp.path().join("file");
    std::fs::write(&file, "x").unwrap();
    let broken = on(&file, &["status"]);
    assert_eq!(broken.code, 1);
    assert!(broken.err.contains("cannot open the memory"), "{}", broken.err);
}

#[test]
fn the_data_folder_comes_from_the_variable() {
    let temp = tempfile::tempdir().unwrap();
    let got = program().args(["status", "--json"]).env("MONUMENTUM_DATA", temp.path()).output().unwrap();
    assert!(got.status.success());
    assert!(temp.path().join("memory.db").exists());
}

#[test]
fn the_bridge_needs_a_key_and_a_url() {
    let no_key = run(&["mcp", "--server", "http://127.0.0.1:1"]);
    assert_eq!(no_key.code, 1);
    assert!(no_key.err.contains("MONUMENTUM_KEY"), "{}", no_key.err);
    let output = program().args(["mcp", "--server", "nas:4748"]).env("MONUMENTUM_KEY", "mm_x").output().unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
}

#[test]
fn serve_prints_no_key_into_a_pipe() {
    let server = Server::start();
    std::thread::sleep(std::time::Duration::from_millis(100));
    let out = server.stdout.lock().unwrap().clone();
    assert!(out.contains("owner.key") && !out.contains(&server.owner), "{out}");
}

#[cfg(unix)]
#[test]
fn serve_ends_on_signals() {
    for name in ["INT", "TERM"] {
        let mut server = Server::start();
        signal(&server.child, name);
        assert_eq!(wait(&mut server.child).code(), Some(0), "{name}");
    }
}

#[test]
fn a_port_in_use_is_said_clearly() {
    let server = Server::start();
    let address = server.url.strip_prefix("http://").unwrap();
    let other = tempfile::tempdir().unwrap();
    let second = on(other.path(), &["serve", "--bind", address]);
    assert_eq!(second.code, 1);
    assert!(second.err.contains("is in use") && second.err.contains("--bind"), "{}", second.err);
    assert!(second.out.is_empty());
}

#[test]
fn an_address_with_a_user_is_refused_and_not_shown() {
    for url in ["http://ana:hunter2word@127.0.0.1:1", "http://hunter2word@127.0.0.1:1/mcp"] {
        let output = program()
            .args(["mcp", "--server", url])
            .env("MONUMENTUM_KEY", "mm_x")
            .stdin(Stdio::null())
            .output()
            .unwrap();
        let err = String::from_utf8_lossy(&output.stderr);
        assert_eq!(output.status.code(), Some(2), "{err}");
        assert!(!err.contains("hunter2word") && output.stdout.is_empty(), "{err}");
        let serve = run(&["serve", "--public-url", url]);
        assert_eq!(serve.code, 2, "{}", serve.err);
        assert!(!serve.err.contains("hunter2word") && serve.out.is_empty(), "{}", serve.err);
    }
    for url in ["nas:4748", "ftp://nas", "http://nas/?q=1", "http://nas/#x"] {
        assert_eq!(run(&["serve", "--public-url", url]).code, 2, "{url}");
    }
}

/// Runs a command whose stdout cannot take what it writes.
#[cfg(target_os = "linux")]
fn into(output: Stdio, dir: &Path, args: &[&str]) -> (i32, String) {
    let mut command = program();
    command.args(args).arg("--data").arg(dir).stdin(Stdio::null()).stdout(output).stderr(Stdio::piped());
    let output = command.output().unwrap();
    (output.status.code().unwrap(), String::from_utf8(output.stderr).unwrap())
}

#[cfg(target_os = "linux")]
#[test]
fn a_secret_that_cannot_be_written_leaves_no_key() {
    let full = || Stdio::from(std::fs::File::options().write(true).open("/dev/full").unwrap());
    let closed = || {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        Stdio::from(writer)
    };
    let temp = tempfile::tempdir().unwrap();
    for output in [full(), closed()] {
        let (code, err) = into(output, temp.path(), &["key", "add", "bot"]);
        assert_eq!(code, 1, "{err}");
        assert!(on(temp.path(), &["key", "list"]).out.contains("no key"), "{err}");
    }
    // A reader that goes away is no error for the other commands, but a full disk is one.
    assert_eq!(into(closed(), temp.path(), &["status"]).0, 0);
    assert_eq!(into(full(), temp.path(), &["status"]).0, 1);
}

#[test]
fn the_export_writes_a_page() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("data");
    let engine = monumentum_server::open(&dir).unwrap();
    let owner = monumentum_core::model::Actor::owner();
    engine.create_workspace(&owner, serde_json::from_value(json!({ "name": "w" })).unwrap()).unwrap();
    let change = json!({ "workspace": "w", "note": "first", "operations": [{
        "op": "create_page", "address": "net/ports", "type": "reference", "title": "Ports",
        "body": "The server uses 4748.", "sources": ["https://example.org/ports"] }] });
    engine.create_change(&owner, serde_json::from_value(change).unwrap()).unwrap();
    let target = temp.path().join("export");
    let exported = on(&dir, &["export", target.to_str().unwrap(), "--workspace", "w"]);
    assert_eq!(exported.code, 0, "{}", exported.err);
    assert!(exported.out.contains("Exported 1 pages of 1 workspaces"), "{}", exported.out);
    let page = std::fs::read_to_string(target.join("w/net/ports.md")).unwrap();
    assert!(page.starts_with("---\n") && page.contains("title: \"Ports\""), "{page}");
    assert!(page.contains("The server uses 4748.") && page.contains("https://example.org/ports"), "{page}");
    assert!(std::fs::read_to_string(target.join("w/index.md")).unwrap().contains("(net/ports.md)"));
}

#[test]
fn delete_shows_what_goes_and_needs_a_yes() {
    let temp = tempfile::tempdir().unwrap();
    let mut mcp = Mcp::local(temp.path(), &[]);
    mcp.initialize("tester");
    let session = session_of(&mcp.tool("memory_open", json!({ "workspace": "typo" })).1);
    let save = json!({ "session": session, "type": "fact", "title": "Heron", "content": "Text." });
    let entry: Value = serde_json::from_str(&mcp.tool("memory_save", save).1).unwrap();
    let id = entry["id"].as_str().unwrap();
    assert!(mcp.end().success());

    let look = on(temp.path(), &["delete", id]);
    assert_eq!(look.code, 2);
    assert!(look.out.contains("Heron") && look.err.contains("--yes"), "{}", look.err);
    assert!(on(temp.path(), &["search", "heron"]).out.contains(id));
    // It names the corrections that stay.
    let engine = monumentum_server::open(temp.path()).unwrap();
    let correction =
        json!({ "workspace": "typo", "type": "correction", "title": "A bittern", "content": "Not so.", "about": id });
    let owner = monumentum_core::model::Actor::owner();
    let correction = engine.create_entry(&owner, serde_json::from_value(correction).unwrap()).unwrap().id;
    let look = on(temp.path(), &["delete", id]).out;
    assert!(look.contains(&format!("The correction {correction} stays: A bittern")), "{look}");
    // One wrong name stops all.
    assert_eq!(on(temp.path(), &["delete", id, "e_0000000000", "--yes"]).code, 1);
    assert!(on(temp.path(), &["search", "heron"]).out.contains(id));
    assert_eq!(on(temp.path(), &["delete", id, "--yes"]).code, 0);
    assert!(on(temp.path(), &["search", "heron"]).out.contains("No result"));
    assert_eq!(on(temp.path(), &["delete", "--workspace", "typo", "--yes"]).code, 0);
    assert!(!on(temp.path(), &["status"]).out.contains("typo"));
}
