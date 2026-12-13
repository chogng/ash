-- Project the identity captured at invocation time, independent of today's model catalog.
DROP TRIGGER thread_usage_append;
DROP VIEW thread_usage_source;
ALTER TABLE thread_usage_events ADD COLUMN provider TEXT;
ALTER TABLE thread_usage_events ADD COLUMN model TEXT;

CREATE VIEW thread_usage_source AS
SELECT events.thread_id, events.sequence,
       coalesce(json_extract(records.record_json, '$.event.record.completedAtUnixMs'),
                json_extract(records.record_json, '$.recordedAt')) AS completed_at_ms,
       coalesce(json_extract(records.record_json, '$.event.record.usage'),
                json_extract(records.record_json, '$.event.usage')) AS usage_json,
       json_extract(records.record_json, '$.event.record.requestedModel.provider') AS provider,
       coalesce(json_extract(records.record_json, '$.event.record.resolvedModel'),
                json_extract(records.record_json, '$.event.record.requestedModel.model')) AS model
FROM thread_events AS events JOIN history_records AS records ON records.digest = events.record_digest
WHERE json_extract(records.record_json, '$.event.type') IN ('modelInvocationRecorded', 'modelUsageRecorded');

UPDATE thread_usage_events AS usage
SET (provider, model) = (
    SELECT source.provider, source.model FROM thread_usage_source AS source
    WHERE source.thread_id = usage.thread_id AND source.sequence = usage.sequence
);

CREATE TRIGGER thread_usage_append AFTER INSERT ON thread_events
BEGIN
    INSERT INTO thread_usage_events SELECT * FROM thread_usage_source
    WHERE thread_id = NEW.thread_id AND sequence = NEW.sequence;
END;
