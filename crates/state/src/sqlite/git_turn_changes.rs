use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::sql_error;
use super::connection::to_sql_integer;
use ash_protocol::ThreadId;
use git_turn_changes::ChangeSetId;
use git_turn_changes::TurnChangeSet;
use git_turn_changes::TurnChangeStore;
use git_turn_changes::TurnChangeStoreError;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;
use std::path::PathBuf;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TurnChangeCommandOutcome {
    Applied,
    Replayed(String),
}

/// SQLite implementation of the durable Turn change-set store.
pub struct SqliteTurnChangeStore {
    path: PathBuf,
    pub(super) connection: ash_sqlite::Database,
}

impl SqliteTurnChangeStore {
    pub async fn open(path: impl Into<PathBuf>) -> Result<Self, TurnChangeStoreError> {
        let path = path.into();
        let db = open(&path).await.map_err(TurnChangeStoreError::Storage)?;

        Ok(Self {
            path,
            connection: db,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Retained, complete provenance for one physical checkout, including archived Threads.
    pub async fn list_for_worktree(
        &self,
        worktree: &Path,
    ) -> Result<Vec<TurnChangeSet>, TurnChangeStoreError> {
        let root = worktree
            .to_str()
            .ok_or_else(|| TurnChangeStoreError::Storage("checkout path is not UTF-8".into()))?;
        let mut connection = self.connection.lock().await;

        let rows = sqlx::query(
                "SELECT change_set_id, revision, record_json FROM turn_change_sets WHERE json_extract(record_json, '$.worktreeRoot') = ?1 AND json_extract(record_json, '$.captureState') = 'sealed' ORDER BY rowid DESC LIMIT 5001",
            ).bind(&root).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((
                    row.try_get::<String,_>(0)?,
                    row.try_get::<i64,_>(1)?,
                    row.try_get::<String,_>(2)?,
                ))
            }))
            .map_err(storage_error)?;
        let mut records = Vec::new();
        for row in rows {
            let (id, revision, json) = row.map_err(storage_error)?;
            let id = ChangeSetId::new(id)
                .map_err(|error| TurnChangeStoreError::Storage(error.to_string()))?;
            let record = deserialize_checked(&id, revision, &json)?;
            if record.worktree_root != worktree {
                return Err(TurnChangeStoreError::Storage(
                    "checkout provenance path disagrees".into(),
                ));
            }
            if !record.attribution_incomplete {
                records.push(record);
            }
            if records.len() > 5000 {
                return Err(TurnChangeStoreError::Storage(
                    "checkout provenance exceeds the query limit".into(),
                ));
            }
        }
        Ok(records)
    }

