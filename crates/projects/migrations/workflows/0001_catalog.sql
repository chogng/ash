CREATE TABLE project_workflows (
    workflow_id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL CHECK (revision > 0),
    record_json TEXT NOT NULL
);
CREATE TABLE project_workflow_commands (
    command_id TEXT PRIMARY KEY NOT NULL,
    record_json TEXT NOT NULL
);
