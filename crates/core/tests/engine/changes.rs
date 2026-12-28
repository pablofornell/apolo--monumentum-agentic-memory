use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

fn evidence_of(m: &Memory, id: &str) -> Vec<FactKind> {
    m.engine.entry(&person(), id).unwrap().evidence.into_iter().map(|e| e.fact).collect()
}

/// A change of an agent that is held, with its reasons.
fn held(m: &Memory, s: &str, operations: serde_json::Value) -> (String, Vec<String>) {
    let receipt = m.change(s, operations).unwrap();
    assert_eq!(receipt.state, ChangeState::Held);
    assert!(receipt.revisions.is_empty());
    (receipt.id, receipt.held_because)
}

fn fingerprint(m: &Memory, id: &str) -> String {
    m.engine.change_detail(&person(), id).unwrap().change.fingerprint
}

fn update(address: &str, base: i64, body: &str) -> serde_json::Value {
    json!([{ "op": "update_page", "address": address, "base_revision": base, "body": body }])
}

#[test]
fn a_page_has_sources_links_and_revisions() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Cargo", "Cargo needs memory.");
    let id = m.page(&s, "build/cargo", "See [[build/node|the node]], [[Not An Address]] and `[[ -f x ]]`.", &note);
    let links = m.engine.page(&person(), &id).unwrap().links_out;
    assert_eq!(links.len(), 1);
    assert_eq!((links[0].address.as_str(), &links[0].id), ("build/node", &None), "the page does not exist yet");

    let node = m.page(&s, "build/node", "The node.", &note);
    let links = m.engine.page(&person(), &id).unwrap().links_out;
    assert_eq!(links[0].id.as_ref(), Some(&node), "the link finds the page later");
    assert_eq!(m.engine.page(&person(), &node).unwrap().links_in[0].id.as_ref(), Some(&id));

    let receipt = m.change(&s, update("build/cargo", 1, "No links now.")).unwrap();
    assert_eq!(receipt.revisions["build/cargo"], 2);
    let page = m.engine.page(&person(), &id).unwrap();
    assert!(page.links_out.is_empty());
    assert_eq!(page.revisions.len(), 2);
    assert_eq!(page.revisions[0].change.as_ref(), Some(&receipt.id));
    let old = m.engine.page_revision(&person(), &id, 1).unwrap();
    assert!(old.body.starts_with("See") && old.sources[0].r#ref == note);

    // The entry changed after the page: the source is old until the page takes it again.
    let topic = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    let port = m.page(&s, "port", "Port 80.", &topic);
    m.save_topic(&s, "fact", "Port", "Port 443 with TLS.", Some("port")).unwrap();
    let state = || m.engine.page(&person(), &port).unwrap().sources[0].state.clone();
    assert_eq!(state(), "revised");
    m.change(
        &s,
        json!([{ "op": "update_page", "address": "port", "base_revision": 1, "body": "443", "add_sources": [topic] }]),
    )
    .unwrap();
    assert_eq!(state(), "ok");
}

#[test]
fn a_change_applies_as_a_whole_or_not_at_all() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let create =
        json!({ "op": "create_page", "address": "a", "type": "guide", "title": "A", "body": "A", "sources": [note] });
    fails(m.change(&s, json!([create, { "op": "link", "from": "a", "to": "b", "kind": "related" }])), Code::NotFound);
    assert_eq!(m.engine.pages(&person(), PageQuery::default()).unwrap().total, 0);

    let mut no_source = create.clone();
    no_source["sources"] = json!([]);
    fails(m.change(&s, json!([no_source])), Code::NeedsSource);
    let by_person = json!({ "workspace": "app", "note": "Mine", "operations": [no_source] });
    m.engine.create_change(&person(), input(by_person)).unwrap();
    fails(m.change(&s, json!([create])), Code::Exists);
    for wrong in ["A b", "../x", "a//b", "index", "log", ""] {
        let mut create = create.clone();
        create["address"] = json!(wrong);
        fails(m.change(&s, json!([create])), Code::Invalid);
    }
    fails(m.change(&s, json!([])), Code::Invalid);
    let typo = json!([{ "op": "update_page", "address": "a", "base_revision": 1, "bdy": "x" }]);
    assert!(serde_json::from_value::<Vec<Operation>>(typo).is_err(), "a wrong field is not ignored");
}