    pub async fn replay_command(
        &self,
        command_id: &str,
        fingerprint: &str,
    ) -> Result<Option<String>, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let receipt = sqlx::query(
            "SELECT fingerprint, response_json FROM turn_change_commands
                 WHERE command_id = ?1",
        )
        .bind(&command_id)
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((row.try_get::<String, _>(0)?, row.try_get::<String, _>(1)?))
        })
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?;
        match receipt {
            Some((stored_fingerprint, response)) if stored_fingerprint == fingerprint => {
                Ok(Some(response))
            }
            Some(_) => Err(TurnChangeStoreError::CommandConflict(command_id.into())),
            None => Ok(None),
        }
    }

    /// Atomically installs complete change-set records and records the exact RPC response.
    /// A retry with the same command ID and fingerprint receives the original response even if
    /// background work has advanced the records in the meantime.
    pub async fn apply_command(
        &self,
        command_id: &str,
        fingerprint: &str,
        expected_thread_revision: Option<(&ThreadId, u64)>,
        change_sets: &[TurnChangeSet],
        response_json: &str,
    ) -> Result<TurnChangeCommandOutcome, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        if let Some((stored_fingerprint, stored_response)) = sqlx::query(
            "SELECT fingerprint, response_json FROM turn_change_commands
                 WHERE command_id = ?1",
        )
        .bind(&command_id)
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((row.try_get::<String, _>(0)?, row.try_get::<String, _>(1)?))
        })
        .fetch_optional(&mut *transaction)
        .await
        .map_err(storage_error)?
        {
            if stored_fingerprint != fingerprint {
                return Err(TurnChangeStoreError::CommandConflict(command_id.into()));
            }
            transaction.commit().await.map_err(storage_error)?;
            return Ok(TurnChangeCommandOutcome::Replayed(stored_response));
        }

        if let Some((thread_id, expected)) = expected_thread_revision {
            let actual = sqlx::query(
                "SELECT COALESCE(MAX(revision), 0) FROM turn_change_sets WHERE thread_id = ?1",
            )
            .bind(thread_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage_error)?;
            let actual = from_sql_integer(actual).map_err(TurnChangeStoreError::Storage)?;
            if actual != expected {
                return Err(TurnChangeStoreError::RevisionConflict { expected, actual });
            }
        }

        for change_set in change_sets {
            let expected = change_set.revision.checked_sub(1).ok_or_else(|| {
                TurnChangeStoreError::Storage(
                    "command change-set record does not contain a next revision".into(),
                )
            })?;
            let updated = sqlx::query(
                "UPDATE turn_change_sets SET thread_id = ?1, revision = ?2, record_json = ?3
                     WHERE change_set_id = ?4 AND revision = ?5",
            )
            .bind(change_set.thread_id.as_str())
            .bind(to_sql_integer(change_set.revision).map_err(TurnChangeStoreError::Storage)?)
            .bind(serialize(change_set)?)
            .bind(change_set.change_set_id.as_str())
            .bind(to_sql_integer(expected).map_err(TurnChangeStoreError::Storage)?)
            .execute(&mut *transaction)
            .await
            .map(|result| result.rows_affected())
            .map_err(storage_error)?;
            if updated != 1 {
                let actual =
                    sqlx::query("SELECT revision FROM turn_change_sets WHERE change_set_id = ?1")
                        .bind(change_set.change_set_id.as_str())
                        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
                        .fetch_optional(&mut *transaction)
                        .await
                        .map_err(storage_error)?
                        .ok_or_else(|| {
                            TurnChangeStoreError::NotFound(change_set.change_set_id.to_string())
                        })?;
                return Err(TurnChangeStoreError::RevisionConflict {
                    expected,
                    actual: from_sql_integer(actual).map_err(TurnChangeStoreError::Storage)?,
                });
            }
        }
        sqlx::query(
            "INSERT INTO turn_change_commands (command_id, fingerprint, response_json)
                 VALUES (?1, ?2, ?3)",
        )
        .bind(&command_id)
        .bind(&fingerprint)
        .bind(&response_json)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(TurnChangeCommandOutcome::Applied)
    }
}

#[async_trait::async_trait]
impl TurnChangeStore for SqliteTurnChangeStore {
    async fn insert(&self, change_set: &TurnChangeSet) -> Result<(), TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let record = serialize(change_set)?;
        sqlx::query(
            "INSERT INTO turn_change_sets
                 (change_set_id, thread_id, revision, record_json)
                 VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(change_set.change_set_id.as_str())
        .bind(change_set.thread_id.as_str())
        .bind(to_sql_integer(change_set.revision).map_err(TurnChangeStoreError::Storage)?)
        .bind(&record)
        .execute(&mut *connection)
        .await
        .map(|result| result.rows_affected())
        .map_err(|error| match &error {
            sqlx::Error::Database(failure) if failure.is_unique_violation() => {
                TurnChangeStoreError::AlreadyExists(change_set.change_set_id.to_string())
            }
            _ => storage_error(error),
        })?;
        Ok(())
    }

