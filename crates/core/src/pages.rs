//! Reading and marking pages. Only `changes` writes their text.

use crate::access::{self, Action};
use crate::error::{Error, Result};
use crate::journal::{self, mark};
use crate::model::*;
use crate::store::{Json, all, first, page_of};
use crate::{feedback, input, workspace};
use rusqlite::{Connection, Row};
use std::collections::BTreeSet;

pub const MAX_BODY: usize = 40_000;

pub fn from_row(row: &Row) -> rusqlite::Result<Page> {
    Ok(Page {
        id: row.get("id")?,
        workspace: row.get("workspace")?,
        address: row.get("name")?,
        r#type: row.get("type")?,
        title: row.get("title")?,
        body: Some(row.get("body")?),
        status: row.get("status")?,
        revision: row.get("revision")?,
        protected: row.get("protected")?,
        pinned: row.get("pinned")?,
        verified_by: row.get("verified_by")?,
        verified_at: row.get("verified_at")?,
        superseded_by: row.get("superseded_by")?,
        author: row.get("author")?,
        author_kind: row.get("author_kind")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        credit: row.get("credit")?,
        doubt: row.get("doubt")?,
        used_count: row.get("used_count")?,
        misleading_count: row.get("misleading_count")?,
        corrected_count: row.get("corrected_count")?,
        usefulness: row.get("usefulness")?,
        in_force: row.get("in_force")?,
        outdated: row.get("outdated")?,
    })
}

pub fn get(conn: &Connection, actor: &Actor, id: &str) -> Result<Page> {
    first(conn, "SELECT * FROM memory WHERE id = ? AND kind = 'page'", [id], from_row)?
        .filter(|page| access::check(actor, Action::Read, Some(&page.workspace)).is_ok())
        .ok_or_else(|| Error::not_found("This page"))
}

pub fn list(conn: &Connection, actor: &Actor, query: &PageQuery) -> Result<List<Page>> {
    let scope = workspace::scope(conn, actor, query.workspace.as_deref())?;
    page_of(
        conn,
        "memory WHERE kind = 'page' AND (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1)))
         AND (?2 IS NULL OR status = ?2)",
        "workspace, name",
        &[("?1", &scope), ("?2", &query.status)],
        (query.limit, query.offset),
        |row| Ok(Page { body: None, ..from_row(row)? }),
    )
}

/// The sources with the present state of each entry. An entry is in the workspace of the page or in `shared`,
/// so a reader of the page can also read it.
pub fn source_infos(conn: &Connection, page: &str) -> Result<Vec<SourceInfo>> {
    all(
        conn,
        "SELECT s.kind, s.ref, s.entry_revision, m.title, m.revision,
                CASE WHEN s.kind = 'entry' AND m.id IS NULL THEN 'deleted'
                     WHEN EXISTS (SELECT 1 FROM wrong_source w WHERE w.page = s.page AND w.item = s.ref) THEN 'corrected'
                     WHEN m.superseded THEN 'superseded' WHEN m.expired THEN 'expired'
                     WHEN m.revision <> s.entry_revision THEN 'revised' ELSE 'ok' END AS state
         FROM source s LEFT JOIN memory m ON m.id = s.ref WHERE s.page = ? ORDER BY s.rowid",
        [page],
        |row| {
            Ok(SourceInfo {
                kind: row.get("kind")?,
                r#ref: row.get("ref")?,
                title: row.get("title")?,
                entry_revision: row.get("entry_revision")?,
                current_revision: row.get("revision")?,
                state: row.get("state")?,
            })
        },
    )
}

