use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

const SECRET: &str = "Zebrafinch";

#[test]
fn a_deleted_entry_leaves_no_text_in_the_files() {
    let m = memory();
    let s = m.open("app");
    let other = m.save(&s, "fact", "Other", "The heron stays.");
    // The text is in an old revision, in the present one, and in the receipt of a save that is similar to it.
    let topic = |text: &str| m.save_topic(&s, "fact", &format!("Title {SECRET}"), text, Some("t")).unwrap().id;
    let id = topic(&format!("Long text of the old {SECRET} number one."));
    assert_eq!(topic(&format!("Long text of the new {SECRET} number one.")), id);
    let near = json!({ "session": s, "type": "note", "title": "Title", "request_key": "k",
                       "content": "Long text of the new number one." });
    let near = m.engine.save(&agent("ada"), input(near)).unwrap();
    assert_eq!(near.similar[0].id, id);
    let page = m.page(&s, "a", "Nothing special.", &id);
    let replace = m.change(&s, json!([{ "op": "supersede", "entry": other, "by": id }])).unwrap().id;
    let correction = m.correct("app", "It is wrong.", Some(&id));
    let reader = m.open("app");
    m.close(&reader, &[], &[&id]);
    assert!(!m.files_with(SECRET).is_empty());

    fails(m.engine.delete_entry(&agent("ada"), &id), Code::Forbidden);
    fails(m.engine.delete_page(&person(), &id), Code::NotFound);
    m.engine.delete_entry(&person(), &id).unwrap();
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    fails(m.engine.entry(&person(), &id), Code::NotFound);
    assert!(m.find(SECRET, true).hits.is_empty() && !m.find("heron", true).hits.is_empty());

    // What it replaced does not come back, but a person can bring it back.
    let entry = m.entry(&other);
    assert!(entry.expired && !entry.superseded);
    m.engine.patch_entry(&person(), &other, input(json!({ "expires_at": null }))).unwrap();
    assert!(m.entry(&other).in_force);
    // The correction and the page stay. The page says that its source is gone.
    assert_eq!(m.entry(&correction).about, Some(id.clone()));
    let detail = m.engine.page(&person(), &page).unwrap();
    assert_eq!((detail.sources[0].state.as_str(), detail.page.in_force), ("deleted", true));
    let stale = m.engine.health(&person(), None).unwrap().stale_sources;
    assert!(stale.iter().any(|finding| finding.detail.contains("was deleted")));
    m.change(&s, json!([{ "op": "update_page", "address": "a", "base_revision": 1, "body": "Two." }])).unwrap();
    // The change that used it cannot be undone. One that only cites it can.
    let change = m.engine.change_detail(&person(), &replace).unwrap();
    assert!(change.change.erased && change.diffs.is_empty() && change.change.operations.is_empty());
    fails(m.engine.undo(&person(), &replace, ""), Code::WrongState);
    let last = m.engine.activity(&person(), ActivityQuery::default()).unwrap().items;
    let row = last.iter().find(|row| row.action == ActionKind::Delete).unwrap();
    assert_eq!((&row.items, &row.text), (&vec![id], &None));
}

#[test]
fn a_change_that_cites_a_deleted_entry_can_be_undone() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let create =
        json!([{ "op": "create_page", "address": "a", "type": "guide", "title": "A", "body": "A", "sources": [note] }]);
    let change = m.change(&s, create).unwrap().id;
    m.engine.delete_entry(&person(), &note).unwrap();
    m.engine.undo(&person(), &change, "").unwrap();
    assert_eq!(m.page_now(&m.page_id("a")).status, PageStatus::Deprecated);
}

#[test]
fn a_deleted_page_goes_from_its_changes() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let create = |address: &str, body: &str| json!({ "op": "create_page", "address": address, "type": "guide", "title": "T", "body": body, "sources": [note] });
    let both = m.change(&s, json!([create("a", SECRET), create("b", "The heron stays.")])).unwrap().id;
    let page = m.page_id("a");
    let b = m.page_id("b");
    m.change(&s, json!([{ "op": "retire_page", "address": "b", "base_revision": 1, "replaced_by": "a" }])).unwrap();
    m.engine.patch_page(&person(), &page, input(json!({ "protected": true }))).unwrap();
    let update = json!([{ "op": "update_page", "address": "A", "base_revision": 1, "body": format!("More {SECRET}") }]);
    let held = m.change(&s, update).unwrap();
    assert_eq!(held.state, ChangeState::Held);

    m.engine.delete_page(&person(), &page).unwrap();
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    let detail = m.engine.change_detail(&person(), &both).unwrap();
    assert!(detail.change.erased && detail.diffs.len() == 1 && detail.diffs[0].address == "b");
    let detail = m.engine.change_detail(&person(), &held.id).unwrap().change;
    assert_eq!((detail.state, detail.erased), (ChangeState::Rejected, true));
    let old = m.page_now(&b);
    assert_eq!((old.status, old.superseded_by), (PageStatus::Deprecated, None));
    // The entry waits for a page again, and the address is free.
    m.change(&s, json!([create("a", "New.")])).unwrap();
    assert_ne!(m.page_id("a"), page);
    m.context("app");
}

#[test]
fn a_deleted_summary_is_also_gone_from_its_session() {
    let m = memory();
    let s = m.open("app");
    let close = json!({ "session": s, "summary": format!("Worked on {SECRET}.") });
    let summary = m.engine.close_session(&agent("ada"), input(close)).unwrap().summary.unwrap();
    m.engine.delete_entry(&person(), &summary).unwrap();
    assert_eq!(m.engine.session(&person(), &s).unwrap().session.summary, None);
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
}

