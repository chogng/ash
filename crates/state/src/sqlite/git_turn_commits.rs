use super::connection::from_sql_integer;
use super::connection::sql_error;
use super::connection::to_sql_integer;
use super::git_turn_changes::SqliteTurnChangeStore;
use ash_protocol::ThreadId;
use git_turn_changes::CommitState;
use git_turn_changes::TurnChangeSet;
use git_turn_changes::TurnChangeStoreError;
use git_turn_changes::TurnCommitRecord;
use git_turn_changes::TurnCommitSource;
use git_turn_changes::TurnCommitState;
use git_turn_changes::TurnCommitStore;
use git_turn_changes::TurnPublication;
use sha2::Digest;
use sha2::Sha256;
use sqlx::Connection;
use sqlx::Row;

pub(super) async fn create_schema(transaction: &mut sqlx::SqliteConnection) -> Result<(), String> {
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/0011_turn_commits.sql"
    ))
    .execute(&mut *transaction)
    .await
    .map(|_| ())
    .map_err(sql_error)?;
    let records = {
        sqlx::query("SELECT record_json FROM turn_change_sets ORDER BY rowid")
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
    for json in records {
        let value: serde_json::Value = serde_json::from_str(&json).map_err(sql_error)?;
        let mut record: TurnChangeSet = serde_json::from_value(value.clone()).map_err(sql_error)?;
        let legacy: CommitState = serde_json::from_value(
            value
                .get("commitState")
                .cloned()
                .ok_or("legacy capture has no commit state")?,
        )
        .map_err(sql_error)?;
        if legacy != CommitState::Idle {
            let commit_id = format!(
                "changeset-{:x}",
                Sha256::digest(record.change_set_id.as_str())
            );
            let after = record
                .after_tree
                .clone()
                .ok_or("legacy commit has no sealed tree")?;
            let publication = match &legacy {
                CommitState::Committed { object_id } => TurnPublication::Receipt {
                    object_id: object_id.clone(),
                },
                CommitState::Queued
                | CommitState::Committing
                | CommitState::Conflict { .. }
                | CommitState::Failed { .. } => TurnPublication::MigratedDelta {
                    before_tree: record.before_tree.clone(),
                    after_tree: after.clone(),
                },
                CommitState::Idle
                | CommitState::PartiallyCommitted { .. }
                | CommitState::Recovering { .. }
                | CommitState::RecoveryUnavailable { .. } => {
                    return Err("unexpected legacy commit state".into());
                }
            };
            let state = match legacy {
                CommitState::Queued => TurnCommitState::Queued,
                CommitState::Committing => TurnCommitState::Publishing,
                CommitState::Committed { object_id } => TurnCommitState::Committed { object_id },
                CommitState::Conflict { paths, .. } => TurnCommitState::Conflict {
                    paths,
                    message: "migrated publication conflict".into(),
                },
                CommitState::Failed { message } => TurnCommitState::Failed { message },
                CommitState::Idle
                | CommitState::PartiallyCommitted { .. }
                | CommitState::Recovering { .. }
                | CommitState::RecoveryUnavailable { .. } => {
                    return Err("unexpected legacy commit state".into());
                }
            };
            let message = record
                .draft_message
                .clone()
                .ok_or("legacy commit has no frozen message")?;
            let commit = TurnCommitRecord {
                commit_id,
                session_id: record.session_id.clone(),
                thread_id: record.thread_id.clone(),
                repository_id: record.repository_id.clone(),
                target_branch: record
                    .target_branch
                    .clone()
                    .ok_or("legacy commit has no target branch")?,
                sources: vec![TurnCommitSource {
                    change_set_id: record.change_set_id.clone(),
                    expected_revision: record.revision,
                    evidence_digest: record.evidence_digest().map_err(sql_error)?.to_string(),
                    before_tree: record.before_tree.clone(),
                    selected_tree: after,
                    paths: record.files.iter().map(|file| file.path.clone()).collect(),
                }],
                message,
                warnings: record.warnings.clone(),
                publication,
                state,
                revision: 1,
            };
            insert_commit(transaction, &commit)
                .await
                .map_err(sql_error)?;
        }
        record.commit_state = CommitState::Idle;
        sqlx::query("UPDATE turn_change_sets SET record_json = ?1 WHERE change_set_id = ?2")
            .bind(serde_json::to_string(&record).map_err(sql_error)?)
            .bind(record.change_set_id.as_str())
            .execute(&mut *transaction)
            .await
            .map_err(sql_error)?;
    }
    Ok(())
}

