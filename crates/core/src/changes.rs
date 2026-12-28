//! The one path that changes pages: plan the operations, decide if a person must look, apply, undo.
//!
//! `Plan` only reads. So the same code checks a change, shows its differences while it is held,
//! and builds it again when a person approves it.

use crate::access::{self, Action};
use crate::error::{Code, Error, Result};
use crate::feedback::count;
use crate::journal::{self, Draft};
use crate::model::*;
use crate::pages::{self, MAX_BODY};
use crate::store::{Json, all, first, log, new_id, page_of, run, sha256};
use crate::{input, workspace};
use rusqlite::{Connection, Row};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

/// All that a revision of a page keeps.
#[derive(Clone, PartialEq)]
struct Text {
    kind: String,
    title: String,
    body: String,
    status: PageStatus,
    superseded_by: Option<String>,
    sources: Vec<Source>,
}

impl Text {
    fn live(&self) -> bool {
        self.status != PageStatus::Deprecated && self.superseded_by.is_none()
    }

    fn side(&self) -> DiffSide {
        DiffSide { title: self.title.clone(), body: self.body.clone(), status: self.status }
    }
}

struct PlannedPage {
    id: String,
    address: String,
    /// The revision before the change. 0: the page is new.
    base: i64,
    before: Option<Text>,
    now: Text,
    /// The change makes this page, also when the address had a retired page.
    created: bool,
}

/// One entry replaces another one. The person who approves must see the two texts.
struct PlannedReplacement {
    old: String,
    new: String,
    before: DiffSide,
    after: DiffSide,
}

struct PlannedLink {
    page: String,
    target: String,
    kind: LinkKind,
    add: bool,
}

/// What a change will do. A page is here one time, also with more than one operation on it.
struct Plan<'a> {
    conn: &'a Connection,
    workspace: &'a str,
    author_kind: ActorKind,
    /// The revision of each entry in the operations when the change was written.
    cited: BTreeMap<String, i64>,
    pages: Vec<PlannedPage>,
    links: Vec<PlannedLink>,
    superseded: Vec<PlannedReplacement>,
    skipped: Vec<(String, String)>,
    held_because: BTreeSet<&'static str>,
}

/// What an applied change did, for the undo.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Effects {
    pages: Vec<PageEffect>,
    links: Vec<LinkEffect>,
    superseded: Vec<(String, String)>,
    skipped: Vec<(String, String)>,
    /// The entries that the change cited.
    behind: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct PageEffect {
    id: String,
    address: String,
    before: Option<i64>,
    after: i64,
}

#[derive(Serialize, Deserialize)]
struct LinkEffect {
    page: String,
    target: String,
    kind: LinkKind,
    added: bool,
}

struct EntryRow {
    entry_type: EntryType,
    author_kind: ActorKind,
    pinned: bool,
    verified: bool,
    superseded_by: Option<String>,
    in_force: bool,
    revision: i64,
    title: String,
    body: String,
}

impl<'a> Plan<'a> {
    fn new(
        conn: &'a Connection,
        workspace: &'a str,
        author_kind: ActorKind,
        cited: BTreeMap<String, i64>,
        operations: &[Operation],
    ) -> Result<Self> {
        let mut plan = Self {
            conn,
            workspace,
            author_kind,
            cited,
            pages: vec![],
            links: vec![],
            superseded: vec![],
            skipped: vec![],
            held_because: BTreeSet::new(),
        };
        for operation in operations {
            plan.add(operation)?;
        }
        plan.need_sources()?;
        plan.look_for_holds()?;
        Ok(plan)
    }

