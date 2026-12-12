//! Checks detached signatures against the exact compressed bytes before extraction.
//! A missing signature leaves the source's own trust checks in force. Invalid
//! signing metadata blocks download without breaking unrelated catalog entries.

use crate::SigningKeyAccess;
use crate::SigningKeyCache;
use aws_lc_rs::digest::SHA256;
use aws_lc_rs::digest::digest;
use aws_lc_rs::signature::ParsedPublicKey;
use aws_lc_rs::signature::RSA_PKCS1_2048_8192_SHA256;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use serde_json::Value;
use std::fmt;
use std::future::Future;
use std::time::Instant;
use url::Url;

const ARCHIVE_SIGNING_ALGORITHM: &str = "RSA_PKCS1_SHA256";
const MAX_SIGNATURE_BASE64_BYTES: usize = 2048;
const MAX_KEY_ID_BYTES: usize = 512;
const ARCHIVE_VERIFICATION_EVENT: &str = "ash.plugins.archive_verification";

/// A service-generated Plugin Service release ID that identifies an exact plugin release.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(transparent)]
struct PluginReleaseId(String);

/// Download metadata supplied with an authorized Plugin Service archive URL.
/// Verification metadata is deliberately omitted when catalog responses are persisted.
#[derive(Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
pub struct RemotePluginArchiveDownload {
    #[serde(default)]
    bundle_download_url: Option<String>,
    #[serde(
        default,
        rename = "id",
        deserialize_with = "deserialize_release_id",
        skip_serializing
    )]
    release_id: Option<PluginReleaseId>,
    #[serde(default, skip_serializing)]
    signing: ArchiveVerification,
}

// The download URL can contain credentials. Keep it out of nested catalog debug output.
impl fmt::Debug for RemotePluginArchiveDownload {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("RemotePluginArchiveDownload")
            .field("has_release_id", &self.release_id.is_some())
            .field("signing", &self.signing)
            .finish_non_exhaustive()
    }
}

// Malformed or missing telemetry metadata must not affect verification.
fn deserialize_release_id<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<PluginReleaseId>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    let Value::String(id) = value else {
        return Ok(None);
    };
    // Only a bounded identifier is eligible for diagnostic attribution.
    Ok((!id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
    .then_some(PluginReleaseId(id)))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
enum ArchiveVerification {
    #[default]
    Absent,
    Present(SigningMetadata),
    Malformed,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
struct SigningMetadata {
    sha256: String,
    signature: String,
    key_id: String,
    algorithm: String,
}

impl fmt::Debug for SigningMetadata {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SigningMetadata { .. }")
    }
}

// Defer malformed signing metadata until download so unchanged cached versions remain reusable.
impl<'de> Deserialize<'de> for ArchiveVerification {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let verification = match value {
            Value::Null => Self::Absent,
            value @ Value::Object(_) => match serde_json::from_value::<SigningMetadata>(value) {
                Ok(metadata) => Self::Present(metadata),
                Err(_) => Self::Malformed,
            },
            Value::Bool(_) | Value::Number(_) | Value::String(_) | Value::Array(_) => {
                Self::Malformed
            }
        };
        Ok(verification)
    }
}

/// Result of checking a downloaded remote plugin archive before it can be installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginArchiveVerification {
    Verified,
    NotRequired,
}

impl PluginArchiveVerification {
    fn as_str(self) -> &'static str {
        match self {
            Self::Verified => "verified",
            Self::NotRequired => "not_required",
        }
    }
}

/// Bounded failure categories safe for install diagnostics and metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ArchiveVerificationFailure {
    #[error("archive signature metadata is malformed")]
    MalformedMetadata,
    #[error("archive signature algorithm is unsupported")]
    UnsupportedArchiveAlgorithm,
    #[error("archive digest does not match its signed metadata")]
    DigestMismatch,
    #[error("archive digest computation failed")]
    DigestComputationFailed,
    #[error("authentication is required to fetch archive signing keys")]
    AuthenticationRequired,
    #[error("archive signing keys are unavailable")]
    SigningKeysUnavailable,
    #[error("archive signing-key response is invalid")]
    InvalidSigningKeysResponse,
    #[error("archive signing key is unknown")]
    UnknownSigningKey,
    #[error("archive signing key has an unsupported purpose")]
    UnsupportedKeyPurpose,
    #[error("archive signing key has an unsupported algorithm")]
    UnsupportedKeyAlgorithm,
    #[error("archive signing public key is invalid")]
    InvalidPublicKey,
    #[error("archive signature does not verify")]
    SignatureMismatch,
}

impl ArchiveVerificationFailure {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::MalformedMetadata => "malformed_metadata",
            Self::UnsupportedArchiveAlgorithm => "unsupported_archive_algorithm",
            Self::DigestMismatch => "digest_mismatch",
            Self::DigestComputationFailed => "digest_computation_failed",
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

struct DetachedSignature<'a> {
    expected_digest: [u8; 32],
    bytes: Vec<u8>,
    key_id: &'a str,
}

