use crate::support::*;
use monumentum_core::Code;
use monumentum_core::model::*;
use serde_json::json;

#[test]
fn any_text_is_a_query() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Café crème", "Straße, naïve AND \"quoted\" text about 東京.");
    for query in [
        "",
        " ",
        "\"",
        "'",
        "*",
        "a*b",
        "(",
        "NEAR(",
        "AND",
        "OR NOT",
        "title:x",
        "-x",
        "^",
        "{a b}: c",
        "\\",
        "%",
        "\u{0}",
        "e\u{301}",
        "\u{301}",
        "🦀",
        "a\"b",
        "col : \"x",
        ";--",
        "text\nAND",
    ] {
        m.find(query, true);
    }
    for query in ["cafe", "CAFÉ", "cafe\u{301}", "creme", "naive", "quot", "東京", "text of cafe"] {
        assert_eq!(m.found(query), std::slice::from_ref(&note), "{query}");
    }
    assert!(m.found("quo text").is_empty() || m.find("quo text", false).hits[0].factors.relevance < 1.0);
    assert!(m.find("???", false).hint.is_some());
}

#[test]
fn the_score_is_the_product_of_its_factors() {
    let m = memory();
    let s = m.open("app");
    let step = m.save(&s, "step", "Falcon", "The falcon flies north.");
    let fact = m.save(&s, "fact", "Falcon", "The falcon flies south.");
    let page = m.page(&s, "falcon", "The falcon flies.", &fact);
    m.engine.patch_entry(&person(), &fact, input(json!({ "pinned": true }))).unwrap();
    m.clock.advance_days(7);
    let hits = m.find("falcon flies", false).hits;
    let order: Vec<_> = hits.iter().map(|hit| hit.id.as_str()).collect();
    assert_eq!(order.last(), Some(&step.as_str()));
    for hit in &hits {
        let f = hit.factors;
        let product = f.relevance * f.decay * f.confidence * f.usefulness * f.pinned;
        assert!((hit.score - product).abs() < 1e-9);
        assert!(f.relevance > 0.0 && f.relevance <= 1.0);
        assert!(hit.snippet.contains("\u{2}falcon\u{3}"), "{:?}", hit.snippet);
        let expected = match &hit.id {
            id if *id == step => (0.5, 0.5, 1.0),
            id if *id == page => (1.0, 1.5, 1.0),
            _ => (1.0, 1.0, 1.5),
        };
        assert!((f.decay - expected.0).abs() < 1e-9 && (f.confidence, f.pinned) == (expected.1, expected.2));
        assert_eq!(hit.address.is_some(), hit.id == page);
    }
    // More of the words is better.
    let north = m.find("falcon north", false).hits;
    let relevance = |id: &str| north.iter().find(|hit| hit.id == id).unwrap().factors.relevance;
    assert!(relevance(&step) > relevance(&fact));
}

#[test]
fn a_replaced_item_is_never_above_its_replacement() {
    let m = memory();
    let s = m.open("app");
    let old = m.save(&s, "decision", "Falcon falcon", "Falcon falcon falcon.");
    let middle = m.save(&s, "note", "Second", "A falcon is a bird that hunts in the morning.");
    let new = m.save(&s, "step", "Third", "Long text with many other words, and one time the word falcon in it.");
    m.engine.patch_entry(&person(), &old, input(json!({ "pinned": true }))).unwrap();
    let replace = |a: &str, b: &str| m.change(&s, json!([{ "op": "supersede", "entry": a, "by": b }])).unwrap();
    assert_eq!(replace(&middle, &new).state, ChangeState::Applied);
    let held = replace(&old, &new);
    let fingerprint = m.engine.change_detail(&person(), &held.id).unwrap().change.fingerprint;
    m.engine.approve(&person(), &held.id, &fingerprint).unwrap();

    let result = m.find("falcon", false);
    assert_eq!(result.hits.len(), 1);
    assert_eq!(result.hidden.superseded, 2);
    let result = m.find("falcon", true);
    assert_eq!(result.hits[0].id, new);
    assert_eq!(result.hits.len(), 3);
    assert!(result.hits.is_sorted_by(|a, b| a.score >= b.score));
}

