//! A single reviewed GET path for pages, search providers and image previews.
use std::num::NonZeroUsize;
use std::time::Duration;

use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_http_client::HttpBodySink;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpClientError;
use ash_http_client::HttpConnectionFailure;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use ash_http_client::NetworkTargetPolicy;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::ProxyPolicy;
use ash_http_client::ReqwestHttpClient;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::Timeout;
use ash_http_client::TransportTimeouts;
use ash_protocol::ToolCall;
use ash_web_search_extension::read;
use ash_web_search_extension::read::Snapshot;
use core_api::CoreError;
use url::Url;

use super::Document;
use super::Reader;
use super::dns;
use super::pdf::Pdf;
use super::policy;

const MAX_PDF_BYTES: usize = 32 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const PAGE_TYPES: &str = "text/html,application/xhtml+xml,application/pdf,text/plain,text/markdown";

pub(super) fn public_client(policy: OutboundNetworkPolicy) -> ReqwestHttpClient {
    let timeout = Timeout::After(Duration::from_secs(15));
    let config = HttpClientConfig::new()
        .with_proxy_policy(ProxyPolicy::Direct)
        .with_network_target_policy(NetworkTargetPolicy::PublicInternetOnly)
        .with_timeouts(TransportTimeouts::new(
            timeout,
            timeout,
            Timeout::Disabled,
            timeout,
        ))
        .with_streaming_response_body_limit(
            ResponseBodyLimit::new(NonZeroUsize::new(MAX_PDF_BYTES).unwrap()).unwrap(),
        )
        .with_response_body_limit(
            ResponseBodyLimit::new(NonZeroUsize::new(read::MAX_PAGE_BYTES).unwrap()).unwrap(),
        );
    let network = OutboundNetworkSnapshot::with_policy(config, policy)
        .expect("valid public page transport settings");
    ReqwestHttpClient::with_network(network).expect("valid web reader client")
}

#[derive(Default)]
struct PageBody(Vec<u8>);

fn is_pdf(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(1024)]
        .trim_ascii_start()
        .starts_with(b"%PDF-")
}

impl HttpBodySink for PageBody {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), HttpClientError> {
        let length = self.0.len().saturating_add(chunk.len());
        if length > MAX_PDF_BYTES {
            return Err(HttpClientError::ResponseTooLarge);
        }
        self.0.extend_from_slice(chunk);
        if length > read::MAX_PAGE_BYTES && !is_pdf(&self.0) {
            return Err(HttpClientError::ResponseTooLarge);
        }
        Ok(())
    }
}

pub(super) enum Resource<'a> {
    Page,
    Data(&'a str),
}

async fn send(
    client: &dyn HttpClient,
    request: &HttpRequest,
    cancel: &CancellationToken,
    body: &mut Option<PageBody>,
) -> Result<HttpResponse, HttpClientError> {
    // Reuse the same reviewed client, including any address pinning. Only
    // a page GET that failed to connect before delivering bytes is replayable.
    // Search quotas, HTTP statuses and interrupted responses stay untouched.
    let mut retried = false;
    loop {
        let result = client
            .send_async(
                request,
                cancel,
                body.as_mut().map(|b| b as &mut (dyn HttpBodySink + Send)),
            )
            .await;
        if retried
            || !matches!(
                result,
                Err(HttpClientError::Connection(HttpConnectionFailure::Connect))
            )
            || !body.as_ref().is_some_and(|b| b.0.is_empty())
        {
            return result;
        }
        retried = true;
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return result,
            _ = tokio::time::sleep(Duration::from_millis(300)) => {}
        }
    }
}

