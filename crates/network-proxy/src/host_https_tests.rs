use super::*;
use crate::NetworkProtocol;
use crate::NetworkProxyConfig;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;
use tokio::time::timeout;

async fn with_gateway<T>(gateway: impl Future<Output = ()>, client: impl Future<Output = T>) -> T {
    let (_, result) = timeout(Duration::from_secs(5), async {
        tokio::join!(gateway, client)
    })
    .await
    .expect("local gateway handshake");
    result
}

fn host(proxy: &str) -> HostHttps {
    let mut host = HostHttps::new().unwrap();
    host.proxies = Matcher::builder()
        .https(proxy)
        .no("skip.example.org")
        .build();
    host
}

fn request() -> NetworkRequest {
    NetworkRequest::new(NetworkProtocol::HttpsConnect, "api.example.org", 443).unwrap()
}

fn policy() -> Policy {
    Policy::compile(&NetworkProxyConfig::default()).unwrap()
}

#[tokio::test]
async fn proxy_selection_honors_no_proxy_and_never_treats_private_ips_as_fake() {
    let host = host("http://127.0.0.1:8080");
    let public = ["8.8.8.8:443".parse().unwrap()];
    let fake = "198.18.0.22:443".parse().unwrap();
    let skip = NetworkRequest::new(NetworkProtocol::HttpsConnect, "skip.example.org", 443).unwrap();
    assert!(matches!(
        host.route(&request(), 1234, &public, &policy()).await,
        Ok(Route::Proxy(_))
    ));
    assert!(matches!(
        host.route(&skip, 1234, &public, &policy()).await,
        Ok(Route::Direct)
    ));
    for name in [
        "198.18.0.2",
        "localhost",
        "127.0.0.1",
        "secret.internal",
        "example.lan",
        "device.local",
        "printer",
        "name.invalid",
    ] {
        let request = NetworkRequest::new(NetworkProtocol::HttpsConnect, name, 443).unwrap();
        assert!(
            host.route(&request, 1234, &[fake], &policy())
                .await
                .is_err(),
            "{name}"
        );
    }
    for ip in [
        "127.0.0.1",
        "10.0.0.1",
        "169.254.169.254",
        "192.168.1.2",
        "::1",
        "::ffff:198.18.0.2",
        "64:ff9b::c612:2",
        "198.17.0.1",
        "198.20.0.1",
        "8.8.8.8",
    ] {
        let addr = SocketAddr::new(ip.parse().unwrap(), 443);
        if crate::is_non_public_ip(addr.ip()) {
            assert!(
                host.route(&request(), 1234, &[addr], &policy())
                    .await
                    .is_err(),
                "{ip}"
            );
        }
        assert!(
            host.route(&request(), 1234, &[fake, addr], &policy())
                .await
                .is_err(),
            "{ip}"
        );
    }
    assert_eq!(
        policy().check_addresses(&request(), 1234, &[fake]),
        Err(BlockReason::NotAllowedLocal)
    );
}

#[tokio::test]
async fn http_gateway_gets_the_approved_name_and_refusal_is_final() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = host(&format!("http://u:p@{}", listener.local_addr().unwrap()));
    let checked = ["198.18.2.123:443".parse().unwrap()];
    let request = request();
    let route = host
        .route(&request, 1234, &checked, &policy())
        .await
        .unwrap();
    let gateway = async {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut data = Vec::new();
        while !data.ends_with(b"\r\n\r\n") {
            data.push(stream.read_u8().await.unwrap());
        }
        let headers = String::from_utf8(data).unwrap();
        assert!(headers.starts_with("CONNECT api.example.org:443 HTTP/1.1\r\n"));
        assert!(headers.contains("proxy-authorization: Basic dTpw\r\n"));
        assert!(!headers.contains("198.18."));
        stream
            .write_all(b"HTTP/1.1 403 Denied\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
    };
    let result = with_gateway(gateway, route.connect(&checked)).await;
    assert!(result.is_err_and(|e| e.to_string().contains("rejected CONNECT")));
}

#[tokio::test]
async fn socks_gateway_receives_the_approved_domain() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = host(&format!("socks5h://{}", listener.local_addr().unwrap()));
    let checked = ["198.19.2.9:443".parse().unwrap()];
    let request = request();
    let route = host
        .route(&request, 1234, &checked, &policy())
        .await
        .unwrap();
    with_gateway(accept_socks(&listener), route.connect(&checked))
        .await
        .unwrap();
}

async fn accept_socks(listener: &TcpListener) {
    let (mut stream, _) = listener.accept().await.unwrap();
    let mut greeting = [0; 3];
    stream.read_exact(&mut greeting).await.unwrap();
    assert_eq!(greeting, [5, 1, 0]);
    stream.write_all(&[5, 0]).await.unwrap();
    let mut header = [0; 5];
    stream.read_exact(&mut header).await.unwrap();
    assert_eq!(header, [5, 1, 0, 3, 15]);
    let mut name = [0; 15];
    stream.read_exact(&mut name).await.unwrap();
    assert_eq!(&name, b"api.example.org");
    assert_eq!(stream.read_u16().await.unwrap(), 443);
    stream
        .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 1])
        .await
        .unwrap();
}

