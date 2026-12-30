//! User-authored Turn input, including text, attachments, and explicit Skill references.

use crate::AudioAttachmentRef;
use crate::ImageAttachmentRef;
use crate::SkillRef;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum LocalAttachmentKind {
    File,
    Directory,
}

/// Local resource explicitly shared by the desktop user. Stored in the command receipt,
/// separately from the untrusted text shown to the model.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LocalAttachment {
    pub kind: LocalAttachmentKind,
    pub path: std::path::PathBuf,
    pub canonical_path: std::path::PathBuf,
}

/// A provider-independent input supplied by the user for one turn.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UserInput {
    AudioAttachment {
        attachment: AudioAttachmentRef,
    },
    /// Inline audio is validated and stored before turn admission.
    Audio {
        url: String,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        local_attachment: Option<LocalAttachment>,
    },
    /// A same-host conversation to resolve when this input is admitted.
    ChatReference {
        name: String,
        session_id: crate::SessionId,
        thread_id: crate::ThreadId,
    },
    /// Narrows this Turn's tool surface without granting execution authority.
    ToolSelection {
        /// Ask for web research and a private source check for this turn. Grants no tools.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        deep_search: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        artifact: Option<crate::ArtifactIntent>,
        disabled: Vec<crate::ToolName>,
        /// Positive scope resolved by the product, independent of model loading.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        allowed: Option<Vec<crate::ToolName>>,
    },
    ImageAttachment {
        attachment: ImageAttachmentRef,
    },
    /// Legacy inline/remote image input. New clients should materialize an attachment first.
    Image {
        url: String,
    },
    LocalImage {
        path: String,
    },
    Skill {
        skill: SkillRef,
    },
    Mention {
        name: String,
        path: String,
    },
}

/// Whether product command syntax may be interpreted in an otherwise textual Turn input.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum CommandInterpretation {
    #[default]
    Product,
    Literal,
}

impl CommandInterpretation {
    pub fn is_product(&self) -> bool {
        matches!(self, Self::Product)
    }
}
