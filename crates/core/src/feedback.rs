//! Sessions, and the facts that they report: what was used, what was shown, what was misleading.

use crate::access::{self, Action, SHARED};
use crate::error::{Code, Error, Result};
use crate::model::*;
use crate::store::{Json, all, first, log, new_id, page_of, run};
use crate::{input, journal, workspace};
use rusqlite::{Connection, Row};
use std::collections::BTreeSet;

fn from_row(row: &Row) -> rusqlite::Result<Session> {
    Ok(Session {
        id: row.get("id")?,
        workspace: row.get("workspace")?,
        agent: row.get("agent")?,
        task: row.get("task")?,
        purpose: row.get("purpose")?,
        opened_at: row.get("opened_at")?,
        closed_at: row.get("closed_at")?,
        summary: row.get("summary")?,
    })
}

pub fn evidence_from_row(row: &Row) -> rusqlite::Result<Evidence> {
    Ok(Evidence {
        item: row.get("item")?,
        session: row.get("session")?,
        fact: row.get("fact")?,
        weight: row.get("weight")?,
        day: row.get("day")?,
    })
}

/// Removes the ids of sessions in workspaces that the actor cannot read. An item or a log row of `shared`
/// can come from such a session.
pub fn hide_sessions<'a>(
    conn: &Connection,
    actor: &Actor,
    sessions: impl IntoIterator<Item = &'a mut Option<String>>,
) -> Result<()> {
    if actor.workspaces.is_none() {
        return Ok(());
    }
    for session in sessions {
        if let Some(id) = session {
            let place =
                first(conn, "SELECT workspace FROM session WHERE id = ?", [&*id], |row| row.get::<_, String>(0))?;
            if place.is_none_or(|place| access::check(actor, Action::Read, Some(&place)).is_err()) {
                *session = None;
            }
        }
    }
    Ok(())
}

/// Opens a session. Gives it, and tells if its workspace is new.
pub fn open(conn: &Connection, actor: &Actor, wanted: &OpenInput) -> Result<(Session, bool)> {
    let name = input::workspace(&wanted.workspace)?;
    access::check(actor, Action::Read, Some(&name))?;
    let task = input::optional("task", wanted.task.as_deref(), 4000)?.unwrap_or_default();
    let created = workspace::find(conn, &name)?.is_none();
    if created {
        if access::check(actor, Action::Save, Some(&name)).is_err() {
            workspace::get(conn, &name)?; // Gives the error "does not exist".
        }
        workspace::insert(conn, &name, "")?;
    }
    let id = new_id('s')?;
    run(
        conn,
        "INSERT INTO session(id, workspace, agent, task, purpose, opened_at) VALUES (?, ?, ?, ?, ?, now_ms())",
        (&id, &name, &actor.name, &task, wanted.purpose.unwrap_or(Purpose::Work)),
    )?;
    log(conn, actor, &name, Some(&id), ActionKind::Open, &[], Some(&task))?;
    Ok((get(conn, actor, &id)?, created))
}

fn get(conn: &Connection, actor: &Actor, id: &str) -> Result<Session> {
    let session = first(conn, "SELECT * FROM session WHERE id = ?", [id], from_row)?;
    session.filter(|s| access::check(actor, Action::Read, Some(&s.workspace)).is_ok()).ok_or_else(|| {
        Error::new(
            Code::NotFound,
            "This session does not exist, or you cannot read it.",
            "Open a session with `memory_open` and use the id that it returns.",
        )
    })
}

/// The session of this actor. The permission is checked again in each call, because a key can change.
fn own(conn: &Connection, actor: &Actor, id: &str) -> Result<Session> {
    let session = get(conn, actor, id)?;
    if session.agent != actor.name {
        return Err(Error::new(
            Code::Forbidden,
            "This session belongs to a different agent.",
            "Open your own session with `memory_open`.",
        ));
    }
    Ok(session)
}

