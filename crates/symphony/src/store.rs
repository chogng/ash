use crate::Error;
use crate::Issue;
use crate::Workflow;
use crate::workflow::identity;
use ash_protocol::PlanStepStatus;
use ash_protocol::PlanUpdate;
use ash_protocol::SessionId;
use ash_protocol::SymphonyAutomation;
use ash_protocol::SymphonyBoardStage;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyIssueSettingChange;
use ash_protocol::SymphonyIssueSettings;
use ash_protocol::SymphonyProjectId;
use ash_protocol::SymphonySubmitMode;
use ash_protocol::SymphonyTaskStatus;
use ash_protocol::SymphonyTemplate;
use ash_protocol::SymphonyWorkflow;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use sqlx::SqliteConnection;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Mutex;

// The singleton row tracks both the schema and its serialized workflow state.
const SCHEMA_VERSION: u32 = 3;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Job {
    #[serde(default)]
    plan: TaskPlan,
    pub id: String,
    pub workflow_id: String,
    /// The submitting project, or the repository owner when the issue was first seen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<SymphonyProjectId>,
    pub issue: Issue,
    pub status: SymphonyTaskStatus,
    /// When the board position last changed, independent of execution progress or a poll.
    pub status_changed_at_ms: Option<u64>,
    pub updated_at_ms: Option<u64>,
    pub desired: SymphonyControl,
    pub attempt: u32,
    #[serde(default)]
    pub turn_number: u32,
    #[serde(default)]
    pub failures: u32,
    #[serde(default)]
    pub retry_attempt: u32,
    #[serde(default)]
    pub progress_sequence: Option<u64>,
    #[serde(default)]
    pub progress_at: u64,
    #[serde(default)]
    pub timing_out: bool,
    pub session_id: Option<SessionId>,
    pub thread_id: Option<ThreadId>,
    pub turn_id: Option<TurnId>,
    /// Explicit review of this implementation. Closing or retiring an issue is not evidence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_turn_id: Option<TurnId>,
    pub retry_at: u64,
    pub error: Option<String>,
    /// Frozen before dispatch so an uncertain submission always replays identical input.
    pub invocation: Option<Invocation>,
    pub setup_done: bool,
    #[serde(default)]
    pub cleanup_pending: bool,
    #[serde(default)]
    pub worker_prepared: bool,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub tracker_retired: bool,
    #[serde(default)]
    pub tracker_missing: bool,
    /// A local acceptance remains effective until the tracker closes and reopens the issue.
    #[serde(default)]
    accepted_before_publish: bool,
    #[serde(default)]
    awaiting_dispatch: bool,
    #[serde(default)]
    review: ReviewState,
}

/// Review polls are independent of agent slots. Only a new, validated observation
/// can cause another dispatch. Receipts survive both retries and server restarts.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
struct ReviewState {
    last_poll: Option<u64>,
    handled: Vec<String>,
    feedback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workflow_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workflow_note: Option<String>,
}

#[derive(Debug)]
pub enum Review {
    Detached,
    Waiting,
    Changes { key: String, context: String },
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
enum TaskPlan {
    #[default]
    Direct,
    Planning {
        input: String,
    },
    AwaitingApproval {
        input: String,
        turn_id: TurnId,
    },
    Approved {
        input: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Invocation {
    /// Keep team selection and review instructions stable across preflight and replay.
    pub issue_settings: SymphonyIssueSettings,
    pub workflow: Workflow,
    pub prompt: String,
    pub prepared: bool,
}

/// First-dispatch policy. Once a Thread exists, its bound directory wins.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DispatchWorkspace<'a> {
    Worktree,
    Project(&'a Path),
    IssueDirectory(&'a Path),
}

impl Invocation {
    pub fn workspace(&self) -> DispatchWorkspace<'_> {
        if let Some(root) = &self.workflow.workspace_root {
            DispatchWorkspace::IssueDirectory(Path::new(root))
        } else if !self.issue_settings.use_issue_worktrees {
            DispatchWorkspace::Project(Path::new(&self.workflow.directory))
        } else {
            DispatchWorkspace::Worktree
        }
    }
}

#[derive(Clone, Debug)]
pub struct Observation {
    pub status: SymphonyTaskStatus,
    pub session_id: Option<SessionId>,
    pub thread_id: Option<ThreadId>,
    pub turn_id: Option<TurnId>,
    pub error: Option<String>,
}

/// A repository cursor only covers the selected source and reader. The server
/// timestamp bounds the next query, independently of local scheduling time.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct SyncCheckpoint {
    pub account_id: Option<String>,
    pub since_ms: u64,
    pub last_full_ms: u64,
    pub etag: Option<String>,
}

#[derive(Default)]
pub struct SyncInput {
    pub checkpoint: Option<SyncCheckpoint>,
    pub tracked: BTreeSet<String>,
    /// Keep changes to historical cards, but never fetch their details just
    /// because the daily list of open issues excluded them.
    pub retired: BTreeSet<String>,
}

#[derive(Debug, Default)]
pub struct IssueBatch {
    pub issues: Vec<Issue>,
    /// Only IDs individually confirmed missing may retire a job.
    pub missing: BTreeSet<String>,
    pub checkpoint: SyncCheckpoint,
    pub retry_at_ms: u64,
}

#[derive(Debug)]
pub struct SyncError {
    pub message: String,
    pub retry_at_ms: u64,
}

impl From<&str> for SyncError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

impl From<String> for SyncError {
    fn from(message: String) -> Self {
        Self {
            message,
            retry_at_ms: 0,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Plan {
    pub workflow: Workflow,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_id: Option<SymphonyProjectId>,
    pub enabled: bool,
    pub error: Option<String>,
    #[serde(default)]
    custom_automation: bool,
    pub polled_at: u64,
    #[serde(default)]
    checkpoint: Option<SyncCheckpoint>,
    #[serde(default)]
    retry_at_ms: u64,
    #[serde(default)]
    pub pull_requested: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pull_error: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
struct State {
    #[serde(default)]
    issue_settings: SymphonyIssueSettings,
    // Reject late work even when its catalog check raced project deletion.
    #[serde(default)]
    deleted_projects: BTreeSet<String>,
    // Existing workflow owners participate unless explicitly removed from scheduling.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    project_scope: BTreeMap<String, bool>,
    workflows: BTreeMap<String, Plan>,
    jobs: BTreeMap<String, Job>,
    commands: BTreeMap<String, (String, String)>,
}

fn excluded(scope: &BTreeMap<String, bool>, id: Option<&SymphonyProjectId>) -> bool {
    id.is_some_and(|id| scope.get(id.as_str()) == Some(&false))
}

fn deleted(ids: &BTreeSet<String>, project: Option<&SymphonyProjectId>) -> bool {
    project.is_some_and(|id| ids.contains(id.as_str()))
}

impl State {
    fn clear_obsolete_intervals(&mut self) -> Result<(), Error> {
        if self.issue_settings.interval_minutes < crate::workflow::MIN_INTERVAL_MINUTES {
            self.issue_settings.interval_minutes =
                SymphonyIssueSettings::default().interval_minutes;
        }
        let defaults = default_automation(&self.issue_settings);
        for plan in self
            .workflows
            .values_mut()
            .filter(|plan| plan.custom_automation)
        {
            let Some(mut options) = plan.workflow.automation() else {
                continue;
            };
            if options
                .interval_minutes
                .is_some_and(|minutes| minutes < crate::workflow::MIN_INTERVAL_MINUTES)
            {
                // Drop an interval-only override. Independent dispatch and slot
                // choices still belong to this source.
                options.interval_minutes = defaults.interval_minutes;
                plan.custom_automation = options != defaults;
                plan.workflow.set_automation(&options)?;
            }
        }
        Ok(())
    }

    // All tracker sources in one profile use the same GitHub reader. A delayed
    // response from a concurrent poll must not shorten an existing cooldown.
    fn defer_github(&mut self, retry_at_ms: u64) {
        if retry_at_ms == 0 {
            return;
        }
        for plan in self.workflows.values_mut() {
            if matches!(plan.workflow.tracker, crate::Tracker::Github { .. }) {
                plan.retry_at_ms = plan.retry_at_ms.max(retry_at_ms);
            }
        }
    }

    fn ensure_live(&self, project: Option<&SymphonyProjectId>) -> Result<(), Error> {
        if deleted(&self.deleted_projects, project) || excluded(&self.project_scope, project) {
            return Err(Error::NotFound);
        }
        Ok(())
    }

    fn prune_source(&mut self, id: &str) {
        if !self.jobs.values().any(|job| job.workflow_id == id) {
            self.workflows.remove(id);
            self.commands.retain(|_, (_, target)| target != id);
        }
    }
}

/// Keep active workflow and job ownership intact when a legacy project ID collides.
async fn has_state(connection: &mut SqliteConnection) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='symphony_state')",
    )
    .fetch_one(connection)
    .await
}
pub(crate) async fn remap_projects(
    connection: &mut SqliteConnection,
    ids: &BTreeMap<String, SymphonyProjectId>,
) -> Result<(), crate::project_catalog::Error> {
    if ids.is_empty() || !has_state(connection).await? {
        return Ok(());
    }
    let body: String = sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
        .fetch_one(&mut *connection)
        .await?;
    let mut state: State = serde_json::from_str(&body)?;
    for owner in state
        .workflows
        .values_mut()
        .filter_map(|p| p.project_id.as_mut())
        .chain(
            state
                .jobs
                .values_mut()
                .filter_map(|j| j.project_id.as_mut()),
        )
    {
        if let Some(new_id) = ids.get(owner.as_str()) {
            *owner = new_id.clone();
        }
    }
    for (old, new) in ids {
        if state.deleted_projects.remove(old) {
            state.deleted_projects.insert(new.to_string());
        }
    }
    sqlx::query("UPDATE symphony_state SET body=?1 WHERE id=1")
        .bind(serde_json::to_string(&state)?)
        .execute(&mut *connection)
        .await?;
    Ok(())
}

/// Called by Projects inside the profile database transaction, before the tombstone commits.
pub fn retire_shared_project<'a>(
    connection: &'a mut SqliteConnection,
    id: &'a ash_protocol::ProjectId,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        if !has_state(connection).await.map_err(|e| e.to_string())? {
            return Ok(());
        }
        let id = SymphonyProjectId::new(id.as_str()).map_err(|e| e.to_string())?;
        retire_project(connection, &id)
            .await
            .map_err(|e| e.to_string())
    })
}
async fn retire_project(
    transaction: &mut SqliteConnection,
    id: &SymphonyProjectId,
) -> Result<(), crate::project_catalog::Error> {
    let body: String = sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
        .fetch_one(&mut *transaction)
        .await?;
    let mut state: State = serde_json::from_str(&body)?;
    state.project_scope.remove(id.as_str());
    state.deleted_projects.insert(id.as_str().into());
    let mut sources = BTreeSet::new();
    for (key, plan) in &mut state.workflows {
        if plan.project_id.as_ref() == Some(id) {
            plan.enabled = false;
            plan.pull_requested = false;
            sources.insert(key.clone());
        }
    }
    let mut removed = BTreeSet::new();
    state.jobs.retain(|key, job| {
        // A shared local directory alone never establishes ownership.
        let owner = job
            .project_id
            .as_ref()
            .or_else(|| state.workflows.get(&job.workflow_id)?.project_id.as_ref());
        if owner != Some(id) {
            return true;
        }
        removed.insert(key.clone());
        sources.insert(job.workflow_id.clone());
        if !active(job.status) {
            return false;
        }
        // Preserve the invocation until the executor confirms the turn stopped.
        job.project_id = Some(id.clone());
        job.desired = SymphonyControl::Pause;
        job.status = SymphonyTaskStatus::Stopping;
        job.cleanup_pending = false;
        true
    });
    state
        .commands
        .retain(|_, (_, target)| !removed.contains(target) && !sources.contains(target));
    for key in sources {
        state.prune_source(&key);
    }
    sqlx::query("UPDATE symphony_state SET body=?1 WHERE id=1")
        .bind(serde_json::to_string(&state)?)
        .execute(&mut *transaction)
        .await?;
    Ok(())
}

