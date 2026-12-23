-- Keep only the original visibility and model usage. No retained conversation identifiers.
CREATE TABLE profile_model_usage (
    completed_at_ms INTEGER NOT NULL,
    access TEXT NOT NULL CHECK (access IN ('workspace', 'profile')),
    purpose_json TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    usage_json TEXT
);

-- The first event owns access even when a legacy catalog has not been rebuilt yet.
-- Missing or unrecognized access stays private to the Profile.
INSERT INTO profile_model_usage (completed_at_ms, access, purpose_json, provider, model, usage_json)
SELECT calls.completed_at_ms,
       CASE WHEN json_extract(created.record_json, '$.event.access') = 'workspace'
            THEN 'workspace' ELSE 'profile' END,
       calls.purpose_json, calls.provider, calls.model, calls.usage_json
FROM (
    SELECT thread_id, completed_at_ms, '"conversation"' AS purpose_json, provider, model, usage_json
    FROM thread_usage_events
    UNION ALL
    SELECT thread_id, completed_at_ms, purpose_json, provider, model, usage_json
    FROM thread_background_usage
) AS calls
LEFT JOIN thread_events AS first ON first.thread_id = calls.thread_id AND first.sequence = 1
LEFT JOIN history_records AS created ON created.digest = first.record_digest;

CREATE INDEX profile_model_usage_time ON profile_model_usage(completed_at_ms);

DROP TRIGGER thread_usage_append;
DROP VIEW thread_usage_source;
DROP TABLE thread_usage_events;
DROP TABLE thread_background_usage;
