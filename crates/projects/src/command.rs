use crate::ProjectMaterial;
use crate::ProjectRoot;
use crate::ProjectScope;
use ash_file_access::DirId;
use ash_protocol::CommandId;
use ash_protocol::ProjectId;
use ash_protocol::SessionId;
use serde::Deserialize;
use serde::Serialize;
use std::path::PathBuf;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ProjectCommand {
    Create {
        name: String,
        description: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        color: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scope: Option<ProjectScope>,
        #[serde(default)]
        materials: Vec<ProjectMaterial>,
    },
    UpdateDetails {
        name: String,
        description: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        materials: Option<Vec<ProjectMaterial>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        primary_folder: Option<PathBuf>,
    },
    SetIcon {
        icon: Option<String>,
    },
    SetColor {
        color: Option<String>,
    },
    SetDefaultTeam {
        team_id: ash_protocol::TeamId,
    },
    AddRoot {
        root: ProjectRoot,
    },
    UpdateRootDetails {
        dir_id: DirId,
        name: String,
        purpose: String,
    },
    RemoveRoot {
        dir_id: DirId,
    },
    LinkSession {
        session_id: SessionId,
    },
    UnlinkSession {
        session_id: SessionId,
    },
    LinkExternalConversation {
        conversation_id: String,
    },
    UnlinkExternalConversation {
        conversation_id: String,
    },
    Archive,
    Restore,
    Delete,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCommandRequest {
    pub command_id: CommandId,
    pub project_id: ProjectId,
    pub expected_revision: u64,
    pub command: ProjectCommand,
}
