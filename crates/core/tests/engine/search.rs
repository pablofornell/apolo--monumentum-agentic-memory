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
    // The factors are only for who asks.
    assert!(text.contains("score ") && !text.contains("relevance"), "{text}");
    assert!(search(json!({ "explain": true })).contains("(relevance 1.00, decay 1.00, confidence 1.5,"));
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
        let receipt = m.change(&s, update).unwrap();
        assert_eq!(receipt.state, ChangeState::Applied);
        receipt
    };
    let note = update(1, json!([])).note.unwrap();
    assert!(note.contains("PROBABLY WRONG") && note.contains(&format!("add_sources: [\"{right}\"]")), "{note}");
    assert!(detail().page.outdated);
    assert_eq!(update(2, json!([right])).note, None);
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

#[test]
fn new_sources_alone_do_not_end_the_mark_of_a_page() {
    let m = memory();
    let s = m.open("app");
    let port = m.save(&s, "fact", "Falcon port", "The falcon port is 9000.");
    let other = m.save(&s, "fact", "Falcon host", "The falcon host is north.");
    let page = m.page(&s, "falcon", "The falcon port is 9000.", &port);
    m.clock.advance_days(1);
    let right = m.correct("app", "The falcon port is 9100.", Some(&port));
    m.clock.advance_days(1);
    let update = |base: i64, more: serde_json::Value| {
        let mut update = json!({ "op": "update_page", "address": "falcon", "base_revision": base });
        update.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        update
    };
    let retire = json!({ "op": "retire_page", "address": "falcon", "base_revision": 1 });
    let again = json!({ "op": "create_page", "address": "falcon", "type": "guide", "title": "Falcon",
                        "body": "The falcon port is 9000.", "sources": [right] });
    for operations in [
        json!([update(1, json!({ "add_sources": [right] }))]),
        json!([update(1, json!({ "add_sources": [right], "title": "New", "body": " The falcon  port is 9000.\n" }))]),
        json!([update(1, json!({ "add_sources": [other], "remove_sources": [port] }))]),
        json!([update(1, json!({ "add_sources": [other], "remove_sources": [port], "status": "deprecated" }))]),
    ] {
        let error = fails(m.change(&s, operations.clone()), Code::Invalid);
        assert!(error.message.contains(&right) && error.hint.contains("`body`"), "{operations}: {error}");
    }
    assert!(m.page_now(&page).outdated && m.page_now(&page).revision == 1);
    let hits = m.find("falcon port 9000", false).hits;
    assert_eq!(hits[0].id, right, "the correction stays first");

    // A new address does not make the text right, also not when the old page is retired before.
    let moved = json!({ "op": "create_page", "address": "falcon-port", "type": "guide", "title": "Falcon",
                        "body": "The falcon port is 9000.", "sources": [right] });
    fails(m.change(&s, json!([moved, retire])), Code::Invalid);
    // A retired page that comes back with the same text is the same page.
    m.change(&s, json!([retire])).unwrap();
    fails(m.change(&s, json!([again])), Code::Invalid);
    fails(m.change(&s, json!([moved])), Code::Invalid);
    m.change(&s, json!([update(2, json!({ "status": "stable" }))])).unwrap();
    assert!(m.page_now(&page).outdated);

    // The text can come first and the source later.
    m.change(&s, json!([update(3, json!({ "body": "The falcon port is 9100." }))])).unwrap();
    assert_eq!(m.change(&s, json!([update(4, json!({ "add_sources": [right] }))])).unwrap().note, None);
    assert!(!m.page_now(&page).outdated);

    // The old text cannot come back, but any other text can come.
    fails(m.change(&s, json!([update(5, json!({ "body": "The falcon port is 9000." }))])), Code::Invalid);

    // The next correction needs the next text.
    m.clock.advance_days(1);
    let last = m.correct("app", "The falcon port is 9200.", Some(&port));
    fails(m.change(&s, json!([update(5, json!({ "add_sources": [last] }))])), Code::Invalid);
    // A person decides alone if the text is right.
    let change = json!({ "workspace": "app", "note": "It is right.",
                         "operations": [update(5, json!({ "add_sources": [last] }))] });
    m.engine.create_change(&person(), input(change)).unwrap();
    assert!(!m.page_now(&page).outdated);
}

#[test]
fn a_second_correction_can_bring_the_first_value_back() {
    // The second correction is about the entry, or about the first correction.
    for about_first in [false, true] {
        let m = memory();
        let s = m.open("app");
        let port = m.save(&s, "fact", "Falcon port", "The falcon port is 9000.");
        let page = m.page(&s, "falcon", "The falcon port is 9000.", &port);
        let update = |base: i64, value: i64, source: &str| {
            m.clock.advance_days(1);
            m.change(
                &s,
                json!([{ "op": "update_page", "address": "falcon", "base_revision": base,
                         "body": format!("The falcon port is {value}."), "add_sources": [source] }]),
            )
        };
        m.clock.advance_days(1);
        let one = m.correct("app", "The falcon port is 9100.", Some(&port));
        update(1, 9100, &one).unwrap();
        fails(update(2, 9000, &port), Code::Invalid);
        let two = m.correct("app", "It is 9000 again since the move.", Some(if about_first { &one } else { &port }));
        assert!(m.page_now(&page).outdated);
        let receipt = update(2, 9000, &two).unwrap();
        assert_eq!((receipt.state, receipt.note), (ChangeState::Applied, None));
        assert!(!m.page_now(&page).outdated);
    }
}

