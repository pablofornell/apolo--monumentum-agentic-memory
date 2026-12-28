//! Finding and ranking. `score = relevance * worth`; the view `memory` calculates `worth`.

use crate::error::{Error, Result};
use crate::model::*;
use crate::store::{Json, all, first, sha256};
use rusqlite::functions::FunctionFlags;
use rusqlite::{Connection, Row};
use std::collections::HashMap;

pub struct Wanted<'a> {
    pub text: &'a str,
    /// The last word is perhaps not complete: a person is still typing it.
    pub prefix: bool,
    /// See `access::scope`.
    pub scope: &'a Option<String>,
    pub types: Option<&'a [String]>,
    pub include_hidden: bool,
    pub limit: usize,
}

/// A combining accent is a part of its word.
fn in_word(c: char) -> bool {
    c.is_alphanumeric() || ('\u{300}'..='\u{36f}').contains(&c)
}

/// The mark of a workspace in the index. All marks have the same length, so a mark and a word cannot look like others.
/// The marks are in the database, so the calculation must stay the same.
fn place(workspace: &str) -> String {
    sha256(workspace)[..10].to_string()
}

/// Puts the mark before each word. The number of words stays the same, so `snippet` finds them in the plain text.
fn placed(place: &str, text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    let mut inside = false;
    for c in text.chars() {
        if !inside && c.is_alphanumeric() {
            out.push_str(place);
            inside = true;
        }
        inside &= in_word(c);
        out.push(c);
    }
    out
}

/// How much a word says, as `bm25` of FTS5 calculates it.
fn rarity(all: f64, with_word: f64) -> f64 {
    let rarity = ((all - with_word + 0.5) / (with_word + 0.5)).ln();
    if rarity > 0.0 { rarity } else { 1e-6 }
}

/// The SQL functions of the index. A program that writes to `item` needs them.
pub fn add_functions(conn: &Connection) -> rusqlite::Result<()> {
    let pure = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_INNOCUOUS;
    conn.create_scalar_function("placed", 2, pure, |ctx| {
        let place = place(ctx.get_raw(0).as_str()?);
        Ok(ctx.get_raw(1).as_str_or_null()?.map(|text| placed(&place, text)))
    })?;
    conn.create_scalar_function("rarity", 2, pure, |ctx| Ok(rarity(ctx.get(0)?, ctx.get(1)?)))
}

/// The words of a query, each one time.
fn query_words(text: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for word in text.split(|c| !in_word(c)).filter(|w| w.contains(char::is_alphanumeric)).map(str::to_lowercase) {
        if !words.contains(&word) {
            words.push(word);
        }
    }
    words.truncate(32);
    words
}

/// The words as FTS5 strings for one workspace. Quotes make each word plain text, so no syntax can cause an error.
fn terms(words: &[String], prefix: bool, workspace: &str) -> Vec<String> {
    let place = place(workspace);
    let term = |(i, word): (usize, &String)| {
        let end = if prefix && i + 1 == words.len() { "*" } else { "" };
        format!("\"{}\"{end}", placed(&place, word))
    };
    words.iter().enumerate().map(term).collect()
}

/// The names of the workspaces in a scope.
fn places(conn: &Connection, scope: &Option<String>) -> Result<Vec<String>> {
    let sql = "SELECT name FROM workspace WHERE ?1 IS NULL OR name IN (SELECT value FROM json_each(?1))";
    all(conn, sql, [scope], |row| row.get(0))
}

struct Ranked {
    seq: i64,
    hit: Hit,
    superseded_by: Option<String>,
}

fn ranked_from_row(row: &Row, words: f64, best: f64) -> rusqlite::Result<Ranked> {
    let kind: ItemKind = row.get("kind")?;
    let name: Option<String> = row.get("name")?;
    // The part of the words that match, and how well they match in relation to the best hit.
    let relevance = row.get::<_, f64>("words")? / words * (0.5 + 0.5 * row.get::<_, f64>("bm")? / best);
    Ok(Ranked {
        seq: row.get("seq")?,
        superseded_by: row.get("superseded_by")?,
        hit: Hit {
            kind,
            id: row.get("id")?,
            workspace: row.get("workspace")?,
            r#type: row.get("type")?,
            address: name.filter(|_| kind == ItemKind::Page),
            title: row.get("title")?,
            snippet: String::new(),
            score: relevance * row.get::<_, f64>("worth")?,
            factors: Factors {
                relevance,
                decay: row.get("decay")?,
                confidence: row.get("confidence")?,
                usefulness: row.get("usefulness")?,
                pinned: row.get("pin")?,
            },
            state: row.get("state")?,
        },
    })
}

