use crate::support::*;
use serde_json::json;
use std::time::{Duration, Instant};

const WORDS: [&str; 40] = [
    "cargo", "linker", "memory", "cache", "server", "window", "deploy", "branch", "falcon", "tiger", "query", "index",
    "token", "schema", "thread", "socket", "render", "button", "colour", "graph", "session", "review", "merge",
    "commit", "docker", "volume", "network", "router", "backup", "restore", "signal", "timer", "parser", "lexer",
    "buffer", "stream", "worker", "queue", "engine", "clock",
];

struct Numbers(usize);

impl Numbers {
    fn next(&mut self) -> usize {
        self.0 = self.0.wrapping_mul(1_103_515_245).wrapping_add(12_345) % 2_147_483_648;
        self.0 >> 8
    }
}

/// 5000 entries of 20 words and 100 pages. Half of the words are very common, half come from 3000 rare ones.
/// The limits are wide, because the machine of the test can be busy.
#[test]
fn a_large_memory_is_fast() {
    let m = memory();
    let s = m.open("app");
    let types = ["note", "fact", "lesson", "decision", "step"];
    let mut numbers = Numbers(7);
    let mut text = |i: usize| {
        let words: Vec<String> = (0..20)
            .map(|n| {
                let word = numbers.next();
                if n % 2 == 0 { WORDS[word % WORDS.len()].to_string() } else { format!("rare{}", word % 3_000) }
            })
            .collect();
        (types[i % types.len()], format!("Entry {i}"), format!("{} {i}", words.join(" ")))
    };
    let entries = m.fill("app", (0..4_900).map(&mut text));
    let start = Instant::now();
    for i in 4_900..5_000 {
        let (kind, title, content) = text(i);
        m.save(&s, kind, &title, &content);
    }
    let save = start.elapsed() / 100;
    println!("save: {save:?}");
    assert!(save < Duration::from_millis(200), "save: {save:?}");
    let pages: Vec<_> = (0..100)
        .map(|i| {
            json!({ "op": "create_page", "address": format!("area/page-{i}"), "type": "guide", "title": format!("Page {i}"),
                    "body": format!("See [[area/page-{}]].", (i + 1) % 100), "sources": [entries[i]] })
        })
        .collect();
    m.change(&s, json!(pages)).unwrap();

    let time = |name: &str, limit: u64, work: &dyn Fn()| {
        work();
        let start = Instant::now();
        for _ in 0..5 {
            work();
        }
        let time = start.elapsed() / 5;
        println!("{name}: {time:?}");
        assert!(time < Duration::from_millis(limit), "{name}: {time:?}");
    };
    let e = &m.engine;
    time("search", 500, &|| {
        e.search(&agent("ada"), input(json!({ "session": s, "query": "falcon linker memory" }))).unwrap();
    });
    time("open", 1000, &|| {
        let open = json!({ "workspace": "app", "task": "Repair the cargo cache of the docker worker" });
        e.open_session(&agent("ada"), input(open)).unwrap();
    });
    time("graph", 1000, &|| assert!(e.graph(&person(), None).unwrap().nodes.len() >= 5_100));
    time("overview", 1000, &|| drop(e.overview(&person(), None).unwrap()));
    time("entries", 1000, &|| drop(e.entries(&person(), Default::default()).unwrap()));
    time("health", 10_000, &|| drop(e.health(&person(), None).unwrap()));
}

/// 300 entries of 2800 words from only 300 different ones: each text looks like each other one.
#[test]
fn long_entries_do_not_stop_the_others() {
    let m = memory();
    let s = m.open("app");
    let mut numbers = Numbers(7);
    m.fill(
        "app",
        (0..300).map(|i| {
            let words: Vec<String> = (0..2_800).map(|_| format!("w{}", numbers.next() % 300)).collect();
            ("fact", format!("Log {i}"), words.join(" "))
        }),
    );
    let engine = m.engine.clone();
    let start = Instant::now();
    let health = std::thread::spawn(move || {
        engine.health(&person(), Some("app")).unwrap();
        start.elapsed()
    });
    let mut longest = Duration::ZERO;
    while !health.is_finished() {
        let start = Instant::now();
        m.engine.last_activity_id().unwrap();
        longest = longest.max(start.elapsed());
        std::thread::sleep(Duration::from_millis(1));
    }
    let health = health.join().unwrap();
    println!("health: {health:?}, the longest wait of another call: {longest:?}");
    assert!(health < Duration::from_secs(20), "{health:?}");
    assert!(longest < Duration::from_millis(1500), "{longest:?}");

    let start = Instant::now();
    m.save(&s, "fact", "Log", "w1 w2 w3 and w4 short");
    println!("save: {:?}", start.elapsed());
    assert!(start.elapsed() < Duration::from_secs(2), "{:?}", start.elapsed());
}

/// The entries of other workspaces, and many entries with the same words, do not make a save slow.
#[test]
fn a_save_does_not_depend_on_the_size_of_the_memory() {
    let mut numbers = Numbers(7);
    let mut text = |i: usize| {
        let words: Vec<&str> = (0..20).map(|_| WORDS[numbers.next() % WORDS.len()]).collect();
        ("note", format!("Entry {i} about the server"), format!("{} {i}", words.join(" ")))
    };
    let m = memory();
    m.open("large");
    m.fill("large", (0..10_000).map(&mut text));
    let m = m.reopened_from_version_2(""); // `fill` does not make the traces.
    let find = |workspace: &str| {
        let s = m.open(workspace);
        let start = Instant::now();
        for _ in 0..10 {
            let search = json!({ "session": s, "query": "the server cache of the falcon" });
            m.engine.search(&agent("ada"), input(search)).unwrap();
        }
        start.elapsed() / 10
    };
    let (large, new) = (find("large"), find("empty"));
    println!("search in 10000 entries: {large:?}, in a new workspace: {new:?}");
    assert!(new < large / 4, "{large:?} {new:?}");
    let mut save = |workspace: &str| {
        let s = m.open(workspace);
        let start = Instant::now();
        for i in 0..50 {
            let (kind, title, content) = text(i);
            m.save(&s, kind, &title, &content);
        }
        start.elapsed() / 50
    };
    let (large, new) = (save("large"), save("new"));
    println!("save in 10000 entries: {large:?}, in a new workspace: {new:?}");
    // A computer with a slow disk needs more than 25 ms for each save, also in an empty workspace. The size must not count.
    assert!(large < Duration::from_millis(25).max(new * 4), "{large:?} {new:?}");
    let start = Instant::now();
    m.engine.delete_workspace(&person(), "large").unwrap();
    println!("delete: {:?}", start.elapsed());
    assert!(start.elapsed() < Duration::from_secs(20), "{:?}", start.elapsed());
}