/// The open session of this actor, for an action in its workspace.
pub fn current(conn: &Connection, actor: &Actor, action: Action, id: &str) -> Result<Session> {
    let session = own(conn, actor, id)?;
    if session.closed_at.is_some() {
        return Err(Error::new(
            Code::WrongState,
            "This session is closed.",
            "Open a new session with `memory_open` and call the tool again with its id.",
        ));
    }
    access::check(actor, action, Some(&session.workspace))?;
    Ok(session)
}

/// Records one fact about an item, and what follows from it. An item has one fact for each session and day.
/// Gives `false` if there was already one.
pub fn count(conn: &Connection, item: &str, session: Option<&str>, fact: FactKind) -> Result<bool> {
    let (weight, effect) = match fact {
        FactKind::Used => {
            (0.5, "credit = credit + ?2, used_count = used_count + 1, fresh_from = now_ms(), blocked = 0")
        }
        FactKind::Unused => (0.25, "doubt = doubt + ?2"),
        FactKind::Misleading => (1.0, "doubt = doubt + ?2, misleading_count = misleading_count + 1"),
        FactKind::Corrected => (1.0, "doubt = doubt + ?2, corrected_count = corrected_count + 1"),
        FactKind::Undone => (1.0, "doubt = doubt + ?2, blocked = 1"),
    };
    let added = run(
        conn,
        "INSERT OR IGNORE INTO evidence(item, session, fact, weight, day)
         VALUES (?, ?, ?, ?, date(now_ms() / 1000, 'unixepoch'))",
        (item, session, fact, weight),
    )?;
    if added == 1 {
        run(conn, &format!("UPDATE item SET {effect} WHERE id = ?1"), (item, weight))?;
    }
    Ok(added == 1)
}

/// An item that the actor can read, from its id or its address.
pub struct Found {
    pub id: String,
    pub kind: ItemKind,
    pub workspace: String,
}

/// Finds an item by its id, or by its address in the workspace and then in `shared`. A page in use comes before
/// a retired one, as in the map of the pages.
pub fn resolve(conn: &Connection, actor: &Actor, name: &str, workspace: &str) -> Result<Option<Found>> {
    let name = name.trim();
    let map = |row: &Row| Ok(Found { id: row.get(0)?, kind: row.get(1)?, workspace: row.get(2)? });
    let found = match input::as_address(name) {
        // An id has a `_`, an address cannot have one.
        None => first(conn, "SELECT id, kind, workspace FROM item WHERE id = ?", [name], map)?,
        Some(address) => first(
            conn,
            "SELECT id, kind, workspace FROM item WHERE kind = 'page' AND name = ?1 AND workspace IN (?2, ?3)
             ORDER BY live DESC, workspace = ?2 DESC",
            [address.as_str(), workspace, SHARED],
            map,
        )?,
    };
    Ok(found.filter(|f| access::check(actor, Action::Read, Some(&f.workspace)).is_ok()))
}

/// Logs what a session showed. Each row goes to the workspace of its items, so the log of one workspace
/// does not tell about a different one. Items of `shared` go with the main workspace.
pub fn log_shown(
    conn: &Connection,
    actor: &Actor,
    session: &Session,
    action: ActionKind,
    items: &[(String, String)],
    (main, text): (&str, Option<&str>),
) -> Result<()> {
    let home = |workspace: &String| if workspace == SHARED { main.to_string() } else { workspace.clone() };
    let mut places: BTreeSet<String> = items.iter().map(|(_, workspace)| home(workspace)).collect();
    if places.is_empty() {
        places.insert(main.to_string());
    }
    for place in places {
        let ids: Vec<String> = items.iter().filter(|(_, w)| home(w) == place).map(|(id, _)| id.clone()).collect();
        log(conn, actor, &place, Some(&session.id), action, &ids, text)?;
    }
    Ok(())
}

/// The items of the log rows of a session with one of these actions.
fn logged(conn: &Connection, session: &str, actions: &[ActionKind]) -> Result<BTreeSet<String>> {
    let ids = all(
        conn,
        "SELECT DISTINCT j.value FROM activity a, json_each(a.items) j
         WHERE a.session = ?1 AND a.action IN (SELECT value FROM json_each(?2))",
        (session, Json(actions)),
        |row| row.get(0),
    )?;
    Ok(ids.into_iter().collect())
}

