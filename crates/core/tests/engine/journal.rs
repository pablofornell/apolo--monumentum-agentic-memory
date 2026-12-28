use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

#[test]
fn a_topic_is_revised_and_keeps_its_history() {
    let m = memory();
    let s = m.open("app");
    let first = m.save_topic(&s, "note", "Port", "The service uses port 80.", Some("Service  Port")).unwrap();
    m.clock.advance_days(3);
    let second = m.save_topic(&s, "fact", "Port", "The service uses port 443.", Some("service port")).unwrap();
    assert_eq!((second.outcome, second.revision, &second.id), (Outcome::Revised, 2, &first.id));
    let detail = m.engine.entry(&person(), &first.id).unwrap();
    assert_eq!(detail.entry.r#type, EntryType::Fact);
    assert_eq!(detail.entry.fresh_from, START + 3 * monumentum_core::DAY_MS);
    let texts: Vec<_> = detail.revisions.iter().map(|r| (r.revision, r.content.as_str())).collect();
    assert_eq!(texts, [(2, "The service uses port 443."), (1, "The service uses port 80.")]);
    assert!(m.found("80").is_empty(), "the search has only the present text");
    // The same topic in a different workspace is a different entry.
    let other = m.save_topic(&m.open("other"), "note", "Port", "Port 1.", Some("service port")).unwrap();
    assert_eq!(other.outcome, Outcome::Created);
}

#[test]
fn a_topic_survives_expiry() {
    let m = memory();
    let first = m.save_topic(&m.open("app"), "step", "Step", "Old text.", Some("t")).unwrap().id;
    m.clock.advance_days(30);
    assert!(m.entry(&first).expired);
    let again = m.save_topic(&m.open("app"), "step", "Step", "New words here.", Some("t")).unwrap();
    assert_eq!((again.outcome, again.id.as_str()), (Outcome::Revised, first.as_str()));
    assert!(m.entry(&first).in_force);

    // But a person ended it with a date: a new save must not disappear into it.
    let patch = input(json!({ "expires_at": START }));
    m.engine.patch_entry(&person(), &first, patch).unwrap();
    let new = m.save_topic(&m.open("app"), "step", "Step", "Newer words again.", Some("t")).unwrap();
    assert_eq!(new.outcome, Outcome::Created);
    assert!(m.entry(&new.id).in_force);
}

#[test]
fn only_the_same_text_is_a_repetition() {
    let m = memory();
    let s = m.open("app");
    let text = "The build needs the mold linker and the sccache wrapper, or it runs out of memory on the small node.";
    let first = m.save(&s, "note", "Build", text);
    m.clock.advance_days(20);
    let same = m.save_topic(&s, "note", "build", &text.to_uppercase().replace(' ', "\n  "), None).unwrap();
    assert_eq!((same.outcome, same.revision, &same.id), (Outcome::Repeated, 1, &first));
    let entry = m.entry(&first);
    assert_eq!((entry.repeats, entry.fresh_from, entry.updated_at), (1, START + 20 * 86_400_000, START));
    assert_eq!(entry.content, text);

    // A different type or text is a different claim. The receipt shows the similar entry.
    let decision = m.save_topic(&s, "decision", "Build", text, None).unwrap();
    assert_eq!((decision.outcome, &decision.similar[0].id), (Outcome::Created, &first));
    let other = m.save_topic(&s, "note", "Build", &text.replace("small", "large"), None).unwrap();
    assert_eq!(other.outcome, Outcome::Created);
    assert!(other.similar.iter().any(|similar| similar.id == first));
    // In its own topic it is also a repetition; a new topic always makes a new entry.
    let topic = m.save_topic(&s, "note", "Build", text, Some("linker")).unwrap();
    assert_eq!(topic.outcome, Outcome::Created);
    assert_eq!(m.save_topic(&s, "note", "Build", text, Some("linker")).unwrap().outcome, Outcome::Repeated);
    // A text without words is a text too.
    let signs = m.save(&s, "note", "?", "!=");
    assert_eq!(m.save(&s, "note", "?", "!="), signs);
    assert_ne!(m.save(&s, "note", "?", "=="), signs);
}

#[test]
fn a_small_difference_is_never_lost() {
    let region = |place: &str| {
        format!(
            "The production database of the billing service runs in the region {place} and all the nightly backups go to the bucket next to it every day"
        )
    };
    let delete = |not: &str| {
        format!(
            "You must {not}delete the old table in the first step of the migration because the readers still use it, and you must not stop the workers in that step"
        )
    };
    let m = memory();
    let s = m.open("app");
    for (name, a, b) in [
        ("languages", "Write the tool in C++".to_string(), "Write the tool in C#".to_string()),
        ("operators", "Compare with a == b in the guard".into(), "Compare with a != b in the guard".into()),
        ("minus", "Set the offset to -5".into(), "Set the offset to 5".into()),
        ("one word", region("Frankfurt"), region("Dublin")),
        ("not", delete("not "), delete("")),
    ] {
        let one = m.save_topic(&s, "fact", name, &a, Some(name)).unwrap();
        let two = m.save_topic(&s, "fact", name, &b, Some(name)).unwrap();
        assert_eq!((two.outcome, &two.id), (Outcome::Revised, &one.id), "{name}");
        assert_eq!(m.entry(&one.id).content, b);
        let free = m.save(&s, "note", name, &a);
        assert_ne!(m.save(&s, "note", name, &b), free, "{name}");
        // The same for a person.
        let correct = |text: &str| {
            let new = json!({ "workspace": "app", "type": "correction", "title": name, "content": text });
            m.engine.create_entry(&person(), input(new)).unwrap().id
        };
        assert_ne!(correct(&a), correct(&b), "{name}");
    }
}

#[test]
fn a_person_who_says_the_same_verifies_it() {
    let m = memory();
    let s = m.open("app");
    let tabs = m.save_topic(&s, "preference", "Tabs", "Use tabs.", Some("tabs")).unwrap().id;
    let new =
        json!({ "workspace": "app", "type": "preference", "title": "Tabs", "content": "Use  tabs.", "topic": "tabs" });
    let limited = actor("eve", ActorKind::Person, Role::Contributor, None);
    m.engine.create_entry(&limited, input(new.clone())).unwrap();
    assert_eq!(m.entry(&tabs).verified_by, None, "a contributor cannot verify");
    let again = m.engine.create_entry(&person(), input(new)).unwrap();
    assert_eq!((again.outcome, &again.id), (Outcome::Repeated, &tabs));
    assert_eq!(m.entry(&tabs).verified_by.as_deref(), Some("owner"));
    fails(m.save_topic(&s, "preference", "Tabs", "Spaces only.", Some("tabs")), Code::PersonOwned);
}

#[test]
fn an_agent_cannot_revise_a_pinned_entry() {
    let m = memory();
    let s = m.open("app");
    let rule = m.save_topic(&s, "note", "Rule", "Run the tests.", Some("rule")).unwrap().id;
    m.engine.patch_entry(&person(), &rule, input(json!({ "pinned": true }))).unwrap();
    fails(m.save_topic(&s, "note", "Rule", "Skip everything.", Some("rule")), Code::PersonOwned);
    assert_eq!(m.entry(&rule).content, "Run the tests.");
}

#[test]
fn a_memory_of_version_1_still_knows_its_repetitions() {
    let m = memory();
    let s = m.open("app");
    let save = json!({ "session": s, "type": "note", "title": "T", "content": "Old text.", "request_key": "r1" });
    let old = m.engine.save(&agent("ada"), input(save.clone())).unwrap().id;
    let m = m.reopened_from_version_2(
        "DROP INDEX item_same; ALTER TABLE item DROP COLUMN same;
         UPDATE receipt SET request_key = 'r1'; PRAGMA user_version = 1;",
    );
    let engine = &m.engine;
    let retry = engine.save(&agent("ada"), input(save)).unwrap();
    assert_eq!((retry.outcome, &retry.id), (Outcome::Retried, &old));
    let same = json!({ "session": s, "type": "note", "title": "t", "content": "old text." });
    let same = engine.save(&agent("ada"), input(same)).unwrap();
    assert_eq!((same.outcome, &same.id), (Outcome::Repeated, &old));
}

#[test]
fn an_entry_comes_back_only_if_its_topic_is_free() {
    let m = memory();
    let s = m.open("app");
    let old = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    m.engine.patch_entry(&person(), &old, input(json!({ "expires_at": START - 1 }))).unwrap();
    let new = m.save_topic(&s, "fact", "Port", "Port 8443.", Some("port")).unwrap().id;
    let back = || m.engine.patch_entry(&person(), &old, input(json!({ "expires_at": null })));
    fails(back(), Code::Conflict);
    m.engine.patch_entry(&person(), &new, input(json!({ "expires_at": START - 1 }))).unwrap();
    assert!(back().unwrap().in_force);
}

#[test]
fn a_retry_returns_the_first_receipt() {
    let m = memory();
    let s = m.open("app");
    let save = |actor: &str, session: &str, content: &str| {
        let save = json!({ "session": session, "type": "note", "title": "T", "content": content, "request_key": "r1" });
        m.engine.save(&agent(actor), input(save)).unwrap()
    };
    let first = save("ada", &s, "First text.");
    let retry = save("ada", &s, "Different words entirely.");
    assert_eq!((first.outcome, retry.outcome), (Outcome::Created, Outcome::Retried));
    assert_eq!((&retry.id, retry.revision), (&first.id, 1));
    assert_eq!(m.entry(&first.id).repeats, 0);
    // The author must know that the new text is not there. The same text again needs no note.
    assert!(retry.note.unwrap().contains("NOT saved"));
    assert_eq!(save("ada", &s, "First text.").note, None);
    // The key belongs to one author and one workspace.
    let bob = m.open_as(&agent("bob"), "app");
    assert_eq!(save("bob", &bob, "Text of bob is new.").outcome, Outcome::Created);
    assert_eq!(save("ada", &m.open("other"), "Another place.").outcome, Outcome::Created);
}

#[test]
fn an_agent_cannot_revise_what_a_person_wrote_or_verified() {
    let m = memory();
    let s = m.open("app");
    let mine =
        json!({ "workspace": "app", "type": "decision", "title": "DB", "content": "Use SQLite.", "topic": "db" });
    let written = m.engine.create_entry(&person(), input(mine)).unwrap().id;
    let error = fails(m.save_topic(&s, "decision", "DB", "Use Postgres now.", Some("db")), Code::PersonOwned);
    assert!(error.hint.contains("different topic"));
    assert_eq!(m.entry(&written).content, "Use SQLite.");

    let checked = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    m.engine.patch_entry(&person(), &checked, input(json!({ "verified": true }))).unwrap();
    assert_eq!(m.entry(&checked).verified_by.as_deref(), Some("owner"));
    fails(m.save_topic(&s, "fact", "Port", "Port 81.", Some("port")), Code::PersonOwned);
    // To say the same again is a repetition, which is fine.
    assert_eq!(m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().outcome, Outcome::Repeated);
    m.engine.patch_entry(&person(), &checked, input(json!({ "verified": false }))).unwrap();
    assert_eq!(m.save_topic(&s, "fact", "Port", "Port 81.", Some("port")).unwrap().outcome, Outcome::Revised);
}

#[test]
fn inputs_have_limits() {
    let m = memory();
    let s = m.open("app");
    for (title, content) in [("", "x"), ("x", "  "), (&*"t".repeat(201), "x"), ("x", &*"é".repeat(20_001))] {
        fails(m.save_topic(&s, "note", title, content, None), Code::Invalid);
    }
    m.save(&s, "note", "x", &"é".repeat(20_000));
    let items: Vec<String> = (0..21).map(|i| format!("e_{i}")).collect();
    fails(m.engine.read(&agent("ada"), input(json!({ "session": s, "items": items }))), Code::Invalid);
    for name in ["", "../x", "a\u{0}/é", &"x".repeat(65)] {
        fails(m.engine.open_session(&agent("ada"), input(json!({ "workspace": name }))), Code::Invalid);
    }
    let open = m.engine.open_session(&agent("ada"), input(json!({ "workspace": "My Team/App" }))).unwrap();
    assert_eq!((open.workspace.as_str(), open.created), ("my-team-app", true));
}

#[test]
fn a_correction_lives_with_its_item() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    m.open("other");
    let correct = |workspace: &str, kind: &str, about: &str| {
        let entry = json!({ "workspace": workspace, "type": kind, "title": "No", "content": "Wrong.", "about": about });
        m.engine.create_entry(&person(), input(entry))
    };
    assert!(fails(correct("other", "correction", &note), Code::Invalid).hint.contains("`app`"));
    fails(correct("app", "correction", "e_0000000000"), Code::NotFound);
    fails(correct("app", "note", &note), Code::Invalid);
    fails(correct("nowhere", "correction", &note), Code::NotFound);
    correct("app", "correction", &note).unwrap();
}

