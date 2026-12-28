use crate::support::*;
use monumentum_core::model::*;
use monumentum_core::{Code, Engine};
use serde_json::json;

type Try = fn(&Engine, &Actor, &str, &str) -> monumentum_core::Result<()>;

#[test]
fn each_role_can_do_its_part_and_not_more() {
    // For each action: the first role that can do it as an agent (None: no agent), and always as a person.
    let table: [(&str, Option<Role>, Role, Try); 9] = [
        ("search", Some(Role::Reader), Role::Reader, |e, a, s, _| {
            e.search(a, input(json!({ "session": s, "query": "x" }))).map(drop)
        }),
        ("save", Some(Role::Contributor), Role::Contributor, |e, a, s, _| {
            e.save(a, input(json!({ "session": s, "type": "note", "title": "t", "content": "c" }))).map(drop)
        }),
        ("upkeep", Some(Role::Curator), Role::Curator, |e, a, s, _| {
            e.upkeep(a, input(json!({ "session": s, "mode": "sleep" }))).map(drop)
        }),
        ("change", Some(Role::Curator), Role::Curator, |e, a, s, note| {
            let skip = json!([{ "op": "skip", "entry": note, "reason": "r" }]);
            e.change(a, input(json!({ "session": s, "note": "n", "operations": skip }))).map(drop)
        }),
        ("correct", None, Role::Curator, |e, a, s, _| {
            e.save(a, input(json!({ "session": s, "type": "correction", "title": "t", "content": "c" }))).map(drop)
        }),
        ("pin", None, Role::Curator, |e, a, _, note| {
            e.patch_entry(a, note, input(json!({ "pinned": true }))).map(drop)
        }),
        ("purpose", None, Role::Curator, |e, a, _, _| {
            e.patch_workspace(a, "app", input(json!({ "purpose": "p" }))).map(drop)
        }),
        ("create workspace", None, Role::Curator, |e, a, _, _| {
            e.create_workspace(a, input(json!({ "name": format!("w-{}-{}", a.kind, a.role) }))).map(drop)
        }),
        ("keys", None, Role::Curator, |e, a, _, _| e.keys(a).map(drop)),
    ];
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    for (name, as_agent, as_person, run) in table {
        for kind in [ActorKind::Agent, ActorKind::Person] {
            for role in [Role::Reader, Role::Contributor, Role::Curator] {
                let who = actor("x", kind, role, None);
                let s = m.open_as(&who, "app");
                let needed = if kind == ActorKind::Agent { as_agent } else { Some(as_person) };
                let result = run(&m.engine, &who, &s, &note);
                if needed.is_some_and(|needed| role >= needed) {
                    result.unwrap_or_else(|e| panic!("{name} {kind} {role}: {e}"));
                } else {
                    fails(result, Code::Forbidden);
                }
            }
        }
    }
}

#[test]
fn a_reader_can_open_and_close_but_makes_nothing() {
    let m = memory();
    m.open("app");
    let reader = actor("r", ActorKind::Agent, Role::Reader, None);
    fails(m.engine.open_session(&reader, input(json!({ "workspace": "new" }))), Code::NotFound);
    let s = m.open_as(&reader, "app");
    let receipt = m.engine.close_session(&reader, input(json!({ "session": s, "summary": "Looked." }))).unwrap();
    assert_eq!(receipt.summary, None);
    assert_eq!(m.engine.session(&person(), &s).unwrap().session.summary.as_deref(), Some("Looked."));
    assert_eq!(m.engine.entries(&person(), EntryQuery::default()).unwrap().total, 0);
}

#[test]
fn a_session_belongs_to_its_agent() {
    let m = memory();
    let s = m.open_as(&agent("bob"), "app");
    let error = m.engine.search(&agent("ada"), input(json!({ "session": s, "query": "x" })));
    fails(error, Code::Forbidden);
    let close =
        |who: &str| m.engine.close_session(&agent(who), input(json!({ "session": s, "summary": "Bob did it." })));
    fails(close("ada"), Code::Forbidden);
    close("bob").unwrap();
    fails(close("ada"), Code::Forbidden);
    fails(m.engine.search(&agent("ada"), input(json!({ "session": "s_none", "query": "x" }))), Code::NotFound);
}