/// Workflows and jobs observed together in the same persisted revision.
#[derive(PartialEq)]
pub struct BoardSnapshot {
    pub issue_settings: SymphonyIssueSettings,
    pub workflows: Vec<SymphonyWorkflow>,
    pub jobs: Vec<(Job, SymphonyBoardStage)>,
}

/// The coordinator consumes the domain objects directly, without building
/// board stages or carrying command history between scheduling operations.
pub(crate) struct SchedulerSnapshot {
    pub settings: SymphonyIssueSettings,
    pub plans: BTreeMap<String, Plan>,
    pub jobs: BTreeMap<String, Job>,
}

impl SchedulerSnapshot {
    pub fn changed_since(&self, earlier: &Self) -> bool {
        self.jobs != earlier.jobs
            || self.plans.len() != earlier.plans.len()
            || self.plans.iter().any(|(id, plan)| {
                earlier.plans.get(id).is_none_or(|old| {
                    // A successful poll that only advanced its clock needs no notification.
                    plan.workflow != old.workflow
                        || plan.enabled != old.enabled
                        || plan.pull_requested != old.pull_requested
                        || plan.pull_error != old.pull_error
                        || plan.error != old.error
                })
            })
    }

    pub fn sync_input(&self, plan: &Plan) -> SyncInput {
        let mut input = SyncInput {
            checkpoint: plan.checkpoint.clone(),
            ..Default::default()
        };
        for job in self
            .jobs
            .values()
            .filter(|job| job.workflow_id == plan.workflow.id && !job.issue.local)
        {
            let ids = if job.tracker_retired {
                &mut input.retired
            } else {
                &mut input.tracked
            };
            ids.insert(job.issue.id.clone());
        }
        input
    }

    pub fn poll_due(&self, plan: &Plan, now: u64) -> bool {
        plan.poll_at().is_some_and(|at| at <= now)
            && (plan.poll_when_idle()
                || self
                    .jobs
                    .values()
                    .any(|job| job.workflow_id == plan.workflow.id && active(job.status)))
    }
}

impl Plan {
    // The installed templates own future attempts. A previously reserved invocation
    // has its own frozen workflow, so reopening a profile cannot change its payload.
    fn refresh_template(&mut self, settings: &SymphonyIssueSettings) -> Result<(), Error> {
        let template = if self.workflow.plan_first {
            SymphonyTemplate::Development
        } else {
            SymphonyTemplate::Maintenance
        };
        let mut current = Workflow::from_template(Path::new(&self.workflow.directory), template)?;
        current.max_concurrent_agents = settings.max_concurrent_agents;
        if let crate::Tracker::Github { repo } = &self.workflow.tracker {
            current = current.with_repository(repo)?;
            current
                .published_ids
                .clone_from(&self.workflow.published_ids);
            current.published_only = self.workflow.published_only;
            current.issue_revision = self.workflow.issue_revision;
            current.source_owner = self
                .project_id
                .as_ref()
                .map(|id| id.as_str().to_owned())
                .unwrap_or_default();
            if self.custom_automation {
                if let Some(options) = self.workflow.automation() {
                    current.set_automation(&options)?;
                }
            } else if self.project_id.is_some() {
                current.set_automation(&default_automation(settings))?;
            }
            current.set_required_labels(self.workflow.required_labels.clone())?;
        }
        if current.id != self.workflow.id {
            return Err(Error::Invalid(
                "workflow identity does not match the source".into(),
            ));
        }
        self.workflow = current;
        Ok(())
    }

    fn request_pull(
        &mut self,
        project_id: Option<&SymphonyProjectId>,
        settings: &SymphonyIssueSettings,
        required_labels: Option<Vec<String>>,
    ) -> Result<(), Error> {
        if !matches!(self.workflow.tracker, crate::Tracker::Github { .. }) {
            return Err(Error::Invalid(
                "a GitHub workflow is required to pull issues".into(),
            ));
        }
        // A coalesced poll must never send another project's issues to a different team.
        if let Some(owner) = project_id {
            if self.project_id.as_ref().is_some_and(|id| id != owner) {
                return Err(Error::Conflict);
            }
            self.workflow.source_owner = owner.as_str().into();
            // A one-off pull becomes a connected source when a project claims it.
            if self.project_id.is_none() {
                self.set_automation(self.enabled, &default_automation(settings))?;
            }
            self.project_id = Some(owner.clone());
        }
        // Apply the repository filter before a poll can see the request, including
        // the first pull. Editing the schedule must never reset this selection.
        let previous = self.workflow.required_labels.clone();
        if let Some(labels) = required_labels {
            if self.project_id.as_ref() != project_id {
                return Err(Error::Conflict);
            }
            self.workflow.set_required_labels(labels)?;
        }
        if previous != self.workflow.required_labels || self.workflow.published_only {
            self.invalidate_sync();
        }
        self.workflow.published_only = false;
        self.workflow.refresh_automation_digest()?;
        self.error = None;
        self.pull_error = None;
        self.pull_requested = self.retry_at_ms <= crate::now();
        if !self.pull_requested {
            self.pull_error = Some("symphony.pullRateLimited".into());
        }
        Ok(())
    }

    fn invalidate_sync(&mut self) {
        self.checkpoint = None;
        self.workflow.issue_revision += 1;
    }

    fn set_automation(&mut self, enabled: bool, options: &SymphonyAutomation) -> Result<(), Error> {
        // An empty delta cannot re-evaluate existing To do issues when automatic
        // assignment is turned on. Revalidate them before the first reservation.
        if enabled && options.auto_dispatch && !(self.enabled && self.workflow.auto_dispatch) {
            self.invalidate_sync();
        }
        self.workflow.set_automation(options)?;
        self.enabled = enabled;
        self.polled_at = 0;
        Ok(())
    }

    // The profile limit covers all workflows inheriting it, including other projects.
    fn slot_pool(&self) -> Option<&str> {
        self.custom_automation.then_some(&self.workflow.id)
    }

    fn review_interval(&self, settings: &SymphonyIssueSettings) -> Option<u64> {
        if !self.enabled || settings.max_rework_rounds == 0 {
            return None;
        }
        match self.workflow.tracker {
            crate::Tracker::Local => (settings.auto_sync && settings.auto_dispatch)
                .then_some(u64::from(settings.interval_minutes) * 60_000),
            crate::Tracker::Github { .. } => (self.workflow.periodic
                && self.workflow.auto_dispatch)
                .then_some(self.workflow.poll_interval_ms),
        }
    }

    // A manual source still revalidates its running jobs.
    fn poll_when_idle(&self) -> bool {
        self.pull_requested || (self.enabled && self.workflow.periodic)
    }

    fn poll_at(&self) -> Option<u64> {
        match self.workflow.tracker {
            crate::Tracker::Local => None,
            crate::Tracker::Github { .. } if self.pull_requested => Some(0),
            crate::Tracker::Github { .. } => {
                // Repeating an oversized import at every interval spends the
                // same budget without making progress. A narrower manual pull
                // can still run immediately.
                let interval = match self.error.as_deref().or(self.pull_error.as_deref()) {
                    Some("symphony.pullIssueLimit" | "symphony.pullPageLimit") => 86_400_000,
                    _ => self.workflow.poll_interval_ms,
                };
                Some(
                    self.polled_at
                        .saturating_add(interval)
                        .max(self.retry_at_ms),
                )
            }
        }
    }
}

/// Only deadlines and host liveness are cached. Dispatch still reads the authoritative state.
#[derive(Clone, Copy, Default)]
struct Schedule {
    needs_host: bool,
    due_at: Option<u64>,
}

impl Schedule {
    fn from_state(state: &State) -> Self {
        let mut schedule = Self::default();
        for plan in state.workflows.values() {
            // An active job already forces a tick, even for a paused workflow.
            if !excluded(&state.project_scope, plan.project_id.as_ref())
                && plan.poll_when_idle()
                && let Some(at) = plan.poll_at()
            {
                schedule.needs_host = true;
                schedule.include(at);
            }
        }
        for job in state.jobs.values() {
            if let Some(plan) = state.workflows.get(&job.workflow_id)
                && !excluded(
                    &state.project_scope,
                    job.project_id.as_ref().or(plan.project_id.as_ref()),
                )
                && let Some(at) = job.review_due_at(plan, &state.issue_settings)
            {
                schedule.needs_host = true;
                schedule.include(at);
            }
            if active(job.status) || job.cleanup_pending {
                schedule.needs_host = true;
                schedule.include(0);
                break;
            }
            if matches!(
                job.status,
                SymphonyTaskStatus::Pending | SymphonyTaskStatus::Retrying
            ) && let Some(plan) = state.workflows.get(&job.workflow_id)
                && plan.enabled
                && !excluded(
                    &state.project_scope,
                    job.project_id.as_ref().or(plan.project_id.as_ref()),
                )
            {
                schedule.needs_host = true;
                if job.desired == SymphonyControl::Run {
                    schedule.include(job.retry_at);
                }
            }
        }
        schedule
    }

    fn include(&mut self, at: u64) {
        self.due_at = Some(self.due_at.map_or(at, |current| current.min(at)));
    }
}

#[derive(Default)]
pub struct IssueFields {
    pub labels: Vec<String>,
    pub priority: Option<u8>,
}

pub struct GitHubSubmission<'a> {
    pub labels: &'a [String],
    pub command: &'a str,
    pub project: &'a SymphonyProjectId,
    pub directory: &'a Path,
    pub repository: &'a str,
    pub template: SymphonyTemplate,
    pub title: &'a str,
    pub description: &'a str,
    pub mode: SymphonySubmitMode,
}

#[derive(Debug)]
pub enum PublishError<E> {
    Scheduler(Error),
    Rejected(E),
    Uncertain,
}

