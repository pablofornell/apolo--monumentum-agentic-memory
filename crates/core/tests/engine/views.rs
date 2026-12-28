use crate::support::*;
use monumentum_core::model::*;
use serde_json::json;

#[test]
fn the_graph_has_all_items_and_their_relations() {
    let m = memory();
    let s = m.open("app");
    let old = m.save(&s, "note", "Old", "Port 80.");
    let new = m.save(&s, "fact", "New", "The port is now 443.");
    let a = m.page(&s, "a", "See [[b]] and [[missing]].", &new);
    let b = m.page(&s, "b", "B.", &new);
    let change = json!([{ "op": "supersede", "entry": old, "by": new },
                        { "op": "link", "from": "b", "to": "a", "kind": "part_of" }]);
    m.change(&s, change).unwrap();
    let correction = m.correct("app", "Page b is wrong.", Some(&b));
    let graph = m.engine.graph(&person(), Some("app")).unwrap();
    assert_eq!(graph.nodes.len(), 5);
    assert!(graph.nodes.iter().all(|node| (0.0..=1.0).contains(&node.weight)));
    let node = |id: &str| graph.nodes.iter().find(|node| node.id == id).unwrap();
    assert_eq!((node(&old).state, node(&old).weight), (ItemState::Superseded, 0.0));
    assert!(node(&a).weight > node(&new).weight);
    let mut edges: Vec<_> = graph.edges.iter().map(|e| (e.from.as_str(), e.to.as_str(), e.kind.as_str())).collect();
    let mut expected = vec![
        (a.as_str(), new.as_str(), "source"),
        (&b, &new, "source"),
        (&old, &new, "superseded"),
        (&a, &b, "mentions"),
        (&b, &a, "part_of"),
        (&correction, &b, "about"),
    ];
    edges.sort();
    expected.sort();
    assert_eq!(edges, expected);
}

#[test]
fn the_overview_counts_each_day() {
    let m = memory();
    let note = m.save(&m.open("app"), "note", "Note", "Text.");
    m.clock.advance_days(1);
    m.use_in_new_session("app", &note);
    let overview = m.engine.overview(&person(), Some("app")).unwrap();
    assert_eq!((overview.counts.entries, overview.counts.in_force, overview.counts.sessions_open), (2, 2, 1));
    assert_eq!(overview.by_type[&EntryType::Note], 1);
    assert_eq!(overview.days.len(), 30);
    let [.., first, second] = &overview.days[..] else { panic!() };
    assert_eq!((first.day.as_str(), first.saved, first.used), ("2026-01-01", 1, 0));
    assert_eq!((second.day.as_str(), second.used, second.shown), ("2026-01-02", 1, 1));
    assert!(!overview.activity.is_empty());
    let empty = m.engine.overview(&person(), Some("shared")).unwrap();
    assert_eq!(empty.counts.entries, 0);
}

#[test]
fn health_finds_what_needs_work() {
    let m = memory();
    let s = m.open("app");
    let text = "The build needs the mold linker and the sccache wrapper, or it runs out of memory.";
    let one = m.save_topic(&s, "note", "Build", text, Some("one")).unwrap().id;
    let two = m.save_topic(&s, "note", "Build", text, Some("two")).unwrap().id;
    let fact = m.save_topic(&s, "fact", "Port", "Port 80.", Some("port")).unwrap().id;
    let a = m.page(&s, "a", "See [[missing]].", &fact);
    let lonely = m.page(&s, "lonely", "Alone.", &fact);
    let b = m.page(&s, "b", "B.", &one);
    let change = json!([{ "op": "link", "from": "b", "to": "a", "kind": "contradicts" },
                        { "op": "update_page", "address": "b", "base_revision": 1, "status": "draft" }]);
    m.change(&s, change).unwrap();
    m.save_topic(&s, "fact", "Port", "Port 443 with TLS.", Some("port")).unwrap();
    let health = m.engine.health(&person(), Some("app")).unwrap();
    let ids = |findings: &[Finding]| findings.iter().map(|f| f.ids.clone()).collect::<Vec<_>>();
    assert_eq!(ids(&health.duplicates), [vec![one.clone(), two.clone()]]);
    assert_eq!(ids(&health.broken_links), [vec![a.clone()]]);
    assert_eq!(ids(&health.orphan_pages), [vec![lonely.clone()]]);
    assert_eq!(ids(&health.stale_sources), [vec![a.clone(), fact.clone()], vec![lonely, fact.clone()]]);
    assert_eq!(ids(&health.contradictions), [vec![b.clone(), a]]);
    assert_eq!(ids(&health.drafts), [vec![b]]);
    assert_eq!(ids(&health.waiting), [vec![two], vec![fact]]);
    assert!(health.candidates.is_empty());
}

