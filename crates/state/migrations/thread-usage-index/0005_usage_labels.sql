CREATE TABLE profile_usage_labels (
    id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    session_id TEXT UNIQUE,
    created_at_ms INTEGER NOT NULL,
    archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
    deleted_at_ms INTEGER,
    CHECK ((session_id IS NULL) = (deleted_at_ms IS NOT NULL))
);

CREATE TABLE profile_model_usage (
    completed_at_ms INTEGER NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('workspace', 'profile')),
    purpose_json TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    usage_json TEXT,
    label_id TEXT REFERENCES profile_usage_labels(id),
    invocation_id TEXT,
    reference_cost_json TEXT
);
CREATE INDEX profile_model_usage_time ON profile_model_usage(completed_at_ms);
CREATE UNIQUE INDEX profile_usage_invocation ON profile_model_usage(invocation_id);
CREATE INDEX profile_usage_label ON profile_model_usage(label_id);

-- Existing sessions need a label for their next call, including background work.
INSERT INTO profile_usage_labels(session_id, created_at_ms, archived)
SELECT session_id, coalesce(
           (SELECT json_extract(t.value, '$.createdAtUnixMs')
            FROM json_each(record_json, '$.threads') AS t
            WHERE json_extract(t.value, '$.threadId') = session_id LIMIT 1),
           json_extract(record_json, '$.threads[0].createdAtUnixMs'), 0),
       coalesce(json_extract(record_json, '$.status') = 'archived', 0)
FROM session_catalog WHERE json_valid(record_json);
