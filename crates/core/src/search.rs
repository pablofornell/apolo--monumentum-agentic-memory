//! Finding and ranking. `score = relevance * worth`; the view `memory` calculates `worth`.

use crate::error::{Error, Result};
use crate::model::*;
use crate::store::{Json, all, first};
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

/// The words of a query as FTS5 strings. Quotes make each word plain text, so no syntax can cause an error.
fn terms(text: &str, prefix: bool) -> Vec<String> {
    // A combining accent is a part of its word.
    let in_word = |c: char| c.is_alphanumeric() || ('\u{300}'..='\u{36f}').contains(&c);
    let mut words: Vec<String> = Vec::new();
    for word in text.split(|c| !in_word(c)).filter(|w| w.contains(char::is_alphanumeric)).map(str::to_lowercase) {
        if !words.contains(&word) {
            words.push(word);
        }
    }
    words.truncate(32);
    let last = words.len().wrapping_sub(1);
    let term =
        |(i, word): (usize, String)| if prefix && i == last { format!("\"{word}\"*") } else { format!("\"{word}\"") };
    words.into_iter().enumerate().map(term).collect()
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
    let terms = terms(wanted.text, wanted.prefix);
    if terms.is_empty() {
        let hint = Some("The query has no words. Search for the words that the text can contain.".into());
        return Ok(SearchResult { hits: vec![], hidden: Hidden::default(), hint });
    }
    let types = wanted.types.map(Json);
    // Each word is one query, so the number of words that match is known. The sum of their BM25 is the BM25 of all.
    let sql = "
        WITH word AS MATERIALIZED (
          SELECT fts.rowid AS seq, -bm25(fts, 4.0, 3.0, 1.0) AS bm
          FROM json_each(?1) AS term CROSS JOIN fts WHERE fts MATCH term.value
        ),
        hit AS MATERIALIZED (SELECT seq, count(*) AS words, sum(bm) AS bm FROM word GROUP BY seq)
        SELECT m.seq, m.id, m.kind, m.workspace, m.type, m.name, m.title, m.superseded_by, m.state, m.worth, m.decay,
               m.confidence, m.usefulness, m.pin, hit.words, hit.bm, max(hit.bm) OVER () AS best
        FROM hit CROSS JOIN memory m ON m.seq = hit.seq
        WHERE (?2 IS NULL OR m.workspace IN (SELECT value FROM json_each(?2)))
          AND (?3 IS NULL OR m.type IN (SELECT value FROM json_each(?3))
               OR m.kind = 'page' AND 'page' IN (SELECT value FROM json_each(?3)))";
    let words = terms.len() as f64;
    let mut hidden = Hidden::default();
    let mut ranked = all(conn, sql, (Json(&terms), wanted.scope, types), |row| {
        ranked_from_row(row, words, row.get::<_, f64>("best")?.max(f64::MIN_POSITIVE))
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

    let query = terms.join(" OR ");
    for one in &mut hits {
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
