use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

/// Non-negative Unix milliseconds, restricted to dates through year 9999.
#[derive(Clone, Copy, Debug, Eq, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS)]
#[ts(type = "number")]
pub struct UnixMillis(#[schemars(range(max = 253_402_300_799_999_u64))] u64);

impl UnixMillis {
    pub const MAX: u64 = 253_402_300_799_999;

    pub fn new(value: u64) -> Result<Self, &'static str> {
        if value > Self::MAX {
            return Err("timestamp exceeds the supported calendar range");
        }
        Ok(Self(value))
    }

    pub fn get(self) -> u64 {
        self.0
    }
}

impl<'de> Deserialize<'de> for UnixMillis {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(u64::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// Inclusive calendar dates in the schedule's IANA time zone.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AutomationDateRange {
    pub timezone: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub starts_on: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ends_on: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AutomationSchedule {
    Manual,
    Once {
        at: UnixMillis,
    },
    Interval {
        anchor: UnixMillis,
        #[ts(type = "number")]
        minutes: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        range: Option<AutomationDateRange>,
    },
    Monthly {
        timezone: String,
        day: u8,
        hour: u8,
        minute: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        range: Option<AutomationDateRange>,
    },
    Weekly {
        timezone: String,
        /// ISO weekdays: Monday is 1, Sunday is 7. All seven days means daily.
        weekdays: Vec<u8>,
        hour: u8,
        minute: u8,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        range: Option<AutomationDateRange>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AutomationSession {
    New,
    /// Starts an independent Chat session on the profile host, without a workspace.
    NewChat,
    /// A null destination wakes the coordinator. Direct deliveries pin a Team or a local Issue.
    Workflow {
        workflow_id: crate::WorkflowId,
        destination: Option<crate::WorkflowDestination>,
    },
    Continue {
        session_id: crate::SessionId,
        thread_id: crate::ThreadId,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AutomationDefinition {
    pub title: String,
    /// Displayed below the task title and excluded from the execution prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub prompt: String,
    /// Explicit local execution directory for Code, empty for a profile-host Chat.
    pub directory: String,
    pub session: AutomationSession,
    /// Omission keeps the normal session model selection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<crate::ModelRef>,
    /// Optional effort for this plan's explicit model. Omission preserves normal Turn defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reasoning_effort: Option<crate::ReasoningEffort>,
    /// Each new Chat joins this profile project before its first turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<crate::ProjectId>,
    pub schedule: AutomationSchedule,
    /// Optional provider condition evaluated before creating an Agent Turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub condition: Option<AutomationCondition>,
}

/// Captures the exact account and PR the user enabled; execution never selects a fallback account.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AutomationCondition {
    /// Waits for an artifact produced by the exact Turn submitted from the Create PR form.
    GitHubPullRequestCreation {
        host: String,
        owner: String,
        repository: String,
        account_id: String,
        credential_revision: String,
        command_id: crate::CommandId,
        agent_merge: AgentMergePolicy,
    },
    GitHubChecks {
        host: String,
        owner: String,
        repository: String,
        #[ts(type = "number")]
        number: u64,
        account_id: String,
        credential_revision: String,
        /// Binds artifact Autopilot consent to one durable record generation.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        artifact_id: Option<String>,
        /// Present only for an explicitly enabled, host-owned Agent Merge plan.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        agent_merge: Option<AgentMergePolicy>,
    },
}

/// Branch identities and head observed when the user enabled Agent Merge.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentMergePolicy {
    pub head_repository: String,
    pub head_branch: String,
    pub base_branch: String,
    pub approved_head: String,
    pub merge_pull_request: AgentMergeBehavior,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AgentMergeBehavior {
    Never,
    IfUnchanged,
    Always,
}

/// Durable provider observation, reserved before dispatch and retained across restart.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AutomationEvent {
    pub key: String,
    pub context: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AutomationStatus {
    Enabled,
    Paused,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Automation {
    pub id: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub definition: AutomationDefinition,
    pub status: AutomationStatus,
    pub created_at: UnixMillis,
    pub updated_at: UnixMillis,
    pub next_run_at: Option<UnixMillis>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AutomationRunStatus {
    Pending,
    Running,
    NeedsInput,
    Stopping,
    Completed,
    Failed,
    Stopped,
    Skipped,
}

impl AutomationRunStatus {
    pub fn is_finished(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Stopped | Self::Skipped
        )
    }
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub definition: AutomationDefinition,
    pub scheduled_at: UnixMillis,
    pub created_at: UnixMillis,
    pub started_at: Option<UnixMillis>,
    pub finished_at: Option<UnixMillis>,
    pub status: AutomationRunStatus,
    pub session_id: Option<crate::SessionId>,
    pub thread_id: Option<crate::ThreadId>,
    pub turn_id: Option<crate::TurnId>,
    pub message: Option<String>,
    /// The downstream owner accepted the request. Its execution has a separate lifecycle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub workflow_target: Option<crate::WorkflowTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub event: Option<AutomationEvent>,
}
