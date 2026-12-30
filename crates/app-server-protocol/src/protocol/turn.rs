use crate::JsonSchema;
use crate::TS;
use crate::protocol::common::TurnId;
use ash_protocol::AudioAttachmentRef;
use ash_protocol::ImageAttachmentRef;
use ash_protocol::SkillRef;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum InputItem {
    /// Resolves an issue from the receiving Session's durable issue-task association.
    Issue {
        #[ts(type = "number")]
        number: u64,
    },
    Text {
        text: String,
    },
    Context {
        name: String,
        content: String,
        /// Optional HTTPS link shown with the saved attachment.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        source_url: Option<String>,
    },
    /// A desktop file or folder explicitly attached to this conversation.
    LocalAttachment {
        uri: String,
        kind: ash_protocol::LocalAttachmentKind,
    },
    /// Resolves the named conversation on the receiving App Server at Turn admission.
    ChatReference {
        name: String,
        session_id: ash_protocol::SessionId,
        thread_id: ash_protocol::ThreadId,
    },
    /// Materialized from the initiating renderer before domain input is admitted or persisted.
    HostResource {
        name: String,
        resource: crate::protocol::host_resource::HostResourceRef,
    },
    /// Frozen when a Turn is accepted; steering cannot change this selection.
    ToolSelection {
        /// Ask for web research and a private source check for this turn. Grants no tools.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        deep_search: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        artifact: Option<ash_protocol::ArtifactIntent>,
        #[schemars(length(max = 4096))]
        disabled: Vec<ash_protocol::ToolName>,
        /// Capability groups and exact tools are resolved and frozen for the new Turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scope: Option<ash_protocol::ToolScope>,
    },
    AudioAttachment {
        attachment: AudioAttachmentRef,
    },
    Audio {
        url: String,
    },
    ImageAttachment {
        attachment: ImageAttachmentRef,
    },
    /// Legacy transport form. New clients should use the attachment upload/import methods.
    Image {
        url: String,
    },
    /// Attaches one currently authorized instruction file to this Turn by its listed path.
    Instruction {
        path: String,
    },
    Skill {
        skill: SkillRef,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnStartResult {
    pub turn_id: TurnId,
    #[ts(type = "number")]
    pub sequence: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnSteerResult {
    pub turn_id: TurnId,
    #[ts(type = "number")]
    pub sequence: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnInterruptResult {
    #[ts(type = "number")]
    pub sequence: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TurnInteractionResolveResult {
    #[ts(type = "number")]
    pub sequence: u64,
}
