use crate::AutomationError;
use crate::next_occurrence;
use crate::validate_definition;
use ash_protocol::Automation;
use ash_protocol::AutomationDefinition;
use ash_protocol::AutomationRun;
use ash_protocol::AutomationRunStatus;
use ash_protocol::AutomationSchedule;
use ash_protocol::AutomationSession;
use ash_protocol::AutomationStatus;
use ash_protocol::UnixMillis;
use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use std::path::Path;

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "automation",
    &[ash_sqlite::Migration::sql(
        1,
        include_str!("../migrations/0001_automations.sql"),
    )],
);

/// A version-checked plan write. Revision zero creates a plan; every write has a stable receipt.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AutomationWrite {
    pub command_id: String,
    pub id: String,
    pub expected_revision: u64,
    pub definition: AutomationDefinition,
    pub status: AutomationStatus,
}

/// Visibility of plan definitions and the immutable definitions captured by runs.
#[derive(Clone, Copy)]
pub enum AutomationScope {
    WithWorkflows,
    Profile,
    CodeOnly,
}

impl AutomationScope {
    pub fn allows(self, session: &AutomationSession) -> bool {
        match self {
            Self::WithWorkflows => true,
            Self::Profile => !matches!(session, AutomationSession::Workflow { .. }),
            Self::CodeOnly => matches!(
                session,
                AutomationSession::New | AutomationSession::Continue { .. }
            ),
        }
    }

    fn check(self, session: &AutomationSession) -> Result<(), AutomationError> {
        if self.allows(session) {
            Ok(())
        } else {
            Err(AutomationError::NotFound)
        }
    }
}

/// Profile-owned plan, run and command storage. Every mutating operation is transactional.
pub struct AutomationStore {
    connection: Database,
}

impl AutomationStore {
    pub async fn open(path: &Path) -> Result<Self, AutomationError> {
        let connection = Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(AutomationError::StorageInitialization)?;
        connection
            .migrate(&MIGRATOR)
            .await
            .map_err(AutomationError::StorageInitialization)?;
        Ok(Self { connection })
    }

    pub async fn list(&self) -> Result<Vec<Automation>, AutomationError> {
        let mut connection = self.connection.lock().await;
        plans(&mut connection).await
    }

    pub async fn get(&self, id: &str) -> Result<Option<Automation>, AutomationError> {
        let mut connection = self.connection.lock().await;
        plan(&mut connection, id).await
    }

