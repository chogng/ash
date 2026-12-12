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
    pub required_labels: Vec<String>,
    pub max_concurrent_agents: u32,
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
    pub id: String,
    pub path: String,
    pub directory: String,
    #[serde(default)]
    pub builtin: bool,
    pub tracker: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub repository: Option<String>,
    pub enabled: bool,
    #[serde(default)]
    pub auto_dispatch: bool,
    #[serde(default)]
    pub pull_requested: bool,
    pub max_concurrent_agents: u32,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SymphonyConversation {
    /// The exact planning turn whose result may be approved for implementation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pending_plan_turn_id: Option<crate::TurnId>,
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