pub(super) async fn list_commits(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
) -> Result<Vec<TurnCommitRecord>, TurnChangeStoreError> {
    sqlx::query(
        "SELECT commit_id, revision, record_json FROM turn_commits WHERE thread_id = ?1 ORDER BY rowid",
    ).bind(thread_id.as_str()).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
            Ok((
                row.try_get::<String,_>(0)?,
                row.try_get::<i64,_>(1)?,
                row.try_get::<String,_>(2)?,
            ))
        }))
        .map_err(storage)?
        .map(|row| {
            let (id, revision, json) = row.map_err(storage)?;
            decode_commit(&id, revision, &json)
        })
        .collect()
}

fn decode_commit(
    id: &str,
    revision: i64,
    json: &str,
) -> Result<TurnCommitRecord, TurnChangeStoreError> {
    let record: TurnCommitRecord = serde_json::from_str(json).map_err(storage)?;
    if record.commit_id != id || record.revision != from_sql_integer(revision).map_err(storage)? {
        return Err(storage("commit row identity disagrees with its record"));
    }
    Ok(record)
}

async fn load_commit(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<TurnCommitRecord, TurnChangeStoreError> {
    let row = sqlx::query("SELECT revision, record_json FROM turn_commits WHERE commit_id = ?1")
        .bind(&id)
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((row.try_get::<i64, _>(0)?, row.try_get::<String, _>(1)?))
        })
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage)?
        .ok_or_else(|| TurnChangeStoreError::NotFound(id.into()))?;
    decode_commit(id, row.0, &row.1)
}

async fn insert_commit(
    connection: &mut sqlx::SqliteConnection,
    record: &TurnCommitRecord,
) -> Result<(), TurnChangeStoreError> {
    sqlx::query(
        "INSERT INTO turn_commits (commit_id, thread_id, revision, record_json) VALUES (?1, ?2, ?3, ?4)",
    ).bind(&record.commit_id).bind(record.thread_id.as_str()).bind(to_sql_integer(record.revision).map_err(storage)?).bind(serde_json::to_string(record).map_err(storage)?).execute(&mut *connection).await.map_err(storage)?;
    Ok(())
}

async fn replayed(
    transaction: &mut sqlx::SqliteConnection,
    id: &str,
    fingerprint: &str,
) -> Result<bool, TurnChangeStoreError> {
    let previous =
        sqlx::query("SELECT fingerprint FROM turn_change_commands WHERE command_id = ?1")
            .bind(&id)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            .fetch_optional(&mut *transaction)
            .await
            .map_err(storage)?;
    match previous {
        Some(previous) if previous == fingerprint => Ok(true),
        Some(_) => Err(TurnChangeStoreError::CommandConflict(id.into())),
        None => Ok(false),
    }
}

async fn receipt(
    transaction: &mut sqlx::SqliteConnection,
    id: &str,
    fingerprint: &str,
    response: &str,
) -> Result<(), TurnChangeStoreError> {
    sqlx::query(
        "INSERT INTO turn_change_commands (command_id, fingerprint, response_json) VALUES (?1, ?2, ?3)",
    ).bind(&id).bind(&fingerprint).bind(&response).execute(&mut *transaction).await.map_err(storage)?;
    Ok(())
}