    pub async fn write(
        &self,
        request: &AutomationWrite,
        now: UnixMillis,
    ) -> Result<Automation, AutomationError> {
        validate_id(&request.id)?;
        validate_id(&request.command_id)?;
        validate_definition(&request.definition)?;
        if request.expected_revision >= 9_007_199_254_740_991 {
            return Err(AutomationError::Conflict);
        }
        let payload = serde_json::to_string(request)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        if let Some(result) = replay(&mut transaction, &request.command_id, &payload).await? {
            return decode_plan(&result);
        }
        let previous = plan(&mut transaction, &request.id).await?;
        let deleted: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM automation_deleted WHERE id = ?1)")
                .bind(&request.id)
                .fetch_one(&mut *transaction)
                .await?;
        if deleted {
            return Err(AutomationError::Conflict);
        }
        if previous.as_ref().map_or(0, |plan| plan.revision) != request.expected_revision {
            return Err(AutomationError::Conflict);
        }
        if previous.as_ref().is_some_and(|plan| {
            matches!(plan.definition.session, AutomationSession::Workflow { .. })
                != matches!(
                    request.definition.session,
                    AutomationSession::Workflow { .. }
                )
                || (plan.definition.session == AutomationSession::NewChat)
                    != (request.definition.session == AutomationSession::NewChat)
        }) {
            return Err(AutomationError::Invalid(
                "cannot change the session kind of an existing plan".into(),
            ));
        }
        if previous
            .as_ref()
            .is_some_and(|plan| plan.definition.condition.is_some())
            && request.definition.condition.is_none()
        {
            return Err(AutomationError::Invalid(
                "cannot remove a provider condition".into(),
            ));
        }
        if let Some(binding) = previous.as_ref().and_then(artifact_binding)
            && artifact_binding_for_condition(request.definition.condition.as_ref())
                != Some(binding)
        {
            return Err(AutomationError::Invalid(
                "cannot change the artifact binding of an existing plan".into(),
            ));
        }
        if previous.is_none() && plans(&mut transaction).await?.len() >= 1_000 {
            return Err(AutomationError::Invalid(
                "profile plan limit reached".into(),
            ));
        }
        let next_run_at = if request.status == AutomationStatus::Paused {
            None
        } else {
            let next = next_occurrence(&request.definition.schedule, now)?;
            if next.is_none() && !matches!(request.definition.schedule, AutomationSchedule::Manual)
            {
                return Err(AutomationError::Invalid(
                    "schedule has no future occurrence".into(),
                ));
            }
            next
        };
        let plan = Automation {
            id: request.id.clone(),
            revision: request
                .expected_revision
                .checked_add(1)
                .ok_or(AutomationError::Conflict)?,
            definition: request.definition.clone(),
            status: request.status,
            created_at: previous.as_ref().map_or(now, |plan| plan.created_at),
            updated_at: now,
            next_run_at,
        };
        let record = serde_json::to_string(&plan)?;
        sqlx::query(
            "INSERT INTO automation_plans(id, record) VALUES (?1, ?2)             ON
                 CONFLICT(id) DO UPDATE SET record = excluded.record",
        )
        .bind(&plan.id)
        .bind(&record)
        .execute(&mut *transaction)
        .await?;
        // A changed or paused follow-up revokes every old dispatch, including work whose
        // provider read is still in flight. Ordinary scheduled plans retain their pause semantics.
        if previous
            .as_ref()
            .is_some_and(|plan| plan.definition.condition.is_some())
        {
            for mut run in active_runs(&mut transaction).await? {
                if run.automation_id == plan.id {
                    run.status = AutomationRunStatus::Stopping;
                    save_run(&mut transaction, &run).await?;
                }
            }
        }
        receipt(&mut transaction, &request.command_id, &payload, &record).await?;
        transaction.commit().await?;
        Ok(plan)
    }

    pub async fn delete(&self, id: &str, expected_revision: u64) -> Result<(), AutomationError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let Some(plan) = plan(&mut transaction, id).await? else {
            return Ok(());
        };
        if plan.revision != expected_revision {
            return Err(AutomationError::Conflict);
        }
        if has_active_run(&mut transaction, id).await? {
            return Err(AutomationError::Busy);
        }
        sqlx::query("DELETE FROM automation_plans WHERE id = ?1")
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        sqlx::query("INSERT INTO automation_deleted(id) VALUES (?1)")
            .bind(id)
            .execute(&mut *transaction)
            .await?;
        transaction.commit().await?;
        Ok(())
    }

    pub async fn run_now(
        &self,
        id: &str,
        command_id: &str,
        now: UnixMillis,
    ) -> Result<AutomationRun, AutomationError> {
        self.run_now_scoped(id, command_id, now, AutomationScope::Profile)
            .await
    }

    pub async fn run_now_scoped(
        &self,
        id: &str,
        command_id: &str,
        now: UnixMillis,
        scope: AutomationScope,
    ) -> Result<AutomationRun, AutomationError> {
        validate_id(command_id)?;
        let payload = serde_json::to_string(&("run", id))?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let plan = plan(&mut transaction, id).await?;
        if let Some(plan) = &plan {
            scope.check(&plan.definition.session)?;
        }
        if let Some(result) = replay(&mut transaction, command_id, &payload).await? {
            let run = decode_run(&result)?;
            scope.check(&run.definition.session)?;
            return Ok(run);
        }
        let plan = plan.ok_or(AutomationError::NotFound)?;
        if plan.status == AutomationStatus::Paused
            && (artifact_binding(&plan).is_some()
                || matches!(
                    plan.definition.condition,
                    Some(ash_protocol::AutomationCondition::GitHubPullRequestCreation { .. })
                ))
        {
            return Err(AutomationError::Invalid(
                "artifact Autopilot is paused".into(),
            ));
        }
        if has_active_run(&mut transaction, id).await? {
            return Err(AutomationError::Busy);
        }
        let run = new_run(&plan, format!("manual:{command_id}"), now, now);
        insert_run(&mut transaction, &run).await?;
        receipt(
            &mut transaction,
            command_id,
            &payload,
            &serde_json::to_string(&run)?,
        )
        .await?;
        transaction.commit().await?;
        Ok(run)
    }

    /// Creates due runs and advances each plan atomically. `last_checked` belongs to the host
    /// invocation: occurrences before it are missed, while occurrences since it are due now.
    /// Returns whether the transaction advanced any plan.
    pub async fn poll(
        &self,
        last_checked: UnixMillis,
        now: UnixMillis,
    ) -> Result<bool, AutomationError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let mut changed = false;
        for mut plan in plans(&mut transaction).await? {
            let Some(due) = plan.next_run_at.filter(|due| *due <= now) else {
                continue;
            };
            if plan.status != AutomationStatus::Enabled {
                continue;
            }
            let id = format!("scheduled:{}:{}:{}", plan.id, plan.revision, due.get());
            let mut run = new_run(&plan, id, due, now);
            let once = matches!(plan.definition.schedule, AutomationSchedule::Once { .. });
            let expired = crate::schedule::has_ended(&plan.definition.schedule, now)?;
            let missed = expired || (due < last_checked && !once);
            let busy = has_active_run(&mut transaction, &plan.id).await?;
            if missed || busy {
                run.status = AutomationRunStatus::Skipped;
                run.finished_at = Some(now);
                run.message = Some(if busy {
                    "Previous run has not finished".into()
                } else {
                    format!(
                        "Missed scheduled occurrences from {} through {}",
                        due.get(),
                        now.get()
                    )
                });
            }
            insert_run(&mut transaction, &run).await?;
            plan.next_run_at = if once {
                // Consuming a scheduled message must invalidate a concurrent "Send Now"
                // or cancellation based on the pending occurrence.
                if plan.definition.condition.is_none()
                    && matches!(plan.definition.session, AutomationSession::Continue { .. })
                {
                    plan.revision += 1;
                    plan.updated_at = now;
                }
                None
            } else {
                UnixMillis::new(now.get().saturating_add(1))
                    .ok()
                    .map(|from| next_occurrence(&plan.definition.schedule, from))
                    .transpose()?
                    .flatten()
            };
            sqlx::query("UPDATE automation_plans SET record = ?2 WHERE id = ?1")
                .bind(&plan.id)
                .bind(serde_json::to_string(&plan)?)
                .execute(&mut *transaction)
                .await?;
            changed = true;
        }
        transaction.commit().await?;
        Ok(changed)
    }

    /// Reads one run independently of the bounded history page.
    pub async fn get_run(&self, id: &str) -> Result<AutomationRun, AutomationError> {
        let mut connection = self.connection.lock().await;
        load_run(&mut connection, id).await
    }

    /// Returns recent terminal history plus the active run, even when it predates that page.
    pub async fn runs(&self, id: &str, limit: u32) -> Result<Vec<AutomationRun>, AutomationError> {
        let mut connection = self.connection.lock().await;
        let records = sqlx::query_scalar::<_, String>(
            "WITH history AS (                SELECT record, created_at, id FROM
                 automation_runs                WHERE automation_id = ?1 AND active = 0
                 ORDER BY created_at DESC, id DESC LIMIT ?2              )
                 SELECT record FROM (                SELECT record, created_at, id FROM
                 automation_runs                WHERE automation_id = ?1 AND active = 1
                 UNION ALL                SELECT record, created_at, id FROM history
                 ) ORDER BY created_at DESC, id DESC",
        )
        .bind(id)
        .bind(limit.clamp(1, 100))
        .fetch_all(&mut *connection)
        .await?;
        records
            .into_iter()
            .map(|record| decode_run(&record))
            .collect()
    }

    /// Limits repair turns even after older runs leave the visible history page. A new
    /// head resets the no-progress budget. Duplicate evidence never claims a second event.
    pub async fn agent_merge_repair_budget_exhausted(
        &self,
        id: &str,
        revision: u64,
        head: &str,
    ) -> Result<bool, AutomationError> {
        let mut connection = self.connection.lock().await;
        let revision = i64::try_from(revision)
            .map_err(|_| AutomationError::Invalid("revision out of range".into()))?;
        Ok(sqlx::query_scalar(
            "SELECT COUNT(*) >= 20 OR COUNT(CASE WHEN json_extract(json_extract(record,
                 '$.event.context'),'$.headCommit')=?3 THEN 1 END) >= 6              FROM
                 automation_runs WHERE automation_id=?1 AND
                 json_extract(record,'$.revision')=?2 AND
                 json_type(record,'$.event')='object'",
        )
        .bind(id)
        .bind(revision)
        .bind(head)
        .fetch_one(&mut *connection)
        .await?)
    }

    pub async fn active_runs(&self) -> Result<Vec<AutomationRun>, AutomationError> {
        let mut connection = self.connection.lock().await;
        active_runs(&mut connection).await
    }

    /// Installs an observation from the execution owner. A stop requested concurrently with an
    /// execution observation remains pending until a terminal result is observed.
    pub async fn observe(&self, observation: &AutomationRun) -> Result<(), AutomationError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let current = load_run(&mut transaction, &observation.id).await?;
        if current.status.is_finished() {
            return Ok(());
        }
        if current.automation_id != observation.automation_id
            || current.definition != observation.definition
            || current.revision != observation.revision
            || current.event != observation.event
        {
            return Err(AutomationError::Conflict);
        }
        let mut updated = observation.clone();
        if current.status == AutomationRunStatus::Stopping && !updated.status.is_finished() {
            updated.status = AutomationRunStatus::Stopping;
        }
        save_run(&mut transaction, &updated).await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Commit the handoff before calling another service. A crash after this point
    /// replays the same run ID, even if the user has since edited the schedule.
    pub async fn admit_workflow(
        &self,
        id: &str,
        now: UnixMillis,
    ) -> Result<AutomationRun, AutomationError> {
        let mut db = self.connection.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let mut run = load_run(&mut tx, id).await?;
        if !matches!(run.definition.session, AutomationSession::Workflow { .. }) {
            return Err(AutomationError::Invalid("not a workflow delivery".into()));
        }
        if run.status.is_finished() || run.started_at.is_some() {
            return Ok(run);
        }
        if run.status == AutomationRunStatus::Stopping {
            run.status = AutomationRunStatus::Stopped;
            run.finished_at = Some(now);
        } else if !plan(&mut tx, &run.automation_id)
            .await?
            .is_some_and(|plan| {
                plan.revision == run.revision
                    && (plan.status == AutomationStatus::Enabled || run.id.starts_with("manual:"))
            })
        {
            run.status = AutomationRunStatus::Skipped;
            run.finished_at = Some(now);
            run.message = Some("The schedule changed before delivery".into());
        } else {
            run.status = AutomationRunStatus::Running;
            run.started_at = Some(now);
        }
        save_run(&mut tx, &run).await?;
        tx.commit().await?;
        Ok(run)
    }

    pub async fn stop_run(&self, id: &str) -> Result<AutomationRun, AutomationError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let mut run = load_run(&mut transaction, id).await?;
        if matches!(run.definition.session, AutomationSession::Workflow { .. })
            && run.started_at.is_some()
        {
            // The receiving task owns cancellation after admission.
            return Ok(run);
        }
        if !run.status.is_finished() {
            run.status = AutomationRunStatus::Stopping;
            save_run(&mut transaction, &run).await?;
        }
        transaction.commit().await?;
        Ok(run)
    }

    /// Reserves an observed event and its prompt context atomically with the durable run.
    /// The subject spans plan IDs and revisions, so two windows cannot duplicate the same effect.
    pub async fn claim_event(
        &self,
        id: &str,
        event: ash_protocol::AutomationEvent,
    ) -> Result<bool, AutomationError> {
        if event.key.is_empty() || event.key.len() > 4_096 || event.context.len() > 100_000 {
            return Err(AutomationError::Invalid("invalid provider event".into()));
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let mut run = load_run(&mut transaction, id).await?;
        if !dispatch_current(&mut transaction, &run).await? {
            return Ok(false);
        }
        if let Some(current) = &run.event {
            return Ok(current == &event);
        }
        let subject = serde_json::to_string(&run.definition.session)?;
        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO automation_events(subject, event_key, run_id) VALUES
                 (?1, ?2, ?3)",
        )
        .bind(subject)
        .bind(&event.key)
        .bind(id)
        .execute(&mut *transaction)
        .await?;
        if inserted.rows_affected() == 0 {
            return Ok(false);
        }
        run.event = Some(event);
        save_run(&mut transaction, &run).await?;
        transaction.commit().await?;
        Ok(true)
    }

    /// Serializes the final dispatch boundary against stop and configuration writes.
    /// The callback only admits work to the existing execution owner; it must not reenter this store.
    pub async fn dispatch_if_current<T>(
        &self,
        id: &str,
        dispatch: impl AsyncFnOnce() -> T,
    ) -> Result<Option<T>, AutomationError> {
        let mut connection = self.connection.lock().await;
        let run = load_run(&mut connection, id).await?;
        if !dispatch_current(&mut connection, &run).await? {
            return Ok(None);
        }
        // The profile's single store owner serializes writes with this mutex. Do not hold
        // a SQLite transaction: Turn admission writes through another connection to the same DB.
        Ok(Some(dispatch().await))
    }

    pub async fn needs_host(&self) -> Result<bool, AutomationError> {
        let mut connection = self.connection.lock().await;
        let active: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM automation_runs WHERE active = 1)")
                .fetch_one(&mut *connection)
                .await?;
        Ok(active
            || plans(&mut connection)
                .await?
                .iter()
                .any(|plan| plan.status == AutomationStatus::Enabled && plan.next_run_at.is_some()))
    }
}

