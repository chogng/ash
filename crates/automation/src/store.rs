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
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use serde::Deserialize;
use serde::Serialize;
use std::path::Path;
use std::sync::Mutex;

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;

const MIGRATOR: ash_state::SqliteMigrator<'_> = ash_state::SqliteMigrator::new(
    "automation",
    &[ash_state::SqliteMigration::sql(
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
    Profile,
    CodeOnly,
}

impl AutomationScope {
    pub fn allows(self, session: &AutomationSession) -> bool {
        match self {
            Self::Profile => true,
            Self::CodeOnly => *session != AutomationSession::NewChat,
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
    connection: Mutex<Connection>,
}

impl AutomationStore {
    pub fn open(path: &Path) -> Result<Self, AutomationError> {
        let mut connection =
            ash_state::open_sqlite_database(path, ash_state::SqliteDurability::Durable)
                .map_err(AutomationError::StorageInitialization)?;
        MIGRATOR
            .run(&mut connection)
            .map_err(AutomationError::StorageInitialization)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn list(&self) -> Result<Vec<Automation>, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        plans(&connection)
    }

    pub fn get(&self, id: &str) -> Result<Option<Automation>, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        plan(&connection, id)
    }

    pub fn write(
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
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(result) = replay(&transaction, &request.command_id, &payload)? {
            return decode_plan(&result);
        }
        let previous = plan(&transaction, &request.id)?;
        let deleted: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_deleted WHERE id = ?1)",
            [&request.id],
            |row| row.get(0),
        )?;
        if deleted {
            return Err(AutomationError::Conflict);
        }
        if previous.as_ref().map_or(0, |plan| plan.revision) != request.expected_revision {
            return Err(AutomationError::Conflict);
        }
        if previous.as_ref().is_some_and(|plan| {
            (plan.definition.session == AutomationSession::NewChat)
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
        if previous.is_none() && plans(&transaction)?.len() >= 1_000 {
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
        transaction.execute(
            "INSERT INTO automation_plans(id, record) VALUES (?1, ?2)
            ON CONFLICT(id) DO UPDATE SET record = excluded.record",
            params![plan.id, record],
        )?;
        // A changed or paused follow-up revokes every old dispatch, including work whose
        // provider read is still in flight. Ordinary scheduled plans retain their pause semantics.
        if previous
            .as_ref()
            .is_some_and(|plan| plan.definition.condition.is_some())
        {
            for mut run in active_runs(&transaction)? {
                if run.automation_id == plan.id {
                    run.status = AutomationRunStatus::Stopping;
                    save_run(&transaction, &run)?;
                }
            }
        }
        receipt(&transaction, &request.command_id, &payload, &record)?;
        transaction.commit()?;
        Ok(plan)
    }

    pub fn delete(&self, id: &str, expected_revision: u64) -> Result<(), AutomationError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(plan) = plan(&transaction, id)? else {
            return Ok(());
        };
        if plan.revision != expected_revision {
            return Err(AutomationError::Conflict);
        }
        if has_active_run(&transaction, id)? {
            return Err(AutomationError::Busy);
        }
        transaction.execute("DELETE FROM automation_plans WHERE id = ?1", [id])?;
        transaction.execute("INSERT INTO automation_deleted(id) VALUES (?1)", [id])?;
        transaction.commit()?;
        Ok(())
    }

    pub fn run_now(
        &self,
        id: &str,
        command_id: &str,
        now: UnixMillis,
    ) -> Result<AutomationRun, AutomationError> {
        self.run_now_scoped(id, command_id, now, AutomationScope::Profile)
    }

    pub fn run_now_scoped(
        &self,
        id: &str,
        command_id: &str,
        now: UnixMillis,
        scope: AutomationScope,
    ) -> Result<AutomationRun, AutomationError> {
        validate_id(command_id)?;
        let payload = serde_json::to_string(&("run", id))?;
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let plan = plan(&transaction, id)?;
        if let Some(plan) = &plan {
            scope.check(&plan.definition.session)?;
        }
        if let Some(result) = replay(&transaction, command_id, &payload)? {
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
        if has_active_run(&transaction, id)? {
            return Err(AutomationError::Busy);
        }
        let run = new_run(&plan, format!("manual:{command_id}"), now, now);
        insert_run(&transaction, &run)?;
        receipt(
            &transaction,
            command_id,
            &payload,
            &serde_json::to_string(&run)?,
        )?;
        transaction.commit()?;
        Ok(run)
    }

    /// Creates due runs and advances each plan atomically. `last_checked` belongs to the host
    /// invocation: occurrences before it are missed, while occurrences since it are due now.
    /// Returns whether the transaction advanced any plan.
    pub fn poll(&self, last_checked: UnixMillis, now: UnixMillis) -> Result<bool, AutomationError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut changed = false;
        for mut plan in plans(&transaction)? {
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
            let busy = has_active_run(&transaction, &plan.id)?;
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
            insert_run(&transaction, &run)?;
            plan.next_run_at = if once {
                None
            } else {
                UnixMillis::new(now.get().saturating_add(1))
                    .ok()
                    .map(|from| next_occurrence(&plan.definition.schedule, from))
                    .transpose()?
                    .flatten()
            };
            transaction.execute(
                "UPDATE automation_plans SET record = ?2 WHERE id = ?1",
                params![plan.id, serde_json::to_string(&plan)?],
            )?;
            changed = true;
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// Reads one run independently of the bounded history page.
    pub fn get_run(&self, id: &str) -> Result<AutomationRun, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        load_run(&connection, id)
    }

    /// Returns recent terminal history plus the active run, even when it predates that page.
    pub fn runs(&self, id: &str, limit: u32) -> Result<Vec<AutomationRun>, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let mut statement = connection.prepare(
            "WITH history AS (
               SELECT record, created_at, id FROM automation_runs
               WHERE automation_id = ?1 AND active = 0
               ORDER BY created_at DESC, id DESC LIMIT ?2
             )
             SELECT record FROM (
               SELECT record, created_at, id FROM automation_runs
               WHERE automation_id = ?1 AND active = 1
               UNION ALL
               SELECT record, created_at, id FROM history
             ) ORDER BY created_at DESC, id DESC",
        )?;
        let records = statement.query_map(params![id, limit.clamp(1, 100)], |row| {
            row.get::<_, String>(0)
        })?;
        records.map(|record| decode_run(&record?)).collect()
    }

    /// Limits repair turns even after older runs leave the visible history page. A new
    /// head resets the no-progress budget. Duplicate evidence never claims a second event.
    pub fn agent_merge_repair_budget_exhausted(
        &self,
        id: &str,
        revision: u64,
        head: &str,
    ) -> Result<bool, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let revision = i64::try_from(revision)
            .map_err(|_| AutomationError::Invalid("revision out of range".into()))?;
        Ok(connection.query_row(
            "SELECT COUNT(*) >= 20 OR COUNT(CASE WHEN json_extract(json_extract(record,'$.event.context'),'$.headCommit')=?3 THEN 1 END) >= 6
             FROM automation_runs WHERE automation_id=?1 AND json_extract(record,'$.revision')=?2 AND json_type(record,'$.event')='object'",
            params![id, revision, head], |row| row.get(0))?)
    }

    pub fn active_runs(&self) -> Result<Vec<AutomationRun>, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        active_runs(&connection)
    }

    /// Installs an observation from the execution owner. A stop requested concurrently with an
    /// execution observation remains pending until a terminal result is observed.
    pub fn observe(&self, observation: &AutomationRun) -> Result<(), AutomationError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = load_run(&transaction, &observation.id)?;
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
        save_run(&transaction, &updated)?;
        transaction.commit()?;
        Ok(())
    }

    pub fn stop_run(&self, id: &str) -> Result<AutomationRun, AutomationError> {
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut run = load_run(&transaction, id)?;
        if !run.status.is_finished() {
            run.status = AutomationRunStatus::Stopping;
            save_run(&transaction, &run)?;
        }
        transaction.commit()?;
        Ok(run)
    }

    /// Reserves an observed event and its prompt context atomically with the durable run.
    /// The subject spans plan IDs and revisions, so two windows cannot duplicate the same effect.
    pub fn claim_event(
        &self,
        id: &str,
        event: ash_protocol::AutomationEvent,
    ) -> Result<bool, AutomationError> {
        if event.key.is_empty() || event.key.len() > 4_096 || event.context.len() > 100_000 {
            return Err(AutomationError::Invalid("invalid provider event".into()));
        }
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut run = load_run(&transaction, id)?;
        if !dispatch_current(&transaction, &run)? {
            return Ok(false);
        }
        if let Some(current) = &run.event {
            return Ok(current == &event);
        }
        let subject = serde_json::to_string(&run.definition.session)?;
        let inserted = transaction.execute(
            "INSERT OR IGNORE INTO automation_events(subject, event_key, run_id) VALUES (?1, ?2, ?3)",
            params![subject, event.key, id],
        )?;
        if inserted == 0 {
            return Ok(false);
        }
        run.event = Some(event);
        save_run(&transaction, &run)?;
        transaction.commit()?;
        Ok(true)
    }

    /// Serializes the final dispatch boundary against stop and configuration writes.
    /// The callback only admits work to the existing execution owner; it must not reenter this store.
    pub fn dispatch_if_current<T>(
        &self,
        id: &str,
        dispatch: impl FnOnce() -> T,
    ) -> Result<Option<T>, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let run = load_run(&connection, id)?;
        if !dispatch_current(&connection, &run)? {
            return Ok(None);
        }
        // The profile's single store owner serializes writes with this mutex. Do not hold
        // a SQLite transaction: Turn admission writes through another connection to the same DB.
        Ok(Some(dispatch()))
    }

    pub fn needs_host(&self) -> Result<bool, AutomationError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| AutomationError::LockPoisoned)?;
        let active: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM automation_runs WHERE active = 1)",
            [],
            |row| row.get(0),
        )?;
        Ok(active
            || plans(&connection)?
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

fn plans(connection: &Connection) -> Result<Vec<Automation>, AutomationError> {
    let mut statement = connection.prepare("SELECT record FROM automation_plans ORDER BY id")?;
    let records = statement.query_map([], |row| row.get::<_, String>(0))?;
    records.map(|record| decode_plan(&record?)).collect()
}

fn plan(connection: &Connection, id: &str) -> Result<Option<Automation>, AutomationError> {
    let record: Option<String> = connection
        .query_row(
            "SELECT record FROM automation_plans WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    record.map(|record| decode_plan(&record)).transpose()
}

fn active_runs(connection: &Connection) -> Result<Vec<AutomationRun>, AutomationError> {
    let mut statement = connection
        .prepare("SELECT record FROM automation_runs WHERE active = 1 ORDER BY created_at, id")?;
    let records = statement.query_map([], |row| row.get::<_, String>(0))?;
    records.map(|record| decode_run(&record?)).collect()
}

fn dispatch_current(connection: &Connection, run: &AutomationRun) -> Result<bool, AutomationError> {
    if run.status.is_finished() || run.status == AutomationRunStatus::Stopping {
        return Ok(false);
    }
    if run.definition.condition.is_none() {
        return Ok(true);
    }
    Ok(plan(connection, &run.automation_id)?.is_some_and(|plan| {
        plan.status == AutomationStatus::Enabled && plan.revision == run.revision
    }))
}

fn has_active_run(connection: &Connection, id: &str) -> Result<bool, AutomationError> {
    Ok(connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM automation_runs WHERE automation_id = ?1 AND active = 1)",
        [id],
        |row| row.get(0),
    )?)
}

