//! Each owner shares one bounded set of key lists and in-flight requests.
//! Authentication is resolved before every lookup, including cache hits.

use crate::ArchiveVerificationFailure;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpClientError;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::UreqHttpClient;
use aws_lc_rs::digest::Context;
use aws_lc_rs::digest::SHA256;
use serde::Deserialize;
use std::collections::HashMap;
use std::collections::VecDeque;
use std::fmt;
use std::future::Future;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::Semaphore;
use url::Url;

const MARKETPLACE_ARCHIVE_PURPOSE: &str = "PLUGIN_RELEASE_ARCHIVE_SIGNING";
const EVAL_ARCHIVE_PURPOSE: &str = "EVAL_PLUGIN_RELEASE_ARCHIVE_SIGNING";
const MAX_CACHED_SCOPES: usize = 8;
const MAX_SIGNING_KEYS: usize = 64;
const MAX_SIGNING_KEYS_RESPONSE_BYTES: usize = 128 * 1024;
const MAX_PUBLIC_KEY_BASE64_BYTES: usize = 16 * 1024;

/// The owner chooses access independently of the archive or its catalog scope.
pub enum SigningKeyAccess {
    /// Public Extensions sources may publish release keys only.
    Public,
    /// All identity headers for this request, including provider-specific proofs.
    Authenticated(Vec<HttpHeader>),
}

type SigningKeyCacheScope = (String, aws_lc_rs::digest::Digest);

/// Keeps signing keys within one source's proxy, client identity and TLS policy.
#[derive(Default)]
pub struct SigningKeyCache {
    config: HttpClientConfig,
    scopes: Mutex<VecDeque<(SigningKeyCacheScope, Arc<ScopedSigningKeyCache>)>>,
}

impl fmt::Debug for SigningKeyCache {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("SigningKeyCache")
            .finish_non_exhaustive()
    }
}

impl SigningKeyCache {
    pub fn new(config: HttpClientConfig) -> Self {
        Self {
            config,
            ..Self::default()
        }
    }

    fn scope(&self, request: &HttpRequest) -> Arc<ScopedSigningKeyCache> {
        let headers = request.headers();
        if !headers.is_empty()
            && !headers.iter().any(|h| {
                h.name().eq_ignore_ascii_case("authorization") && !h.value().trim().is_empty()
            })
        {
            // Custom authentication schemes must be authorized again by the service.
            return Arc::default();
        }
        // Validation rules for HttpRequest exclude delimiters from names and newlines
        // from values. Preserve the order of repeated headers when hashing.
        let mut fields: Vec<_> = headers
            .iter()
            .map(|h| (h.name().to_ascii_lowercase(), h.value()))
            .collect();
        fields.sort_by(|a, b| a.0.cmp(&b.0));
        let mut digest = Context::new(&SHA256);
        for (name, value) in fields {
            digest.update(name.as_bytes());
            digest.update(b":");
            digest.update(value.as_bytes());
            digest.update(b"\n");
        }
        let fingerprint = digest.finish();
        let mut scopes = self
            .scopes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = scopes
            .iter()
            .position(|((url, hash), _)| {
                url == request.url() && hash.as_ref() == fingerprint.as_ref()
            })
            .and_then(|position| scopes.remove(position))
            .unwrap_or_else(|| ((request.url().to_owned(), fingerprint), Arc::default()));
        let scope = Arc::clone(&entry.1);
        scopes.push_front(entry);
        scopes.truncate(MAX_CACHED_SCOPES);
        scope
    }