impl<E> From<Error> for PublishError<E> {
    fn from(error: Error) -> Self {
        Self::Scheduler(error)
    }
}

enum Publication<'a> {
    New {
        template: SymphonyTemplate,
        mode: SymphonySubmitMode,
    },
    Local(&'a str),
}

/// One profile owns this store. SQLite transactions arbitrate controls and scheduler observations.
pub struct Store {
    database: ash_sqlite::Database,
    schedule: Mutex<Option<(i64, Schedule)>>,
    publishing: Mutex<BTreeSet<String>>,
    pub(crate) changed: ash_async_utils::Notify,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, Error> {
        ash_async_utils::block_on(async {
            let database = ash_sqlite::Database::open(path, ash_sqlite::SqliteDurability::Durable)
                .await
                .map_err(Error::Open)?;
            let mut connection = database.lock().await;
            let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
            sqlx::raw_sql(include_str!("../migrations/0001_workflow_state.sql"))
                .execute(&mut *transaction)
                .await?;
            sqlx::query(
                "INSERT OR IGNORE INTO symphony_state (id, version, body) VALUES (1, ?1, ?2)",
            )
            .bind(SCHEMA_VERSION)
            .bind(serde_json::to_string(&State::default())?)
            .execute(&mut *transaction)
            .await?;
            let version: u32 =
                sqlx::query_scalar("SELECT version FROM symphony_state WHERE id = 1")
                    .fetch_one(&mut *transaction)
                    .await?;
            if !(1..=SCHEMA_VERSION).contains(&version) {
                return Err(Error::Invalid(format!(
                    "unsupported workflow storage version {version}"
                )));
            }
            if version < 2 {
                sqlx::raw_sql(include_str!("../migrations/0002_supported_trackers.sql"))
                    .execute(&mut *transaction)
                    .await?;
            }
            let body: String = sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
                .fetch_one(&mut *transaction)
                .await?;
            let mut state: State = serde_json::from_str(&body)?;
            if version < 3 {
                state.clear_obsolete_intervals()?;
            }
            for plan in state.workflows.values_mut() {
                plan.refresh_template(&state.issue_settings)?;
            }
            let updated = serde_json::to_string(&state)?;
            if version != SCHEMA_VERSION || updated != body {
                sqlx::query("UPDATE symphony_state SET version=?1, body=?2 WHERE id=1")
                    .bind(SCHEMA_VERSION)
                    .bind(updated)
                    .execute(&mut *transaction)
                    .await?;
            }
            transaction.commit().await?;
            drop(connection);
            Ok(Self {
                changed: ash_async_utils::Notify::default(),
                publishing: Mutex::default(),
                database,
                schedule: Mutex::default(),
            })
        })
    }

    fn read(&self) -> Result<State, Error> {
        ash_async_utils::block_on(async { Self::load(&mut *self.database.lock().await).await })
    }

    async fn load(connection: &mut SqliteConnection) -> Result<State, Error> {
        let (version, body): (u32, String) =
            sqlx::query_as("SELECT version, body FROM symphony_state WHERE id=1")
                .fetch_one(connection)
                .await?;
        if version != SCHEMA_VERSION {
            return Err(Error::Invalid(
                "unsupported workflow storage version".into(),
            ));
        }
        Ok(serde_json::from_str(&body)?)
    }

    fn mutate<T>(&self, mutate: impl FnOnce(&mut State) -> Result<T, Error>) -> Result<T, Error> {
        ash_async_utils::block_on(async {
            let mut db = self.database.lock().await;
            let mut transaction = db.begin_with("BEGIN IMMEDIATE").await?;
            let body: String = sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
                .fetch_one(&mut *transaction)
                .await?;
            let mut state: State = serde_json::from_str(&body)?;
            let result = mutate(&mut state)?;
            let updated = serde_json::to_string(&state)?;
            let changed = body != updated;
            if changed {
                sqlx::query("UPDATE symphony_state SET body=?1 WHERE id=1")
                    .bind(updated)
                    .execute(&mut *transaction)
                    .await?;
            }
            transaction.commit().await?;
            if changed {
                *self.schedule.lock().map_err(|_| Error::LockPoisoned)? = None;
                self.changed.notify();
            }
            Ok(result)
        })
    }

    pub fn project_scope(&self) -> Result<BTreeSet<String>, Error> {
        let state = self.read()?;
        let mut ids: BTreeSet<_> = state
            .workflows
            .values()
            .filter_map(|p| p.project_id.as_ref())
            .chain(state.jobs.values().filter_map(|j| j.project_id.as_ref()))
            .map(ToString::to_string)
            .collect();
        for (id, included) in state.project_scope {
            if included {
                ids.insert(id);
            } else {
                ids.remove(&id);
            }
        }
        ids.retain(|id| !state.deleted_projects.contains(id));
        Ok(ids)
    }

    /// Membership is independent of the workflow's saved automation settings.
    pub fn set_project_included(
        &self,
        command: &str,
        id: &SymphonyProjectId,
        included: bool,
    ) -> Result<bool, Error> {
        self.mutate(|state| {
            let fingerprint = project_fingerprint(Some(id), &("scope", included))?;
            if receipt(state, command, &fingerprint)?.is_some() {
                return Ok(false);
            }
            if deleted(&state.deleted_projects, Some(id)) {
                return Err(Error::NotFound);
            }
            state.project_scope.insert(id.to_string(), included);
            state
                .commands
                .insert(command.into(), (fingerprint, format!("scope:{id}")));
            Ok(true)
        })
    }