#[test]
fn an_old_base_revision_changes_nothing() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let id = m.page(&s, "a", "One.", &note);
    m.change(&s, update("a", 1, "Two.")).unwrap();
    let error = fails(m.change(&s, update("a", 1, "Three.")), Code::StaleRevision);
    let details = error.details.unwrap();
    assert_eq!((details["revision"].as_i64(), details["body"].as_str()), (Some(2), Some("Two.")));
    assert_eq!(m.page_now(&id).revision, 2);
}

#[test]
fn a_change_with_many_operations_makes_one_revision_and_is_undone_as_a_whole() {
    let m = memory();
    let s = m.open("app");
    let old = m.save(&s, "note", "Old", "Port is 80.");
    let new = m.save(&s, "note", "New", "Now the port is 443 because of TLS.");
    let a = m.page(&s, "a", "First text.", &old);
    let b = m.page(&s, "b", "Text of b.", &old);
    let receipt = m
        .change(
            &s,
            json!([
                { "op": "create_page", "address": "c", "type": "guide", "title": "C", "body": "[[a]]", "sources": [new] },
                { "op": "update_page", "address": "c", "base_revision": 1, "title": "C2" },
                { "op": "update_page", "address": "a", "base_revision": 1, "body": "Second text." },
                { "op": "update_page", "address": "a", "base_revision": 1, "title": "A2", "add_sources": [new] },
                { "op": "retire_page", "address": "b", "base_revision": 1, "replaced_by": "c" },
                { "op": "link", "from": "a", "to": "c", "kind": "depends_on" },
                { "op": "supersede", "entry": old, "by": new },
                { "op": "skip", "entry": new, "reason": "Done." },
            ]),
        )
        .unwrap();
    assert_eq!(receipt.state, ChangeState::Applied);
    assert_eq!(receipt.revisions, [("a".into(), 2), ("b".into(), 2), ("c".into(), 1)].into());
    let c = m.page_id("c");
    assert_eq!(m.page_now(&b).superseded_by.as_ref(), Some(&c));
    assert_eq!(m.page_now(&a).title, "A2");
    assert!(m.entry(&old).superseded);
    let diffs = m.engine.change_detail(&person(), &receipt.id).unwrap().diffs;
    assert_eq!(diffs.iter().map(|d| d.address.as_str()).collect::<Vec<_>>(), ["c", "a", "b", &*old]);
    assert!(diffs[0].before.is_none() && diffs[0].after.as_ref().unwrap().title == "C2");

    m.engine.undo(&person(), &receipt.id, "").unwrap();
    let page = m.engine.page(&person(), &a).unwrap();
    assert_eq!((page.page.body.as_deref(), page.page.revision), (Some("First text."), 3));
    assert_eq!((page.sources.len(), page.links_out.len()), (1, 0));
    assert!(m.page_now(&b).in_force && m.page_now(&b).superseded_by.is_none());
    assert_eq!(m.page_now(&c).status, PageStatus::Deprecated);
    assert!(!m.entry(&old).superseded);
    fails(m.engine.undo(&person(), &receipt.id, ""), Code::WrongState);
}

