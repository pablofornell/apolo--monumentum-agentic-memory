//! The journal: saving, revising and marking entries.

use crate::access::{self, Action};
use crate::error::{Code, Error, Result};
use crate::feedback::{self, count};
use crate::model::*;
use crate::similar::{self, overlap, words};
use crate::store::{Json, all, first, log, new_id, page_of, run, sha256};
use crate::{input, redact, workspace};
use rusqlite::{Connection, Row};
use std::collections::BTreeMap;

pub const MAX_TITLE: usize = 200;
pub const MAX_CONTENT: usize = 20_000;

pub fn from_row(row: &Row) -> rusqlite::Result<Entry> {
    Ok(Entry {
        id: row.get("id")?,
        workspace: row.get("workspace")?,
        r#type: row.get("type")?,
        topic: row.get("name")?,
        title: row.get("title")?,
        content: row.get("body")?,
        author: row.get("author")?,
        author_kind: row.get("author_kind")?,
        session: row.get("session")?,
        revision: row.get("revision")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        fresh_from: row.get("fresh_from")?,
        expires_at: row.get("expires_at")?,
        pinned: row.get("pinned")?,
        verified_by: row.get("verified_by")?,
        verified_at: row.get("verified_at")?,
        superseded_by: row.get("superseded_by")?,
        about: row.get("target")?,
        repeats: row.get("repeats")?,
        credit: row.get("credit")?,
        doubt: row.get("doubt")?,
        used_count: row.get("used_count")?,
        misleading_count: row.get("misleading_count")?,
        corrected_count: row.get("corrected_count")?,
        age_days: row.get("age_days")?,
        decay: row.get("decay")?,
        usefulness: row.get("usefulness")?,
        expires_on: row.get("expires_on")?,
        expired: row.get("expired")?,
        superseded: row.get("superseded")?,
        in_force: row.get("in_force")?,
        cited: row.get("cited")?,
        candidate: row.get("candidate")?,
        waiting: row.get("waiting")?,
    })
}

pub fn get(conn: &Connection, actor: &Actor, id: &str) -> Result<Entry> {
    first(conn, "SELECT * FROM memory WHERE id = ? AND kind = 'entry'", [id], from_row)?
        .filter(|entry| access::check(actor, Action::Read, Some(&entry.workspace)).is_ok())
        .map(|mut entry| {
            feedback::hide_sessions(conn, actor, [&mut entry.session])?;
            Ok(entry)
        })
        .unwrap_or_else(|| Err(Error::not_found("This entry")))
}

/// An entry that is not written yet. All ways to save come together here.
pub struct Draft<'a> {
    pub workspace: &'a str,
    pub session: Option<&'a str>,
    pub entry_type: EntryType,
    pub title: &'a str,
    pub content: &'a str,
    pub topic: Option<&'a str>,
    pub about: Option<&'a str>,
    pub pinned: bool,
    /// The SHA-256 of the key.
    pub request_key: Option<&'a str>,
    /// The correction comes from an undo: the wrong text is already gone, so it is not a fact against the page.
    pub from_undo: bool,
}

impl<'a> Draft<'a> {
    pub fn new(entry_type: EntryType, title: &'a str, content: &'a str) -> Self {
        Self {
            workspace: access::SHARED,
            session: None,
            entry_type,
            title,
            content,
            topic: None,
            about: None,
            pinned: false,
            request_key: None,
            from_undo: false,
        }
    }
}

/// What the save must know about an entry that is already there.
struct Known {
    id: String,
    entry_type: EntryType,
    title: String,
    about: Option<String>,
    revision: i64,
    /// What a person wrote, verified or pinned is not for an agent to change.
    owned: bool,
    verified: bool,
    same: String,
    words: Vec<String>,
}

fn known_from_row(row: &Row) -> rusqlite::Result<Known> {
    let (title, body): (String, String) = (row.get("title")?, row.get("body")?);
    let verified = row.get::<_, Option<String>>("verified_by")?.is_some();
    Ok(Known {
        id: row.get("id")?,
        entry_type: row.get("type")?,
        about: row.get("about")?,
        revision: row.get("revision")?,
        owned: verified || row.get("pinned")? || row.get::<_, ActorKind>("author_kind")? == ActorKind::Person,
        verified,
        same: row.get::<_, Option<String>>("same")?.unwrap_or_default(),
        words: words(&format!("{title} {body}")),
        title,
    })
}

