-- The rule identity survives completion and restart. Only cancelling an unstarted
-- handoff permits another configuration with the same source, task and destination.
CREATE TABLE project_workflow_steps (
    step_id TEXT PRIMARY KEY NOT NULL,
    workflow_id TEXT NOT NULL REFERENCES project_workflows(workflow_id),
    identity TEXT NOT NULL,
    revision INTEGER NOT NULL,
    step_json TEXT NOT NULL,
    cancelled INTEGER NOT NULL DEFAULT 0,
    dispatched INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX project_workflow_active_steps
    ON project_workflow_steps(workflow_id, identity) WHERE cancelled = 0;
