//! What people see: the log, the overview and the graph.

use crate::error::Result;
use crate::model::*;
use crate::store::{Json, all, page_of};
use crate::{access, feedback, workspace};
use rusqlite::{Connection, Row};
use std::collections::HashSet;

pub fn activity_from_row(row: &Row) -> rusqlite::Result<Activity> {
    Ok(Activity {
        id: row.get("id")?,
        at: row.get("at")?,
        actor: row.get("actor")?,
        actor_kind: row.get("actor_kind")?,
        workspace: row.get("workspace")?,
        session: row.get("session")?,
        action: row.get("action")?,
        items: row.get::<_, Json<_>>("items")?.0,
        text: row.get("text")?,
    })
}

pub fn activity(conn: &Connection, actor: &Actor, query: &ActivityQuery) -> Result<List<Activity>> {
    let scope = workspace::scope(conn, actor, query.workspace.as_deref())?;
    let mut list = page_of(
        conn,
        "activity WHERE (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1))) AND (?2 IS NULL OR id < ?2)",
        "id DESC",
        &[("?1", &scope), ("?2", &query.before)],
        (query.limit, query.offset),
        activity_from_row,
    )?;
    feedback::hide_sessions(conn, actor, list.items.iter_mut().map(|row| &mut row.session))?;
    Ok(list)
}

/// The rows after `id`, oldest first. This is how live events come from other processes.
pub fn activity_since(conn: &Connection, actor: &Actor, id: i64) -> Result<Vec<Activity>> {
    let mut rows = all(
        conn,
        "SELECT * FROM activity WHERE id > ?1 AND (?2 IS NULL OR workspace IN (SELECT value FROM json_each(?2)))
         ORDER BY id LIMIT 500",
        (id, access::scope(actor, None)?),
        activity_from_row,
    )?;
    feedback::hide_sessions(conn, actor, rows.iter_mut().map(|row| &mut row.session))?;
    Ok(rows)
}

