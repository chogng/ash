//! Detached signatures for downloaded plugin archives. The source owns the
//! service endpoint and access policy. Archive metadata cannot select either.

mod archive_signing_keys;
mod archive_verification;

#[cfg(test)]
mod test_support;

pub use archive_signing_keys::SigningKeyAccess;
pub use archive_signing_keys::SigningKeyCache;
pub use archive_verification::ArchiveVerificationFailure;
pub use archive_verification::PluginArchiveVerification;
pub use archive_verification::RemotePluginArchiveDownload;
