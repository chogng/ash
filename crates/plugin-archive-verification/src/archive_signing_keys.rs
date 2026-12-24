use crate::ALGORITHM;
use crate::Failure;
use crate::valid_key_id;
use ash_http_client::BlockingHttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpClientError;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::UreqHttpClient;
use aws_lc_rs::digest::Context;
use aws_lc_rs::digest::Digest;
use aws_lc_rs::digest::SHA256;
use aws_lc_rs::encoding::AsDer;
use aws_lc_rs::encoding::PublicKeyX509Der;
use aws_lc_rs::signature::ParsedPublicKey;
use aws_lc_rs::signature::RSA_PKCS1_2048_8192_SHA256;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::fmt;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::OnceCell;
use url::Url;

/// Supplied by the trusted owner of a registry, independently on each lookup.
pub enum SigningKeyAccess {
    Public,
    Authenticated(Vec<HttpHeader>),
}

/// One cell represents one attempted refresh. Readers retain their own cell
/// even when a subsequent lookup replaces an expired or incomplete directory.
type Refresh = Arc<OnceCell<Result<Directory, Failure>>>;

#[derive(Default)]
pub struct SigningKeyCache {
    config: HttpClientConfig,
    recent: Mutex<VecDeque<(Digest, Refresh)>>,
}

impl fmt::Debug for SigningKeyCache {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SigningKeyCache").finish_non_exhaustive()
    }
}

impl SigningKeyCache {
    pub fn new(config: HttpClientConfig) -> Self {
        Self {
            config,
            recent: Mutex::default(),
        }
    }

    pub(super) async fn lookup<F>(
        &self,
        registry: &Url,
        id: &str,
        authorize: impl FnOnce(Url) -> F,
    ) -> Result<Arc<Key>, Failure>
    where
        F: Future<Output = Result<SigningKeyAccess, Failure>>,
    {
        let url = endpoint(registry)?;
        let (audience, headers) = match authorize(url.clone()).await? {
            SigningKeyAccess::Public => (Audience::Public, Vec::new()),
            SigningKeyAccess::Authenticated(headers) => {
                if headers.iter().all(|h| h.value().trim().is_empty()) {
                    return Err(Failure::AuthenticationRequired);
                }
                (Audience::Account, headers)
            }
        };
        let request = HttpRequest::new(HttpMethod::Get, url, headers, Vec::new())
            .map_err(|_| Failure::SigningKeysUnavailable)?
            .without_redirects();

        // A one-off provider proof alone does not identify a reusable account.
        let reusable = match audience {
            Audience::Public => true,
            Audience::Account => request.headers().iter().any(|h| {
                h.name().eq_ignore_ascii_case("authorization") && !h.value().trim().is_empty()
            }),
        };
        let attempt = if reusable {
            self.attempt(fingerprint(&request), id)
        } else {
            Refresh::default()
        };
        // If the owner is cancelled, OnceCell allows a waiting caller to
        // initialize the same empty slot. A detached HTTP worker cannot publish.
        let directory = attempt
            .get_or_init(|| fetch(self.config.clone(), request, audience))
            .await
            .as_ref()
            .map_err(|e| *e)?;
        directory
            .keys
            .get(id)
            .cloned()
            .ok_or(Failure::UnknownSigningKey)
    }

    fn attempt(&self, scope: Digest, id: &str) -> Refresh {
        let mut recent = self.recent.lock().expect("signing key index");
        let refresh = recent
            .iter()
            .position(|(key, _)| key.as_ref() == scope.as_ref())
            .and_then(|i| recent.remove(i))
            .map(|(_, cell)| cell)
            .filter(|cell| match cell.get() {
                None => true,
                Some(Err(_)) => false,
                Some(Ok(dir)) => dir.expires > Instant::now() && dir.keys.contains_key(id),
            })
            .unwrap_or_default();
        recent.push_front((scope, Arc::clone(&refresh)));
        recent.truncate(8);
        refresh
    }
}

fn endpoint(registry: &Url) -> Result<Url, Failure> {
    if registry.scheme() != "https"
        || !registry.has_host()
        || !registry.username().is_empty()
        || registry.password().is_some()
        || registry.query().is_some()
        || registry.fragment().is_some()
    {
        return Err(Failure::SigningKeysUnavailable);
    }
    let mut url = registry.clone();
    url.path_segments_mut()
        .map_err(|_| Failure::SigningKeysUnavailable)?
        .pop_if_empty()
        .extend(["ps", "plugins", "signing-keys"]);
    Ok(url)
}

