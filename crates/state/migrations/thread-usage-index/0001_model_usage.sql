-- Only original journal entries own usage. A fork's history prefix is a reference.
CREATE TABLE thread_usage_events (
    thread_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    completed_at_ms INTEGER NOT NULL,
    usage_json TEXT,
    PRIMARY KEY (thread_id, sequence),
    FOREIGN KEY (thread_id, sequence) REFERENCES thread_events(thread_id, sequence) ON DELETE CASCADE
);
CREATE INDEX thread_usage_time ON thread_usage_events(completed_at_ms);

CREATE VIEW thread_usage_source AS
SELECT events.thread_id, events.sequence,
       coalesce(json_extract(records.record_json, '$.event.record.completedAtUnixMs'),
                json_extract(records.record_json, '$.recordedAt')) AS completed_at_ms,
       coalesce(json_extract(records.record_json, '$.event.record.usage'),
                json_extract(records.record_json, '$.event.usage')) AS usage_json
FROM thread_events AS events JOIN history_records AS records ON records.digest = events.record_digest
WHERE json_extract(records.record_json, '$.event.type') IN ('modelInvocationRecorded', 'modelUsageRecorded');

INSERT INTO thread_usage_events SELECT * FROM thread_usage_source;
CREATE TRIGGER thread_usage_append AFTER INSERT ON thread_events
BEGIN
    INSERT INTO thread_usage_events SELECT * FROM thread_usage_source
    WHERE thread_id = NEW.thread_id AND sequence = NEW.sequence;
END;
