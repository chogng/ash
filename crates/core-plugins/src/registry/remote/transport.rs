use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::Mutex;

use ash_http_client::BlockingHttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::UreqHttpClient;
use async_trait::async_trait;
use bytes::Bytes;
use futures::TryStreamExt;
use tokio_util::io::ReaderStream;
use tough::Transport;
use tough::TransportError;
use tough::TransportErrorKind;
use tough::TransportStream;
use url::Url;

use crate::ExtensionsClientError;
use ash_plugin_materialization::MAX_ARCHIVE_BYTES;

/// Routes online TUF metadata and target reads through the shared verified HTTP client.
#[derive(Clone)]
pub(super) struct HttpsTransport {
    http: Arc<UreqHttpClient>,
    // tough fetches metadata again when persisting a loaded repository. Each
    // loader gets its own transport, so even a manual refresh starts empty.
    metadata: Arc<Mutex<HashMap<Url, Bytes>>>,
}

impl std::fmt::Debug for HttpsTransport {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HttpsTransport")
            .finish_non_exhaustive()
    }
}

impl HttpsTransport {
    pub(super) fn new(config: HttpClientConfig) -> Result<Self, ExtensionsClientError> {
        Self::bounded(config, MAX_ARCHIVE_BYTES as usize)
    }

    fn bounded(config: HttpClientConfig, bytes: usize) -> Result<Self, ExtensionsClientError> {
        let limit = ResponseBodyLimit::new(NonZeroUsize::new(bytes).unwrap())
            .map_err(|_| ExtensionsClientError::unavailable())?;
        let http =
            UreqHttpClient::with_config(config.with_response_body_limit(limit)).map_err(|_| {
                ExtensionsClientError::invalid_request("Extensions TLS roots are invalid")
            })?;
        Ok(Self {
            http: Arc::new(http),
            metadata: Default::default(),
        })
    }
}

#[async_trait]
impl Transport for HttpsTransport {
    async fn fetch(&self, url: Url) -> Result<TransportStream, TransportError> {
        if url.scheme() != "https" {
            return Err(TransportError::new(
                TransportErrorKind::UnsupportedUrlScheme,
                url,
            ));
        }
        if let Ok(metadata) = self.metadata.lock()
            && let Some(bytes) = metadata.get(&url)
        {
            return Ok(byte_stream(bytes.clone()));
        }
        let http = self.http.clone();
        let request_url = url.clone();
        let response = tokio::task::spawn_blocking(move || {
            // The configured TUF endpoints must not redirect outside this HTTPS boundary.
            let request = HttpRequest::new(HttpMethod::Get, request_url.as_str(), vec![], vec![])?
                .without_redirects();
            http.execute(&request)
        })
        .await
        .map_err(|error| TransportError::new_with_cause(TransportErrorKind::Other, &url, error))?
        .map_err(|error| TransportError::new_with_cause(TransportErrorKind::Other, &url, error))?;
        match response.status() {
            200 => {
                let bytes = Bytes::from_owner(response);
                if url.path().ends_with(".json")
                    && let Ok(mut metadata) = self.metadata.lock()
                    && metadata.len() < 32
                    && metadata.values().map(Bytes::len).sum::<usize>() + bytes.len()
                        <= 8 * 1024 * 1024
                {
                    metadata.insert(url, bytes.clone());
                }
                Ok(byte_stream(bytes))
            }
            403 | 404 | 410 => Err(TransportError::new(TransportErrorKind::FileNotFound, url)),
            _ => Err(TransportError::new(TransportErrorKind::Other, url)),
        }
    }
}

/// Decode only the configured directory. TUF stores delegated role names such as
/// publishers%2Fash.json literally, while native profile paths may contain spaces.
#[derive(Clone, Debug)]
pub(super) struct LocalTransport {
    pub metadata: Url,
    pub targets: Url,
}

#[async_trait]
impl Transport for LocalTransport {
    async fn fetch(&self, url: Url) -> Result<TransportStream, TransportError> {
        let base = if url.as_str().starts_with(self.metadata.as_str()) {
            &self.metadata
        } else {
            &self.targets
        };
        fetch_local(base, url).await
    }
}

async fn fetch_local(base: &Url, url: Url) -> Result<TransportStream, TransportError> {
    let invalid = || TransportError::new(TransportErrorKind::UnsupportedUrlScheme, &url);
    let relative = url
        .as_str()
        .strip_prefix(base.as_str())
        .ok_or_else(invalid)?;
    let mut path = base.to_file_path().map_err(|_| invalid())?;
    for part in relative.split('/') {
        if matches!(part, "" | "." | "..") || part.contains([':', '\\']) {
            return Err(invalid());
        }
        path.push(part);
    }
    let map_error = move |error: std::io::Error| {
        let kind = if error.kind() == std::io::ErrorKind::NotFound {
            TransportErrorKind::FileNotFound
        } else {
            TransportErrorKind::Other
        };
        TransportError::new_with_cause(kind, &url, error)
    };
    let file = tokio::fs::File::open(path).await.map_err(&map_error)?;
    Ok(Box::pin(ReaderStream::new(file).map_err(map_error)))
}

/// TUF resolves hash-prefixed filenames when consistent snapshots are enabled.
/// Read metadata and revocations from the verified cache, and only artwork from the origin.
#[derive(Clone, Debug)]
pub(super) struct IconTransport {
    pub cache: LocalTransport,
    pub origin: Url,
    pub tls: Option<ash_http_client::CertificateBundle>,
}

#[async_trait]
impl Transport for IconTransport {
    async fn fetch(&self, url: Url) -> Result<TransportStream, TransportError> {
        let Some(relative) = url
            .as_str()
            .strip_prefix(self.cache.targets.as_str())
            .filter(|name| name.starts_with("packages/") && name.ends_with("icon.svg"))
        else {
            return self.cache.fetch(url).await;
        };
        let target = self.origin.join(relative).map_err(|error| {
            TransportError::new_with_cause(TransportErrorKind::Other, &url, error)
        })?;
        if target.scheme() == "file" {
            return fetch_local(&self.origin, target).await;
        }
        let mut config = HttpClientConfig::default();
        if let Some(bundle) = &self.tls {
            config = config.with_tls_policy(ash_http_client::TlsPolicy::CustomOnly(bundle.clone()));
        }
        let http = HttpsTransport::bounded(config, super::MAX_ICON_BYTES).map_err(|error| {
            TransportError::new_with_cause(TransportErrorKind::Other, &url, error)
        })?;
        http.fetch(target).await
    }
}

fn byte_stream(bytes: Bytes) -> TransportStream {
    Box::pin(futures::stream::once(std::future::ready(Ok(bytes))))
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