    pub fn update_issue_settings(
        &self,
        command: &str,
        change: SymphonyIssueSettingChange,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let fingerprint = identity(&serde_json::to_string(&("issue-settings", &change))?);
            if receipt(state, command, &fingerprint)?.is_some() {
                return Ok(());
            }
            let settings = &mut state.issue_settings;
            match change {
                SymphonyIssueSettingChange::AutoSync(value) => settings.auto_sync = value,
                SymphonyIssueSettingChange::IntervalMinutes(value) => {
                    settings.interval_minutes = value
                }
                SymphonyIssueSettingChange::AutoFetchLabels(value) => {
                    settings.auto_fetch_labels = value
                }
                SymphonyIssueSettingChange::AutoDispatch(value) => settings.auto_dispatch = value,
                SymphonyIssueSettingChange::TeamId(value) => settings.team_id = value,
                SymphonyIssueSettingChange::MaxConcurrentAgents(value) => {
                    settings.max_concurrent_agents = value
                }
                SymphonyIssueSettingChange::UseIssueWorktrees(value) => {
                    settings.use_issue_worktrees = value
                }
                SymphonyIssueSettingChange::IndependentReview(value) => {
                    settings.independent_review = value
                }
                SymphonyIssueSettingChange::MaxReworkRounds(value) => {
                    if value > 10 {
                        return Err(Error::Invalid("invalid maximum rework rounds".into()));
                    }
                    settings.max_rework_rounds = value
                }
                SymphonyIssueSettingChange::MergeAfterTests(value) => {
                    settings.merge_after_tests = value
                }
                SymphonyIssueSettingChange::ConfirmBeforeMerge(value) => {
                    settings.confirm_before_merge = value
                }
            }
            // Validate even with no projects, including the saved interval while sync is off.
            crate::workflow::validate_automation(
                Some(settings.interval_minutes),
                settings.max_concurrent_agents,
            )?;
            let options = default_automation(settings);
            for plan in state.workflows.values_mut() {
                if plan.custom_automation {
                    continue;
                }
                if let Some(current) = plan
                    .workflow
                    .automation()
                    .filter(|_| plan.project_id.is_some())
                {
                    if current != options {
                        plan.set_automation(plan.enabled, &options)?;
                    }
                } else {
                    plan.workflow.max_concurrent_agents = settings.max_concurrent_agents;
                }
            }
            state
                .commands
                .insert(command.into(), (fingerprint, String::new()));
            Ok(())
        })
    }

    /// Commit a repository's dispatch state and scheduling overrides atomically.
    pub fn configure_automation(
        &self,
        command: &str,
        project_id: &SymphonyProjectId,
        id: &str,
        enabled: bool,
        options: Option<&SymphonyAutomation>,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            state.ensure_live(Some(project_id))?;
            let fingerprint =
                project_fingerprint(Some(project_id), &("automation", id, enabled, options))?;
            if receipt(state, command, &fingerprint)?.is_some() {
                return Ok(());
            }
            let plan = state.workflows.get_mut(id).ok_or(Error::NotFound)?;
            if plan.project_id.as_ref() != Some(project_id) {
                return Err(Error::Conflict);
            }
            plan.custom_automation = options.is_some();
            let defaults = default_automation(&state.issue_settings);
            plan.set_automation(enabled, options.unwrap_or(&defaults))?;
            state
                .commands
                .insert(command.into(), (fingerprint, id.into()));
            Ok(())
        })
    }

    /// Coalesce refresh requests with the tracker poll already running for this workflow.
    pub fn request_pull(
        &self,
        workflow_id: &str,
        project_id: Option<&SymphonyProjectId>,
        required_labels: Option<Vec<String>>,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            state.ensure_live(project_id)?;
            state
                .workflows
                .get_mut(workflow_id)
                .ok_or(Error::NotFound)?
                .request_pull(project_id, &state.issue_settings, required_labels)
        })
    }

    pub fn request_repository_pull(
        &self,
        directory: &Path,
        repository: &str,
        project_id: Option<&SymphonyProjectId>,
        required_labels: Vec<String>,
    ) -> Result<(), Error> {
        let workflow = Workflow::builtin_github(directory, repository)?;
        self.mutate(|state| {
            state.ensure_live(project_id)?;
            let id = workflow.id.clone();
            if !state.workflows.contains_key(&id) {
                // First and subsequent pulls claim the source through the same path.
                save_workflow(state, workflow)?;
            }
            state
                .workflows
                .get_mut(&id)
                .ok_or(Error::NotFound)?
                .request_pull(project_id, &state.issue_settings, Some(required_labels))
        })
    }

    pub async fn publish<E>(
        &self,
        submission: GitHubSubmission<'_>,
        create: impl AsyncFnOnce() -> Result<Issue, PublishError<E>>,
    ) -> Result<String, PublishError<E>> {
        let GitHubSubmission {
            labels,
            command,
            project,
            directory,
            repository,
            template,
            title,
            description,
            mode,
        } = submission;
        if title.trim().is_empty() || title.len() > 4096 || description.len() > 256 * 1024 {
            return Err(Error::Invalid("invalid issue content".into()).into());
        }
        let workflow = Workflow::builtin_github(directory, repository)?;
        let content = ("publish", &workflow.id, &template, title, description, mode);
        let fingerprint = if labels.is_empty() {
            project_fingerprint(Some(project), &content)?
        } else {
            project_fingerprint(Some(project), &(content, labels))?
        };
        self.publish_issue(
            project,
            command,
            workflow,
            fingerprint,
            Publication::New { template, mode },
            create,
        )
        .await
    }

    /// Publish only the persisted title and body of an issue owned by this project.
    /// One durable key per job also protects retries from a different window or repository.
    pub async fn publish_local<E>(
        &self,
        project: &SymphonyProjectId,
        id: &str,
        repository: &str,
        create: impl AsyncFnOnce(&str, &str) -> Result<Issue, PublishError<E>>,
    ) -> Result<String, PublishError<E>> {
        let command = format!("publish-local:{id}");
        let fingerprint = project_fingerprint(Some(project), &("publish-local", id, repository))?;
        let state = self.read()?;
        state.ensure_live(Some(project))?;
        let job = state.jobs.get(id).ok_or(Error::NotFound)?;
        if job.project_id.as_ref() != Some(project) {
            return Err(Error::Conflict.into());
        }
        if let Some(prior) = receipt(&state, &command, &fingerprint)? {
            return if prior.is_empty() {
                Err(PublishError::Uncertain)
            } else {
                Ok(prior)
            };
        }
        let source = &state
            .workflows
            .get(&job.workflow_id)
            .ok_or(Error::NotFound)?
            .workflow;
        if !job.issue.local || source.tracker != crate::Tracker::Local {
            return Err(Error::Conflict.into());
        }
        let workflow = Workflow::builtin_github(Path::new(&source.directory), repository)?;
        let title = job.issue.title.clone();
        let body = job.issue.description.clone();
        drop(state);
        self.publish_issue(
            project,
            &command,
            workflow,
            fingerprint,
            Publication::Local(id),
            async || create(&title, &body).await,
        )
        .await
    }

    /// Reserve the command durably before the POST. An unknown outcome must never
    /// turn a retry into a second issue. No SQLite lock spans the network request.
    async fn publish_issue<E>(
        &self,
        project: &SymphonyProjectId,
        command: &str,
        workflow: Workflow,
        fingerprint: String,
        source: Publication<'_>,
        create: impl AsyncFnOnce() -> Result<Issue, PublishError<E>>,
    ) -> Result<String, PublishError<E>> {
        let id = workflow.id.clone();
        let crate::Tracker::Github { repo } = workflow.tracker.clone() else {
            return Err(Error::Invalid("expected GitHub repository".into()).into());
        };
        {
            let mut publishing = self.publishing.lock().map_err(|_| Error::LockPoisoned)?;
            let prior = self.mutate(|state| {
                state.ensure_live(Some(project))?;
                if let Some(prior) = receipt(state, command, &fingerprint)? {
                    return Ok(Some(prior));
                }
                if publishing.contains(&repo)
                    || state
                        .workflows
                        .get(&id)
                        .and_then(|plan| plan.project_id.as_ref())
                        .is_some_and(|owner| owner != project)
                {
                    return Err(Error::Conflict);
                }
                if (matches!(source, Publication::New { .. }) && state.jobs.len() >= 2000)
                    || (state.workflows.len() >= 100 && !state.workflows.contains_key(&id))
                {
                    return Err(Error::Invalid("workflow capacity reached".into()));
                }
                state
                    .commands
                    .insert(command.into(), (fingerprint.clone(), String::new()));
                Ok(None)
            })?;
            if let Some(prior) = prior {
                return if prior.is_empty() {
                    Err(PublishError::Uncertain)
                } else {
                    Ok(prior)
                };
            }
            publishing.insert(repo.clone());
        }
        // Dropping a pending POST must release the repository, but keep the
        // durable command receipt because the remote outcome is unknown.
        struct PublicationLease<'a> {
            pending: &'a Mutex<BTreeSet<String>>,
            repo: &'a str,
        }
        impl Drop for PublicationLease<'_> {
            fn drop(&mut self) {
                self.pending
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .remove(self.repo);
            }
        }
        let _lease = PublicationLease {
            pending: &self.publishing,
            repo: &repo,
        };
        let response = create().await;
        let issue = match response {
            Ok(issue) => issue,
            Err(PublishError::Uncertain) => return Err(PublishError::Uncertain),
            Err(error) => {
                self.mutate(|state| {
                    state.commands.remove(command);
                    Ok(())
                })?;
                return Err(error);
            }
        };
        self.mutate(|state| {
            state.ensure_live(Some(project))?;
            issue.validate()?;
            if !state.workflows.contains_key(&id) {
                save_workflow(state, workflow)?;
                let plan = state.workflows.get_mut(&id).ok_or(Error::NotFound)?;
                // Publishing a single issue does not opt into importing a repository.
                plan.workflow.published_only = true;
                plan.polled_at = crate::now();
            }
            let plan = state.workflows.get_mut(&id).ok_or(Error::NotFound)?;
            if plan
                .project_id
                .as_ref()
                .is_some_and(|owner| owner != project)
            {
                return Err(Error::Conflict);
            }
            if plan.project_id.is_none() {
                plan.project_id = Some(project.clone());
                plan.workflow.source_owner = project.as_str().into();
                plan.workflow
                    .set_automation(&default_automation(&state.issue_settings))?;
            }
            plan.workflow.published_ids.insert(issue.id.clone());
            plan.workflow.refresh_automation_digest()?;
            let job_id = match source {
                Publication::New { template, mode } => {
                    let job = insert_job(state, &id, Some(project.clone()), issue, crate::now())?;
                    if template == SymphonyTemplate::Development {
                        job.plan = TaskPlan::Planning {
                            input: String::new(),
                        };
                    }
                    if mode == SymphonySubmitMode::Backlog {
                        job.desired = SymphonyControl::Pause;
                        job.status = SymphonyTaskStatus::Paused;
                    }
                    job.id.clone()
                }
                Publication::Local(local_id) => {
                    // The scheduler may have advanced this job during the POST. Keep its
                    // latest execution, review and frozen invocation, changing only the source.
                    let job = state.jobs.get_mut(local_id).ok_or(Error::NotFound)?;
                    if job.project_id.as_ref() != Some(project) || !job.issue.local {
                        return Err(Error::Conflict);
                    }
                    let old = &state.workflows[&job.workflow_id].workflow;
                    let previous = job.plan_input(old)?;
                    let unchanged = job.issue.title == issue.title
                        && job.issue.description == issue.description;
                    job.accepted_before_publish = job.desired == SymphonyControl::Complete;
                    job.workflow_id = id.clone();
                    job.issue = issue;
                    let next = job.plan_input(&state.workflows[&id].workflow)?;
                    match &mut job.plan {
                        TaskPlan::Direct if old.plan_first => {
                            job.plan = TaskPlan::Planning { input: next }
                        }
                        TaskPlan::Planning { input }
                        | TaskPlan::AwaitingApproval { input, .. }
                        | TaskPlan::Approved { input }
                            if unchanged && *input == previous =>
                        {
                            *input = next
                        }
                        _ => {}
                    }
                    let old_id = old.id.clone();
                    state.prune_source(&old_id);
                    local_id.to_owned()
                }
            };
            state
                .commands
                .insert(command.into(), (fingerprint, job_id.clone()));
            Ok(job_id)
        })
        .map_err(|_| PublishError::Uncertain)
    }

    pub fn submit(
        &self,
        command: &str,
        project_id: Option<&SymphonyProjectId>,
        directory: &Path,
        template: SymphonyTemplate,
        title: &str,
        description: &str,
        mode: SymphonySubmitMode,
    ) -> Result<String, Error> {
        self.submit_with_fields(
            command,
            project_id,
            directory,
            template,
            title,
            description,
            mode,
            IssueFields::default(),
        )
    }

    pub fn submit_with_fields(
        &self,
        command: &str,
        project_id: Option<&SymphonyProjectId>,
        directory: &Path,
        template: SymphonyTemplate,
        title: &str,
        description: &str,
        mode: SymphonySubmitMode,
        fields: IssueFields,
    ) -> Result<String, Error> {
        let workflow = Workflow::builtin_local(directory, template)?;
        self.submit_task(
            command,
            project_id,
            workflow,
            title,
            description,
            mode,
            fields,
        )
    }

    fn submit_task(
        &self,
        command: &str,
        project_id: Option<&SymphonyProjectId>,
        workflow: Workflow,
        title: &str,
        description: &str,
        mode: SymphonySubmitMode,
        fields: IssueFields,
    ) -> Result<String, Error> {
        let workflow_id = workflow.id.clone();
        self.mutate(|state| {
            state.ensure_live(project_id)?;
            let kind = match mode {
                SymphonySubmitMode::Queue => "submit",
                SymphonySubmitMode::Backlog => "submit-backlog",
            };
            let content = (kind, &workflow_id, title, description);
            let fingerprint = if fields.labels.is_empty() && fields.priority.is_none() {
                project_fingerprint(project_id, &content)?
            } else {
                project_fingerprint(project_id, &(content, &fields.labels, fields.priority))?
            };
            if let Some(id) = receipt(state, command, &fingerprint)? {
                return Ok(id);
            }
            if !state.workflows.contains_key(&workflow_id) {
                save_workflow(state, workflow)?;
            }
            if let Some(owner) = &state.workflows[&workflow_id].project_id
                && Some(owner) != project_id
            {
                return Err(Error::Conflict);
            }
            let id = identity(&format!("local:{command}"));
            let created_at = chrono::Utc::now();
            let issue = Issue {
                id: id.clone(),
                identifier: format!("ASH-{}", &id[id.len() - 8..]),
                title: title.into(),
                description: description.into(),
                state: "Todo".into(),
                url: None,
                labels: fields.labels,
                priority: fields.priority.map(i64::from),
                created_at: created_at.to_rfc3339(),
                updated_at: None,
                closed_at: None,
                due_at: None,
                milestone: None,
                creator: None,
                parent_issue_id: None,
                assignees: Vec::new(),
                branch_name: None,
                assignee_id: None,
                blocked_by: BTreeMap::new(),
                local: true,
                dispatchable: true,
            };
            issue.validate()?;
            let job = insert_job(
                state,
                &workflow_id,
                project_id.cloned(),
                issue,
                created_at.timestamp_millis() as u64,
            )?;
            if mode == SymphonySubmitMode::Backlog {
                job.desired = SymphonyControl::Pause;
                job.status = SymphonyTaskStatus::Paused;
            }
            let job_id = job.id.clone();
            state
                .commands
                .insert(command.into(), (fingerprint, job_id.clone()));
            Ok(job_id)
        })
    }

    pub fn control(&self, command: &str, id: &str, control: SymphonyControl) -> Result<(), Error> {
        self.change_control(command, id, control, None, None)
    }

    pub fn approve_plan(&self, command: &str, id: &str, turn: &TurnId) -> Result<(), Error> {
        self.change_control(command, id, SymphonyControl::Run, Some(turn), None)
    }

    pub fn accept_result(&self, command: &str, id: &str, turn: &TurnId) -> Result<(), Error> {
        self.change_control(command, id, SymphonyControl::Complete, Some(turn), None)
    }

    /// Reopen exactly one accepted local implementation. A duplicate receipt
    /// must never reopen the next implementation, even after a restart.
    pub fn repair_result(
        &self,
        command: &str,
        id: &str,
        turn: &TurnId,
        note: &str,
    ) -> Result<(), Error> {
        self.change_control(command, id, SymphonyControl::Run, None, Some((turn, note)))
    }

    fn change_control(
        &self,
        command: &str,
        id: &str,
        control: SymphonyControl,
        approval: Option<&TurnId>,
        repair: Option<(&TurnId, &str)>,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let fingerprint = if let Some(input) = repair {
                identity(&serde_json::to_string(&("workflow-repair", id, input))?)
            } else {
                identity(&serde_json::to_string(&("control", id, control, approval))?)
            };
            if receipt(state, command, &fingerprint)?.is_some() {
                return Ok(());
            }
            let job = state.jobs.get_mut(id).ok_or(Error::NotFound)?;
            if deleted(&state.deleted_projects, job.project_id.as_ref()) {
                return Err(Error::NotFound);
            }
            let before = BoardStatus::of(&state.workflows, job);
            if let Some((turn, note)) = repair {
                if !job.issue.local
                    || job.tracker_missing
                    || job.tracker_retired
                    || job.accepted_turn_id.as_ref() != Some(turn)
                    || job.turn_id.as_ref() != Some(turn)
                    || board_stage(&state.workflows, job) != SymphonyBoardStage::Done
                    || note.is_empty()
                    || note.len() > 4000
                {
                    return Err(Error::Conflict);
                }
                job.review.workflow_command = Some(command.to_owned());
                job.review.workflow_note = Some(note.to_owned());
            } else if approval.is_none() {
                job.review.workflow_command = None;
                job.review.workflow_note = None;
            }
            if let Some(turn) = approval
                && control == SymphonyControl::Complete
            {
                if job.review_turn_id() != Some(turn)
                    || board_stage(&state.workflows, job) != SymphonyBoardStage::InReview
                {
                    return Err(Error::Conflict);
                }
                job.accepted_turn_id = Some(turn.clone());
            } else if let Some(turn) = approval {
                let workflow = &state
                    .workflows
                    .get(&job.workflow_id)
                    .ok_or(Error::NotFound)?
                    .workflow;
                let TaskPlan::AwaitingApproval { input, turn_id } = &job.plan else {
                    return Err(Error::Conflict);
                };
                if turn_id != turn
                    || job.pending_plan_turn_id() != Some(turn)
                    || *input != job.plan_input(workflow)?
                {
                    return Err(Error::Conflict);
                }
                job.plan = TaskPlan::Approved {
                    input: input.clone(),
                };
            } else if matches!(
                job.plan,
                TaskPlan::Planning { .. } | TaskPlan::AwaitingApproval { .. }
            ) && control == SymphonyControl::Complete
            {
                return Err(Error::Conflict);
            }
            job.review.last_poll = None;
            if !active(job.status) {
                job.review.feedback = None;
                if control == SymphonyControl::Run {
                    job.error = None;
                }
            }
            if control != SymphonyControl::Complete {
                job.accepted_turn_id = None;
            }
            job.desired = control;
            job.accepted_before_publish = false;
            job.tracker_retired = false;
            job.awaiting_dispatch = false;
            if control == SymphonyControl::Complete {
                job.cleanup_pending = job.workspace_root.is_some();
            }
            if active(job.status) {
                if control != SymphonyControl::Run {
                    job.status = SymphonyTaskStatus::Stopping;
                }
            } else {
                job.status = match control {
                    SymphonyControl::Run => SymphonyTaskStatus::Pending,
                    SymphonyControl::Pause => SymphonyTaskStatus::Paused,
                    SymphonyControl::Complete => SymphonyTaskStatus::Completed,
                };
                job.retry_at = 0;
                job.failures = 0;
                job.retry_attempt = 0;
                job.turn_number = 0;
                job.worker_prepared = false;
            }
            before.record_change(&state.workflows, job, crate::now());
            state
                .commands
                .insert(command.into(), (fingerprint, id.into()));
            Ok(())
        })
    }

    pub fn jobs(&self) -> Result<Vec<Job>, Error> {
        Ok(self.read()?.jobs.into_values().collect())
    }

    pub fn job(&self, id: &str) -> Result<Job, Error> {
        self.read()?.jobs.remove(id).ok_or(Error::NotFound)
    }

    pub fn board(&self) -> Result<BoardSnapshot, Error> {
        let state = self.read()?;
        let jobs = state
            .jobs
            .into_values()
            .filter(|job| !deleted(&state.deleted_projects, job.project_id.as_ref()))
            .map(|job| {
                let stage = board_stage(&state.workflows, &job);
                (job, stage)
            })
            .collect();
        let workflows = state
            .workflows
            .into_values()
            .filter(|plan| !deleted(&state.deleted_projects, plan.project_id.as_ref()))
            .map(|plan| SymphonyWorkflow {
                project_id: plan.project_id,
                automation: plan.workflow.automation(),
                custom_automation: plan.custom_automation,
                required_labels: plan.workflow.required_labels,
                plan_first: plan.workflow.plan_first,
                id: plan.workflow.id,
                directory: plan.workflow.directory,
                repository: match &plan.workflow.tracker {
                    crate::Tracker::Github { repo } => Some(repo.clone()),
                    crate::Tracker::Local => None,
                },
                tracker: match plan.workflow.tracker {
                    crate::Tracker::Local => "local",
                    crate::Tracker::Github { .. } => "github",
                }
                .into(),
                enabled: plan.enabled,
                auto_dispatch: plan.workflow.auto_dispatch,
                pull_requested: plan.pull_requested,
                pull_error: plan.pull_error,
                max_concurrent_agents: plan.workflow.max_concurrent_agents,
                error: plan.error,
            })
            .collect();
        Ok(BoardSnapshot {
            issue_settings: state.issue_settings,
            workflows,
            jobs,
        })
    }

    pub fn board_job(&self, id: &str) -> Result<(Job, SymphonyBoardStage), Error> {
        let mut state = self.read()?;
        let job = state.jobs.remove(id).ok_or(Error::NotFound)?;
        state.ensure_live(job.project_id.as_ref())?;
        let stage = board_stage(&state.workflows, &job);
        Ok((job, stage))
    }

    pub fn workflow(&self, id: &str) -> Result<Workflow, Error> {
        self.read()?
            .workflows
            .remove(id)
            .map(|plan| plan.workflow)
            .ok_or(Error::NotFound)
    }

    pub(crate) fn scheduler_snapshot(&self) -> Result<SchedulerSnapshot, Error> {
        let state = self.read()?;
        Ok(SchedulerSnapshot {
            settings: state.issue_settings,
            plans: state
                .workflows
                .into_iter()
                .filter(|(_, plan)| {
                    !deleted(&state.deleted_projects, plan.project_id.as_ref())
                        && !excluded(&state.project_scope, plan.project_id.as_ref())
                })
                .collect(),
            jobs: state.jobs,
        })
    }

    pub(crate) fn apply_sync(
        &self,
        workflow: &Workflow,
        batch: IssueBatch,
        now: u64,
    ) -> Result<(), Error> {
        // A concurrent pull must not dispatch a newly posted backlog issue.
        let publishing = self.publishing.lock().map_err(|_| Error::LockPoisoned)?;
        if let crate::Tracker::Github { repo } = &workflow.tracker
            && publishing.contains(repo)
        {
            return Ok(());
        }
        let IssueBatch {
            issues,
            missing,
            checkpoint,
            retry_at_ms,
        } = batch;
        for issue in &issues {
            issue.validate()?;
        }
        self.mutate(|state| {
            let Some(plan) = state.workflows.get(&workflow.id) else {
                return Ok(());
            };
            if plan.workflow.digest != workflow.digest
                || plan.workflow.published_ids != workflow.published_ids
                || plan.workflow.issue_revision != workflow.issue_revision
                || deleted(&state.deleted_projects, plan.project_id.as_ref())
                || excluded(&state.project_scope, plan.project_id.as_ref())
            {
                return Ok(());
            }
            let auto_dispatch = plan.enabled && workflow.auto_dispatch;
            let project_id = plan.project_id.clone();
            for job in state.jobs.values_mut().filter(|job| {
                job.workflow_id == workflow.id
                    && !job.issue.local
                    && missing.contains(&job.issue.id)
            }) {
                let before = BoardStatus::of(&state.workflows, job);
                job.desired = SymphonyControl::Complete;
                job.tracker_retired = true;
                job.tracker_missing = true;
                job.status = if active(job.status) {
                    SymphonyTaskStatus::Stopping
                } else {
                    SymphonyTaskStatus::Completed
                };
                before.record_change(&state.workflows, job, now);
            }
            // A published local job keeps its original ID. A pull from another folder
            // in the same project must not dispatch the same published issue again.
            let existing: BTreeMap<_, _> = state
                .jobs
                .values()
                .filter(|job| job.workflow_id == workflow.id)
                .map(|job| (job.issue.id.clone(), job.id.clone()))
                .collect();
            let elsewhere: BTreeSet<_> = state
                .workflows
                .values()
                .filter(|other| {
                    other.workflow.id != workflow.id
                        && other.project_id == project_id
                        && other.workflow.tracker == workflow.tracker
                })
                .flat_map(|other| other.workflow.published_ids.iter().cloned())
                .collect();
            for issue in issues {
                if elsewhere.contains(&issue.id) {
                    continue;
                }
                let id = existing.get(&issue.id).cloned().unwrap_or_else(|| {
                    job_identity(state, &workflow.id, project_id.as_ref(), &issue)
                });
                if let Some(job) = state.jobs.get_mut(&id) {
                    if issue.updated_at_ms() < job.issue.updated_at_ms()
                        || (job.issue == issue
                            && job.tracker_retired
                            && !job.tracker_missing
                            && !workflow.active(&issue))
                    {
                        continue;
                    }
                    let before = BoardStatus::of(&state.workflows, job);
                    job.apply_tracker_issue(workflow, issue, auto_dispatch);
                    before.record_change(&state.workflows, job, now);
                } else if workflow.active(&issue) {
                    let queue = auto_dispatch && workflow.dispatchable(&issue);
                    let job = insert_job(state, &workflow.id, project_id.clone(), issue, now)?;
                    if !queue {
                        hold_for_dispatch(job);
                    }
                }
            }
            let plan = state.workflows.get_mut(&workflow.id).unwrap();
            // Commit the cursor and all pages in the same SQLite transaction.
            plan.checkpoint = Some(checkpoint);
            plan.polled_at = now;
            plan.pull_requested = false;
            plan.pull_error = None;
            plan.error = None;
            state.defer_github(retry_at_ms);
            Ok(())
        })
    }

    /// Apply a single authoritative response without treating other issues as missing.
    pub fn sync_issue(&self, original: &Job, issue: Issue) -> Result<bool, Error> {
        issue.validate()?;
        self.mutate(|state| {
            state.ensure_live(original.project_id.as_ref())?;
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.workflow_id != original.workflow_id
                || job.project_id != original.project_id
                || job.issue.local
                || issue.local
                || job.issue.id != issue.id
            {
                return Err(Error::Conflict);
            }
            if job.issue == issue && !job.tracker_missing {
                return Ok(false);
            }
            // A newer observation can win while the HTTP request is in flight.
            if job.issue != original.issue && job.issue.updated_at_ms() >= issue.updated_at_ms() {
                return Err(Error::Conflict);
            }
            let before = BoardStatus::of(&state.workflows, job);
            let plan = state
                .workflows
                .get_mut(&job.workflow_id)
                .ok_or(Error::NotFound)?;
            plan.workflow.issue_revision += 1;
            job.apply_tracker_issue(
                &plan.workflow,
                issue,
                plan.enabled && plan.workflow.auto_dispatch,
            );
            before.record_change(&state.workflows, job, crate::now());
            Ok(true)
        })
    }

    pub(crate) fn poll_error(
        &self,
        id: &str,
        digest: &str,
        error: SyncError,
        now: u64,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let plan = state.workflows.get_mut(id).ok_or(Error::NotFound)?;
            if plan.workflow.digest == digest {
                let SyncError {
                    message,
                    retry_at_ms,
                } = error;
                // A manual request can coalesce with an already running scheduled poll.
                (plan.pull_error, plan.error) = if plan.pull_requested {
                    (Some(message), None)
                } else {
                    (None, Some(message))
                };
                plan.polled_at = now;
                plan.pull_requested = false;
                state.defer_github(retry_at_ms);
            }
            Ok(())
        })
    }

    /// Refreshing one issue never retires unrelated work. A failed tracker read calls neither this
    /// operation nor apply_sync, preserving claims until the retry can establish the current state.
    pub fn revalidate(&self, original: &Job, issue: Option<Issue>) -> Result<Job, Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.workflow_id != original.workflow_id || job.attempt != original.attempt || job.turn_number != original.turn_number
                || deleted(&state.deleted_projects, job.project_id.as_ref()) {
                return Ok(job.clone());
            }
            let before = BoardStatus::of(&state.workflows, job);
            // Keep a newer edit, including a close, if the worker's read started first.
            let issue = if job.issue == original.issue { issue } else { Some(job.issue.clone()) };
            let workflow = &mut state.workflows.get_mut(&job.workflow_id).ok_or(Error::NotFound)?.workflow;
            if issue.as_ref() != Some(&job.issue) || job.tracker_missing {
                workflow.issue_revision += 1;
            }
            if let Some(issue) = issue {
                issue.validate()?;
                job.tracker_missing = false;
                if !workflow.dispatchable(&issue) {
                    job.desired = SymphonyControl::Complete;
                    job.tracker_retired = true;
                }
                job.cleanup_pending = workflow.terminal(&issue);
                job.issue = issue;
            } else {
                job.desired = SymphonyControl::Complete;
                job.tracker_retired = true;
                job.tracker_missing = true;
            }
            if let Some(invocation) = &job.invocation
                && !invocation.prepared && job.desired == SymphonyControl::Run
                && !matches!(job.plan, TaskPlan::Direct) {
                // Tracker content can change between approval and the final preflight read.
                let input = job.plan_input(workflow)?;
                if !matches!(&job.plan, TaskPlan::Approved { input: approved } if *approved == input) {
                    job.plan = TaskPlan::Planning { input };
                }
            }
            if let Some(invocation) = &mut job.invocation
                && !invocation.prepared
                && job.turn_number == 1
            {
                invocation.prompt = invocation.workflow.render_stage(
                    &job.issue,
                    (job.retry_attempt > 0).then_some(job.retry_attempt),
                    job.turn_number,
                    matches!(job.plan, TaskPlan::Planning { .. }),
                    job.review.feedback.as_deref(),
                    &invocation.issue_settings,
                )?;
                append_repair_note(&mut invocation.prompt, job.review.workflow_note.as_deref());
            }
            before.record_change(&state.workflows, job, crate::now());
            Ok(job.clone())
        })
    }

    pub fn cleaned(&self, id: &str) -> Result<(), Error> {
        self.mutate(|state| {
            state
                .jobs
                .get_mut(id)
                .ok_or(Error::NotFound)?
                .cleanup_pending = false;
            Ok(())
        })
    }
    pub fn bound_workspace(&self, id: &str, root: String) -> Result<(), Error> {
        self.mutate(|state| {
            state
                .jobs
                .get_mut(id)
                .ok_or(Error::NotFound)?
                .workspace_root = Some(root);
            Ok(())
        })
    }

    /// Reservations count before any IO. Recovery reuses this frozen attempt and Core command.
    pub fn reserve(&self, now: u64) -> Result<Vec<Job>, Error> {
        self.mutate(|state| {
            // Count occupancy once per transaction, including continuations that
            // still own their slot while waiting for the next Turn.
            let mut slots = BTreeMap::<Option<&str>, Occupancy>::new();
            let mut candidates = Vec::new();
            for job in state.jobs.values_mut() {
                if job.holds_slot() {
                    let plan = state
                        .workflows
                        .get(&job.workflow_id)
                        .ok_or(Error::NotFound)?;
                    slots.entry(plan.slot_pool()).or_default().occupy(job);
                }
                if matches!(
                    job.status,
                    SymphonyTaskStatus::Pending | SymphonyTaskStatus::Retrying
                ) && job.retry_at <= now
                    && job.desired == SymphonyControl::Run
                {
                    candidates.push(job);
                }
            }
            candidates.sort_by_cached_key(|job| {
                (
                    job.issue
                        .priority
                        .filter(|priority| {
                            (1..=4).contains(priority) || (job.issue.local && *priority == 0)
                        })
                        .unwrap_or(5),
                    // Local creation times are for display. Only tracker timestamps
                    // participate in dispatch, keeping local ties ordered by ID.
                    if job.issue.local {
                        i64::MAX
                    } else {
                        chrono::DateTime::parse_from_rfc3339(&job.issue.created_at)
                            .map(|date| date.timestamp_micros())
                            .unwrap_or(i64::MAX)
                    },
                    job.issue.identifier.clone(),
                )
            });
            let mut reserved = Vec::new();
            for job in candidates {
                let plan = state
                    .workflows
                    .get(&job.workflow_id)
                    .ok_or(Error::NotFound)?;
                if excluded(
                    &state.project_scope,
                    job.project_id.as_ref().or(plan.project_id.as_ref()),
                ) || !plan.enabled
                    || !plan.workflow.dispatchable(&job.issue)
                {
                    continue;
                }
                let occupied = slots.entry(plan.slot_pool()).or_default();
                if !occupied.can_admit(job, &plan.workflow) {
                    if job.status == SymphonyTaskStatus::Retrying {
                        job.schedule_retry(
                            "no available orchestrator slots".into(),
                            plan.workflow.max_retry_backoff_ms,
                            now,
                        );
                    }
                    continue;
                }
                let held = job.holds_slot();
                let before = BoardStatus::of(&state.workflows, job);
                job.prepare_attempt(&plan.workflow, &state.issue_settings, now)?;
                before.record_change(&state.workflows, job, now);
                if job.status == SymphonyTaskStatus::Starting {
                    if !held {
                        occupied.occupy(job);
                    }
                    reserved.push(job.clone());
                }
            }
            Ok(reserved)
        })
    }

    /// A link added after handoff can start observation again. A link is never
    /// itself a request to execute work.
    pub fn refresh_review(&self, session: &SessionId) -> Result<(), Error> {
        self.mutate(|state| {
            for job in state.jobs.values_mut() {
                if job.session_id.as_ref() == Some(session) && job.waiting_for_review() {
                    job.review.last_poll = Some(0);
                }
            }
            Ok(())
        })
    }

    pub fn rework_enabled(&self, original: &Job) -> Result<bool, Error> {
        let state = self.read()?;
        let job = state.jobs.get(&original.id).ok_or(Error::NotFound)?;
        let plan = state
            .workflows
            .get(&job.workflow_id)
            .ok_or(Error::NotFound)?;
        Ok(!excluded(
            &state.project_scope,
            job.project_id.as_ref().or(plan.project_id.as_ref()),
        ) && job.desired == SymphonyControl::Run
            && job.rework_key() == original.rework_key()
            && job.review.handled.len() <= state.issue_settings.max_rework_rounds as usize
            && plan.review_interval(&state.issue_settings).is_some())
    }

    pub(crate) fn observe_review(
        &self,
        original: &Job,
        review: Review,
        now: u64,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            let plan = state
                .workflows
                .get(&job.workflow_id)
                .ok_or(Error::NotFound)?;
            if excluded(
                &state.project_scope,
                job.project_id.as_ref().or(plan.project_id.as_ref()),
            ) || job != original
                || !job
                    .review_due_at(plan, &state.issue_settings)
                    .is_some_and(|at| at <= now)
            {
                return Ok(());
            }
            job.review.last_poll = Some(now);
            match review {
                Review::Detached => job.review.last_poll = None,
                Review::Waiting => {}
                Review::Changes { key, context } => {
                    if job.review.handled.contains(&key) {
                        return Ok(());
                    }
                    let before = BoardStatus::of(&state.workflows, job);
                    job.review.last_poll = None;
                    if job.review.handled.len() >= state.issue_settings.max_rework_rounds as usize {
                        job.desired = SymphonyControl::Pause;
                        job.status = SymphonyTaskStatus::Paused;
                        job.error = Some("symphony.reworkLimit".into());
                    } else {
                        job.review.handled.push(key);
                        job.review.feedback = Some(context);
                        job.turn_number = 0;
                        job.worker_prepared = false;
                        job.retry_attempt = 0;
                        job.failures = 0;
                        job.retry_at = 0;
                        queue_issue(job);
                    }
                    before.record_change(&state.workflows, job, now);
                }
            }
            Ok(())
        })
    }

    pub fn observe(&self, original: &Job, observed: Observation, now: u64) -> Result<(), Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt != original.attempt
                || job.turn_number != original.turn_number
                || !active(job.status)
            {
                return Ok(());
            }
            let before = BoardStatus::of(&state.workflows, job);
            job.session_id = observed.session_id.or(job.session_id.clone());
            job.thread_id = observed.thread_id.or(job.thread_id.clone());
            job.turn_id = observed.turn_id.or(job.turn_id.clone());
            job.error = observed.error;
            if matches!(
                observed.status,
                SymphonyTaskStatus::Completed
                    | SymphonyTaskStatus::Pending
                    | SymphonyTaskStatus::Retrying
                    | SymphonyTaskStatus::Paused
            ) {
                if deleted(&state.deleted_projects, job.project_id.as_ref()) {
                    let workflow_id = job.workflow_id.clone();
                    state.jobs.remove(&original.id);
                    state.prune_source(&workflow_id);
                    return Ok(());
                }
                job.invocation = None;
                if job.desired == SymphonyControl::Run
                    && observed.status == SymphonyTaskStatus::Completed
                    && let TaskPlan::Planning { input } = &job.plan
                {
                    if let Some(turn_id) = &job.turn_id {
                        job.plan = TaskPlan::AwaitingApproval {
                            input: input.clone(),
                            turn_id: turn_id.clone(),
                        };
                    } else {
                        job.error = Some("The planning turn is missing".into());
                    }
                    job.status = SymphonyTaskStatus::Paused;
                    job.desired = SymphonyControl::Pause;
                    job.worker_prepared = false;
                    job.turn_number = 0;
                    job.retry_attempt = 0;
                    before.record_change(&state.workflows, job, now);
                    return Ok(());
                }
                job.status = match job.desired {
                    SymphonyControl::Pause => SymphonyTaskStatus::Paused,
                    SymphonyControl::Complete => SymphonyTaskStatus::Completed,
                    SymphonyControl::Run => observed.status,
                };
                match job.status {
                    SymphonyTaskStatus::Pending => {
                        job.failures = 0;
                        job.retry_at = 0;
                    }
                    SymphonyTaskStatus::Completed => {
                        job.review.feedback = None;
                        if !job.planning() {
                            job.review.workflow_note = None;
                        }
                        job.review.last_poll = job.waiting_for_review().then_some(0);
                        job.worker_prepared = false;
                        // A reopen can arrive while Core is acknowledging the close.
                        if job.tracker_retired
                            && !job.tracker_missing
                            && let Some(plan) = state.workflows.get(&job.workflow_id)
                            && plan.workflow.active(&job.issue)
                        {
                            job.apply_tracker_issue(
                                &plan.workflow,
                                job.issue.clone(),
                                plan.enabled && plan.workflow.auto_dispatch,
                            );
                        }
                    }
                    SymphonyTaskStatus::Retrying => {
                        let plan = state
                            .workflows
                            .get(&job.workflow_id)
                            .ok_or(Error::NotFound)?;
                        job.turn_number = 0;
                        job.worker_prepared = false;
                        job.failures = job.failures.saturating_add(1);
                        if job.review.workflow_note.is_some()
                            || plan
                                .workflow
                                .max_retries
                                .is_some_and(|limit| job.failures > limit)
                        {
                            job.status = SymphonyTaskStatus::Paused;
                            job.desired = SymphonyControl::Pause;
                        } else {
                            job.retry_attempt = job.retry_attempt.saturating_add(1);
                            job.retry_at = now.saturating_add(
                                retry_delay_ms(job.retry_attempt)
                                    .min(plan.workflow.max_retry_backoff_ms),
                            );
                        }
                    }
                    SymphonyTaskStatus::Paused => job.desired = SymphonyControl::Pause,
                    _ => unreachable!("only ended turns release their invocation"),
                }
            } else {
                job.status = if job.desired != SymphonyControl::Run {
                    SymphonyTaskStatus::Stopping
                } else {
                    observed.status
                };
            }
            before.record_change(&state.workflows, job, now);
            Ok(())
        })
    }

    /// Core sequence is the progress receipt. Waiting for a person never triggers a stall retry.
    pub fn stalled(
        &self,
        original: &Job,
        sequence: u64,
        waiting: bool,
        now: u64,
    ) -> Result<bool, Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt != original.attempt
                || job.turn_number != original.turn_number
                || !active(job.status)
            {
                return Ok(false);
            }
            if job.progress_sequence != Some(sequence) || waiting {
                job.progress_sequence = Some(sequence);
                job.progress_at = now;
            }
            let limit = job
                .invocation
                .as_ref()
                .map_or(0, |invocation| invocation.workflow.stall_timeout_ms);
            if !waiting && limit > 0 && now.saturating_sub(job.progress_at) > limit {
                job.timing_out = true;
            }
            Ok(job.timing_out)
        })
    }

    pub fn timed_out(&self, original: &Job) -> Result<(), Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt == original.attempt && job.turn_number == original.turn_number {
                job.timing_out = true;
            }
            Ok(())
        })
    }

    pub fn advance_error(&self, original: &Job, error: String) -> Result<(), Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt == original.attempt
                && job.turn_number == original.turn_number
                && active(job.status)
            {
                job.error = Some(error);
            }
            Ok(())
        })
    }

    pub fn prepared(
        &self,
        original: &Job,
        session: SessionId,
        thread: ThreadId,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt == original.attempt && job.turn_number == original.turn_number {
                job.session_id = Some(session);
                job.thread_id = Some(thread);
                job.setup_done = true;
                job.worker_prepared = true;
                if let Some(invocation) = &mut job.invocation {
                    invocation.prepared = true;
                }
            }
            Ok(())
        })
    }

    fn schedule(&self) -> Result<Schedule, Error> {
        ash_async_utils::block_on(async {
            let mut db = self.database.lock().await;
            // data_version changes only for commits by other connections. Sample it before
            // loading so a concurrent commit can cause at most one redundant refresh.
            let version: i64 = sqlx::query_scalar("PRAGMA data_version")
                .fetch_one(&mut *db)
                .await?;
            if let Some((cached, schedule)) =
                *self.schedule.lock().map_err(|_| Error::LockPoisoned)?
                && cached == version
            {
                return Ok(schedule);
            }
            let schedule = Schedule::from_state(&Self::load(&mut db).await?);
            *self.schedule.lock().map_err(|_| Error::LockPoisoned)? = Some((version, schedule));
            Ok(schedule)
        })
    }

    /// Local mutations signal the scheduler. Bound the wait for commits from
    /// other SQLite connections and never sleep past a known retry deadline.
    pub(crate) fn idle_wait(&self, now: u64) -> Result<std::time::Duration, Error> {
        let remaining = self
            .schedule()?
            .due_at
            .map_or(u64::MAX, |at| at.saturating_sub(now));
        Ok(std::time::Duration::from_millis(remaining.min(2_000)))
    }

    #[cfg(test)]
    pub(crate) fn work_due(&self, now: u64) -> Result<bool, Error> {
        Ok(self.idle_wait(now)?.is_zero())
    }

    pub fn needs_host(&self) -> Result<bool, Error> {
        Ok(self.schedule()?.needs_host)
    }
}

