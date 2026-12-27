//! Profile-level coordination. Targets point at existing work and never own execution.
use crate::ProjectId;
use crate::SessionId;
use crate::SymphonyProjectId;
use crate::ThreadId;
use crate::WorkflowId;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WorkflowTarget {
    Session {
        session_id: SessionId,
        thread_id: ThreadId,
    },
    Issue {
        project_id: SymphonyProjectId,
        job_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowDefinition {
    pub name: String,
    pub goal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub paused: Option<bool>,
    pub project_ids: Vec<ProjectId>,
    pub targets: Vec<WorkflowTarget>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRecord {
    pub workflow_id: WorkflowId,
    #[ts(type = "number")]
    pub revision: u64,
    pub definition: WorkflowDefinition,
    pub session_id: SessionId,
    pub thread_id: ThreadId,
}

/// The model can recommend a route but cannot supply authority, a directory or run IDs.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowRoute {
    Session,
    Team,
    Append,
    Issue,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowProposal {
    pub command_id: crate::CommandId,
    pub turn_id: crate::TurnId,
    pub route: WorkflowRoute,
    pub objective: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowTeam {
    pub team_id: crate::TeamId,
    #[ts(type = "number")]
    pub revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WorkflowDestination {
    Session {
        project_id: Option<ProjectId>,
        root: Option<String>,
        team: Option<WorkflowTeam>,
    },
    Append {
        session_id: SessionId,
        thread_id: ThreadId,
    },
    Issue {
        project_id: SymphonyProjectId,
        directory: String,
        template: crate::SymphonyTemplate,
        mode: crate::SymphonySubmitMode,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowDispatch {
    pub command_id: crate::CommandId,
    pub workflow_id: WorkflowId,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub objective: String,
    pub destination: WorkflowDestination,
}

/// A single authorized handoff. Only a pinned team or a local issue is eligible.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowStepRule {
    pub source: WorkflowTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub additional_sources: Option<Vec<WorkflowTarget>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ci_sources: Option<Vec<WorkflowTarget>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub report_file: Option<WorkflowReportFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub report_check: Option<WorkflowReportCheck>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub actions: Option<WorkflowActionsPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub repair: Option<WorkflowRepairPolicy>,
    pub objective: String,
    pub destination: WorkflowDestination,
    pub automatic: bool,
    pub max_p95_ms: Option<u32>,
}

/// Evidence is bound to a concrete result, never inferred from an assistant message.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowEvidence {
    pub turn_id: crate::TurnId,
    pub version: String,
    pub p95_ms: Option<u32>,
    pub report: Option<String>,
}

/// An Actions workflow triggered by a push to the linked branch, or by PR synchronization.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowActionsPolicy {
    /// Explicit opt-in. Existing report consumers do not gain new repair authority.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pr_gate: Option<bool>,
    /// Notify the original human reviewers once per verified repair.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub request_review: Option<bool>,
    pub workflow: String,
    pub artifact: String,
    pub push: bool,
    pub merge: WorkflowMergePolicy,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowMergePolicy {
    Never,
    Confirm,
    Automatic,
}

/// Public identities only. Keep download capabilities and credentials inside GitHub.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowActionsEvidence {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pr: Option<WorkflowPrEvidence>,
    pub repository: String,
    pub number: String,
    pub branch: String,
    pub base: String,
    pub base_sha: String,
    pub writable: bool,
    pub run_id: Option<String>,
    pub attempt: Option<u32>,
    pub artifact_id: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowPrState {
    Ready,
    Pending,
    ChangesRequested,
    Conflict,
    Behind,
    BaseChanged,
    AwaitingReview,
    ReviewPending,
    ReviewThreads,
    Draft,
    Blocked,
    BaseRewritten,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowPrEvidence {
    pub state: WorkflowPrState,
    pub review_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub approved_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requested: Vec<String>,
    pub threads: u32,
    pub previous_base: Option<String>,
    pub tested_merge: Option<String>,
}

impl WorkflowActionsPolicy {
    pub fn checks_pr(&self) -> bool {
        self.pr_gate == Some(true)
    }
}

impl WorkflowPrEvidence {
    pub fn integrate_base(&self) -> bool {
        matches!(
            self.state,
            WorkflowPrState::Conflict | WorkflowPrState::Behind | WorkflowPrState::BaseChanged
        )
    }
}

/// A single named GitHub Check Run on the selected PR head.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowReportCheck {
    pub name: String,
    pub app_slug: String,
}

/// Only a product user can delegate bounded repair to an existing upstream.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowRepairPolicy {
    pub source: WorkflowTarget,
    pub max_attempts: u8,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowIntervention {
    AttemptsExhausted,
    EvidenceTimeout,
    RepairTimeout,
    DeliveryFailed,
    ResultChanged,
    PublicationBlocked,
    PushUnconfirmed,
    MergeBlocked,
    MergeUnconfirmed,
    ReviewRequired,
    ReviewUnconfirmed,
    ReviewTimeout,
    IntegrationRequired,
    BaseRewritten,
    PrBlocked,
}

impl WorkflowStepRule {
    pub fn has_report(&self) -> bool {
        self.report_file.is_some() || self.report_check.is_some() || self.actions.is_some()
    }

    pub fn sources(&self) -> impl Iterator<Item = &WorkflowTarget> {
        std::iter::once(&self.source).chain(self.additional_sources.iter().flatten())
    }

    pub fn ci_tasks(&self) -> &[WorkflowTarget] {
        self.ci_sources.as_deref().unwrap_or_default()
    }

    pub fn has_checks(&self) -> bool {
        !self.ci_tasks().is_empty() || self.report_file.is_some()
    }
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowReportFile {
    pub project_id: ProjectId,
    pub root: String,
    pub path: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowCheckState {
    Pending,
    Passed,
    Failed,
    Unavailable,
    Invalid,
    Changed,
}

/// Only normalized values are visible to clients. Never send provider logs or raw report bytes.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowVerification {
    pub ci: Option<WorkflowCheckState>,
    pub heads: Vec<String>,
    pub report: Option<WorkflowCheckState>,
    pub p95_ms: Option<u32>,
}
