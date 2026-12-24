use super::BASELINE;
use super::MIGRATOR;
use super::Migration;
use super::Migrator;
use super::open;

use crate::SqliteTeamStore;
use crate::SqliteThreadStore;
use std::path::Path;

const CREATE_PROBE: Migration = Migration::sql(
    18,
    "CREATE TABLE migration_probe (step INTEGER NOT NULL);
     INSERT INTO migration_probe VALUES (18);",
);
const MIGRATIONS: &[Migration] = &[
    BASELINE,
    CREATE_PROBE,
    Migration::sql(19, "UPDATE migration_probe SET step = step + 1;"),
];

async fn open_with_migrations(
    path: &Path,
    migrations: &[Migration],
) -> Result<sqlx::SqliteConnection, String> {
    let mut connection = crate::test_connection(path).await;
    Migrator::new("event-store", migrations)
        .run_async(&mut connection)
        .await?;
    Ok(connection)
}

async fn assert_migrated(connection: &mut sqlx::SqliteConnection) {
    assert_eq!(
        Migrator::new("event-store", MIGRATIONS)
            .version_async(connection)
            .await
            .unwrap(),
        Some(19)
    );
    let steps = sqlx::query_scalar::<_, u32>("SELECT step FROM migration_probe")
        .fetch_all(&mut *connection)
        .await
        .unwrap();
    assert_eq!(steps, [19]);
}

#[tokio::test]
async fn empty_database_installs_baseline_then_runs_numbered_sql() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");

    let mut connection = open_with_migrations(&path, &MIGRATIONS[..2]).await.unwrap();
    assert_eq!(
        Migrator::new("event-store", MIGRATIONS)
            .version_async(&mut connection)
            .await
            .unwrap(),
        Some(18)
    );
    let profile_id: String = sqlx::query_scalar("SELECT profile_id FROM history_ownership")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    assert!(!profile_id.is_empty());
    drop(connection);

    assert_migrated(&mut open_with_migrations(&path, MIGRATIONS).await.unwrap()).await;
    assert_migrated(&mut open_with_migrations(&path, MIGRATIONS).await.unwrap()).await;
}

#[tokio::test]
async fn legacy_database_backfills_artifact_identity_before_numbered_sql() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let mut connection = open_with_migrations(&path, &[BASELINE]).await.unwrap();
    sqlx::raw_sql("ALTER TABLE thread_pull_requests DROP COLUMN artifact_source_turn;
             ALTER TABLE thread_pull_requests DROP COLUMN artifact_source_thread;
             ALTER TABLE thread_pull_requests DROP COLUMN artifact_id;
             UPDATE ash_schema_migrations SET version = 16 WHERE component = 'event-store';
             INSERT INTO thread_streams VALUES ('legacy-thread', 0);
             INSERT INTO thread_pull_requests VALUES ('legacy-thread', 'github.com', 'ash', 'ash', 7, 1);").execute(&mut connection).await
        .unwrap();
    drop(connection);

    let mut connection = open_with_migrations(&path, MIGRATIONS).await.unwrap();
    assert_migrated(&mut connection).await;
    let artifact_id: String = sqlx::query_scalar(
        "SELECT artifact_id FROM thread_pull_requests WHERE thread_id = 'legacy-thread'",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(artifact_id.len(), 32);
}

#[tokio::test]
async fn concurrent_open_applies_numbered_sql_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    drop(open_with_migrations(&path, &[BASELINE]).await.unwrap());

    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(4));
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..4 {
        let barrier = barrier.clone();
        let path = path.clone();
        tasks.spawn(async move {
            barrier.wait().await;
            assert_migrated(&mut open_with_migrations(&path, MIGRATIONS).await.unwrap()).await;
        });
    }
    while let Some(t) = tasks.join_next().await {
        t.unwrap();
    }
}

#[tokio::test]
async fn failed_sql_rolls_back_schema_and_version_and_can_be_retried() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    drop(open_with_migrations(&path, &[BASELINE]).await.unwrap());
    let broken = [
        BASELINE,
        CREATE_PROBE,
        Migration::sql(19, "INSERT INTO missing_table VALUES (1);"),
    ];

    let error = open_with_migrations(&path, &broken).await.unwrap_err();
    assert!(error.contains("event-store SQLite migration 19 failed"));
    let mut connection = open_with_migrations(&path, &[BASELINE]).await.unwrap();
    assert_eq!(
        MIGRATOR.version_async(&mut connection).await.unwrap(),
        Some(17)
    );
    let probe_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'migration_probe')",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert!(!probe_exists);
    drop(connection);

    assert_migrated(&mut open_with_migrations(&path, MIGRATIONS).await.unwrap()).await;
}

#[tokio::test]
async fn rejects_a_database_migrated_by_a_newer_binary() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    sqlx::query("UPDATE ash_schema_migrations SET version = 20 WHERE component = 'event-store'")
        .execute(&mut *open(&path).await.unwrap().lock().await)
        .await
        .unwrap();

    assert_eq!(
        open(&path).await.err().unwrap(),
        "unsupported event-store SQLite schema version 20"
    );
    let saved: u32 = sqlx::query_scalar(
        "SELECT version FROM ash_schema_migrations WHERE component = 'event-store'",
    )
    .fetch_one(&mut crate::test_connection(&path).await)
    .await
    .unwrap();
    assert_eq!(saved, 20);
}

#[tokio::test]
async fn team_and_event_stores_can_install_their_schemas_in_either_order() {
    let directory = tempfile::tempdir().unwrap();
    for teams_first in [true, false] {
        let path = directory
            .path()
            .join(format!("teams-first-{teams_first}.sqlite3"));
        if teams_first {
            SqliteTeamStore::open(&path).await.unwrap();
            SqliteThreadStore::open(&path).await.unwrap();
        } else {
            SqliteThreadStore::open(&path).await.unwrap();
            SqliteTeamStore::open(&path).await.unwrap();
        }
        let mut connection = crate::test_connection(&path).await;
        let versions = sqlx::query_as::<_, (String, u32)>(
            "SELECT component, version FROM ash_schema_migrations ORDER BY component",
        )
        .fetch_all(&mut connection)
        .await
        .unwrap();
        assert_eq!(
            versions,
            [
                ("event-store".into(), 19),
                ("github-artifact-actions".into(), 2),
                ("session-mcp".into(), 1),
                ("teams".into(), 1),
                ("thread-completions".into(), 1),
                ("thread-history-index".into(), 3),
                ("thread-usage-index".into(), 5),
                ("thread-voice-index".into(), 1),
            ]
        );
    }
}
