# ash-collab-text

`Buffer` owns a Yrs text replica and its local selective undo history. Each host
chooses a shared root name and a unique client ID. Seed the document once, then
open empty replicas and apply the seed update. Use state vectors to exchange
incremental Yjs v1 updates. Remote edits stay outside local undo history.

`prepare_edits` validates a batch against one UTF-16 source revision, rejects
overlaps and invalid boundaries, and returns byte ranges in ascending order.
Apply replacements in reverse order so earlier offsets remain valid.

Arkdown translates Markdown commands into text edits. The collaboration service
owns rooms, permissions and persistence. Both hosts use the same `markdown`
root. The editor can continue to use a local `TextModel` without opening a room.

Run `just verify ash-collab-text --lib` to check the crate.