fn artifact_binding(plan: &Automation) -> Option<&str> {
    artifact_binding_for_condition(plan.definition.condition.as_ref())
}

fn artifact_binding_for_condition(
    condition: Option<&ash_protocol::AutomationCondition>,
) -> Option<&str> {
    match condition {
        Some(ash_protocol::AutomationCondition::GitHubChecks { artifact_id, .. }) => {
            artifact_id.as_deref()
        }
        _ => None,
    }
}

fn validate_id(value: &str) -> Result<(), AutomationError> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_:".contains(&c))
    {
        return Err(AutomationError::Invalid("invalid identity".into()));
    }
    Ok(())
}

async fn plans(
    connection: &mut sqlx::SqliteConnection,
) -> Result<Vec<Automation>, AutomationError> {
    let records =
        sqlx::query_scalar::<_, String>("SELECT record FROM automation_plans ORDER BY id")
            .fetch_all(&mut *connection)
            .await?;
    records
        .into_iter()
        .map(|record| decode_plan(&record))
        .collect()
}

async fn plan(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<Option<Automation>, AutomationError> {
    let record: Option<String> =
        sqlx::query_scalar("SELECT record FROM automation_plans WHERE id = ?1")
            .bind(id)
            .fetch_optional(&mut *connection)
            .await?;
    record.map(|record| decode_plan(&record)).transpose()
}

async fn active_runs(
    connection: &mut sqlx::SqliteConnection,
) -> Result<Vec<AutomationRun>, AutomationError> {
    let records = sqlx::query_scalar::<_, String>(
        "SELECT record FROM automation_runs WHERE active = 1 ORDER BY created_at, id",
    )
    .fetch_all(&mut *connection)
    .await?;
    records
        .into_iter()
        .map(|record| decode_run(&record))
        .collect()
}

async fn dispatch_current(
    connection: &mut sqlx::SqliteConnection,
    run: &AutomationRun,
) -> Result<bool, AutomationError> {
    if run.status.is_finished() || run.status == AutomationRunStatus::Stopping {
        return Ok(false);
    }
    if run.definition.condition.is_none() {
        return Ok(true);
    }
    Ok(plan(connection, &run.automation_id)
        .await?
        .is_some_and(|plan| {
            plan.status == AutomationStatus::Enabled && plan.revision == run.revision
        }))
}

async fn has_active_run(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<bool, AutomationError> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM automation_runs WHERE automation_id = ?1 AND active =
         1)",
    )
    .bind(id)
    .fetch_one(&mut *connection)
    .await?)
}

