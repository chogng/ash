//! Remote Extensions source and package contracts used by Core Plugins.
//!
//! The adapter verifies the current HTTPS/TUF distribution and hands opaque package bytes to the
//! local store without exposing remote cache paths or extraction directories.

pub(crate) mod catalog;
mod catalog_provenance;
mod client;
mod error;
mod model;
mod remote;
mod service;

pub use client::ExtensionsRemoteClient;
pub use error::ExtensionsClientError;
pub use error::ExtensionsClientErrorKind;
pub use model::AcquireCapabilityRequest;
pub use model::AcquiredCapability;
pub use model::ActivationSpec;
pub use model::ArtifactHandle;
pub use model::AvailableCapability;
pub use model::CapabilityDescriptor;
pub use model::CapabilityKind;
pub use model::CapabilityLease;
pub use model::CapabilityRef;
pub use model::ConnectorActivationSpec;
pub use model::DownloadPackageRequest;
pub use model::ExecutableActivationSpec;
pub use model::ExecutableRuntime;
pub use model::ExtensionUiTarget;
pub use model::ExtensionsErrorCode;
pub use model::GetPackageRequest;
pub use model::InstallPackageRequest;
pub use model::InstallationState;
pub use model::InstalledPackage;
pub use model::LanguageActivationSpec;
pub use model::ListInstalledRequest;
pub use model::LocalizationActivationSpec;
pub use model::McpActivationSpec;
pub use model::McpPreview;
pub use model::McpTransportSpec;
pub use model::OpenResourceRequest;
pub use model::PackageDetails;
pub use model::PackageDeveloper;
pub use model::PackageRef;
pub use model::PackageSource;
pub use model::PackageSummary;
pub use model::ReleaseCapabilityOutcome;
pub use model::ReleaseCapabilityRequest;
pub use model::ResourceContent;
pub use model::ResourceRef;
pub use model::SearchPackagesPageRequest;
pub use model::SearchPackagesPageResult;
pub use model::SearchPackagesRequest;
pub use model::SearchPackagesResult;
pub use model::SkillActivationSpec;
pub use model::ThemeActivationSpec;
pub use model::UninstallMode;
pub use model::UninstallPackageRequest;
pub use model::UpdatePackageRequest;
pub use model::UpstreamReference;
pub use model::UpstreamRegistry;
pub use remote::RemoteExtensionsConfig;
pub use service::ExtensionPackageService;