    fn add(&mut self, operation: &Operation) -> Result<()> {
        match operation {
            Operation::CreatePage { address, r#type, title, body, status, sources } => {
                let mut now = Text {
                    kind: input::page_type(r#type)?,
                    title: input::line("title", title, journal::MAX_TITLE)?,
                    body: input::text("body", body, MAX_BODY)?,
                    status: status.unwrap_or(PageStatus::Stable),
                    superseded_by: None,
                    sources: vec![],
                };
                self.add_sources(&mut now.sources, sources)?;
                self.create(input::address(address)?, now)
            }
            Operation::UpdatePage {
                address,
                base_revision,
                title,
                body,
                r#type,
                status,
                add_sources,
                remove_sources,
            } => {
                let index = self.page(address, *base_revision)?;
                let mut now = self.pages[index].now.clone();
                if let Some(title) = title {
                    now.title = input::line("title", title, journal::MAX_TITLE)?;
                }
                if let Some(body) = body {
                    now.body = input::text("body", body, MAX_BODY)?;
                }
                if let Some(kind) = r#type {
                    now.kind = input::page_type(kind)?;
                }
                if let Some(status) = status {
                    now.status = *status;
                    if *status != PageStatus::Deprecated {
                        now.superseded_by = None; // The page comes back into use.
                    }
                }
                for name in remove_sources.iter().flatten() {
                    let before = now.sources.len();
                    now.sources.retain(|source| source.r#ref != name.trim());
                    if now.sources.len() == before {
                        return Err(Error::invalid(
                            format!("`{name}` is not a source of `{address}`."),
                            "Read the page to see its sources.",
                        ));
                    }
                }
                self.add_sources(&mut now.sources, add_sources.as_deref().unwrap_or_default())?;
                self.pages[index].now = now;
                Ok(())
            }
            Operation::RetirePage { address, base_revision, replaced_by } => {
                let index = self.page(address, *base_revision)?;
                let by = match replaced_by {
                    None => None,
                    Some(by) => {
                        let (id, live) = self.known_page(by)?;
                        if !live || id == self.pages[index].id {
                            return Err(Error::invalid(
                                format!("`{by}` cannot replace `{address}`: it is the same page, or it is not in use."),
                                "Give the address of a different page that is in use.",
                            ));
                        }
                        Some(id)
                    }
                };
                self.pages[index].now.status = PageStatus::Deprecated;
                self.pages[index].now.superseded_by = by;
                Ok(())
            }
            Operation::Link { from, to, kind } => self.link(from, to, *kind, true),
            Operation::Unlink { from, to, kind } => self.link(from, to, *kind, false),
            Operation::Supersede { entry, by } => {
                let old = self.entry(entry, false)?;
                let new = self.entry(by, true)?;
                let planned = |id: &str| self.superseded.iter().any(|planned| planned.old == id);
                if entry == by || !new.in_force || planned(by) {
                    return Err(Error::invalid(
                        format!("`{by}` cannot replace `{entry}`: it is the same entry, or it is not in force."),
                        "Give the id of a different entry that is in force.",
                    ));
                }
                if old.superseded_by.is_some() || planned(entry) {
                    return Err(Error::new(
                        Code::WrongState,
                        format!("The entry `{entry}` is already replaced."),
                        "Read it to see what replaces it. Remove this operation.",
                    ));
                }
                if old.entry_type == EntryType::Correction {
                    self.held_because.insert("correction");
                }
                if old.pinned || old.verified || old.author_kind == ActorKind::Person {
                    self.held_because.insert("verified");
                }
                self.same_revision(entry, &old)?;
                self.same_revision(by, &new)?;
                let side = |row: EntryRow| DiffSide { title: row.title, body: row.body, status: PageStatus::Stable };
                self.superseded.push(PlannedReplacement {
                    old: entry.clone(),
                    new: by.clone(),
                    before: side(old),
                    after: side(new),
                });
                Ok(())
            }
            Operation::Skip { entries, reason } => {
                input::at_most("entries", entries.len(), 500)?;
                if entries.is_empty() {
                    return Err(Error::invalid("`skip` has no entries.", "Give at least one id in `entries`."));
                }
                let reason = input::line("reason", reason, 500)?;
                for entry in entries {
                    self.entry(entry, false)?;
                    self.skipped.push((entry.clone(), reason.clone()));
                }
                Ok(())
            }
        }
    }

    /// A held change can wait for days. A person approves only the texts that they saw.
    fn same_revision(&mut self, id: &str, entry: &EntryRow) -> Result<()> {
        let seen = *self.cited.entry(id.to_string()).or_insert(entry.revision);
        if seen == entry.revision {
            return Ok(());
        }
        Err(Error::new(
            Code::StaleRevision,
            format!(
                "The entry `{id}` was at revision {seen} when this change was written. It is now at {}.",
                entry.revision
            ),
            "Nothing changed. Reject this change. If the new text is correct, make the change again.",
        )
        .with(json!({ "id": id, "revision": entry.revision, "title": entry.title, "body": entry.body })))
    }

    /// At the end of the change, each page that an agent made or changed has a source.
    /// Only a page that a person made without one can stay so.
    fn need_sources(&self) -> Result<()> {
        let bare = |page: &&PlannedPage| {
            let had_none = page.before.as_ref().is_some_and(|text| text.sources.is_empty());
            page.now.sources.is_empty() && (page.created || !had_none)
        };
        match self.pages.iter().find(bare).filter(|_| self.author_kind == ActorKind::Agent) {
            None => Ok(()),
            Some(page) => Err(Error::new(
                Code::NeedsSource,
                format!("The page `{}` has no source.", page.address),
                "Give the ids of the entries or the URLs that the page comes from: `sources` in `create_page`, `add_sources` in `update_page`.",
            )),
        }
    }

    /// A page is marked while it can have a text that a person corrected. Only a new text ends this: not a change of the
    /// sources alone, not a new address, and the old text cannot come back. The text and the source can also come in
    /// two changes. Gives `true` if only a person can tell: the page was written after the correction, and does not cite it.
    fn need_new_text(&self) -> Result<bool> {
        let mut unsure = false;
        // The wrong texts of the workspace are read one time, and only if a page has a new text.
        let mut wrong_texts: Option<Vec<(Wrong, String)>> = None;
        for page in &self.pages {
            let sources = &page.now.sources;
            let keeps_mark = |wrong: &Wrong| {
                let knows = |s: &Source| s.r#ref == wrong.correction && s.entry_revision == Some(wrong.revision);
                !sources.iter().any(knows) && sources.iter().any(|source| source.r#ref == wrong.item)
            };
            for wrong in wrong_sources(self.conn, "page = ?", &page.id)?.iter().filter(|wrong| !keeps_mark(wrong)) {
                match text_before(self.conn, &page.id, wrong.at)? {
                    Some(old) if same_text(&old, &page.now.body) => return Err(old_text(&page.address, wrong)),
                    None if page.before.as_ref().is_some_and(|b| same_text(&b.body, &page.now.body)) => unsure = true,
                    _ => {}
                }
            }
            if page.before.as_ref().is_some_and(|before| same_text(&before.body, &page.now.body)) {
                continue;
            }
            // The text is new here, but perhaps it is the one that a person corrected: in this page, …
            let cited = if page.base > 0 { self.cited_corrections(page)? } else { vec![] };
            for (wrong, _) in &cited {
                // The newest correction counts: it can bring the first value back.
                let changed_again = cited.iter().any(|(later, is_new)| {
                    *is_new
                        && later.at >= wrong.at
                        && later.correction != wrong.correction
                        && (later.item == wrong.item || later.item == wrong.correction)
                });
                if !changed_again
                    && text_before(self.conn, &page.id, wrong.at)?.is_some_and(|old| same_text(&old, &page.now.body))
                {
                    return Err(old_text(&page.address, wrong));
                }
            }
            // … or in a different one, also a retired one.
            if wrong_texts.is_none() {
                let marked = "page IN (SELECT id FROM item WHERE kind = 'page' AND workspace = ?)";
                let mut texts = Vec::new();
                for wrong in wrong_sources(self.conn, marked, self.workspace)? {
                    if let Some(old) = text_before(self.conn, &wrong.page, wrong.at)? {
                        texts.push((wrong, old));
                    }
                }
                wrong_texts = Some(texts);
            }
            for (wrong, old) in wrong_texts.iter().flatten() {
                if wrong.page != page.id && same_text(old, &page.now.body) && !keeps_mark(wrong) {
                    return Err(old_text(&page.address, wrong));
                }
            }
        }
        Ok(unsure)
    }

    /// The corrections in force that the page will cite, and if the change adds them.
    fn cited_corrections(&self, page: &PlannedPage) -> Result<Vec<(Wrong, bool)>> {
        let old = page.before.as_ref().map(|text| text.sources.as_slice()).unwrap_or_default();
        let mut found = Vec::new();
        for source in page.now.sources.iter().filter(|source| source.kind == "entry") {
            let cited = first(
                self.conn,
                "SELECT target, id, revision, updated_at FROM memory WHERE id = ? AND type = 'correction'
                   AND target IS NOT NULL AND in_force",
                [&source.r#ref],
                |row| Ok(Wrong { page: page.id.clone(), ..Wrong::from_row(row, 0)? }),
            )?;
            found.extend(cited.map(|wrong| (wrong, !old.contains(source))));
        }
        Ok(found)
    }

    /// Loads an entry of the workspace, or also of `shared`.
    fn entry(&self, id: &str, or_shared: bool) -> Result<EntryRow> {
        first(
            self.conn,
            "SELECT * FROM memory WHERE id = ?1 AND kind = 'entry'
               AND (workspace = ?2 OR ?3 AND workspace = 'shared')",
            (id, self.workspace, or_shared),
            |row| {
                Ok(EntryRow {
                    entry_type: row.get("type")?,
                    author_kind: row.get("author_kind")?,
                    pinned: row.get("pinned")?,
                    verified: row.get::<_, Option<String>>("verified_by")?.is_some(),
                    superseded_by: row.get("superseded_by")?,
                    in_force: row.get("in_force")?,
                    revision: row.get("revision")?,
                    title: row.get("title")?,
                    body: row.get("body")?,
                })
            },
        )?
        .ok_or_else(|| {
            Error::new(
                Code::NotFound,
                format!("The entry `{id}` is not in the workspace `{}`.", self.workspace),
                "Use the id of an entry (`e_…`) of the workspace of your session.",
            )
        })
    }

    fn add_sources(&mut self, sources: &mut Vec<Source>, names: &[String]) -> Result<()> {
        input::at_most("sources", names.len(), 200)?;
        for name in names.iter().map(|name| name.trim()) {
            let source = if name.starts_with("http://") || name.starts_with("https://") {
                Source { kind: "url".into(), r#ref: input::line("sources", name, 2000)?, entry_revision: None }
            } else if name.starts_with("e_") {
                let present = first(
                    self.conn,
                    "SELECT revision FROM item WHERE id = ? AND kind = 'entry' AND workspace IN (?, 'shared')",
                    (name, self.workspace),
                    |row| row.get::<_, i64>(0),
                )?
                .ok_or_else(|| {
                    Error::new(
                        Code::NotFound,
                        format!("The source `{name}` is not in `{}` or `shared`.", self.workspace),
                        "Cite entries of the workspace of the page or of `shared`.",
                    )
                })?;
                let revision = *self.cited.entry(name.to_string()).or_insert(present);
                Source { kind: "entry".into(), r#ref: name.to_string(), entry_revision: Some(revision) }
            } else {
                return Err(Error::invalid(
                    format!("The source `{name}` is not an entry and not a URL."),
                    "A source is the id of an entry (`e_…`) or a URL that starts with `https://`.",
                ));
            };
            match sources.iter_mut().find(|old| old.r#ref == source.r#ref) {
                Some(old) => *old = source,
                None => sources.push(source),
            }
        }
        Ok(())
    }

    /// Reads a page of the workspace, also a retired one: its id, revision and text.
    fn stored(&self, address: &str) -> Result<Option<(String, i64, Text)>> {
        let found = first(
            self.conn,
            "SELECT id, revision FROM item WHERE kind = 'page' AND workspace = ? AND name = ?",
            [self.workspace, address],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )?;
        found.map(|(id, revision)| Ok((id.clone(), revision, revision_text(self.conn, &id, revision)?.0))).transpose()
    }

    fn create(&mut self, address: String, now: Text) -> Result<()> {
        if address == "index" || address == "log" {
            return Err(Error::invalid(
                format!("The address `{address}` is reserved for the export."),
                "Use a different address.",
            ));
        }
        let planned = self.pages.iter().any(|page| page.address == address);
        let stored = self.stored(&address)?;
        if planned || stored.as_ref().is_some_and(|(_, _, text)| text.live()) {
            return Err(Error::new(
                Code::Exists,
                format!("The page `{address}` is already there."),
                "Read it, then use `update_page` with its revision as `base_revision`.",
            ));
        }
        // A retired address comes back as the same page, so its history stays in one place.
        let page = match stored {
            Some((id, base, text)) => PlannedPage { id, address, base, before: Some(text), now, created: true },
            None => PlannedPage { id: new_id('p')?, address, base: 0, before: None, now, created: true },
        };
        self.pages.push(page);
        Ok(())
    }

    /// The index in `pages` of the page to change. It is loaded the first time.
    fn page(&mut self, address: &str, base_revision: i64) -> Result<usize> {
        let address = input::address(address)?;
        let index = match self.pages.iter().position(|page| page.address == address) {
            Some(index) => index,
            None => {
                let (id, base, text) =
                    self.stored(&address)?.ok_or_else(|| Error::not_found(&format!("The page `{address}`")))?;
                self.pages.push(PlannedPage {
                    id,
                    address,
                    base,
                    before: Some(text.clone()),
                    now: text,
                    created: false,
                });
                self.pages.len() - 1
            }
        };
        let page = &self.pages[index];
        // The author of a new page knows it as revision 1.
        if base_revision != page.base.max(1) {
            let (revision, text) = (page.base.max(1), page.before.as_ref().unwrap_or(&page.now));
            return Err(Error::new(
                Code::StaleRevision,
                format!("The page `{}` is at revision {revision}, not {base_revision}.", page.address),
                "Nothing changed. Put your change into the present text in `details`, and send it with the present revision.",
            )
            .with(json!({
                "id": page.id, "address": page.address, "revision": revision, "title": text.title, "body": text.body,
            })));
        }
        Ok(index)
    }

    /// The id of a page that is stored or in this change, and if it is in use.
    fn known_page(&self, address: &str) -> Result<(String, bool)> {
        let address = input::address(address)?;
        if let Some(page) = self.pages.iter().find(|page| page.address == address) {
            return Ok((page.id.clone(), page.now.live()));
        }
        let (id, _, text) = self.stored(&address)?.ok_or_else(|| Error::not_found(&format!("The page `{address}`")))?;
        Ok((id, text.live()))
    }

    fn link(&mut self, from: &str, to: &str, kind: LinkKind, add: bool) -> Result<()> {
        let (page, _) = self.known_page(from)?;
        let target = input::address(to)?;
        if add {
            let (to_page, _) = self.known_page(to)?;
            if to_page == page {
                return Err(Error::invalid("A page cannot have a link to itself.", "Use two different addresses."));
            }
        }
        let planned = self.links.iter().rev().find(|l| (&l.page, &l.target, l.kind) == (&page, &target, kind));
        let exists = match planned {
            Some(link) => link.add,
            None => link_exists(self.conn, &page, &target, kind)?,
        };
        if !add && !exists {
            return Err(Error::not_found(&format!("The link `{kind}` from `{from}` to `{to}`")));
        }
        if add != exists {
            self.links.push(PlannedLink { page, target, kind, add });
        }
        Ok(())
    }

    /// The three reasons to ask a person first. They look at the state before the change.
    fn look_for_holds(&mut self) -> Result<()> {
        for page in &self.pages {
            let retires = page.before.as_ref().is_some_and(Text::live) && !page.now.live();
            let pinned = first(self.conn, "SELECT pinned FROM item WHERE id = ?", [&page.id], |row| row.get(0))?;
            if retires && pinned == Some(true) {
                self.held_because.insert("verified");
            }
        }
        let pages = self.pages.iter().map(|page| page.id.as_str());
        let mut touched: Vec<&str> = pages.chain(self.links.iter().map(|link| link.page.as_str())).collect();
        for page in &touched {
            // Also when a person checked an older revision: two small changes must not do what one cannot.
            let verified = "SELECT 1 FROM revision WHERE item = ? AND verified_by IS NOT NULL LIMIT 1";
            if first(self.conn, verified, [page], |_| Ok(()))?.is_some() {
                self.held_because.insert("verified");
            }
        }
        touched.extend(self.superseded.iter().map(|planned| planned.old.as_str()));
        touched.extend(self.skipped.iter().map(|(entry, _)| entry.as_str()));
        for id in touched {
            if first(self.conn, "SELECT protected FROM item WHERE id = ?", [id], |row| row.get(0))? == Some(true) {
                self.held_because.insert("protected");
            }
            let corrected = "SELECT 1 FROM memory WHERE about = ? AND type = 'correction' AND in_force LIMIT 1";
            if first(self.conn, corrected, [id], |_| Ok(()))?.is_some() {
                self.held_because.insert("correction");
            }
        }
        Ok(())
    }

    fn diffs(&self) -> Vec<Diff> {
        let diff = |page: &PlannedPage| Diff {
            address: page.address.clone(),
            before: page.before.as_ref().map(Text::side),
            after: Some(page.now.side()),
        };
        let replacement = |planned: &PlannedReplacement| Diff {
            address: planned.old.clone(),
            before: Some(planned.before.clone()),
            after: Some(planned.after.clone()),
        };
        self.pages.iter().map(diff).chain(self.superseded.iter().map(replacement)).collect()
    }

    /// The ids that the log shows. A new page of a held change does not exist yet.
    fn items(&self, applied: bool) -> Vec<String> {
        let pages = self.pages.iter().filter(|page| applied || page.base > 0).map(|page| page.id.clone());
        let links = self.links.iter().map(|link| link.page.clone());
        let links = links.filter(|id| applied || !self.pages.iter().any(|page| page.base == 0 && &page.id == id));
        let skipped = self.skipped.iter().map(|(entry, _)| entry);
        let entries = self.superseded.iter().map(|planned| &planned.old).chain(skipped).cloned();
        pages.chain(links).chain(entries).collect::<BTreeSet<_>>().into_iter().collect()
    }

    /// Writes all, and tells how to take it back.
    fn apply(&self, by: &Author) -> Result<Effects> {
        let mut effects = Effects::default();
        for page in &self.pages {
            let after = page.base + 1;
            write_page(self.conn, self.workspace, (&page.id, &page.address, after), &page.now, None, by)?;
            effects.pages.push(PageEffect {
                id: page.id.clone(),
                address: page.address.clone(),
                before: (page.base > 0).then_some(page.base),
                after,
            });
            let old = page.before.as_ref().map(|text| text.sources.as_slice()).unwrap_or_default();
            let cited = page.now.sources.iter().filter(|s| s.kind == "entry" && !old.contains(s));
            effects.behind.extend(cited.map(|source| source.r#ref.clone()));
        }
        effects.behind.sort();
        effects.behind.dedup();
        for link in &self.links {
            set_link(self.conn, &link.page, &link.target, link.kind, link.add)?;
            effects.links.push(LinkEffect {
                page: link.page.clone(),
                target: link.target.clone(),
                kind: link.kind,
                added: link.add,
            });
        }
        for planned in &self.superseded {
            run(self.conn, "UPDATE item SET superseded_by = ? WHERE id = ?", [&planned.new, &planned.old])?;
            effects.superseded.push((planned.old.clone(), planned.new.clone()));
        }
        for (entry, reason) in &self.skipped {
            run(self.conn, "UPDATE item SET skipped = ? WHERE id = ?", [reason, entry])?;
        }
        effects.skipped = self.skipped.clone();
        refuse_circles(self.conn, &effects)?;
        Ok(effects)
    }
}

/// Who writes a revision, and in which change.
struct Author<'a> {
    name: &'a str,
    kind: ActorKind,
    session: Option<&'a str>,
    change: &'a str,
}

type Verified = Option<(String, i64)>;

/// The text of one revision, and the person who checked it.
fn revision_text(conn: &Connection, id: &str, revision: i64) -> Result<(Text, Verified)> {
    first(conn, "SELECT * FROM revision WHERE item = ? AND revision = ?", (id, revision), |row| {
        let text = Text {
            kind: row.get("type")?,
            title: row.get("title")?,
            body: row.get("body")?,
            status: row.get("status")?,
            superseded_by: row.get("superseded_by")?,
            sources: row.get::<_, Json<_>>("sources")?.0,
        };
        let by: Option<String> = row.get("verified_by")?;
        let at: Option<i64> = row.get("verified_at")?;
        Ok((text, by.zip(at)))
    })?
    .ok_or_else(|| Error::not_found("This revision"))
}

/// Writes one revision of a page: the page, its history, its sources, and the links of its body.
fn write_page(
    conn: &Connection,
    workspace: &str,
    (id, address, revision): (&str, &str, i64),
    text: &Text,
    verified: Verified,
    by: &Author,
) -> Result<()> {
    let (verified_by, verified_at) = verified.unzip();
    if revision == 1 {
        run(
            conn,
            "INSERT INTO item(id, kind, workspace, name, type, title, body, status, author, author_kind,
                              created_at, updated_at, fresh_from)
             VALUES (?, 'page', ?, ?, '', '', '', 'draft', '', 'agent', now_ms(), 0, 0)",
            [id, workspace, address],
        )?;
    }
    run(
        conn,
        "UPDATE item SET type = ?2, title = ?3, body = ?4, status = ?5, superseded_by = ?6, author = ?7,
           author_kind = ?8, session = ?9, revision = ?10, verified_by = ?11, verified_at = ?12,
           updated_at = now_ms(), fresh_from = now_ms()
         WHERE id = ?1",
        (
            id,
            &text.kind,
            &text.title,
            &text.body,
            text.status,
            &text.superseded_by,
            by.name,
            by.kind,
            by.session,
            revision,
            verified_by,
            verified_at,
        ),
    )?;
    run(
        conn,
        "INSERT INTO revision(item, revision, type, title, body, status, superseded_by, sources, author, author_kind,
                              change, at, verified_by, verified_at)
         SELECT id, revision, type, title, body, status, superseded_by, ?2, author, author_kind, ?3, updated_at,
                verified_by, verified_at FROM item WHERE id = ?1",
        (id, Json(&text.sources), by.change),
    )?;
    run(conn, "DELETE FROM source WHERE page = ?", [id])?;
    for source in &text.sources {
        run(
            conn,
            "INSERT INTO source(page, kind, ref, entry_revision) VALUES (?, ?, ?, ?)",
            (id, &source.kind, &source.r#ref, source.entry_revision),
        )?;
    }
    run(conn, "DELETE FROM link WHERE page = ? AND kind = 'mentions'", [id])?;
    for target in pages::mentions(&text.body).iter().filter(|target| *target != address) {
        run(conn, "INSERT INTO link(page, target, kind) VALUES (?, ?, 'mentions')", [id, target])?;
    }
    Ok(())
}

fn link_exists(conn: &Connection, page: &str, target: &str, kind: LinkKind) -> Result<bool> {
    let sql = "SELECT 1 FROM link WHERE page = ? AND target = ? AND kind = ?";
    Ok(first(conn, sql, (page, target, kind), |_| Ok(()))?.is_some())
}

fn set_link(conn: &Connection, page: &str, target: &str, kind: LinkKind, there: bool) -> Result<()> {
    let sql = if there {
        "INSERT OR IGNORE INTO link(page, target, kind) VALUES (?, ?, ?)"
    } else {
        "DELETE FROM link WHERE page = ? AND target = ? AND kind = ?"
    };
    run(conn, sql, (page, target, kind))?;
    Ok(())
}

/// Two items that replace each other would both be hidden, and a page cannot be a part of itself.
fn refuse_circles(conn: &Connection, effects: &Effects) -> Result<()> {
    let changed = effects.pages.iter().map(|page| &page.id).chain(effects.superseded.iter().map(|(old, _)| old));
    for id in changed {
        let circle = first(
            conn,
            "WITH RECURSIVE next(id) AS (
               SELECT superseded_by FROM item WHERE id = ?1
               UNION SELECT i.superseded_by FROM item i JOIN next ON i.id = next.id)
             SELECT 1 FROM next WHERE id = ?1",
            [id],
            |_| Ok(()),
        )?;
        if circle.is_some() {
            return Err(Error::new(
                Code::Conflict,
                format!("`{id}` would replace itself through other items."),
                "Look at what replaces each item, and take back the newest change first.",
            )
            .with(json!({ "differences": [{ "id": id }] })));
        }
    }
    for link in effects.links.iter().filter(|link| link.kind == LinkKind::PartOf) {
        if !link_exists(conn, &link.page, &link.target, link.kind)? {
            continue;
        }
        let circle = first(
            conn,
            "WITH RECURSIVE whole(name) AS (
               SELECT ?2 UNION
               SELECT l.target FROM whole JOIN item p ON p.kind = 'page' AND p.name = whole.name AND p.live
                 AND p.workspace = (SELECT workspace FROM item WHERE id = ?1)
               JOIN link l ON l.page = p.id AND l.kind = 'part_of')
             SELECT name FROM item WHERE id = ?1 AND name IN (SELECT name FROM whole)",
            [&link.page, &link.target],
            |row| row.get::<_, String>(0),
        )?;
        if let Some(address) = circle {
            return Err(Error::new(
                Code::Conflict,
                format!("`{address}` would be a part of itself, because `{}` is already a part of it.", link.target),
                "Remove the other `part_of` link first, or use the kind `related`.",
            )
            .with(json!({ "differences": [{ "id": link.page }] })));
        }
    }
    Ok(())
}

pub fn from_row(row: &Row) -> rusqlite::Result<Change> {
    Ok(Change {
        id: row.get("id")?,
        workspace: row.get("workspace")?,
        author: row.get("author")?,
        author_kind: row.get("author_kind")?,
        session: row.get("session")?,
        note: row.get("note")?,
        created_at: row.get("created_at")?,
        state: row.get("state")?,
        held_because: row.get::<_, Json<_>>("held_because")?.0,
        operations: row.get::<_, Json<_>>("operations")?.0,
        fingerprint: row.get("fingerprint")?,
        decided_by: row.get("decided_by")?,
        decided_at: row.get("decided_at")?,
        comment: row.get("comment")?,
        erased: row.get("erased")?,
    })
}

fn get(conn: &Connection, actor: &Actor, id: &str) -> Result<Change> {
    first(conn, "SELECT * FROM change WHERE id = ?", [id], from_row)?
        .filter(|change| access::check(actor, Action::Read, Some(&change.workspace)).is_ok())
        .ok_or_else(|| Error::not_found("This change"))
}

/// A source of a page that a person corrected, and the correction.
struct Wrong {
    page: String,
    item: String,
    correction: String,
    revision: i64,
    at: i64,
}

impl Wrong {
    /// The columns from `start`: the item, the correction, its revision and its time.
    fn from_row(row: &Row, start: usize) -> rusqlite::Result<Self> {
        Ok(Self {
            page: String::new(),
            item: row.get(start)?,
            correction: row.get(start + 1)?,
            revision: row.get(start + 2)?,
            at: row.get(start + 3)?,
        })
    }
}

fn wrong_sources(conn: &Connection, filter: &str, value: &str) -> Result<Vec<Wrong>> {
    let sql =
        format!("SELECT page, item, correction, revision, updated_at FROM wrong_source WHERE {filter} ORDER BY seq");
    all(conn, &sql, [value], |row| Ok(Wrong { page: row.get(0)?, ..Wrong::from_row(row, 1)? }))
}

/// The last body of a page before a time.
fn text_before(conn: &Connection, page: &str, at: i64) -> Result<Option<String>> {
    let sql = "SELECT body FROM revision WHERE item = ? AND at < ? ORDER BY revision DESC LIMIT 1";
    first(conn, sql, (page, at), |row| row.get(0))
}

fn same_text(a: &str, b: &str) -> bool {
    a.split_whitespace().eq(b.split_whitespace())
}

fn old_text(address: &str, wrong: &Wrong) -> Error {
    Error::invalid(
        format!(
            "The text for `{address}` is the one from before the correction `{}` of the source `{}`. New sources or a new \
             address do not make it right.",
            wrong.correction, wrong.item
        ),
        "Nothing changed. Read the correction, and send the full new `body` with it in `add_sources`. If the text is \
         already right, do not change the page: tell a person to verify it.",
    )
}

/// Tells which of the pages are still marked, because a person corrected a source of them, and how to end it.
fn still_marked(conn: &Connection, pages: &[PageEffect]) -> Result<Option<String>> {
    let mut notes = Vec::new();
    for page in pages {
        let sql = "SELECT w.item, w.correction FROM wrong_source w JOIN item p ON p.id = w.page AND p.live
                   WHERE w.page = ? ORDER BY w.seq";
        for (item, correction) in
            all(conn, sql, [&page.id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
        {
            notes.push(format!(
                "The page `{}` is still marked PROBABLY WRONG: a person corrected its source `{item}`. Read `{correction}`, \
                 write in `body` what it says, and cite it with `add_sources: [\"{correction}\"]`.",
                page.address
            ));
        }
    }
    let more = notes.len().saturating_sub(10);
    notes.truncate(10);
    if more > 0 {
        notes.push(format!("And {more} more. `memory_upkeep` with the mode `sleep` lists them."));
    }
    Ok((!notes.is_empty()).then(|| notes.join(" ")))
}

/// What a proposed change did.
pub struct Proposed {
    pub change: Change,
    /// The new revision of each page, by address.
    pub revisions: BTreeMap<String, i64>,
    pub note: Option<String>,
}

/// Applies a change, or holds it for a person.
pub fn propose(
    conn: &Connection,
    actor: &Actor,
    workspace: &str,
    session: Option<&str>,
    note: &str,
    operations: &[Operation],
) -> Result<Proposed> {
    access::check(actor, Action::Curate, Some(workspace))?;
    workspace::get(conn, workspace)?;
    let note = input::text("note", note, 2000)?;
    input::at_most("operations", operations.len(), 100)?;
    if operations.is_empty() {
        return Err(Error::invalid("The change has no operations.", "Send at least one operation."));
    }
    let mut plan = Plan::new(conn, workspace, actor.kind, BTreeMap::new(), operations)?;
    // Not in `Plan`: a person who changes a page or approves a change decides if the text is right.
    if actor.kind == ActorKind::Agent && plan.need_new_text()? {
        plan.held_because.insert("correction");
    }
    let held: Vec<&str> = match actor.kind {
        ActorKind::Person => vec![],
        ActorKind::Agent => plan.held_because.iter().copied().collect(),
    };
    let id = new_id('c')?;
    let text = serde_json::to_string(operations)?;
    let by = Author { name: &actor.name, kind: actor.kind, session, change: &id };
    let (state, action, effects) = if held.is_empty() {
        (ChangeState::Applied, ActionKind::Change, plan.apply(&by)?)
    } else {
        (ChangeState::Held, ActionKind::Hold, Effects::default())
    };
    run(
        conn,
        "INSERT INTO change(id, workspace, author, author_kind, session, note, created_at, state, held_because,
                            operations, fingerprint, cited, diffs, effects)
         VALUES (?, ?, ?, ?, ?, ?, now_ms(), ?, ?, ?, ?, ?, ?, ?)",
        (
            &id,
            workspace,
            &actor.name,
            actor.kind,
            session,
            &note,
            state,
            Json(&held),
            &text,
            sha256(&text),
            Json(&plan.cited),
            Json(plan.diffs()),
            Json(&effects),
        ),
    )?;
    log(conn, actor, workspace, session, action, &plan.items(held.is_empty()), Some(&note))?;
    let note = still_marked(conn, &effects.pages)?;
    let revisions = effects.pages.into_iter().map(|page| (page.address, page.after)).collect();
    Ok(Proposed { change: get(conn, actor, &id)?, revisions, note })
}

/// Loads a change that a person will decide about.
fn to_decide(conn: &Connection, actor: &Actor, id: &str, needed: ChangeState) -> Result<Change> {
    let change = get(conn, actor, id)?;
    access::check(actor, Action::Decide, Some(&change.workspace))?;
    if change.state != needed {
        return Err(Error::new(
            Code::WrongState,
            format!("This change is `{}`, not `{needed}`.", change.state),
            "Load the change again to see its present state.",
        ));
    }
    Ok(change)
}

fn decide(conn: &Connection, actor: &Actor, id: &str, state: ChangeState, comment: Option<&str>) -> Result<Change> {
    run(
        conn,
        "UPDATE change SET state = ?, decided_by = ?, decided_at = now_ms(), comment = ? WHERE id = ?",
        (state, &actor.name, comment, id),
    )?;
    get(conn, actor, id)
}

pub fn approve(conn: &Connection, actor: &Actor, id: &str, fingerprint: &str) -> Result<Change> {
    let change = to_decide(conn, actor, id, ChangeState::Held)?;
    if change.fingerprint != fingerprint.trim() {
        return Err(Error::new(
            Code::ChangedSince,
            "This change is not the one that you saw.",
            "Load the change again, look at it, and approve it with its present fingerprint.",
        ));
    }
    let cited: Json<_> = conn.query_row("SELECT cited FROM change WHERE id = ?", [id], |row| row.get(0))?;
    let plan = Plan::new(conn, &change.workspace, change.author_kind, cited.0, &change.operations)?;
    let session = change.session.as_deref();
    let effects = plan.apply(&Author { name: &change.author, kind: change.author_kind, session, change: id })?;
    run(conn, "UPDATE change SET effects = ?, diffs = ? WHERE id = ?", (Json(&effects), Json(plan.diffs()), id))?;
    log(conn, actor, &change.workspace, None, ActionKind::Approve, &plan.items(true), Some(&change.note))?;
    decide(conn, actor, id, ChangeState::Applied, None)
}

pub fn reject(conn: &Connection, actor: &Actor, id: &str, comment: &str) -> Result<Change> {
    let change = to_decide(conn, actor, id, ChangeState::Held)?;
    let comment = input::optional("comment", Some(comment), 5000)?;
    let text = comment.as_deref().unwrap_or(&change.note);
    log(conn, actor, &change.workspace, None, ActionKind::Reject, &[], Some(text))?;
    decide(conn, actor, id, ChangeState::Rejected, comment.as_deref())
}

/// Restores the state before the change, as new revisions.
pub fn undo(conn: &Connection, actor: &Actor, id: &str, comment: &str) -> Result<Change> {
    let change = to_decide(conn, actor, id, ChangeState::Applied)?;
    if change.erased {
        return Err(Error::new(
            Code::WrongState,
            "A part of this change was deleted for ever, so the state before it is not known.",
            "Correct the other pages of this change with a new change.",
        ));
    }
    let comment = input::optional("comment", Some(comment), 5000)?;
    let Json(effects): Json<Effects> =
        conn.query_row("SELECT effects FROM change WHERE id = ?", [id], |row| row.get(0))?;
    let present = refuse_conflicts(conn, &effects)?;

    let by = Author { name: &actor.name, kind: actor.kind, session: None, change: id };
    for (page, revision) in effects.pages.iter().zip(present) {
        let (text, verified) = match page.before {
            Some(before) => revision_text(conn, &page.id, before)?,
            // The page did not exist. It is retired, so its history stays.
            None => {
                let (text, _) = revision_text(conn, &page.id, page.after)?;
                (Text { status: PageStatus::Deprecated, superseded_by: None, ..text }, None)
            }
        };
        write_page(conn, &change.workspace, (&page.id, &page.address, revision + 1), &text, verified, &by)?;
    }
    for link in &effects.links {
        set_link(conn, &link.page, &link.target, link.kind, !link.added)?;
    }
    for (entry, _) in &effects.superseded {
        run(conn, "UPDATE item SET superseded_by = NULL WHERE id = ?", [entry])?;
    }
    for (entry, reason) in &effects.skipped {
        run(conn, "UPDATE item SET skipped = NULL WHERE id = ? AND skipped = ?", [entry, reason])?;
    }
    refuse_circles(conn, &effects)?;
    for entry in &effects.behind {
        // A person can delete an entry that a page cites.
        if exists(conn, entry)? {
            count(conn, entry, None, FactKind::Undone)?;
        }
    }

    let pages = effects.pages.iter().map(|page| &page.id).chain(effects.links.iter().map(|link| &link.page));
    let mut about: BTreeSet<&String> = pages.chain(effects.superseded.iter().map(|(old, _)| old)).collect();
    let items: Vec<String> = about.iter().map(|id| id.to_string()).collect();
    if about.is_empty() {
        for (entry, _) in &effects.skipped {
            if exists(conn, entry)? {
                about.insert(entry);
            }
        }
    }
    if let Some(comment) = &comment {
        let title: String = format!("Undone: {}", change.note).chars().take(journal::MAX_TITLE).collect();
        // One correction for each page, because a correction protects the item that it is about.
        for item in about {
            let correction = Draft {
                workspace: &change.workspace,
                about: Some(item),
                from_undo: true,
                ..Draft::new(EntryType::Correction, &title, comment)
            };
            journal::save(conn, actor, &correction, 0)?;
        }
    }
    let text = comment.as_deref().unwrap_or(&change.note);
    log(conn, actor, &change.workspace, None, ActionKind::Undo, &items, Some(text))?;
    decide(conn, actor, id, ChangeState::Undone, comment.as_deref())
}

fn exists(conn: &Connection, id: &str) -> Result<bool> {
    Ok(first(conn, "SELECT 1 FROM item WHERE id = ?", [id], |_| Ok(()))?.is_some())
}

/// An undo never removes the work that came after the change. What counts is the content: a later change that was
/// also undone is no work. Gives the present revision of each page.
fn refuse_conflicts(conn: &Connection, effects: &Effects) -> Result<Vec<i64>> {
    let mut differences = Vec::new();
    let mut present = Vec::new();
    for page in &effects.pages {
        let revision = conn.query_row("SELECT revision FROM item WHERE id = ?", [&page.id], |row| row.get(0))?;
        present.push(revision);
        let now = revision_text(conn, &page.id, revision)?.0;
        if revision != page.after && now != revision_text(conn, &page.id, page.after)?.0 {
            let change: Option<String> = conn.query_row(
                "SELECT change FROM revision WHERE item = ? AND revision = ?",
                (&page.id, revision),
                |row| row.get(0),
            )?;
            differences.push(json!({
                "id": page.id, "address": page.address, "expected_revision": page.after,
                "revision": revision, "title": now.title, "body": now.body, "change": change,
            }));
        }
    }
    for link in &effects.links {
        if link_exists(conn, &link.page, &link.target, link.kind)? != link.added {
            let now = if link.added { "removed" } else { "added again" };
            differences.push(json!({ "id": link.page, "link": { "to": link.target, "kind": link.kind }, "now": now }));
        }
    }
    for (entry, by) in &effects.superseded {
        let now =
            first(conn, "SELECT superseded_by FROM item WHERE id = ?", [entry], |row| row.get::<_, Option<String>>(0))?;
        if now.as_ref().and_then(Option::as_ref) != Some(by) {
            differences.push(json!({ "id": entry, "superseded_by": now, "expected": by }));
        }
        // While the entry was replaced, its topic could get a new entry. A topic has only one entry in force.
        if let Some(rival) = journal::topic_rival(conn, entry)? {
            differences.push(json!({ "id": entry, "same_topic": rival }));
        }
    }
    if differences.is_empty() {
        return Ok(present);
    }
    Err(Error::new(
        Code::Conflict,
        "Something changed after this change, so it cannot be undone.",
        "Nothing changed. Undo the later changes first, or correct the pages with a new change.",
    )
    .with(json!({ "differences": differences })))
}

pub fn list(conn: &Connection, actor: &Actor, query: &ChangeQuery) -> Result<List<Change>> {
    let scope = workspace::scope(conn, actor, query.workspace.as_deref())?;
    page_of(
        conn,
        "change WHERE (?1 IS NULL OR workspace IN (SELECT value FROM json_each(?1))) AND (?2 IS NULL OR state = ?2)",
        "seq DESC",
        &[("?1", &scope), ("?2", &query.state)],
        (query.limit, query.offset),
        from_row,
    )
}

pub fn detail(conn: &Connection, actor: &Actor, id: &str) -> Result<ChangeDetail> {
    let change = get(conn, actor, id)?;
    let diffs: Json<Vec<Diff>> = conn.query_row("SELECT diffs FROM change WHERE id = ?", [id], |row| row.get(0))?;
    Ok(ChangeDetail { change, diffs: diffs.0 })
}

/// The changes of a workspace for the export: date, author, state and note, newest first.
pub fn history(conn: &Connection, workspace: &str) -> Result<Vec<[String; 5]>> {
    all(
        conn,
        "SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch'), id, author, state, note
         FROM change WHERE workspace = ? ORDER BY seq DESC",
        [workspace],
        |row| Ok([row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?]),
    )
}
