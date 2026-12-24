use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use message_history::MAX_PAGE_BYTES;
use message_history::MessageHistoryEntry as Entry;
use message_history::MessageHistoryKind as InputKind;
use message_history::MessageHistoryPage as Page;
use message_history::MessageHistoryQuery as Query;
use message_history::MessageHistoryRetention as Retention;
use message_history::MessageHistoryStore;
use message_history::MessageHistorySubmission as Submission;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "message-history",
    &[
        Migration::sql(
            1,
            include_str!("../migrations/message-history/0001_message_history.sql"),
        ),
        Migration::sql(
            2,
            include_str!("../migrations/message-history/0002_scope.sql"),
        ),
    ],
);

/// Profile-local user input storage, with no dependency on Thread lifecycle or event replay.
pub struct SqliteMessageHistory {
    connection: ash_sqlite::Database,
    retention: Retention,
}

impl SqliteMessageHistory {
    pub async fn open(path: &Path, retention: Retention) -> Result<Self, String> {
        retention.validate()?;
        let db = ash_sqlite::Database::open(path, SqliteDurability::Durable).await?;
        let mut connection = db.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sql_error)?;
        MIGRATOR.run_in_transaction_async(&mut transaction).await?;
        prune(&mut transaction, retention).await?;
        transaction.commit().await.map_err(sql_error)?;
        drop(connection);
        Ok(Self {
            connection: db,
            retention,
        })
    }
}

#[async_trait::async_trait]
impl MessageHistoryStore for SqliteMessageHistory {
    async fn append(&self, submission: Submission) -> Result<Entry, String> {
        submission.validate()?;
        let submitted_at_ms = u64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| error.to_string())?
                .as_millis(),
        )
        .map_err(|_| "Input history timestamp is out of range")?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sql_error)?;
        let inserted=sqlx::query(
                "INSERT INTO message_history(submitted_at_ms, kind, thread_id, text, search_text, text_bytes, scope)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            ).bind(i64::try_from(submitted_at_ms).map_err(|_| "Input history timestamp is out of range")?).bind(kind_name(submission.kind)).bind(&submission.thread_id).bind(&submission.text).bind(submission.text.to_lowercase()).bind(submission.text.len() as i64).bind(&submission.scope).execute(&mut *transaction).await.map_err(sql_error)?;
        let id = u64::try_from(inserted.last_insert_rowid())
            .map_err(|_| "Invalid input history identity")?;
        prune(&mut transaction, self.retention).await?;
        transaction.commit().await.map_err(sql_error)?;
        Ok(Entry {
            id,
            submitted_at_ms,
            submission,
        })
    }

    async fn read(&self, query: &Query) -> Result<Page, String> {
        query.validate()?;
        let mut connection = self.connection.lock().await;

        let rows = sqlx::query(
            "SELECT id, submitted_at_ms, kind, thread_id, text, scope FROM message_history
             WHERE (?1 IS NULL OR id < ?1)
               AND (?2 IS NULL OR kind = ?2)
               AND instr(search_text, ?3) > 0
               AND (?5 IS NULL OR scope = ?5)
             ORDER BY id DESC LIMIT ?4",
        )
        .bind(query.before.map(|id| id as i64))
        .bind(query.kind.map(kind_name))
        .bind(query.text.to_lowercase())
        .bind(query.limit + 1)
        .bind(query.scope.as_deref())
        .fetch_all(&mut *connection)
        .await
        .map_err(sql_error)?;
        let mut page = Page::default();
        let mut bytes = 0;
        for row in rows {
            let text: String = row.try_get(4).map_err(sql_error)?;
            if !page.entries.is_empty()
                && (page.entries.len() == query.limit as usize
                    || bytes + text.len() > MAX_PAGE_BYTES)
            {
                page.next_before = page.entries.last().map(|entry| entry.id);
                break;
            }
            let kind: String = row.try_get(2).map_err(sql_error)?;
            let kind = match kind.as_str() {
                "agent" => InputKind::Agent,
                "shell" => InputKind::Shell,
                "command" => InputKind::Command,
                _ => return Err("Invalid stored input history kind".into()),
            };
            bytes += text.len();
            let submission = Submission {
                text,
                kind,
                thread_id: row.try_get(3).map_err(sql_error)?,
                scope: row.try_get(5).map_err(sql_error)?,
            };
            submission.validate()?;
            page.entries.push(Entry {
                id: u64::try_from(row.try_get::<i64, _>(0).map_err(sql_error)?)
                    .map_err(|_| "Invalid input history identity")?,
                submitted_at_ms: u64::try_from(row.try_get::<i64, _>(1).map_err(sql_error)?)
                    .map_err(|_| "Invalid input history timestamp")?,
                submission,
            });
        }
        Ok(page)
    }

    async fn clear(&self) -> Result<(), String> {
        let mut connection = self.connection.lock().await;
        sqlx::query("DELETE FROM message_history")
            .execute(&mut *connection)
            .await
            .map_err(sql_error)?;
        Ok(())
    }
}

fn kind_name(kind: InputKind) -> &'static str {
    match kind {
        InputKind::Agent => "agent",
        InputKind::Shell => "shell",
        InputKind::Command => "command",
    }
}

async fn prune(
    connection: &mut sqlx::SqliteConnection,
    retention: Retention,
) -> Result<(), String> {
    sqlx::query(
        "DELETE FROM message_history WHERE id IN (
             SELECT id FROM (
                 SELECT id, row_number() OVER (ORDER BY id DESC) AS position,
                        sum(text_bytes) OVER (ORDER BY id DESC) AS retained_bytes
                 FROM message_history
             ) WHERE position > 1 AND (position > ?1 OR retained_bytes > ?2)
         )",
    )
    .bind(&retention.max_entries)
    .bind(retention.max_bytes as i64)
    .execute(&mut *connection)
    .await
    .map_err(sql_error)?;
    Ok(())
}

fn sql_error(error: sqlx::Error) -> String {
    format!("SQLite input history: {error}")
}

#[cfg(test)]
#[path = "message_history_tests.rs"]
mod tests;
