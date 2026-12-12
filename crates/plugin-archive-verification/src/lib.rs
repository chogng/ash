//! Checks the optional publisher signature after TUF has authenticated a
//! registry target. Only the registry client can choose where to obtain keys.

mod archive_signing_keys;
mod archive_verification;

#[cfg(test)]
mod test_support;

pub use archive_signing_keys::SigningKeyAccess;
pub use archive_signing_keys::SigningKeyCache;
pub use archive_verification::PluginArchiveVerification;
pub use archive_verification::RemotePluginArchiveDownload;

const ALGORITHM: &str = "RSA_PKCS1_SHA256";

fn valid_key_id(id: &str) -> bool {
    id.len() <= 512 && !id.trim().is_empty()
}

/// This error crosses the source boundary. Keep user-provided data, key
/// material and transport errors out of both its display and tracing forms.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum ArchiveVerificationFailure {
    #[error("invalid archive signing record")]
    MalformedMetadata,
    #[error("unsupported archive signature algorithm")]
    UnsupportedArchiveAlgorithm,
    #[error("could not hash the archive")]
    DigestComputationFailed,
    #[error("archive SHA-256 differs from the signing record")]
    DigestMismatch,
    #[error("the signing service requires authentication")]
    AuthenticationRequired,
    #[error("could not retrieve the signing keys")]
    SigningKeysUnavailable,
    #[error("invalid signing key directory")]
    InvalidSigningKeysResponse,
    #[error("the signing key was not published")]
    UnknownSigningKey,
    #[error("the signing key is not authorized for this archive")]
    UnsupportedKeyPurpose,
    #[error("unsupported signing key algorithm")]
    UnsupportedKeyAlgorithm,
    #[error("could not decode the RSA public key")]
    InvalidPublicKey,
    #[error("the publisher signature is invalid")]
    SignatureMismatch,
}

use ArchiveVerificationFailure as Failure;

impl Failure {
    fn reason(self) -> &'static str {
        match self {
            Self::MalformedMetadata => "malformed_metadata",
            Self::UnsupportedArchiveAlgorithm => "unsupported_archive_algorithm",
            Self::DigestComputationFailed => "digest_computation_failed",
            Self::DigestMismatch => "digest_mismatch",
            Self::AuthenticationRequired => "authentication_required",
            Self::SigningKeysUnavailable => "signing_keys_unavailable",
            Self::InvalidSigningKeysResponse => "invalid_signing_keys_response",
            Self::UnknownSigningKey => "unknown_signing_key",
            Self::UnsupportedKeyPurpose => "unsupported_key_purpose",
            Self::UnsupportedKeyAlgorithm => "unsupported_key_algorithm",
            Self::InvalidPublicKey => "invalid_public_key",
            Self::SignatureMismatch => "signature_mismatch",
        }
    }
}
