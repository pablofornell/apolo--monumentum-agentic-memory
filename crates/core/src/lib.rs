//! Monumentum: a shared, curated memory for AI agents. Writing is cheap, trust is earned, unimportant things fade.
//!
//! [`Engine`] is the only way in. Each method removes the secrets of its input first (`Engine::enter`),
//! and works in one transaction. The behaviour is in `docs/CONTRACT.md`.

mod access;
mod changes;
mod clock;
mod erase;
mod error;
mod export;
mod feedback;
mod input;
mod journal;
mod keys;
pub mod model;
mod pages;
pub mod redact;
mod render;
mod search;
mod similar;
mod store;
mod upkeep;
mod views;
mod workspace;

pub use access::SHARED;
pub use clock::{Clock, DAY_MS, ManualClock, SystemClock};
pub use error::{Code, Error, Result};
pub use render::{PROTOCOL, prompt};
/// For tests that write into the file without the engine.
#[doc(hidden)]
pub use search::add_functions as add_index_functions;

use access::Action;
use model::*;
use rusqlite::{Connection, Transaction, TransactionBehavior};
use search::Wanted;
use serde::{Serialize, de::DeserializeOwned};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

/// The SHA-256 of a request key. It comes from the original text: two keys can differ only in a part that looks like
/// a secret, and the database must not have that part.
fn request_key(key: Option<String>) -> Result<Option<String>> {
    Ok(input::optional("request_key", key.as_deref(), 200)?.map(|key| store::sha256(&key)))
}

/// The limit that applies, and a line for the caller if it is not the one that they gave.
fn limited(wanted: Option<usize>, default: usize, most: usize) -> (usize, String) {
    let wanted = wanted.unwrap_or(default);
    let limit = wanted.clamp(1, most);
    let note = format!("\n`limit` was changed from {wanted} to {limit}: it can be 1 to {most}.\n");
    (limit, if limit == wanted { String::new() } else { note })
}

/// The memory in one file. It is cheap to clone, and all clones use the same connection.
/// More than one engine, also in different processes, can use the same file.
#[derive(Clone)]
pub struct Engine {
    conn: Arc<Mutex<Connection>>,
    owner_file: PathBuf,
}

impl Engine {
    /// Opens the database file, and makes it if it does not exist.
    pub fn open(path: impl AsRef<Path>, clock: Arc<dyn Clock>) -> Result<Self> {
        let path = path.as_ref();
        let conn = Arc::new(Mutex::new(store::open(path, clock)?));
        Ok(Self { conn, owner_file: path.with_file_name("owner.key") })
    }

