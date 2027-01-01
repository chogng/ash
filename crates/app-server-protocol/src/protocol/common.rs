//! Stable leaf values that may cross the RPC boundary.

use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

pub use ash_protocol::CommandId;
pub use ash_protocol::ItemId;
pub use ash_protocol::RequestId;
pub use ash_protocol::SessionId;
pub use ash_protocol::StreamInstanceId;
pub use ash_protocol::ThreadId;
pub use ash_protocol::ToolCallId;
pub use ash_protocol::ToolName;
pub use ash_protocol::TurnId;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
pub struct SchemaHash(pub String);

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ClientInfo {
    #[schemars(length(min = 1))]
    pub name: String,
    #[schemars(length(min = 1))]
    pub version: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ClientCapabilities {
    /// Selects model-facing window guidance for requests on this connection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub window: Option<ash_protocol::WorkbenchWindow>,
    /// A profile-scoped desktop storage owner, independent of a renderer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact_storage: Option<u32>,
    /// Submits saved canvas tasks, without advertising any window operations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact_tasks: Option<u32>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub app_tools: Option<crate::protocol::app_tools::AppToolsCapability>,
    #[serde(default)]
    #[ts(optional)]
    pub notifications: Option<bool>,
    /// The connection accepts a target in `queue/changed` notifications.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scoped_queue_notifications: Option<bool>,
    /// Accepts revisioned text appends in place of complete transient agent messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub transcript_text_appends: Option<bool>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub agent_interactions: Option<AgentInteractionCapability>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub browser: Option<BrowserCapability>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub directory_grants_host: Option<DirectoryGrantsHostCapability>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub text_documents: Option<TextDocumentsCapability>,
}

/// This connection can edit its live text models through the generated host requests.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TextDocumentsCapability {
    pub version: u32,
}

/// Agent interaction kinds that one client connection can present and resolve.
///
/// App Server uses this declaration only for ephemeral owner selection. It never persists the
/// connection capability in Session or Thread state, and clients must still subscribe to the
/// target Thread before they can become an interaction owner.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentInteractionCapability {
    pub version: u32,
    pub kinds: Vec<ash_protocol::AgentInteractionKind>,
    /// Require an explicit Thread subscription before assigning an interaction.
    /// Session-wide subscriptions can still observe updates for inactive conversations.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub requires_thread_subscription: Option<bool>,
    /// Exact client-hosted dynamic tool names this connection can execute.
    ///
    /// This is ephemeral routing authority, not an executable registration. App Server still
    /// accepts and validates definitions through its composition root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dynamic_tools: Option<Vec<ash_protocol::ToolName>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCapability {
    /// Version 3 enforces per-request network authorization; version 4 also consumes authorized
    /// upload bytes and restricts CDP file access. Advanced CDP requires version 4.
    pub version: u32,
    pub observe: bool,
    pub input: bool,
}

/// Declares that this connection may manage explicit directory permissions.
///
/// This is an authority boundary for host-only protocol operations. Renderer or extension
/// connections must not declare it merely because they can display an approval prompt.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryGrantsHostCapability {
    pub version: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub name: String,
    pub version: String,
    /// OS of this App Server process, not the client or a selected execution environment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub operating_system: Option<ServerOperatingSystem>,
    /// OS user directory of this App Server process, independent of the Ash data root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user_home: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ServerOperatingSystem {
    Windows,
    Mac,
    Linux,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct EmptyParams {}

#[cfg(any(test, feature = "export"))]
impl TS for EmptyParams {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn name(_: &ts_rs::Config) -> String {
        "Record<string, never>".into()
    }

    fn inline(_: &ts_rs::Config) -> String {
        "Record<string, never>".into()
    }
}

/// Cancels one server-issued host request without closing its connection.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostRequestCancelParams {
    pub id: String,
}
