//! Immutable package publication, selection, leasing, and cleanup.

#![deny(unsafe_code)]

mod store;
#[cfg(feature = "installation")]
pub mod tools;

pub use store::PackageIdentity;
pub use store::PackageLease;
pub use store::PackageStore;
pub use store::PublishedPackage;
pub use store::acquire_package_lease_for_executable;
pub use store::validate_package_identity;

#[cfg(feature = "installation")]
mod installation;
#[cfg(feature = "installation")]
pub use installation::CapabilityAcquisition;
#[cfg(feature = "installation")]
pub use installation::CapabilityDownload;
#[cfg(feature = "installation")]
pub use installation::CapabilityInstallError;
#[cfg(feature = "installation")]
pub use installation::CapabilitySource;
#[cfg(feature = "installation")]
pub use installation::capability_download_network;
#[cfg(feature = "installation")]
pub use installation::install_capability;
#[cfg(feature = "installation")]
pub use installation::validate_capability_package;

#[cfg(feature = "installation")]
pub use installation::ExecutableArchive;
#[cfg(feature = "installation")]
pub use installation::ExecutableRelease;
#[cfg(feature = "installation")]
pub use installation::InstalledExecutable;
#[cfg(feature = "installation")]
pub use installation::install_executable;
#[cfg(feature = "installation")]
pub use installation::resolve_capability_executable;
