CREATE TABLE session_disabled_mcp_servers (
    session_id TEXT NOT NULL REFERENCES session_catalog(session_id) ON DELETE CASCADE,
    server_id TEXT NOT NULL,
    PRIMARY KEY (session_id, server_id)
) WITHOUT ROWID;
