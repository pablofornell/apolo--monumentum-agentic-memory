//! Workspaces: names, purpose, and their own lifetimes.

use crate::access::{self, Action, SHARED};
use crate::error::{Code, Error, Result};
use crate::input;
use crate::model::*;
use crate::store::{Json, all, first, run};
use rusqlite::{Connection, Row};
use serde_json::Value;

fn from_row(row: &Row) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        name: row.get("name")?,
        purpose: row.get("purpose")?,
        lifetimes: row.get::<_, Json<_>>("lifetimes")?.0,
        created_at: row.get("created_at")?,
    })
}

pub fn find(conn: &Connection, name: &str) -> Result<Option<Workspace>> {
    first(conn, "SELECT * FROM workspace WHERE name = ?", [name], from_row)
}

pub fn get(conn: &Connection, name: &str) -> Result<Workspace> {
    find(conn, name)?.ok_or_else(|| {
        Error::new(
            Code::NotFound,
            format!("The workspace `{name}` does not exist."),
            "Check the name. `memory_open` by a contributor or a curator makes a new workspace.",
        )
    })
}

/// The workspaces that a query can read. A name that is given must exist and be permitted.
pub fn scope(conn: &Connection, actor: &Actor, name: Option<&str>) -> Result<Option<String>> {
    let name = name.map(input::workspace).transpose()?;
    let scope = access::scope(actor, name.as_deref())?;
    if let Some(name) = name {
        get(conn, &name)?;
    }
    Ok(scope)
}

/// The scope of a search or a context: one workspace and `shared`.
pub fn with_shared(name: &str) -> Result<Option<String>> {
    Ok(Some(serde_json::to_string(&[name, SHARED])?))
}

pub fn insert(conn: &Connection, name: &str, purpose: &str) -> Result<()> {
    run(conn, "INSERT INTO workspace(name, purpose, created_at) VALUES (?, ?, now_ms())", [name, purpose])?;
    Ok(())
}

pub fn list(conn: &Connection, actor: &Actor) -> Result<List<WorkspaceInfo>> {
    let items = all(
        conn,
        "WITH n AS (SELECT workspace, sum(kind = 'entry') AS entries, sum(live) AS pages,
                           sum(waiting) AS waiting FROM memory GROUP BY workspace)
         SELECT w.*, coalesce(n.entries, 0) AS entries, coalesce(n.pages, 0) AS pages,
                coalesce(n.waiting, 0) AS waiting,
                (SELECT count(*) FROM change c WHERE c.workspace = w.name AND c.state = 'held') AS held
         FROM workspace w LEFT JOIN n ON n.workspace = w.name
         WHERE ?1 IS NULL OR w.name IN (SELECT value FROM json_each(?1)) ORDER BY w.name",
        [access::scope(actor, None)?],
        |row| {
            Ok(WorkspaceInfo {
                workspace: from_row(row)?,
                entries: row.get("entries")?,
                pages: row.get("pages")?,
                waiting: row.get("waiting")?,
                held: row.get("held")?,
            })
        },
    )?;
    Ok(List { total: items.len() as i64, items })
}

fn purpose(text: &str) -> Result<String> {
    Ok(input::optional("purpose", Some(text), 4000)?.unwrap_or_default())
}

pub fn create(conn: &Connection, actor: &Actor, new: &NewWorkspace) -> Result<Workspace> {
    let name = input::workspace(&new.name)?;
    access::check(actor, Action::Decide, Some(&name))?;
    if find(conn, &name)?.is_some() {
        return Err(Error::new(
            Code::Exists,
            format!("The workspace `{name}` is already there."),
            "Use it, or select a different name.",
        ));
    }
    insert(conn, &name, &purpose(&new.purpose)?)?;
    get(conn, &name)
}

pub fn patch(conn: &Connection, actor: &Actor, name: &str, patch: &WorkspacePatch) -> Result<Workspace> {
    let name = input::workspace(name)?;
    access::check(actor, Action::Decide, Some(&name))?;
    let mut workspace = get(conn, &name)?;
    if let Some(text) = &patch.purpose {
        workspace.purpose = purpose(text)?;
    }
    for (entry_type, days) in patch.lifetimes.iter().flatten() {
        let wrong = || {
            Error::invalid(
                format!("The lifetime of `{entry_type}` is not correct."),
                "Use a type of an entry, and 1 to 36500 days, `null` for never, or \"default\".",
            )
        };
        let entry_type = EntryType::parse(entry_type).ok_or_else(wrong)?;
        match days {
            Value::String(word) if word == "default" => {
                workspace.lifetimes.remove(&entry_type);
            }
            Value::Null => {
                workspace.lifetimes.insert(entry_type, None);
            }
            days => {
                let days = days.as_i64().filter(|d| (1..=36_500).contains(d)).ok_or_else(wrong)?;
                workspace.lifetimes.insert(entry_type, Some(days));
            }
        }
    }
    run(
        conn,
        "UPDATE workspace SET purpose = ?, lifetimes = ? WHERE name = ?",
        (&workspace.purpose, Json(&workspace.lifetimes), &name),
    )?;
    Ok(workspace)
}