async fn install_commit(
    transaction: &mut sqlx::SqliteConnection,
    expected: u64,
    record: &TurnCommitRecord,
) -> Result<Vec<TurnChangeSet>, TurnChangeStoreError> {
    let updated = sqlx::query(
        "UPDATE turn_commits SET revision = ?1, record_json = ?2 WHERE commit_id = ?3 AND revision = ?4",
    ).bind(to_sql_integer(record.revision).map_err(storage)?).bind(serde_json::to_string(record).map_err(storage)?).bind(&record.commit_id).bind(to_sql_integer(expected).map_err(storage)?).execute(&mut *transaction).await.map(|result| result.rows_affected()).map_err(storage)?;
    if updated != 1 {
        return Err(TurnChangeStoreError::RevisionConflict {
            expected,
            actual: load_commit(transaction, &record.commit_id).await?.revision,
        });
    }
    let commits = list_commits(transaction, &record.thread_id).await?;
    let mut updates = Vec::new();
    for source in &record.sources {
        let json = sqlx::query("SELECT record_json FROM turn_change_sets WHERE change_set_id = ?1")
            .bind(source.change_set_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage)?;
        let mut capture: TurnChangeSet = serde_json::from_str(&json).map_err(storage)?;
        capture.revision = capture
            .revision
            .checked_add(1)
            .ok_or_else(|| storage("Turn revision overflow"))?;
        sqlx::query(
            "UPDATE turn_change_sets SET revision = ?1, record_json = ?2 WHERE change_set_id = ?3",
        )
        .bind(to_sql_integer(capture.revision).map_err(storage)?)
        .bind(serde_json::to_string(&capture).map_err(storage)?)
        .bind(capture.change_set_id.as_str())
        .execute(&mut *transaction)
        .await
        .map_err(storage)?;
        git_turn_changes::derive_commit_progress(&mut capture, &commits);
        updates.push(capture);
    }
    Ok(updates)
}

#[async_trait::async_trait]
impl TurnCommitStore for SqliteTurnChangeStore {
    async fn list_commits(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<TurnCommitRecord>, TurnChangeStoreError> {
        list_commits(&mut *self.connection.lock().await, thread_id).await
    }
    async fn load_commit(&self, commit_id: &str) -> Result<TurnCommitRecord, TurnChangeStoreError> {
        load_commit(&mut *self.connection.lock().await, commit_id).await
    }
    async fn save_preview(
        &self,
        record: &TurnCommitRecord,
        command_id: &str,
        fingerprint: &str,
        response: &str,
    ) -> Result<(), TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        if replayed(&mut transaction, command_id, fingerprint).await? {
            return Ok(());
        }
        if record.state != TurnCommitState::Preview || record.revision != 1 {
            return Err(storage("new commit must be a preview"));
        }
        insert_commit(&mut transaction, record).await?;
        receipt(&mut transaction, command_id, fingerprint, response).await?;
        transaction.commit().await.map_err(storage)
    }
    async fn queue_publication(
        &self,
        commit_id: &str,
        command_id: &str,
        fingerprint: &str,
        response: &str,
    ) -> Result<Vec<TurnChangeSet>, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        if replayed(&mut transaction, command_id, fingerprint).await? {
            return Ok(Vec::new());
        }
        let record = load_commit(&mut transaction, commit_id).await?;
        if matches!(record.state, TurnCommitState::Recovering { .. }) {
            // The existing record already reserves the selection. Only record the retry command;
            // the worker will recheck the current state under the repository operation lock.
            receipt(&mut transaction, command_id, fingerprint, response).await?;
            transaction.commit().await.map_err(storage)?;
            return Ok(Vec::new());
        }
        let mut captures = Vec::with_capacity(record.sources.len());
        for source in &record.sources {
            let json =
                sqlx::query("SELECT record_json FROM turn_change_sets WHERE change_set_id = ?1")
                    .bind(source.change_set_id.as_str())
                    .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
                    .fetch_one(&mut *transaction)
                    .await
                    .map_err(storage)?;
            captures.push(serde_json::from_str::<TurnChangeSet>(&json).map_err(storage)?);
        }
        let expected = record.revision;
        let record = git_turn_changes::queued_publication(
            &record,
            &captures,
            &list_commits(&mut transaction, &record.thread_id).await?,
        )?;
        let updates = install_commit(&mut transaction, expected, &record).await?;
        receipt(&mut transaction, command_id, fingerprint, response).await?;
        transaction.commit().await.map_err(storage)?;
        Ok(updates)
    }
    async fn update_publication(
        &self,
        expected_revision: u64,
        record: &TurnCommitRecord,
    ) -> Result<Vec<TurnChangeSet>, TurnChangeStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let current = load_commit(&mut transaction, &record.commit_id).await?;
        git_turn_changes::validate_publication_update(&current, expected_revision, record)?;
        let updates = install_commit(&mut transaction, expected_revision, record).await?;
        transaction.commit().await.map_err(storage)?;
        Ok(updates)
    }
}

fn storage(error: impl std::fmt::Display) -> TurnChangeStoreError {
    TurnChangeStoreError::Storage(sql_error(error))
}
