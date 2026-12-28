use crate::support::*;
use monumentum_core::DAY_MS;
use monumentum_core::model::*;
use serde_json::json;

#[test]
fn a_step_disappears_after_its_lifetime_and_the_search_says_so() {
    let m = memory();
    let s = m.open("app");
    let step = m.save(&s, "step", "Ran the migration", "The zebra table has a new column.");
    m.clock.advance_days(7);
    assert_eq!(m.found("zebra"), std::slice::from_ref(&step), "at the limit it is still in force");
    assert!((m.entry(&step).decay - 0.5).abs() < 1e-9, "one half-life");

    m.clock.advance_ms(1);
    let result = m.find("zebra", false);
    assert!(result.hits.is_empty());
    assert_eq!(result.hidden, Hidden { expired: 1, superseded: 0, retired: 0 });
    assert!(result.hint.unwrap().contains("include_hidden"));
    let result = m.find("zebra", true);
    assert_eq!((result.hits[0].id.as_str(), result.hits[0].state), (step.as_str(), ItemState::Expired));
    assert_eq!(result.hidden.expired, 1);

    let text = m.engine.search(&agent("ada"), input(json!({ "session": m.open("app"), "query": "zebra" }))).unwrap();
    assert!(text.contains("1 expired") && text.contains("include_hidden"), "{text}");
}

#[test]
fn each_type_has_its_lifetime() {
    let m = memory();
    let s = m.open("app");
    let types = [("step", 7), ("summary", 30), ("note", 30), ("attempt", 60), ("lesson", 60)];
    let forever = ["decision", "fact", "preference"];
    let ids: Vec<_> = types.iter().map(|(kind, days)| (m.save(&s, kind, kind, "Some text."), *days)).collect();
    let kept: Vec<_> = forever.iter().map(|kind| m.save(&s, kind, kind, "Some text.")).collect();
    for (id, days) in &ids {
        assert_eq!(m.entry(id).expires_on, Some(START + days * DAY_MS));
    }
    let mut day = 0;
    for (id, days) in &ids {
        m.clock.advance_days(days - day);
        day = *days;
        assert!(m.entry(id).in_force, "{days}");
        m.clock.advance_ms(1);
        assert!(m.entry(id).expired, "{days}");
        m.clock.advance_ms(-1);
    }
    m.clock.advance_days(10_000);
    for id in kept {
        let entry = m.entry(&id);
        assert!(entry.in_force && entry.decay == 1.0 && entry.expires_on.is_none());
    }
}

#[test]
fn use_renews_and_showing_does_not() {
    let m = memory();
    let s = m.open("app");
    let used = m.save(&s, "step", "Used step", "The giraffe build passes.");
    let shown = m.save(&s, "step", "Shown step", "The walrus deploy passes.");
    m.clock.advance_days(6);
    let s = m.open("app");
    for query in ["giraffe", "walrus"] {
        m.engine.search(&agent("ada"), input(json!({ "session": s, "query": query }))).unwrap();
    }
    m.engine.read(&agent("ada"), input(json!({ "session": s, "items": [used, shown] }))).unwrap();
    m.close(&s, &[&used], &[]);
    m.clock.advance_days(2);
    assert!(m.entry(&used).in_force);
    assert!(m.entry(&shown).expired);
    assert_eq!(m.entry(&shown).fresh_from, START);

    // Use also brings an expired entry back.
    m.use_in_new_session("app", &shown);
    assert!(m.entry(&shown).in_force);
}

#[test]
fn the_exceptions_apply_in_order() {
    let m = memory();
    let s = m.open("app");
    let pinned = m.save(&s, "step", "Pinned", "Alpha text.");
    let cited = m.save(&s, "step", "Cited", "Beta text.");
    let dated = m.save(&s, "decision", "Dated", "Gamma text.");
    let page = m.page(&s, "beta", "About beta.", &cited);
    m.engine.patch_entry(&person(), &pinned, input(json!({ "pinned": true }))).unwrap();
    // The date of a person wins, also over a pin, a citation and a type without a lifetime.
    let end = START + 3 * DAY_MS;
    m.engine.patch_entry(&person(), &dated, input(json!({ "expires_at": end, "pinned": true }))).unwrap();
    m.clock.advance_days(3);
    assert!(m.entry(&dated).in_force);
    m.clock.advance_days(97);
    assert!(m.entry(&dated).expired);
    assert!(m.entry(&pinned).in_force && m.entry(&pinned).expires_on.is_none());
    assert!(m.entry(&cited).in_force && m.entry(&cited).cited);

    m.engine.patch_entry(&person(), &dated, input(json!({ "expires_at": null }))).unwrap();
    assert!(m.entry(&dated).in_force);
    // An absent date is not the same as null.
    m.engine.patch_entry(&person(), &dated, input(json!({ "expires_at": end }))).unwrap();
    m.engine.patch_entry(&person(), &dated, input(json!({ "pinned": false }))).unwrap();
    assert_eq!(m.entry(&dated).expires_at, Some(end));

    // A citation protects only while its page is in force.
    let retire = json!([{ "op": "retire_page", "address": "beta", "base_revision": 1 }]);
    m.change(&m.open("app"), retire).unwrap();
    assert!(!m.page_now(&page).in_force);
    assert!(m.entry(&cited).expired && !m.entry(&cited).cited);
}

#[test]
fn a_new_lifetime_applies_at_once() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Some text.");
    let other = m.save(&m.open("other"), "note", "Note", "Some text.");
    m.clock.advance_days(10);
    let set = |days: serde_json::Value| {
        let patch = input(json!({ "lifetimes": { "note": days } }));
        m.engine.patch_workspace(&person(), "app", patch).unwrap()
    };
    set(json!(5));
    assert!(m.entry(&note).expired);
    assert!(m.entry(&other).in_force, "only this workspace");
    set(json!(null));
    m.clock.advance_days(1000);
    assert!(m.entry(&note).in_force, "null is never");
    let workspace = set(json!("default"));
    assert!(workspace.lifetimes.is_empty());
    assert!(m.entry(&note).expired);

    for wrong in [json!({ "note": 0 }), json!({ "note": "long" }), json!({ "page": 3 }), json!({ "note": 1.5 })] {
        let patch = input(json!({ "lifetimes": wrong }));
        fails(m.engine.patch_workspace(&person(), "app", patch), monumentum_core::Code::Invalid);
    }
}
