use crate::ALGORITHM;
use crate::Failure;
use crate::SigningKeyAccess;
use crate::SigningKeyCache;
use crate::valid_key_id;
use aws_lc_rs::digest::SHA256;
use aws_lc_rs::digest::digest;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use serde_json::Value;
use std::fmt;
use std::time::Instant;
use url::Url;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PluginArchiveVerification {
    NotRequired,
    Verified,
}

/// The registry can list an untrusted release. Only downloading it requires
/// interpreting its signing record. The record and trace ID are transient.
#[derive(Clone, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct RemotePluginArchiveDownload {
    bundle_download_url: Option<String>,
    #[serde(default, skip_serializing, deserialize_with = "trace_id")]
    id: Option<String>,
    #[serde(skip_serializing)]
    signing: Option<Value>,
}

fn trace_id<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    match Value::deserialize(input)? {
        Value::String(id)
            if (1..=128).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) =>
        {
            Ok(Some(id))
        }
        _ => Ok(None),
    }
}

impl fmt::Debug for RemotePluginArchiveDownload {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RemotePluginArchiveDownload")
            .field("requires_verification", &self.signing.is_some())
            .finish_non_exhaustive()
    }
}

struct Signature<'a> {
    key_id: &'a str,
    hash: [u8; 32],
    bytes: Vec<u8>,
}

impl<'a> Signature<'a> {
    fn read(record: &'a Value) -> Result<Self, Failure> {
        let field = |name: &str| {
            record
                .get(name)
                .and_then(Value::as_str)
                .ok_or(Failure::MalformedMetadata)
        };
        let key_id = field("key_id")?;
        let text = field("sha256")?;
        let signature = field("signature")?;
        if field("algorithm")? != ALGORITHM {
            return Err(Failure::UnsupportedArchiveAlgorithm);
        }
        if !valid_key_id(key_id)
            || !(1..=2048).contains(&signature.len())
            || text.len() != 64
            || text.bytes().any(|c| c.is_ascii_uppercase())
        {
            return Err(Failure::MalformedMetadata);
        }
        let mut hash = [0; 32];
        hex::decode_to_slice(text, &mut hash).map_err(|_| Failure::MalformedMetadata)?;
        let bytes = STANDARD
            .decode(signature)
            .map_err(|_| Failure::MalformedMetadata)?;
        Ok(Self {
            key_id,
            hash,
            bytes,
        })
    }
}

impl RemotePluginArchiveDownload {
    /// A catalog refresh must not silently drop or substitute a signature.
    pub fn same_signing(&self, refreshed: &Self) -> bool {
        self.signing == refreshed.signing
    }

    /// Returns the exact input buffer on success. Credential resolution runs
    /// only for a matching digest and a validated registry endpoint.
    pub async fn verify<F>(
        &self,
        archive: Vec<u8>,
        plugin_scope: &'static str,
        registry: &Url,
        keys: &SigningKeyCache,
        authorize: impl FnOnce(Url) -> F,
    ) -> Result<(Vec<u8>, PluginArchiveVerification), Failure>
    where
        F: Future<Output = Result<SigningKeyAccess, Failure>>,
    {
        let start = Instant::now();
        let mut archive_kind = "unknown";
        let result = async {
            let Some(record) = &self.signing else {
                return Ok((archive, PluginArchiveVerification::NotRequired));
            };
            let signature = Signature::read(record)?;
            // Hash off the async executor and keep ownership of the original ZIP.
            let (archive, hash) = tokio::task::spawn_blocking(move || {
                let hash = digest(&SHA256, &archive);
                (archive, hash)
            })
            .await
            .map_err(|_| Failure::DigestComputationFailed)?;
            if hash.as_ref() != signature.hash {
                return Err(Failure::DigestMismatch);
            }
            let key = keys.lookup(registry, signature.key_id, authorize).await?;
            archive_kind = key.kind;
            key.verify_digest(&hash, &signature.bytes)?;
            Ok((archive, PluginArchiveVerification::Verified))
        }
        .await;
        let outcome = match &result {
            Ok((_, PluginArchiveVerification::Verified)) => "verified",
            Ok((_, PluginArchiveVerification::NotRequired)) => "not_required",
            Err(failure) => {
                let reason = failure.reason();
                tracing::warn!(plugin_scope, reason, "plugin archive verification failed");
                reason
            }
        };
        tracing::event!(
            name: "ash.plugins.archive_verification",
            tracing::Level::INFO,
            plugin_scope, archive_kind, outcome,
            plugin_release_id = self.id.as_deref(),
            duration_ms = start.elapsed().as_millis() as u64,
        );
        result
    }
}

#[cfg(test)]
#[path = "archive_verification_tests.rs"]
mod tests;
