use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

fn close_to(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

#[test]
fn the_weights_and_the_limits_of_usefulness() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "The heron cache.");
    let receipt = m.close(&s, &[&note], &[]);
    assert!(receipt.not_counted == 1 && receipt.note.unwrap().contains(&note), "it says why");
    assert_eq!(m.entry(&note).used_count, 0, "a session cannot rate what it wrote");

    m.use_in_new_session("app", &note);
    let entry = m.entry(&note);
    assert!(close_to(entry.credit, 1.5) && close_to(entry.usefulness, 1.2));

    // Shown and not used only takes back what was earned.
    for _ in 0..10 {
        let s = m.open("app");
        assert!(m.close(&s, &[], &[]).unused >= 1, "the context showed it");
    }
    let entry = m.entry(&note);
    assert!(close_to(entry.doubt, 3.5) && close_to(entry.usefulness, 1.0));

    // As many misleading reports as uses are not evidence of an error, more are.
    let s = m.open("app");
    m.close(&s, &[], &[&note]);
    assert!(close_to(m.entry(&note).usefulness, 1.0));
    let s = m.open("app");
    m.close(&s, &[], &[&note]);
    let entry = m.entry(&note);
    assert_eq!(entry.misleading_count, 2);
    assert!(close_to(entry.usefulness, 0.5), "2 * 1.5 / 7 = 0.43 is under the minimum");
}

#[test]
fn a_correction_lowers_the_item() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "The heron cache.");
    m.correct("app", "The heron cache does not exist.", Some(&note));
    let detail = m.engine.entry(&person(), &note).unwrap();
    assert_eq!(detail.entry.corrected_count, 1);
    assert!(close_to(detail.entry.usefulness, 2.0 / 3.0));
    assert_eq!(detail.corrections.len(), 1);
    assert_eq!((detail.evidence[0].fact, &detail.evidence[0].session), (FactKind::Corrected, &None));
    // The same correction again is a repetition, not a second fact.
    m.correct("app", "The heron cache does not exist.", Some(&note));
    assert_eq!(m.entry(&note).corrected_count, 1);
}

#[test]
fn a_second_close_counts_nothing() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    let s = m.open("app");
    let first = m.close(&s, &[&note, &note], &[]);
    assert_eq!(first.used, 1);
    let second = m.close(&s, &[&note], &[]);
    assert_eq!(first, second);
    let other = json!({ "session": s, "summary": "A different summary." });
    let third = m.engine.close_session(&agent("ada"), input(other)).unwrap();
    assert!(third.note.unwrap().contains("NOT saved"));
    assert_eq!(third.summary, first.summary);
    assert_eq!(m.entry(&note).used_count, 1);
    let sessions = m.engine.sessions(&person(), SessionQuery::default()).unwrap();
    assert_eq!((sessions.items[0].used, sessions.items[0].misleading), (1, 0));
    // The summary is an entry.
    let summary = m.entry(&first.summary.unwrap());
    assert_eq!((summary.r#type, summary.session.as_deref()), (EntryType::Summary, Some(s.as_str())));

    let closed = m.engine.search(&agent("ada"), input(json!({ "session": s, "query": "x" })));
    assert!(fails(closed, Code::WrongState).hint.contains("memory_open"));
}

#[test]
fn an_item_in_used_and_misleading_is_misleading() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    let receipt = m.close(&m.open("app"), &[&note], &[&note]);
    assert_eq!((receipt.used, receipt.misleading), (0, 1));
    assert!(receipt.note.unwrap().contains(&note));
    let entry = m.entry(&note);
    assert_eq!((entry.used_count, entry.misleading_count), (0, 1));
}

#[test]
fn a_wrong_name_counts_nothing_and_keeps_the_session_open() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    let s = m.open("app");
    let close = |used: serde_json::Value| {
        m.engine.close_session(&agent("ada"), input(json!({ "session": s, "summary": "Done.", "used": used })))
    };
    let error = fails(close(json!([note, "e_doesnotexi", "no/such-page"])), Code::NotFound);
    assert!(error.message.contains("e_doesnotexi") && error.message.contains("no/such-page"));
    assert_eq!(m.entry(&note).used_count, 0);
    assert_eq!(close(json!([note])).unwrap().used, 1);
}

#[test]
fn maintenance_does_not_count_and_renews_nothing() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    m.clock.advance_days(5);
    let open = m.engine.open_session(&agent("ada"), input(json!({ "workspace": "app", "purpose": "maintenance" })));
    let receipt = m.close(&open.unwrap().session, &[&note], &[]);
    assert_eq!((receipt.used, receipt.unused, receipt.not_counted), (0, 0, 1));
    assert!(receipt.note.unwrap().contains("maintenance"));
    let entry = m.entry(&note);
    assert_eq!((entry.used_count, entry.fresh_from), (0, START));
}

