use crate::Database;
use crate::Migration;
use crate::Migrator;
use crate::SqliteDurability;
use tokio::sync::Barrier;

const MIGRATIONS: &[Migration] = &[
    Migration::sql(
        1,
        "CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (1);",
    ),
    Migration::sql(2, "UPDATE probe SET value = value + 1;"),
];

#[tokio::test]
async fn concurrent_open_applies_each_component_migration_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested/database.sqlite3");
    let barrier = std::sync::Arc::new(Barrier::new(4));
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..4 {
        let barrier = barrier.clone();
        let path = path.clone();
        tasks.spawn(async move {
            barrier.wait().await;
            let db = Database::open(&path, SqliteDurability::Durable)
                .await
                .unwrap();
            db.migrate(&Migrator::new("probe", MIGRATIONS))
                .await
                .unwrap();
        });
    }
    while let Some(task) = tasks.join_next().await {
        task.unwrap();
    }
    let database = Database::open(&path, SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    assert_eq!(
        sqlx::query_scalar::<_, i32>("SELECT value FROM probe")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, i32>("PRAGMA foreign_keys")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i32>("PRAGMA synchronous")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>("PRAGMA journal_mode")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        "wal"
    );
    Migrator::new(
        "other",
        &[Migration::sql(1, "CREATE TABLE other (id INTEGER);")],
    )
    .run_async(&mut connection)
    .await
    .unwrap();
    assert_eq!(
        Migrator::new("probe", MIGRATIONS)
            .version_async(&mut connection)
            .await
            .unwrap(),
        Some(2)
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[tokio::test]
async fn failed_migration_rolls_back_schema_data_and_version_together() {
    let dir = tempfile::tempdir().unwrap();
    let database = Database::open(&dir.path().join("probe.sqlite3"), SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    Migrator::new("probe", &MIGRATIONS[..1])
        .run_async(&mut connection)
        .await
        .unwrap();
    let failed = [
        Migration::sql(1, ""),
        Migration::sql(
            2,
            "UPDATE probe SET value = 99; INSERT INTO missing VALUES (1);",
        ),
    ];
    assert!(
        Migrator::new("probe", &failed)
            .run_async(&mut connection)
            .await
            .is_err()
    );
    assert_eq!(
        sqlx::query_scalar::<_, i32>("SELECT value FROM probe")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        Migrator::new("probe", MIGRATIONS)
            .version_async(&mut connection)
            .await
            .unwrap(),
        Some(1)
    );
    Migrator::new("probe", MIGRATIONS)
        .run_async(&mut connection)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i32>("SELECT value FROM probe")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        2
    );
}

#[tokio::test]
async fn sqlx_adopts_the_same_ledger_and_rolls_back_partial_steps() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("database.sqlite3");
    let database = Database::open(&path, SqliteDurability::Durable)
        .await
        .unwrap();
    let mut original = database.lock().await;
    Migrator::new("probe", &MIGRATIONS[..1])
        .run_async(&mut original)
        .await
        .unwrap();
    {
        let db = crate::Database::open(&path, SqliteDurability::Durable)
            .await
            .unwrap();
        let failing = [Migration::sql(
            2,
            "UPDATE probe SET value=99; INSERT INTO missing VALUES (1);",
        )];
        assert!(
            db.migrate(&Migrator::new("failed", &failing))
                .await
                .is_err()
        );
        db.migrate(&Migrator::new("probe", MIGRATIONS))
            .await
            .unwrap();
        let mut conn = db.lock().await;
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT value FROM probe")
                .fetch_one(&mut *conn)
                .await
                .unwrap(),
            2
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>("PRAGMA foreign_keys")
                .fetch_one(&mut *conn)
                .await
                .unwrap(),
            1
        );
    }
    assert_eq!(
        Migrator::new("probe", MIGRATIONS)
            .version_async(&mut original)
            .await
            .unwrap(),
        Some(2)
    );
}

#[tokio::test]
async fn migrator_fast_path_handles_fresh_current_and_future_schema_versions() {
    use sqlx::Connection;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fast-path.sqlite3");
    let migrator = Migrator::new("probe", MIGRATIONS);

    let first = Database::open(&path, SqliteDurability::Durable)
        .await
        .unwrap();
    {
        let mut conn = first.lock().await;
        migrator.run_async(&mut conn).await.unwrap();
        assert_eq!(migrator.version_async(&mut conn).await.unwrap(), Some(2));
    }

    // While one connection holds a write transaction, an up-to-date opener must
    // finish via the read-only fast path without attempting BEGIN IMMEDIATE.
    let second = Database::open(&path, SqliteDurability::Durable)
        .await
        .unwrap();
    {
        let mut writer = first.lock().await;
        let tx = writer.begin_with("BEGIN IMMEDIATE").await.unwrap();
        let mut reader = second.lock().await;
        migrator.run_async(&mut reader).await.unwrap();
        tx.rollback().await.unwrap();
    }

    {
        let mut conn = first.lock().await;
        sqlx::query("UPDATE ash_schema_migrations SET version = 99 WHERE component = 'probe'")
            .execute(&mut *conn)
            .await
            .unwrap();
        let error = migrator.run_async(&mut conn).await.unwrap_err();
        assert!(
            error.contains("unsupported probe SQLite schema version 99"),
            "unexpected error: {error}"
        );
    }
}
