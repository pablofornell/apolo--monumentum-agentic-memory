//! Deleting for ever: for a secret that came in, and for data that nobody needs. Only a person can do it.
//!
//! The text of an item is in more places than its row: revisions, the search index, changes, the log and receipts.
//! All of them are here, so a new place for text must be added here too.

use crate::access::{self, Action, SHARED};
use crate::error::{Error, Result};
use crate::model::*;
use crate::store::{Json, all, first, log, run};
use crate::{input, workspace};
use rusqlite::Connection;

struct Item<'a> {
    id: &'a str,
    /// Of a page.
    address: Option<String>,
    workspace: String,
}

impl Item<'_> {
    fn is_at(&self, address: &str) -> bool {
        self.address.is_some() && self.address == input::as_address(address)
    }

    /// Does the change need this item to be undone or approved?
    fn is_in(&self, operation: &Operation) -> bool {
        match operation {
            Operation::CreatePage { address, .. }
            | Operation::UpdatePage { address, .. }
            | Operation::RetirePage { address, .. } => self.is_at(address),
            Operation::Link { from, .. } | Operation::Unlink { from, .. } => self.is_at(from),
            Operation::Supersede { entry, by } => entry == self.id || by == self.id,
            Operation::Skip { .. } => false,
        }
    }
}

pub fn item(conn: &Connection, actor: &Actor, id: &str, kind: ItemKind) -> Result<()> {
    let id = id.trim();
    let (place, name, by) =
        first(conn, "SELECT workspace, name, superseded_by FROM item WHERE id = ? AND kind = ?", (id, kind), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, Option<String>>(2)?))
        })?
        .filter(|(place, ..)| access::check(actor, Action::Read, Some(place)).is_ok())
        .ok_or_else(|| Error::not_found(if kind == ItemKind::Page { "This page" } else { "This entry" }))?;
    access::check(actor, Action::Decide, Some(&place))?;
    let item = Item { id, address: name.filter(|_| kind == ItemKind::Page), workspace: place };

    // What the item replaced was wrong or old, so it must not come back into use without a person who knows it.
    if by.is_none() {
        run(
            conn,
            "UPDATE item SET expires_at = min(coalesce(expires_at, now_ms()), now_ms() - 1)
             WHERE superseded_by = ? AND kind = 'entry'",
            [id],
        )?;
    }
    run(conn, "UPDATE item SET superseded_by = ? WHERE superseded_by = ?", (&by, id))?;
    run(conn, "UPDATE revision SET superseded_by = ? WHERE superseded_by = ?", (&by, id))?;
    // A page can still have the text that a person corrected, so the correction keeps the id. The correction of an undo
    // does not: the wrong text went with the undo.
    run(
        conn,
        "UPDATE item SET about = NULL,
           about_gone = iif((SELECT corrected_count > 0 FROM item WHERE id = ?1), about, NULL) WHERE about = ?1",
        [id],
    )?;

    remove_from_changes(conn, actor, &item)?;
    // The title of an entry, and what was misleading in an item.
    run(
        conn,
        "UPDATE activity SET text = NULL WHERE instr(items, ?) AND text IS NOT NULL
           AND action IN ('save', 'revise', 'repeat', 'correct', 'mark')",
        [id],
    )?;
    // The comment of an undo is also a correction, and the title of a summary has the task of its session.
    let is_text = "IN (SELECT body FROM revision WHERE item = ?1 AND type = 'correction')";
    run(conn, &format!("UPDATE activity SET text = NULL WHERE action = 'undo' AND text {is_text}"), [id])?;
    run(conn, &format!("UPDATE change SET comment = NULL WHERE state = 'undone' AND comment {is_text}"), [id])?;
    let of_it = "(SELECT id FROM session WHERE json_extract(receipt, '$.summary') = ?)";
    run(conn, &format!("UPDATE activity SET text = NULL WHERE action = 'open' AND session IN {of_it}"), [id])?;
    run(conn, "UPDATE session SET task = '' WHERE json_extract(receipt, '$.summary') = ?", [id])?;
    run(conn, "UPDATE session SET summary = NULL WHERE json_extract(receipt, '$.summary') = ?", [id])?;
    run(conn, "DELETE FROM receipt WHERE json_extract(receipt, '$.id') = ?", [id])?;
    run(conn, "UPDATE receipt SET receipt = json_set(receipt, '$.similar', json('[]')) WHERE instr(receipt, ?)", [id])?;
    for sql in [
        "DELETE FROM trace WHERE seq = (SELECT seq FROM item WHERE id = ?)",
        "DELETE FROM evidence WHERE item = ?",
        "DELETE FROM source WHERE page = ?",
        "DELETE FROM link WHERE page = ?",
        "DELETE FROM revision WHERE item = ?",
        "DELETE FROM item WHERE id = ?",
    ] {
        run(conn, sql, [id])?;
    }
    clean_index(conn)?;
    log(conn, actor, &item.workspace, None, ActionKind::Delete, &[id.to_string()], None)
}

