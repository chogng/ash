-- Retain unconfirmed writes when widening the allowed action set.
ALTER TABLE github_artifact_actions RENAME TO previous_github_artifact_actions;
CREATE TABLE github_artifact_actions (
    operation_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    host TEXT NOT NULL,
    owner TEXT NOT NULL,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    artifact_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('merge','autoMerge','markReady','disableAutoMerge')),
    method TEXT NOT NULL CHECK(
        (action IN ('merge','autoMerge') AND method IN ('merge','squash','rebase'))
        OR (action IN ('markReady','disableAutoMerge') AND method='')
    ),
    head TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('unconfirmed','accepted','rejected')),
    FOREIGN KEY(thread_id, host, owner, repository, number)
        REFERENCES thread_pull_requests(thread_id, host, owner, repository, number) ON DELETE CASCADE
);
INSERT INTO github_artifact_actions SELECT * FROM previous_github_artifact_actions ORDER BY rowid;
DROP TABLE previous_github_artifact_actions;
CREATE INDEX github_artifact_actions_by_session ON github_artifact_actions(thread_id, artifact_id);
