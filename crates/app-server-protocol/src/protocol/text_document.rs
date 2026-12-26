use crate::JsonSchema;
use crate::TS;
use crate::protocol::language::LanguageLocationDto;
use crate::protocol::language::LanguagePositionDto;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentReadParams {
    pub path: String,
    /// Connection-bound proof valid only while this callback is pending. Cold model
    /// resolution must return it to fs/readFile instead of using the editor's grant.
    pub read_access: String,
    /// Omitted for consumers that need an unconditional full document lease.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<TextDocumentReadMode>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentReadMode {
    /// Only inspect an existing model. A cold resource stays on the authorized disk path.
    Range { offset: u32, limit: u32 },
    /// Require the observed model version, or a cold resolution when the page came from disk.
    Checked { version: Option<String> },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentReadResult {
    Document {
        snapshot: String,
        text: String,
    },
    Range {
        version: String,
        text: String,
        more: bool,
    },
    Unloaded,
    Conflict,
    NotFound,
    Failed {
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentSymbolParams {
    pub path: String,
    pub read_access: String,
    pub position: LanguagePositionDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentReferencesResult {
    /// Renderer locations have absolute paths. The tool filters them against the caller's grants.
    References {
        #[schemars(length(max = 1024))]
        locations: Vec<LanguageLocationDto>,
        truncated: bool,
    },
    Unavailable,
    Conflict,
    Failed {
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentPrepareRenameParams {
    pub snapshot: String,
    pub target: TextDocumentSymbolParams,
    pub symbol: String,
    pub new_name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentPrepareRenameResult {
    Prepared {
        #[schemars(length(min = 1, max = 128))]
        paths: Vec<std::path::PathBuf>,
    },
    Unavailable,
    Conflict,
    Failed {
        message: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentApplyRenameParams {
    pub snapshot: String,
    pub access: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentConfirmRenameParams {
    pub access: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentChangeDto {
    Create {
        path: String,
        text: String,
    },
    Update {
        snapshot: String,
        text: String,
    },
    Delete {
        snapshot: String,
    },
    Move {
        snapshot: String,
        target: String,
        text: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentApplyParams {
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    #[schemars(length(min = 1, max = 128))]
    pub changes: Vec<TextDocumentChangeDto>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum TextDocumentTurnOutcome {
    Completed,
    Failed,
    Interrupted,
}

/// Sent only to the document connection that owns this Turn, after its tools finish.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentTurnFinished {
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub outcome: TextDocumentTurnOutcome,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentApplyResult {
    Applied,
    Conflict,
    Cancelled,
    Failed { message: String },
    OutcomeUnknown { message: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentReleaseParams {
    #[schemars(length(max = 128))]
    pub snapshots: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentListParams {
    pub root: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TextDocumentContentDto {
    /// Path relative to the requested root, using forward slashes. The root's
    /// filesystem identity belongs to the server, not the editor's URI spelling.
    pub relative_path: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TextDocumentListResult {
    Documents {
        documents: Vec<TextDocumentContentDto>,
    },
    Failed {
        message: String,
    },
}