async fn replay(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
    request: &str,
) -> Result<Option<String>, AutomationError> {
    let receipt: Option<(String, String)> =
        sqlx::query_as("SELECT request, result FROM automation_commands WHERE id = ?1")
            .bind(id)
            .fetch_optional(&mut *connection)
            .await?;
    match receipt {
        Some((original, _)) if original != request => Err(AutomationError::CommandConflict),
        Some((_, result)) => Ok(Some(result)),
        None => Ok(None),
    }
}

async fn receipt(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
    request: &str,
    result: &str,
) -> Result<(), AutomationError> {
    sqlx::query("INSERT INTO automation_commands(id, request, result) VALUES (?1, ?2, ?3)")
        .bind(id)
        .bind(request)
        .bind(result)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

fn new_run(
    plan: &Automation,
    id: String,
    scheduled_at: UnixMillis,
    now: UnixMillis,
) -> AutomationRun {
    AutomationRun {
        id,
        automation_id: plan.id.clone(),
        revision: plan.revision,
        definition: plan.definition.clone(),
        scheduled_at,
        created_at: now,
        started_at: None,
        finished_at: None,
        status: AutomationRunStatus::Pending,
        session_id: None,
        thread_id: None,
        turn_id: None,
        message: None,
        workflow_target: None,
        event: None,
    }
}

async fn insert_run(
    connection: &mut sqlx::SqliteConnection,
    run: &AutomationRun,
) -> Result<(), AutomationError> {
    sqlx::query(
        "INSERT INTO automation_runs(id, automation_id, created_at, active, record) VALUES
         (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(&run.id)
    .bind(&run.automation_id)
    .bind(run.created_at.get() as i64)
    .bind(!run.status.is_finished())
    .bind(serde_json::to_string(run)?)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

async fn load_run(
    connection: &mut sqlx::SqliteConnection,
    id: &str,
) -> Result<AutomationRun, AutomationError> {
    let record: String = sqlx::query_scalar("SELECT record FROM automation_runs WHERE id = ?1")
        .bind(id)
        .fetch_optional(&mut *connection)
        .await?
        .ok_or(AutomationError::NotFound)?;
    decode_run(&record)
}

async fn save_run(
    connection: &mut sqlx::SqliteConnection,
    run: &AutomationRun,
) -> Result<(), AutomationError> {
    sqlx::query("UPDATE automation_runs SET active = ?2, record = ?3 WHERE id = ?1")
        .bind(&run.id)
        .bind(!run.status.is_finished())
        .bind(serde_json::to_string(run)?)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

fn decode_plan(record: &str) -> Result<Automation, AutomationError> {
    let plan: Automation = serde_json::from_str(record)?;
    validate_id(&plan.id)?;
    validate_definition(&plan.definition)?;
    if plan.revision == 0
        || plan.revision > 9_007_199_254_740_991
        || (plan.status == AutomationStatus::Paused && plan.next_run_at.is_some())
    {
        return Err(AutomationError::Invalid(
            "invalid persisted plan state".into(),
        ));
    }
    Ok(plan)
}

fn decode_run(record: &str) -> Result<AutomationRun, AutomationError> {
    let run: AutomationRun = serde_json::from_str(record)?;
    validate_id(&run.automation_id)?;
    validate_definition(&run.definition)?;
    if run.id.is_empty()
        || run.id.len() > 256
        || run.revision == 0
        || run.status.is_finished() != run.finished_at.is_some()
    {
        return Err(AutomationError::Invalid(
            "invalid persisted run state".into(),
        ));
    }
    Ok(run)
}
