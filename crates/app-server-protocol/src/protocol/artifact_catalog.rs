use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactSourceDto {
    pub provider_id: String,
    pub account_id: Option<String>,
    pub session_id: String,
    pub thread_id: String,
    pub item_id: String,
    pub part_id: String,
}

/// Content has already been saved by the client's file service. A resource is
/// only a descriptor; registering it does not grant file access to any caller.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactRegistrationDto {
    /// Canonical lowercase SHA-256 hex ID chosen by the client.
    pub id: String,
    pub resource: String,
    pub title: String,
    pub content_type: String,
    pub source: ArtifactSourceDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactResourceDto {
    pub id: String,
    pub resource: String,
    pub title: String,
    pub content_type: String,
    pub source: ArtifactSourceDto,
    /// Unix milliseconds assigned by the store, preserved across retries.
    #[ts(type = "number")]
    pub created_at: i64,
}

/// clientId identifies a persistent UI storage namespace, independent of connections.
/// Retrying an ID with the same resource and source returns the original metadata;
/// reusing an ID or source with a different identity is a conflict.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactCatalogRegisterParams {
    pub client_id: String,
    pub file: ArtifactRegistrationDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactCatalogRegisterResult {
    pub file: ArtifactResourceDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactCatalogListParams {
    pub client_id: String,
    /// Active provider account scopes. Browser connections can only list native files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account_ids: Option<Vec<String>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactCatalogListResult {
    pub files: Vec<ArtifactResourceDto>,
}

/// Delete a specific native publication. No client-supplied path is accepted.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactCatalogRemoveDocumentParams {
    pub session_id: String,
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactCatalogRemoveDocumentResult {
    pub removed: bool,
}

/// A profile-qualified storage identity supplied by the trusted product host.
/// Claims coordinate writers. They grant no filesystem permissions.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactClaimWriteParams {
    pub resource: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactClaimWriteResult {
    /// Null if another working copy already holds this resource.
    pub generation: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactReleaseWriteParams {
    pub resource: String,
    pub generation: String,
}

/// Invalidation only: subscribe before listing, and reread this namespace when
/// notified. Broadcast to initialized ProductHost connections after changes.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactCatalogChanged {
    pub client_id: String,
}

/// Offsets are implicit in the ordered payload. No external paths cross the
/// archive interface, including for imports from user-selected locations.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactArchivePart {
    pub path: String,
    pub size: usize,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ArtifactArchiveParams {
    Pack {
        job_id: String,
        size: usize,
        parts: Vec<ArtifactArchivePart>,
    },
    Unpack {
        job_id: String,
        size: usize,
    },
    Append {
        job_id: String,
        offset: usize,
        data_base64: String,
    },
    Finish {
        job_id: String,
    },
    Release {
        job_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ArtifactArchiveResult {
    Input {
        offset: usize,
    },
    Output {
        resource: crate::protocol::resources::ResourceMetadataResult,
        parts: Vec<ArtifactArchivePart>,
    },
    Released {},
}

/// Short-lived, in-memory capabilities. They carry explicit selections and
/// never contain a filesystem path supplied by a tool.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CanvasGrantTarget {
    pub session_id: ash_protocol::SessionId,
    pub thread_id: ash_protocol::ThreadId,
    pub kind: ash_protocol::ArtifactKind,
    pub binding_id: String,
    pub document_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum CanvasGrantAsset {
    Text {
        id: String,
        title: String,
        collections: Vec<String>,
        text: String,
    },
    Image {
        id: String,
        title: String,
        collections: Vec<String>,
        base64: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum CanvasLibraryChange {
    Asset { id: String },
    Collection { id: String },
    Pin { document_id: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CanvasAssetSource {
    pub collections: Vec<String>,
    pub pinned: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum CanvasGrantParams {
    Assets {
        target: CanvasGrantTarget,
        grant_id: String,
        entries: Vec<CanvasGrantAsset>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        source: Option<CanvasAssetSource>,
    },
    Design {
        target: CanvasGrantTarget,
        grant_id: String,
        turn_id: ash_protocol::TurnId,
        library: String,
    },
    Invalidate {
        change: CanvasLibraryChange,
    },
    Revoke {
        grant_id: String,
    },
}

/// The caller is taken from an admitted turn. Only the desktop host can
/// resolve an opaque saved binding to a physical artifact directory.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactStorageRequestParams {
    pub session_id: ash_protocol::SessionId,
    pub thread_id: ash_protocol::ThreadId,
    /// Only a binding preflight can precede turn admission.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub turn_id: Option<ash_protocol::TurnId>,
    pub binding_id: String,
    pub kind: ash_protocol::ArtifactKind,
    pub action: ArtifactStorageAction,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ArtifactStorageAction {
    Locate {},
    Reserve {
        document_id: String,
        mount: String,
        generation: String,
    },
    Publish {
        document_id: String,
        generation: String,
        expected_revision: String,
        manifest: String,
        collect: Vec<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ArtifactStorageResult {
    Located {
        document_id: String,
        resource: String,
        directory: String,
        mount: String,
    },
    Reserved {},
    Published {
        revision: String,
    },
    Unavailable {},
    Conflict {},
    RecoveryRequired {},
}

#[cfg(test)]
#[path = "artifact_catalog_tests.rs"]
mod tests;
