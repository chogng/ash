use ash_protocol::ContentDigest;
use ash_protocol::SessionId;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadStoreError;
use sqlx::Row;
use std::path::Path;

use crate::SqliteDurability;

// Keep the released v17 baseline. Append immutable numbered SQL from v18 onward.
const BASELINE: Migration = Migration::baseline(17, |tx, v| Box::pin(upgrade_to_v17(tx, v)));
const MIGRATOR: Migrator<'_> = Migrator::new(
    "event-store",
    &[
        BASELINE,
        Migration::sql(
            18,
            include_str!("../../migrations/event-store/0018_session_catalog_order.sql"),
        ),
        Migration::sql(
            19,
            include_str!("../../migrations/event-store/0019_session_environment_ids.sql"),
        ),
    ],
);

pub(super) async fn open(path: &Path) -> Result<ash_sqlite::Database, String> {
    let db = ash_sqlite::Database::open(path, SqliteDurability::Durable).await?;
    let mut connection = db.lock().await;
    MIGRATOR.run_async(&mut connection).await?;
    drop(connection);
    Ok(db)
}

// Preserve the released upgrade paths, including the Rust backfills for historical data.
async fn upgrade_to_v17(
    transaction: &mut sqlx::SqliteConnection,
    locked_version: Option<u32>,
) -> Result<(), String> {
    match locked_version {
        None => sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/initial_tables.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?,
        Some(1) => sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/from_v1_turn_changes.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?,
        Some(2) => sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/from_v2_turn_change_commands.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?,
        Some(3) => sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/from_v3_remove_session_streams.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?,
        Some(4..=16) => {}
        Some(version) => {
            return Err(format!(
                "unsupported event-store SQLite schema version {version}"
            ));
        }
    }
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/thread_catalog.sql"
    ))
    .execute(&mut *transaction)
    .await
    .map(|_| ())
    .map_err(sql_error)?;
    sqlx::raw_sql(concat!(
        include_str!("../../migrations/shared/agents.sql"),
        include_str!("../../migrations/event-store/legacy/agent_graph.sql")
    ))
    .execute(&mut *transaction)
    .await
    .map(|_| ())
    .map_err(sql_error)?;
    if locked_version.is_some_and(|version| version < 6) {
        super::graph::migrate_bindings(transaction)
            .await
            .map_err(sql_error)?;
    }
    if locked_version.is_none_or(|version| version < 7) {
        super::history::create_schema(transaction).await?;
        if locked_version.is_some() {
            super::history::migrate_records(transaction).await?;
        }
    }
    if locked_version.is_some_and(|version| version < 15) {
        // A Thread history cursor retains both its destination and its Redo source.
        sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/0015_keep_history_prefix_sources.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?;
    }
    if locked_version.is_some_and(|version| version < 8) {
        let has_record_version = {
            sqlx::query("PRAGMA table_info(thread_catalog)")
                .fetch_all(&mut *transaction)
                .await
                .map(|rows| {
                    rows.into_iter()
                        .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(1))
                })
                .map_err(sql_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_error)?
                .into_iter()
                .any(|name| name == "record_version")
        };
        if !has_record_version {
            sqlx::raw_sql(include_str!(
                "../../migrations/event-store/legacy/0008_catalog_digests.sql"
            ))
            .execute(&mut *transaction)
            .await
            .map(|_| ())
            .map_err(sql_error)?;
        }

        let rows = sqlx::query(
            "SELECT catalog.thread_id, catalog.session_id, catalog.requires_startup_recovery,
                        catalog.record_json, streams.current_sequence
                 FROM thread_catalog AS catalog
                 JOIN thread_streams AS streams ON streams.thread_id = catalog.thread_id",
        )
        .fetch_all(&mut *transaction)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                    Ok((
                        row.try_get::<String, _>(0)?,
                        row.try_get::<String, _>(1)?,
                        row.try_get::<i64, _>(2)?,
                        row.try_get::<String, _>(3)?,
                        row.try_get::<i64, _>(4)?,
                    ))
                })
        })
        .map_err(sql_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql_error)?;

        for row in rows {
            let (thread_id, session_id, requires_recovery, json, sequence) = row;
            let Ok(record) = serde_json::from_str::<ThreadCatalogRecord>(&json) else {
                continue;
            };
            if record.thread.thread_id.as_str() != thread_id
                || record.session_id.as_str() != session_id
                || i64::from(record.requires_startup_recovery) != requires_recovery
                || i64::try_from(record.sequence).ok() != Some(sequence)
            {
                continue;
            }
            sqlx::query(
                "UPDATE thread_catalog SET record_version = 1, record_digest = ?1
                     WHERE thread_id = ?2",
            )
            .bind(ContentDigest::sha256(json.as_bytes()).as_str())
            .bind(&thread_id)
            .execute(&mut *transaction)
            .await
            .map_err(sql_error)?;
        }
    }
    if locked_version.is_none_or(|version| version < 9) {
        sqlx::raw_sql(include_str!(
            "../../migrations/event-store/legacy/0009_session_catalog.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?;
    }
    if locked_version.is_none_or(|version| version < 11) {
        super::git_turn_commits::create_schema(transaction).await?;
    }
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/thread_links.sql"
    ))
    .execute(&mut *transaction)
    .await
    .map(|_| ())
    .map_err(sql_error)?;
    if locked_version.is_none_or(|version| version < 16)
        && !sqlx::query(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('thread_pull_requests') WHERE name = 'is_artifact')",
        ).try_map(|row:sqlx::sqlite::SqliteRow| row.try_get::<bool,_>(0)).fetch_one(&mut *transaction).await.map_err(sql_error)?
    {
        sqlx::raw_sql(include_str!("../../migrations/event-store/legacy/0016_mark_pr_artifacts.sql")).execute(&mut *transaction).await.map(|_|())
            .map_err(sql_error)?;
    }
    if locked_version.is_none_or(|version| version < 14) {
        super::handoff::create_schema(transaction).await?;
    }
    if locked_version.is_none_or(|version| version < 17)
        && !sqlx::query(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('thread_pull_requests') WHERE name = 'artifact_id')",
        ).try_map(|row:sqlx::sqlite::SqliteRow| row.try_get::<bool,_>(0)).fetch_one(&mut *transaction).await.map_err(sql_error)?
    {
        sqlx::raw_sql(include_str!(
                "../../migrations/event-store/0017_pull_request_artifact_identity.sql"
            )).execute(&mut *transaction).await.map(|_|())
            .map_err(sql_error)?;
    }
    if locked_version.is_some_and(|version| version < 13) {
        // Session cache format 3 adds branch management from verified catalog rows.
        // Thread rows keep version 2, so opening an old profile does not replay histories.
        let session_ids = {
            sqlx::query("SELECT DISTINCT session_id FROM thread_catalog ORDER BY session_id")
                .fetch_all(&mut *transaction)
                .await
                .map(|rows| {
                    rows.into_iter()
                        .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
                })
                .map_err(sql_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(sql_error)?
        };
        for session_id in session_ids {
            let session_id = SessionId::new(session_id).map_err(sql_error)?;
            match super::thread::rebuild_session_catalog(transaction, &session_id).await {
                Ok(_) | Err(ThreadStoreError::CatalogDamaged(_)) => {}
                Err(error) => return Err(error.to_string()),
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "connection_migrations_tests.rs"]
mod migration_tests;

pub(super) fn to_sql_integer(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "event sequence exceeds SQLite integer range".into())
}

pub(super) fn from_sql_integer(value: i64) -> Result<u64, String> {
    u64::try_from(value).map_err(|_| "event sequence is negative".into())
}

pub(super) fn sql_error(error: impl std::fmt::Display) -> String {
    format!("SQLite event-store error: {error}")
}
