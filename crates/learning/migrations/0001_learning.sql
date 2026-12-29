CREATE TABLE learning_spaces (
 space TEXT PRIMARY KEY,
 policy TEXT NOT NULL,
 revision INTEGER NOT NULL,
 generation INTEGER NOT NULL DEFAULT 0,
 scheduled INTEGER,
 manual INTEGER NOT NULL DEFAULT 0,
 last_run INTEGER NOT NULL DEFAULT 0,
 last_maintenance INTEGER NOT NULL DEFAULT 0,
 lease TEXT,
 lease_until INTEGER,
 call_day INTEGER NOT NULL DEFAULT 0,
 calls INTEGER NOT NULL DEFAULT 0,
 retries INTEGER NOT NULL DEFAULT 0
);

-- Revisions are immutable. Only the head pointer and a review draft can change.
CREATE TABLE learning_pages (
 id TEXT PRIMARY KEY,
 space TEXT NOT NULL,
 head INTEGER NOT NULL,
 title_key TEXT NOT NULL,
 suggestion TEXT,
 vote INTEGER NOT NULL DEFAULT 0,
 review_due INTEGER NOT NULL DEFAULT 0,
 UNIQUE(space,title_key)
);
CREATE TABLE learning_versions (
 page TEXT NOT NULL REFERENCES learning_pages(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 summary TEXT NOT NULL,
 content TEXT NOT NULL,
 searchable TEXT NOT NULL,
 updated INTEGER NOT NULL,
 PRIMARY KEY(page,revision)
);
CREATE TABLE learning_connections (
 page TEXT NOT NULL REFERENCES learning_pages(id) ON DELETE CASCADE,
 destination TEXT NOT NULL,
 PRIMARY KEY(page,destination)
);
CREATE INDEX learning_connections_target ON learning_connections(destination);
CREATE TABLE learning_tombstones (
 space TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 PRIMARY KEY(space,fingerprint)
);
CREATE TABLE learning_receipts (
 command TEXT PRIMARY KEY,
 fingerprint TEXT NOT NULL,
 receipt TEXT NOT NULL
);

-- Evidence IDs only. No transcript or memory bodies in the queue or metrics.
CREATE TABLE learning_work (
 id INTEGER PRIMARY KEY,
 space TEXT NOT NULL,
 session TEXT NOT NULL,
 thread TEXT NOT NULL,
 turn TEXT NOT NULL,
 followup TEXT,
 skill_due INTEGER,
 sequence INTEGER NOT NULL,
 created INTEGER NOT NULL,
 refs TEXT NOT NULL,
 topics TEXT NOT NULL,
 vote INTEGER NOT NULL DEFAULT 0,
 done INTEGER NOT NULL DEFAULT 0,
 generation INTEGER NOT NULL DEFAULT 0,
 assessment TEXT,
 UNIQUE(space,thread,turn)
);
CREATE INDEX learning_pending ON learning_work(space,done,id);
CREATE INDEX learning_session ON learning_work(session);
CREATE TABLE learning_activity (
 id INTEGER PRIMARY KEY,
 space TEXT NOT NULL,
 activity TEXT NOT NULL
);
CREATE INDEX learning_recent ON learning_activity(space,id);
CREATE TABLE learning_utility (
 space TEXT NOT NULL,
 reference TEXT NOT NULL,
 topic TEXT NOT NULL,
 work INTEGER NOT NULL REFERENCES learning_work(id) ON DELETE CASCADE,
 value INTEGER NOT NULL,
 PRIMARY KEY(space,reference,topic,work)
);
CREATE INDEX learning_utility_work ON learning_utility(work);