#[test]
fn a_deleted_workspace_goes_with_all_that_is_in_it() {
    let m = memory();
    let s = m.open("typo");
    let note = m.save(&s, "note", SECRET, "Text.");
    let page = m.page(&s, "a", "See [[b]].", &note);
    m.correct("typo", "Wrong.", Some(&page));
    let old = m.save(&s, "note", "Old", "Older text.");
    m.change(&s, json!([{ "op": "supersede", "entry": old, "by": note }])).unwrap();
    let save = json!({ "session": s, "type": "fact", "title": "Heron", "content": "It stays.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    m.close(&s, &[], &[]);
    let keep = m.save(&m.open("app"), "note", "Keep", "Falcon.");

    let limited = actor("eve", ActorKind::Person, Role::Curator, Some(&["app"]));
    fails(m.engine.delete_workspace(&limited, "typo"), Code::Forbidden);
    fails(m.engine.delete_workspace(&agent("ada"), "typo"), Code::Forbidden);
    fails(m.engine.delete_workspace(&person(), "shared"), Code::Invalid);
    fails(m.engine.delete_workspace(&person(), "nowhere"), Code::NotFound);
    m.engine.delete_workspace(&person(), "typo").unwrap();

    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    let names: Vec<_> = m.engine.workspaces(&person()).unwrap().items.into_iter().map(|w| w.workspace.name).collect();
    assert_eq!(names, ["app", "shared"]);
    assert_eq!(m.entry(&shared).session, None);
    assert!(m.entry(&keep).in_force && m.find("falcon", false).hits.len() == 1);
    fails(m.engine.session(&person(), &s), Code::NotFound);
    let rows = m.engine.activity(&person(), ActivityQuery::default()).unwrap().items;
    let of_it: Vec<_> = rows.iter().filter(|row| row.workspace == "typo").collect();
    assert_eq!((of_it.len(), of_it[0].action), (1, ActionKind::Delete));
    assert!(m.engine.open_session(&agent("ada"), input(json!({ "workspace": "typo" }))).unwrap().created);
}

#[test]
fn a_deleted_correction_takes_the_comment_of_its_undo() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "A.", &note);
    let change = m.engine.changes(&person(), ChangeQuery::default()).unwrap().items.remove(0).id;
    m.engine.undo(&person(), &change, &format!("The {SECRET} is private.")).unwrap();
    let correction = m.engine.page(&person(), &page).unwrap().corrections[0].id.clone();
    m.engine.delete_entry(&person(), &correction).unwrap();
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    assert_eq!(m.engine.change_detail(&person(), &change).unwrap().change.comment, None);
}

#[test]
fn a_deleted_summary_takes_the_task_of_its_session() {
    let m = memory();
    let open = json!({ "workspace": "app", "task": format!("Repair {SECRET}") });
    let s = m.engine.open_session(&agent("ada"), input(open)).unwrap().session;
    let close = json!({ "session": s, "summary": "Done." });
    let summary = m.engine.close_session(&agent("ada"), input(close)).unwrap().summary.unwrap();
    m.engine.delete_entry(&person(), &summary).unwrap();
    assert_eq!(m.files_with(SECRET), Vec::<String>::new());
    m.context("app");
}

#[test]
fn a_skip_without_one_of_its_entries_can_be_undone_with_a_comment() {
    let m = memory();
    let s = m.open("app");
    let (a, b) = (m.save(&s, "note", "A", "Falcon."), m.save(&s, "note", "B", "Heron."));
    let skip = m.change(&s, json!([{ "op": "skip", "entries": [a, b], "reason": "Old." }])).unwrap().id;
    m.engine.delete_entry(&person(), &a).unwrap();
    m.engine.undo(&person(), &skip, "Compile it.").unwrap();
    let entry = m.engine.entry(&person(), &b).unwrap();
    assert!(entry.entry.waiting && entry.corrections.len() == 1);
}

#[test]
fn a_page_stays_marked_when_its_corrected_source_is_deleted() {
    let m = memory();
    let s = m.open("app");
    let port = m.save(&s, "fact", "Falcon port", "The falcon port is 9000.");
    let page = m.page(&s, "falcon", "The falcon port is 9000.", &port);
    m.clock.advance_days(1);
    let right = m.correct("app", "The falcon port is 9100.", Some(&port));
    m.clock.advance_days(1);
    m.engine.delete_entry(&person(), &port).unwrap();

    let detail = m.engine.page(&person(), &page).unwrap();
    assert!(detail.page.outdated && detail.source_corrections[0].id == right);
    assert_eq!(detail.sources[0].state, "deleted");
    assert_eq!(m.found("falcon port 9000"), [&*right, &*page]);
    let about = format!("about {port} (deleted)");
    assert!(m.context("app").contains(&about) && m.read(&s, &[&right]).unwrap().contains(&about));
    let text = m.read(&s, &["falcon"]).unwrap();
    assert!(text.contains(&format!("CORRECTION by a person about {port}, a source of {page}")), "{text}");
    let stale = m.engine.health(&person(), None).unwrap().stale_sources;
    assert!(stale.iter().any(|finding| finding.ids == [&*page, &*right]), "{stale:?}");
    let edges = m.engine.graph(&person(), None).unwrap().edges;
    assert!(edges.iter().all(|edge| edge.to != port), "a line needs its two ends");

    // To take the deleted source away is not enough.
    let update = |more: serde_json::Value| {
        let mut update = json!({ "op": "update_page", "address": "falcon", "base_revision": 1,
                                 "add_sources": [right], "remove_sources": [port] });
        update.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        m.change(&s, json!([update]))
    };
    fails(update(json!({})), Code::Invalid);
    assert_eq!(update(json!({ "body": "The falcon port is 9100." })).unwrap().note, None);
    assert!(!m.page_now(&page).outdated);
}
