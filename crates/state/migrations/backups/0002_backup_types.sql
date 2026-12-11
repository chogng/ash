CREATE TABLE backup_contents_by_type (
    client_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    type_id TEXT NOT NULL,
    format TEXT NOT NULL,
    content TEXT NOT NULL,
    revision TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (client_id, workspace_id, resource, type_id),
    FOREIGN KEY (client_id, workspace_id) REFERENCES backup_workspaces(client_id, workspace_id) ON DELETE CASCADE
);

INSERT INTO backup_contents_by_type
SELECT client_id, workspace_id, resource,
       CASE WHEN format = 'ash.working-copy.v1' AND json_valid(content) THEN
           CASE WHEN json_type(content, '$.typeId') = 'text' THEN json_extract(content, '$.typeId') ELSE '' END
       ELSE '' END,
       format, content, revision, updated_at
FROM backup_contents;

DROP TABLE backup_contents;
ALTER TABLE backup_contents_by_type RENAME TO backup_contents;
