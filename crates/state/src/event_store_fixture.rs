use sqlx::Connection;

/// Migration tests seed records through the current stores. Restore the shared
/// tables to their historical shape before opening the fixture with the migrator.
/// Individual tests own the records and schema changes specific to their scenario.
pub(crate) async fn prepare_legacy_event_store(
    connection: &mut sqlx::SqliteConnection,
    version: u32,
) {
    let mut transaction = connection.begin().await.unwrap();
    if version < 19 {
        sqlx::raw_sql("DROP TABLE session_environment_ids;")
            .execute(&mut *transaction)
            .await
            .unwrap();
    }
    if version < 11 {
        sqlx::raw_sql("DROP TABLE turn_commits;")
            .execute(&mut *transaction)
            .await
            .unwrap();
    }
    if version < 9 {
        sqlx::raw_sql("DROP TABLE session_catalog;")
            .execute(&mut *transaction)
            .await
            .unwrap();
    } else {
        // Use the original table definition so later generated columns and
        // indexes never leak into a fixture that predates them.
        sqlx::raw_sql(concat!(
            "ALTER TABLE session_catalog RENAME TO seeded_sessions;",
            include_str!("../migrations/event-store/legacy/0009_session_catalog.sql"),
            "INSERT INTO session_catalog (session_id, record_json, record_version, record_digest)
             SELECT session_id, record_json, record_version, record_digest FROM seeded_sessions;
             DROP TABLE seeded_sessions;",
        ))
        .execute(&mut *transaction)
        .await
        .unwrap();
    }
    let updated = sqlx::query(
        "UPDATE ash_schema_migrations SET version = ?1 WHERE component = 'event-store'",
    )
    .bind(&version)
    .execute(&mut *transaction)
    .await
    .map(|result| result.rows_affected())
    .unwrap();
    assert_eq!(updated, 1);
    transaction.commit().await.unwrap();
}