pub fn close(conn: &Connection, actor: &Actor, wanted: &CloseInput, redacted: usize) -> Result<CloseReceipt> {
    let session = own(conn, actor, &wanted.session)?;
    if session.closed_at.is_some() {
        let receipt: Json<CloseReceipt> =
            conn.query_row("SELECT receipt FROM session WHERE id = ?", [&session.id], |row| row.get(0))?;
        if session.summary.as_deref() == Some(wanted.summary.trim()) {
            return Ok(receipt.0); // The same call again.
        }
        let note = "This session was already closed, and this is its first receipt. The new summary was NOT saved, and \
                    nothing was counted. To save it, open a new session.";
        return Ok(CloseReceipt { note: Some(note.into()), ..receipt.0 });
    }
    let summary = input::text("summary", &wanted.summary, journal::MAX_CONTENT)?;
    let used = wanted.used.as_deref().unwrap_or_default();
    let misleading = wanted.misleading.as_deref().unwrap_or_default();
    input::at_most("used", used.len(), 500)?;
    input::at_most("misleading", misleading.len(), 100)?;

    // All names are checked before the first write, and all wrong names are in one error.
    let mut wrong = Vec::new();
    let mut find = |name: &str| -> Result<Option<Found>> {
        let found = resolve(conn, actor, name, &session.workspace)?;
        if found.is_none() {
            wrong.push(name.to_string());
        }
        Ok(found)
    };
    let mut used_ids = BTreeSet::new();
    for name in used {
        used_ids.extend(find(name)?.map(|f| f.id));
    }
    let mut misled = Vec::new();
    for one in misleading {
        let why = input::line("why", &one.why, 1000)?;
        misled.extend(find(&one.item)?.map(|f| (f, why)));
    }
    if !wrong.is_empty() {
        return Err(Error::new(
            Code::NotFound,
            format!("These items do not exist, or you cannot read them: {}.", wrong.join(", ")),
            "Nothing was counted and the session is still open. Close it again with only the ids that a tool showed you.",
        ));
    }

    let mut receipt = CloseReceipt {
        session: session.id.clone(),
        summary: None,
        used: 0,
        unused: 0,
        misleading: 0,
        not_counted: 0,
        redacted,
        note: None,
    };
    let mut notes: Vec<String> = Vec::new();
    // An item that helped and also misled is misleading: the warning is worth more.
    let misled_ids: BTreeSet<String> = misled.iter().map(|(f, _)| f.id.clone()).collect();
    let both: Vec<&str> = used_ids.intersection(&misled_ids).map(String::as_str).collect();
    if !both.is_empty() {
        notes.push(format!("In `used` and in `misleading`, so only misleading: {}.", both.join(", ")));
    }
    let mut own = Vec::new();
    let facts = [
        (FactKind::Misleading, misled_ids.clone()),
        (FactKind::Used, used_ids.difference(&misled_ids).cloned().collect()),
        (
            FactKind::Unused,
            logged(conn, &session.id, &[ActionKind::Search, ActionKind::Context, ActionKind::Read])?
                .into_iter()
                .filter(|id| !used_ids.contains(id) && !misled_ids.contains(id))
                .collect(),
        ),
    ];
    use ActionKind::{Change, Hold, Repeat, Revise, Save};
    let mut written = logged(conn, &session.id, &[Save, Revise, Repeat, Change, Hold])?;
    // A new page of a held change gets its id when a person approves it.
    written.extend(all(
        conn,
        "SELECT r.item FROM revision r JOIN change c ON c.id = r.change WHERE c.session = ?",
        [&session.id],
        |row| row.get::<_, String>(0),
    )?);
    for (fact, ids) in facts {
        for id in ids {
            let counts = session.purpose == Purpose::Work && !written.contains(&id);
            if counts && count(conn, &id, Some(&session.id), fact)? {
                match fact {
                    FactKind::Used => receipt.used += 1,
                    FactKind::Misleading => receipt.misleading += 1,
                    _ => receipt.unused += 1,
                }
            } else if fact != FactKind::Unused {
                receipt.not_counted += 1;
                own.push(id);
            }
        }
    }
    if session.purpose == Purpose::Maintenance && !own.is_empty() {
        notes.push("Not counted: nothing counts as use in a session with the purpose `maintenance`.".into());
    } else if !own.is_empty() {
        notes.push(format!("Not counted, because this session wrote them itself: {}.", own.join(", ")));
    }
    receipt.note = (!notes.is_empty()).then(|| notes.join(" "));
    for (item, why) in misled {
        log_shown(
            conn,
            actor,
            &session,
            ActionKind::Mark,
            &[(item.id, item.workspace)],
            (&session.workspace, Some(&format!("misleading: {why}"))),
        )?;
    }

    // A reader can close a session, but cannot save an entry.
    if access::check(actor, Action::Save, Some(&session.workspace)).is_ok() {
        let about = if session.task.is_empty() { &session.workspace } else { &session.task };
        let title: String = format!("Summary: {about}").chars().take(journal::MAX_TITLE).collect();
        let entry = journal::Draft {
            workspace: &session.workspace,
            session: Some(&session.id),
            ..journal::Draft::new(EntryType::Summary, &title, &summary)
        };
        receipt.summary = Some(journal::save(conn, actor, &entry, 0)?.id);
    }
    run(
        conn,
        "UPDATE session SET closed_at = now_ms(), summary = ?, receipt = ? WHERE id = ?",
        (&summary, Json(&receipt), &session.id),
    )?;
    let items: Vec<String> = receipt.summary.iter().cloned().collect();
    log(conn, actor, &session.workspace, Some(&session.id), ActionKind::Close, &items, None)?;
    Ok(receipt)
}

