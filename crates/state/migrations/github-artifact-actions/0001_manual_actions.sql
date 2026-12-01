-- A receipt remains on the host that issued the request. Detaching a PR retires its runs.
CREATE TABLE github_artifact_actions (
    operation_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    host TEXT NOT NULL,
    owner TEXT NOT NULL,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    artifact_id TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('merge','autoMerge')),
    method TEXT NOT NULL CHECK(method IN ('merge','squash','rebase')),
    head TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('unconfirmed','accepted','rejected')),
    FOREIGN KEY(thread_id, host, owner, repository, number)
        REFERENCES thread_pull_requests(thread_id, host, owner, repository, number) ON DELETE CASCADE
);
CREATE INDEX github_artifact_actions_by_session ON github_artifact_actions(thread_id, artifact_id);
