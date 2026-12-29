//! Project-scoped learning. The wire contract is usable without the storage/runtime features.
use ash_protocol::CommandId;
use ash_protocol::ProjectId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[cfg(feature = "runtime")]
mod store;
#[cfg(feature = "runtime")]
pub use store::*;
#[cfg(feature = "runtime")]
mod dreaming;
#[cfg(feature = "runtime")]
pub use dreaming::*;
#[cfg(feature = "runtime")]
mod synthesis;
#[cfg(feature = "runtime")]
pub use synthesis::*;
#[cfg(feature = "runtime")]
mod evaluation;
#[cfg(feature = "runtime")]
pub use evaluation::*;
#[cfg(feature = "runtime")]
mod impact;
#[cfg(feature = "runtime")]
mod recall;
#[cfg(feature = "runtime")]
pub use recall::*;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningMode {
    Chat,
    Code,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningSpace {
    pub mode: LearningMode,
    pub project: Option<ProjectId>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningProject {
    pub mode: LearningMode,
    pub id: ProjectId,
    pub name: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningPolicy {
    pub organize: bool,
    pub recall: bool,
    pub maintain_memory: bool,
    pub suggest_skills: bool,
    pub daily_calls: u32,
    pub idle_minutes: u32,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningKind {
    Page,
    Skill,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningStatus {
    Exploring,
    Current,
    Suggested,
    Enabled,
    Archived,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningOwner {
    User,
    Agent,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningSource {
    pub session: SessionId,
    pub thread: ThreadId,
    pub turn: TurnId,
    pub item: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningCheck {
    pub request: String,
    pub should_trigger: bool,
    pub criterion: String,
    pub triggered: bool,
    pub previous_triggered: Option<bool>,
    pub baseline: bool,
    pub previous: Option<bool>,
    pub candidate: bool,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningEvaluation {
    pub model: String,
    pub checks: Vec<LearningCheck>,
    pub passed: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningSummary {
    pub id: String,
    pub title: String,
    pub collection: String,
    pub kind: LearningKind,
    pub status: LearningStatus,
    pub owner: LearningOwner,
    pub revision: u32,
    #[ts(type = "number")]
    pub updated_at: u64,
    pub pending: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningOrigin {
    pub kind: LearningOriginKind,
    pub id: String,
    pub title: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningOriginKind {
    Asset,
    ProjectText,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningContent {
    /// A copy made by the user. This identifier never grants the worker access to the source.
    pub origin: Option<LearningOrigin>,
    pub body: String,
    pub reason: String,
    pub description: String,
    pub sources: Vec<LearningSource>,
    pub links: Vec<String>,
    pub evaluation: Option<LearningEvaluation>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningPage {
    pub impact: LearningImpact,
    pub summary: LearningSummary,
    pub content: LearningContent,
    pub suggestion: Option<LearningContent>,
    pub history: Vec<LearningSummary>,
    pub shared_with: Vec<LearningSpace>,
    pub vote: Option<LearningVote>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningOutcome {
    Completed,
    NoChanges,
    NoEvidence,
    Cancelled,
    BudgetReached,
    Retrying,
    Failed,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningActivity {
    #[ts(type = "number")]
    pub time: u64,
    pub outcome: LearningOutcome,
    pub pages: u32,
    pub skills: u32,
    pub memories: u32,
    pub turns: u32,
    pub calls: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningImpact {
    pub exposures: u32,
    pub citations: u32,
    pub applied: u32,
    pub helpful: u32,
    pub harmful: u32,
    pub corrections: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningMetrics {
    pub completed: u32,
    pub retrieved: u32,
    pub exposures: u32,
    pub applied: u32,
    pub citations: u32,
    pub corrections: u32,
    pub helpful: u32,
    pub harmful: u32,
    pub unknown: u32,
    pub up: u32,
    pub down: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningReadParams {
    pub space: LearningSpace,
    pub query: String,
    pub page: Option<String>,
    pub revision: Option<u32>,
    pub offset: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningConnection {
    pub space: LearningSpace,
    pub page: String,
    pub title: String,
    pub paused: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningView {
    /// None means this host or space has no writable memory scope.
    pub memory_ready: Option<bool>,
    pub connected: Vec<LearningConnection>,
    pub projects: Vec<LearningProject>,
    pub policy: LearningPolicy,
    pub policy_revision: u32,
    pub pages: Vec<LearningSummary>,
    pub total: u32,
    pub page: Option<LearningPage>,
    pub activity: Vec<LearningActivity>,
    pub metrics: LearningMetrics,
    pub queued: u32,
    pub running: bool,
    pub calls_today: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LearningAction {
    Configure {
        policy: LearningPolicy,
    },
    Organize,
    Cancel,
    ClearHistory,
    Save {
        origin: Option<LearningOrigin>,
        id: Option<String>,
        title: String,
        collection: String,
        body: String,
        links: Vec<String>,
    },
    Restore {
        id: String,
        revision: u32,
    },
    Accept {
        id: String,
        pending: bool,
    },
    Dismiss {
        id: String,
    },
    Archive {
        id: String,
    },
    Remove {
        id: String,
    },
    Connect {
        id: String,
        destination: LearningSpace,
        connected: bool,
    },
    Rate {
        id: String,
        vote: LearningVote,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LearningVote {
    Up,
    Down,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningFeedbackParams {
    pub command_id: CommandId,
    pub session: SessionId,
    pub thread: ThreadId,
    pub turn: TurnId,
    pub item: String,
    pub vote: LearningVote,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LearningWriteParams {
    pub space: LearningSpace,
    pub command_id: CommandId,
    pub expected_revision: u32,
    pub action: LearningAction,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LearningReceipt {
    pub page: Option<String>,
    pub revision: u32,
}

#[cfg(all(test, feature = "runtime"))]
mod tests;