    fn transaction<T>(&self, behavior: TransactionBehavior, work: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        // A panic drops the transaction, which rolls it back. So the connection stays good.
        let mut conn = self.conn.lock().unwrap_or_else(PoisonError::into_inner);
        let tx = conn.transaction_with_behavior(behavior)?;
        let result = work(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    /// All queries of one read see the same state.
    fn read_only<T>(&self, work: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        self.transaction(TransactionBehavior::Deferred, work)
    }

    fn write<T>(&self, work: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        self.transaction(TransactionBehavior::Immediate, work)
    }

    /// The door of the engine: removes the secrets from the input and from the actor.
    fn enter<T: Serialize + DeserializeOwned>(actor: &Actor, input: T) -> Result<(Actor, T, usize)> {
        let (mut actor, _) = redact::clean(actor.clone())?;
        actor.name = input::line("name of the actor", &actor.name, 64)?;
        if let Some(names) = &mut actor.workspaces {
            *names = names.iter().map(|name| input::workspace(name)).collect::<Result<_>>()?;
        }
        let (input, redacted) = redact::clean(input)?;
        Ok((actor, input, redacted))
    }

    // --- The tools of agents ------------------------------------------------------------------------------------------

    pub fn open_session(&self, actor: &Actor, input: OpenInput) -> Result<Opened> {
        let (actor, input, _) = Self::enter(actor, input)?;
        self.write(|tx| {
            let (session, created) = feedback::open(tx, &actor, &input)?;
            let (context, shown) = render::context(tx, &actor, &session, created, input.budget)?;
            let place = (session.workspace.as_str(), None);
            feedback::log_shown(tx, &actor, &session, ActionKind::Context, &shown, place)?;
            Ok(Opened { session: session.id, workspace: session.workspace, created, context })
        })
    }

    /// Gives compact text for a model. `find` is the search for people.
    pub fn search(&self, actor: &Actor, input: SearchInput) -> Result<String> {
        let (actor, input, _) = Self::enter(actor, input)?;
        input::short("query", &input.query, 2000)?;
        let (limit, note) = limited(input.limit, 10, 50);
        let (session, main, result, text) = self.read_only(|tx| {
            let session = feedback::current(tx, &actor, Action::Read, &input.session)?;
            let main = match &input.workspace {
                Some(name) => {
                    let name = input::workspace(name)?;
                    workspace::scope(tx, &actor, Some(&name))?;
                    name
                }
                None => session.workspace.clone(),
            };
            let scope = workspace::with_shared(&main)?;
            let types = input.types.as_deref().filter(|types| !types.is_empty());
            search::check_types(tx, &scope, types.unwrap_or_default())?;
            let result = search::search(
                tx,
                &Wanted {
                    text: &input.query,
                    prefix: true,
                    scope: &scope,
                    types,
                    include_hidden: input.include_hidden.unwrap_or(false),
                    limit,
                },
            )?;
            let text = render::search_result(tx, &result, input.explain == Some(true))? + &note;
            Ok((session, main, result, text))
        })?;
        // The search itself does not need the write lock.
        let shown: Vec<_> = result.hits.into_iter().map(|hit| (hit.id, hit.workspace)).collect();
        self.log_shown(&actor, &session, ActionKind::Search, &shown, (&main, Some(&input.query)))?;
        Ok(text)
    }

    pub fn read(&self, actor: &Actor, input: ReadInput) -> Result<String> {
        let (actor, input, _) = Self::enter(actor, input)?;
        input::at_most("items", input.items.len(), 20)?;
        if input.items.is_empty() {
            return Err(Error::invalid("`items` is empty.", "Give the ids or the addresses to read."));
        }
        let (session, (text, shown)) = self.read_only(|tx| {
            let session = feedback::current(tx, &actor, Action::Read, &input.session)?;
            let result = render::read(tx, &actor, &input.items, &session.workspace)?;
            Ok((session, result))
        })?;
        self.log_shown(&actor, &session, ActionKind::Read, &shown, (&session.workspace, None))?;
        Ok(text)
    }

    fn log_shown(
        &self,
        actor: &Actor,
        session: &Session,
        action: ActionKind,
        shown: &[(String, String)],
        place: (&str, Option<&str>),
    ) -> Result<()> {
        self.write(|tx| feedback::log_shown(tx, actor, session, action, shown, place))
    }

    pub fn save(&self, actor: &Actor, input: SaveInput) -> Result<SaveReceipt> {
        let mut input = input;
        let key = request_key(input.request_key.take())?;
        let (actor, input, redacted) = Self::enter(actor, input)?;
        self.write(|tx| {
            // The permission to save is checked for the target, which can be `shared`.
            let session = feedback::current(tx, &actor, Action::Read, &input.session)?;
            let draft = journal::Draft {
                workspace: if input.shared == Some(true) { SHARED } else { &session.workspace },
                session: Some(&session.id),
                topic: input.topic.as_deref(),
                request_key: key.as_deref(),
                ..journal::Draft::new(input.r#type, &input.title, &input.content)
            };
            journal::save(tx, &actor, &draft, redacted)
        })
    }

    pub fn upkeep(&self, actor: &Actor, input: UpkeepInput) -> Result<String> {
        let (actor, input, _) = Self::enter(actor, input)?;
        if input.mode == UpkeepMode::Sleep && (input.brief.is_some() || input.subject.is_some()) {
            return Err(Error::invalid(
                "`brief` and `subject` are only for the mode `compile`.",
                "Remove them, or use the mode `compile`.",
            ));
        }
        let (session, checked) = self.read_only(|tx| {
            let session = feedback::current(tx, &actor, Action::Curate, &input.session)?;
            let scope = Some(serde_json::to_string(&[&session.workspace])?);
            let checked = match input.mode {
                UpkeepMode::Sleep => Some(upkeep::check(tx, &scope)?),
                UpkeepMode::Compile => None,
            };
            Ok((session, checked))
        })?;
        // The texts are compared while other calls use the database.
        let health = checked.map(upkeep::Checked::finish).unwrap_or_default();
        let (default, most) = if input.brief == Some(true) { (200, 500) } else { (20, 100) };
        let (limit, note) = limited(input.limit, default, most);
        let text = self.read_only(|tx| render::upkeep(tx, &session.workspace, &input, limit, &health))?;
        Ok(text + &note)
    }

    pub fn change(&self, actor: &Actor, input: ChangeInput) -> Result<ChangeReceipt> {
        let (actor, input, redacted) = Self::enter(actor, input)?;
        self.write(|tx| {
            let session = feedback::current(tx, &actor, Action::Curate, &input.session)?;
            let changes::Proposed { change, revisions, note } =
                changes::propose(tx, &actor, &session.workspace, Some(&session.id), &input.note, &input.operations)?;
            Ok(ChangeReceipt {
                id: change.id,
                state: change.state,
                held_because: change.held_because,
                revisions,
                redacted,
                note,
            })
        })
    }

    pub fn close_session(&self, actor: &Actor, input: CloseInput) -> Result<CloseReceipt> {
        let (actor, input, redacted) = Self::enter(actor, input)?;
        self.write(|tx| feedback::close(tx, &actor, &input, redacted))
    }

    // --- Deleting for ever ---------------------------------------------------------------------------------------------

    fn erase(&self, work: impl FnOnce(&Transaction) -> Result<()>) -> Result<()> {
        self.write(work)?;
        erase::compact(&self.conn.lock().unwrap_or_else(PoisonError::into_inner));
        Ok(())
    }

    pub fn delete_entry(&self, actor: &Actor, id: &str) -> Result<()> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.erase(|tx| erase::item(tx, &actor, &id, ItemKind::Entry))
    }

    pub fn delete_page(&self, actor: &Actor, id: &str) -> Result<()> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.erase(|tx| erase::item(tx, &actor, &id, ItemKind::Page))
    }

    pub fn delete_workspace(&self, actor: &Actor, name: &str) -> Result<()> {
        let (actor, name, _) = Self::enter(actor, name.to_string())?;
        self.erase(|tx| erase::workspace(tx, &actor, &name))
    }

    // --- Workspaces ---------------------------------------------------------------------------------------------------

    pub fn workspaces(&self, actor: &Actor) -> Result<List<WorkspaceInfo>> {
        let (actor, ..) = Self::enter(actor, ())?;
        self.read_only(|tx| workspace::list(tx, &actor))
    }

    pub fn create_workspace(&self, actor: &Actor, input: NewWorkspace) -> Result<Workspace> {
        let (actor, input, _) = Self::enter(actor, input)?;
        self.write(|tx| workspace::create(tx, &actor, &input))
    }

    pub fn patch_workspace(&self, actor: &Actor, name: &str, input: WorkspacePatch) -> Result<Workspace> {
        let (actor, (name, input), _) = Self::enter(actor, (name.to_string(), input))?;
        self.write(|tx| workspace::patch(tx, &actor, &name, &input))
    }

    // --- Entries ------------------------------------------------------------------------------------------------------

    pub fn entries(&self, actor: &Actor, query: EntryQuery) -> Result<List<Entry>> {
        let (actor, query, _) = Self::enter(actor, query)?;
        self.read_only(|tx| journal::list(tx, &actor, &query))
    }

    pub fn create_entry(&self, actor: &Actor, input: NewEntry) -> Result<SaveReceipt> {
        let mut input = input;
        let key = request_key(input.request_key.take())?;
        let (actor, input, redacted) = Self::enter(actor, input)?;
        self.write(|tx| {
            let draft = journal::Draft {
                workspace: &input::workspace(&input.workspace)?,
                topic: input.topic.as_deref(),
                about: input.about.as_deref(),
                pinned: input.pinned.unwrap_or(false),
                request_key: key.as_deref(),
                ..journal::Draft::new(input.r#type, &input.title, &input.content)
            };
            journal::save(tx, &actor, &draft, redacted)
        })
    }

    pub fn entry(&self, actor: &Actor, id: &str) -> Result<EntryDetail> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.read_only(|tx| journal::detail(tx, &actor, &id))
    }

    pub fn patch_entry(&self, actor: &Actor, id: &str, input: EntryPatch) -> Result<Entry> {
        let (actor, (id, input), _) = Self::enter(actor, (id.to_string(), input))?;
        self.write(|tx| journal::patch(tx, &actor, &id, &input))
    }

    // --- Pages --------------------------------------------------------------------------------------------------------

    pub fn pages(&self, actor: &Actor, query: PageQuery) -> Result<List<Page>> {
        let (actor, query, _) = Self::enter(actor, query)?;
        self.read_only(|tx| pages::list(tx, &actor, &query))
    }

    pub fn page(&self, actor: &Actor, id: &str) -> Result<PageDetail> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.read_only(|tx| pages::detail(tx, &actor, &id))
    }