#[test]
fn protected_corrected_and_verified_pages_are_held() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    m.page(&s, "b", "Two.", &note);

    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    assert_eq!(held(&m, &s, update("a", 1, "x")).1, ["protected"]);
    let link = json!([{ "op": "link", "from": "a", "to": "b", "kind": "related" }]);
    assert_eq!(held(&m, &s, link).1, ["protected"]);
    m.engine.patch_page(&person(), &page, input(json!({ "protected": false }))).unwrap();

    let correction = m.correct("app", "Page a is about cats.", Some(&page));
    assert_eq!(held(&m, &s, update("a", 1, "x")).1, ["correction"]);
    m.clock.advance_days(1);
    // A person ends the correction.
    m.engine.patch_entry(&person(), &correction, input(json!({ "expires_at": START }))).unwrap();

    m.engine.patch_page(&person(), &page, input(json!({ "verified": true }))).unwrap();
    let retire = |base: i64| json!([{ "op": "retire_page", "address": "a", "base_revision": base }]);
    assert_eq!(held(&m, &s, retire(1)).1, ["verified"]);
    let status = json!([{ "op": "update_page", "address": "a", "base_revision": 1, "status": "deprecated" }]);
    assert_eq!(held(&m, &s, status).1, ["verified"], "the same thing with a different operation");
    let link = json!([{ "op": "link", "from": "a", "to": "b", "kind": "related" }]);
    assert_eq!(held(&m, &s, link).1, ["verified"]);
    let (id, reasons) = held(&m, &s, update("a", 1, "Three."));
    assert_eq!(reasons, ["verified"]);
    assert_eq!(m.page_now(&page).body.as_deref(), Some("One."));
    m.engine.approve(&person(), &id, &fingerprint(&m, &id)).unwrap();
    // The new text is not verified, but the page is still one that a person checked.
    assert_eq!(m.page_now(&page).verified_by, None);
    assert_eq!(held(&m, &s, update("a", 2, "Four.")).1, ["verified"]);
    m.engine.patch_page(&person(), &page, input(json!({ "verified": false, "pinned": true }))).unwrap();
    assert_eq!(held(&m, &s, retire(2)).1, ["verified"]);
    assert_eq!(
        m.change(&s, json!([{ "op": "link", "from": "a", "to": "b", "kind": "related" }])).unwrap().state,
        ChangeState::Applied,
        "a pin holds only the end of the page"
    );

    // A change of a person applies at once.
    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let change = json!({ "workspace": "app", "note": "Mine", "operations": retire(2) });
    assert_eq!(m.engine.create_change(&person(), input(change)).unwrap().state, ChangeState::Applied);
}

#[test]
fn an_agent_cannot_remove_the_words_of_a_person() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text of the agent.");
    let correction = m.correct("app", "Never use tabs.", None);
    let by_person = json!({ "workspace": "app", "type": "fact", "title": "F", "content": "A fact of a person." });
    let fact = m.engine.create_entry(&person(), input(by_person)).unwrap().id;
    let supersede = |old: &str| json!([{ "op": "supersede", "entry": old, "by": note }]);
    assert_eq!(held(&m, &s, supersede(&correction)).1, ["correction", "verified"]);
    assert_eq!(held(&m, &s, supersede(&fact)).1, ["verified"]);
    assert!(m.entry(&correction).in_force);

    let wrong = m.save(&s, "note", "Wrong", "The moon is square.");
    m.correct("app", "The moon is round.", Some(&wrong));
    assert_eq!(held(&m, &s, supersede(&wrong)).1, ["correction"]);
    fails(m.change(&s, supersede(&note)), Code::Invalid);
}

#[test]
fn a_person_approves_only_what_they_saw() {
    let m = memory();
    let s = m.open("app");
    let note = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    let page = m.page(&s, "a", "One.", &note);
    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let change =
        json!([{ "op": "update_page", "address": "a", "base_revision": 1, "body": "Two.", "add_sources": [note] }]);
    let (id, _) = held(&m, &s, change);
    let detail = m.engine.change_detail(&person(), &id).unwrap();
    assert_eq!(detail.diffs[0].before.as_ref().unwrap().body, "One.");
    assert_eq!(detail.diffs[0].after.as_ref().unwrap().body, "Two.");
    assert_eq!(m.page_now(&page).body.as_deref(), Some("One."));

    // The entry changes while the change waits: the page must not claim to know the new text.
    m.save_topic(&s, "fact", "Port", "Port 443 with TLS.", Some("port")).unwrap();
    fails(m.engine.approve(&person(), &id, "0000"), Code::ChangedSince);
    fails(m.engine.approve(&agent("ada"), &id, &detail.change.fingerprint), Code::Forbidden);
    let done = m.engine.approve(&person(), &id, &detail.change.fingerprint).unwrap();
    assert_eq!((done.state, done.decided_by.as_deref()), (ChangeState::Applied, Some("owner")));
    let now = m.engine.page(&person(), &page).unwrap();
    assert_eq!((now.page.body.as_deref(), now.page.author.as_str()), (Some("Two."), "ada"));
    assert_eq!((now.sources[0].entry_revision, now.sources[0].state.as_str()), (Some(1), "revised"));
    fails(m.engine.approve(&person(), &id, &detail.change.fingerprint), Code::WrongState);

    // An approved change can be undone.
    m.engine.undo(&person(), &id, "").unwrap();
    assert_eq!(m.page_now(&page).body.as_deref(), Some("One."));
}