/// Keep credentials out of the cache. Length framing distinguishes arbitrary
/// field boundaries. Stable sorting preserves duplicate-header value order.
fn fingerprint(request: &HttpRequest) -> Digest {
    let mut fields: Vec<_> = request
        .headers()
        .iter()
        .map(|h| (h.name().to_ascii_lowercase(), h.value()))
        .collect();
    fields.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hash = Context::new(&SHA256);
    let mut add = |part: &str| {
        hash.update(&(part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    };
    add(request.url());
    for (name, value) in fields {
        add(&name);
        add(value);
    }
    hash.finish()
}

#[derive(Clone, Copy)]
enum Audience {
    Public,
    Account,
}

struct Directory {
    keys: BTreeMap<String, Arc<Key>>,
    expires: Instant,
}

pub(super) struct Key {
    pub(super) kind: &'static str,
    parsed: Result<ParsedPublicKey, Failure>,
}

impl Key {
    pub(super) fn verify_digest(&self, hash: &Digest, signature: &[u8]) -> Result<(), Failure> {
        self.parsed
            .as_ref()
            .map_err(|e| *e)?
            .verify_digest_sig(hash, signature)
            .map_err(|_| Failure::SignatureMismatch)
    }
}

async fn fetch(
    config: HttpClientConfig,
    request: HttpRequest,
    audience: Audience,
) -> Result<Directory, Failure> {
    let start = Instant::now();
    let result = tokio::task::spawn_blocking(move || {
        // Honor any stricter response bound set by the source.
        let bytes = config
            .response_body_limit()
            .bytes()
            .min(NonZeroUsize::new(128 * 1024).unwrap());
        let limit = ResponseBodyLimit::new(bytes).expect("bounded directory response");
        let client = UreqHttpClient::with_config(config.with_response_body_limit(limit))
            .map_err(|_| Failure::SigningKeysUnavailable)?;
        let response = client.execute(&request).map_err(|error| match error {
            HttpClientError::ResponseTooLarge => Failure::InvalidSigningKeysResponse,
            HttpClientError::InvalidRequest(_)
            | HttpClientError::InvalidConfiguration(_)
            | HttpClientError::Transport(_)
            | HttpClientError::Connection(_)
            | HttpClientError::RedirectLimitExceeded => Failure::SigningKeysUnavailable,
        })?;
        if response.status() != 200 {
            return Err(Failure::SigningKeysUnavailable);
        }
        Directory::read(response.body(), audience)
    })
    .await
    .unwrap_or(Err(Failure::SigningKeysUnavailable));
    tracing::event!(
        name: "ash.plugins.archive_signing_keys.fetch",
        tracing::Level::INFO,
        outcome = result.as_ref().map_or_else(|e| e.reason(), |_| "success"),
        duration_ms = start.elapsed().as_millis() as u64,
    );
    result
}

#[derive(Deserialize)]
struct Publication {
    cache_ttl_seconds: u64,
    keys: Vec<Entry>,
    #[serde(default)]
    eval_keys: Vec<Entry>,
}

#[derive(Deserialize)]
enum Purpose {
    #[serde(rename = "PLUGIN_RELEASE_ARCHIVE_SIGNING")]
    Release,
    #[serde(rename = "EVAL_PLUGIN_RELEASE_ARCHIVE_SIGNING")]
    Evaluation,
    #[serde(other)]
    Unknown,
}

#[derive(Deserialize)]
struct Entry {
    key_id: String,
    purpose: Purpose,
    algorithm: String,
    public_key_spki_der_base64: String,
}

impl Directory {
    fn read(bytes: &[u8], audience: Audience) -> Result<Self, Failure> {
        let invalid = Failure::InvalidSigningKeysResponse;
        let publication: Publication = serde_json::from_slice(bytes).map_err(|_| invalid)?;
        if !(1..=64).contains(&(publication.keys.len() + publication.eval_keys.len())) {
            return Err(invalid);
        }
        let expires = Instant::now()
            .checked_add(Duration::from_secs(publication.cache_ttl_seconds))
            .ok_or(invalid)?;
        let mut keys = BTreeMap::new();
        for (collection, entries) in [
            (Audience::Public, publication.keys),
            (Audience::Account, publication.eval_keys),
        ] {
            for entry in entries {
                if !valid_key_id(&entry.key_id)
                    || !(1..=16 * 1024).contains(&entry.public_key_spki_der_base64.len())
                    || keys.contains_key(&entry.key_id)
                {
                    return Err(invalid);
                }
                // An unrelated key with a different algorithm or purpose does
                // not invalidate a usable key elsewhere in the same response.
                let (kind, parsed) = match (&entry.purpose, collection, audience) {
                    (Purpose::Release, Audience::Public, _) => ("release", entry.parse()),
                    (Purpose::Evaluation, Audience::Account, Audience::Account) => {
                        ("eval", entry.parse())
                    }
                    (Purpose::Release, Audience::Account, _) => {
                        ("release", Err(Failure::UnsupportedKeyPurpose))
                    }
                    (Purpose::Evaluation, Audience::Public, _)
                    | (Purpose::Evaluation, Audience::Account, Audience::Public) => {
                        ("eval", Err(Failure::UnsupportedKeyPurpose))
                    }
                    (Purpose::Unknown, _, _) => ("unknown", Err(Failure::UnsupportedKeyPurpose)),
                };
                keys.insert(entry.key_id, Arc::new(Key { kind, parsed }));
            }
        }
        Ok(Self { keys, expires })
    }
}

impl Entry {
    fn parse(&self) -> Result<ParsedPublicKey, Failure> {
        if self.algorithm != ALGORITHM {
            return Err(Failure::UnsupportedKeyAlgorithm);
        }
        let der = STANDARD
            .decode(&self.public_key_spki_der_base64)
            .map_err(|_| Failure::InvalidPublicKey)?;
        let key = ParsedPublicKey::new(&RSA_PKCS1_2048_8192_SHA256, &der)
            .map_err(|_| Failure::InvalidPublicKey)?;
        // The crypto API also accepts a bare PKCS#1 key. The registry wire
        // format explicitly requires DER SubjectPublicKeyInfo.
        let spki: PublicKeyX509Der<'_> = key.as_der().map_err(|_| Failure::InvalidPublicKey)?;
        if spki.as_ref() != der {
            return Err(Failure::InvalidPublicKey);
        }
        Ok(key)
    }
}

#[cfg(test)]
#[path = "archive_signing_keys_tests.rs"]
mod tests;