pub fn overview(conn: &Connection, actor: &Actor, name: Option<&str>) -> Result<Overview> {
    let scope = workspace::scope(conn, actor, name)?;
    let inside = "(?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1)))";
    let counts = conn.query_row(
        &format!(
            "SELECT coalesce(sum(kind = 'entry'), 0) AS entries,
                    coalesce(sum(kind = 'entry' AND state = 'in_force'), 0) AS in_force,
                    coalesce(sum(state = 'expired'), 0) AS expired,
                    coalesce(sum(state = 'superseded'), 0) AS superseded,
                    coalesce(sum(live), 0) AS pages,
                    coalesce(sum(kind = 'entry' AND type = 'correction' AND state = 'in_force'), 0) AS corrections,
                    coalesce(sum(waiting), 0) AS waiting, coalesce(sum(candidate), 0) AS candidates,
                    (SELECT count(*) FROM change WHERE state = 'held' AND {inside}) AS held,
                    (SELECT count(*) FROM session WHERE closed_at IS NULL AND {inside}) AS sessions_open
             FROM memory WHERE {inside}"
        ),
        [&scope],
        |row| {
            Ok(Counts {
                entries: row.get("entries")?,
                in_force: row.get("in_force")?,
                expired: row.get("expired")?,
                superseded: row.get("superseded")?,
                pages: row.get("pages")?,
                corrections: row.get("corrections")?,
                waiting: row.get("waiting")?,
                held: row.get("held")?,
                candidates: row.get("candidates")?,
                sessions_open: row.get("sessions_open")?,
            })
        },
    )?;
    let by_type = all(
        conn,
        &format!("SELECT type, count(*) FROM memory WHERE kind = 'entry' AND in_force AND {inside} GROUP BY type"),
        [&scope],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let days = all(
        conn,
        &format!(
            "WITH RECURSIVE past(n) AS (SELECT 29 UNION ALL SELECT n - 1 FROM past WHERE n > 0),
             d AS (SELECT date(now_ms() / 1000 - n * 86400, 'unixepoch') AS day,
                          (now_ms() / 86400000 - n) * 86400000 AS start FROM past),
             a AS (SELECT at / 86400000 * 86400000 AS start,
                          sum(action IN ('save', 'revise', 'repeat', 'correct')) AS saved,
                          sum(action IN ('change', 'approve', 'undo')) AS changed,
                          sum(iif(action IN ('search', 'context', 'read'), json_array_length(items), 0)) AS shown
                   FROM activity WHERE at >= now_ms() - 30 * 86400000 AND {inside} GROUP BY 1),
             u AS (SELECT day, count(*) AS used FROM evidence JOIN item ON item.id = evidence.item
                   WHERE fact = 'used' AND {inside} GROUP BY day)
             SELECT d.day, coalesce(a.saved, 0), coalesce(u.used, 0), coalesce(a.shown, 0), coalesce(a.changed, 0)
             FROM d LEFT JOIN a ON a.start = d.start LEFT JOIN u ON u.day = d.day ORDER BY d.day"
        ),
        [&scope],
        |row| {
            Ok(Day {
                day: row.get(0)?,
                saved: row.get(1)?,
                used: row.get(2)?,
                shown: row.get(3)?,
                changed: row.get(4)?,
            })
        },
    )?;
    let recent = ActivityQuery { workspace: name.map(String::from), limit: Some(30), ..Default::default() };
    let activity = activity(conn, actor, &recent)?.items;
    Ok(Overview { counts, by_type: by_type.into_iter().collect(), days, activity })
}

pub fn graph(conn: &Connection, actor: &Actor, name: Option<&str>) -> Result<Graph> {
    let scope = workspace::scope(conn, actor, name)?;
    let nodes = all(
        conn,
        // `worth` has no fixed maximum. This form brings it between 0 and 1 and keeps the order.
        "SELECT id, kind, workspace, type, title, iif(kind = 'page', name, NULL) AS address, state,
                iif(in_force, worth / (1 + worth), 0.0) AS weight, fresh_from, created_at, pinned, protected,
                candidate, waiting, cited, expires_on
         FROM memory WHERE ?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1)) ORDER BY seq",
        [&scope],
        |row| {
            Ok(Node {
                id: row.get("id")?,
                kind: row.get("kind")?,
                workspace: row.get("workspace")?,
                r#type: row.get("type")?,
                title: row.get("title")?,
                address: row.get("address")?,
                state: row.get("state")?,
                weight: row.get("weight")?,
                fresh_from: row.get("fresh_from")?,
                created_at: row.get("created_at")?,
                pinned: row.get("pinned")?,
                protected: row.get("protected")?,
                candidate: row.get("candidate")?,
                waiting: row.get("waiting")?,
                cited: row.get("cited")?,
                expires_on: row.get("expires_on")?,
            })
        },
    )?;
    let mut edges = all(
        conn,
        "SELECT page, ref, 'source' FROM source WHERE kind = 'entry'
         UNION ALL SELECT id, superseded_by, 'superseded' FROM item WHERE superseded_by IS NOT NULL
         UNION ALL SELECT id, about, 'about' FROM item WHERE about IS NOT NULL
         UNION ALL SELECT l.page, t.id, l.kind FROM link l JOIN item p ON p.id = l.page
           JOIN item t ON t.kind = 'page' AND t.workspace = p.workspace AND t.name = l.target",
        [],
        |row| Ok(Edge { from: row.get(0)?, to: row.get(1)?, kind: row.get(2)? }),
    )?;
    // An edge exists only between two nodes that this actor can see.
    let visible: HashSet<&str> = nodes.iter().map(|node| node.id.as_str()).collect();
    edges.retain(|edge| visible.contains(edge.from.as_str()) && visible.contains(edge.to.as_str()));
    Ok(Graph { nodes, edges })
}
