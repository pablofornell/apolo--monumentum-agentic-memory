use crate::support::*;
use monumentum_core::model::*;
use monumentum_core::{Engine, SystemClock};
use serde_json::json;
use std::sync::{Arc, Barrier};
use tempfile::TempDir;

#[test]
fn many_engines_open_and_write_the_same_new_file() {
    const ENGINES: usize = 6;
    const SAVES: usize = 25;
    let dir = TempDir::new().unwrap();
    let barrier = Arc::new(Barrier::new(ENGINES));
    let threads: Vec<_> = (0..ENGINES)
        .map(|n| {
            let (path, barrier) = (dir.path().join("memory.db"), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                let engine = Engine::open(path, Arc::new(SystemClock)).unwrap();
                let key = engine.owner_key().unwrap();
                let who = agent(&format!("agent-{n}"));
                let session = engine.open_session(&who, input(json!({ "workspace": "app" }))).unwrap().session;
                for i in 0..SAVES {
                    // All write the same topic, and each writes its own entry.
                    let topic = json!({ "session": session, "type": "note", "title": "Counter", "topic": "counter",
                                        "content": format!("Value {n}-{i}") });
                    engine.save(&who, input(topic)).unwrap();
                    let own = json!({ "session": session, "type": "note", "title": format!("Own {n}-{i}"),
                                      "content": format!("Text {n}-{i}"), "request_key": format!("{n}-{i}") });
                    engine.save(&who, input(own)).unwrap();
                }
                key
            })
        })
        .collect();
    let mut keys: Vec<_> = threads.into_iter().map(|thread| thread.join().unwrap()).collect();
    keys.dedup();
    assert_eq!(keys.len(), 1, "all processes have the same owner key");

    let engine = Engine::open(dir.path().join("memory.db"), Arc::new(SystemClock)).unwrap();
    let all = engine.entries(&person(), input(json!({ "state": "all", "limit": 500 }))).unwrap();
    assert_eq!(all.total as usize, ENGINES * SAVES + 1);
    let counter = all.items.iter().find(|entry| entry.topic.is_some()).unwrap();
    assert_eq!(counter.revision as usize, ENGINES * SAVES, "no revision was lost");
}

#[test]
fn an_engine_sees_the_activity_of_a_different_one() {
    let m = memory();
    let other = Engine::open(m.path(), m.clock.clone()).unwrap();
    m.open("app");
    let last = other.last_activity_id().unwrap();
    let s = m.open("app");
    m.save(&s, "note", "Note", "Text.");
    let actions: Vec<_> = other.activity_since(&person(), last).unwrap().into_iter().map(|a| a.action).collect();
    assert_eq!(actions, [ActionKind::Open, ActionKind::Context, ActionKind::Save]);
}

/// This test starts itself in more processes, which all send the same save.
#[test]
fn processes_that_send_the_same_request_make_one_entry() {
    const FILE: &str = "MONUMENTUM_TEST_FILE";
    const TEST: &str = "processes::processes_that_send_the_same_request_make_one_entry";
    if let Some(path) = std::env::var_os(FILE) {
        let engine = Engine::open(path, Arc::new(SystemClock)).unwrap();
        let ada = agent("ada");
        let session = engine.open_session(&ada, input(json!({ "workspace": "app" }))).unwrap().session;
        for i in 0..20 {
            let save = json!({ "session": session, "type": "note", "title": format!("Note {i}"), "topic": format!("t{i}"),
                               "content": format!("Text of {}", std::process::id()), "request_key": format!("r{i}") });
            println!("receipt {i} {}", engine.save(&ada, input(save)).unwrap().id);
        }
        return;
    }
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("memory.db");
    let children: Vec<_> = (0..4)
        .map(|_| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([TEST, "--exact", "--nocapture"])
                .env(FILE, &path)
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    let mut receipts: Vec<Vec<String>> = Vec::new();
    for child in children {
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        let text = String::from_utf8(out.stdout).unwrap();
        receipts.push(text.lines().filter_map(|l| l.find("receipt ").map(|at| l[at..].to_string())).collect());
    }
    assert_eq!(receipts[0].len(), 20);
    assert!(receipts.iter().all(|one| *one == receipts[0]), "{receipts:?}");
    let engine = Engine::open(path, Arc::new(SystemClock)).unwrap();
    let all = engine.entries(&person(), input(json!({ "state": "all" }))).unwrap();
    assert_eq!(all.total, 20);
    assert!(all.items.iter().all(|entry| entry.revision == 1 && entry.repeats == 0));
}

/// A writer that holds the lock for longer than the old limit of a look does not make the others fail.
#[test]
fn a_writer_waits_for_a_long_transaction() {
    let m = memory();
    let s = m.open("app");
    let other = rusqlite::Connection::open(m.path()).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1_500));
        other.execute_batch("COMMIT").unwrap();
    });
    m.save(&s, "note", "Patient", "It waited.");
    release.join().unwrap();
}
