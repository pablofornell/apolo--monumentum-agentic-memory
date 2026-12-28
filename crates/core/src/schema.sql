-- Entries and pages are both an `item`: the same counters, marks, revisions and index serve the two layers.
CREATE TABLE workspace (
  name       TEXT PRIMARY KEY,
  purpose    TEXT NOT NULL,
  lifetimes  TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE item (
  seq           INTEGER PRIMARY KEY,
  id            TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL,
  workspace     TEXT NOT NULL REFERENCES workspace(name),
  type          TEXT NOT NULL,
  name          TEXT,                          -- the topic of an entry, the address of a page
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  status        TEXT,                          -- pages only
  author        TEXT NOT NULL,
  author_kind   TEXT NOT NULL,
  session       TEXT,
  revision      INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  fresh_from    INTEGER NOT NULL,
  expires_at    INTEGER,
  pinned        INTEGER NOT NULL DEFAULT 0,
  protected     INTEGER NOT NULL DEFAULT 0,
  verified_by   TEXT,
  verified_at   INTEGER,
  superseded_by TEXT REFERENCES item(id) DEFERRABLE INITIALLY DEFERRED,
  about         TEXT REFERENCES item(id),
  repeats       INTEGER NOT NULL DEFAULT 0,
  credit        REAL NOT NULL DEFAULT 1,
  doubt         REAL NOT NULL DEFAULT 1,
  used_count       INTEGER NOT NULL DEFAULT 0,
  misleading_count INTEGER NOT NULL DEFAULT 0,
  corrected_count  INTEGER NOT NULL DEFAULT 0,
  skipped       TEXT,                          -- why the entry does not need a page
  blocked       INTEGER NOT NULL DEFAULT 0,    -- after an undo, until a session uses the entry again
  same          TEXT,                          -- entries only: equal for texts that say the same (`similar::key`)
  -- The one definition of "a page in force".
  live INTEGER GENERATED ALWAYS AS (kind = 'page' AND status <> 'deprecated' AND superseded_by IS NULL) VIRTUAL
);
CREATE UNIQUE INDEX item_address ON item(workspace, name) WHERE kind = 'page';
CREATE INDEX item_topic ON item(workspace, name) WHERE kind = 'entry';
CREATE INDEX item_same ON item(workspace, same) WHERE kind = 'entry';
CREATE INDEX item_about ON item(about) WHERE about IS NOT NULL;
CREATE INDEX item_replaced ON item(superseded_by) WHERE superseded_by IS NOT NULL;

-- Entries with the same `hash` probably say something similar (`similar::traces`). The hash also has the workspace in
-- it, so a save never looks at the entries of a different one.
CREATE TABLE trace (
  hash INTEGER NOT NULL,
  seq  INTEGER NOT NULL,                       -- of the item
  PRIMARY KEY (hash, seq)
) WITHOUT ROWID;

-- Each text that an item had, also the present one.
CREATE TABLE revision (
  item          TEXT NOT NULL REFERENCES item(id),
  revision      INTEGER NOT NULL,
  type          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  status        TEXT,
  superseded_by TEXT,
  sources       TEXT NOT NULL DEFAULT '[]',
  author        TEXT NOT NULL,
  author_kind   TEXT NOT NULL,
  change        TEXT,
  at            INTEGER NOT NULL,
  verified_by   TEXT,                          -- the person who checked this text
  verified_at   INTEGER,
  PRIMARY KEY (item, revision)
);

CREATE TABLE source (
  page           TEXT NOT NULL REFERENCES item(id) DEFERRABLE INITIALLY DEFERRED,
  kind           TEXT NOT NULL,
  ref            TEXT NOT NULL,
  entry_revision INTEGER,
  PRIMARY KEY (page, ref)
);
CREATE INDEX source_ref ON source(ref);

-- The target is an address: it can be a page that does not exist yet.
CREATE TABLE link (
  page   TEXT NOT NULL REFERENCES item(id) DEFERRABLE INITIALLY DEFERRED,
  target TEXT NOT NULL,
  kind   TEXT NOT NULL,
  PRIMARY KEY (page, target, kind)
);
CREATE INDEX link_target ON link(target);

CREATE TABLE change (
  seq          INTEGER PRIMARY KEY,
  id           TEXT NOT NULL UNIQUE,
  workspace    TEXT NOT NULL REFERENCES workspace(name),
  author       TEXT NOT NULL,
  author_kind  TEXT NOT NULL,
  session      TEXT,
  note         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  state        TEXT NOT NULL,
  held_because TEXT NOT NULL,
  operations   TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  cited        TEXT NOT NULL,                  -- the revision of each cited entry when the change was written
  diffs        TEXT NOT NULL,
  effects      TEXT NOT NULL DEFAULT '{}',     -- what undo must take back
  decided_by   TEXT,
  decided_at   INTEGER,
  comment      TEXT,
  erased       INTEGER NOT NULL DEFAULT 0      -- a part of it was deleted for ever
);

CREATE TABLE session (
  seq       INTEGER PRIMARY KEY,
  id        TEXT NOT NULL UNIQUE,
  workspace TEXT NOT NULL REFERENCES workspace(name),
  agent     TEXT NOT NULL,
  task      TEXT NOT NULL,
  purpose   TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  summary   TEXT,
  receipt   TEXT
);

CREATE TABLE evidence (
  item    TEXT NOT NULL REFERENCES item(id),
  session TEXT,                                -- NULL: a person made the fact
  fact    TEXT NOT NULL,
  weight  REAL NOT NULL,
  day     TEXT NOT NULL,
  UNIQUE (item, session, day)
);
CREATE INDEX evidence_session ON evidence(session);
CREATE INDEX evidence_day ON evidence(day);

CREATE TABLE activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         INTEGER NOT NULL,
  actor      TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  workspace  TEXT NOT NULL,
  session    TEXT,
  action     TEXT NOT NULL,
  items      TEXT NOT NULL,
  text       TEXT
);
CREATE INDEX activity_session ON activity(session);
CREATE INDEX activity_at ON activity(at);

CREATE TABLE receipt (
  workspace   TEXT NOT NULL,
  author      TEXT NOT NULL,
  request_key TEXT NOT NULL,                   -- the SHA-256 of the key: the key can have a secret in it
  receipt     TEXT NOT NULL,
  text        TEXT,                            -- the SHA-256 of what was saved. NULL: not known (version 2)
  PRIMARY KEY (workspace, author, request_key)
);

CREATE TABLE api_key (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL,
  role         TEXT NOT NULL,
  workspaces   TEXT,
  hash         TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE VIRTUAL TABLE fts USING fts5(
  title, name, body, content='item', content_rowid='seq', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER item_added AFTER INSERT ON item BEGIN
  INSERT INTO fts(rowid, title, name, body) VALUES (new.seq, new.title, new.name, new.body);
END;
CREATE TRIGGER item_deleted AFTER DELETE ON item BEGIN
  INSERT INTO fts(fts, rowid, title, name, body) VALUES ('delete', old.seq, old.title, old.name, old.body);
END;
CREATE TRIGGER item_changed AFTER UPDATE OF title, name, body ON item BEGIN
  INSERT INTO fts(fts, rowid, title, name, body) VALUES ('delete', old.seq, old.title, old.name, old.body);
  INSERT INTO fts(rowid, title, name, body) VALUES (new.seq, new.title, new.name, new.body);
END;
