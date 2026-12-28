//! The database file: opening, schema, SQL functions, ids, and the small helpers that all modules use.

use crate::access::SHARED;
use crate::clock::Clock;
use crate::error::{Error, Result};
use crate::model::{ActionKind, Actor, EntryType, List};
use crate::{search, similar};
use rusqlite::functions::{Context, FunctionFlags};
use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use rusqlite::{Connection, ErrorCode, OptionalExtension, Row, TransactionBehavior};
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SCHEMA_VERSION: i64 = 4;
/// How long a call waits for the write lock of a different process.
const BUSY_TIMEOUT: Duration = Duration::from_secs(30);

/// Waits for a lock. The handler of SQLite waits up to 100 ms between two looks, and longer the more it has waited. So
/// with many writers, the one that waits the longest finds the lock free the least often, until it fails. Here, who
/// waited long looks more often. The time is not regular, so that two processes do not look at the same moments.
fn wait_for_lock(looks: i32) -> bool {
    thread_local!(static SINCE: Cell<Option<Instant>> = const { Cell::new(None) });
    if looks == 0 {
        SINCE.set(Some(Instant::now()));
    }
    let waited = SINCE.get().map_or(Duration::ZERO, |since| since.elapsed());
    let longest = if waited < Duration::from_secs(1) { 8_000 } else { 2_000 };
    let chance = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.subsec_nanos() / 100);
    std::thread::sleep(Duration::from_micros(u64::from(500 + chance % longest)));
    waited < BUSY_TIMEOUT
}

/// Turns the wait for the lock on. Without it, a call that finds a lock fails at once.
pub fn wait_for_locks(conn: &Connection, on: bool) -> rusqlite::Result<()> {
    conn.busy_handler(on.then_some(wait_for_lock as fn(i32) -> bool))
}

pub fn open(path: &Path, clock: Arc<dyn Clock>) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    private_file(path)?;
    let mut conn = Connection::open(path)?;
    wait_for_locks(&conn, true)?;
    use_wal(&conn)?;
    conn.execute_batch(
        "PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY;
         PRAGMA secure_delete = ON;",
    )?;
    conn.set_prepared_statement_cache_capacity(128);
    add_functions(&conn, clock)?;
    create_schema(&mut conn)?;
    conn.execute_batch(include_str!("view.sql"))?;
    Ok(conn)
}

/// The memory can contain private facts: only its owner can read the file. SQLite gives the WAL the same mode.
fn private_file(path: &Path) -> Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?;
    Ok(())
}

/// The wait for a lock does not apply when two processes change the journal mode at the same time.
fn use_wal(conn: &Connection) -> Result<()> {
    let start = Instant::now();
    loop {
        match conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get::<_, String>(0)) {
            Err(rusqlite::Error::SqliteFailure(e, _))
                if matches!(e.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
                    && start.elapsed() < BUSY_TIMEOUT =>
            {
                std::thread::sleep(Duration::from_millis(20));
            }
            result => return Ok(result.map(drop)?),
        }
    }
}

