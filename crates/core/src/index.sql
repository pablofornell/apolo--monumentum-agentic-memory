-- The index of the search. `placed` puts a mark of the workspace before each word, so a search reads only the words of its
-- own workspaces, and a word is as rare as it is there. The table `item` has the plain text, which `snippet` shows.
CREATE VIRTUAL TABLE fts USING fts5(
  title, name, body, content='item', content_rowid='seq', tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER item_added AFTER INSERT ON item BEGIN
  INSERT INTO fts(rowid, title, name, body)
  VALUES (new.seq, placed(new.workspace, new.title), placed(new.workspace, new.name), placed(new.workspace, new.body));
END;
CREATE TRIGGER item_deleted AFTER DELETE ON item BEGIN
  INSERT INTO fts(fts, rowid, title, name, body)
  VALUES ('delete', old.seq, placed(old.workspace, old.title), placed(old.workspace, old.name),
          placed(old.workspace, old.body));
END;
CREATE TRIGGER item_changed AFTER UPDATE OF title, name, body ON item BEGIN
  INSERT INTO fts(fts, rowid, title, name, body)
  VALUES ('delete', old.seq, placed(old.workspace, old.title), placed(old.workspace, old.name),
          placed(old.workspace, old.body));
  INSERT INTO fts(rowid, title, name, body)
  VALUES (new.seq, placed(new.workspace, new.title), placed(new.workspace, new.name), placed(new.workspace, new.body));
END;
