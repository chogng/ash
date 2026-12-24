//! Profile-local database runtime, durable state adapters, and rebuildable index leases.

mod assets;
mod extension_state;
pub use assets::SqliteAssetStore;
pub use extension_state::ExtensionStateError;
pub use extension_state::SqliteExtensionStateStore;
mod backup;
pub use backup::BackupContent;
pub use backup::BackupError;
pub use backup::BackupRecord;
pub use backup::BackupWorkspace;
pub use backup::SqliteBackupStore;
mod dir_index;
mod issue_cache;
mod message_history;
pub use issue_cache::CachedIssuePage;
pub use issue_cache::IssueCacheKey;
pub use issue_cache::SqliteIssueCache;
pub use message_history::SqliteMessageHistory;
mod sqlite;

pub use ash_sqlite::SqliteDurability;
pub use dir_index::{ClearOutcome, DirIndexKind, DirIndexLease, StateRuntime};
pub use sqlite::{
    ArtifactActionRecord, ArtifactActionRequest, HistoryImport, SqliteEnvironmentStore,
    SqliteMemoryStore, SqliteTeamStore, SqliteThreadStore, SqliteTurnChangeStore, SqliteUsageStore,
    ThreadCompletion, TurnChangeCommandOutcome,
};

#[cfg(test)]
mod event_store_fixture;

#[cfg(test)]
#[path = "sqlite_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "graph_tests.rs"]
mod graph_tests;
#[cfg(test)]
#[path = "history_tests.rs"]
mod history_tests;

#[cfg(test)]
#[path = "memory_store_tests.rs"]
mod memory_store_tests;

#[cfg(test)]
async fn test_connection(path: &std::path::Path) -> sqlx::SqliteConnection {
    use sqlx::Connection;
    sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true),
    )
    .await
    .unwrap()
}