/// Takes the item out of the changes that wrote or replaced it. A change that waits cannot be approved then.
fn remove_from_changes(conn: &Connection, actor: &Actor, item: &Item) -> Result<()> {
    let name = item.address.as_deref().unwrap_or(item.id);
    // An entry of `shared` can replace one of a different workspace.
    let found = all(
        conn,
        "SELECT id, operations, diffs FROM change WHERE instr(lower(operations), ?1) AND (?2 IS NULL OR workspace = ?2)",
        (name, item.address.as_ref().map(|_| &item.workspace)),
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Json<Vec<Operation>>>(1)?.0,
                row.get::<_, Json<Vec<Diff>>>(2)?.0,
            ))
        },
    )?;
    for (id, mut operations, mut diffs) in found {
        // The address of a difference is that of a page, or the id of the entry that is replaced.
        let shown = |diff: &Diff| {
            let replaced = operations.iter().any(|operation| match operation {
                Operation::Supersede { entry, by } => *by == item.id && *entry == diff.address,
                _ => false,
            });
            diff.address == name || replaced
        };
        diffs.retain(|diff| !shown(diff));
        let erased = operations.iter().any(|operation| item.is_in(operation));
        operations.retain(|operation| !item.is_in(operation));
        for operation in &mut operations {
            if let Operation::Skip { entries, .. } = operation {
                entries.retain(|entry| entry != item.id);
            }
        }
        operations.retain(|operation| !matches!(operation, Operation::Skip { entries, .. } if entries.is_empty()));
        run(conn, "UPDATE change SET operations = ?, diffs = ? WHERE id = ?", (Json(&operations), Json(&diffs), &id))?;
        if erased || operations.is_empty() {
            run(conn, "UPDATE change SET erased = 1 WHERE id = ?", [&id])?;
            run(
                conn,
                "UPDATE change SET state = 'rejected', decided_by = ?, decided_at = now_ms(),
                   comment = 'A part of this change was deleted.' WHERE id = ? AND state = 'held'",
                [&actor.name, &id],
            )?;
        }
    }
    Ok(())
}

/// The index of the search keeps the words of a deleted row until its parts are joined.
fn clean_index(conn: &Connection) -> Result<()> {
    run(conn, "INSERT INTO fts(fts) VALUES ('optimize')", [])?;
    Ok(())
}

pub fn workspace(conn: &Connection, actor: &Actor, name: &str) -> Result<()> {
    let name = input::workspace(name)?;
    access::check(actor, Action::Decide, Some(&name))?;
    workspace::get(conn, &name)?;
    if name == SHARED {
        return Err(Error::invalid(
            "The workspace `shared` cannot be deleted.",
            "Delete its entries and pages, if nobody needs them.",
        ));
    }
    // An agent can save in `shared` from a session of this workspace.
    for table in ["item", "activity"] {
        run(
            conn,
            &format!(
                "UPDATE {table} SET session = NULL
                 WHERE workspace <> ?1 AND session IN (SELECT id FROM session WHERE workspace = ?1)"
            ),
            [&name],
        )?;
    }
    for table in ["evidence WHERE item", "source WHERE page", "link WHERE page", "revision WHERE item"] {
        run(conn, &format!("DELETE FROM {table} IN (SELECT id FROM item WHERE workspace = ?)"), [&name])?;
    }
    run(conn, "DELETE FROM trace WHERE seq IN (SELECT seq FROM item WHERE workspace = ?)", [&name])?;
    for table in ["item", "change", "receipt", "activity", "session"] {
        run(conn, &format!("DELETE FROM {table} WHERE workspace = ?"), [&name])?;
    }
    run(conn, "DELETE FROM workspace WHERE name = ?", [&name])?;
    clean_index(conn)?;
    log(conn, actor, &name, None, ActionKind::Delete, &[], None)
}

/// Writes the file again without the free space, where deleted text can still be, and empties the write-ahead log.
/// The item is already gone for all readers, so a file that is busy is not an error.
pub fn compact(conn: &Connection) {
    let _ = conn.execute_batch("VACUUM");
    let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
}