    pub(super) async fn key<Fut>(
        &self,
        service_base_url: &Url,
        key_id: &str,
        key_request: impl FnOnce(Url) -> Fut,
    ) -> Result<SigningKey, ArchiveVerificationFailure>
    where
        Fut: Future<Output = Result<SigningKeyAccess, ArchiveVerificationFailure>>,
    {
        if service_base_url.scheme() != "https"
            || !service_base_url.username().is_empty()
            || service_base_url.password().is_some()
            || service_base_url.query().is_some()
            || service_base_url.fragment().is_some()
        {
            return Err(ArchiveVerificationFailure::SigningKeysUnavailable);
        }
        let mut url = service_base_url.clone();
        url.path_segments_mut()
            .map_err(|_| ArchiveVerificationFailure::SigningKeysUnavailable)?
            .pop_if_empty()
            .extend(["ps", "plugins", "signing-keys"]);
        let headers = match key_request(url.clone()).await? {
            SigningKeyAccess::Public => Vec::new(),
            SigningKeyAccess::Authenticated(headers) => {
                if headers.iter().all(|h| h.value().trim().is_empty()) {
                    return Err(ArchiveVerificationFailure::AuthenticationRequired);
                }
                headers
            }
        };
        let request = HttpRequest::new(HttpMethod::Get, url.as_str(), headers, vec![])
            .map_err(|_| ArchiveVerificationFailure::AuthenticationRequired)?
            .without_redirects();
        self.scope(&request)
            .key(&self.config, request, key_id)
            .await
    }
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
pub(crate) struct SigningKey {
    key_id: String,
    purpose: String,
    pub(crate) algorithm: String,
    pub(crate) public_key_spki_der_base64: String,
}

impl SigningKey {
    pub(crate) fn archive_kind(&self) -> &'static str {
        match self.purpose.as_str() {
            MARKETPLACE_ARCHIVE_PURPOSE => "release",
            EVAL_ARCHIVE_PURPOSE => "eval",
            _ => "unknown",
        }
    }
}

impl fmt::Debug for SigningKey {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("SigningKey { material: redacted }")
    }
}

#[derive(Deserialize)]
struct SigningKeysResponse {
    keys: Vec<SigningKey>,
    #[serde(default)]
    eval_keys: Vec<SigningKey>,
    cache_ttl_seconds: u64,
}

struct CachedSigningKeys {
    keys: HashMap<String, Result<SigningKey, ArchiveVerificationFailure>>,
    expires_at: Instant,
}

impl CachedSigningKeys {
    fn fresh_key(&self, key_id: &str) -> Option<&Result<SigningKey, ArchiveVerificationFailure>> {
        if self.expires_at <= Instant::now() {
            return None;
        }
        self.keys.get(key_id)
    }

    fn key(&self, key_id: &str) -> Result<SigningKey, ArchiveVerificationFailure> {
        self.keys
            .get(key_id)
            .cloned()
            .unwrap_or(Err(ArchiveVerificationFailure::UnknownSigningKey))
    }
}

struct ScopedSigningKeyCache {
    state: Mutex<SigningKeyCacheState>,
    refresh: Semaphore,
}

#[derive(Default)]
struct SigningKeyCacheState {
    completed_fetches: u64,
    last_fetch: Option<Result<CachedSigningKeys, ArchiveVerificationFailure>>,
}

impl Default for ScopedSigningKeyCache {
    fn default() -> Self {
        Self {
            state: Mutex::default(),
            refresh: Semaphore::new(/*permits*/ 1),
        }
    }
}

impl ScopedSigningKeyCache {
    fn lock_state(&self) -> MutexGuard<'_, SigningKeyCacheState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    async fn key(
        &self,
        config: &HttpClientConfig,
        request: HttpRequest,
        key_id: &str,
    ) -> Result<SigningKey, ArchiveVerificationFailure> {
        let observed_fetches = {
            let state = self.lock_state();
            if let Some(Ok(keys)) = &state.last_fetch
                && let Some(key) = keys.fresh_key(key_id)
            {
                return key.clone();
            }
            state.completed_fetches
        };

        // Keep refreshes ordered without locking the cached data during the request.
        // Dropping the permit lets a waiter retry after a cancelled refresh.
        let _permit = self
            .refresh
            .acquire()
            .await
            .map_err(|_| ArchiveVerificationFailure::SigningKeysUnavailable)?;
        {
            let mut state = self.lock_state();
            // Lookups that overlapped a completed refresh share its result, even
            // if the response has already expired or the key is absent.
            if state.completed_fetches != observed_fetches
                && let Some(result) = &state.last_fetch
            {
                return result.as_ref().map_err(Clone::clone)?.key(key_id);
            }
            // A failed refresh can mean that this caller has lost access to the published keys.
            state.last_fetch = None;
        }
        let result = fetch_signing_keys(config, request).await;
        let key = result
            .as_ref()
            .map_err(Clone::clone)
            .and_then(|keys| keys.key(key_id));
        let mut state = self.lock_state();
        state.last_fetch = Some(result);
        state.completed_fetches = state.completed_fetches.wrapping_add(1);
        key
    }
}

