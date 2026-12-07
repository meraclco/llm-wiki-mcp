-- Search v2: English stemming (porter), and the date each page last changed.
-- After you apply it, run a full reindex of every KB: it fills page_date.

ALTER TABLE pages ADD COLUMN page_date TEXT NOT NULL DEFAULT '';

DROP TRIGGER IF EXISTS pages_ai;
DROP TRIGGER IF EXISTS pages_ad;
DROP TRIGGER IF EXISTS pages_au;
DROP TABLE IF EXISTS pages_fts;

CREATE VIRTUAL TABLE pages_fts USING fts5(
  title, summary, tags, body,
  content = 'pages',
  content_rowid = 'id',
  tokenize = 'porter unicode61 remove_diacritics 2'
);

CREATE TRIGGER pages_ai AFTER INSERT ON pages BEGIN
  INSERT INTO pages_fts (rowid, title, summary, tags, body) VALUES (new.id, new.title, new.summary, new.tags, new.body);
END;

CREATE TRIGGER pages_ad AFTER DELETE ON pages BEGIN
  INSERT INTO pages_fts (pages_fts, rowid, title, summary, tags, body) VALUES ('delete', old.id, old.title, old.summary, old.tags, old.body);
END;

CREATE TRIGGER pages_au AFTER UPDATE ON pages BEGIN
  INSERT INTO pages_fts (pages_fts, rowid, title, summary, tags, body) VALUES ('delete', old.id, old.title, old.summary, old.tags, old.body);
  INSERT INTO pages_fts (rowid, title, summary, tags, body) VALUES (new.id, new.title, new.summary, new.tags, new.body);
END;

INSERT INTO pages_fts (pages_fts) VALUES ('rebuild');
