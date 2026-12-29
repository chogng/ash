-- Identify the exact revision and position without copying any prompt or assessment.
CREATE TABLE learning_reference_index (
    work INTEGER NOT NULL REFERENCES learning_work(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    identity TEXT NOT NULL,
    PRIMARY KEY (work, position)
);
CREATE INDEX learning_reference_lookup ON learning_reference_index(identity, work);
