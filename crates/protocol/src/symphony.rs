//! Shared monitoring and control contracts for the built-in workflow scheduler.

use crate::ModelUsageSummary;
use crate::SessionId;
use crate::SymphonyProjectId;
use crate::ThreadId;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyTaskStatus {
    Pending,
    Starting,
    Running,
    Blocked,
    Retrying,
    Stopping,
    Paused,
    Completed,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyControl {
    Run,
    Pause,
    Complete,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyBoardStage {
    Todo,
    InProgress,
    Attention,
    InReview,
    Done,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonySubmitMode {
    #[default]
    Queue,
    Backlog,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyTemplate {
    Maintenance,
    Development,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyAutomation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub interval_minutes: Option<u32>,
    pub auto_dispatch: bool,
    pub max_concurrent_agents: u32,
}

/// Shared defaults for the built-in issue workflows, independent of the tracker.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct SymphonyIssueSettings {
    pub auto_sync: bool,
    pub interval_minutes: u32,
    pub auto_fetch_labels: bool,
    pub auto_dispatch: bool,
    pub team_id: Option<crate::TeamId>,
    pub max_concurrent_agents: u32,
    pub use_issue_worktrees: bool,
    pub independent_review: bool,
    pub max_rework_rounds: u32,
    pub merge_after_tests: bool,
    pub confirm_before_merge: bool,
}

impl Default for SymphonyIssueSettings {
    fn default() -> Self {
        Self {
            auto_sync: true,
            interval_minutes: 30,
            auto_fetch_labels: true,
            auto_dispatch: true,
            team_id: Some(crate::TeamId::new("team:builtin:software-development").unwrap()),
            max_concurrent_agents: 3,
            use_issue_worktrees: true,
            independent_review: true,
            max_rework_rounds: 3,
            merge_after_tests: true,
            confirm_before_merge: true,
        }
    }
}

/// An edit changes one field so concurrent windows cannot overwrite unrelated preferences.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum SymphonyIssueSettingChange {
    AutoSync(bool),
    IntervalMinutes(u32),
    AutoFetchLabels(bool),
    AutoDispatch(bool),
    TeamId(Option<crate::TeamId>),
    MaxConcurrentAgents(u32),
    UseIssueWorktrees(bool),
    IndependentReview(bool),
    MaxReworkRounds(u32),
    MergeAfterTests(bool),
    ConfirmBeforeMerge(bool),
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonyWorkflow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<SymphonyProjectId>,
    pub plan_first: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub automation: Option<SymphonyAutomation>,
    pub custom_automation: bool,
    pub required_labels: Vec<String>,
    pub id: String,
    pub directory: String,
    pub tracker: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub repository: Option<String>,
    pub enabled: bool,
    #[serde(default)]
    pub auto_dispatch: bool,
    #[serde(default)]
    pub pull_requested: bool,
    /// A manual pull reports its failure to the requesting window only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pull_error: Option<String>,
    pub max_concurrent_agents: u32,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonyConversation {
    /// A published issue explicitly held in the backlog, distinct from imported To do work.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub backlog: Option<bool>,
    /// A development issue can share a repository source with maintenance issues.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan_first: Option<bool>,
    /// The exact planning turn whose result may be approved for implementation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pending_plan_turn_id: Option<crate::TurnId>,
    /// The implementation shown for review. Only its explicit acceptance can release a follow-up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub review_turn_id: Option<crate::TurnId>,
    pub id: String,
    pub workflow_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<SymphonyProjectId>,
    pub identifier: String,
    pub title: String,
    pub issue_url: Option<String>,
    pub issue_state: Option<String>,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub creator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent_issue_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub milestone: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub due_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub created_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub updated_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub status_changed_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub completed_at_ms: Option<u64>,
    #[ts(type = "number | null")]
    pub priority: Option<i64>,
    pub status: SymphonyTaskStatus,
    pub stage: SymphonyBoardStage,
    pub session_id: Option<SessionId>,
    pub thread_id: Option<ThreadId>,
    #[ts(type = "number")]
    pub attempt: u32,
    pub usage: ModelUsageSummary,
    #[ts(type = "number")]
    pub duration_ms: u64,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonySnapshot {
    pub issue_settings: SymphonyIssueSettings,
    pub workflows: Vec<SymphonyWorkflow>,
    pub conversations: Vec<SymphonyConversation>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonyMessage {
    pub id: String,
    pub role: SymphonyMessageRole,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyMessageRole {
    User,
    Assistant,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonyMessages {
    pub conversation: SymphonyConversation,
    pub description: String,
    pub messages: Vec<SymphonyMessage>,
}
