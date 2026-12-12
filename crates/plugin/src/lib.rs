//! Plugin identities, manifest contracts and package-relative paths.

mod error;
mod identity;
mod manifest;
mod path;

pub use error::{PluginError, PluginErrorKind};
pub use identity::{
    InstalledPluginRef, InvalidPluginPackageDigest, InvalidPluginVersion, PluginPackageDigest,
    PluginVersion,
};
pub use manifest::{
    AshVersionRequirement, AssetContribution, ConnectorContribution, ContributionKind,
    ContributionReference, CredentialKind, CredentialSlot, DeclarativeExtensionContribution,
    DirectoryAccess, EditorExtensionActivationEvent, EditorExtensionCapability,
    EditorExtensionContribution, EditorExtensionRuntimeApiVersion, InvalidContributionReference,
    InvalidManifestLocalId, InvalidNetworkHost, InvalidVersionRequirement, ManifestLocalId,
    McpServerContribution, NetworkHost, Permission, PluginCompatibility, PluginContributions,
    PluginManifest, SkillContribution,
};
pub use path::{InvalidPluginPath, PluginPath};

use ash_utils_plugins::PluginPackageId;

pub use manifest::EditorExtensionApi;
pub use manifest::EditorExtensionRuntime;
pub use manifest::ExtensionUiTarget;
pub use manifest::validate_release_metadata;
