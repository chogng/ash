-- The root stream outlives rebuilds of the Session catalog.
CREATE TABLE session_environment_ids (
    session_id TEXT PRIMARY KEY REFERENCES thread_streams(thread_id) ON DELETE CASCADE,
    mapping_json TEXT NOT NULL
) WITHOUT ROWID;

CREATE TRIGGER history_frozen_session_environment_ids_INSERT BEFORE INSERT ON session_environment_ids
WHEN (SELECT receiver FROM history_ownership WHERE singleton = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'history ownership transferred'); END;

CREATE TRIGGER history_frozen_session_environment_ids_UPDATE BEFORE UPDATE ON session_environment_ids
WHEN (SELECT receiver FROM history_ownership WHERE singleton = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'history ownership transferred'); END;

CREATE TRIGGER history_frozen_session_environment_ids_DELETE BEFORE DELETE ON session_environment_ids
WHEN (SELECT receiver FROM history_ownership WHERE singleton = 1) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'history ownership transferred'); END;
