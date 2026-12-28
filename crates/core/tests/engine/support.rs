use monumentum_core::model::*;
use monumentum_core::{Code, Engine, ManualClock, Result};
use std::path::PathBuf;
use std::sync::Arc;
use tempfile::TempDir;

/// 2026-01-01 12:00 UTC.
pub const START: i64 = 1_767_268_800_000;

pub struct Memory {
    pub engine: Engine,
    pub clock: Arc<ManualClock>,
    pub dir: TempDir,
}

pub fn actor(name: &str, kind: ActorKind, role: Role, workspaces: Option<&[&str]>) -> Actor {
    let workspaces = workspaces.map(|names| names.iter().map(|name| name.to_string()).collect());
    Actor { name: name.into(), kind, role, workspaces }
}

pub fn agent(name: &str) -> Actor {
    actor(name, ActorKind::Agent, Role::Curator, None)
}

pub fn person() -> Actor {
    Actor::owner()
}

pub fn memory() -> Memory {
    let dir = TempDir::new().unwrap();
    let clock = Arc::new(ManualClock::new(START));
    let engine = Engine::open(dir.path().join("memory.db"), clock.clone()).unwrap();
    Memory { engine, clock, dir }
}

/// An input from its JSON, as the server gets it.
pub fn input<T: serde::de::DeserializeOwned>(json: serde_json::Value) -> T {
    serde_json::from_value(json).unwrap()
}

#[track_caller]
pub fn fails<T: std::fmt::Debug>(result: Result<T>, code: Code) -> monumentum_core::Error {
    let error = result.unwrap_err();
    assert_eq!(error.code, code, "{error}");
    assert!(!error.hint.is_empty());
    error
}

impl Memory {
    pub fn path(&self) -> PathBuf {
        self.dir.path().join("memory.db")
    }

