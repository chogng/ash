ALTER TABLE session_catalog ADD COLUMN status_changed_at_unix_ms INTEGER
    GENERATED ALWAYS AS (
        CASE WHEN json_valid(record_json)
            THEN COALESCE(CAST(json_extract(record_json, '$.manager.statusChangedAtUnixMs') AS INTEGER), 0)
            ELSE 0 END
    ) VIRTUAL;

CREATE INDEX session_catalog_by_status_time
    ON session_catalog (status_changed_at_unix_ms DESC, session_id DESC);