async fn fetch_signing_keys(
    config: &HttpClientConfig,
    request: HttpRequest,
) -> Result<CachedSigningKeys, ArchiveVerificationFailure> {
    let started = Instant::now();
    let config = config.clone();
    let result = tokio::task::spawn_blocking(move || {
        let limit =
            ResponseBodyLimit::new(NonZeroUsize::new(MAX_SIGNING_KEYS_RESPONSE_BYTES).unwrap())
                .map_err(|_| ArchiveVerificationFailure::SigningKeysUnavailable)?;
        let client = UreqHttpClient::with_config(config.with_response_body_limit(limit))
            .map_err(|_| ArchiveVerificationFailure::SigningKeysUnavailable)?;
        let response = client.execute(&request).map_err(|error| match error {
            HttpClientError::ResponseTooLarge => {
                ArchiveVerificationFailure::InvalidSigningKeysResponse
            }
            HttpClientError::InvalidRequest(_)
            | HttpClientError::InvalidConfiguration(_)
            | HttpClientError::Transport(_)
            | HttpClientError::Connection(_)
            | HttpClientError::RedirectLimitExceeded => {
                ArchiveVerificationFailure::SigningKeysUnavailable
            }
        })?;
        if !response.is_success() {
            return Err(ArchiveVerificationFailure::SigningKeysUnavailable);
        }
        parse_signing_keys(response.body(), request.headers())
    })
    .await
    .unwrap_or(Err(ArchiveVerificationFailure::SigningKeysUnavailable));
    let outcome = match &result {
        Ok(_) => "success",
        Err(failure) => failure.as_str(),
    };
    tracing::event!(
        name: "ash.plugins.archive_signing_keys.fetch",
        tracing::Level::INFO,
        outcome,
        duration_ms = started.elapsed().as_millis() as u64,
    );
    result
}

fn parse_signing_keys(
    body: &[u8],
    headers: &[HttpHeader],
) -> Result<CachedSigningKeys, ArchiveVerificationFailure> {
    let response: SigningKeysResponse = serde_json::from_slice(body)
        .map_err(|_| ArchiveVerificationFailure::InvalidSigningKeysResponse)?;
    let key_count = response.keys.len() + response.eval_keys.len();
    if key_count == 0 || key_count > MAX_SIGNING_KEYS {
        return Err(ArchiveVerificationFailure::InvalidSigningKeysResponse);
    }
    let mut keys = HashMap::with_capacity(key_count);
    // Eval keys require an authorized, separately scoped list. A misplaced
    // key cannot confer its purpose on the rest of the list.
    for (list, expected_purpose) in [
        (response.keys, Some(MARKETPLACE_ARCHIVE_PURPOSE)),
        (
            response.eval_keys,
            (!headers.is_empty()).then_some(EVAL_ARCHIVE_PURPOSE),
        ),
    ] {
        for key in list {
            if key.key_id.is_empty()
                || key.public_key_spki_der_base64.len() > MAX_PUBLIC_KEY_BASE64_BYTES
                || keys.contains_key(&key.key_id)
            {
                return Err(ArchiveVerificationFailure::InvalidSigningKeysResponse);
            }
            keys.insert(
                key.key_id.clone(),
                (Some(key.purpose.as_str()) == expected_purpose)
                    .then_some(key)
                    .ok_or(ArchiveVerificationFailure::UnsupportedKeyPurpose),
            );
        }
    }
    let now = Instant::now();
    let expires_at = now
        .checked_add(Duration::from_secs(response.cache_ttl_seconds))
        .unwrap_or(now);
    Ok(CachedSigningKeys { keys, expires_at })
}

#[cfg(test)]
#[path = "archive_signing_keys_tests.rs"]
mod tests;