impl Reader {
    /// Redirects are disabled. Only a page read can request a separately reviewed hop.
    pub(super) async fn request(
        &self,
        call: &ToolCall,
        url: &Url,
        resource: Resource<'_>,
        interactions: &dyn ToolInteractionService,
        cancel: &CancellationToken,
    ) -> Result<HttpResponse, CoreError> {
        cancel
            .check()
            .map_err(|s| CoreError::Cancelled(s.to_string()))?;
        let accept = match resource {
            Resource::Page => PAGE_TYPES,
            Resource::Data(types) => types,
        };
        let request = HttpRequest::new(
            HttpMethod::Get,
            url.as_str(),
            vec![
                HttpHeader::new("accept", accept),
                HttpHeader::new("accept-encoding", "identity"),
                HttpHeader::new("user-agent", "Ash-Web/1.0 (https://github.com/chogng/ash)"),
            ],
            Vec::new(),
        )
        .map_err(|e| CoreError::Execution(e.to_string()))?
        .without_redirects();
        let mut body = matches!(resource, Resource::Page).then(PageBody::default);
        let response = match send(self.client.as_ref(), &request, cancel, &mut body).await {
            Err(HttpClientError::Connection(HttpConnectionFailure::SyntheticDns)) => {
                let pinned =
                    dns::resolve(self.client.as_ref(), call, url, interactions, cancel).await?;
                send(pinned.as_ref(), &request, cancel, &mut body).await
            }
            result => result,
        };
        cancel
            .check()
            .map_err(|s| CoreError::Cancelled(s.to_string()))?;
        let response = response.map_err(|error| match error {
            HttpClientError::ResponseTooLarge if matches!(resource, Resource::Page) => {
                CoreError::Execution(
                    "Page too large. The limit is 32 MiB for PDFs and 2 MiB for other pages."
                        .into(),
                )
            }
            _ => CoreError::Execution(error.to_string()),
        })?;
        if response.is_success() {
            if let Some(body) = body
                && !body.0.is_empty()
            {
                return Ok(HttpResponse::new(
                    response.status(),
                    response.headers().to_vec(),
                    body.0,
                ));
            }
            return Ok(response);
        }
        if matches!(resource, Resource::Page)
            && matches!(response.status(), 301 | 302 | 303 | 307 | 308)
        {
            return Ok(response);
        }
        let retry = response
            .retry_after()
            .map(|d| format!(" Retry after {} seconds.", d.as_secs() + 1))
            .unwrap_or_default();
        Err(CoreError::Execution(format!(
            "{} returned HTTP {}.{retry}",
            url.host_str().unwrap_or("Server"),
            response.status()
        )))
    }

    pub(super) async fn fetch(
        &self,
        call: &ToolCall,
        mut url: Url,
        interactions: &dyn ToolInteractionService,
        cancel: &CancellationToken,
    ) -> Result<Document, CoreError> {
        for hop in 0..=MAX_REDIRECTS {
            let response = self
                .request(call, &url, Resource::Page, interactions, cancel)
                .await?;
            if response.is_success() {
                return crate::host_runtime::blocking(|| {
                    if is_pdf(response.body()) {
                        Pdf::open(self.pdf.clone(), url, response.body(), cancel)
                            .map(|pdf| Document::Pdf(Box::new(pdf)))
                    } else if response.headers().iter().any(|h| {
                        h.name().eq_ignore_ascii_case("content-type")
                            && h.value()
                                .split(';')
                                .next()
                                .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/pdf"))
                    }) {
                        Err(CoreError::Execution(
                            "Server advertised a PDF but did not return a valid PDF header.".into(),
                        ))
                    } else {
                        Snapshot::extract(url, &response)
                            .map(Document::Web)
                            .map_err(CoreError::Execution)
                    }
                });
            }
            if hop == MAX_REDIRECTS {
                break;
            }
            let location = response
                .headers()
                .iter()
                .find(|h| h.name().eq_ignore_ascii_case("location"))
                .and_then(|h| url.join(h.value()).ok());
            let mut next = read::page_url(location).map_err(|e| CoreError::Policy(e.into()))?;
            next.set_fragment(None);
            if url.scheme() == "https" && next.scheme() != "https" {
                return Err(CoreError::Policy("Insecure page redirect blocked".into()));
            }
            let review = policy::review(call, Some(&next));
            if !policy::approved(interactions.approve_network_async(&review, cancel).await?) {
                return Err(CoreError::Policy("Page redirect denied".into()));
            }
            url = next;
        }
        Err(CoreError::Execution("Page redirect limit reached".into()))
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod tests;