/// The corrections that make a page outdated, newest first, each with the source that it is about.
pub fn source_corrections(conn: &Connection, page: &str) -> Result<Vec<(String, Entry)>> {
    let found =
        all(conn, "SELECT correction, item FROM wrong_source WHERE page = ? ORDER BY seq DESC", [page], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
    let load = |(id, item): (String, String)| {
        let entry = first(conn, "SELECT * FROM memory WHERE id = ?", [&id], journal::from_row)?;
        Ok(entry.map(|entry| (item, entry)))
    };
    Ok(found.into_iter().map(load).collect::<Result<Vec<_>>>()?.into_iter().flatten().collect())
}

pub fn links_out(conn: &Connection, id: &str) -> Result<Vec<LinkInfo>> {
    all(
        conn,
        "SELECT l.kind, t.id, l.target, t.title FROM link l JOIN item p ON p.id = l.page
         LEFT JOIN item t ON t.kind = 'page' AND t.workspace = p.workspace AND t.name = l.target
         WHERE l.page = ? ORDER BY l.kind, l.target",
        [id],
        link_from_row,
    )
}

fn links_in(conn: &Connection, page: &Page) -> Result<Vec<LinkInfo>> {
    all(
        conn,
        "SELECT l.kind, p.id, p.name, p.title FROM link l JOIN item p ON p.id = l.page
         WHERE l.target = ? AND p.workspace = ? AND p.live ORDER BY l.kind, p.name",
        (&page.address, &page.workspace),
        link_from_row,
    )
}

fn link_from_row(row: &Row) -> rusqlite::Result<LinkInfo> {
    Ok(LinkInfo { kind: row.get(0)?, id: row.get(1)?, address: row.get(2)?, title: row.get(3)? })
}

pub fn detail(conn: &Connection, actor: &Actor, id: &str) -> Result<PageDetail> {
    let page = get(conn, actor, id)?;
    let revisions = all(conn, "SELECT * FROM revision WHERE item = ? ORDER BY revision DESC", [id], |row| {
        Ok(PageRevisionInfo {
            revision: row.get("revision")?,
            title: row.get("title")?,
            author: row.get("author")?,
            author_kind: row.get("author_kind")?,
            change: row.get("change")?,
            at: row.get("at")?,
        })
    })?;
    let mut corrections = journal::corrections(conn, id)?;
    let mut source_corrections: Vec<Entry> =
        source_corrections(conn, id)?.into_iter().map(|(_, entry)| entry).collect();
    let all = corrections.iter_mut().chain(&mut source_corrections);
    feedback::hide_sessions(conn, actor, all.map(|entry| &mut entry.session))?;
    Ok(PageDetail {
        sources: source_infos(conn, id)?,
        links_out: links_out(conn, id)?,
        links_in: links_in(conn, &page)?,
        corrections,
        source_corrections,
        revisions,
        page,
    })
}

pub fn revision(conn: &Connection, actor: &Actor, id: &str, number: i64) -> Result<PageRevision> {
    get(conn, actor, id)?;
    first(conn, "SELECT * FROM revision WHERE item = ? AND revision = ?", (id, number), |row| {
        Ok(PageRevision {
            revision: row.get("revision")?,
            title: row.get("title")?,
            r#type: row.get("type")?,
            status: row.get("status")?,
            body: row.get("body")?,
            sources: row.get::<_, Json<_>>("sources")?.0,
            author: row.get("author")?,
            at: row.get("at")?,
        })
    })?
    .ok_or_else(|| Error::not_found("This revision"))
}

pub fn patch(conn: &Connection, actor: &Actor, id: &str, patch: &PagePatch) -> Result<Page> {
    let page = get(conn, actor, id)?;
    access::check(actor, Action::Decide, Some(&page.workspace))?;
    let done = vec![
        mark(conn, actor, id, "protected", patch.protected)?,
        mark(conn, actor, id, "pinned", patch.pinned)?,
        mark(conn, actor, id, "verified", patch.verified)?,
    ];
    journal::log_marks(conn, actor, &page.workspace, id, done)?;
    get(conn, actor, id)
}

/// The addresses in `[[address]]` and `[[address|text]]`. Text that is not an address, such as the shell test
/// `[[ -f x ]]`, is not a link.
pub fn mentions(body: &str) -> BTreeSet<String> {
    let after_open = body.split("[[").skip(1);
    let inside = after_open.filter_map(|rest| rest.split_once("]]")).map(|(inside, _)| inside);
    inside.filter_map(|text| input::as_address(text.split('|').next().unwrap_or_default())).collect()
}

/// One line of the map of the pages.
pub struct Place {
    pub workspace: String,
    pub address: String,
    pub title: String,
    pub status: PageStatus,
    pub revision: i64,
}

/// The pages in force of the workspace and then of `shared`.
pub fn map(conn: &Connection, workspace: &str) -> Result<Vec<Place>> {
    all(
        conn,
        "SELECT * FROM item WHERE live AND workspace IN (?1, 'shared') ORDER BY workspace <> ?1, name",
        [workspace],
        |row| {
            Ok(Place {
                workspace: row.get("workspace")?,
                address: row.get("name")?,
                title: row.get("title")?,
                status: row.get("status")?,
                revision: row.get("revision")?,
            })
        },
    )
}