/// A wrong type would look like a search without a result.
pub fn check_types(conn: &Connection, scope: &Option<String>, types: &[String]) -> Result<()> {
    const PAGES: [&str; 7] = ["page", "concept", "guide", "reference", "decision", "project", "incident"];
    for name in types.iter().filter(|name| !PAGES.contains(&name.as_str()) && EntryType::parse(name).is_none()) {
        let used = first(
            conn,
            "SELECT 1 FROM item WHERE kind = 'page' AND type = ?1
               AND (?2 IS NULL OR workspace IN (SELECT value FROM json_each(?2))) LIMIT 1",
            (name, scope),
            |_| Ok(()),
        )?;
        if used.is_none() {
            return Err(Error::invalid(
                format!("Nothing has the type `{}`.", name.split_whitespace().collect::<Vec<_>>().join(" ")),
                "Use a type of an entry (`step`, `attempt`, `summary`, `note`, `lesson`, `decision`, `fact`, `preference`, \
                 `correction`), `page` for all pages, or a type of a page such as `guide`.",
            ));
        }
    }
    Ok(())
}

pub fn search(conn: &Connection, wanted: &Wanted) -> Result<SearchResult> {
    let words = query_words(wanted.text);
    if words.is_empty() {
        let hint = Some("The query has no words. Search for the words that the text can contain.".into());
        return Ok(SearchResult { hits: vec![], hidden: Hidden::default(), hint });
    }
    let types = wanted.types.map(Json);
    // Each word is one query for each workspace, so the number of words that match is known, and the words of other
    // workspaces cost nothing. The sum of their BM25 is the BM25 of all.
    let mut queries: Vec<(usize, String)> = Vec::new();
    let places = places(conn, wanted.scope)?;
    for place in &places {
        queries.extend(terms(&words, wanted.prefix, place).into_iter().enumerate());
    }
    // `bm25` compares the rows of one workspace with the size of all. `rate` makes it how rare the word is in the scope:
    // a common word must not count more because other workspaces are large, or because `shared` has it one time.
    let sql = "
        WITH term AS MATERIALIZED (
          SELECT key, json_extract(value, '$[0]') AS word, json_extract(value, '$[1]') AS text FROM json_each(?1)
        ),
        found AS MATERIALIZED (
          SELECT fts.rowid AS seq, term.key, term.word, -bm25(fts, 4.0, 3.0, 1.0) AS bm
          FROM term CROSS JOIN fts WHERE fts MATCH term.text
        ),
        number AS (SELECT key, word, count(*) AS own FROM found GROUP BY key),
        size AS MATERIALIZED (
          SELECT (SELECT count(*) FROM item) AS total,
            (SELECT count(*) FROM json_each(?4) p CROSS JOIN item i ON i.workspace = p.value AND i.kind = 'entry')
            + (SELECT count(*) FROM json_each(?4) p CROSS JOIN item i ON i.workspace = p.value AND i.kind = 'page')
            AS inside
        ),
        rate AS MATERIALIZED (
          SELECT key, rarity(inside, sum(own) OVER (PARTITION BY word)) / rarity(total, own) AS rate FROM number, size
        ),
        hit AS MATERIALIZED (
          SELECT seq, count(*) AS words, sum(bm * rate) AS bm FROM found JOIN rate USING (key) GROUP BY seq
        )
        SELECT m.seq, m.id, m.kind, m.workspace, m.type, m.name, m.title, m.superseded_by, m.state, m.worth, m.decay,
               m.confidence, m.usefulness, m.pin, hit.words, hit.bm, max(hit.bm) OVER () AS best
        FROM hit CROSS JOIN memory m ON m.seq = hit.seq
        WHERE (?2 IS NULL OR m.workspace IN (SELECT value FROM json_each(?2)))
          AND (?3 IS NULL OR m.type IN (SELECT value FROM json_each(?3))
               OR m.kind = 'page' AND 'page' IN (SELECT value FROM json_each(?3)))";
    let number = words.len() as f64;
    let mut hidden = Hidden::default();
    let mut ranked = all(conn, sql, (Json(&queries), wanted.scope, types, Json(&places)), |row| {
        ranked_from_row(row, number, row.get::<_, f64>("best")?.max(f64::MIN_POSITIVE))
    })?;
    for one in &ranked {
        match one.hit.state {
            ItemState::InForce => {}
            ItemState::Expired => hidden.expired += 1,
            ItemState::Superseded => hidden.superseded += 1,
            ItemState::Retired => hidden.retired += 1,
        }
    }
    if !wanted.include_hidden {
        ranked.retain(|one| one.hit.state == ItemState::InForce);
    }
    let mut hits = in_order(conn, ranked)?;
    hits.truncate(wanted.limit);

    for one in &mut hits {
        let query = terms(&words, wanted.prefix, &one.hit.workspace).join(" OR ");
        one.hit.snippet = first(
            conn,
            "SELECT snippet(fts, 2, char(2), char(3), '…', 32) FROM fts WHERE fts MATCH ?1 AND rowid = ?2",
            (&query, one.seq),
            |row| row.get(0),
        )?
        .unwrap_or_default();
    }
    let hint = hint(&hidden, wanted.include_hidden);
    Ok(SearchResult { hits: hits.into_iter().map(|one| one.hit).collect(), hidden, hint })
}