    pub fn page_revision(&self, actor: &Actor, id: &str, revision: i64) -> Result<PageRevision> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.read_only(|tx| pages::revision(tx, &actor, &id, revision))
    }

    pub fn patch_page(&self, actor: &Actor, id: &str, input: PagePatch) -> Result<Page> {
        let (actor, (id, input), _) = Self::enter(actor, (id.to_string(), input))?;
        self.write(|tx| pages::patch(tx, &actor, &id, &input))
    }

    // --- Changes ------------------------------------------------------------------------------------------------------

    pub fn changes(&self, actor: &Actor, query: ChangeQuery) -> Result<List<Change>> {
        let (actor, query, _) = Self::enter(actor, query)?;
        self.read_only(|tx| changes::list(tx, &actor, &query))
    }

    pub fn change_detail(&self, actor: &Actor, id: &str) -> Result<ChangeDetail> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.read_only(|tx| changes::detail(tx, &actor, &id))
    }

    /// A change without a session, for people.
    pub fn create_change(&self, actor: &Actor, input: NewChange) -> Result<Change> {
        let (actor, input, _) = Self::enter(actor, input)?;
        self.write(|tx| {
            let workspace = input::workspace(&input.workspace)?;
            Ok(changes::propose(tx, &actor, &workspace, None, &input.note, &input.operations)?.change)
        })
    }

    pub fn approve(&self, actor: &Actor, id: &str, fingerprint: &str) -> Result<Change> {
        let (actor, (id, fingerprint), _) = Self::enter(actor, (id.to_string(), fingerprint.to_string()))?;
        self.write(|tx| changes::approve(tx, &actor, &id, &fingerprint))
    }

    pub fn reject(&self, actor: &Actor, id: &str, comment: &str) -> Result<Change> {
        let (actor, (id, comment), _) = Self::enter(actor, (id.to_string(), comment.to_string()))?;
        self.write(|tx| changes::reject(tx, &actor, &id, &comment))
    }

    pub fn undo(&self, actor: &Actor, id: &str, comment: &str) -> Result<Change> {
        let (actor, (id, comment), _) = Self::enter(actor, (id.to_string(), comment.to_string()))?;
        self.write(|tx| changes::undo(tx, &actor, &id, &comment))
    }

    // --- Looking at the memory ----------------------------------------------------------------------------------------

    /// The search for people. It does not count as "shown", and it is not in the log.
    pub fn find(&self, actor: &Actor, query: FindQuery) -> Result<SearchResult> {
        let (actor, query, _) = Self::enter(actor, query)?;
        input::short("q", &query.q, 2000)?;
        self.read_only(|tx| {
            let scope = match query.workspace.as_deref() {
                None => access::scope(&actor, None)?,
                Some(name) => {
                    let name = input::workspace(name)?;
                    workspace::scope(tx, &actor, Some(&name))?;
                    workspace::with_shared(&name)?
                }
            };
            search::search(
                tx,
                &Wanted {
                    text: &query.q,
                    prefix: true,
                    scope: &scope,
                    types: None,
                    include_hidden: query.include_hidden.unwrap_or(false),
                    limit: query.limit.unwrap_or(20).clamp(1, 100),
                },
            )
        })
    }

    pub fn overview(&self, actor: &Actor, workspace: Option<&str>) -> Result<Overview> {
        let (actor, workspace, _) = Self::enter(actor, workspace.map(String::from))?;
        self.read_only(|tx| views::overview(tx, &actor, workspace.as_deref()))
    }

    pub fn graph(&self, actor: &Actor, workspace: Option<&str>) -> Result<Graph> {
        let (actor, workspace, _) = Self::enter(actor, workspace.map(String::from))?;
        self.read_only(|tx| views::graph(tx, &actor, workspace.as_deref()))
    }

    pub fn health(&self, actor: &Actor, workspace: Option<&str>) -> Result<Health> {
        let (actor, workspace, _) = Self::enter(actor, workspace.map(String::from))?;
        let scope = |tx: &Transaction| workspace::scope(tx, &actor, workspace.as_deref());
        let checked = self.read_only(|tx| upkeep::check(tx, &scope(tx)?))?;
        // The texts are compared while other calls use the database.
        Ok(checked.finish())
    }

    pub fn sessions(&self, actor: &Actor, query: SessionQuery) -> Result<List<SessionInfo>> {
        let (actor, query, _) = Self::enter(actor, query)?;
        self.read_only(|tx| feedback::list(tx, &actor, &query))
    }

    pub fn session(&self, actor: &Actor, id: &str) -> Result<SessionDetail> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.read_only(|tx| feedback::detail(tx, &actor, &id))
    }

    pub fn activity(&self, actor: &Actor, query: ActivityQuery) -> Result<List<Activity>> {
        let (actor, query, _) = Self::enter(actor, query)?;
        self.read_only(|tx| views::activity(tx, &actor, &query))
    }

    /// The log rows after `id`, oldest first, at most 500. Also the rows of other processes.
    pub fn activity_since(&self, actor: &Actor, id: i64) -> Result<Vec<Activity>> {
        let (actor, ..) = Self::enter(actor, ())?;
        self.read_only(|tx| views::activity_since(tx, &actor, id))
    }

    /// The id of the newest log row, where live events start. 0 for an empty log.
    pub fn last_activity_id(&self) -> Result<i64> {
        self.read_only(|tx| Ok(tx.query_row("SELECT coalesce(max(id), 0) FROM activity", [], |row| row.get(0))?))
    }

    /// Writes the pages as Markdown files into `dir`.
    pub fn export(&self, actor: &Actor, dir: &Path, workspace: Option<&str>) -> Result<ExportReport> {
        let (actor, workspace, _) = Self::enter(actor, workspace.map(String::from))?;
        self.read_only(|tx| export::export(tx, &actor, dir, workspace.as_deref()))
    }

    // --- Keys ---------------------------------------------------------------------------------------------------------

    pub fn keys(&self, actor: &Actor) -> Result<List<Key>> {
        let (actor, ..) = Self::enter(actor, ())?;
        self.read_only(|tx| keys::list(tx, &actor))
    }

    pub fn create_key(&self, actor: &Actor, input: NewKey) -> Result<CreatedKey> {
        let (actor, input, _) = Self::enter(actor, input)?;
        self.write(|tx| keys::create(tx, &actor, &input))
    }

    pub fn remove_key(&self, actor: &Actor, id: &str) -> Result<()> {
        let (actor, id, _) = Self::enter(actor, id.to_string())?;
        self.write(|tx| keys::remove(tx, &actor, &id))
    }

    /// The actor of a key, also of the owner key. Error `unauthorized` if there is none.
    pub fn actor_for(&self, secret: &str) -> Result<Actor> {
        let (actor, used) = self.read_only(|tx| keys::find(tx, &self.owner_file, secret))?;
        if let Some(id) = used {
            self.touch_key(&id);
        }
        Ok(actor)
    }

    /// Writes when a key was used. It is only information, so it never waits, and it never stops the caller.
    fn touch_key(&self, id: &str) {
        let Ok(conn) = self.conn.try_lock() else { return };
        if store::wait_for_locks(&conn, false).is_ok() {
            let _ = keys::touch(&conn, id);
        }
        let _ = store::wait_for_locks(&conn, true);
    }

    /// The key in `owner.key`, next to the database. It is made if it does not exist.
    pub fn owner_key(&self) -> Result<String> {
        self.write(|_| keys::owner(&self.owner_file))
    }
}
