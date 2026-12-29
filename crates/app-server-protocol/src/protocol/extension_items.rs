use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionItemsParams {
    pub session_id: ash_protocol::SessionId,
    pub thread_id: ash_protocol::ThreadId,
}
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionItemsResult {
    pub items: Vec<extension_items::ExtensionItem>,
}

/// Claims a single interactive result after the corresponding ToolResult is visible.
/// The receipt is durable. The provider answer is only held for live delivery.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WebSearchTakeParams {
    pub session_id: ash_protocol::SessionId,
    pub thread_id: ash_protocol::ThreadId,
    pub turn_id: ash_protocol::TurnId,
    pub tool_call_id: ash_protocol::ToolCallId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchTakeResult {
    pub answer: Option<GroundedWebAnswer>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GroundedWebAnswer {
    pub text: String,
    pub sources: Vec<extension_items::SearchSource>,
    pub suggestions_html: String,
}

pub use extension_items::SearchSource;