fn create_schema(conn: &mut Connection) -> Result<()> {
    // The write lock comes before the look at the version, so one process creates and the others wait.
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    match tx.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? {
        0 => {
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.execute_batch(include_str!("index.sql"))?;
            tx.execute(
                "INSERT INTO workspace(name, purpose, created_at)
                 VALUES (?1, 'Preferences and knowledge that apply to all workspaces.', now_ms())",
                [SHARED],
            )?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        SCHEMA_VERSION => {}
        old @ 1..SCHEMA_VERSION => {
            if old == 1 {
                // It found repetitions with a comparison of words, and had request keys as text.
                tx.execute_batch(
                    "ALTER TABLE item ADD COLUMN same TEXT;
                     CREATE INDEX item_same ON item(workspace, same) WHERE kind = 'entry';
                     UPDATE item SET same = same_key(title, body) WHERE kind = 'entry';
                     UPDATE receipt SET request_key = sha256(request_key);",
                )?;
            }
            if old <= 2 {
                // It found similar entries with the index of the search, and could not delete.
                tx.execute_batch(
                    "CREATE INDEX item_replaced ON item(superseded_by) WHERE superseded_by IS NOT NULL;
                     CREATE TABLE trace (hash INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (hash, seq)) WITHOUT ROWID;
                     INSERT OR IGNORE INTO trace(hash, seq)
                       SELECT j.value, i.seq FROM item i, json_each(traces(i.workspace, i.title || ' ' || i.body)) j
                       WHERE i.kind = 'entry';
                     ALTER TABLE change ADD COLUMN erased INTEGER NOT NULL DEFAULT 0;
                     ALTER TABLE receipt ADD COLUMN text TEXT;",
                )?;
            }
            // Version 3 forgot what a correction was about when that was deleted, and had one list for each word of all
            // workspaces.
            tx.execute_batch(
                "ALTER TABLE item ADD COLUMN about_gone TEXT;
                 ALTER TABLE item ADD COLUMN target TEXT GENERATED ALWAYS AS (coalesce(about, about_gone)) VIRTUAL;
                 CREATE INDEX item_target ON item(target) WHERE target IS NOT NULL;
                 DROP TRIGGER IF EXISTS item_added; DROP TRIGGER IF EXISTS item_deleted;
                 DROP TRIGGER IF EXISTS item_changed; DROP TABLE fts;",
            )?;
            tx.execute_batch(include_str!("index.sql"))?;
            tx.execute_batch(
                "INSERT INTO fts(rowid, title, name, body)
                 SELECT seq, placed(workspace, title), placed(workspace, name), placed(workspace, body) FROM item;",
            )?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        version => {
            return Err(Error::invalid(
                format!("This memory has the version {version}. This program reads the version {SCHEMA_VERSION}."),
                "Install the newest Monumentum.",
            ));
        }
    }
    tx.commit()?;
    Ok(())
}

fn add_functions(conn: &Connection, clock: Arc<dyn Clock>) -> Result<()> {
    let pure = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC | FunctionFlags::SQLITE_INNOCUOUS;
    let clock_flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_INNOCUOUS;
    // Only called for entries: the type of a page is free text.
    let entry_type = |ctx: &Context| ctx.get::<EntryType>(0);

    conn.create_scalar_function("now_ms", 0, clock_flags, move |_| Ok(clock.now_ms()))?;
    conn.create_scalar_function("decay", 2, pure, move |ctx| {
        let age: f64 = ctx.get(1)?;
        Ok(match entry_type(ctx)?.clock().0 {
            // A clock that moves back must not make an entry worth more than a new one.
            Some(half_life) => 0.5_f64.powf(age.max(0.0) / half_life as f64),
            None => 1.0,
        })
    })?;
    conn.create_scalar_function("lifetime", 2, pure, move |ctx| {
        let entry_type = entry_type(ctx)?;
        let own = match ctx.get_raw(1).as_str()? {
            "{}" => None,
            text => serde_json::from_str::<std::collections::BTreeMap<EntryType, Option<i64>>>(text)
                .map_err(|e| rusqlite::Error::UserFunctionError(e.into()))?
                .remove(&entry_type),
        };
        Ok(own.unwrap_or(entry_type.clock().1))
    })?;
    conn.create_scalar_function("confidence", 2, pure, |ctx| {
        Ok(if ctx.get_raw(0).as_str()? == "page" { 1.5 } else { ctx.get::<EntryType>(1)?.clock().2 })
    })?;
    search::add_functions(conn)?;
    // The next three are for the change from older versions of the schema.
    conn.create_scalar_function("same_key", 2, pure, |ctx| {
        Ok(similar::key(ctx.get_raw(0).as_str()?, ctx.get_raw(1).as_str()?))
    })?;
    conn.create_scalar_function("traces", 2, pure, |ctx| {
        let words = similar::words(ctx.get_raw(1).as_str()?);
        Ok(Json(similar::traces(ctx.get_raw(0).as_str()?, &words)))
    })?;
    conn.create_scalar_function("sha256", 1, pure, |ctx| Ok(sha256(ctx.get_raw(0).as_str()?)))?;
    Ok(())
}

pub fn now(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT now_ms()", [], |row| row.get(0))?)
}

/// Random text of `0-9a-z`.
pub fn random(length: usize) -> Result<String> {
    const LETTERS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = String::with_capacity(length);
    let mut bytes = [0_u8; 64];
    while out.len() < length {
        getrandom::fill(&mut bytes)
            .map_err(|e| Error::from(std::io::Error::other(format!("no random numbers: {e}"))))?;
        // 252 is the largest multiple of 36: without this limit some letters come more often.
        let letters = bytes.iter().filter(|b| **b < 252).map(|b| LETTERS[usize::from(b % 36)] as char);
        out.extend(letters.take(length - out.len()));
    }
    Ok(out)
}

pub fn new_id(prefix: char) -> Result<String> {
    Ok(format!("{prefix}_{}", random(10)?))
}

pub fn sha256(text: &str) -> String {
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A column that holds JSON.
pub struct Json<T>(pub T);

impl<T: Serialize> ToSql for Json<T> {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        let text = serde_json::to_string(&self.0).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
        Ok(text.into())
    }
}

impl<T: DeserializeOwned> FromSql for Json<T> {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        serde_json::from_str(value.as_str()?).map(Json).map_err(|e| FromSqlError::Other(e.into()))
    }
}

type Params<'a> = &'a [(&'a str, &'a dyn ToSql)];

pub fn all<T>(
    conn: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    map: impl FnMut(&Row) -> rusqlite::Result<T>,
) -> Result<Vec<T>> {
    Ok(conn.prepare_cached(sql)?.query_map(params, map)?.collect::<rusqlite::Result<_>>()?)
}

pub fn first<T>(
    conn: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
    map: impl FnOnce(&Row) -> rusqlite::Result<T>,
) -> Result<Option<T>> {
    Ok(conn.prepare_cached(sql)?.query_row(params, map).optional()?)
}

pub fn run(conn: &Connection, sql: &str, params: impl rusqlite::Params) -> Result<usize> {
    Ok(conn.prepare_cached(sql)?.execute(params)?)
}

/// The part of a list between `limit` and `offset`, and the number of all rows.
pub fn page_of<T>(
    conn: &Connection,
    from: &str,
    order: &str,
    params: Params,
    (limit, offset): (Option<i64>, Option<i64>),
    map: impl FnMut(&Row) -> rusqlite::Result<T>,
) -> Result<List<T>> {
    let total = conn.prepare_cached(&format!("SELECT count(*) FROM {from}"))?.query_row(params, |row| row.get(0))?;
    let (limit, offset) = (limit.unwrap_or(100).clamp(0, 500), offset.unwrap_or(0).max(0));
    let sql = format!("SELECT * FROM {from} ORDER BY {order} LIMIT {limit} OFFSET {offset}");
    Ok(List { items: all(conn, &sql, params, map)?, total })
}

/// Adds a row to the log. The log is also the memory of what was shown, and the source of the live events.
pub fn log(
    conn: &Connection,
    actor: &Actor,
    workspace: &str,
    session: Option<&str>,
    action: ActionKind,
    items: &[String],
    text: Option<&str>,
) -> Result<()> {
    run(
        conn,
        "INSERT INTO activity(at, actor, actor_kind, workspace, session, action, items, text)
         VALUES (now_ms(), ?, ?, ?, ?, ?, ?, ?)",
        (&actor.name, actor.kind, workspace, session, action, Json(items), text.filter(|t| !t.is_empty())),
    )?;
    Ok(())
}