#[test]
fn json_has_the_shapes_of_the_contract() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    let page = m.page(&s, "a", "A.", &note);
    let keys = |value: serde_json::Value| value.as_object().unwrap().keys().cloned().collect::<Vec<_>>().join(" ");
    let json = |value: &dyn Fn() -> serde_json::Value| keys(value());
    let entry = json(&|| serde_json::to_value(m.engine.entry(&person(), &note).unwrap()).unwrap());
    assert_eq!(
        entry,
        "about against age_days author author_kind candidate cited cited_by content corrected_count corrections \
         created_at decay evidence expired expires_at expires_on for fresh_from id in_force misleading_count pinned \
         repeats revision revisions session superseded superseded_by title topic type updated_at used_count usefulness \
         verified_at verified_by waiting workspace"
    );
    let detail = json(&|| serde_json::to_value(m.engine.page(&person(), &page).unwrap()).unwrap());
    assert_eq!(
        detail,
        "address against author author_kind body corrected_count corrections created_at for id in_force links_in \
         links_out misleading_count outdated pinned protected revision revisions source_corrections sources status superseded_by title type \
         updated_at used_count usefulness verified_at verified_by workspace"
    );
    let list = m.engine.pages(&person(), PageQuery::default()).unwrap();
    assert!(!json(&|| serde_json::to_value(&list.items[0]).unwrap()).contains("body"));
    let change = m.engine.changes(&person(), ChangeQuery::default()).unwrap().items.remove(0);
    let change = serde_json::to_value(change).unwrap();
    assert_eq!(change["operations"][0]["op"], "create_page");
    assert_eq!(change["held_because"], json!([]));
    let error = m.engine.entry(&person(), "e_x").unwrap_err().body();
    assert_eq!(error["error"]["code"], "not_found");
    assert!(error["error"]["hint"].is_string());
    let schema = serde_json::to_string(&schemars::schema_for!(ChangeInput)).unwrap();
    assert!(schema.contains("base_revision") && schema.contains("retire_page"));
}

#[test]
fn lists_have_pages_and_orders() {
    let m = memory();
    let s = m.open("app");
    let ids: Vec<_> = ["step", "note", "fact"].iter().map(|kind| m.save(&s, kind, kind, "Some words.")).collect();
    let list = |query: serde_json::Value| m.engine.entries(&person(), input(query)).unwrap();
    let part = list(json!({ "limit": 1, "offset": 1 }));
    assert_eq!((part.total, part.items.len()), (3, 1));
    assert_eq!((list(json!({ "offset": 9 })).total, list(json!({ "limit": -1 })).items.len()), (3, 0));
    let expiring: Vec<_> = list(json!({ "sort": "expiring" })).items.into_iter().map(|e| e.id).collect();
    assert_eq!(expiring, ids);
    assert_eq!(list(json!({ "type": "fact" })).total, 1);
}

