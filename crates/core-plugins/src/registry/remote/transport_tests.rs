use super::*;
use ash_http_client::CertificateBundle;
use ash_http_client::ProxyPolicy;
use ash_http_client::RedirectPolicy;
use ash_http_client::TlsPolicy;
use std::num::NonZeroU8;
use tough::IntoVec;

fn transport() -> HttpsTransport {
    HttpsTransport::new(
        HttpClientConfig::default()
            .with_proxy_policy(ProxyPolicy::Direct)
            .with_tls_policy(TlsPolicy::CustomOnly(
                CertificateBundle::from_der(vec![http_test_support::CA_DER.to_vec()]).unwrap(),
            )),
    )
    .unwrap()
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn system_roots_transport_rejects_non_https_urls() {
    let transport =
        HttpsTransport::new(HttpClientConfig::default().with_proxy_policy(ProxyPolicy::Direct))
            .unwrap();
    for url in ["http://127.0.0.1/package.zip", "file:///package.zip"] {
        let error = runtime()
            .block_on(transport.fetch(Url::parse(url).unwrap()))
            .err()
            .unwrap();
        assert_eq!(error.kind(), TransportErrorKind::UnsupportedUrlScheme);
    }
}

#[test]
fn configured_tls_roots_download_https_and_preserve_not_found() {
    let server = http_test_support::Server::reply(
        b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\npack".to_vec(),
    );
    let bytes = runtime().block_on(async {
        transport()
            .fetch(Url::parse(&format!("{}/package.zip", server.url())).unwrap())
            .await
            .unwrap()
            .into_vec()
            .await
            .unwrap()
    });
    assert_eq!(bytes, b"pack");
    let request = server.request();
    assert_eq!(request.line, "GET /package.zip HTTP/1.1");
    assert!(!request.has_header("authorization"));
    assert!(!request.has_header("cookie"));
    for status in [403, 404, 410] {
        let server = http_test_support::Server::reply(
            format!("HTTP/1.1 {status} Missing\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .into_bytes(),
        );
        let error = runtime()
            .block_on(transport().fetch(Url::parse(&server.url()).unwrap()))
            .err()
            .unwrap();
        assert_eq!(error.kind(), TransportErrorKind::FileNotFound);
        assert_eq!(server.request().line, "GET / HTTP/1.1");
    }
}

#[test]
fn configured_tls_roots_reject_http_and_redirects() {
    let error = runtime()
        .block_on(transport().fetch(Url::parse("http://127.0.0.1/package.zip").unwrap()))
        .err()
        .unwrap();
    assert_eq!(error.kind(), TransportErrorKind::UnsupportedUrlScheme);
    let server = http_test_support::Server::reply(
        b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/package.zip\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec(),
    );
    assert!(
        runtime()
            .block_on(transport().fetch(Url::parse(&server.url()).unwrap()))
            .is_err()
    );
    server.request();
    server.assert_no_more_requests();
}

#[test]
fn tuf_rejects_redirects_even_when_the_http_client_allows_them() {
    let transport = HttpsTransport::new(
        HttpClientConfig::default()
            .with_proxy_policy(ProxyPolicy::Direct)
            .with_tls_policy(TlsPolicy::CustomOnly(
                CertificateBundle::from_der(vec![http_test_support::CA_DER.to_vec()]).unwrap(),
            ))
            .with_redirect_policy(RedirectPolicy::Follow {
                max_hops: NonZeroU8::new(2).unwrap(),
            }),
    )
    .unwrap();
    for status in [301, 302, 303, 307, 308] {
        let server = http_test_support::Server::reply(
            format!(
                "HTTP/1.1 {status} Redirect\r\nLocation: /redirected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            )
            .into_bytes(),
        );
        let error = runtime()
            .block_on(transport.fetch(Url::parse(&server.url()).unwrap()))
            .err()
            .unwrap();
        assert_eq!(error.kind(), TransportErrorKind::Other);
        let request = server.request();
        assert_eq!(request.line, "GET / HTTP/1.1");
        assert!(!request.has_header("authorization"));
        assert!(!request.has_header("cookie"));
        server.assert_no_more_requests();
    }
}

#[test]
fn persisting_a_repository_reuses_metadata_from_that_load_only() {
    let server = http_test_support::Server::reply(
        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".to_vec(),
    );
    let url = Url::parse(&format!("{}/timestamp.json", server.url())).unwrap();
    let loader = transport();
    runtime().block_on(async {
        for source in [loader.clone(), loader, transport()] {
            let bytes = source
                .fetch(url.clone())
                .await
                .unwrap()
                .into_vec()
                .await
                .unwrap();
            assert_eq!(bytes, b"{}");
        }
    });
    for _ in 0..2 {
        assert_eq!(server.request().line, "GET /timestamp.json HTTP/1.1");
    }
    server.assert_no_more_requests();
}

#[test]
fn icon_transport_fetches_only_artwork_from_the_pinned_origin() {
    let cache = tempfile::TempDir::new().unwrap();
    let cached_targets = Url::from_directory_path(cache.path()).unwrap();
    std::fs::write(cache.path().join("revocations.json"), b"local").unwrap();
    let server = http_test_support::Server::reply(
        b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nicon".to_vec(),
    );
    let transport = IconTransport {
        cache: LocalTransport {
            metadata: cached_targets.join("metadata/").unwrap(),
            targets: cached_targets.clone(),
        },
        origin: Url::parse(&format!("{}/dist/targets/", server.url())).unwrap(),
        tls: Some(CertificateBundle::from_der(vec![http_test_support::CA_DER.to_vec()]).unwrap()),
    };
    let read = |name: &str| {
        runtime().block_on(async {
            transport
                .fetch(cached_targets.join(name).unwrap())
                .await
                .unwrap()
                .into_vec()
                .await
                .unwrap()
        })
    };
    assert_eq!(read("revocations.json"), b"local");
    assert_eq!(read("packages/example/review/1.0.0/icon.svg"), b"icon");
    assert_eq!(
        server.request().line,
        "GET /dist/targets/packages/example/review/1.0.0/icon.svg HTTP/1.1"
    );
    server.assert_no_more_requests();
}

#[test]
fn cached_metadata_preserves_encoded_role_names_under_native_paths() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("Application Support #1 %20 扩展");
    std::fs::create_dir(&path).unwrap();
    std::fs::write(path.join("publishers%2Fash.json"), b"role").unwrap();
    let base = Url::from_directory_path(path).unwrap();
    let url = base.join("publishers%2Fash.json").unwrap();
    let bytes = runtime().block_on(async {
        LocalTransport {
            metadata: base.clone(),
            targets: base.join("targets/").unwrap(),
        }
        .fetch(url)
        .await
        .unwrap()
        .into_vec()
        .await
        .unwrap()
    });
    assert_eq!(bytes, b"role");
}
