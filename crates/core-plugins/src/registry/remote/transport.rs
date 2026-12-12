use std::num::NonZeroUsize;
use std::sync::Arc;

use ash_http_client::HttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::UreqHttpClient;
use async_trait::async_trait;
use tough::Transport;
use tough::TransportError;
use tough::TransportErrorKind;
use tough::TransportStream;
use url::Url;

use crate::ExtensionsClientError;
use crate::registry::archive::MAX_ARCHIVE_BYTES;

/// Routes online TUF metadata and target reads through the shared verified HTTP client.
#[derive(Clone)]
pub(super) struct HttpsTransport {
    http: Arc<UreqHttpClient>,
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
            200 => Ok(Box::pin(futures::stream::once(std::future::ready(Ok(
                bytes::Bytes::from_owner(response),
            ))))),
            403 | 404 | 410 => Err(TransportError::new(TransportErrorKind::FileNotFound, url)),
            _ => Err(TransportError::new(TransportErrorKind::Other, url)),
        }
    }
}

/// TUF resolves hash-prefixed filenames when consistent snapshots are enabled.
/// Read metadata and revocations from the verified cache, and only artwork from the origin.
#[derive(Clone, Debug)]
pub(super) struct IconTransport {
    pub cached_targets: Url,
    pub origin: Url,
    pub tls: Option<ash_http_client::CertificateBundle>,
}

#[async_trait]
impl Transport for IconTransport {
    async fn fetch(&self, url: Url) -> Result<TransportStream, TransportError> {
        let Some(relative) = url
            .as_str()
            .strip_prefix(self.cached_targets.as_str())
            .filter(|name| name.starts_with("packages/") && name.ends_with("icon.svg"))
        else {
            return tough::FilesystemTransport.fetch(url).await;
        };
        let target = self.origin.join(relative).map_err(|error| {
            TransportError::new_with_cause(TransportErrorKind::Other, &url, error)
        })?;
        if target.scheme() == "file" {
            return tough::FilesystemTransport.fetch(target).await;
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

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
