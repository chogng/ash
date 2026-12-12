use crate::ArchiveVerificationFailure;
use crate::SigningKeyAccess;
use crate::SigningKeyCache;
use ash_http_client::CertificateBundle;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpHeader;
use ash_http_client::ProxyPolicy;
use ash_http_client::TlsPolicy;
use http_test_support::Server;
use serde_json::Value;
use std::future::Ready;
use std::future::ready;
use url::Url;

pub(super) fn fixture() -> Value {
    serde_json::from_str(include_str!("../testdata/plugin_archive_signing_v1.json")).unwrap()
}

pub(super) fn cache() -> SigningKeyCache {
    let roots = CertificateBundle::from_der(vec![http_test_support::CA_DER.to_vec()]).unwrap();
    SigningKeyCache::new(
        HttpClientConfig::default()
            .with_proxy_policy(ProxyPolicy::Direct)
            .with_tls_policy(TlsPolicy::CustomOnly(roots)),
    )
}

pub(super) fn base_url(server: &Server) -> Url {
    Url::parse(&format!("{}/backend-api", server.url())).unwrap()
}

pub(super) fn serve_keys(keys: &Value) -> Server {
    Server::reply(http_test_support::response(200, &keys.to_string()))
}

pub(super) fn auth_headers(token: &str, account: &str) -> Vec<HttpHeader> {
    vec![
        HttpHeader::new("Authorization", format!("Bearer {token}")),
        HttpHeader::new("chatgpt-account-id", account),
    ]
}

pub(super) fn key_request(
    headers: Vec<HttpHeader>,
) -> impl FnOnce(Url) -> Ready<Result<SigningKeyAccess, ArchiveVerificationFailure>> {
    move |_| ready(Ok(SigningKeyAccess::Authenticated(headers)))
}