/// An entry that a person ended with a date stays ended: a new save does not go into it.
const OPEN_ENTRY: &str = "kind = 'entry' AND superseded_by IS NULL AND coalesce(now_ms() <= expires_at, 1)";

/// Entries of the workspace that are probably similar. The work has a limit for each trace, so it does not grow with
/// the memory. The newest entries come first.
fn alike(conn: &Connection, traces: &[i64]) -> Result<Vec<Known>> {
    let mut common: BTreeMap<i64, usize> = BTreeMap::new();
    for trace in traces {
        let sql = format!(
            "SELECT item.seq FROM trace t CROSS JOIN item ON item.seq = t.seq WHERE t.hash = ? AND {OPEN_ENTRY}
             ORDER BY t.seq DESC LIMIT 30"
        );
        for seq in all(conn, &sql, [trace], |row| row.get(0))? {
            *common.entry(seq).or_default() += 1;
        }
    }
    let mut best: Vec<(usize, i64)> = common.into_iter().map(|(seq, count)| (count, seq)).collect();
    best.sort_unstable_by(|a, b| b.cmp(a));
    let load = |(_, seq)| first(conn, "SELECT * FROM item WHERE seq = ?", [seq], known_from_row);
    Ok(best.into_iter().take(30).map(load).collect::<Result<Vec<_>>>()?.into_iter().flatten().collect())
}

/// The part of the words that two entries must have in common to be named as similar.
const SIMILAR: f64 = 0.6;