#[test]
fn the_export_is_markdown_with_frontmatter() {
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "A \"quoted\": title", "Text.");
    let page = m.page(&s, "build/cargo", "See [[build/node]].", &note);
    m.engine.patch_page(&person(), &page, input(json!({ "verified": true }))).unwrap();
    let out = m.dir.path().join("out");
    let report = m.engine.export(&person(), &out, Some("app")).unwrap();
    assert_eq!((report.pages, report.workspaces), (1, vec!["app".to_string()]));
    let text = std::fs::read_to_string(out.join("app/build/cargo.md")).unwrap();
    let expected = format!(
        "---\ntype: \"guide\"\ntitle: \"Page build/cargo\"\nstatus: stable\nverified:\n  by: \"owner\"\n  \
         at: \"2026-01-01T12:00:00Z\"\ntimestamp: \"2026-01-01T12:00:00Z\"\nsources:\n  - ref: \"{note}\"\n    \
         title: \"A \\\"quoted\\\": title\"\n    revision: 1\nlinks:\n  - to: \"build/node\"\n    kind: mentions\n---\n\n\
         See [[build/node]].\n"
    );
    assert_eq!(text, expected);
    assert!(std::fs::read_to_string(out.join("app/index.md")).unwrap().contains("(build/cargo.md)"));
    assert!(std::fs::read_to_string(out.join("app/log.md")).unwrap().contains("applied, ada: test change"));
}

#[test]
fn a_retired_page_does_not_count() {
    let m = memory();
    let s = m.open("app");
    let note = m.save_topic(&s, "step", "Note", "Text.", Some("t")).unwrap().id;
    m.page(&s, "a", "One.", &note);
    m.page(&s, "b", "Two.", &note);
    m.change(&s, json!([{ "op": "retire_page", "address": "b", "base_revision": 1 }])).unwrap();
    assert_eq!(m.engine.overview(&person(), None).unwrap().counts.pages, 1);
    let list = serde_json::to_value(m.engine.workspaces(&person()).unwrap()).unwrap();
    let app = list["items"].as_array().unwrap().iter().find(|w| w["name"] == "app").unwrap().clone();
    assert_eq!(app["pages"], 1);

    let graph = serde_json::to_value(m.engine.graph(&person(), None).unwrap()).unwrap();
    let node = graph["nodes"].as_array().unwrap().iter().find(|node| node["id"] == json!(note)).unwrap();
    assert_eq!(node["cited"], json!(m.entry(&note).cited));
    assert_eq!(node["expires_on"], json!(m.entry(&note).expires_on));
    assert!(node["cited"] == true && node.get("expires_on").is_some());
}

#[cfg(unix)]
#[test]
fn the_export_stays_in_its_folder() {
    use monumentum_core::Code;
    use std::os::unix::fs::symlink;
    let m = memory();
    let s = m.open("app");
    let note = m.save(&s, "note", "Note", "Text.");
    m.page(&s, "area/a", "One.", &note);
    let place = |name: &str| {
        let dir = m.dir.path().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    };
    let outside = place("outside");
    let target = outside.join("file");
    std::fs::write(&target, "mine").unwrap();
    let export = |dir: &std::path::Path| m.engine.export(&person(), dir, Some("app"));

    for (i, link) in ["app", "app/area", "app/area/a.md", "app/index.md", "app/log.md"].into_iter().enumerate() {
        let dir = place(&format!("out{i}"));
        let link = dir.join(link);
        std::fs::create_dir_all(link.parent().unwrap()).unwrap();
        let is_file = link.extension().is_some();
        symlink(if is_file { &target } else { &outside }, &link).unwrap();
        fails(export(&dir), Code::Invalid);
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 1, "{link:?}");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "mine", "{link:?}");
    }

    // The target itself can be a link. A second export replaces the files and leaves nothing else.
    let real = place("real");
    let link = m.dir.path().join("link");
    symlink(&real, &link).unwrap();
    export(&link).unwrap();
    export(&link).unwrap();
    let names = |dir: &std::path::Path| {
        let mut names: Vec<_> =
            std::fs::read_dir(dir).unwrap().map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    };
    assert_eq!(names(&real.join("app")), ["area", "index.md", "log.md"]);
    assert_eq!(names(&real.join("app/area")), ["a.md"]);
}