#[test]
fn a_page_that_is_written_after_the_correction_waits_for_a_person() {
    let m = memory();
    let s = m.open("app");
    let port = m.save(&s, "fact", "Falcon port", "The falcon port is 9000.");
    let right = m.correct("app", "The falcon port is 9100.", Some(&port));
    m.clock.advance_days(1);
    // Nothing tells the engine if this text is right.
    let page = m.page(&s, "falcon", "The falcon port is 9100.", &port);
    assert!(m.page_now(&page).outdated);
    let cite = json!([{ "op": "update_page", "address": "falcon", "base_revision": 1, "add_sources": [right] }]);
    let held = m.change(&s, cite).unwrap();
    assert_eq!((held.state, held.held_because), (ChangeState::Held, vec!["correction".to_string()]));
    m.engine.approve(&person(), &held.id, &m.fingerprint(&held.id)).unwrap();
    assert!(!m.page_now(&page).outdated);
}

#[test]
fn a_large_neighbour_does_not_make_common_words_rare() {
    let m = memory();
    let s = m.open("app");
    let right =
        m.save(&s, "note", "Bird", "Here the falcon lives in a tall tower near the old river and the small town.");
    for i in 0..9 {
        m.save(&s, "note", &format!("Note {i}"), "The the the.");
    }
    let find = || {
        let query = FindQuery { q: "the falcon".into(), workspace: Some("app".into()), ..Default::default() };
        let hits = m.engine.find(&person(), query).unwrap().hits;
        hits.into_iter().map(|hit| (hit.id, (hit.factors.relevance * 1e6).round())).collect::<Vec<_>>()
    };
    let before = find();
    assert_eq!(before[0].0, right);
    m.open("other");
    m.fill("other", (0..3_000).map(|i| ("note", format!("Other {i}"), "A text without that word.".to_string())));
    assert_eq!(find(), before);
}

#[test]
fn other_workspaces_do_not_change_a_search() {
    let m = memory();
    let s = m.open("app");
    let rare = m.save(&s, "note", "Rare", "The falcon and the server.");
    let common: Vec<_> = (0..6).map(|i| m.save(&s, "note", &format!("Server {i}"), "The server runs.")).collect();
    let save = json!({ "session": s, "type": "note", "title": "Shared", "content": "One server.", "shared": true });
    let shared = m.engine.save(&agent("ada"), input(save)).unwrap().id;
    let find = |query: &str| {
        let query = FindQuery { q: query.into(), workspace: Some("app".into()), ..Default::default() };
        m.engine.find(&person(), query).unwrap().hits
    };
    let ids = |hits: &[Hit]| hits.iter().map(|hit| hit.id.clone()).collect::<Vec<_>>();
    let before = (ids(&find("falcon server")), ids(&find("serv")));
    assert_eq!((before.0[0].as_str(), before.0.len()), (rare.as_str(), 8));
    // A common word is not rare because `shared` has it one time.
    let hits = find("server");
    let relevance = |id: &str| hits.iter().find(|hit| hit.id == id).unwrap().factors.relevance;
    assert!(relevance(&common[0]) > 0.9 * relevance(&shared), "{} {}", relevance(&common[0]), relevance(&shared));

    let other = m.open("other");
    for i in 0..20 {
        m.save(&other, "note", &format!("Other {i}"), "A falcon and a server of a different project.");
    }
    assert_eq!((ids(&find("falcon server")), ids(&find("serv"))), before);
    // All workspaces together, and the marks of the matched words in the plain text.
    let all =
        m.engine.find(&person(), FindQuery { q: "falcon".into(), limit: Some(100), ..Default::default() }).unwrap();
    assert_eq!(all.hits.len(), 21);
    assert!(all.hits.iter().all(|hit| hit.snippet.contains("\u{2}falcon\u{3}")), "{:?}", all.hits[0].snippet);
}

#[test]
fn a_memory_of_version_3_gets_the_new_index() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Café", "The falcon flies.");
    let page = m.page(&s, "birds", "The falcon flies.", &note);
    let right = m.correct("app", "It swims.", Some(&note));
    let m = m.reopened_from_version_3("");
    assert_eq!(m.found("falcon fli").len(), 2);
    assert_eq!(m.found("cafe"), std::slice::from_ref(&note));
    assert!(m.page_now(&page).outdated && m.entry(&right).about == Some(note.clone()));
    let s = m.open("app");
    m.save_topic(&s, "note", "Heron", "The heron waits.", Some("heron")).unwrap();
    let heron = m.save_topic(&s, "note", "Heron", "The heron walks.", Some("heron")).unwrap().id;
    assert_eq!((m.found("heron walks"), m.found("waits").len()), (vec![heron], 0));
    m.engine.delete_entry(&person(), &note).unwrap();
    assert!(m.found("cafe").is_empty() && m.page_now(&page).outdated);
}
