-- A suggestion has no execution authority. The host freezes the full request before
-- consulting any execution owner. An unfinished receipt is safe to resume on reopen.
CREATE TABLE project_workflow_dispatch (
    command_id TEXT PRIMARY KEY NOT NULL,
    workflow_id TEXT NOT NULL REFERENCES project_workflows(workflow_id),
    proposal_json TEXT,
    request_json TEXT,
    confirmed_order INTEGER,
    target_json TEXT,
    dismissed INTEGER NOT NULL DEFAULT 0,
    directory TEXT,
    CHECK (proposal_json IS NOT NULL OR request_json IS NOT NULL)
);
CREATE UNIQUE INDEX workflow_dispatch_owner ON project_workflow_dispatch(workflow_id, confirmed_order);
CREATE UNIQUE INDEX workflow_dispatch_reservation ON project_workflow_dispatch(directory)
    WHERE directory IS NOT NULL AND target_json IS NULL AND dismissed = 0;
