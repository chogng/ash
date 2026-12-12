use crate::Failure;
use crate::PluginArchiveVerification;
use crate::RemotePluginArchiveDownload;
use crate::SigningKeyAccess;
use crate::SigningKeyCache;
use ash_http_client::CertificateBundle;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpHeader;
use ash_http_client::ProxyPolicy;
use ash_http_client::RedirectPolicy;
use ash_http_client::TlsPolicy;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use http_test_support::CA_DER;
use http_test_support::Server;
use http_test_support::response;
use serde::Deserialize;
use serde_json::Value;
use std::num::NonZeroU8;
use url::Url;

#[derive(Deserialize)]
pub(crate) struct Ink {
    pub(crate) zip: String,
    pub(crate) release: Value,
    pub(crate) directory: Value,
}

pub(crate) fn ink() -> Ink {
    serde_json::from_str(include_str!("../testdata/ink.json")).unwrap()
}

pub(crate) fn registry_cache() -> SigningKeyCache {
    let tls = TlsPolicy::CustomOnly(CertificateBundle::from_der(vec![CA_DER.to_vec()]).unwrap());
    SigningKeyCache::new(
        HttpClientConfig::new()
            .with_tls_policy(tls)
            .with_proxy_policy(ProxyPolicy::Direct)
            .with_redirect_policy(RedirectPolicy::Follow {
                max_hops: NonZeroU8::new(3).unwrap(),
            }),
    )
}

pub(crate) fn registry(server: &Server) -> Url {
    Url::parse(&format!("{}/catalog/ink", server.url())).unwrap()
}

pub(crate) fn identity(user: &str) -> SigningKeyAccess {
    SigningKeyAccess::Authenticated(vec![
        HttpHeader::new("Authorization", "Bearer ink-test"),
        HttpHeader::new("ChatGPT-Account-Id", user),
    ])
}

impl Ink {
    pub(crate) fn bytes(&self) -> Vec<u8> {
        STANDARD.decode(&self.zip).unwrap()
    }

    pub(crate) fn metadata(&self) -> RemotePluginArchiveDownload {
        serde_json::from_value(self.release.clone()).unwrap()
    }

    pub(crate) fn server(&self) -> Server {
        Server::reply(response(200, &self.directory.to_string()))
    }

    pub(crate) async fn download(
        &self,
        server: &Server,
        cache: &SigningKeyCache,
        access: SigningKeyAccess,
    ) -> Result<PluginArchiveVerification, Failure> {
        let input = self.bytes();
        let address = input.as_ptr() as usize;
        let (output, status) = self
            .metadata()
            .verify(
                input,
                "marketplace",
                &registry(server),
                cache,
                |url| async move {
                    assert_eq!(
                        url.as_str(),
                        format!("{}/catalog/ink/ps/plugins/signing-keys", server.url())
                    );
                    Ok(access)
                },
            )
            .await?;
        assert_eq!(output.as_ptr() as usize, address);
        assert_eq!(output, self.bytes());
        Ok(status)
    }
}
