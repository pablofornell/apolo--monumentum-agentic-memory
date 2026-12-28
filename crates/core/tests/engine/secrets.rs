use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

const SECRET: &str = "Zx9QwErTy7";

/// A secret in each text of each call, and then a look at the raw files.
#[test]
fn a_secret_never_reaches_the_files() {
    let m = memory();
    let e = &m.engine;
    let hide = |text: &str| format!("{text} password={SECRET} end");
    let private = format!("<private>{SECRET}</private>");
    let ada = Actor { name: hide("ada"), ..agent("ada") };

    let opened = e.open_session(&ada, input(json!({ "workspace": "app", "task": hide("task") }))).unwrap();
    let s = opened.session;
    assert!(!opened.context.contains(SECRET));
    let _ = e.open_session(&ada, input(json!({ "workspace": format!("password={SECRET}") }))).unwrap_err();
    let save = json!({ "session": s, "type": "note", "title": hide("title"), "content": format!("{} {private}", hide("falcon")),
                       "request_key": hide("key") });
    let receipt = e.save(&ada, input(save)).unwrap();
    let topic = json!({ "session": s, "type": "note", "title": "t", "content": "c", "topic": hide("topic") });
    fails(e.save(&ada, input(topic)), Code::Invalid);
    assert_eq!(receipt.redacted, 3);
    let id = receipt.id;
    e.search(&ada, input(json!({ "session": s, "query": hide("falcon") }))).unwrap();
    let types = e.search(&ada, input(json!({ "session": s, "query": "falcon", "types": [hide("t")] })));
    assert!(!fails(types, Code::Invalid).body().to_string().contains(SECRET));
    let error = e.read(&ada, input(json!({ "session": s, "items": [hide("x")] }))).unwrap_err();
    assert!(!error.body().to_string().contains(SECRET));
    let operations = json!([
        { "op": "create_page", "address": "a", "type": "guide", "title": hide("t"), "body": hide("b"),
          "sources": [id, format!("https://user:{SECRET}@example.com/x")] },
        { "op": "skip", "entry": id, "reason": hide("r") },
    ]);
    let change = e.change(&ada, input(json!({ "session": s, "note": hide("n"), "operations": operations }))).unwrap();
    assert!(change.redacted >= 5);
    let page = m.page_id("a");
    e.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let update = json!([{ "op": "update_page", "address": "a", "base_revision": 1, "body": hide("held") }]);
    let held = |note: &str| {
        e.change(&ada, input(json!({ "session": s, "note": note, "operations": update.clone() }))).unwrap().id
    };
    e.reject(&person(), &held("one"), &hide("c")).unwrap();
    e.undo(&person(), &change.id, &hide("c")).unwrap();
    let close = json!({ "session": s, "summary": hide("done"), "misleading": [{ "item": id, "why": hide("w") }] });
    assert_eq!(e.close_session(&ada, input(close)).unwrap().redacted, 2);
    e.patch_workspace(&person(), "app", input(json!({ "purpose": hide("p") }))).unwrap();
    e.create_workspace(&person(), input(json!({ "name": "w2", "purpose": hide("p") }))).unwrap();
    let entry =
        json!({ "workspace": "app", "type": "correction", "title": hide("t"), "content": hide("c"), "about": page });
    e.create_entry(&person(), input(entry)).unwrap();
    let key = e.create_key(&person(), input(json!({ "name": hide("k"), "kind": "agent", "role": "reader" }))).unwrap();
    e.actor_for(&key.secret).unwrap();

    let wal = std::fs::metadata(m.dir.path().join("memory.db-wal")).unwrap().len();
    assert!(wal > 0, "the write-ahead log is a part of the test");
    assert!(!m.files_with("falcon").is_empty(), "the scan finds normal text");
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    assert_eq!(m.files_with(&key.secret), Vec::<String>::new());
    // The search cannot find it, and the marks tell that something was removed.
    assert!(m.find(SECRET, true).hits.is_empty());
    assert!(m.entry(&id).content.contains("[redacted]"));
}

/// Texts that the review found in the files.
#[test]
fn secrets_in_unusual_forms_do_not_reach_the_files() {
    let m = memory();
    let s = m.open("app");
    let table = [
        ("DB_PASSWORD=supersecret", "supersecret"),
        ("password=mysecretpassword", "mysecretpassword"),
        ("password=correct_horse_battery", "horse_battery"),
        ("password=Tr0ub4dor.and3", "Tr0ub4dor"),
        ("password=abc(def123", "def123"),
        (r#"{"password": "$uperS3cret"}"#, "uperS3cret"),
        (r#"{"password": "correct horse battery"}"#, "correct horse"),
        ("{password:null,api_key:abcd1234efgh}", "abcd1234efgh"),
        ("Password=;AccessToken=abcd1234efgh5678", "abcd1234efgh5678"),
        ("SECRET_KEY_BASE=8f3a9c1b2d4e5f60718293", "8f3a9c1b2d4e5f60718293"),
        ("PASSWORD_PROD=hunter2", "hunter2"),
        ("password=<private>x</private>hunter2", "hunter2"),
    ];
    for (i, (text, secret)) in table.into_iter().enumerate() {
        let id = m.save(&s, "note", &format!("Case {i}"), &format!("The osprey uses {text}\nand works."));
        let content = m.entry(&id).content;
        assert!(content.contains("[redacted]") && !content.contains(secret), "{text} -> {content}");
        assert_eq!(m.files_with(secret), Vec::<String>::new(), "{text}");
    }
    assert!(!m.files_with("osprey").is_empty(), "the scan finds normal text");
}

#[test]
fn two_keys_with_different_secrets_are_different() {
    let m = memory();
    let s = m.open("app");
    let save = |key: &str, topic: Option<&str>, content: &str| {
        let save = json!({ "session": s, "type": "fact", "title": "T", "content": content, "request_key": key, "topic": topic });
        m.engine.save(&agent("ada"), input(save))
    };
    let cats = save("password=hunter2a", None, "First fact about cats.").unwrap();
    let dogs = save("password=hunter2b", None, "Other fact about dogs.").unwrap();
    assert_eq!((cats.outcome, dogs.outcome), (Outcome::Created, Outcome::Created));
    assert_eq!(save("password=hunter2b", None, "Again.").unwrap().id, dogs.id);
    assert_eq!(m.files_with("hunter2"), Vec::<String>::new());
    // Two topics that differ only in a secret would be one topic.
    fails(save("k3", Some("password=hunter2a"), "One."), Code::Invalid);
}