#[derive(Default)]
struct Occupancy {
    total: usize,
    by_state: BTreeMap<String, usize>,
}

impl Occupancy {
    fn occupy(&mut self, job: &Job) {
        self.total += 1;
        *self
            .by_state
            .entry(job.issue.state.trim().to_ascii_lowercase())
            .or_default() += 1;
    }

    fn can_admit(&self, job: &Job, workflow: &Workflow) -> bool {
        // A continuation competes with other workers, never with itself.
        let own = usize::from(job.holds_slot());
        if self.total - own >= workflow.max_concurrent_agents as usize {
            return false;
        }
        let state = job.issue.state.trim();
        let Some(limit) = workflow
            .max_concurrent_agents_by_state
            .iter()
            .find_map(|(key, limit)| key.eq_ignore_ascii_case(state).then_some(*limit))
        else {
            return true;
        };
        let occupied = self
            .by_state
            .get(&state.to_ascii_lowercase())
            .copied()
            .unwrap_or_default();
        occupied - own < limit as usize
    }
}

impl Job {
    fn apply_tracker_issue(&mut self, workflow: &Workflow, issue: Issue, auto_dispatch: bool) {
        if self.tracker_retired && workflow.active(&issue) {
            self.accepted_turn_id = None;
        }
        self.tracker_missing = false;
        if !workflow.active(&issue) {
            self.tracker_retired = true;
            self.cleanup_pending = workflow.terminal(&issue);
            self.desired = SymphonyControl::Complete;
            self.status = if active(self.status) {
                SymphonyTaskStatus::Stopping
            } else {
                SymphonyTaskStatus::Completed
            };
        } else {
            if self.tracker_retired {
                self.cleanup_pending = false;
                if self.status == SymphonyTaskStatus::Completed {
                    self.tracker_retired = false;
                    hold_for_dispatch(self);
                }
            }
            if auto_dispatch && self.awaiting_dispatch && workflow.dispatchable(&issue) {
                queue_issue(self);
            }
        }
        self.issue = issue;
    }

