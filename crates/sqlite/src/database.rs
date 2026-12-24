use crate::Migrator;
use crate::SqliteDurability;
use crate::runtime::prepare_private_database_file;
use async_lock::Mutex;
use async_lock::MutexGuard;
use sqlx::Connection;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::sqlite::SqliteJournalMode;
use sqlx::sqlite::SqliteSynchronous;
use std::path::Path;
use std::time::Duration;
use std::time::Instant;

/// A single SQLx connection per store. In-memory data and transactions always
/// stay on the same SQLite worker, including outside a Tokio runtime.
pub struct Database(Mutex<SqliteConnection>);

impl Database {
    pub async fn open(path: &Path, durability: SqliteDurability) -> Result<Self, String> {
        let path = std::path::absolute(path).map_err(|e| e.to_string())?;
        let path =
            blocking::unblock(move || prepare_private_database_file(&path).map(|()| path)).await?;
        let options = Self::options(durability)
            .filename(path)
            .create_if_missing(false)
            // Keep each WAL attempt within the startup retry budget. The normal
            // busy timeout is restored after the journal mode has been selected.
            .busy_timeout(Duration::from_millis(50))
            .journal_mode(SqliteJournalMode::Wal);
        let until = Instant::now() + Duration::from_secs(1);
        loop {
            match SqliteConnection::connect_with(&options).await {
                Ok(mut db) => {
                    sqlx::query("PRAGMA busy_timeout = 5000")
                        .execute(&mut db)
                        .await
                        .map_err(|e| format!("SQLite busy timeout: {e}"))?;
                    return Ok(Self(Mutex::new(db)));
                }
                Err(sqlx::Error::Database(e))
                    if Instant::now() < until && matches!(e.code().as_deref(), Some("5" | "6")) =>
                {
                    async_io::Timer::after(Duration::from_millis(10)).await;
                }
                Err(e) => return Err(format!("SQLite error: {e}")),
            }
        }
    }

    pub async fn memory(durability: SqliteDurability) -> Result<Self, String> {
        let db = SqliteConnection::connect_with(&Self::options(durability).in_memory(true))
            .await
            .map_err(|e| e.to_string())?;
        Ok(Self(Mutex::new(db)))
    }

    fn options(durability: SqliteDurability) -> SqliteConnectOptions {
        SqliteConnectOptions::new()
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5))
            .synchronous(match durability {
                SqliteDurability::Durable => SqliteSynchronous::Full,
                SqliteDurability::Rebuildable => SqliteSynchronous::Normal,
            })
    }

    pub async fn migrate(&self, migrator: &Migrator<'_>) -> Result<(), String> {
        migrator.run_async(&mut *self.lock().await).await
    }
    pub async fn lock(&self) -> MutexGuard<'_, SqliteConnection> {
        self.0.lock().await
    }
}
