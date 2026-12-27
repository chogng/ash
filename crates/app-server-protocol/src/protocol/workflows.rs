use crate::JsonSchema;
use crate::TS;
use ash_protocol::CommandId;
use ash_protocol::WorkflowDefinition;
use ash_protocol::WorkflowId;
use ash_protocol::WorkflowRecord;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowWriteParams {
    pub command_id: CommandId,
    pub workflow_id: WorkflowId,
    /// Zero creates a new workflow and its dedicated profile conversation.
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub definition: WorkflowDefinition,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowListResult {
    pub workflows: Vec<WorkflowRecord>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowActivityParams {
    pub workflow_id: WorkflowId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowDismissParams {
    pub workflow_id: WorkflowId,
    pub command_id: CommandId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowReport {
    pub target: ash_protocol::WorkflowTarget,
    pub turn_id: Option<ash_protocol::TurnId>,
    pub status: ash_protocol::TurnStatus,
    pub excerpt: String,
    #[ts(type = "number")]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowActivityResult {
    pub proposals: Vec<ash_protocol::WorkflowProposal>,
    pub pending: Vec<ash_protocol::WorkflowDispatch>,
    pub reports: Vec<WorkflowReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub steps: Option<Vec<WorkflowStepView>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkflowStepParams {
    pub workflow_id: WorkflowId,
    pub step_id: CommandId,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub action: WorkflowStepAction,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WorkflowStepAction {
    Create {
        rule: ash_protocol::WorkflowStepRule,
    },
    Accept {
        version: String,
        p95_ms: Option<u32>,
        report: Option<String>,
    },
    Confirm {
        version: String,
    },
    Retry {
        version: String,
    },
    AuthorizePublication {
        version: String,
        head: String,
    },
    ConfirmMerge {
        version: String,
        head: String,
    },
    Check,
    Cancel,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkflowStepStatus {
    Waiting,
    Checking,
    Repairing,
    Retesting,
    NeedsIntervention,
    AuthorizePublication,
    ConfirmMerge,
    Merging,
    Review,
    NeedsEvidence,
    ThresholdMissed,
    Confirm,
    Ready,
    Dispatching,
    Blocked,
    Dispatched,
    Stale,
    Reopened,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowStepView {
    pub step_id: CommandId,
    #[ts(type = "number")]
    pub revision: u64,
    pub rule: ash_protocol::WorkflowStepRule,
    pub status: WorkflowStepStatus,
    pub result_version: Option<String>,
    pub source_turns: Vec<Option<ash_protocol::TurnId>>,
    pub verification: Option<ash_protocol::WorkflowVerification>,
    pub repair_attempts: u8,
    #[serde(default)]
    pub awaiting_reviewers: Vec<String>,
    pub review_request_head: Option<String>,
    pub actions: Option<ash_protocol::WorkflowActionsEvidence>,
    pub published_head: Option<String>,
    pub merged_head: Option<String>,
    pub intervention: Option<ash_protocol::WorkflowIntervention>,
    pub evidence: Option<ash_protocol::WorkflowEvidence>,
    pub target: Option<ash_protocol::WorkflowTarget>,
}
