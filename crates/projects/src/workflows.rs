//! Profile-wide workflow membership. Project membership and task execution stay independent.
use ash_protocol::CommandId;
use ash_protocol::SessionId;
use ash_protocol::WorkflowDefinition;
use ash_protocol::WorkflowDispatch;
use ash_protocol::WorkflowId;
use ash_protocol::WorkflowProposal;
use ash_protocol::WorkflowRecord;
use ash_protocol::WorkflowTarget;
use ash_sqlite::Database;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use sqlx::Connection;
use sqlx::SqliteConnection;
use std::collections::BTreeSet;
use std::sync::Arc;

pub(crate) const MIGRATOR: Migrator<'_> = Migrator::new(
    "project-workflows",
    &[
        Migration::sql(1, include_str!("../migrations/workflows/0001_catalog.sql")),
        Migration::sql(2, include_str!("../migrations/workflows/0002_dispatch.sql")),
        Migration::sql(3, include_str!("../migrations/workflows/0003_steps.sql")),
    ],
);

pub struct WorkflowCatalog(pub(crate) Arc<Database>);

#[derive(Debug, thiserror::Error)]
pub enum WorkflowError {
    #[error("Invalid workflow definition")]
    Invalid,
    #[error("Workflow revision or command conflict")]
    Conflict,
    #[error("Workflow storage failed: {0}")]
    Storage(#[from] sqlx::Error),
    #[error("Invalid workflow record: {0}")]
    Record(#[from] serde_json::Error),
}

impl WorkflowCatalog {
    pub fn validate(definition: &WorkflowDefinition) -> Result<(), WorkflowError> {
        let mut sessions = BTreeSet::new();
        let mut jobs = BTreeSet::new();
        if definition.name.trim().is_empty()
            || definition.name.len() > 512
            || definition.goal.len() > 8192
            || definition.project_ids.len() > 64
            || definition.project_ids.iter().collect::<BTreeSet<_>>().len()
                != definition.project_ids.len()
            || definition.targets.len() > 256
            || definition.targets.iter().any(|target| match target {
                WorkflowTarget::Session { session_id, .. } => !sessions.insert(session_id),
                WorkflowTarget::Issue { job_id, .. } => {
                    job_id.trim().is_empty() || job_id.len() > 1024 || !jobs.insert(job_id)
                }
            })
        {
            return Err(WorkflowError::Invalid);
        }
        Ok(())
    }

    pub async fn list(&self) -> Result<Vec<WorkflowRecord>, WorkflowError> {
        sqlx::query_scalar::<_, String>(
            "SELECT record_json FROM project_workflows ORDER BY rowid DESC",
        )
        .fetch_all(&mut *self.0.lock().await)
        .await?
        .into_iter()
        .map(|row| Ok(serde_json::from_str(&row)?))
        .collect()
    }

    pub async fn for_session(
        &self,
        session: &SessionId,
    ) -> Result<Option<WorkflowRecord>, WorkflowError> {
        let row = sqlx::query_scalar::<_, String>(
            "SELECT record_json FROM project_workflows WHERE session_id = ?",
        )
        .bind(session.as_str())
        .fetch_optional(&mut *self.0.lock().await)
        .await?;
        Ok(row.map(|row| serde_json::from_str(&row)).transpose()?)
    }

    pub async fn read(&self, id: &WorkflowId) -> Result<Option<WorkflowRecord>, WorkflowError> {
        let row = sqlx::query_scalar::<_, String>(
            "SELECT record_json FROM project_workflows WHERE workflow_id = ?",
        )
        .bind(id.as_str())
        .fetch_optional(&mut *self.0.lock().await)
        .await?;
        Ok(row.map(|row| serde_json::from_str(&row)).transpose()?)
    }

    pub async fn receipt(
        &self,
        command: &CommandId,
    ) -> Result<Option<WorkflowRecord>, WorkflowError> {
        receipt(&mut *self.0.lock().await, command).await
    }

    /// Compare and swap the definition without allowing a replacement main conversation.
    /// The return value distinguishes a new commit from an identical replay.
    pub async fn commit(
        &self,
        command: &CommandId,
        record: &WorkflowRecord,
    ) -> Result<bool, WorkflowError> {
        Self::validate(&record.definition)?;
        if record.revision == 0 || record.definition.targets.iter().any(|target|
            matches!(target, WorkflowTarget::Session { session_id, .. } if session_id == &record.session_id)) {
            return Err(WorkflowError::Invalid);
        }
        let mut connection = self.0.lock().await;
        let mut tx = connection.begin_with("BEGIN IMMEDIATE").await?;
        if let Some(previous) = receipt(&mut tx, command).await? {
            return if previous == *record {
                Ok(false)
            } else {
                Err(WorkflowError::Conflict)
            };
        }
        let json = serde_json::to_string(record)?;
        let revision = i64::try_from(record.revision).map_err(|_| WorkflowError::Invalid)?;
        let result = if revision == 1 {
            sqlx::query("INSERT INTO project_workflows(workflow_id, session_id, revision, record_json) VALUES (?, ?, 1, ?) ON CONFLICT DO NOTHING")
                .bind(record.workflow_id.as_str()).bind(record.session_id.as_str()).bind(&json)
                .execute(&mut *tx).await?
        } else {
            sqlx::query("UPDATE project_workflows SET revision = ?, record_json = ? WHERE workflow_id = ? AND revision = ? AND session_id = ? AND json_extract(record_json, '$.threadId') = ?")
                .bind(revision).bind(&json).bind(record.workflow_id.as_str()).bind(revision - 1)
                .bind(record.session_id.as_str()).bind(record.thread_id.as_str())
                .execute(&mut *tx).await?
        };
        if result.rows_affected() != 1 {
            return Err(WorkflowError::Conflict);
        }
        if revision > 1 {
            crate::workflow_steps::detach_steps(&mut tx, record).await?;
        }
        sqlx::query("INSERT INTO project_workflow_commands(command_id, record_json) VALUES (?, ?)")
            .bind(command.as_str())
            .bind(json)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(true)
    }
}

async fn receipt(
    connection: &mut SqliteConnection,
    command: &CommandId,
) -> Result<Option<WorkflowRecord>, WorkflowError> {
    let row = sqlx::query_scalar::<_, String>(
        "SELECT record_json FROM project_workflow_commands WHERE command_id = ?",
    )
    .bind(command.as_str())
    .fetch_optional(connection)
    .await?;
    Ok(row.map(|row| serde_json::from_str(&row)).transpose()?)
}

#[derive(Default)]
pub struct WorkflowActivity {
    pub proposals: Vec<WorkflowProposal>,
    pub pending: Vec<WorkflowDispatch>,
    pub dispatched: Vec<(WorkflowDispatch, WorkflowTarget)>,
}

impl WorkflowCatalog {
    pub async fn propose(
        &self,
        id: &WorkflowId,
        proposal: &WorkflowProposal,
    ) -> Result<(), WorkflowError> {
        let json = serde_json::to_string(proposal)?;
        let mut db = self.0.lock().await;
        let result = sqlx::query("INSERT INTO project_workflow_dispatch(command_id, workflow_id, proposal_json)
            SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM project_workflow_dispatch WHERE workflow_id = ? AND dismissed = 0 AND target_json IS NULL) < 32
            ON CONFLICT DO NOTHING")
            .bind(proposal.command_id.as_str()).bind(id.as_str()).bind(&json).bind(id.as_str()).execute(&mut *db).await?;
        if result.rows_affected() == 0 && sqlx::query_scalar::<_, i64>("SELECT 1 FROM project_workflow_dispatch WHERE command_id = ? AND workflow_id = ? AND proposal_json = ?")
            .bind(proposal.command_id.as_str()).bind(id.as_str()).bind(json).fetch_optional(&mut *db).await?.is_none() {
            return Err(WorkflowError::Conflict);
        }
        Ok(())
    }

    pub async fn dismiss(&self, id: &WorkflowId, command: &CommandId) -> Result<(), WorkflowError> {
        let result = sqlx::query("UPDATE project_workflow_dispatch SET dismissed = 1 WHERE workflow_id = ? AND command_id = ? AND request_json IS NULL")
            .bind(id.as_str()).bind(command.as_str()).execute(&mut *self.0.lock().await).await?;
        if result.rows_affected() == 0 {
            return Err(WorkflowError::Conflict);
        }
        Ok(())
    }

    pub async fn activity(&self, id: &WorkflowId) -> Result<WorkflowActivity, WorkflowError> {
        let rows = sqlx::query_as::<_, (Option<String>, Option<String>, Option<String>)>(
            "SELECT proposal_json, request_json, target_json FROM project_workflow_dispatch
             WHERE workflow_id = ? AND dismissed = 0 ORDER BY confirmed_order DESC, rowid DESC",
        )
        .bind(id.as_str())
        .fetch_all(&mut *self.0.lock().await)
        .await?;
        let mut activity = WorkflowActivity::default();
        for (proposal, request, target) in rows {
            if let Some(request) = request {
                let request = serde_json::from_str(&request)?;
                if let Some(target) = target {
                    activity
                        .dispatched
                        .push((request, serde_json::from_str(&target)?));
                } else {
                    activity.pending.push(request);
                }
            } else if let Some(proposal) = proposal {
                activity.proposals.push(serde_json::from_str(&proposal)?);
            }
        }
        Ok(activity)
    }

    /// Atomically freezes the confirmed request. Only the first attempt needs the original
    /// revision. A replay continues the exact command, even after unrelated catalog edits.
    pub async fn reserve(
        &self,
        request: &WorkflowDispatch,
        directory: Option<&str>,
    ) -> Result<(), WorkflowError> {
        let json = serde_json::to_string(request)?;
        let mut db = self.0.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query_as::<_, (String, Option<String>, bool)>("SELECT workflow_id, request_json, dismissed FROM project_workflow_dispatch WHERE command_id = ?")
            .bind(request.command_id.as_str()).fetch_optional(&mut *tx).await?;
        if let Some((owner, previous, dismissed)) = row {
            if owner != request.workflow_id.as_str() || dismissed {
                return Err(WorkflowError::Conflict);
            }
            if let Some(previous) = previous {
                return if previous == json {
                    Ok(())
                } else {
                    Err(WorkflowError::Conflict)
                };
            }
        }
        let revision =
            i64::try_from(request.expected_revision).map_err(|_| WorkflowError::Invalid)?;
        // Proposals may be confirmed in a different order than they were suggested.
        // Allocate the sequence once under the same write lock as the reservation.
        let result = sqlx::query("INSERT OR IGNORE INTO project_workflow_dispatch(command_id, workflow_id, request_json, directory, confirmed_order)
            SELECT ?, w.workflow_id, ?, ?, (SELECT COALESCE(MAX(confirmed_order), 0) + 1
                FROM project_workflow_dispatch WHERE workflow_id = w.workflow_id)
            FROM project_workflows AS w WHERE w.workflow_id = ? AND w.revision = ?
            ON CONFLICT(command_id) DO UPDATE SET request_json = excluded.request_json,
                directory = excluded.directory, confirmed_order = excluded.confirmed_order")
            .bind(request.command_id.as_str()).bind(json).bind(directory).bind(request.workflow_id.as_str()).bind(revision)
            .execute(&mut *tx).await.map_err(|e| if e.as_database_error().is_some_and(|e| e.is_unique_violation()) { WorkflowError::Conflict } else { e.into() })?;
        if result.rows_affected() != 1 {
            return Err(WorkflowError::Conflict);
        }
        tx.commit().await?;
        Ok(())
    }

    /// Record the receipt and merge the reference in one transaction. Replaying an old
    /// command after unlinking never adds the target back.
    pub async fn finish(
        &self,
        request: &WorkflowDispatch,
        target: &WorkflowTarget,
    ) -> Result<(), WorkflowError> {
        let mut db = self.0.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let receipt = sqlx::query("UPDATE project_workflow_dispatch SET target_json = ? WHERE workflow_id = ? AND command_id = ? AND request_json = ? AND target_json IS NULL")
            .bind(serde_json::to_string(target)?).bind(request.workflow_id.as_str()).bind(request.command_id.as_str()).bind(serde_json::to_string(request)?)
            .execute(&mut *tx).await?;
        if receipt.rows_affected() == 0 {
            let existing = sqlx::query_scalar::<_, String>("SELECT target_json FROM project_workflow_dispatch WHERE command_id = ? AND request_json = ? AND target_json IS NOT NULL")
                .bind(request.command_id.as_str()).bind(serde_json::to_string(request)?).fetch_optional(&mut *tx).await?;
            if existing.as_deref() != Some(&serde_json::to_string(target)?) {
                return Err(WorkflowError::Conflict);
            }
            return Ok(());
        }
        if !matches!(
            request.destination,
            ash_protocol::WorkflowDestination::Append { .. }
        ) {
            let mut record: WorkflowRecord = serde_json::from_str(
                &sqlx::query_scalar::<_, String>(
                    "SELECT record_json FROM project_workflows WHERE workflow_id = ?",
                )
                .bind(request.workflow_id.as_str())
                .fetch_one(&mut *tx)
                .await?,
            )?;
            if !record.definition.targets.contains(target) {
                record.definition.targets.push(target.clone());
                Self::validate(&record.definition)?;
                record.revision += 1;
                sqlx::query("UPDATE project_workflows SET revision = revision + 1, record_json = ? WHERE workflow_id = ?")
                    .bind(serde_json::to_string(&record)?).bind(request.workflow_id.as_str()).execute(&mut *tx).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }
}
