-- Both the scan and the transactional claim bind ?1 to the current time.
-- Keep the explicit status filter so SQLite can use queue_candidates.
q.status IN ('pending','delivering')
AND ((q.status='pending' AND q.ready_at<=?1)
     OR (q.status='delivering' AND q.lease_until<=?1))
AND NOT EXISTS (
    SELECT 1 FROM queued_messages older
    WHERE older.thread_id=q.thread_id AND older.sort_key<q.sort_key
      AND older.status IN ('pending','paused','delivering')
)