    /// Puts entries into the file without the engine, because thousands of saves take most of the time of a test.
    pub fn fill(
        &self,
        workspace: &str,
        texts: impl IntoIterator<Item = (&'static str, String, String)>,
    ) -> Vec<String> {
        let mut conn = rusqlite::Connection::open(self.path()).unwrap();
        monumentum_core::add_index_functions(&conn).unwrap();
        let tx = conn.transaction().unwrap();
        let mut ids = Vec::new();
        for (i, (kind, title, content)) in texts.into_iter().enumerate() {
            let id = format!("e_fill{i:06}");
            tx.prepare_cached(
                "INSERT INTO item(id, kind, workspace, type, title, body, author, author_kind, created_at, updated_at, fresh_from)
                 VALUES (?1, 'entry', ?2, ?3, ?4, ?5, 'ada', 'agent', ?6, ?6, ?6)",
            )
            .unwrap()
            .execute((&id, workspace, kind, &title, &content, START))
            .unwrap();
            tx.prepare_cached(
                "INSERT INTO revision(item, revision, type, title, body, author, author_kind, at)
                 SELECT id, revision, type, title, body, author, author_kind, updated_at FROM item WHERE id = ?",
            )
            .unwrap()
            .execute([&id])
            .unwrap();
            ids.push(id);
        }
        tx.commit().unwrap();
        ids
    }

    /// Closes the memory, makes its file one of schema version 3, and opens it again.
    pub fn reopened_from_version_3(self, more: &str) -> Self {
        let Memory { engine, clock, dir } = self;
        drop(engine);
        let path = dir.path().join("memory.db");
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch(&format!(
                "DROP TRIGGER item_added; DROP TRIGGER item_deleted; DROP TRIGGER item_changed; DROP TABLE fts;
                 DROP INDEX item_target; ALTER TABLE item DROP COLUMN target; ALTER TABLE item DROP COLUMN about_gone;
                 CREATE VIRTUAL TABLE fts USING fts5(
                   title, name, body, content='item', content_rowid='seq', tokenize='unicode61 remove_diacritics 2');
                 INSERT INTO fts(rowid, title, name, body) SELECT seq, title, name, body FROM item;
                 CREATE TRIGGER item_added AFTER INSERT ON item BEGIN
                   INSERT INTO fts(rowid, title, name, body) VALUES (new.seq, new.title, new.name, new.body);
                 END;
                 CREATE TRIGGER item_deleted AFTER DELETE ON item BEGIN
                   INSERT INTO fts(fts, rowid, title, name, body)
                   VALUES ('delete', old.seq, old.title, old.name, old.body);
                 END;
                 PRAGMA user_version = 3; {more}"
            ))
            .unwrap();
        Memory { engine: Engine::open(path, clock.clone()).unwrap(), clock, dir }
    }

    /// The same for schema version 2.
    pub fn reopened_from_version_2(self, more: &str) -> Self {
        self.reopened_from_version_3(&format!(
            "DROP INDEX item_replaced; DROP TABLE trace; DROP TRIGGER item_deleted;
             ALTER TABLE change DROP COLUMN erased; ALTER TABLE receipt DROP COLUMN text;
             PRAGMA user_version = 2; {more}"
        ))
    }

    /// The files of the memory that have this text in them.
    pub fn files_with(&self, text: &str) -> Vec<String> {
        let has = |path: &PathBuf| {
            std::fs::read(path).unwrap().windows(text.len()).any(|part| part.eq_ignore_ascii_case(text.as_bytes()))
        };
        let files = std::fs::read_dir(self.dir.path()).unwrap().map(|file| file.unwrap().path());
        files.filter(has).map(|path| path.file_name().unwrap().to_string_lossy().into_owned()).collect()
    }

    pub fn fingerprint(&self, change: &str) -> String {
        self.engine.change_detail(&person(), change).unwrap().change.fingerprint
    }

    pub fn open_as(&self, actor: &Actor, workspace: &str) -> String {
        self.engine.open_session(actor, input(serde_json::json!({ "workspace": workspace }))).unwrap().session
    }

    pub fn open(&self, workspace: &str) -> String {
        self.open_as(&agent("ada"), workspace)
    }

    pub fn context(&self, workspace: &str) -> String {
        self.engine.open_session(&agent("ada"), input(serde_json::json!({ "workspace": workspace }))).unwrap().context
    }

    pub fn read(&self, session: &str, items: &[&str]) -> Result<String> {
        self.engine.read(&agent("ada"), input(serde_json::json!({ "session": session, "items": items })))
    }

    pub fn save(&self, session: &str, kind: &str, title: &str, content: &str) -> String {
        self.save_topic(session, kind, title, content, None).unwrap().id
    }

    pub fn save_topic(
        &self,
        session: &str,
        kind: &str,
        title: &str,
        content: &str,
        topic: Option<&str>,
    ) -> Result<SaveReceipt> {
        let save = serde_json::json!({
            "session": session, "type": kind, "title": title, "content": content, "topic": topic,
        });
        self.engine.save(&agent("ada"), input(save))
    }

    pub fn close(&self, session: &str, used: &[&str], misleading: &[&str]) -> CloseReceipt {
        let misleading: Vec<_> =
            misleading.iter().map(|item| serde_json::json!({ "item": item, "why": "it was wrong" })).collect();
        let summary = format!("Finished the session {session}.");
        let close =
            serde_json::json!({ "session": session, "summary": summary, "used": used, "misleading": misleading });
        self.engine.close_session(&agent("ada"), input(close)).unwrap()
    }

    /// Reports an item as used in a new session.
    pub fn use_in_new_session(&self, workspace: &str, item: &str) {
        let session = self.open(workspace);
        assert_eq!(self.close(&session, &[item], &[]).used, 1);
    }

    pub fn change(&self, session: &str, operations: serde_json::Value) -> Result<ChangeReceipt> {
        let change = serde_json::json!({ "session": session, "note": "test change", "operations": operations });
        self.engine.change(&agent("ada"), input(change))
    }

    /// Makes a page from an entry and gives the id of the page.
    pub fn page(&self, session: &str, address: &str, body: &str, source: &str) -> String {
        let receipt = self
            .change(
                session,
                serde_json::json!([{ "op": "create_page", "address": address, "type": "guide",
                                     "title": format!("Page {address}"), "body": body, "sources": [source] }]),
            )
            .unwrap();
        assert_eq!(receipt.state, ChangeState::Applied);
        self.page_id(address)
    }

    pub fn page_id(&self, address: &str) -> String {
        let pages = self.engine.pages(&person(), PageQuery::default()).unwrap().items;
        pages.into_iter().find(|page| page.address == address).unwrap().id
    }

    pub fn entry(&self, id: &str) -> Entry {
        self.engine.entry(&person(), id).unwrap().entry
    }

    pub fn page_now(&self, id: &str) -> Page {
        self.engine.page(&person(), id).unwrap().page
    }

    pub fn correct(&self, workspace: &str, text: &str, about: Option<&str>) -> String {
        let correction = serde_json::json!({
            "workspace": workspace, "type": "correction", "title": text, "content": text, "about": about,
        });
        self.engine.create_entry(&person(), input(correction)).unwrap().id
    }

    pub fn find(&self, query: &str, include_hidden: bool) -> SearchResult {
        let query = FindQuery { q: query.into(), include_hidden: Some(include_hidden), ..Default::default() };
        self.engine.find(&person(), query).unwrap()
    }

    pub fn found(&self, query: &str) -> Vec<String> {
        self.find(query, false).hits.into_iter().map(|hit| hit.id).collect()
    }
}