fn hello(host: &'static str) -> Vec<u8> {
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_root_certificates(rustls::RootCertStore::empty())
    .with_no_client_auth();
    let mut tls =
        rustls::ClientConnection::new(Arc::new(config), host.try_into().unwrap()).unwrap();
    let mut data = Vec::new();
    tls.write_tls(&mut data).unwrap();
    data
}

#[tokio::test]
async fn tls_checks_the_approved_name_before_forwarding_plugin_bytes() {
    let name = "api.example.org";
    for data in [
        hello("other.example.org"),
        hello("127.0.0.1"),
        b"GET / HTTP/1.1\r\n\r\n".to_vec(),
        hello(name)[..15].to_vec(),
    ] {
        let mut sent = Vec::new();
        assert!(
            check_client_hello(&mut data.as_slice(), &mut sent, name)
                .await
                .is_err()
        );
        assert!(sent.is_empty());
    }
    let expected = hello(name);
    let (mut writer, mut client) = tokio::io::duplex(20);
    let mut sent = Vec::new();
    with_gateway(
        async { writer.write_all(&expected).await.unwrap() },
        check_client_hello(&mut client, &mut sent, name),
    )
    .await
    .unwrap();
    assert_eq!(sent, expected);
}

#[tokio::test]
async fn socks_fails_over_before_handshake_and_stops_on_refusal() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    // The gateway only listens on IPv4 but its first address is IPv6.
    let ipv4 = listener.local_addr().unwrap();
    let ipv6 = SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, ipv4.port()));
    let backup = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let host = host("socks5://proxy.example.org:1080");
    let request = request();
    let checked = ["198.19.2.9:443".parse().unwrap()];
    let Route::Proxy(proxy) = host
        .route(&request, 1234, &checked, &policy())
        .await
        .unwrap()
    else {
        panic!("expected a SOCKS gateway");
    };
    let endpoints = vec![ipv6, ipv4];
    with_gateway(accept_socks(&listener), proxy.connect_socks(endpoints))
        .await
        .unwrap();

    let gateway = async {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut greeting = [0; 3];
        stream.read_exact(&mut greeting).await.unwrap();
        assert_eq!(greeting, [5, 1, 0]);
        stream.write_all(&[5, 255]).await.unwrap();
    };
    let endpoints = vec![listener.local_addr().unwrap(), backup.local_addr().unwrap()];
    tokio::select! {
        result = with_gateway(gateway, proxy.connect_socks(endpoints)) => assert!(result.is_err()),
        _ = backup.accept() => panic!("retried after SOCKS refusal"),
    }
}

#[tokio::test]
#[ignore = "requires an active synthetic IPv4 TUN and NO_PROXY=example.com"]
async fn live_tun_https_through_managed_proxy() {
    use crate::{NetworkDecision, NetworkPolicyHandle, NetworkProxy};
    use ash_async_utils::{CancellationSource, CancellationToken};

    let host = HostHttps::new().unwrap();
    let request = NetworkRequest::new(NetworkProtocol::HttpsConnect, "example.com", 443).unwrap();
    let addresses = tokio::net::lookup_host(("example.com", 443))
        .await
        .unwrap()
        .collect::<Vec<_>>();
    assert!(
        matches!(
            host.route(&request, 1234, &addresses, &policy()).await,
            Ok(Route::Tunnel(_))
        ),
        "expected a synthetic DNS answer routed through TUN, got {addresses:?}"
    );
    let source = CancellationSource::new();
    let proxy = NetworkProxy::builder()
        .policy_decider(NetworkPolicyHandle::new(
            |target: NetworkRequest, _: CancellationToken| async move {
                if target.host() == "example.com"
                    && target.port() == 443
                    && target.protocol() == NetworkProtocol::HttpsConnect
                {
                    NetworkDecision::Allow
                } else {
                    NetworkDecision::deny("unexpected test destination")
                }
            },
        ))
        .host_https()
        .unwrap()
        .start(&source.token())
        .unwrap();
    timeout(Duration::from_secs(30), async {
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port()))
            .await
            .unwrap();
        client
            .write_all(b"CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n")
            .await
            .unwrap();
        let mut headers = Vec::new();
        while !headers.ends_with(b"\r\n\r\n") {
            assert!(headers.len() < 8192);
            headers.push(client.read_u8().await.unwrap());
        }
        assert!(
            headers.starts_with(b"HTTP/1.1 200 "),
            "{}",
            String::from_utf8_lossy(&headers)
        );
        let mut tls = host.tls.connect_tls("example.com", client).await.unwrap();
        tls.write_all(b"HEAD / HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut status = [0; 12];
        tls.read_exact(&mut status).await.unwrap();
        assert_eq!(&status, b"HTTP/1.1 200");
    })
    .await
    .expect("TUN HTTPS request timed out");
}
