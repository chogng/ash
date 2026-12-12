-- Completed receipts are retained for replay. Neither idle polling nor the FIFO
-- check for an earlier message should have to walk those receipts.
CREATE INDEX IF NOT EXISTS queue_candidates
    ON queued_messages(sort_key, position, status, ready_at, lease_until, thread_id)
    WHERE status IN ('pending','delivering');
CREATE INDEX IF NOT EXISTS queue_blockers
    ON queued_messages(thread_id, sort_key)
    WHERE status IN ('pending','paused','delivering');