pub fn save(conn: &Connection, actor: &Actor, draft: &Draft, redacted: usize) -> Result<SaveReceipt> {
    let place = draft.workspace;
    access::check(actor, Action::Save, Some(place))?;
    if draft.entry_type == EntryType::Correction || draft.pinned {
        access::check(actor, Action::Decide, Some(place))?;
    }
    workspace::get(conn, place)?;
    let title = input::line("title", draft.title, MAX_TITLE)?;
    let content = input::text("content", draft.content, MAX_CONTENT)?;
    let topic = draft.topic.filter(|t| !t.trim().is_empty()).map(|t| input::line("topic", t, 120)).transpose()?;
    let topic = topic.map(|t| t.to_lowercase());
    // Two different secrets are the same text after they are removed. They must not become one topic.
    if topic.as_ref().is_some_and(|topic| topic.contains(redact::REDACTED)) {
        return Err(Error::invalid("The topic has a secret in it.", "Use a topic that names only the subject."));
    }
    let about = draft.about.map(str::trim).filter(|a| !a.is_empty());
    if let Some(about) = about {
        check_about(conn, actor, draft, about)?;
    }

    let sent = sha256(&serde_json::to_string(&(draft.entry_type, &title, &content, &topic, about, draft.pinned))?);
    if let Some(key) = draft.request_key {
        let receipt = first(
            conn,
            "SELECT receipt, text FROM receipt WHERE workspace = ? AND author = ? AND request_key = ?",
            (place, &actor.name, key),
            |row| Ok((row.get::<_, Json<SaveReceipt>>(0)?, row.get::<_, Option<String>>(1)?)),
        )?;
        if let Some((Json(receipt), first_sent)) = receipt {
            let other = first_sent.is_some_and(|first_sent| first_sent != sent);
            let note = "This `request_key` was used before for a different text. The new text was NOT saved. \
                        To save it, send it again with a new `request_key`.";
            return Ok(SaveReceipt { outcome: Outcome::Retried, note: other.then(|| note.into()), ..receipt });
        }
    }

    let same = similar::key(&title, &content);
    let same_claim =
        |known: &Known| known.entry_type == draft.entry_type && known.about.as_deref() == about && known.same == same;
    let known = match &topic {
        Some(topic) => first(
            conn,
            &format!("SELECT * FROM item WHERE workspace = ? AND name = ? AND {OPEN_ENTRY} ORDER BY seq DESC LIMIT 1"),
            (place, topic),
            known_from_row,
        )?,
        // Without a topic, only an entry with the same text is the same entry.
        None => first(
            conn,
            &format!(
                "SELECT * FROM item WHERE workspace = ? AND same = ? AND type = ? AND about IS ? AND {OPEN_ENTRY}
                 ORDER BY seq DESC LIMIT 1"
            ),
            (place, &same, draft.entry_type, about),
            known_from_row,
        )?,
    };
    let text = words(&format!("{title} {content}"));
    let traces = similar::traces(place, &text);
    let alike = alike(conn, &traces)?;

    let (id, revision, outcome) = match &known {
        Some(known) if same_claim(known) => repeat(conn, actor, known, draft)?,
        Some(known) => {
            if known.owned && actor.kind == ActorKind::Agent {
                return Err(Error::new(
                    Code::PersonOwned,
                    format!("A person wrote, verified or pinned the entry `{}` with this topic.", known.id),
                    "Save your text with a different topic. A person can compare the two.",
                )
                .with(serde_json::json!({ "id": known.id })));
            }
            run(
                conn,
                "UPDATE item SET type = ?2, title = ?3, body = ?4, author = ?5, author_kind = ?6, session = ?7,
                   about = ?8, about_gone = iif(?8 IS NULL, about_gone, NULL), pinned = pinned OR ?9, revision = revision + 1, updated_at = now_ms(),
                   fresh_from = now_ms(), verified_by = NULL, verified_at = NULL, skipped = NULL, same = ?10
                 WHERE id = ?1",
                (
                    &known.id,
                    draft.entry_type,
                    &title,
                    &content,
                    &actor.name,
                    actor.kind,
                    draft.session,
                    about,
                    draft.pinned,
                    &same,
                ),
            )?;
            (known.id.clone(), known.revision + 1, Outcome::Revised)
        }
        None => {
            let id = new_id('e')?;
            run(
                conn,
                "INSERT INTO item(id, kind, workspace, type, name, title, body, author, author_kind, session, about,
                                  pinned, same, created_at, updated_at, fresh_from)
                 VALUES (?, 'entry', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now_ms(), now_ms(), now_ms())",
                (
                    &id,
                    place,
                    draft.entry_type,
                    &topic,
                    &title,
                    &content,
                    &actor.name,
                    actor.kind,
                    draft.session,
                    about,
                    draft.pinned,
                    &same,
                ),
            )?;
            (id, 1, Outcome::Created)
        }
    };
    if matches!(outcome, Outcome::Created | Outcome::Revised) {
        run(
            conn,
            "INSERT INTO revision(item, revision, type, title, body, author, author_kind, at)
             SELECT id, revision, type, title, body, author, author_kind, updated_at FROM item WHERE id = ?",
            [&id],
        )?;
        let old = known.as_ref().map(|known| similar::traces(place, &known.words)).unwrap_or_default();
        for trace in old {
            run(conn, "DELETE FROM trace WHERE hash = ? AND seq = (SELECT seq FROM item WHERE id = ?)", (trace, &id))?;
        }
        for trace in &traces {
            run(conn, "INSERT OR IGNORE INTO trace(hash, seq) SELECT ?, seq FROM item WHERE id = ?", (trace, &id))?;
        }
        let is_new = known.is_none_or(|known| known.about.as_deref() != about);
        if let (Some(about), true, false) = (about, is_new, draft.from_undo) {
            count(conn, about, None, FactKind::Corrected)?;
        }
    }

    let action = match outcome {
        _ if draft.entry_type == EntryType::Correction => ActionKind::Correct,
        Outcome::Revised => ActionKind::Revise,
        Outcome::Repeated => ActionKind::Repeat,
        Outcome::Created | Outcome::Retried => ActionKind::Save,
    };
    log(conn, actor, place, draft.session, action, std::slice::from_ref(&id), Some(&title))?;

    let mut similar: Vec<(f64, Similar)> = alike
        .into_iter()
        .filter(|known| known.id != id)
        .map(|known| (overlap(&known.words, &text), Similar { id: known.id, title: known.title }))
        .filter(|(overlap, _)| *overlap >= SIMILAR)
        .collect();
    similar.sort_by(|a, b| b.0.total_cmp(&a.0));
    let similar = similar.into_iter().take(5).map(|(_, similar)| similar).collect();
    let receipt = SaveReceipt { id, outcome, revision, redacted, similar, note: None };
    if let Some(key) = draft.request_key {
        run(
            conn,
            "INSERT INTO receipt(workspace, author, request_key, receipt, text) VALUES (?, ?, ?, ?, ?)",
            (place, &actor.name, key, Json(&receipt), &sent),
        )?;
    }
    Ok(receipt)
}