impl<'a> TryFrom<&'a SigningMetadata> for DetachedSignature<'a> {
    type Error = ArchiveVerificationFailure;

    fn try_from(value: &'a SigningMetadata) -> Result<Self, Self::Error> {
        let SigningMetadata {
            sha256,
            signature,
            key_id,
            algorithm,
        } = value;
        if algorithm != ARCHIVE_SIGNING_ALGORITHM {
            return Err(ArchiveVerificationFailure::UnsupportedArchiveAlgorithm);
        }
        let mut expected_digest = [0; 32];
        hex::decode_to_slice(sha256, &mut expected_digest)
            .map_err(|_| ArchiveVerificationFailure::MalformedMetadata)?;
        // The decoder accepts uppercase hex; release digests must be lowercase.
        if hex::encode(expected_digest) != *sha256
            || signature.len() > MAX_SIGNATURE_BASE64_BYTES
            || key_id.is_empty()
            || key_id.len() > MAX_KEY_ID_BYTES
        {
            return Err(ArchiveVerificationFailure::MalformedMetadata);
        }
        let signature_bytes = STANDARD
            .decode(signature)
            .map_err(|_| ArchiveVerificationFailure::MalformedMetadata)?;
        if signature_bytes.is_empty() {
            return Err(ArchiveVerificationFailure::MalformedMetadata);
        }
        Ok(Self {
            expected_digest,
            bytes: signature_bytes,
            key_id,
        })
    }
}

impl RemotePluginArchiveDownload {
    /// A refreshed download may have a new URL or telemetry ID. It may not
    /// replace or remove the signature selected with the original archive.
    pub fn same_signing(&self, other: &Self) -> bool {
        self.signing == other.signing
    }

    /// Checks the compressed bytes and returns them unchanged on success.
    /// The source supplies its pinned HTTPS service and resolves access for the
    /// specific key request, even on cache hits. Scope labels diagnostics only.
    pub async fn verify<Fut>(
        &self,
        archive_bytes: Vec<u8>,
        plugin_scope: &'static str,
        service_base_url: &Url,
        signing_key_cache: &SigningKeyCache,
        key_request: impl FnOnce(Url) -> Fut,
    ) -> Result<(Vec<u8>, PluginArchiveVerification), ArchiveVerificationFailure>
    where
        Fut: Future<Output = Result<SigningKeyAccess, ArchiveVerificationFailure>>,
    {
        let started = Instant::now();
        // The published key determines the kind, independently of the catalog scope.
        let mut archive_kind = "unknown";
        let result = async {
            let signing = match &self.signing {
                ArchiveVerification::Absent => {
                    return Ok((archive_bytes, PluginArchiveVerification::NotRequired));
                }
                ArchiveVerification::Present(signing) => signing,
                ArchiveVerification::Malformed => {
                    return Err(ArchiveVerificationFailure::MalformedMetadata);
                }
            };
            let signature = DetachedSignature::try_from(signing)?;
            let (archive_bytes, archive_digest) = tokio::task::spawn_blocking(move || {
                let archive_digest = digest(&SHA256, &archive_bytes);
                (archive_bytes, archive_digest)
            })
            .await
            .map_err(|_| ArchiveVerificationFailure::DigestComputationFailed)?;
            if archive_digest.as_ref() != signature.expected_digest {
                return Err(ArchiveVerificationFailure::DigestMismatch);
            }
            let key = signing_key_cache
                .key(service_base_url, signature.key_id, key_request)
                .await?;
            archive_kind = key.archive_kind();
            if key.algorithm != ARCHIVE_SIGNING_ALGORITHM {
                return Err(ArchiveVerificationFailure::UnsupportedKeyAlgorithm);
            }
            let key_bytes = STANDARD
                .decode(&key.public_key_spki_der_base64)
                .map_err(|_| ArchiveVerificationFailure::InvalidPublicKey)?;
            let public_key = ParsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, key_bytes)
                .map_err(|_| ArchiveVerificationFailure::InvalidPublicKey)?;
            public_key
                .verify_digest_sig(&archive_digest, &signature.bytes)
                .map_err(|_| ArchiveVerificationFailure::SignatureMismatch)?;
            Ok((archive_bytes, PluginArchiveVerification::Verified))
        }
        .await;
        let outcome = match &result {
            Ok((_, outcome)) => outcome.as_str(),
            Err(failure) => {
                let reason = failure.as_str();
                tracing::warn!(reason, plugin_scope, "plugin archive verification failed");
                reason
            }
        };
        tracing::event!(
            name: ARCHIVE_VERIFICATION_EVENT,
            tracing::Level::INFO,
            outcome,
            archive_kind,
            plugin_scope,
            plugin_release_id = self.release_id.as_ref().map(|id| id.0.as_str()),
            duration_ms = started.elapsed().as_millis() as u64,
        );
        result
    }
}

#[cfg(test)]
#[path = "archive_verification_tests.rs"]
mod tests;
