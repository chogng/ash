-- Background responses have no journal sequence. A fork only inherits conversation history.
CREATE TABLE thread_background_usage (
    thread_id TEXT NOT NULL REFERENCES thread_streams(thread_id) ON DELETE CASCADE,
    completed_at_ms INTEGER NOT NULL,
    purpose_json TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    usage_json TEXT
);
CREATE INDEX thread_background_usage_time ON thread_background_usage(completed_at_ms);
CREATE INDEX thread_background_usage_owner ON thread_background_usage(thread_id);
