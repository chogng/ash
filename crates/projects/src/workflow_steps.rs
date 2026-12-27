//! One-shot rules have their own revisions. A claim freezes dispatch parameters
//! before any session, team or issue call and is recoverable by the profile host.
use crate::{WorkflowCatalog, WorkflowError};
use ash_protocol::{
    CommandId, WorkflowDispatch, WorkflowEvidence, WorkflowId, WorkflowRecord, WorkflowStepRule,
    WorkflowTarget,
};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqliteConnection};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowObservation {
    pub version: String,
    pub ci_binding: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ci_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actions: Option<ash_protocol::WorkflowActionsEvidence>,
    pub report_digest: Option<String>,
    pub checks: ash_protocol::WorkflowVerification,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowStep {
    pub id: CommandId,
    pub workflow_id: WorkflowId,
    pub revision: u64,
    pub rule: WorkflowStepRule,
    pub evidence: Option<WorkflowEvidence>,
    #[serde(default)]
    pub observation: Option<WorkflowObservation>,
    #[serde(default)]
    pub accepted_checks: Option<String>,
    #[serde(default)]
    pub repair: WorkflowRepair,
    #[serde(default)]
    pub publication: WorkflowPublication,
    pub notified: bool,
    pub confirmed: bool,
    pub dispatch: Option<WorkflowDispatch>,
    pub target: Option<WorkflowTarget>,
    pub blocked: bool,
    pub detached: bool,
    pub cancelled: bool,
}

/// Publication is pinned to the first verified PR attachment and authorization.
/// Persist intents before writes. A lost reply must never submit the same action twice.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowPublication {
    pub authorized_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviewers: Vec<String>,
    pub review_request_head: Option<String>,
    pub review_started_ms: Option<u64>,
    #[serde(default)]
    pub requesting_review: bool,
    pub checkout: Option<String>,
    pub push_attempt: Option<u8>,
    pub pushed: Option<String>,
    pub confirm_merge: Option<String>,
    pub confirmed_merge: Option<String>,
    pub merge_notified: bool,
    pub merging: Option<String>,
    pub merged: Option<String>,
}

/// A claim is recorded before touching the upstream. Only the correlated turn
/// can replace the previous evidence. Attempts survive restarts and rechecks.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowRepair {
    pub attempts: u8,
    #[serde(default)]
    pub failed_heads: Vec<String>,
    #[serde(default)]
    pub report_id: Option<CommandId>,
    pub pending: Option<WorkflowRepairAttempt>,
    pub waiting_since_ms: Option<u64>,
    pub intervention: Option<ash_protocol::WorkflowIntervention>,
    pub notified: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowRepairAttempt {
    pub turns: Vec<ash_protocol::TurnId>,
    pub command: CommandId,
    pub started_ms: u64,
}

impl WorkflowStep {
    pub fn new(workflow_id: WorkflowId, id: CommandId, rule: WorkflowStepRule) -> Self {
        Self {
            id,
            workflow_id,
            revision: 1,
            rule,
            evidence: None,
            observation: None,
            accepted_checks: None,
            repair: WorkflowRepair::default(),
            publication: WorkflowPublication::default(),
            notified: false,
            confirmed: false,
            dispatch: None,
            target: None,
            blocked: false,
            detached: false,
            cancelled: false,
        }
    }

    pub fn linked(&self, main: &WorkflowRecord) -> bool {
        let projects = &main.definition.project_ids;
        let includes = |id: &str| projects.iter().any(|project| project.as_str() == id);
        !self.detached
            && self
                .rule
                .sources()
                .all(|s| main.definition.targets.contains(s))
            && self
                .rule
                .report_file
                .as_ref()
                .is_none_or(|file| projects.contains(&file.project_id))
            && match &self.rule.destination {
                ash_protocol::WorkflowDestination::Session { project_id, .. } => {
                    project_id.as_ref().is_none_or(|id| projects.contains(id))
                }
                ash_protocol::WorkflowDestination::Issue { project_id, .. } => {
                    includes(project_id.as_str())
                }
                _ => false,
            }
    }
}

impl WorkflowCatalog {
    pub async fn steps(&self, id: &WorkflowId) -> Result<Vec<WorkflowStep>, WorkflowError> {
        read_steps(&mut *self.0.lock().await, id).await
    }

    pub async fn pending_steps(&self) -> Result<Vec<WorkflowStep>, WorkflowError> {
        let rows = sqlx::query_scalar::<_, String>("SELECT step_json FROM project_workflow_steps WHERE cancelled = 0 AND dispatched = 0 ORDER BY rowid")
            .fetch_all(&mut *self.0.lock().await).await?;
        Ok(rows
            .into_iter()
            .map(|json| serde_json::from_str(&json))
            .collect::<Result<_, _>>()?)
    }

