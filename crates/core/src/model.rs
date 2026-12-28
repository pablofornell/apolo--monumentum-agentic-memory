//! The data of the contract, sections 3, 6 and 7, with its exact JSON shapes.

use rusqlite::types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef};
use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// An enum with one text for each value, the same in JSON and in the database.
macro_rules! text_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $value:ident = $text:literal,)+ }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema)]
        pub enum $name { $($(#[$vmeta])* #[serde(rename = $text)] $value,)+ }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$value => $text,)+ }
            }

            pub fn parse(text: &str) -> Option<Self> {
                match text { $($text => Some(Self::$value),)+ _ => None }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl ToSql for $name {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
                Ok(self.as_str().into())
            }
        }

        impl FromSql for $name {
            fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
                Self::parse(value.as_str()?).ok_or(FromSqlError::InvalidType)
            }
        }
    };
}

// --- Actors ---------------------------------------------------------------------------------------------------------

text_enum! { ActorKind { Person = "person", Agent = "agent", } }

text_enum! {
    /// Each role can do all that the role before it can do.
    Role { Reader = "reader", Contributor = "contributor", Curator = "curator", }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Actor {
    pub name: String,
    pub kind: ActorKind,
    pub role: Role,
    /// `None` is all workspaces.
    pub workspaces: Option<Vec<String>>,
}

impl Actor {
    pub const OWNER: &'static str = "owner";

    /// The person with the owner key: curator, all workspaces.
    pub fn owner() -> Self {
        Self { name: Self::OWNER.into(), kind: ActorKind::Person, role: Role::Curator, workspaces: None }
    }

    /// MCP is a channel for agents: use this for each actor that comes through it.
    pub fn as_agent(self) -> Self {
        Self { kind: ActorKind::Agent, ..self }
    }
}

// --- Kinds of things --------------------------------------------------------------------------------------------------

text_enum! {
    /// What kind of claim an entry is. It decides how fast the entry fades.
    EntryType {
        /// Something that was done. Fades in days.
        Step = "step",
        /// Something that was tried and failed, and why.
        Attempt = "attempt",
        /// What a session did. `memory_close` makes it.
        Summary = "summary",
        /// Something good to know.
        Note = "note",
        /// Something learned that will help the next time.
        Lesson = "lesson",
        /// A choice and its reason. Does not fade.
        Decision = "decision",
        /// Something that is true about the project or the world. Does not fade.
        Fact = "fact",
        /// How a person wants things to be. Does not fade.
        Preference = "preference",
        /// Only a person can make a correction.
        Correction = "correction",
    }
}

impl EntryType {
    /// (half-life in days, lifetime in days, confidence). The reference values of the contract, section 4.
    pub(crate) fn clock(self) -> (Option<i64>, Option<i64>, f64) {
        match self {
            Self::Step => (Some(7), Some(7), 0.5),
            Self::Attempt => (Some(30), Some(60), 0.7),
            Self::Summary => (Some(14), Some(30), 0.7),
            Self::Note => (Some(30), Some(30), 0.8),
            Self::Lesson => (Some(90), Some(60), 1.0),
            Self::Decision | Self::Fact | Self::Preference | Self::Correction => (None, None, 1.0),
        }
    }
}

text_enum! { ItemKind { Entry = "entry", Page = "page", } }
text_enum! { PageStatus { Draft = "draft", Stable = "stable", Deprecated = "deprecated", } }
text_enum! {
    ItemState { InForce = "in_force", Expired = "expired", Superseded = "superseded", Retired = "retired", }
}
text_enum! {
    /// A link that a change can make. The links of the kind `mentions` come from the body of the page.
    LinkKind {
        DependsOn = "depends_on",
        PartOf = "part_of",
        Supersedes = "supersedes",
        Contradicts = "contradicts",
        Related = "related",
    }
}
text_enum! {
    ChangeState { Applied = "applied", Held = "held", Rejected = "rejected", Undone = "undone", }
}
text_enum! {
    /// `work` is normal work. `maintenance` is upkeep: it does not count as use of the memory.
    Purpose { Work = "work", Maintenance = "maintenance", }
}
text_enum! {
    /// `compile` turns waiting entries into pages. `sleep` tidies what is already stored.
    UpkeepMode { Compile = "compile", Sleep = "sleep", }
}
text_enum! {
    FactKind {
        Used = "used",
        Unused = "unused",
        Misleading = "misleading",
        Corrected = "corrected",
        Undone = "undone",
    }
}
text_enum! {
    ActionKind {
        Open = "open",
        Close = "close",
        Search = "search",
        Read = "read",
        Context = "context",
        Save = "save",
        Revise = "revise",
        Repeat = "repeat",
        Change = "change",
        Hold = "hold",
        Approve = "approve",
        Reject = "reject",
        Undo = "undo",
        Correct = "correct",
        Mark = "mark",
        Delete = "delete",
    }
}

// --- Data -------------------------------------------------------------------------------------------------------------

/// A list with the number of all rows that match, also those that are not in `items`.
#[derive(Clone, Debug, Serialize)]
pub struct List<T> {
    pub items: Vec<T>,
    pub total: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Workspace {
    pub name: String,
    pub purpose: String,
    /// Days for each type that has its own lifetime here. `None` is "never expires".
    pub lifetimes: BTreeMap<EntryType, Option<i64>>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceInfo {
    #[serde(flatten)]
    pub workspace: Workspace,
    pub entries: i64,
    pub pages: i64,
    pub waiting: i64,
    pub held: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub id: String,
    pub workspace: String,
    pub r#type: EntryType,
    pub topic: Option<String>,
    pub title: String,
    pub content: String,
    pub author: String,
    pub author_kind: ActorKind,
    pub session: Option<String>,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub fresh_from: i64,
    pub expires_at: Option<i64>,
    pub pinned: bool,
    pub verified_by: Option<String>,
    pub verified_at: Option<i64>,
    pub superseded_by: Option<String>,
    pub about: Option<String>,
    pub repeats: i64,
    #[serde(rename = "for")]
    pub credit: f64,
    #[serde(rename = "against")]
    pub doubt: f64,
    pub used_count: i64,
    pub misleading_count: i64,
    pub corrected_count: i64,
    // Calculated on read.
    pub age_days: f64,
    pub decay: f64,
    pub usefulness: f64,
    pub expires_on: Option<i64>,
    pub expired: bool,
    pub superseded: bool,
    pub in_force: bool,
    pub cited: bool,
    pub candidate: bool,
    pub waiting: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Page {
    pub id: String,
    pub workspace: String,
    pub address: String,
    pub r#type: String,
    pub title: String,
    /// Absent in lists.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    pub status: PageStatus,
    pub revision: i64,
    pub protected: bool,
    pub pinned: bool,
    pub verified_by: Option<String>,
    pub verified_at: Option<i64>,
    pub superseded_by: Option<String>,
    pub author: String,
    pub author_kind: ActorKind,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(rename = "for")]
    pub credit: f64,
    #[serde(rename = "against")]
    pub doubt: f64,
    pub used_count: i64,
    pub misleading_count: i64,
    pub corrected_count: i64,
    // Calculated on read.
    pub usefulness: f64,
    pub in_force: bool,
    /// A person corrected a source, and the page does not know it.
    pub outdated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    /// `entry` or `url`.
    pub kind: String,
    pub r#ref: String,
    pub entry_revision: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Change {
    pub id: String,
    pub workspace: String,
    pub author: String,
    pub author_kind: ActorKind,
    pub session: Option<String>,
    pub note: String,
    pub created_at: i64,
    pub state: ChangeState,
    pub held_because: Vec<String>,
    pub operations: Vec<Operation>,
    pub fingerprint: String,
    pub decided_by: Option<String>,
    pub decided_at: Option<i64>,
    pub comment: Option<String>,
    /// A part of it was deleted for ever.
    pub erased: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Session {
    pub id: String,
    pub workspace: String,
    pub agent: String,
    pub task: String,
    pub purpose: Purpose,
    pub opened_at: i64,
    pub closed_at: Option<i64>,
    pub summary: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Evidence {
    pub item: String,
    /// `None` when a person made the fact, not a session.
    pub session: Option<String>,
    pub fact: FactKind,
    pub weight: f64,
    pub day: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Activity {
    pub id: i64,
    pub at: i64,
    pub actor: String,
    pub actor_kind: ActorKind,
    pub workspace: String,
    pub session: Option<String>,
    pub action: ActionKind,
    pub items: Vec<String>,
    pub text: Option<String>,
}

// --- Answers for people -----------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
pub struct EntryDetail {
    #[serde(flatten)]
    pub entry: Entry,
    pub revisions: Vec<EntryRevision>,
    pub cited_by: Vec<PageRef>,
    pub corrections: Vec<Entry>,
    pub evidence: Vec<Evidence>,
}

#[derive(Clone, Debug, Serialize)]
pub struct EntryRevision {
    pub revision: i64,
    pub title: String,
    pub content: String,
    pub author: String,
    pub at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct PageRef {
    pub id: String,
    pub address: String,
    pub title: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct PageDetail {
    #[serde(flatten)]
    pub page: Page,
    pub sources: Vec<SourceInfo>,
    pub links_out: Vec<LinkInfo>,
    pub links_in: Vec<LinkInfo>,
    pub corrections: Vec<Entry>,
    /// The corrections that make the page outdated.
    pub source_corrections: Vec<Entry>,
    pub revisions: Vec<PageRevisionInfo>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SourceInfo {
    pub kind: String,
    pub r#ref: String,
    pub title: Option<String>,
    pub entry_revision: Option<i64>,
    pub current_revision: Option<i64>,
    /// `ok`, `revised`, `superseded`, `expired`, `corrected` or `deleted`.
    pub state: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct LinkInfo {
    pub kind: String,
    /// `None` when no page has this address.
    pub id: Option<String>,
    pub address: String,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PageRevisionInfo {
    pub revision: i64,
    pub title: String,
    pub author: String,
    pub author_kind: ActorKind,
    pub change: Option<String>,
    pub at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct PageRevision {
    pub revision: i64,
    pub title: String,
    pub r#type: String,
    pub status: PageStatus,
    pub body: String,
    pub sources: Vec<Source>,
    pub author: String,
    pub at: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ChangeDetail {
    #[serde(flatten)]
    pub change: Change,
    pub diffs: Vec<Diff>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Diff {
    /// The address of a page. For `supersede`: the id of the entry that is replaced, with its text and the new one.
    pub address: String,
    pub before: Option<DiffSide>,
    pub after: Option<DiffSide>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffSide {
    pub title: String,
    pub body: String,
    pub status: PageStatus,
}

#[derive(Clone, Debug, Serialize)]
pub struct SessionInfo {
    #[serde(flatten)]
    pub session: Session,
    pub saved: i64,
    pub used: i64,
    pub misleading: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct SessionDetail {
    #[serde(flatten)]
    pub session: Session,
    pub activity: Vec<Activity>,
    pub evidence: Vec<Evidence>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Overview {
    pub counts: Counts,
    pub by_type: BTreeMap<EntryType, i64>,
    pub days: Vec<Day>,
    pub activity: Vec<Activity>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Counts {
    pub entries: i64,
    pub in_force: i64,
    pub expired: i64,
    pub superseded: i64,
    pub pages: i64,
    pub corrections: i64,
    pub waiting: i64,
    pub held: i64,
    pub candidates: i64,
    pub sessions_open: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Day {
    pub day: String,
    pub saved: i64,
    pub used: i64,
    pub shown: i64,
    pub changed: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Node {
    pub id: String,
    pub kind: ItemKind,
    pub workspace: String,
    pub r#type: String,
    pub title: String,
    pub address: Option<String>,
    pub state: ItemState,
    pub weight: f64,
    pub fresh_from: i64,
    pub created_at: i64,
    pub pinned: bool,
    pub protected: bool,
    pub candidate: bool,
    pub waiting: bool,
    pub cited: bool,
    pub expires_on: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub hidden: Hidden,
    pub hint: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Hit {
    pub kind: ItemKind,
    pub id: String,
    pub workspace: String,
    pub r#type: String,
    pub address: Option<String>,
    pub title: String,
    /// Plain text. The matched words are between `\u{2}` and `\u{3}`.
    pub snippet: String,
    pub score: f64,
    pub factors: Factors,
    pub state: ItemState,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Factors {
    pub relevance: f64,
    pub decay: f64,
    pub confidence: f64,
    pub usefulness: f64,
    pub pinned: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Hidden {
    pub expired: i64,
    pub superseded: i64,
    pub retired: i64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Health {
    pub duplicates: Vec<Finding>,
    pub broken_links: Vec<Finding>,
    pub orphan_pages: Vec<Finding>,
    pub stale_sources: Vec<Finding>,
    pub contradictions: Vec<Finding>,
    pub candidates: Vec<Finding>,
    pub waiting: Vec<Finding>,
    pub drafts: Vec<Finding>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Finding {
    pub ids: Vec<String>,
    pub title: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Key {
    pub id: String,
    pub name: String,
    pub kind: ActorKind,
    pub role: Role,
    pub workspaces: Option<Vec<String>>,
    pub created_at: i64,
    pub last_used_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CreatedKey {
    #[serde(flatten)]
    pub key: Key,
    /// Shown one time. Only its SHA-256 is stored.
    pub secret: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ExportReport {
    pub workspaces: Vec<String>,
    pub pages: usize,
}

// --- Receipts for agents ----------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize)]
pub struct Opened {
    pub session: String,
    pub workspace: String,
    /// The workspace did not exist and was made now.
    pub created: bool,
    /// The text for the model. It starts with the session id.
    pub context: String,
}

text_enum! {
    Outcome { Created = "created", Revised = "revised", Repeated = "repeated", Retried = "retried", }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SaveReceipt {
    pub id: String,
    pub outcome: Outcome,
    pub revision: i64,
    /// How many secrets were removed.
    pub redacted: usize,
    pub similar: Vec<Similar>,
    /// What the caller must know about this save.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Similar {
    pub id: String,
    pub title: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ChangeReceipt {
    pub id: String,
    pub state: ChangeState,
    pub held_because: Vec<String>,
    /// The new revision of each page, by address. Empty when the change is held.
    pub revisions: BTreeMap<String, i64>,
    pub redacted: usize,
    /// The pages of the change that are still marked, and how to end it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloseReceipt {
    pub session: String,
    /// The entry with the summary. `None` for a reader, who cannot save.
    pub summary: Option<String>,
    /// Facts that were counted.
    pub used: usize,
    pub unused: usize,
    pub misleading: usize,
    /// Named items that do not count: maintenance, or written by this session.
    pub not_counted: usize,
    pub redacted: usize,
    /// Why something did not count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

// --- Inputs of the MCP tools ------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct OpenInput {
    /// The project or area of the work, for example the name of the repository. It is made if it does not exist.
    pub workspace: String,
    /// What you will do, in one or two sentences. The context is selected for it.
    #[serde(default)]
    pub task: Option<String>,
    /// `work` (default), or `maintenance` for compile and sleep: then nothing counts as use.
    #[serde(default)]
    pub purpose: Option<Purpose>,
    /// The maximum size of the context in characters: 2000 to 60000, default 12000.
    #[serde(default)]
    pub budget: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchInput {
    /// The session id from `memory_open`.
    pub session: String,
    /// Words to look for. It is plain text, there is no search syntax.
    pub query: String,
    /// A different workspace. Without it: the workspace of the session. `shared` is always included.
    #[serde(default)]
    pub workspace: Option<String>,
    /// Only these types, for example `decision`, `lesson`, or `page` for all pages.
    #[serde(default)]
    pub types: Option<Vec<String>>,
    /// Also show expired, replaced and retired items.
    #[serde(default)]
    pub include_hidden: Option<bool>,
    /// The number of results: default 10, maximum 50.
    #[serde(default)]
    pub limit: Option<usize>,
    /// Also show the factors of each score: relevance, decay, confidence, usefulness and pinned. Default `false`.
    #[serde(default)]
    pub explain: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReadInput {
    /// The session id from `memory_open`.
    pub session: String,
    /// Ids (`e_…`, `p_…`) or page addresses (`build/cargo-limits`). Maximum 20. `@` and a number at the end gives the
    /// text of an older revision: `e_…@1`.
    pub items: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveInput {
    /// The session id from `memory_open`.
    pub session: String,
    /// What kind of claim this is. It decides how fast the entry fades.
    pub r#type: EntryType,
    /// One line that says the main point.
    pub title: String,
    /// The facts, with the reasons. Never put secrets here.
    pub content: String,
    /// A stable name for the subject, for example `ci cache`. A save with the same topic makes a new revision.
    #[serde(default)]
    pub topic: Option<String>,
    /// Any text that is unique for this save. A repeated call with it returns the first receipt.
    #[serde(default)]
    pub request_key: Option<String>,
    /// Save in the workspace `shared`, for knowledge that applies to all projects.
    #[serde(default)]
    pub shared: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpkeepInput {
    /// The session id from `memory_open`. Use a session with the purpose `maintenance`.
    pub session: String,
    pub mode: UpkeepMode,
    /// The maximum number of items for each part of the work: default 20, maximum 100. With `brief`: default 200,
    /// maximum 500.
    #[serde(default)]
    pub limit: Option<usize>,
    /// Only for `compile`: the ids and the titles of the waiting entries, grouped by subject, without their texts.
    /// Start with it when many entries wait.
    #[serde(default)]
    pub brief: Option<bool>,
    /// Only for `compile`: only the waiting entries of this subject, as `brief` names it.
    #[serde(default)]
    pub subject: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ChangeInput {
    /// The session id from `memory_open`.
    pub session: String,
    /// What you change and why, for the person who reads the log.
    pub note: String,
    /// They apply as a whole or not at all.
    pub operations: Vec<Operation>,
}

/// One step of a change. A page has one new revision for each change, also with more than one operation on it.
#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    /// Make a page.
    CreatePage {
        /// A path such as `build/cargo-limits`: small letters, digits and `-`, with `/` between the parts.
        address: String,
        /// `concept`, `guide`, `reference`, `decision`, `project`, `incident`, or a different word.
        r#type: String,
        title: String,
        /// Markdown. `[[address]]` and `[[address|text]]` are links to pages.
        body: String,
        /// Default `stable`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<PageStatus>,
        /// The ids of the entries (`e_…`) or the URLs that this page comes from. An agent must give at least one.
        #[serde(default)]
        sources: Vec<String>,
    },
    /// Change a page. A field that is absent stays the same.
    UpdatePage {
        address: String,
        /// The revision that you read. If the page changed since, you get the present text to do the work again.
        base_revision: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// The full new body, not a part of it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        body: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        r#type: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        status: Option<PageStatus>,
        /// Add an entry again to record that the page now agrees with its present revision.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        add_sources: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remove_sources: Option<Vec<String>>,
    },
    /// Take a page out of use. Its history stays.
    RetirePage {
        address: String,
        base_revision: i64,
        /// The address of the page that replaces it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replaced_by: Option<String>,
    },
    /// Connect two pages by their addresses.
    Link { from: String, to: String, kind: LinkKind },
    /// Remove a connection.
    Unlink { from: String, to: String, kind: LinkKind },
    /// Say that one entry replaces another one.
    Supersede {
        /// The id of the old entry.
        entry: String,
        /// The id of the entry that replaces it.
        by: String,
    },
    /// Take entries out of the compile queue, because they do not need a page.
    Skip {
        /// The ids of the entries. Maximum 500.
        #[serde(alias = "entry", deserialize_with = "one_or_many")]
        entries: Vec<String>,
        reason: String,
    },
}

/// Version 0.1 had one id here, and its changes are still in the database.
fn one_or_many<'de, D: Deserializer<'de>>(input: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged, expecting = "expected the id of an entry, or an array of ids")]
    enum Ids {
        One(String),
        Many(Vec<String>),
    }
    Ok(match Ids::deserialize(input)? {
        Ids::One(id) => vec![id],
        Ids::Many(ids) => ids,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CloseInput {
    /// The session id from `memory_open`.
    pub session: String,
    /// What was done, what was decided and what is open. It becomes an entry of the type `summary`.
    pub summary: String,
    /// The ids or addresses of the items that helped.
    #[serde(default)]
    pub used: Option<Vec<String>>,
    /// The items that were wrong or sent you in a wrong direction.
    #[serde(default)]
    pub misleading: Option<Vec<Misled>>,
}

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Misled {
    /// The id or the address.
    pub item: String,
    /// What was wrong.
    pub why: String,
}

// --- Inputs of the HTTP API -------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewWorkspace {
    pub name: String,
    #[serde(default)]
    pub purpose: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct WorkspacePatch {
    #[serde(default)]
    pub purpose: Option<String>,
    /// For each type: days, `null` (never), or `"default"` (no own lifetime).
    #[serde(default)]
    pub lifetimes: Option<BTreeMap<String, Value>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewEntry {
    pub workspace: String,
    pub r#type: EntryType,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub about: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub request_key: Option<String>,
}

/// Keeps "absent" and `null` apart: `None` is absent, `Some(None)` is `null`.
fn present<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Option<i64>>, D::Error> {
    Option::deserialize(input).map(Some)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EntryPatch {
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub verified: Option<bool>,
    /// `Some(None)` removes the date.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<Option<i64>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PagePatch {
    #[serde(default)]
    pub protected: Option<bool>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub verified: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewChange {
    pub workspace: String,
    pub note: String,
    pub operations: Vec<Operation>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewKey {
    pub name: String,
    pub kind: ActorKind,
    pub role: Role,
    #[serde(default)]
    pub workspaces: Option<Vec<String>>,
}

text_enum! {
    EntryFilter {
        InForce = "in_force",
        Expired = "expired",
        Superseded = "superseded",
        Waiting = "waiting",
        Candidate = "candidate",
        All = "all",
    }
}
text_enum! { EntrySort { Recent = "recent", Useful = "useful", Expiring = "expiring", } }

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EntryQuery {
    pub workspace: Option<String>,
    pub r#type: Option<EntryType>,
    pub state: Option<EntryFilter>,
    pub sort: Option<EntrySort>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PageQuery {
    pub workspace: Option<String>,
    pub status: Option<PageStatus>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ChangeQuery {
    pub workspace: Option<String>,
    pub state: Option<ChangeState>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SessionQuery {
    pub workspace: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ActivityQuery {
    pub workspace: Option<String>,
    /// Only rows with a smaller id.
    pub before: Option<i64>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct FindQuery {
    #[serde(default)]
    pub q: String,
    pub workspace: Option<String>,
    pub include_hidden: Option<bool>,
    pub limit: Option<usize>,
}