    fn waiting_for_review(&self) -> bool {
        self.status == SymphonyTaskStatus::Completed
            && self.desired == SymphonyControl::Run
            && !self.tracker_retired
            && self.session_id.is_some()
    }

    pub(crate) fn review_due_at(
        &self,
        plan: &Plan,
        settings: &SymphonyIssueSettings,
    ) -> Option<u64> {
        if !self.waiting_for_review() || !plan.workflow.dispatchable(&self.issue) {
            return None;
        }
        let last = self.review.last_poll?;
        let interval = plan.review_interval(settings)?;
        Some(if last == 0 {
            0
        } else {
            last.saturating_add(interval)
        })
    }

    /// The host checks the same linked feedback again before accepting a repair.
    pub fn rework_key(&self) -> Option<&str> {
        self.review.feedback.as_ref()?;
        self.review.handled.last().map(String::as_str)
    }

    pub fn workflow_repair_command(&self) -> Option<&str> {
        self.review.workflow_command.as_deref()
    }

    pub fn handled_review(&self, key: &str) -> bool {
        self.review.handled.iter().any(|seen| seen == key)
    }

    /// An open tracker issue alone cannot request a continuation. Only the current
    /// implementation turn's active step can, within the frozen batch limit.
    pub fn after_turn(&self, plan: Option<&PlanUpdate>) -> SymphonyTaskStatus {
        if self.planning() {
            return SymphonyTaskStatus::Completed;
        }
        let Some(plan) = plan else {
            return SymphonyTaskStatus::Completed;
        };
        if plan
            .steps
            .iter()
            .all(|step| step.status == PlanStepStatus::Completed)
        {
            SymphonyTaskStatus::Completed
        } else if plan
            .steps
            .iter()
            .any(|step| step.status == PlanStepStatus::InProgress)
            && self
                .invocation
                .as_ref()
                .is_some_and(|input| self.turn_number < input.workflow.max_turns)
        {
            SymphonyTaskStatus::Pending
        } else {
            SymphonyTaskStatus::Paused
        }
    }

