//! Keys: who can call. The database has only the SHA-256 of a key.

use crate::access::{self, Action};
use crate::error::{Code, Error, Result};
use crate::input;
use crate::model::*;
use crate::store::{Json, all, first, new_id, random, run, sha256};
use rusqlite::{Connection, Row};
use std::path::Path;

/// The time between two updates of `last_used_at`, so that a read does not always cause a write.
const USED_STEP_MS: i64 = 60_000;

fn from_row(row: &Row) -> rusqlite::Result<Key> {
    Ok(Key {
        id: row.get("id")?,
        name: row.get("name")?,
        kind: row.get("kind")?,
        role: row.get("role")?,
        workspaces: row.get::<_, Option<Json<_>>>("workspaces")?.map(|json| json.0),
        created_at: row.get("created_at")?,
        last_used_at: row.get("last_used_at")?,
    })
}

fn new_secret() -> Result<String> {
    Ok(format!("mm_{}", random(40)?))
}

pub fn list(conn: &Connection, actor: &Actor) -> Result<List<Key>> {
    access::check(actor, Action::Decide, None)?;
    let items = all(conn, "SELECT * FROM api_key ORDER BY created_at, name", [], from_row)?;
    Ok(List { total: items.len() as i64, items })
}

pub fn create(conn: &Connection, actor: &Actor, new: &NewKey) -> Result<CreatedKey> {
    access::check(actor, Action::Decide, None)?;
    let name = input::line("name", &new.name, 64)?;
    // A session belongs to a name, so two keys cannot have the same one.
    let sql = "SELECT 1 FROM api_key WHERE name = ? COLLATE NOCASE";
    if name.eq_ignore_ascii_case(Actor::OWNER) || first(conn, sql, [&name], |_| Ok(()))?.is_some() {
        return Err(Error::new(
            Code::Exists,
            format!("The name `{name}` is already in use."),
            "Use a different name, or remove the old key first.",
        ));
    }
    let workspaces = match &new.workspaces {
        None => None,
        Some(names) if names.is_empty() => {
            return Err(Error::invalid("The list of workspaces is empty.", "Send null for all workspaces."));
        }
        Some(names) => Some(names.iter().map(|name| input::workspace(name)).collect::<Result<Vec<_>>>()?),
    };
    let (id, secret) = (new_id('k')?, new_secret()?);
    run(
        conn,
        "INSERT INTO api_key(id, name, kind, role, workspaces, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, now_ms())",
        (&id, &name, new.kind, new.role, workspaces.map(Json), sha256(&secret)),
    )?;
    let key = first(conn, "SELECT * FROM api_key WHERE id = ?", [&id], from_row)?;
    Ok(CreatedKey { key: key.ok_or_else(|| Error::not_found("This key"))?, secret })
}

pub fn remove(conn: &Connection, actor: &Actor, id: &str) -> Result<()> {
    access::check(actor, Action::Decide, None)?;
    match run(conn, "DELETE FROM api_key WHERE id = ?", [id])? {
        0 => Err(Error::not_found("This key")),
        _ => Ok(()),
    }
}

/// The actor of a key, and if `last_used_at` must be updated.
pub fn find(conn: &Connection, owner_file: &Path, secret: &str) -> Result<(Actor, Option<String>)> {
    let hash = sha256(secret.trim());
    let owner = std::fs::read_to_string(owner_file).unwrap_or_default();
    // The comparison is between hashes, so its time tells nothing about the key.
    if !owner.trim().is_empty() && sha256(owner.trim()) == hash {
        return Ok((Actor::owner(), None));
    }
    let key =
        first(conn, "SELECT * FROM api_key WHERE hash = ?", [&hash], from_row)?.ok_or_else(Error::unauthorized)?;
    let old = key.last_used_at.is_none_or(|at| at + USED_STEP_MS <= crate::store::now(conn).unwrap_or(at));
    let actor = Actor { name: key.name, kind: key.kind, role: key.role, workspaces: key.workspaces };
    Ok((actor, old.then_some(key.id)))
}

pub fn touch(conn: &Connection, id: &str) -> Result<()> {
    // The condition is here too, because another caller could be first.
    run(
        conn,
        "UPDATE api_key SET last_used_at = now_ms() WHERE id = ?1 AND coalesce(last_used_at + ?2 <= now_ms(), 1)",
        (id, USED_STEP_MS),
    )?;
    Ok(())
}

/// Reads the owner key, or makes it. The caller has the write lock of the database, so two processes
/// that start at the same time get the same key.
pub fn owner(file: &Path) -> Result<String> {
    if let Ok(key) = std::fs::read_to_string(file)
        && !key.trim().is_empty()
    {
        return Ok(key.trim().to_string());
    }
    let secret = new_secret()?;
    let new = file.with_extension("key.new");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(&new)?, format!("{secret}\n").as_bytes())?;
    std::fs::rename(&new, file)?;
    Ok(secret)
}