    pub async fn insert_step(
        &self,
        main: &WorkflowRecord,
        step: &WorkflowStep,
    ) -> Result<(), WorkflowError> {
        if main.workflow_id != step.workflow_id || !step.linked(main) {
            return Err(WorkflowError::Invalid);
        }
        let rule = &step.rule;
        // Retain the phase-four key for single sources. Membership, not picker order,
        // determines the identity of a joint handoff.
        let identity = if rule.sources().count() == 1 {
            serde_json::to_string(&(&rule.source, &rule.destination, rule.objective.trim()))?
        } else {
            let mut sources = rule
                .sources()
                .map(serde_json::to_string)
                .collect::<Result<Vec<_>, _>>()?;
            sources.sort();
            serde_json::to_string(&(sources, &rule.destination, rule.objective.trim()))?
        };
        let mut db = self.0.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let inserted = sqlx::query("INSERT OR IGNORE INTO project_workflow_steps(step_id, workflow_id, identity, revision, step_json)
            SELECT ?, workflow_id, ?, 1, ? FROM project_workflows WHERE workflow_id = ? AND revision = ?
            AND (SELECT COUNT(*) FROM project_workflow_steps WHERE workflow_id = ? AND cancelled = 0) < 256")
            .bind(step.id.as_str()).bind(identity).bind(serde_json::to_string(step)?)
            .bind(main.workflow_id.as_str()).bind(main.revision as i64).bind(main.workflow_id.as_str())
            .execute(&mut *tx).await?;
        if inserted.rows_affected() == 0 {
            let previous = sqlx::query_scalar::<_, String>(
                "SELECT step_json FROM project_workflow_steps WHERE step_id = ?",
            )
            .bind(step.id.as_str())
            .fetch_optional(&mut *tx)
            .await?;
            let previous: WorkflowStep =
                serde_json::from_str(&previous.ok_or(WorkflowError::Conflict)?)?;
            if previous.rule != step.rule || previous.workflow_id != step.workflow_id {
                return Err(WorkflowError::Conflict);
            }
        }
        tx.commit().await?;
        Ok(())
    }

    /// A pause, unlink, second window or another host winning the claim invalidates this snapshot.
    pub async fn save_step(
        &self,
        step: &mut WorkflowStep,
        workflow_revision: u64,
    ) -> Result<(), WorkflowError> {
        let mut changed = step.clone();
        changed.revision += 1;
        let result = sqlx::query("UPDATE project_workflow_steps SET revision = revision + 1, step_json = ?, cancelled = ?, dispatched = ?
            WHERE step_id = ? AND workflow_id = ? AND revision = ? AND cancelled = 0 AND dispatched = 0
            AND EXISTS(SELECT 1 FROM project_workflows w WHERE w.workflow_id = project_workflow_steps.workflow_id AND w.revision = ?)")
            .bind(serde_json::to_string(&changed)?).bind(step.cancelled).bind(step.target.is_some())
            .bind(step.id.as_str()).bind(step.workflow_id.as_str()).bind(step.revision as i64)
            .bind(workflow_revision as i64).execute(&mut *self.0.lock().await).await?;
        if result.rows_affected() == 0 {
            return Err(WorkflowError::Conflict);
        }
        *step = changed;
        Ok(())
    }
}

async fn read_steps(
    db: &mut SqliteConnection,
    id: &WorkflowId,
) -> Result<Vec<WorkflowStep>, WorkflowError> {
    let rows = sqlx::query_scalar::<_, String>("SELECT step_json FROM project_workflow_steps WHERE workflow_id = ? AND cancelled = 0 ORDER BY rowid")
        .bind(id.as_str()).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|json| serde_json::from_str(&json))
        .collect::<Result<_, _>>()?)
}

/// Removing then re-linking a target cannot silently restore an old authorization.
pub(crate) async fn detach_steps(
    db: &mut SqliteConnection,
    main: &WorkflowRecord,
) -> Result<(), WorkflowError> {
    for mut step in read_steps(db, &main.workflow_id).await? {
        if step.detached || step.linked(main) {
            continue;
        }
        step.detached = true;
        step.revision += 1;
        sqlx::query("UPDATE project_workflow_steps SET revision = revision + 1, step_json = ? WHERE step_id = ?")
            .bind(serde_json::to_string(&step)?).bind(step.id.as_str()).execute(&mut *db).await?;
    }
    Ok(())
}