/// A correction lives in the workspace of the item, so that each reader of the item also sees the correction.
fn check_about(conn: &Connection, actor: &Actor, draft: &Draft, about: &str) -> Result<()> {
    if draft.entry_type != EntryType::Correction {
        return Err(Error::invalid(
            "Only a `correction` can have `about`.",
            "Use the type `correction`, or remove `about`.",
        ));
    }
    let item = first(conn, "SELECT workspace FROM item WHERE id = ?", [about], |row| row.get::<_, String>(0))?
        .filter(|workspace| access::check(actor, Action::Read, Some(workspace)).is_ok())
        .ok_or_else(|| Error::not_found("The item in `about`"))?;
    if item != draft.workspace {
        return Err(Error::invalid(
            format!("The item in `about` is in the workspace `{item}`."),
            format!("Save the correction in the workspace `{item}`."),
        ));
    }
    Ok(())
}

/// A different open entry with the topic of this entry, when this entry is not ended by a date.
pub fn topic_rival(conn: &Connection, id: &str) -> Result<Option<String>> {
    first(
        conn,
        &format!(
            "SELECT id FROM item WHERE {OPEN_ENTRY} AND id <> ?1 AND (workspace, name) =
               (SELECT workspace, name FROM item WHERE id = ?1 AND coalesce(now_ms() <= expires_at, 1))"
        ),
        [id],
        |row| row.get(0),
    )
}

fn repeat(conn: &Connection, actor: &Actor, known: &Known, draft: &Draft) -> Result<(String, i64, Outcome)> {
    run(
        conn,
        "UPDATE item SET repeats = repeats + 1, fresh_from = now_ms(), pinned = pinned OR ?2 WHERE id = ?1",
        (&known.id, draft.pinned),
    )?;
    // A person who says the same confirms the text, if this person can verify.
    if !known.verified && access::check(actor, Action::Decide, Some(draft.workspace)).is_ok() {
        mark(conn, actor, &known.id, "verified", Some(true))?;
    }
    Ok((known.id.clone(), known.revision, Outcome::Repeated))
}

