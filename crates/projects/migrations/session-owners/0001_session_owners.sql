CREATE TABLE project_session_owners (
    session_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE
);

CREATE INDEX project_session_owners_by_project ON project_session_owners(project_id);

-- Project records remain authoritative. Index changes share their transaction.
INSERT INTO project_session_owners(session_id, project_id)
SELECT value, project_id FROM projects, json_each(record_json, '$.sessionIds');

CREATE TRIGGER project_sessions_insert AFTER INSERT ON projects
BEGIN
    INSERT INTO project_session_owners(session_id, project_id)
    SELECT value, NEW.project_id FROM json_each(NEW.record_json, '$.sessionIds');
END;

CREATE TRIGGER project_sessions_update AFTER UPDATE OF record_json ON projects
WHEN json_extract(OLD.record_json, '$.sessionIds') IS NOT json_extract(NEW.record_json, '$.sessionIds')
BEGIN
    DELETE FROM project_session_owners WHERE project_id = NEW.project_id;
    INSERT INTO project_session_owners(session_id, project_id)
    SELECT value, NEW.project_id FROM json_each(NEW.record_json, '$.sessionIds');
END;
