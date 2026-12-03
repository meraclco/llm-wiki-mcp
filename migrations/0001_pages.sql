-- Page index for search, map, project lists and backlinks.
-- One row per markdown page. pages_fts mirrors it through triggers.
CREATE TABLE IF NOT EXISTS pages (
  id INTEGER PRIMARY KEY,
  kb TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kb, path)
);

CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
  title, summary, tags, body,
  content = 'pages',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS pages_ai AFTER INSERT ON pages BEGIN
  INSERT INTO pages_fts (rowid, title, summary, tags, body) VALUES (new.id, new.title, new.summary, new.tags, new.body);
END;

CREATE TRIGGER IF NOT EXISTS pages_ad AFTER DELETE ON pages BEGIN
  INSERT INTO pages_fts (pages_fts, rowid, title, summary, tags, body) VALUES ('delete', old.id, old.title, old.summary, old.tags, old.body);
END;

CREATE TRIGGER IF NOT EXISTS pages_au AFTER UPDATE ON pages BEGIN
  INSERT INTO pages_fts (pages_fts, rowid, title, summary, tags, body) VALUES ('delete', old.id, old.title, old.summary, old.tags, old.body);
  INSERT INTO pages_fts (rowid, title, summary, tags, body) VALUES (new.id, new.title, new.summary, new.tags, new.body);
END;
