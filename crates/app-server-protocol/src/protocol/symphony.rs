use crate::JsonSchema;
use crate::TS;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyProjectId;
use ash_protocol::SymphonySubmitMode;
use ash_protocol::TeamId;
use ash_utils_path_uri::PathUri;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyConfigureParams {
    pub command_id: String,
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonySubmitParams {
    pub command_id: String,
    #[serde(default)]
    #[ts(optional)]
    pub workflow_id: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub directory: Option<String>,
    pub title: String,
    pub prompt: String,
    #[serde(default)]
    #[ts(optional)]
    pub mode: Option<SymphonySubmitMode>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyControlParams {
    pub command_id: String,
    pub id: String,
    pub control: SymphonyControl,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyEnableParams {
    pub command_id: String,
    pub workflow_id: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyPullParams {
    pub workflow_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyMessagesParams {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectDto {
    pub project_id: SymphonyProjectId,
    pub name: String,
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub created_at_ms: u64,
    #[ts(type = "number")]
    pub updated_at_ms: u64,
    pub source_folders: Vec<PathUri>,
    pub default_team_id: Option<TeamId>,
    pub deleted: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectListResult {
    pub projects: Vec<SymphonyProjectDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectReadParams {
    pub project_id: SymphonyProjectId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectCreateParams {
    pub command_id: CommandId,
    pub project_id: SymphonyProjectId,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum SymphonyProjectChange {
    Rename { name: String },
    AddSourceFolder { folder: PathUri },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectUpdateParams {
    pub command_id: CommandId,
    pub project_id: SymphonyProjectId,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub change: SymphonyProjectChange,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectDeleteParams {
    pub command_id: CommandId,
    pub project_id: SymphonyProjectId,
    #[ts(type = "number")]
    pub expected_revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectTeamEnsureParams {
    pub project_id: SymphonyProjectId,
    pub coordinator_responsibility: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectBotRemoveParams {
    pub command_id: CommandId,
    pub project_id: SymphonyProjectId,
    pub member_id: AgentId,
    #[ts(type = "number")]
    pub expected_team_revision: u64,
    pub coordinator_responsibility: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyProjectMutationDisposition {
    Committed,
    Replayed,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectMutationResult {
    pub project: SymphonyProjectDto,
    pub disposition: SymphonyProjectMutationDisposition,
}
