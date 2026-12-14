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
use rusqlite::Connection;
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;

// The singleton row tracks both the schema and its serialized workflow state.
const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/0001_workflow_state.sql"),
    include_str!("../migrations/0002_supported_trackers.sql"),
];
const SCHEMA_VERSION: u32 = MIGRATIONS.len() as u32;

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
    pub pull_requested: bool,
}

#[derive(Default, Deserialize, Serialize)]
struct State {
    #[serde(default)]
    issue_settings: SymphonyIssueSettings,
    workflows: BTreeMap<String, Plan>,
    jobs: BTreeMap<String, Job>,
    commands: BTreeMap<String, (String, String)>,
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
                        || plan.error != old.error
                })
            })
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
            // A one-off pull becomes a connected source when a project claims it.
            if self.project_id.is_none() {
                self.workflow
                    .set_automation(&default_automation(settings))?;
            }
            self.project_id = Some(owner.clone());
        }
        // Apply the repository filter before a poll can see the request, including
        // the first pull. Editing the schedule must never reset this selection.
        if let Some(labels) = required_labels {
            if self.project_id.as_ref() != project_id {
                return Err(Error::Conflict);
            }
            self.workflow.set_required_labels(labels)?;
        }
        self.pull_requested = true;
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
            crate::Tracker::Github { .. } => Some(
                self.polled_at
                    .saturating_add(self.workflow.poll_interval_ms),
            ),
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
            if plan.poll_when_idle()
                && let Some(at) = plan.poll_at()
            {
                schedule.needs_host = true;
                schedule.include(at);
            }
        }
        for job in state.jobs.values() {
            if let Some(plan) = state.workflows.get(&job.workflow_id)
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

struct Database {
    connection: Connection,
    schedule: Option<(i64, Schedule)>,
}

/// One profile owns this store. SQLite transactions arbitrate controls and scheduler observations.
pub struct Store {
    database: Mutex<Database>,
    pub(crate) changed: ash_async_utils::Notify,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, Error> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute_batch(MIGRATIONS[0])?;
        transaction.execute(
            "INSERT OR IGNORE INTO symphony_state (id, version, body) VALUES (1, 1, ?1)",
            [serde_json::to_string(&State::default())?],
        )?;
        let version: u32 = transaction.query_row(
            "SELECT version FROM symphony_state WHERE id = 1",
            [],
            |row| row.get(0),
        )?;
        if !(1..=SCHEMA_VERSION).contains(&version) {
            return Err(Error::Invalid(format!(
                "unsupported workflow storage version {version}"
            )));
        }
        for (target, sql) in (1_u32..).zip(MIGRATIONS).skip(version as usize) {
            transaction.execute_batch(sql)?;
            transaction.execute(
                "UPDATE symphony_state SET version = ?1 WHERE id = 1",
                [target],
            )?;
        }
        let body: String =
            transaction.query_row("SELECT body FROM symphony_state WHERE id=1", [], |row| {
                row.get(0)
            })?;
        let mut state: State = serde_json::from_str(&body)?;
        for plan in state.workflows.values_mut() {
            plan.refresh_template(&state.issue_settings)?;
        }
        let updated = serde_json::to_string(&state)?;
        if updated != body {
            transaction.execute("UPDATE symphony_state SET body=?1 WHERE id=1", [updated])?;
        }
        transaction.commit()?;
        Ok(Self {
            changed: ash_async_utils::Notify::default(),
            database: Mutex::new(Database {
                connection,
                schedule: None,
            }),
        })
    }

    fn read(&self) -> Result<State, Error> {
        let db = self.database.lock().map_err(|_| Error::LockPoisoned)?;
        Self::load(&db.connection)
    }

    fn load(connection: &Connection) -> Result<State, Error> {
        let (version, body): (u32, String) = connection.query_row(
            "SELECT version, body FROM symphony_state WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if version != SCHEMA_VERSION {
            return Err(Error::Invalid(
                "unsupported workflow storage version".into(),
            ));
        }
        Ok(serde_json::from_str(&body)?)
    }

    fn mutate<T>(&self, mutate: impl FnOnce(&mut State) -> Result<T, Error>) -> Result<T, Error> {
        let mut db = self.database.lock().map_err(|_| Error::LockPoisoned)?;
        let transaction = db
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let body: String =
            transaction.query_row("SELECT body FROM symphony_state WHERE id=1", [], |row| {
                row.get(0)
            })?;
        let mut state: State = serde_json::from_str(&body)?;
        let result = mutate(&mut state)?;
        let updated = serde_json::to_string(&state)?;
        let changed = body != updated;
        if changed {
            transaction.execute("UPDATE symphony_state SET body=?1 WHERE id=1", [updated])?;
        }
        transaction.commit()?;
        if changed {
            db.schedule = None;
            self.changed.notify();
        }
        Ok(result)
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
                        plan.workflow.set_automation(&options)?;
                        plan.polled_at = 0;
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
            plan.workflow.set_automation(options.unwrap_or(&defaults))?;
            plan.enabled = enabled;
            plan.polled_at = 0;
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
        let workflow = Workflow::builtin_local(directory, template)?;
        self.submit_task(command, project_id, workflow, title, description, mode)
    }

    fn submit_task(
        &self,
        command: &str,
        project_id: Option<&SymphonyProjectId>,
        workflow: Workflow,
        title: &str,
        description: &str,
        mode: SymphonySubmitMode,
    ) -> Result<String, Error> {
        let workflow_id = workflow.id.clone();
        self.mutate(|state| {
            let kind = match mode {
                SymphonySubmitMode::Queue => "submit",
                SymphonySubmitMode::Backlog => "submit-backlog",
            };
            let fingerprint =
                project_fingerprint(project_id, &(kind, &workflow_id, title, description))?;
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
                labels: Vec::new(),
                priority: None,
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
        self.change_control(command, id, control, None)
    }

    pub fn approve_plan(&self, command: &str, id: &str, turn: &TurnId) -> Result<(), Error> {
        self.change_control(command, id, SymphonyControl::Run, Some(turn))
    }

    fn change_control(
        &self,
        command: &str,
        id: &str,
        control: SymphonyControl,
        approval: Option<&TurnId>,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let fingerprint =
                identity(&serde_json::to_string(&("control", id, control, approval))?);
            if receipt(state, command, &fingerprint)?.is_some() {
                return Ok(());
            }
            let job = state.jobs.get_mut(id).ok_or(Error::NotFound)?;
            let before = BoardStatus::of(&state.workflows, job);
            if let Some(turn) = approval {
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
            job.desired = control;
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
            .map(|job| {
                let stage = board_stage(&state.workflows, &job);
                (job, stage)
            })
            .collect();
        let workflows = state
            .workflows
            .into_values()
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
            plans: state.workflows,
            jobs: state.jobs,
        })
    }

    pub(crate) fn ingest(
        &self,
        workflow: &Workflow,
        issues: Vec<Issue>,
        now: u64,
    ) -> Result<(), Error> {
        for issue in &issues {
            issue.validate()?;
        }
        self.mutate(|state| {
            let Some(plan) = state.workflows.get(&workflow.id) else {
                return Ok(());
            };
            if plan.workflow.digest != workflow.digest {
                return Ok(());
            }
            let auto_dispatch = plan.enabled && workflow.auto_dispatch;
            let project_id = plan.project_id.clone();
            let present: std::collections::BTreeSet<_> =
                issues.iter().map(|issue| issue.id.clone()).collect();
            for job in state.jobs.values_mut().filter(|job| {
                job.workflow_id == workflow.id
                    && !job.issue.local
                    && !present.contains(&job.issue.id)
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
            for issue in issues {
                let id = identity(&format!("{}:{}", workflow.id, issue.id));
                if let Some(job) = state.jobs.get_mut(&id) {
                    let before = BoardStatus::of(&state.workflows, job);
                    job.tracker_missing = false;
                    if !workflow.active(&issue) {
                        job.tracker_retired = true;
                        job.cleanup_pending = workflow.terminal(&issue);
                        job.desired = SymphonyControl::Complete;
                        job.status = if active(job.status) {
                            SymphonyTaskStatus::Stopping
                        } else {
                            SymphonyTaskStatus::Completed
                        };
                    } else {
                        if job.status == SymphonyTaskStatus::Completed && job.tracker_retired {
                            job.tracker_retired = false;
                            hold_for_dispatch(job);
                        }
                        if auto_dispatch && job.awaiting_dispatch && workflow.dispatchable(&issue) {
                            queue_issue(job);
                        }
                    }
                    job.issue = issue;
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
            plan.polled_at = now;
            plan.pull_requested = false;
            plan.error = None;
            Ok(())
        })
    }

    pub(crate) fn poll_error(
        &self,
        id: &str,
        digest: &str,
        message: String,
        now: u64,
    ) -> Result<(), Error> {
        self.mutate(|state| {
            let plan = state.workflows.get_mut(id).ok_or(Error::NotFound)?;
            if plan.workflow.digest == digest {
                plan.error = Some(message);
                plan.polled_at = now;
                plan.pull_requested = false;
            }
            Ok(())
        })
    }

    /// Refreshing one issue never retires unrelated work. A failed tracker read calls neither this
    /// operation nor ingest, preserving claims until the retry can establish the current state.
    pub fn revalidate(&self, original: &Job, issue: Option<Issue>) -> Result<Job, Error> {
        self.mutate(|state| {
            let workflow = state
                .workflows
                .get(&original.workflow_id)
                .ok_or(Error::NotFound)?
                .workflow
                .clone();
            let job = state.jobs.get_mut(&original.id).ok_or(Error::NotFound)?;
            if job.attempt != original.attempt || job.turn_number != original.turn_number {
                return Ok(job.clone());
            }
            let before = BoardStatus::of(&state.workflows, job);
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
                let input = job.plan_input(&invocation.workflow)?;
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
                        .filter(|priority| (1..=4).contains(priority))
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
                if !plan.enabled || !plan.workflow.dispatchable(&job.issue) {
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
        Ok(job.desired == SymphonyControl::Run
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
            if job != original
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
                        job.review.last_poll = job.waiting_for_review().then_some(0);
                        job.worker_prepared = false;
                    }
                    SymphonyTaskStatus::Retrying => {
                        let plan = state
                            .workflows
                            .get(&job.workflow_id)
                            .ok_or(Error::NotFound)?;
                        job.turn_number = 0;
                        job.worker_prepared = false;
                        job.failures = job.failures.saturating_add(1);
                        if plan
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
        let mut db = self.database.lock().map_err(|_| Error::LockPoisoned)?;
        // data_version changes only for commits by other connections. Sample it before
        // loading so a concurrent commit can cause at most one redundant refresh.
        let version: i64 = db
            .connection
            .pragma_query_value(None, "data_version", |row| row.get(0))?;
        if let Some((cached, schedule)) = db.schedule
            && cached == version
        {
            return Ok(schedule);
        }
        let schedule = Schedule::from_state(&Self::load(&db.connection)?);
        db.schedule = Some((version, schedule));
        Ok(schedule)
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

    pub fn planning(&self) -> bool {
        matches!(self.plan, TaskPlan::Planning { .. })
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
            if workflow.plan_first || !matches!(self.plan, TaskPlan::Direct) {
                let input = self.plan_input(workflow)?;
                if !matches!(&self.plan, TaskPlan::Approved { input: approved } if *approved == input)
                {
                    self.plan = TaskPlan::Planning { input };
                }
            }
        }
        let prompt = match workflow.render_stage(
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
        self.invocation = Some(Invocation {
            issue_settings: settings.clone(),
            workflow: workflow.clone(),
            prompt,
            prepared: false,
        });
        self.error = None;
        Ok(())
    }

    fn schedule_retry(&mut self, error: String, max_backoff_ms: u64, now: u64) {
        self.status = SymphonyTaskStatus::Retrying;
        self.retry_attempt = self.retry_attempt.saturating_add(1);
        self.error = Some(error);
        self.retry_at = now.saturating_add(retry_delay_ms(self.retry_attempt).min(max_backoff_ms));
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
            if workflow.is_some_and(|workflow| workflow.terminal(&job.issue)) {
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
            pull_requested: false,
        },
    );
    Ok(())
}

fn hold_for_dispatch(job: &mut Job) {
    job.desired = SymphonyControl::Pause;
    job.status = SymphonyTaskStatus::Paused;
    job.awaiting_dispatch = true;
}

fn queue_issue(job: &mut Job) {
    job.desired = SymphonyControl::Run;
    job.status = SymphonyTaskStatus::Pending;
    job.awaiting_dispatch = false;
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
    let id = identity(&format!("{workflow_id}:{}", issue.id));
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
