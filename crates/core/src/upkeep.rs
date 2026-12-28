//! The work that waits for an agent: the compile queue and the health of the memory.

use crate::error::Result;
use crate::journal;
use crate::model::*;
use crate::similar;
use crate::store::all;
use rusqlite::Connection;
use std::collections::{BTreeSet, HashMap};

/// The entries that wait for a page: candidates first, then the most useful and fresh ones.
pub fn queue(conn: &Connection, scope: &Option<String>, limit: usize) -> Result<Vec<Entry>> {
    all(
        conn,
        "SELECT * FROM memory WHERE waiting AND (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1)))
         ORDER BY candidate DESC, usefulness * decay DESC, seq LIMIT ?2",
        (scope, limit as i64),
        journal::from_row,
    )
}

/// More entries than this are too many for one subject, if a word of fewer entries is there.
const SUBJECT: usize = 60;

/// The subject of each entry: the word of its topic and title that it shares with the most other entries.
pub fn subjects(entries: &[Entry]) -> Vec<String> {
    const EMPTY: &str = " about after all and are but can con como cuando del desde does each esta este for from has have \
        hay into its las los más must new not now one only out over para pero por que should sin sobre some that the \
        their then there this una uno use used uses using was when where which will with without you your ";
    let words: Vec<BTreeSet<String>> = entries
        .iter()
        .map(|entry| {
            let words = similar::words(&format!("{} {}", entry.topic.as_deref().unwrap_or_default(), entry.title));
            let good = |word: &String| {
                word.chars().count() >= 3
                    && !word.chars().all(|c| c.is_ascii_digit())
                    && !EMPTY.contains(&format!(" {word} "))
            };
            words.into_iter().filter(good).collect()
        })
        .collect();
    let mut frequency: HashMap<&str, usize> = HashMap::new();
    for word in words.iter().flatten() {
        *frequency.entry(word).or_default() += 1;
    }
    let choose = |words: &BTreeSet<String>| -> Option<String> {
        let shared = words.iter().map(|word| (frequency[word.as_str()], word)).filter(|(count, _)| *count > 1);
        // The largest group that is not too large, else the smallest one. Of two, the longer word says more.
        let rank = |count: usize| if count <= SUBJECT { (1, count) } else { (0, usize::MAX - count) };
        let best = shared.max_by_key(|(count, word)| (rank(*count), word.chars().count()));
        best.map(|(_, word)| word.clone())
    };
    let chosen: Vec<Option<String>> = words.iter().map(choose).collect();
    let mut members: HashMap<&String, usize> = HashMap::new();
    for word in chosen.iter().flatten() {
        *members.entry(word).or_default() += 1;
    }
    let name = |word: &Option<String>| word.clone().filter(|word| members[word] > 1);
    chosen.iter().map(|word| name(word).unwrap_or_else(|| "other".into())).collect()
}

fn count(number: i64, one: &str) -> String {
    if number == 1 { format!("1 {one}") } else { format!("{number} {one}s") }
}

/// The health without the duplicates. To compare the texts takes long, so it is done when the database is free.
pub struct Checked {
    health: Health,
    /// The id and the title of each text.
    names: Vec<(String, String)>,
    texts: Vec<similar::Text>,
}

/// How much of a long text is compared, in characters.
const COMPARED: usize = 4_000;