    pub fn published_backlog(&self) -> bool {
        !self.issue.local
            && self.attempt == 0
            && self.status == SymphonyTaskStatus::Paused
            && !self.awaiting_dispatch
    }

    pub fn plan_first(&self) -> bool {
        !matches!(self.plan, TaskPlan::Direct)
    }

    pub fn planning(&self) -> bool {
        matches!(self.plan, TaskPlan::Planning { .. })
    }

    pub fn review_turn_id(&self) -> Option<&TurnId> {
        if self.issue.local
            && self.status == SymphonyTaskStatus::Completed
            && self.desired == SymphonyControl::Run
            && !self.tracker_retired
            && !self.tracker_missing
            && !matches!(
                self.plan,
                TaskPlan::Planning { .. } | TaskPlan::AwaitingApproval { .. }
            )
        {
            self.turn_id.as_ref()
        } else {
            None
        }
    }

    pub fn pending_plan_turn_id(&self) -> Option<&TurnId> {
        match &self.plan {
            TaskPlan::AwaitingApproval { turn_id, .. }
                if self.status == SymphonyTaskStatus::Paused && !self.tracker_retired =>
            {
                Some(turn_id)
            }
            _ => None,
        }
    }

    fn plan_input(&self, workflow: &Workflow) -> Result<String, Error> {
        Ok(identity(&serde_json::to_string(&(
            &workflow.digest,
            &self.issue.title,
            &self.issue.description,
        ))?))
    }

