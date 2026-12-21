CREATE TABLE IF NOT EXISTS collaboration_channel_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author TEXT NOT NULL,
    bot TEXT,
    body TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    UNIQUE(channel_id, member_id, request_id)
);
CREATE INDEX IF NOT EXISTS collaboration_channel_history ON collaboration_channel_messages(channel_id, sequence);