/// A correction in force gets at least the score of what it corrects, and of the pages that still say the wrong thing.
/// So a reader who looks only at the first results sees it.
fn raise_corrections(conn: &Connection, ranked: &mut [(usize, Ranked)]) -> Result<()> {
    let is_correction = |one: &Ranked| {
        one.hit.kind == ItemKind::Entry && one.hit.r#type == "correction" && one.hit.state == ItemState::InForce
    };
    let mut scores: HashMap<String, f64> = ranked.iter().map(|(_, r)| (r.hit.id.clone(), r.hit.score)).collect();
    let mut corrections: Vec<&mut Ranked> =
        ranked.iter_mut().map(|(_, one)| one).filter(|one| is_correction(one)).collect();
    // A correction of a correction is newer than it.
    corrections.sort_by_key(|one| one.seq);
    for one in corrections {
        let wrong = all(
            conn,
            "SELECT about FROM item WHERE id = ?1 AND about IS NOT NULL
             UNION SELECT page FROM wrong_source WHERE correction = ?1",
            [&one.hit.id],
            |row| row.get::<_, String>(0),
        )?;
        for score in wrong.iter().filter_map(|id| scores.get(id)) {
            one.hit.score = one.hit.score.max(*score);
        }
        scores.insert(one.hit.id.clone(), one.hit.score);
    }
    Ok(())
}

/// Best first. A replaced item gets at most the score of its replacement, and comes after it.
fn in_order(conn: &Connection, ranked: Vec<Ranked>) -> Result<Vec<Ranked>> {
    let scores: HashMap<String, f64> = ranked.iter().map(|r| (r.hit.id.clone(), r.hit.score)).collect();
    let mut keyed: Vec<(usize, Ranked)> = ranked
        .into_iter()
        .map(|mut one| {
            let (mut depth, mut next) = (0, one.superseded_by.clone());
            // The engine refuses a circle of replacements. The limit protects the reader from a damaged file.
            while let Some(id) = next.filter(|_| depth < 100) {
                // A replacement that does not match the query is still a part of the chain.
                if let Some(score) = scores.get(&id) {
                    one.hit.score = one.hit.score.min(*score);
                }
                depth += 1;
                next = first(conn, "SELECT superseded_by FROM item WHERE id = ?", [&id], |row| row.get(0))?.flatten();
            }
            Ok((depth, one))
        })
        .collect::<Result<_>>()?;
    raise_corrections(conn, &mut keyed)?;
    let other = |one: &Ranked| one.hit.r#type != "correction";
    keyed.sort_by(|(a_depth, a), (b_depth, b)| {
        let score = b.hit.score.total_cmp(&a.hit.score);
        score.then(a_depth.cmp(b_depth)).then(other(a).cmp(&other(b))).then(b.seq.cmp(&a.seq))
    });
    Ok(keyed.into_iter().map(|(_, one)| one).collect())
}

fn hint(hidden: &Hidden, included: bool) -> Option<String> {
    let parts: Vec<String> =
        [(hidden.expired, "expired"), (hidden.superseded, "replaced"), (hidden.retired, "retired")]
            .iter()
            .filter(|(count, _)| *count > 0)
            .map(|(count, name)| format!("{count} {name}"))
            .collect();
    (!parts.is_empty() && !included).then(|| {
        format!("Hidden items also match: {}. Search again with `include_hidden: true` to see them.", parts.join(", "))
    })
}