    fn holds_slot(&self) -> bool {
        active(self.status)
            || (self.status == SymphonyTaskStatus::Pending
                && self.worker_prepared
                && self.turn_number > 0)
    }

    fn prepare_attempt(
        &mut self,
        workflow: &Workflow,
        settings: &SymphonyIssueSettings,
        now: u64,
    ) -> Result<(), Error> {
        let next_turn = self
            .turn_number
            .checked_add(1)
            .ok_or_else(|| Error::Invalid("turn counter overflow".into()))?;
        if self.turn_number == 0 {
            self.attempt = self
                .attempt
                .checked_add(1)
                .ok_or_else(|| Error::Invalid("attempt counter overflow".into()))?;
            if workflow.plan_first || self.plan_first() {
                let input = self.plan_input(workflow)?;
                if !matches!(&self.plan, TaskPlan::Approved { input: approved } if *approved == input)
                {
                    self.plan = TaskPlan::Planning { input };
                }
            }
        }
        // Development is selected per published issue, while imports from the same
        // repository continue to use maintenance. Freeze only this turn's inputs.
        let mut workflow = workflow.clone();
        workflow.plan_first |= self.plan_first();
        workflow.published_ids.clear();
        let mut prompt = match workflow.render_stage(
            &self.issue,
            (self.retry_attempt > 0).then_some(self.retry_attempt),
            next_turn,
            self.planning(),
            self.review.feedback.as_deref(),
            settings,
        ) {
            Ok(prompt) => prompt,
            Err(error) => {
                self.failures = self.failures.saturating_add(1);
                self.schedule_retry(error.to_string(), workflow.max_retry_backoff_ms, now);
                return Ok(());
            }
        };
        self.turn_number = next_turn;
        self.status = SymphonyTaskStatus::Starting;
        self.progress_sequence = None;
        self.progress_at = now;
        self.timing_out = false;
        self.turn_id = None;
        if next_turn == 1 {
            append_repair_note(&mut prompt, self.review.workflow_note.as_deref());
        }
        self.invocation = Some(Invocation {
            issue_settings: settings.clone(),
            workflow,
            prompt,
            prepared: false,
        });
        self.error = None;
        Ok(())
    }

    fn schedule_retry(&mut self, error: String, max_backoff_ms: u64, now: u64) {
        if self.review.workflow_note.is_some() {
            self.status = SymphonyTaskStatus::Paused;
            self.desired = SymphonyControl::Pause;
            self.error = Some(error);
            return;
        }
        self.status = SymphonyTaskStatus::Retrying;
        self.retry_attempt = self.retry_attempt.saturating_add(1);
        self.error = Some(error);
        self.retry_at = now.saturating_add(retry_delay_ms(self.retry_attempt).min(max_backoff_ms));
    }
}

fn append_repair_note(prompt: &mut String, note: Option<&str>) {
    if let Some(note) = note {
        prompt.push_str("\n\n");
        prompt.push_str(note);
    }
}

fn retry_delay_ms(attempt: u32) -> u64 {
    10_000_u64 << attempt.saturating_sub(1).min(10)
}

pub(crate) fn active(status: SymphonyTaskStatus) -> bool {
    matches!(
        status,
        SymphonyTaskStatus::Starting
            | SymphonyTaskStatus::Running
            | SymphonyTaskStatus::Blocked
            | SymphonyTaskStatus::Stopping
    )
}

struct BoardStatus {
    stage: SymphonyBoardStage,
    backlog: bool,
    approval: bool,
    task: SymphonyTaskStatus,
}

impl BoardStatus {
    fn of(workflows: &BTreeMap<String, Plan>, job: &Job) -> Self {
        let stage = board_stage(workflows, job);
        Self {
            stage,
            backlog: stage == SymphonyBoardStage::Todo
                && job.issue.local
                && job.status == SymphonyTaskStatus::Paused,
            approval: job.pending_plan_turn_id().is_some(),
            task: job.status,
        }
    }

    fn record_change(self, workflows: &BTreeMap<String, Plan>, job: &mut Job, now: u64) {
        let next = Self::of(workflows, job);
        if self.stage != next.stage
            || self.backlog != next.backlog
            || self.approval != next.approval
        {
            job.status_changed_at_ms = Some(now);
            job.updated_at_ms = Some(now);
        } else if self.task != next.task {
            job.updated_at_ms = Some(now);
        }
    }
}

fn board_stage(workflows: &BTreeMap<String, Plan>, job: &Job) -> SymphonyBoardStage {
    if job.pending_plan_turn_id().is_some() {
        return SymphonyBoardStage::InReview;
    }
    match job.status {
        SymphonyTaskStatus::Pending if job.thread_id.is_none() => SymphonyBoardStage::Todo,
        SymphonyTaskStatus::Paused if job.attempt == 0 => SymphonyBoardStage::Todo,
        SymphonyTaskStatus::Pending
        | SymphonyTaskStatus::Starting
        | SymphonyTaskStatus::Running
        | SymphonyTaskStatus::Stopping => SymphonyBoardStage::InProgress,
        SymphonyTaskStatus::Blocked | SymphonyTaskStatus::Paused | SymphonyTaskStatus::Retrying => {
            SymphonyBoardStage::Attention
        }
        SymphonyTaskStatus::Completed if !job.issue.local => {
            // Tracker retirement can also mean a changed assignee, filter or project.
            if job.tracker_missing {
                return SymphonyBoardStage::Attention;
            }
            let workflow = workflows.get(&job.workflow_id).map(|plan| &plan.workflow);
            if (job.accepted_before_publish && !job.tracker_retired)
                || workflow.is_some_and(|workflow| workflow.terminal(&job.issue))
            {
                SymphonyBoardStage::Done
            } else if workflow.is_some_and(|workflow| {
                workflow.in_review(&job.issue) || job.desired == SymphonyControl::Run
            }) {
                SymphonyBoardStage::InReview
            } else {
                SymphonyBoardStage::Attention
            }
        }
        SymphonyTaskStatus::Completed if job.desired == SymphonyControl::Run => {
            SymphonyBoardStage::InReview
        }
        SymphonyTaskStatus::Completed => SymphonyBoardStage::Done,
    }
}

fn default_automation(settings: &SymphonyIssueSettings) -> SymphonyAutomation {
    SymphonyAutomation {
        interval_minutes: settings.auto_sync.then_some(settings.interval_minutes),
        auto_dispatch: settings.auto_dispatch,
        max_concurrent_agents: settings.max_concurrent_agents,
    }
}

fn save_workflow(state: &mut State, mut workflow: Workflow) -> Result<(), Error> {
    if state.workflows.len() >= 100 && !state.workflows.contains_key(&workflow.id) {
        return Err(Error::Invalid("too many workflows".into()));
    }
    workflow.max_concurrent_agents = state.issue_settings.max_concurrent_agents;
    state.workflows.insert(
        workflow.id.clone(),
        Plan {
            workflow,
            project_id: None,
            enabled: true,
            error: None,
            custom_automation: false,
            polled_at: 0,
            checkpoint: None,
            retry_at_ms: state
                .workflows
                .values()
                .map(|plan| plan.retry_at_ms)
                .max()
                .unwrap_or_default(),
            pull_requested: false,
            pull_error: None,
        },
    );
    Ok(())
}

fn hold_for_dispatch(job: &mut Job) {
    job.accepted_before_publish = false;
    job.desired = SymphonyControl::Pause;
    job.status = SymphonyTaskStatus::Paused;
    job.awaiting_dispatch = true;
}

fn queue_issue(job: &mut Job) {
    job.desired = SymphonyControl::Run;
    job.status = SymphonyTaskStatus::Pending;
    job.awaiting_dispatch = false;
}

fn job_identity(
    state: &State,
    workflow: &str,
    project: Option<&SymphonyProjectId>,
    issue: &Issue,
) -> String {
    let legacy = identity(&format!("{workflow}:{}", issue.id));
    // Preserve existing sessions, but a new project must never resume a deleted project's turn.
    if let Some(project) = project
        && !issue.local
        && !state.jobs.contains_key(&legacy)
    {
        return identity(&format!("{}:{legacy}", project.as_str()));
    }
    legacy
}

fn insert_job<'a>(
    state: &'a mut State,
    workflow_id: &str,
    project_id: Option<SymphonyProjectId>,
    issue: Issue,
    now: u64,
) -> Result<&'a mut Job, Error> {
    if state.jobs.len() >= 2000 {
        return Err(Error::Invalid("workflow conversation limit reached".into()));
    }
    let id = job_identity(state, workflow_id, project_id.as_ref(), &issue);
    Ok(state
        .jobs
        .entry(id.clone())
        .insert_entry(Job {
            plan: TaskPlan::Direct,
            id,
            workflow_id: workflow_id.into(),
            project_id,
            issue,
            status_changed_at_ms: Some(now),
            updated_at_ms: None,
            status: SymphonyTaskStatus::Pending,
            desired: SymphonyControl::Run,
            attempt: 0,
            turn_number: 0,
            failures: 0,
            retry_attempt: 0,
            progress_sequence: None,
            progress_at: 0,
            timing_out: false,
            session_id: None,
            thread_id: None,
            turn_id: None,
            retry_at: 0,
            error: None,
            invocation: None,
            setup_done: false,
            cleanup_pending: false,
            worker_prepared: false,
            workspace_root: None,
            tracker_retired: false,
            tracker_missing: false,
            accepted_before_publish: false,
            accepted_turn_id: None,
            awaiting_dispatch: false,
            review: ReviewState::default(),
        })
        .into_mut())
}

fn project_fingerprint(
    project: Option<&SymphonyProjectId>,
    input: &impl Serialize,
) -> Result<String, Error> {
    // Existing standalone command receipts use the original tuple.
    let body = match project {
        Some(id) => serde_json::to_string(&(id, input))?,
        None => serde_json::to_string(input)?,
    };
    Ok(identity(&body))
}

fn receipt(state: &State, command: &str, fingerprint: &str) -> Result<Option<String>, Error> {
    if command.is_empty() || command.len() > 256 {
        return Err(Error::Invalid("command identity is invalid".into()));
    }
    match state.commands.get(command) {
        Some((existing, id)) if existing == fingerprint => Ok(Some(id.clone())),
        Some(_) => Err(Error::Conflict),
        None => Ok(None),
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