    async fn load(
        &self,
        change_set_id: &ChangeSetId,
    ) -> Result<TurnChangeSet, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let row = sqlx::query(
            "SELECT revision, record_json FROM turn_change_sets WHERE change_set_id = ?1",
        )
        .bind(change_set_id.as_str())
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((row.try_get::<i64, _>(0)?, row.try_get::<String, _>(1)?))
        })
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?
        .ok_or_else(|| TurnChangeStoreError::NotFound(change_set_id.to_string()))?;
        let mut record = deserialize_checked(change_set_id, row.0, &row.1)?;
        let commits =
            super::git_turn_commits::list_commits(&mut connection, &record.thread_id).await?;
        git_turn_changes::derive_commit_progress(&mut record, &commits);
        Ok(record)
    }

    async fn list_for_thread(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<TurnChangeSet>, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;

        let rows = sqlx::query(
            "SELECT change_set_id, revision, record_json FROM turn_change_sets
                 WHERE thread_id = ?1 ORDER BY rowid",
        )
        .bind(thread_id.as_str())
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                    Ok((
                        row.try_get::<String, _>(0)?,
                        row.try_get::<i64, _>(1)?,
                        row.try_get::<String, _>(2)?,
                    ))
                })
        })
        .map_err(storage_error)?;
        let commits = super::git_turn_commits::list_commits(&mut connection, thread_id).await?;
        let mut change_sets = Vec::new();
        for row in rows {
            let (change_set_id, revision, record) = row.map_err(storage_error)?;
            let change_set_id = ChangeSetId::new(change_set_id)
                .map_err(|error| TurnChangeStoreError::Storage(error.to_string()))?;
            let mut change_set = deserialize_checked(&change_set_id, revision, &record)?;
            git_turn_changes::derive_commit_progress(&mut change_set, &commits);
            if &change_set.thread_id != thread_id {
                return Err(TurnChangeStoreError::Storage(
                    "Turn change-set row thread disagrees with its record".into(),
                ));
            }
            change_sets.push(change_set);
        }
        Ok(change_sets)
    }

    async fn compare_and_swap(
        &self,
        expected_revision: u64,
        change_set: &TurnChangeSet,
    ) -> Result<(), TurnChangeStoreError> {
        let next_revision = expected_revision.checked_add(1).ok_or_else(|| {
            TurnChangeStoreError::Storage("Turn change-set revision overflowed".into())
        })?;
        if change_set.revision != next_revision {
            return Err(TurnChangeStoreError::Storage(
                "Turn change-set record does not contain the next revision".into(),
            ));
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let record = serialize(change_set)?;
        let updated = sqlx::query(
            "UPDATE turn_change_sets SET thread_id = ?1, revision = ?2, record_json = ?3
                 WHERE change_set_id = ?4 AND revision = ?5",
        )
        .bind(change_set.thread_id.as_str())
        .bind(to_sql_integer(change_set.revision).map_err(TurnChangeStoreError::Storage)?)
        .bind(&record)
        .bind(change_set.change_set_id.as_str())
        .bind(to_sql_integer(expected_revision).map_err(TurnChangeStoreError::Storage)?)
        .execute(&mut *transaction)
        .await
        .map(|result| result.rows_affected())
        .map_err(storage_error)?;
        if updated != 1 {
            let actual =
                sqlx::query("SELECT revision FROM turn_change_sets WHERE change_set_id = ?1")
                    .bind(change_set.change_set_id.as_str())
                    .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
                    .fetch_optional(&mut *transaction)
                    .await
                    .map_err(storage_error)?
                    .ok_or_else(|| {
                        TurnChangeStoreError::NotFound(change_set.change_set_id.to_string())
                    })?;
            return Err(TurnChangeStoreError::RevisionConflict {
                expected: expected_revision,
                actual: from_sql_integer(actual).map_err(TurnChangeStoreError::Storage)?,
            });
        }
        transaction.commit().await.map_err(storage_error)?;
        Ok(())
    }
}

fn serialize(change_set: &TurnChangeSet) -> Result<String, TurnChangeStoreError> {
    serde_json::to_string(change_set)
        .map_err(|error| TurnChangeStoreError::Storage(error.to_string()))
}

fn deserialize_checked(
    change_set_id: &ChangeSetId,
    revision: i64,
    record: &str,
) -> Result<TurnChangeSet, TurnChangeStoreError> {
    let change_set = serde_json::from_str::<TurnChangeSet>(record)
        .map_err(|error| TurnChangeStoreError::Storage(error.to_string()))?;
    let revision = from_sql_integer(revision).map_err(TurnChangeStoreError::Storage)?;
    if &change_set.change_set_id != change_set_id || change_set.revision != revision {
        return Err(TurnChangeStoreError::Storage(
            "Turn change-set row metadata disagrees with its record".into(),
        ));
    }
    Ok(change_set)
}

fn storage_error(error: impl std::fmt::Display) -> TurnChangeStoreError {
    TurnChangeStoreError::Storage(sql_error(error))
}