#[test]
fn a_limited_key_never_sees_a_different_workspace() {
    let m = memory();
    let s = m.open("secret-plan");
    let entry = m.save(&s, "step", "Hidden", "The falcon project starts in May.");
    let page = m.page(&s, "falcon", "The falcon project.", &entry);
    let change = m.engine.changes(&person(), ChangeQuery::default()).unwrap().items[0].id.clone();
    m.engine.search(&agent("ada"), input(json!({ "session": s, "query": "falcon" }))).unwrap();
    let own = m.save(&m.open("app"), "note", "Own", "Something else.");
    let save =
        json!({ "session": m.open("app"), "type": "fact", "title": "F", "content": "Shared fact.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    // An entry of `shared` is cited in the workspace that this key cannot read.
    m.page(&s, "with-shared", "Text.", &shared);
    m.clock.advance_days(30);

    let e = &m.engine;
    let limited = actor("lim", ActorKind::Person, Role::Curator, Some(&["App"]));
    fails(e.entry(&limited, &entry), Code::NotFound);
    fails(e.page(&limited, &page), Code::NotFound);
    fails(e.page_revision(&limited, &page, 1), Code::NotFound);
    fails(e.change_detail(&limited, &change), Code::NotFound);
    fails(e.undo(&limited, &change, ""), Code::NotFound);
    fails(e.patch_entry(&limited, &entry, input(json!({ "pinned": true }))), Code::NotFound);
    fails(e.patch_page(&limited, &page, input(json!({ "pinned": true }))), Code::NotFound);
    fails(e.session(&limited, &s), Code::NotFound);
    let query = |json| input::<EntryQuery>(json);
    fails(e.entries(&limited, query(json!({ "workspace": "secret-plan" }))), Code::Forbidden);
    fails(e.graph(&limited, Some("secret-plan")), Code::Forbidden);
    fails(e.overview(&limited, Some("secret-plan")), Code::Forbidden);
    fails(e.health(&limited, Some("secret-plan")), Code::Forbidden);
    fails(e.open_session(&limited, input(json!({ "workspace": "secret-plan" }))), Code::Forbidden);
    fails(e.keys(&limited), Code::Forbidden);

    // Lists and counts have only `app` and `shared`.
    let ids: Vec<_> =
        e.entries(&limited, query(json!({ "state": "all" }))).unwrap().items.into_iter().map(|e| e.id).collect();
    assert!(ids.contains(&own) && ids.contains(&shared) && !ids.contains(&entry));
    assert_eq!(e.pages(&limited, PageQuery::default()).unwrap().total, 0);
    assert_eq!(e.changes(&limited, ChangeQuery::default()).unwrap().total, 0);
    let names: Vec<_> = e.workspaces(&limited).unwrap().items.into_iter().map(|w| w.workspace.name).collect();
    assert_eq!(names, ["app", "shared"]);
    let result = e.find(&limited, input(json!({ "q": "falcon", "include_hidden": true }))).unwrap();
    assert!(result.hits.is_empty() && result.hidden == Hidden::default());
    let overview = e.overview(&limited, None).unwrap();
    assert_eq!((overview.counts.pages, overview.counts.expired), (0, 0));
    assert!(e.entry(&limited, &shared).unwrap().cited_by.is_empty());
    let graph = serde_json::to_string(&e.graph(&limited, None).unwrap()).unwrap();
    let activity = serde_json::to_string(&e.activity(&limited, ActivityQuery::default()).unwrap()).unwrap();
    let live = serde_json::to_string(&e.activity_since(&limited, 0).unwrap()).unwrap();
    let sessions = serde_json::to_string(&e.sessions(&limited, SessionQuery::default()).unwrap()).unwrap();
    for text in [graph, activity, live, sessions] {
        assert!(!text.contains("falcon") && !text.contains("secret-plan") && !text.contains(&entry), "{text}");
    }

    // The tools of agents.
    let s = m.open_as(&limited, "app");
    fails(e.read(&limited, input(json!({ "session": s, "items": [entry, "falcon"] }))), Code::NotFound);
    let other = json!({ "session": s, "query": "falcon", "workspace": "secret-plan" });
    fails(e.search(&limited, input(other)), Code::Forbidden);
    let close = json!({ "session": s, "summary": "Done.", "used": [entry] });
    fails(e.close_session(&limited, input(close)), Code::NotFound);
    // `shared` can be read, but not written.
    e.read(&limited, input(json!({ "session": s, "items": [shared] }))).unwrap();
    let save = json!({ "session": s, "type": "note", "title": "T", "content": "C", "shared": true });
    fails(e.save(&limited, input(save)), Code::Forbidden);
}

#[test]
fn a_session_of_two_workspaces_does_not_tell_one_about_the_other() {
    let m = memory();
    let other = m.save(&m.open("other"), "note", "Falcon", "The falcon flies.");
    let s = m.open("app");
    let search = json!({ "session": s, "query": "falcon", "workspace": "other" });
    m.engine.search(&agent("ada"), input(search)).unwrap();
    m.engine.read(&agent("ada"), input(json!({ "session": s, "items": [other] }))).unwrap();
    m.close(&s, &[], &[&other]);
    let limited = actor("lim", ActorKind::Agent, Role::Reader, Some(&["app"]));
    let detail = serde_json::to_string(&m.engine.session(&limited, &s).unwrap()).unwrap();
    assert!(!detail.contains("falcon") && !detail.contains(&other), "{detail}");
    let detail = m.engine.session(&person(), &s).unwrap();
    assert!(detail.activity.iter().any(|a| a.text.as_deref() == Some("misleading: it was wrong")));
}

#[test]
fn keys_name_an_actor_and_are_shown_one_time() {
    let m = memory();
    let new = json!({ "name": "ci", "kind": "agent", "role": "contributor", "workspaces": ["My App"] });
    let key = m.engine.create_key(&person(), input(new.clone())).unwrap();
    assert!(key.secret.starts_with("mm_") && key.secret.len() == 43);
    fails(m.engine.create_key(&person(), input(new)), Code::Exists);
    let owner = json!({ "name": "Owner", "kind": "agent", "role": "reader" });
    fails(m.engine.create_key(&person(), input(owner)), Code::Exists);

    let found = m.engine.actor_for(&key.secret).unwrap();
    assert_eq!(found, actor("ci", ActorKind::Agent, Role::Contributor, Some(&["my-app"])));
    let list = m.engine.keys(&person()).unwrap();
    assert_eq!(list.items[0].last_used_at, Some(START));
    assert!(!serde_json::to_string(&list).unwrap().contains(&key.secret));

    m.engine.remove_key(&person(), &key.key.id).unwrap();
    fails(m.engine.actor_for(&key.secret), Code::Unauthorized);
    fails(m.engine.actor_for(""), Code::Unauthorized);
    fails(m.engine.remove_key(&person(), &key.key.id), Code::NotFound);

    let owner = m.engine.owner_key().unwrap();
    assert_eq!(m.engine.owner_key().unwrap(), owner);
    assert_eq!(m.engine.actor_for(&owner).unwrap(), Actor::owner());
    #[cfg(unix)]
    for file in ["owner.key", "memory.db"] {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(m.dir.path().join(file)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "{file}");
    }
}

#[test]
fn a_shared_item_does_not_tell_who_uses_it_elsewhere() {
    let m = memory();
    let secret = m.open("secret-plan");
    let save = json!({ "session": secret, "type": "fact", "title": "F", "content": "Shared fact.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    m.correct("shared", "A shared correction.", Some(&shared));
    let private = m.save(&secret, "note", "Hidden", "The falcon starts in May.");
    m.page(&secret, "falcon", "The falcon.", &private);
    m.save(&secret, "note", "Hidden", "the falcon starts in may.");
    m.save_topic(&secret, "fact", "One", "The falcon is grey and fast.", Some("a")).unwrap();
    m.save_topic(&secret, "fact", "One", "The falcon is grey and fast.", Some("b")).unwrap();
    let rating = m.open("secret-plan");
    m.close(&rating, &[&shared], &[]);
    // A session of `app` that also worked with the other workspace.
    let app = m.open("app");
    m.close(&app, &[&private], &[]);

    let e = &m.engine;
    let limited = actor("lim", ActorKind::Person, Role::Curator, Some(&["app"]));
    let detail = e.entry(&limited, &shared).unwrap();
    assert_eq!(detail.entry.session, None);
    let from: Vec<_> = detail.evidence.iter().map(|fact| (fact.fact, fact.session.as_ref())).collect();
    assert_eq!(from, [(FactKind::Unused, Some(&app)), (FactKind::Corrected, None)]);
    let sessions = e.sessions(&limited, SessionQuery::default()).unwrap().items;
    assert_eq!(sessions.iter().map(|info| (&info.session.id, info.used)).collect::<Vec<_>>(), [(&app, 0)]);
    let items: Vec<_> = e.session(&limited, &app).unwrap().evidence.into_iter().map(|fact| fact.item).collect();
    assert!(items.contains(&shared) && !items.contains(&private), "{items:?}");

    let dir = m.dir.path().join("out");
    assert_eq!(e.export(&limited, &dir, None).unwrap().workspaces, ["app", "shared"]);
    assert!(!dir.join("secret-plan").exists());
    fails(e.export(&limited, &dir, Some("secret-plan")), Code::Forbidden);

    let show = |value: serde_json::Value| value.to_string();
    let texts = [
        show(serde_json::to_value(e.health(&limited, None).unwrap()).unwrap()),
        show(serde_json::to_value(e.entries(&limited, input(json!({ "state": "all" }))).unwrap()).unwrap()),
        show(serde_json::to_value(e.activity(&limited, ActivityQuery::default()).unwrap()).unwrap()),
        show(serde_json::to_value(e.activity_since(&limited, 0).unwrap()).unwrap()),
        show(serde_json::to_value(detail).unwrap()),
    ];
    for text in texts {
        for hidden in [&secret, &rating, &private, "falcon", "secret-plan"] {
            assert!(!text.contains(hidden), "{hidden} in {text}");
        }
    }
    // The owner sees all of it.
    assert!(!e.health(&person(), None).unwrap().duplicates.is_empty());
    assert_eq!(e.entry(&person(), &shared).unwrap().evidence.len(), 3);
}

#[test]
fn a_key_works_when_its_last_use_cannot_be_written() {
    let m = memory();
    let new = json!({ "name": "ci", "kind": "agent", "role": "reader" });
    let secret = m.engine.create_key(&person(), input(new)).unwrap().secret;
    let used = || m.engine.keys(&person()).unwrap().items[0].last_used_at;
    let other = rusqlite::Connection::open(m.path()).unwrap();

    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let start = std::time::Instant::now();
    m.engine.actor_for(&secret).unwrap();
    assert!(start.elapsed() < std::time::Duration::from_secs(5), "{:?}", start.elapsed());
    other.execute_batch("ROLLBACK").unwrap();
    assert_eq!(used(), None);
    // A different error, as when the disk is full.
    other.execute_batch("CREATE TRIGGER full BEFORE UPDATE ON api_key BEGIN SELECT RAISE(ABORT, 'full'); END").unwrap();
    m.engine.actor_for(&secret).unwrap();
    assert_eq!(used(), None);
    other.execute_batch("DROP TRIGGER full").unwrap();

    // One write in each minute.
    for (seconds, expected) in [(0, 0), (59, 0), (1, 60)] {
        m.clock.advance_ms(seconds * 1000);
        m.engine.actor_for(&secret).unwrap();
        assert_eq!(used(), Some(START + expected * 1000));
    }
}