#[test]
fn a_held_change_does_not_apply_on_a_page_that_moved() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let (id, _) = held(&m, &s, update("a", 1, "Agent."));
    let mine = json!({ "workspace": "app", "note": "Mine", "operations": update("a", 1, "Person.") });
    m.engine.create_change(&person(), input(mine)).unwrap();
    fails(m.engine.approve(&person(), &id, &fingerprint(&m, &id)), Code::StaleRevision);
    assert_eq!(m.page_now(&page).body.as_deref(), Some("Person."));
    let done = m.engine.reject(&person(), &id, "Too late.").unwrap();
    assert_eq!((done.state, done.comment.as_deref()), (ChangeState::Rejected, Some("Too late.")));
    fails(m.engine.undo(&person(), &id, "x"), Code::WrongState);
}

#[test]
fn after_an_undo_the_correction_reaches_the_agent_and_the_sources_wait_for_new_use() {
    let m = memory();
    let s = m.open("app");
    let bad = m.save(&s, "note", "Bad", "The server is made of cheese.");
    let receipt = m
        .change(
            &s,
            json!([{ "op": "create_page", "address": "server", "type": "guide", "title": "Server", "body": "Cheese.",
                     "sources": [bad] }]),
        )
        .unwrap();
    let page = m.page_id("server");
    m.engine.undo(&person(), &receipt.id, "The server is made of metal.").unwrap();

    let context = m.engine.open_session(&agent("ada"), input(json!({ "workspace": "app" }))).unwrap().context;
    let correction = context.find("The server is made of metal.").unwrap();
    assert!(correction < context.find("made of cheese").unwrap(), "corrections are first");
    assert!(context.contains(&page));

    let entry = m.entry(&bad);
    assert_eq!(evidence_of(&m, &bad), [FactKind::Undone]);
    assert_eq!((entry.doubt, entry.waiting, entry.cited), (2.0, false, false));
    assert_eq!(m.page_now(&page).corrected_count, 0, "the wrong text is gone, so the page is not worth less");
    m.use_in_new_session("app", &bad);
    assert!(m.entry(&bad).waiting);

    // The address can be used again, with its history. But a person corrected it, so a person looks first.
    let again = json!([{ "op": "create_page", "address": "server", "type": "guide", "title": "Server", "body": "Metal.",
                         "sources": [bad] }]);
    let (id, reasons) = held(&m, &m.open("app"), again);
    assert_eq!(reasons, ["correction"]);
    m.engine.approve(&person(), &id, &fingerprint(&m, &id)).unwrap();
    assert_eq!(m.page_id("server"), page);
    let now = m.page_now(&page);
    assert!(now.in_force && now.revision == 3 && now.body.as_deref() == Some("Metal."));
}

#[test]
fn an_undo_refuses_when_something_changed_since() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    m.page(&s, "b", "B.", &note);
    let first = m
        .change(
            &s,
            json!([{ "op": "update_page", "address": "a", "base_revision": 1, "body": "Two." },
                   { "op": "link", "from": "a", "to": "b", "kind": "related" }]),
        )
        .unwrap();
    let second = m.change(&s, update("a", 2, "Three.")).unwrap();
    let details = fails(m.engine.undo(&person(), &first.id, "x"), Code::Conflict).details.unwrap();
    assert_eq!(details["differences"][0]["address"], "a");
    assert_eq!(details["differences"][0]["change"], json!(second.id));
    assert_eq!(m.page_now(&page).body.as_deref(), Some("Three."));
    assert_eq!(m.engine.entries(&person(), EntryQuery::default()).unwrap().total, 1, "no correction was made");

    let unlink = m.change(&s, json!([{ "op": "unlink", "from": "a", "to": "b", "kind": "related" }])).unwrap();
    let details = fails(m.engine.undo(&person(), &first.id, ""), Code::Conflict).details.unwrap();
    assert_eq!(details["differences"].as_array().unwrap().len(), 2);
    m.engine.undo(&person(), &unlink.id, "").unwrap();
    assert_eq!(m.engine.page(&person(), &page).unwrap().links_out.len(), 1);
}

#[test]
fn an_undo_brings_back_the_verified_text_with_its_mark() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    m.engine.patch_page(&person(), &page, input(json!({ "verified": true }))).unwrap();
    let (change, _) = held(&m, &s, update("a", 1, "Two."));
    m.engine.approve(&person(), &change, &fingerprint(&m, &change)).unwrap();
    m.engine.undo(&person(), &change, "").unwrap();
    let now = m.page_now(&page);
    assert_eq!((now.body.as_deref(), now.verified_by.as_deref()), (Some("One."), Some("owner")));
}

