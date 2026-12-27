use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageOverviewParams {
    /// The desktop client's configured directory for project file copies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional))]
    pub project_files_root: Option<String>,
    /// Electron user data and the active Artifact library supplied by the local host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional))]
    pub desktop_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional))]
    pub artifact_root: Option<String>,
    /// Subscribe this connection to storage/changed, ignoring its own estimate writes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional))]
    pub workbench_state_path: Option<String>,
}

/// Logical file sizes under the local profile and the configured storage roots.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct StorageOverview {
    pub profile_root: String,
    pub worktree_root: String,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub worktree_bytes: u64,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub session_bytes: u64,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub project_files_bytes: u64,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub other_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional, type = "number"))]
    pub desktop_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(any(test, feature = "export"), ts(optional, type = "number"))]
    pub artifact_bytes: Option<u64>,
    /// False when part of the storage could not be read.
    pub complete: bool,
    #[serde(default)]
    pub watching: bool,
    pub worktrees: Vec<StorageWorktree>,
}
/// A local archived Thread with a managed Git checkout.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct StorageWorktree {
    pub title: String,
    pub identity: StorageWorktreeCleanupParams,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number | null"))]
    pub size_bytes: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageWorktreeCleanupParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub expected_sequence: u64,
    pub checkout_root: String,
}

/// Device worktree settings and the managed Thread checkouts on this host.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct StorageWorktrees {
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub revision: u64,
    pub default_root: String,
    pub preferences: WorktreePreferencesDto,
    pub items: Vec<ManagedWorktreeDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorktreePreferencesDto {
    pub root: Option<String>,
    pub fetch_before_create: bool,
    pub auto_cleanup_enabled: bool,
    #[cfg_attr(any(test, feature = "export"), schemars(range(min = 1)))]
    pub keep_count: u32,
    pub confirm_delete: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageWorktreeConfigureParams {
    pub command_id: ash_protocol::CommandId,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number"))]
    pub expected_revision: u64,
    pub preferences: WorktreePreferencesDto,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ManagedWorktreeDto {
    pub title: String,
    pub checkout_root: String,
    pub active: bool,
    pub cleanup: Option<StorageWorktreeCleanupParams>,
}

/// Selected sessions preview a deletion. An empty selection lists retained directories.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageRetainedDirectoriesParams {
    pub session_ids: Vec<SessionId>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct StorageRetainedDirectories {
    pub items: Vec<RetainedDirectory>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum DirectoryRetentionReason {
    Changes,
    Shared,
    Pending,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RetainedDirectory {
    pub title: Option<String>,
    pub path: String,
    pub reason: DirectoryRetentionReason,
    #[cfg_attr(any(test, feature = "export"), ts(type = "number | null"))]
    pub size_bytes: Option<u64>,
    pub changes: Vec<String>,
    pub truncated: bool,
    pub git: bool,
    /// Only verified, unreferenced checkouts are eligible for explicit discard.
    pub discard_revision: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(any(test, feature = "export"), derive(schemars::JsonSchema, ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StorageDiscardDirectoryParams {
    pub path: String,
    pub expected_revision: String,
    pub confirmed: bool,
}