pub fn list(conn: &Connection, actor: &Actor, query: &EntryQuery) -> Result<List<Entry>> {
    let scope = workspace::scope(conn, actor, query.workspace.as_deref())?;
    let state = match query.state.unwrap_or(EntryFilter::InForce) {
        EntryFilter::InForce => "in_force",
        EntryFilter::Expired => "expired",
        EntryFilter::Superseded => "superseded",
        EntryFilter::Waiting => "waiting",
        EntryFilter::Candidate => "candidate",
        EntryFilter::All => "1",
    };
    let order = match query.sort.unwrap_or(EntrySort::Recent) {
        EntrySort::Recent => "updated_at DESC, seq DESC",
        EntrySort::Useful => "usefulness DESC, used_count DESC, updated_at DESC, seq DESC",
        EntrySort::Expiring => "expires_on IS NULL, expires_on, seq DESC",
    };
    let from = format!(
        "memory WHERE kind = 'entry' AND {state} AND (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1)))
         AND (?2 IS NULL OR type = ?2)"
    );
    let mut list =
        page_of(conn, &from, order, &[("?1", &scope), ("?2", &query.r#type)], (query.limit, query.offset), from_row)?;
    feedback::hide_sessions(conn, actor, list.items.iter_mut().map(|entry| &mut entry.session))?;
    Ok(list)
}

/// The corrections about an item, newest first.
pub fn corrections(conn: &Connection, item: &str) -> Result<Vec<Entry>> {
    all(conn, "SELECT * FROM memory WHERE about = ? AND type = 'correction' ORDER BY seq DESC", [item], from_row)
}

pub fn detail(conn: &Connection, actor: &Actor, id: &str) -> Result<EntryDetail> {
    let entry = get(conn, actor, id)?;
    let revisions = all(conn, "SELECT * FROM revision WHERE item = ? ORDER BY revision DESC", [id], |row| {
        Ok(EntryRevision {
            revision: row.get("revision")?,
            title: row.get("title")?,
            content: row.get("body")?,
            author: row.get("author")?,
            at: row.get("at")?,
        })
    })?;
    // An entry of `shared` can be cited in a workspace that this actor cannot read.
    let cited_by = all(
        conn,
        "SELECT p.id, p.name, p.title FROM source s JOIN item p ON p.id = s.page
         WHERE s.ref = ?1 AND p.live AND (?2 IS NULL OR p.workspace IN (SELECT value FROM json_each(?2)))
         ORDER BY p.name",
        (id, access::scope(actor, None)?),
        |row| Ok(PageRef { id: row.get(0)?, address: row.get(1)?, title: row.get(2)? }),
    )?;
    let mut corrections = corrections(conn, id)?;
    feedback::hide_sessions(conn, actor, corrections.iter_mut().map(|entry| &mut entry.session))?;
    // An entry of `shared` can be used in sessions that this actor cannot read.
    let evidence = all(
        conn,
        "SELECT * FROM evidence WHERE item = ?1 AND (?2 IS NULL OR session IS NULL OR session IN
           (SELECT id FROM session WHERE workspace IN (SELECT value FROM json_each(?2)))) ORDER BY rowid DESC",
        (id, access::scope(actor, None)?),
        feedback::evidence_from_row,
    )?;
    Ok(EntryDetail { entry, revisions, cited_by, corrections, evidence })
}

/// The marks that entries and pages have in common.
pub fn mark(conn: &Connection, actor: &Actor, id: &str, column: &str, on: Option<bool>) -> Result<Option<String>> {
    let Some(on) = on else { return Ok(None) };
    if column == "verified" {
        // The mark is also on the revision: it tells which text the person checked.
        let by = on.then_some(&actor.name);
        run(
            conn,
            "UPDATE item SET verified_by = ?2, verified_at = iif(?2 IS NULL, NULL, now_ms()) WHERE id = ?1",
            (id, by),
        )?;
        run(
            conn,
            "UPDATE revision SET verified_by = ?2, verified_at = iif(?2 IS NULL, NULL, now_ms())
             WHERE item = ?1 AND (?2 IS NULL OR revision = (SELECT revision FROM item WHERE id = ?1))",
            (id, by),
        )?;
    } else {
        run(conn, &format!("UPDATE item SET {column} = ?2 WHERE id = ?1"), (id, on))?;
    }
    Ok(Some(if on { column.to_string() } else { format!("not {column}") }))
}

pub fn patch(conn: &Connection, actor: &Actor, id: &str, patch: &EntryPatch) -> Result<Entry> {
    let entry = get(conn, actor, id)?;
    access::check(actor, Action::Decide, Some(&entry.workspace))?;
    let is_open = || -> Result<bool> {
        Ok(first(conn, &format!("SELECT 1 FROM item WHERE id = ? AND {OPEN_ENTRY}"), [id], |_| Ok(()))?.is_some())
    };
    let was_open = is_open()?;
    let mut done =
        vec![mark(conn, actor, id, "pinned", patch.pinned)?, mark(conn, actor, id, "verified", patch.verified)?];
    if let Some(date) = patch.expires_at {
        if date.is_some_and(|date| date < 0) {
            return Err(Error::invalid("`expires_at` is not a time.", "Send milliseconds since the epoch, or null."));
        }
        run(conn, "UPDATE item SET expires_at = ? WHERE id = ?", (date, id))?;
        let opens = !was_open && is_open()?;
        if let Some(rival) = topic_rival(conn, id)?.filter(|_| opens) {
            return Err(Error::new(
                Code::Conflict,
                format!("The entry `{rival}` now has the topic of this entry."),
                "A topic has one entry in force. End the other entry first, or make a new entry with a different topic.",
            )
            .with(serde_json::json!({ "differences": [{ "id": id, "same_topic": rival }] })));
        }
        done.push(Some(if date.is_some() { "expiry date".into() } else { "no expiry date".into() }));
    }
    log_marks(conn, actor, &entry.workspace, id, done)?;
    get(conn, actor, id)
}

pub fn log_marks(conn: &Connection, actor: &Actor, workspace: &str, id: &str, done: Vec<Option<String>>) -> Result<()> {
    let done: Vec<String> = done.into_iter().flatten().collect();
    if !done.is_empty() {
        log(conn, actor, workspace, None, ActionKind::Mark, &[id.to_string()], Some(&done.join(", ")))?;
    }
    Ok(())
}