/// `?1` is what the list shows, `?2` is what the actor can read.
const INFO: &str = "SELECT s.*,
      (SELECT count(*) FROM activity a WHERE a.session = s.id AND a.action IN ('save', 'revise', 'repeat')
         AND (?2 IS NULL OR a.workspace IN (SELECT value FROM json_each(?2)))) AS saved,
      (SELECT count(*) FROM evidence e JOIN item i ON i.id = e.item WHERE e.session = s.id AND e.fact = 'used'
         AND (?2 IS NULL OR i.workspace IN (SELECT value FROM json_each(?2)))) AS used,
      (SELECT count(*) FROM evidence e JOIN item i ON i.id = e.item WHERE e.session = s.id AND e.fact = 'misleading'
         AND (?2 IS NULL OR i.workspace IN (SELECT value FROM json_each(?2)))) AS misleading
    FROM session s WHERE ?1 IS NULL OR s.workspace IN (SELECT value FROM json_each(?1))";

pub fn list(conn: &Connection, actor: &Actor, query: &SessionQuery) -> Result<List<SessionInfo>> {
    let scope = workspace::scope(conn, actor, query.workspace.as_deref())?;
    let visible = access::scope(actor, None)?;
    page_of(
        conn,
        &format!("({INFO})"),
        "seq DESC",
        &[("?1", &scope), ("?2", &visible)],
        (query.limit, query.offset),
        |row| {
            Ok(SessionInfo {
                session: from_row(row)?,
                saved: row.get("saved")?,
                used: row.get("used")?,
                misleading: row.get("misleading")?,
            })
        },
    )
}

pub fn detail(conn: &Connection, actor: &Actor, id: &str) -> Result<SessionDetail> {
    let session = get(conn, actor, id)?;
    let scope = access::scope(actor, None)?;
    let activity = all(
        conn,
        "SELECT * FROM activity WHERE session = ?1
           AND (?2 IS NULL OR workspace IN (SELECT value FROM json_each(?2))) ORDER BY id",
        (id, &scope),
        crate::views::activity_from_row,
    )?;
    let evidence = all(
        conn,
        "SELECT e.* FROM evidence e JOIN item i ON i.id = e.item WHERE e.session = ?1
           AND (?2 IS NULL OR i.workspace IN (SELECT value FROM json_each(?2))) ORDER BY e.rowid",
        (id, &scope),
        evidence_from_row,
    )?;
    Ok(SessionDetail { session, activity, evidence })
}