#[test]
fn filters_and_scope() {
    let m = memory();
    let s = m.open("app");
    let fact = m.save(&s, "fact", "Falcon", "One.");
    let page = m.page(&s, "falcon", "Two.", &fact);
    m.save(&m.open("other"), "fact", "Falcon", "Three.");
    let save = json!({ "session": s, "type": "fact", "title": "Falcon", "content": "Four.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    let search = |extra: serde_json::Value| {
        let mut search = json!({ "session": s, "query": "falcon" });
        search.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        m.engine.search(&agent("ada"), input(search)).unwrap()
    };
    let text = search(json!({}));
    assert!(text.contains(&fact) && text.contains(&page) && text.contains(&shared) && !text.contains("Three."));
    let text = search(json!({ "types": ["page"] }));
    assert!(text.contains(&page) && !text.contains(&fact));
    let text = search(json!({ "types": ["fact"], "workspace": "other", "limit": 1 }));
    assert_eq!(text.matches("<memory id").count(), 1);
    assert!(m.found("falcon").len() == 4);
    // A limit that is changed, and a wrong type, are not silent.
    assert!(search(json!({ "limit": 51 })).contains("from 51 to 50") && !text.contains("was changed"));
    assert!(search(json!({ "types": ["guide", "incident"] })).contains(&page));
    let ask = |query: &str, kind: &str| {
        m.engine.search(&agent("ada"), input(json!({ "session": s, "query": query, "types": [kind] })))
    };
    fails(ask("falcon", "facts"), Code::Invalid);
    assert!(fails(ask(&"x".repeat(2_001), "fact"), Code::Invalid).message.contains("2001 characters"));
}

#[test]
fn a_chain_of_replacements_keeps_its_order_through_an_item_that_does_not_match() {
    let m = memory();
    let s = m.open("app");
    let oldest = m.save(&s, "decision", "Falcon falcon", "Falcon falcon falcon.");
    let middle = m.save(&s, "note", "Second", "A bird that hunts in the morning.");
    let text = "Long text with many other words and one time the word falcon in it.";
    let newest = m.save(&s, "step", "Third", text);
    for (old, new) in [(&oldest, &middle), (&middle, &newest)] {
        m.change(&s, json!([{ "op": "supersede", "entry": old, "by": new }])).unwrap();
    }
    let hits = m.find("falcon", true).hits;
    assert_eq!(hits.iter().map(|hit| &hit.id).collect::<Vec<_>>(), [&newest, &oldest]);
    assert!(hits[1].score <= hits[0].score);
}

#[test]
fn a_correction_reaches_the_pages_that_cite_the_wrong_entry() {
    let m = memory();
    let s = m.open("app");
    let port = m.save(&s, "fact", "Falcon port", "The falcon port is 9000.");
    let page = m.page(&s, "falcon", "The falcon port is 9000.", &port);
    assert_eq!(m.found("falcon port 9000")[0], page);
    m.clock.advance_days(1);
    let right = m.correct("app", "The falcon port is 9100.", Some(&port));

    // The correction is first in a search, also when its words match less well.
    for query in ["falcon port", "falcon port 9000", "page falcon port is 9000"] {
        let hits = m.find(query, false).hits;
        assert_eq!((hits[0].id.as_str(), hits.len()), (right.as_str(), 3), "{query}");
        assert!(hits.iter().find(|hit| hit.id == page).unwrap().factors.confidence == 0.5);
    }
    let search = json!({ "session": s, "query": "falcon", "types": ["page"] });
    let text = m.engine.search(&agent("ada"), input(search)).unwrap();
    assert!(text.contains("PROBABLY WRONG") && text.contains(&right), "{text}");
    let text = m.read(&s, &["falcon"]).unwrap();
    assert!(text.contains("PROBABLY WRONG") || text.contains("9100"), "{text}");
    assert!(text.contains(&format!("source {port} (corrected)")), "{text}");
    let detail = || m.engine.page(&person(), &page).unwrap();
    assert!(detail().page.outdated && detail().source_corrections[0].id == right);
    let stale = m.engine.health(&person(), None).unwrap().stale_sources;
    assert_eq!(stale[0].ids, [&*page, &*right]);

    // A new text alone is not enough. The page must cite the correction.
    let update = |base: i64, sources: serde_json::Value| {
        let update = json!([{ "op": "update_page", "address": "falcon", "base_revision": base, "body": "9100.",
                              "add_sources": sources }]);
        assert_eq!(m.change(&s, update).unwrap().state, ChangeState::Applied);
    };
    update(1, json!([]));
    assert!(detail().page.outdated);
    update(2, json!([right]));
    assert!(!detail().page.outdated && detail().source_corrections.is_empty());
    assert!(m.engine.health(&person(), None).unwrap().stale_sources.is_empty());
    assert!(m.find("falcon", false).hits.iter().find(|hit| hit.id == page).unwrap().factors.confidence == 1.5);
    // A new correction makes it outdated again, until a person verifies the page.
    m.clock.advance_days(1);
    m.correct("app", "The falcon port is 9200 now.", Some(&port));
    assert!(detail().page.outdated);
    m.clock.advance_days(1);
    m.engine.patch_page(&person(), &page, input(json!({ "verified": true }))).unwrap();
    assert!(!detail().page.outdated);
}

#[test]
fn the_correction_of_an_undo_does_not_make_other_pages_outdated() {
    let m = memory();
    let s = m.open("app");
    let old = m.save(&s, "fact", "Old", "Port 80.");
    let new = m.save(&s, "fact", "New", "Port 81.");
    let page = m.page(&s, "port", "Port 80.", &old);
    let change = m.change(&s, json!([{ "op": "supersede", "entry": old, "by": new }])).unwrap().id;
    m.engine.undo(&person(), &change, "The old one is right.").unwrap();
    assert!(!m.page_now(&page).outdated);
}