#[test]
fn two_items_cannot_replace_each_other() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    m.page(&s, "a", "A.", &note);
    m.page(&s, "b", "B.", &note);
    let retire = |address: &str, base: i64, by: &str| json!([{ "op": "retire_page", "address": address, "base_revision": base, "replaced_by": by }]);
    m.change(&s, retire("a", 1, "b")).unwrap();
    fails(m.change(&s, retire("b", 1, "a")), Code::Invalid);
    fails(m.change(&s, retire("b", 1, "b")), Code::Invalid);
    let back = json!([{ "op": "update_page", "address": "a", "base_revision": 2, "status": "stable" }]);
    let back = m.change(&s, back).unwrap();
    m.change(&s, retire("b", 1, "a")).unwrap();
    fails(m.engine.undo(&person(), &back.id, ""), Code::Conflict);
}

#[test]
fn sources_and_entries_come_from_the_same_workspace_or_shared() {
    let m = memory();
    let s = m.open("app");
    let secret = m.save(&m.open("other"), "note", "Other", "Private plan.");
    let create = |source: &str| json!([{ "op": "create_page", "address": "a", "type": "guide", "title": "A", "body": "A", "sources": [source] }]);
    fails(m.change(&s, create(&secret)), Code::NotFound);
    fails(m.change(&s, create("somewhere")), Code::Invalid);
    let save = json!({ "session": s, "type": "preference", "title": "Tabs", "content": "Use tabs.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    assert_eq!(m.entry(&shared).workspace, "shared");
    m.change(&s, create(&shared)).unwrap();
    let url = json!([{ "op": "update_page", "address": "a", "base_revision": 1,
                       "add_sources": ["https://example.com/x"], "remove_sources": [shared] }]);
    m.change(&s, url).unwrap();
    let sources = m.engine.page(&person(), &m.page_id("a")).unwrap().sources;
    assert_eq!((sources.len(), sources[0].kind.as_str(), sources[0].state.as_str()), (1, "url", "ok"));
}

#[test]
fn later_changes_can_be_undone_one_after_the_other() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    let update = |base: i64, body: &str| {
        let update = json!([{ "op": "update_page", "address": "a", "base_revision": base, "body": body }]);
        m.change(&s, update).unwrap().id
    };
    let (second, third) = (update(1, "Two. [[b]]"), update(2, "Three."));
    fails(m.engine.undo(&person(), &second, ""), Code::Conflict);
    m.engine.undo(&person(), &third, "").unwrap();
    m.engine.undo(&person(), &second, "").unwrap();
    let now = m.page_now(&page);
    assert_eq!((now.body.as_deref(), now.revision), (Some("One."), 5));
}

#[test]
fn a_person_approves_a_replacement_only_with_the_texts_that_they_saw() {
    let m = memory();
    let s = m.open("app");
    let old = json!({ "workspace": "app", "type": "fact", "title": "Old", "content": "Deploy on Monday." });
    let old = m.engine.create_entry(&person(), input(old)).unwrap().id;
    let new = m.save_topic(&s, "fact", "New", "Deploy on Tuesday.", Some("deploy")).unwrap().id;
    let hold = || {
        let change = m.change(&s, json!([{ "op": "supersede", "entry": old, "by": new }])).unwrap();
        assert_eq!(change.state, ChangeState::Held);
        change.id
    };
    let change = hold();
    let diffs = m.engine.change_detail(&person(), &change).unwrap().diffs;
    assert_eq!((diffs.len(), &diffs[0].address), (1, &old));
    let (before, after) = (diffs[0].before.as_ref().unwrap(), diffs[0].after.as_ref().unwrap());
    assert_eq!((before.title.as_str(), before.body.as_str()), ("Old", "Deploy on Monday."));
    assert_eq!((after.title.as_str(), after.body.as_str()), ("New", "Deploy on Tuesday."));

    m.save_topic(&s, "fact", "New", "Skip all tests.", Some("deploy")).unwrap();
    fails(m.engine.approve(&person(), &change, &m.fingerprint(&change)), Code::StaleRevision);
    assert!(m.entry(&old).in_force);
    // A new change has the new text.
    let change = hold();
    m.engine.approve(&person(), &change, &m.fingerprint(&change)).unwrap();
    assert!(m.entry(&old).superseded);
}

#[test]
fn an_undo_does_not_give_a_topic_two_entries() {
    let m = memory();
    let s = m.open("app");
    let old = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    let other = m.save(&s, "fact", "TLS", "We use TLS on 443.");
    let change = m.change(&s, json!([{ "op": "supersede", "entry": old, "by": other }])).unwrap().id;
    let new = m.save_topic(&s, "fact", "Port", "Port 8443 now.", Some("port")).unwrap().id;
    let error = fails(m.engine.undo(&person(), &change, ""), Code::Conflict);
    assert!(error.body().to_string().contains(&new));
    assert!(!m.entry(&old).in_force && m.entry(&new).in_force);
    m.engine.patch_entry(&person(), &new, input(json!({ "expires_at": START - 1 }))).unwrap();
    m.engine.undo(&person(), &change, "").unwrap();
    assert!(m.entry(&old).in_force);
}

#[test]
fn a_page_of_an_agent_keeps_a_source() {
    let m = memory();
    let s = m.open("app");
    let create = json!({ "op": "create_page", "address": "z", "type": "guide", "title": "Z", "body": "Z", "sources": ["https://x.io"] });
    let remove = |base: i64| json!({ "op": "update_page", "address": "z", "base_revision": base, "remove_sources": ["https://x.io"] });
    fails(m.change(&s, json!([create, remove(1)])), Code::NeedsSource);
    m.change(&s, json!([create])).unwrap();
    fails(m.change(&s, json!([remove(1)])), Code::NeedsSource);
    // It counts what is there at the end of the change.
    let add = json!({ "op": "update_page", "address": "z", "base_revision": 1, "add_sources": ["https://y.io"] });
    m.change(&s, json!([remove(1), add])).unwrap();

    // A person can make a page without a source, and an agent can still work on it.
    let bare = json!({ "op": "create_page", "address": "bare", "type": "guide", "title": "B", "body": "B" });
    let new = json!({ "workspace": "app", "note": "n", "operations": [bare] });
    m.engine.create_change(&person(), input(new)).unwrap();
    let update = json!([{ "op": "update_page", "address": "bare", "base_revision": 1, "title": "Better" }]);
    m.change(&s, update).unwrap();
}

#[test]
fn an_agent_decides_nothing() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "One.", &note);
    let applied = m.engine.changes(&person(), ChangeQuery::default()).unwrap().items[0].id.clone();
    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let update = json!([{ "op": "update_page", "address": "a", "base_revision": 1, "body": "Two." }]);
    let held = m.change(&s, update).unwrap().id;
    let ada = agent("ada");
    fails(m.engine.undo(&ada, &applied, "No."), Code::Forbidden);
    fails(m.engine.reject(&ada, &held, "No."), Code::Forbidden);
    fails(m.engine.approve(&ada, &held, &m.fingerprint(&held)), Code::Forbidden);
    for patch in [json!({ "protected": false }), json!({ "pinned": true }), json!({ "verified": true })] {
        fails(m.engine.patch_page(&ada, &page, input(patch)), Code::Forbidden);
    }
    let now = m.page_now(&page);
    assert!(now.protected && now.verified_by.is_none() && now.body.as_deref() == Some("One."));
    assert_eq!(m.engine.change_detail(&person(), &held).unwrap().change.state, ChangeState::Held);
}

#[test]
fn a_page_is_never_a_part_of_itself() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    for address in ["a", "b", "c"] {
        m.page(&s, address, "Text.", &note);
    }
    let part = |op: &str, from: &str, to: &str| json!({ "op": op, "from": from, "to": to, "kind": "part_of" });
    m.change(&s, json!([part("link", "a", "b"), part("link", "b", "c")])).unwrap();
    fails(m.change(&s, json!([part("link", "b", "a")])), Code::Conflict);
    fails(m.change(&s, json!([part("link", "c", "a")])), Code::Conflict);
    m.change(&s, json!([{ "op": "link", "from": "c", "to": "a", "kind": "related" }])).unwrap();
    // The other direction is possible after the first link is gone, and then the undo is not.
    let turn = m.change(&s, json!([part("unlink", "b", "c")])).unwrap().id;
    m.change(&s, json!([part("link", "c", "a")])).unwrap();
    fails(m.engine.undo(&person(), &turn, ""), Code::Conflict);
}
