//! A separately reviewed lookup for HTTPS pages behind synthetic DNS proxies.

use std::net::IpAddr;
use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ReqwestHttpClient;
use ash_protocol::ToolCall;
use core_api::CoreError;
use serde::Deserialize;
use url::Url;

use super::policy;

/// A page transport can create a fresh pool restricted to validated public addresses.
pub(super) trait PageClient: HttpClient {
    fn pin(&self, host: &str, addresses: &[IpAddr])
    -> Result<Arc<dyn HttpClient>, HttpClientError>;
}

impl PageClient for ReqwestHttpClient {
    fn pin(
        &self,
        host: &str,
        addresses: &[IpAddr],
    ) -> Result<Arc<dyn HttpClient>, HttpClientError> {
        Ok(Arc::new(self.with_public_resolution(host, addresses)?))
    }
}

fn public_name(url: &Url) -> Option<&str> {
    let name = url.domain()?.trim_end_matches('.');
    let (_, suffix) = name.rsplit_once('.')?;
    (url.scheme() == "https"
        && name.len() <= 253
        && !matches!(
            suffix,
            "localhost"
                | "local"
                | "internal"
                | "home"
                | "lan"
                | "invalid"
                | "test"
                | "example"
                | "arpa"
                | "onion"
        )
        && name.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }))
    .then_some(name)
}

pub(super) async fn resolve(
    client: &dyn PageClient,
    call: &ToolCall,
    url: &Url,
    interactions: &dyn ToolInteractionService,
    cancel: &CancellationToken,
) -> Result<Arc<dyn HttpClient>, CoreError> {
    let host = public_name(url).ok_or_else(|| CoreError::Policy("DNS returned non-public addresses. Only public HTTPS names support a separate DNS lookup.".into()))?;
    let mut endpoint = Url::parse("https://1.1.1.1/dns-query").expect("constant DNS endpoint");
    endpoint
        .query_pairs_mut()
        .append_pair("name", host)
        .append_pair("type", "A");
    let review = policy::dns_review(call, &endpoint, host);
    if !policy::approved(interactions.approve_network_async(&review, cancel).await?) {
        return Err(CoreError::Policy(
            "Public DNS lookup declined. No page was fetched.".into(),
        ));
    }
    let request = HttpRequest::new(
        HttpMethod::Get,
        endpoint.as_str(),
        vec![HttpHeader::new("accept", "application/dns-json")],
        vec![],
    )
    .map_err(|e| CoreError::Execution(e.to_string()))?
    .without_redirects();
    let response = client
        .send_async(&request, cancel, None)
        .await
        .map_err(|e| CoreError::Execution(format!("Public DNS lookup failed: {e}")))?;
    if !response.is_success() {
        return Err(CoreError::Execution(format!(
            "Public DNS returned HTTP {}",
            response.status()
        )));
    }
    let addresses = answers(host, response.body())
        .ok_or_else(|| CoreError::Execution("Public DNS returned no usable address".into()))?;
    client
        .pin(url.domain().expect("validated host"), &addresses)
        .map_err(|e| CoreError::Policy(e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Response {
    status: u16,
    #[serde(rename = "TC")]
    truncated: bool,
    question: [Question; 1],
    answer: Vec<Record>,
}

#[derive(Deserialize)]
struct Question {
    name: String,
    #[serde(rename = "type")]
    kind: u16,
}

#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: u16,
    data: String,
}

fn answers(host: &str, body: &[u8]) -> Option<Vec<IpAddr>> {
    if body.len() > 65535 {
        return None;
    }
    let response: Response = serde_json::from_slice(body).ok()?;
    let [question] = response.question;
    if response.status != 0
        || response.truncated
        || question.kind != 1
        || !question
            .name
            .trim_end_matches('.')
            .eq_ignore_ascii_case(host)
    {
        return None;
    }
    let addresses: Vec<_> = response
        .answer
        .into_iter()
        .filter(|r| r.kind == 1)
        .map(|r| r.data.parse().ok().map(IpAddr::V4))
        .collect::<Option<_>>()?;
    (!addresses.is_empty()).then_some(addresses)
}

#[cfg(test)]
#[path = "dns_tests.rs"]
mod tests;