#[test]
fn a_useful_entry_becomes_a_candidate_and_does_not_expire() {
    let m = memory();
    let lesson = m.save(&m.open("app"), "lesson", "Lesson", "Clean the cache first.");
    let other = m.save(&m.open("app"), "decision", "Decision", "Use one database file.");
    // 3 uses give 2 * 2.5 / 3.5 = 1.43. 4 uses give 1.5.
    for uses in 1..=4 {
        assert!(!m.entry(&lesson).candidate, "{uses}");
        m.use_in_new_session("app", &lesson);
    }
    assert!(!m.entry(&lesson).candidate, "many uses of one day are one opinion");
    m.clock.advance_days(1);
    m.use_in_new_session("app", &lesson);
    let entry = m.entry(&lesson);
    assert!(entry.candidate && entry.waiting && close_to(entry.usefulness, 2.0 * 3.5 / 4.5));
    m.clock.advance_days(400);
    assert!(m.entry(&lesson).in_force);

    let query = |state| EntryQuery { state: Some(state), ..Default::default() };
    assert_eq!(m.engine.entries(&person(), query(EntryFilter::Candidate)).unwrap().total, 1);
    let s = m.open("app");
    let work = m.engine.upkeep(&agent("ada"), input(json!({ "session": s, "mode": "compile" }))).unwrap();
    assert!(work.find(&lesson).unwrap() < work.find(&other).unwrap(), "candidates are first");
    assert!(work.contains("CANDIDATE") && work.contains("How to compile"));

    // On a page at its present revision, it is a candidate but it does not wait.
    m.page(&s, "cache", "Clean the cache first.", &lesson);
    let entry = m.entry(&lesson);
    assert!(entry.candidate && entry.cited && !entry.waiting);
}

#[test]
fn the_queue_has_only_what_needs_a_page() {
    let m = memory();
    let s = m.open("app");
    for kind in ["step", "summary"] {
        assert!(!m.entry(&m.save(&s, kind, kind, "Text of this type.")).waiting);
    }
    let correction = m.correct("app", "A correction.", None);
    assert!(!m.entry(&correction).waiting);
    let note = m.save_topic(&s, "note", "Note", "First text of the note.", Some("subject")).unwrap().id;
    assert!(m.entry(&note).waiting);
    m.page(&s, "subject", "Text.", &note);
    assert!(!m.entry(&note).waiting);
    // A new revision is not in the page yet.
    m.save_topic(&s, "note", "Note", "Completely different words now.", Some("subject")).unwrap();
    assert!(m.entry(&note).waiting && m.entry(&note).cited);
    m.change(&s, json!([{ "op": "skip", "entry": note, "reason": "Not important." }])).unwrap();
    assert!(!m.entry(&note).waiting);
}

#[test]
fn a_session_cannot_rate_the_page_of_its_held_change() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let old = m.page(&s, "old", "One.", &note);
    m.engine.patch_page(&person(), &old, input(json!({ "protected": true }))).unwrap();
    let change = m.change(
        &s,
        json!([{ "op": "update_page", "address": "old", "base_revision": 1, "body": "Two." },
               { "op": "create_page", "address": "new", "type": "guide", "title": "New", "body": "B", "sources": [note] }]),
    );
    let change = change.unwrap();
    assert_eq!(change.state, ChangeState::Held);
    m.engine.approve(&person(), &change.id, &m.fingerprint(&change.id)).unwrap();
    let receipt = m.close(&s, &["new", "old"], &[]);
    assert_eq!((receipt.used, receipt.not_counted), (0, 2));
    assert_eq!(m.page_now(&m.page_id("new")).used_count, 0);
}

#[test]
fn a_long_queue_can_be_read_by_subject() {
    let m = memory();
    let s = m.open("app");
    let mut caches = Vec::new();
    for i in 0..8 {
        caches.push(m.save(&s, "note", &format!("The cache of job {i}"), &format!("Cache text {i}.")));
        m.save(&s, "fact", &format!("Router port {i}"), &format!("Router text {i}."));
    }
    let lonely = m.save(&s, "lesson", "Pasta", "Alone.");
    let upkeep = |more: serde_json::Value| {
        let mut call = json!({ "session": s, "mode": "compile" });
        call.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        m.engine.upkeep(&agent("ada"), input(call))
    };
    let brief = upkeep(json!({ "brief": true })).unwrap();
    assert!(brief.contains("# cache (8)") && brief.contains("# other (1)"), "{brief}");
    assert!(brief.contains(&lonely) && !brief.contains("Cache text"), "only ids and titles");
    let short = upkeep(json!({ "brief": true, "limit": 3 })).unwrap();
    assert!(short.contains("Not shown, by subject") && short.contains("3 of 17"), "{short}");
    let one = upkeep(json!({ "subject": "Cache" })).unwrap();
    assert!(one.contains("Cache text 7.") && !one.contains("Router text") && one.contains("8 of 8"), "{one}");
    assert!(upkeep(json!({ "subject": "nothing" })).unwrap().contains("None of the 17"));
    assert!(upkeep(json!({ "limit": 101 })).unwrap().contains("from 101 to 100"));
    let sleep = json!({ "session": s, "mode": "sleep", "brief": true });
    fails(m.engine.upkeep(&agent("ada"), input(sleep)), Code::Invalid);

    // One operation takes many out. The form of version 0.1 still works.
    m.change(&s, json!([{ "op": "skip", "entries": caches, "reason": "Old jobs." }])).unwrap();
    m.change(&s, json!([{ "op": "skip", "entry": lonely, "reason": "Lunch." }])).unwrap();
    assert!(caches.iter().chain([&lonely]).all(|id| !m.entry(id).waiting));
    let none = json!([{ "op": "skip", "entries": [], "reason": "x" }]);
    fails(m.change(&s, none), Code::Invalid);
}