fn replay(
    connection: &Connection,
    id: &str,
    request: &str,
) -> Result<Option<String>, AutomationError> {
    let receipt: Option<(String, String)> = connection
        .query_row(
            "SELECT request, result FROM automation_commands WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match receipt {
        Some((original, _)) if original != request => Err(AutomationError::CommandConflict),
        Some((_, result)) => Ok(Some(result)),
        None => Ok(None),
    }
}

fn receipt(
    connection: &Connection,
    id: &str,
    request: &str,
    result: &str,
) -> Result<(), AutomationError> {
    connection.execute(
        "INSERT INTO automation_commands(id, request, result) VALUES (?1, ?2, ?3)",
        params![id, request, result],
    )?;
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
        event: None,
    }
}

fn insert_run(connection: &Connection, run: &AutomationRun) -> Result<(), AutomationError> {
    connection.execute("INSERT INTO automation_runs(id, automation_id, created_at, active, record) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![run.id, run.automation_id, run.created_at.get() as i64, !run.status.is_finished(), serde_json::to_string(run)?])?;
    Ok(())
}

fn load_run(connection: &Connection, id: &str) -> Result<AutomationRun, AutomationError> {
    let record: String = connection
        .query_row(
            "SELECT record FROM automation_runs WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(AutomationError::NotFound)?;
    decode_run(&record)
}

fn save_run(connection: &Connection, run: &AutomationRun) -> Result<(), AutomationError> {
    connection.execute(
        "UPDATE automation_runs SET active = ?2, record = ?3 WHERE id = ?1",
        params![
            run.id,
            !run.status.is_finished(),
            serde_json::to_string(run)?
        ],
    )?;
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
