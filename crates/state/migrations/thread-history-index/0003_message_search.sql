-- The immutable item owns the key. Replacing a history window or deleting a
-- thread removes its postings through the same foreign-key cascade.
DROP TABLE IF EXISTS session_search_keys;
DROP TABLE IF EXISTS session_message_search;
CREATE TABLE session_search_keys (
    id INTEGER PRIMARY KEY,
    thread_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    UNIQUE(thread_id, turn_id, ordinal),
    FOREIGN KEY(thread_id, turn_id, ordinal)
        REFERENCES thread_history_items(thread_id, turn_id, ordinal) ON DELETE CASCADE
);
CREATE VIRTUAL TABLE session_message_search USING fts5(
    body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER session_search_forget AFTER DELETE ON session_search_keys BEGIN
    DELETE FROM session_message_search WHERE rowid = OLD.id;
END;

INSERT INTO session_search_keys(thread_id, turn_id, ordinal)
SELECT thread_id, turn_id, ordinal FROM thread_history_items
WHERE CASE WHEN json_valid(item_json) THEN json_extract(item_json, '$.type') = 'userMessage' ELSE 0 END;
INSERT INTO session_message_search(rowid, body)
SELECT id, json_extract(item_json, '$.text')
FROM session_search_keys JOIN thread_history_items USING(thread_id, turn_id, ordinal);
