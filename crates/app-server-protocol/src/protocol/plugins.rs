use crate::JsonSchema;
use crate::TS;
use crate::protocol::extension_packages::ExtensionsDeveloperDto;
use crate::protocol::extension_packages::ExtensionsInstalledPackageDto;
use crate::protocol::extension_packages::ExtensionsUiTargetDto;
use serde::Deserialize;
use serde::Serialize;

/// Manifest bindings only. Activation, package grants and connector authorization are separate.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginMcpServerDto {
    pub id: String,
    pub connectors: Vec<String>,
}

/// Exact installed package plus each independent Plugin authority layer.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginPackageDto {
    /// First installation in Unix milliseconds, preserved across updates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub first_installed_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub developer: Option<ExtensionsDeveloperDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub updated_at: Option<String>,
    pub id: String,
    pub version: String,
    pub digest: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub icon_slug: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mcp_servers: Option<Vec<PluginMcpServerDto>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ui_targets: Option<Vec<ExtensionsUiTargetDto>>,
    pub permissions: Vec<PluginPermissionDto>,
    pub has_editor_extensions: bool,
    pub enabled: bool,
    pub granted: bool,
    pub effective: bool,
    pub revoked: bool,
}

/// Declared maximum permissions of the exact installed package, shown before granting it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PluginPermissionDto {
    Directory { access: PluginDirectoryAccessDto },
    Process { executable: String },
    Network { hosts: Vec<String> },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PluginDirectoryAccessDto {
    Read,
    Write,
}

/// Copies a package inside a currently authorized directory into the profile package store.
/// Installation alone neither enables the package nor grants its requested permissions.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginInstallLocalParams {
    pub command_id: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub path: String,
    pub dir_id: Option<String>,
    /// Only a development window can replace the exact snapshot of its launch directory.
    /// A changed digest always starts disabled and without a grant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub replace_development_digest: Option<String>,
}

/// A local package supplied by the user. Updates target an exact installed digest.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PluginInstallArchiveParams {
    pub command_id: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub data_base64: String,
    pub previous_digest: Option<String>,
}

/// Uploaded package contents determine which authority owns the installation.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "source", rename_all = "camelCase")]
pub enum PluginInstallArchiveResult {
    Local {
        installation: PluginInstallLocalResult,
    },
    Registry {
        installation: Box<ExtensionsInstalledPackageDto>,
    },
}

/// Only installed package contents can be exported, never a caller-selected path.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "source", rename_all = "camelCase", deny_unknown_fields)]
pub enum PluginExportArchiveParams {
    Local {
        id: String,
        version: String,
        digest: String,
    },
    Registry {
        #[serde(rename = "installationId")]
        installation_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginExportArchiveResult {
    pub data_base64: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginInstallLocalResult {
    pub id: String,
    pub version: String,
    pub digest: String,
    pub command: PluginCommandResultDto,
}

/// Current durable Plugin authority projection.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginListResult {
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub activation_generation: u64,
    pub packages: Vec<PluginPackageDto>,
}

/// Exact package target for retry-safe Plugin lifecycle commands.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginPackageCommandParams {
    pub command_id: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub id: String,
    pub version: String,
    pub digest: String,
}

/// Result of one committed or exactly replayed Plugin authority command.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginCommandResultDto {
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub activation_generation: u64,
    pub disposition: PluginCommandDispositionDto,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PluginCommandDispositionDto {
    Updated,
    Replayed,
}

/// Notification emitted for every committed Plugin authority revision.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginsChanged {
    #[ts(type = "number")]
    pub revision: u64,
    #[ts(type = "number")]
    pub activation_generation: u64,
}
