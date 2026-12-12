use rusqlite::Connection;

/// Migration tests seed records through the current stores. Restore the shared
/// tables to their historical shape before opening the fixture with the migrator.
/// Individual tests own the records and schema changes specific to their scenario.
pub(crate) fn prepare_legacy_event_store(connection: &mut Connection, version: u32) {
    let transaction = connection.transaction().unwrap();
    if version < 19 {
        transaction
            .execute_batch("DROP TABLE session_environment_ids;")
            .unwrap();
    }
    if version < 11 {
        transaction
            .execute_batch("DROP TABLE turn_commits;")
            .unwrap();
    }
    if version < 9 {
        transaction
            .execute_batch("DROP TABLE session_catalog;")
            .unwrap();
    } else {
        // Use the original table definition so later generated columns and
        // indexes never leak into a fixture that predates them.
        transaction
            .execute_batch(concat!(
            "ALTER TABLE session_catalog RENAME TO seeded_sessions;",
            include_str!("../migrations/event-store/legacy/0009_session_catalog.sql"),
            "INSERT INTO session_catalog (session_id, record_json, record_version, record_digest)
             SELECT session_id, record_json, record_version, record_digest FROM seeded_sessions;
             DROP TABLE seeded_sessions;",
        ))
            .unwrap();
    }
    let updated = transaction
        .execute(
            "UPDATE ash_schema_migrations SET version = ?1 WHERE component = 'event-store'",
            [version],
        )
        .unwrap();
    assert_eq!(updated, 1);
    transaction.commit().unwrap();
}