pub fn check(conn: &Connection, scope: &Option<String>) -> Result<Checked> {
    let inside = "(?1 IS NULL OR p.workspace IN (SELECT value FROM json_each(?1)))";
    // Each query gives: id, second id or NULL, title, detail.
    let find = |sql: String| {
        all(conn, &sql, [scope], |row| {
            let ids = [row.get::<_, Option<String>>(0)?, row.get(1)?].into_iter().flatten().collect();
            Ok(Finding { ids, title: row.get(2)?, detail: row.get(3)? })
        })
    };
    let mut health = Health {
        broken_links: find(format!(
            "SELECT p.id, t.id, p.title,
                    iif(t.id IS NULL, 'No page has the address ', 'This page is retired: ') || l.target
             FROM link l JOIN item p ON p.id = l.page
             LEFT JOIN item t ON t.kind = 'page' AND t.workspace = p.workspace AND t.name = l.target
             WHERE p.live AND NOT coalesce(t.live, 0) AND l.kind <> 'supersedes' AND {inside} ORDER BY p.name, l.target"
        ))?,
        orphan_pages: find(format!(
            "SELECT p.id, NULL, p.title, 'No link to this page and no link from it: ' || p.name FROM item p
             WHERE p.live AND {inside} AND NOT EXISTS (SELECT 1 FROM link WHERE page = p.id)
               AND NOT EXISTS (SELECT 1 FROM link l JOIN item o ON o.id = l.page
                               WHERE l.target = p.name AND o.workspace = p.workspace AND o.live)
             ORDER BY p.name"
        ))?,
        stale_sources: find(format!(
            "SELECT p.id, e.id, p.title,
                    iif(e.superseded_by IS NOT NULL, 'The source is replaced by ' || e.superseded_by,
                        'The page used revision ' || s.entry_revision || ' of the source. It is now at ' || e.revision)
             FROM source s JOIN item p ON p.id = s.page JOIN item e ON e.id = s.ref
             WHERE p.live AND {inside} AND (e.superseded_by IS NOT NULL OR e.revision <> s.entry_revision)
             ORDER BY p.name, s.rowid"
        ))?,
        contradictions: find(format!(
            "SELECT p.id, t.id, p.title, 'It contradicts ' || t.name FROM link l JOIN item p ON p.id = l.page
             JOIN item t ON t.kind = 'page' AND t.workspace = p.workspace AND t.name = l.target
             WHERE l.kind = 'contradicts' AND p.live AND t.live AND {inside} ORDER BY p.name"
        ))?,
        drafts: find(format!(
            "SELECT p.id, NULL, p.title, 'Draft: ' || p.name FROM item p
             WHERE p.live AND p.status = 'draft' AND {inside} ORDER BY p.name"
        ))?,
        ..Health::default()
    };
    health.stale_sources.extend(find(format!(
        "SELECT p.id, w.correction, p.title,
                'A person corrected the source ' || w.item || '. Read the correction, and cite it in the page'
         FROM item p JOIN wrong_source w ON w.page = p.id WHERE p.live AND {inside} ORDER BY p.name, w.seq"
    ))?);
    health.stale_sources.extend(find(format!(
        "SELECT p.id, NULL, p.title, 'The source ' || s.ref || ' was deleted'
         FROM source s JOIN item p ON p.id = s.page
         WHERE p.live AND s.kind = 'entry' AND {inside} AND NOT EXISTS (SELECT 1 FROM item e WHERE e.id = s.ref)
         ORDER BY p.name, s.rowid"
    ))?);
    for entry in queue(conn, scope, usize::MAX >> 1)? {
        let uses = count(entry.used_count, "use");
        let finding = Finding { ids: vec![entry.id], title: entry.title, detail: format!("{}, {uses}", entry.r#type) };
        if entry.candidate {
            health.candidates.push(finding.clone());
        }
        health.waiting.push(finding);
    }
    let rows = all(
        conn,
        "SELECT id, title, substr(title || ' ' || body, 1, ?2), length(title) + length(body), coalesce(same, ''),
                workspace || ' ' || type || ' ' || coalesce(target, '')
         FROM memory
         WHERE in_force AND (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1))) ORDER BY seq",
        (scope, COMPARED as i64),
        |row| {
            let text = similar::Text {
                start: row.get(2)?,
                length: row.get::<_, i64>(3)? as usize,
                key: row.get(4)?,
                scope: row.get(5)?,
            };
            Ok(((row.get(0)?, row.get(1)?), text))
        },
    )?;
    let (names, texts) = rows.into_iter().unzip();
    Ok(Checked { health, names, texts })
}

impl Checked {
    /// Adds the items in force that say nearly the same.
    pub fn finish(self) -> Health {
        let finding = |group: Vec<usize>| Finding {
            title: self.names[group[0]].1.clone(),
            detail: format!("{} items say nearly the same", group.len()),
            ids: group.into_iter().map(|index| self.names[index].0.clone()).collect(),
        };
        let duplicates = similar::groups(&self.texts).into_iter().map(finding).collect();
        Health { duplicates, ..self.health }
    }
}
