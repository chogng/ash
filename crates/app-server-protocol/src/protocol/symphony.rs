use crate::JsonSchema;
use crate::TS;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyDisplayOptions;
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<SymphonyProjectId>,
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonySubmitParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub template: Option<ash_protocol::SymphonyTemplate>,
    pub command_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<SymphonyProjectId>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan_turn_id: Option<ash_protocol::TurnId>,
    pub command_id: String,
    pub id: String,
    pub control: SymphonyControl,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyIssueSettingsUpdateParams {
    pub command_id: String,
    pub change: ash_protocol::SymphonyIssueSettingChange,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyEnableParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project_id: Option<SymphonyProjectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub automation: Option<ash_protocol::SymphonyAutomation>,
    pub command_id: String,
    pub workflow_id: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum SymphonyPullParams {
    Existing {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        project_id: Option<SymphonyProjectId>,
        workflow_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        required_labels: Option<Vec<String>>,
    },
    Repository {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        project_id: Option<SymphonyProjectId>,
        directory: String,
        repository: String,
        required_labels: Vec<String>,
    },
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
    pub description: String,
    pub repository_urls: Vec<String>,
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub created_at_ms: u64,
    #[ts(type = "number")]
    pub updated_at_ms: u64,
    pub source_folders: Vec<PathUri>,
    pub default_team_id: Option<TeamId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub default_display: Option<SymphonyDisplayOptions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub issue_team_id: Option<TeamId>,
    pub archived: bool,
    pub deleted: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyProjectListParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub include_archived: Option<bool>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub issue_team_id: Option<TeamId>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub repository_urls: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source_folders: Option<Vec<PathUri>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SymphonyProjectChange {
    Rename {
        name: String,
    },
    AddSourceFolder {
        folder: PathUri,
    },
    SetDefaultDisplay {
        display: SymphonyDisplayOptions,
    },
    Edit {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        issue_team_id: Option<TeamId>,
        description: String,
        repository_urls: Vec<String>,
        source_folders: Vec<PathUri>,
    },
    Archive,
    Restore,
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