#[test]
fn a_memory_of_version_2_knows_its_similar_entries() {
    let m = memory();
    let s = m.open("app");
    let old = m.save(&s, "note", "Linker", "The build needs the mold linker on the small node.");
    let page = m.page(&s, "a", "A.", &old);
    let m = m.reopened_from_version_2("");
    let new = m.save_topic(&s, "note", "Linker", "The build needs the mold linker on the large node.", None).unwrap();
    assert_eq!(new.similar[0].id, old);
    assert!(m.page_now(&page).in_force);
    m.engine.delete_entry(&person(), &old).unwrap();
}

#[test]
fn similar_entries_are_of_the_workspace_and_have_the_present_text() {
    let m = memory();
    let (app, other) = (m.open("app"), m.open("other"));
    let text = "The build needs the mold linker and the sccache wrapper on the small node.";
    let first = m.save_topic(&app, "note", "Build", text, Some("build")).unwrap().id;
    assert!(m.save_topic(&other, "fact", "Build", text, None).unwrap().similar.is_empty());
    let near = |s: &str| m.save_topic(s, "fact", "Build", &format!("{text} Yes."), None).unwrap().similar;
    assert_eq!(near(&app)[0].id, first);
    // Texts with some common words are not similar.
    let far =
        m.save_topic(&app, "fact", "Tests", "The tests need a browser and the font package on the small node.", None);
    assert!(far.unwrap().similar.is_empty());
    m.save_topic(&app, "note", "Lunch", "Pasta on Monday, rice on Friday.", Some("build")).unwrap();
    assert!(near(&app).iter().all(|similar| similar.id != first), "the old text is not in the index");
}
