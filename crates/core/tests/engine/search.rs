use crate::support::*;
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
