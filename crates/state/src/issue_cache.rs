use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use github::IssuePage;
use github::Repository;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "issue-cache",
    &[Migration::sql(
        1,
        include_str!("../migrations/issue-cache/0001_issue_pages.sql"),
    )],
);

const RETENTION_SECONDS: u64 = 7 * 24 * 60 * 60;
const MAX_PAGES: usize = 256;
const MAX_PAGE_BYTES: usize = 1024 * 1024;

/// Rebuildable issue summaries; clearing these rows never deletes issue-task context.
pub struct SqliteIssueCache {
    connection: ash_sqlite::Database,
}

pub struct IssueCacheKey<'a> {
    pub authorization: &'a github::GitHubAuthorization,
    pub repository: &'a Repository,
    pub state: &'a str,
    pub query: &'a str,
    pub page: u32,
}

pub struct CachedIssuePage {
    pub page: IssuePage,
    pub fetched_at: u64,
}

impl SqliteIssueCache {
    pub async fn open(path: &Path) -> Result<Self, String> {
        let db = ash_sqlite::Database::open(path, SqliteDurability::Rebuildable).await?;
        let mut connection = db.lock().await;
        MIGRATOR.run_async(&mut connection).await?;
        drop(connection);
        Ok(Self { connection: db })
    }

    pub async fn read(
        &self,
        key: &IssueCacheKey<'_>,
        now: u64,
    ) -> Result<Option<CachedIssuePage>, String> {
        let mut connection = self.connection.lock().await;
        let stored: Option<(i64, String)> = sqlx::query(
            "SELECT fetched_at, value FROM issue_pages
             WHERE repository=?1 AND state=?2 AND query=?3 AND page=?4
               AND fetched_at>?5 AND fetched_at<=?6",
        )
        .bind(identity(key))
        .bind(&key.state)
        .bind(&key.query)
        .bind(&key.page)
        .bind(timestamp(now.saturating_sub(RETENTION_SECONDS))?)
        .bind(timestamp(now)?)
        .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
        .fetch_optional(&mut *connection)
        .await
        .map_err(|error| error.to_string())?;
        stored
            .map(|(fetched_at, value)| {
                let page = serde_json::from_str(&value)
                    .map_err(|error| format!("Invalid issue cache: {error}"))?;
                Ok(CachedIssuePage {
                    page,
                    fetched_at: u64::try_from(fetched_at)
                        .map_err(|_| "Invalid cached issue timestamp")?,
                })
            })
            .transpose()
    }

    /// Replaces a page atomically; a refreshed first page invalidates its previous continuation.
    pub async fn write(
        &self,
        key: &IssueCacheKey<'_>,
        page: &IssuePage,
        now: u64,
    ) -> Result<(), String> {
        let mut page = page.clone();
        for issue in &mut page.issues {
            issue.body = None;
        }
        let value = serde_json::to_string(&page).map_err(|error| error.to_string())?;
        if value.len() > MAX_PAGE_BYTES {
            return Err("Issue summary page exceeds the 1 MiB cache limit".into());
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin()
            .await
            .map_err(|error| error.to_string())?;
        let repository = identity(key);
        let fetched_at = timestamp(now)?;
        let written = sqlx::query(
            "INSERT INTO issue_pages(repository,state,query,page,fetched_at,value)
             SELECT ?1,?2,?3,?4,?5,?6 WHERE ?4=1 OR NOT EXISTS (
                 SELECT 1 FROM issue_pages WHERE repository=?1 AND state=?2 AND query=?3
                   AND page=1 AND fetched_at>?5
             )
             ON CONFLICT(repository,state,query,page) DO UPDATE
             SET fetched_at=excluded.fetched_at,value=excluded.value
             WHERE excluded.fetched_at>=issue_pages.fetched_at",
        )
        .bind(&repository)
        .bind(&key.state)
        .bind(&key.query)
        .bind(&key.page)
        .bind(&fetched_at)
        .bind(&value)
        .execute(&mut *transaction)
        .await
        .map(|result| result.rows_affected())
        .map_err(|error| error.to_string())?;
        if written != 0 && key.page == 1 {
            sqlx::query(
                "DELETE FROM issue_pages WHERE repository=?1 AND state=?2 AND query=?3
                     AND page>1 AND fetched_at<=?4",
            )
            .bind(&repository)
            .bind(&key.state)
            .bind(&key.query)
            .bind(&fetched_at)
            .execute(&mut *transaction)
            .await
            .map_err(|error| error.to_string())?;
        }
        prune(&mut transaction, now).await?;
        sqlx::query(
            "DELETE FROM issue_pages WHERE rowid IN (SELECT rowid FROM issue_pages ORDER BY fetched_at DESC, rowid DESC LIMIT -1 OFFSET ?1)",
        ).bind(MAX_PAGES as u32).execute(&mut *transaction).await.map_err(|error| error.to_string())?;
        transaction
            .commit()
            .await
            .map_err(|error| error.to_string())
    }

    pub async fn clear(&self, key: &IssueCacheKey<'_>) -> Result<(), String> {
        let mut connection = self.connection.lock().await;
        sqlx::query("DELETE FROM issue_pages WHERE repository=?1")
            .bind(identity(key))
            .execute(&mut *connection)
            .await
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn identity(key: &IssueCacheKey<'_>) -> String {
    let repository = key.repository;
    format!(
        "{}:{}@{}/{}/{}",
        key.authorization.account_id,
        key.authorization.grant_id,
        repository.host.to_lowercase(),
        repository.owner.to_lowercase(),
        repository.name.to_lowercase()
    )
}

async fn prune(connection: &mut sqlx::SqliteConnection, now: u64) -> Result<(), String> {
    sqlx::query("DELETE FROM issue_pages WHERE fetched_at <= ?1")
        .bind(timestamp(now.saturating_sub(RETENTION_SECONDS))?)
        .execute(&mut *connection)
        .await
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
#[path = "issue_cache_tests.rs"]
mod tests;

fn timestamp(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "Issue cache timestamp is out of range".into())
}
