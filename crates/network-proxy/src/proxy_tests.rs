use super::*;
use ash_async_utils::CancellationSource;
use std::io::Read;
use std::io::Write;
use std::net::TcpListener;
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[path = "tcp_upstream_tests.rs"]
mod tcp_upstream;
#[path = "websocket_tests.rs"]
mod websocket;

fn allow() -> NetworkPolicyHandle {
    NetworkPolicyHandle::new(
        |_: NetworkRequest, _: ash_async_utils::CancellationToken| async { NetworkDecision::Allow },
    )
}

fn client(port: u16) -> TcpStream {
    let stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    stream
}

fn read_headers(stream: &mut TcpStream) -> String {
    let mut headers = Vec::new();
    let mut byte = [0];
    while !headers.ends_with(b"\r\n\r\n") {
        stream.read_exact(&mut byte).unwrap();
        headers.push(byte[0]);
        assert!(headers.len() < 32 * 1024);
    }
    String::from_utf8(headers).unwrap()
}

#[test]
fn http_forwards_the_observed_target_and_strips_proxy_credentials() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let headers = read_headers(&mut stream).to_ascii_lowercase();
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            .unwrap();
        headers
    });
    let requests = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&requests);
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(move |request, _| {
            observed.lock().unwrap().push(request);
            async { NetworkDecision::Allow }
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    let mut stream = client(proxy.port());
    write!(stream, "GET http://127.0.0.1:{port}/resource?x=1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nProxy-Authorization: secret\r\nConnection: close, x-private\r\nX-Private: secret\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(response.ends_with("ok"));
    let headers = upstream.join().unwrap();
    assert!(headers.starts_with("get /resource?x=1 http/1.1"));
    assert!(headers.contains(&format!("host: 127.0.0.1:{port}")));
    assert!(!headers.contains("secret"));
    assert_eq!(
        *requests.lock().unwrap(),
        vec![
            NetworkRequest::new(NetworkProtocol::Http, "127.0.0.1", port)
                .unwrap()
                .with_method("GET")
        ]
    );
}

#[test]
fn explicit_denial_never_opens_an_upstream_connection() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    origin.set_nonblocking(true).unwrap();
    let port = origin.local_addr().unwrap().port();
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(|_, _| async {
            NetworkDecision::Deny("denied by host rule".into())
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    for method in ["GET", "POST"] {
        let mut stream = client(proxy.port());
        write!(stream, "{method} http://127.0.0.1:{port}/ HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n").unwrap();
        assert!(read_headers(&mut stream).starts_with("HTTP/1.1 403"));
    }
    assert_eq!(
        origin.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    let mut stream = client(proxy.port());
    stream.write_all(b"GET http://not-resolvable.invalid/ HTTP/1.1\r\nHost: not-resolvable.invalid\r\nConnection: close\r\n\r\n").unwrap();
    assert!(
        read_headers(&mut stream).starts_with("HTTP/1.1 403"),
        "policy must run before DNS"
    );
}

#[test]
fn connect_tunnels_bytes_after_authorization_and_closes_on_drop() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let (closed_tx, closed_rx) = mpsc::channel();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut bytes = [0; 4];
        stream.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"ping");
        stream.write_all(b"pong").unwrap();
        closed_tx.send(stream.read(&mut bytes).unwrap()).unwrap();
    });
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let proxy_port = proxy.port();
    let mut stream = client(proxy_port);
    write!(
        stream,
        "CONNECT 127.0.0.1:{port} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
    )
    .unwrap();
    assert!(read_headers(&mut stream).starts_with("HTTP/1.1 200"));
    stream.write_all(b"ping").unwrap();
    let mut bytes = [0; 4];
    stream.read_exact(&mut bytes).unwrap();
    assert_eq!(&bytes, b"pong");
    drop(proxy);
    assert_eq!(closed_rx.recv_timeout(Duration::from_secs(3)).unwrap(), 0);
    assert!(TcpStream::connect(("127.0.0.1", proxy_port)).is_err());
    upstream.join().unwrap();
}

#[test]
fn socks_tcp_uses_the_same_policy_and_rejects_udp() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&requests);
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(move |request, _| {
            observed.lock().unwrap().push(request);
            async { NetworkDecision::Deny("forbidden".into()) }
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    for (command, expected) in [(1, 2), (3, 7)] {
        let mut stream = client(proxy.port());
        stream.write_all(&[5, 1, 0]).unwrap();
        let mut reply = [0; 2];
        stream.read_exact(&mut reply).unwrap();
        assert_eq!(reply, [5, 0]);
        stream
            .write_all(&[5, command, 0, 1, 127, 0, 0, 1, 1, 187])
            .unwrap();
        let mut reply = [0; 10];
        stream.read_exact(&mut reply).unwrap();
        assert_eq!(reply[1], expected);
    }
    assert_eq!(
        *requests.lock().unwrap(),
        vec![NetworkRequest::new(NetworkProtocol::Socks5Tcp, "127.0.0.1", 443).unwrap()]
    );
}

#[test]
fn shared_listener_checks_each_protocol_with_the_same_authority() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        for _ in 0..4 {
            let (mut stream, _) = origin.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            read_headers(&mut stream);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .unwrap();
        }
    });
    let requests = Arc::new(Mutex::new(Vec::new()));
    let observed = Arc::clone(&requests);
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(move |request, _| {
            observed.lock().unwrap().push(request);
            async { NetworkDecision::Allow }
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    for protocol in [
        NetworkProtocol::Http,
        NetworkProtocol::WebSocket,
        NetworkProtocol::HttpsConnect,
        NetworkProtocol::Socks5Tcp,
    ] {
        let mut stream = client(proxy.port());
        match protocol {
            NetworkProtocol::WebSocket => {
                stream
                    .write_all(websocket::request(&format!("127.0.0.1:{port}")).as_bytes())
                    .unwrap();
                // An origin may decline an upgrade with an ordinary HTTP response.
                assert!(read_headers(&mut stream).starts_with("HTTP/1.1 200"));
                let mut body = [0; 2];
                stream.read_exact(&mut body).unwrap();
                assert_eq!(&body, b"ok");
                continue;
            }
            NetworkProtocol::Http => {
                write!(stream, "GET http://127.0.0.1:{port}/ HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").unwrap();
            }
            NetworkProtocol::HttpsConnect => {
                write!(
                    stream,
                    "CONNECT 127.0.0.1:{port} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                )
                .unwrap();
                assert!(read_headers(&mut stream).starts_with("HTTP/1.1 200"));
            }
            NetworkProtocol::Socks5Tcp => {
                stream.write_all(&[5, 1, 0]).unwrap();
                let mut greeting = [0; 2];
                stream.read_exact(&mut greeting).unwrap();
                assert_eq!(greeting, [5, 0]);
                let [high, low] = port.to_be_bytes();
                stream
                    .write_all(&[5, 1, 0, 1, 127, 0, 0, 1, high, low])
                    .unwrap();
                let mut reply = [0; 10];
                stream.read_exact(&mut reply).unwrap();
                assert_eq!(reply[1], 0);
            }
        }
        if protocol != NetworkProtocol::Http {
            stream
                .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .unwrap();
        }
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert!(response.ends_with("ok"));
    }
    upstream.join().unwrap();
    assert_eq!(
        *requests.lock().unwrap(),
        vec![
            NetworkRequest::new(NetworkProtocol::Http, "127.0.0.1", port)
                .unwrap()
                .with_method("GET"),
            NetworkRequest::new(NetworkProtocol::WebSocket, "127.0.0.1", port)
                .unwrap()
                .with_method("GET"),
            NetworkRequest::new(NetworkProtocol::HttpsConnect, "127.0.0.1", port).unwrap(),
            NetworkRequest::new(NetworkProtocol::Socks5Tcp, "127.0.0.1", port).unwrap(),
        ]
    );
}

#[test]
fn dropping_shared_listener_closes_incomplete_protocol_handshakes() {
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let port = proxy.port();
    let mut stream = client(port);
    drop(proxy);
    let result = stream.read(&mut [0]);
    match result {
        Ok(count) => assert_eq!(count, 0),
        Err(error) => assert!(matches!(
            error.kind(),
            std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
        )),
    }
    assert!(TcpStream::connect(("127.0.0.1", port)).is_err());
}

#[test]
fn cancelling_an_execution_cancels_pending_authorization() {
    let (entered_tx, entered_rx) = mpsc::channel();
    let source = CancellationSource::new();
    let policy =
        NetworkPolicyHandle::new(move |_, cancellation: ash_async_utils::CancellationToken| {
            entered_tx.send(cancellation.clone()).unwrap();
            async move {
                cancellation.cancelled().await;
                NetworkDecision::Deny("cancelled".into())
            }
        });
    let proxy = NetworkProxy::start(policy, &source.token()).unwrap();
    let mut stream = client(proxy.port());
    stream
        .write_all(b"CONNECT 127.0.0.1:443 HTTP/1.1\r\nHost: 127.0.0.1:443\r\n\r\n")
        .unwrap();
    let request_cancellation = entered_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    source.cancel();
    // Cancellation may drop the decision future before it can be polled again; its token must
    // still be cancelled and the listener/runtime must close synchronously on guard drop.
    drop(proxy);
    assert!(request_cancellation.is_cancelled());
    let mut byte = [0];
    match stream.read(&mut byte) {
        Ok(count) => assert_eq!(count, 0),
        Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ConnectionReset),
    }
}

#[test]
fn cancellation_inside_the_decider_neither_dials_nor_writes_a_response() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    origin.set_nonblocking(true).unwrap();
    let address = origin.local_addr().unwrap();
    for decision in [NetworkDecision::Allow, NetworkDecision::deny("cancelled")] {
        for protocol in [NetworkProtocol::WebSocket, NetworkProtocol::Socks5Tcp] {
            let source = CancellationSource::new();
            let cancel = source.clone();
            let decision = decision.clone();
            let policy = NetworkPolicyHandle::new(move |_, _| {
                cancel.cancel();
                std::future::ready(decision.clone())
            });
            let proxy = NetworkProxy::start(policy, &source.token()).unwrap();
            let mut stream = if protocol == NetworkProtocol::WebSocket {
                let mut client = client(proxy.port());
                client
                    .write_all(websocket::request(&address.to_string()).as_bytes())
                    .unwrap();
                client
            } else {
                let [hi, lo] = address.port().to_be_bytes();
                socks_request(proxy.port(), &[5, 1, 0, 1, 127, 0, 0, 1, hi, lo])
            };
            match stream.read(&mut [0]) {
                Ok(count) => assert_eq!(count, 0),
                Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ConnectionReset),
            }
            assert!(source.token().is_cancelled());
            assert_eq!(
                origin.accept().unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
        }
    }
}

#[test]
fn targets_normalize_dns_and_ip_authorities() {
    assert_eq!(
        NetworkRequest::new(NetworkProtocol::Http, "EXAMPLE.COM.", 80)
            .unwrap()
            .host(),
        "example.com"
    );
    assert_eq!(
        NetworkRequest::new(NetworkProtocol::HttpsConnect, "[::1]", 443)
            .unwrap()
            .authority(),
        "[::1]:443"
    );
    for host in ["", "user@host", "host/path", "bad host"] {
        assert!(NetworkRequest::new(NetworkProtocol::Http, host, 80).is_err());
    }
    assert!(NetworkRequest::new(NetworkProtocol::Http, "localhost", 0).is_err());
}

/// Send one complete request so tests can inspect the response body as well as its status.
fn exchange(proxy: &NetworkProxy, request: &str) -> String {
    let mut stream = client(proxy.port());
    write!(stream, "{request}\r\nConnection: close\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
}

fn blocked_json(response: &str, header: &str) -> serde_json::Value {
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("HTTP/1.1 403"), "{headers}");
    assert!(headers.contains("content-type: application/json"));
    assert!(
        headers.contains(&format!("x-proxy-error: {header}")),
        "{headers}"
    );
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["status"], "blocked");
    assert_eq!(body["protocol"], "http");
    body
}

#[test]
fn ambiguous_targets_are_rejected_before_the_host_is_consulted() {
    let (tx, rx) = mpsc::channel();
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(move |request, _| {
            tx.send(request).unwrap();
            async { NetworkDecision::deny("unexpected authorization") }
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    for request in [
        "GET http://one.example/ HTTP/1.1\r\nHost: two.example",
        "GET http://one.example:8080/ HTTP/1.1\r\nHost: one.example",
        "GET http://one.example/ HTTP/1.1\r\nHost: one.example:8080",
        "GET http://one.example/ HTTP/1.1\r\nHost: one.example\r\nhost: one.example",
        "GET /resource HTTP/1.1\r\nHost: one.example\r\nHost: two.example",
        "GET /resource HTTP/1.1",
        "GET /resource HTTP/1.1\r\nHost: one.example,two.example",
        "GET /resource HTTP/1.1\r\nHost: name@one.example",
        "GET http://name@one.example/ HTTP/1.1\r\nHost: one.example",
        "GET http://one.example:99999/ HTTP/1.1\r\nHost: one.example",
        "GET http://one.example:invalid/ HTTP/1.1\r\nHost: one.example",
        "GET / HTTP/1.1\r\nHost: one.example:0",
        "GET http://one.example/ HTTP/1.1\r\nHost: one.example:",
        "GET https://one.example/ HTTP/1.1\r\nHost: one.example",
        "GET / HTTP/1.1\r\nHost: one.example\r\nUpgrade: websocket",
        "CONNECT one.example:443 HTTP/1.1\r\nHost: one.example:443\r\nHost: one.example:443",
        "CONNECT one.example:443 HTTP/1.1\r\nHost: two.example:443",
        "CONNECT one.example:443 HTTP/1.1\r\nHost: one.example:443\r\nContent-Length: 1",
        "CONNECT one.example HTTP/1.1\r\nHost: one.example",
        "CONNECT one.example:65536 HTTP/1.1\r\nHost: one.example",
    ] {
        let response = exchange(&proxy, request);
        assert!(
            response.starts_with("HTTP/1.1 400"),
            "{request} -> {response}"
        );
    }
    assert!(rx.try_recv().is_err());
}

#[test]
fn equivalent_authorities_normalize_before_decision_and_keep_private_errors_private() {
    let (tx, rx) = mpsc::sync_channel(8);
    let proxy = NetworkProxy::builder()
        .policy_decider(NetworkPolicyHandle::new(|_, _| async {
            NetworkDecision::deny("private host error: /credential/path")
        }))
        .policy_audit_observer(tx)
        .start(&CancellationSource::new().token())
        .unwrap();
    for (request, host, port) in [
        (
            "GET http://MeTa.example.:80/path?key=hidden HTTP/1.1\r\nHost: meta.example",
            "meta.example",
            80,
        ),
        (
            "GET http://meta.example/ HTTP/1.1\r\nHost: META.EXAMPLE:80",
            "meta.example",
            80,
        ),
        ("GET / HTTP/1.1\r\nHost: [::1]:8000", "::1", 8000),
        (
            "GET http://[::1]:8000/ HTTP/1.1\r\nHost: [0:0:0::1]:8000",
            "::1",
            8000,
        ),
        (
            "OPTIONS * HTTP/1.1\r\nHost: meta.example:8443",
            "meta.example",
            8443,
        ),
    ] {
        let response = exchange(&proxy, request);
        assert!(!response.contains("credential"));
        assert!(!response.contains("hidden"));
        let body = blocked_json(&response, "blocked-by-policy");
        assert_eq!(body["host"], host);
        assert_eq!(body["port"], port);
        assert_eq!(body["decision"], "deny");
        assert_eq!(body["source"], "decider");
        assert_eq!(body["reason"], "policy_denied");
        let event = rx.try_recv().unwrap();
        assert_eq!(event.request.host(), host);
        assert_eq!(event.source, NetworkDecisionSource::Decider);
        assert_eq!(event.decision, NetworkDecision::deny("policy_denied"));
    }
    let connect = exchange(
        &proxy,
        "CONNECT meta.example:443 HTTP/1.1\r\nHost: meta.example",
    );
    assert!(connect.starts_with("HTTP/1.1 403"), "{connect}");
    assert!(connect.contains("content-type: text/plain"));
    assert!(!connect.contains("credential"));
    assert_eq!(
        rx.try_recv().unwrap().request.protocol(),
        NetworkProtocol::HttpsConnect
    );
    assert!(rx.try_recv().is_err());
}

#[test]
fn origin_form_preserves_queries_and_isolates_both_header_sets() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let headers = read_headers(&mut stream).to_ascii_lowercase();
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close, x-removed\r\nX-Removed: private\r\nProxy-Authenticate: private\r\nX-Proxy-Error: private\r\nX-Keep: visible\r\n\r\nok").unwrap();
        headers
    });
    let (tx, rx) = mpsc::sync_channel(1);
    let proxy = NetworkProxy::builder()
        .config(NetworkProxyConfig {
            domains: Some(NetworkDomainPermissions {
                entries: vec![NetworkDomainPermissionEntry {
                    pattern: "127.0.0.1".into(),
                    permission: NetworkDomainPermission::Allow,
                }],
            }),
            ..NetworkProxyConfig::default()
        })
        .policy_audit_observer(tx)
        .start(&CancellationSource::new().token())
        .unwrap();
    let response = exchange(
        &proxy,
        &format!(
            "GET /artifact?q=hello%20world HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: x-inner\r\nX-Inner: private\r\nProxy-Connection: x-private\r\nX-Private: private\r\nX-OpenAI-Internal-Tool-Call-Id: private\r\nProxy-Authorization: private\r\nAuthorization: Bearer visible"
        ),
    );
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.ends_with("ok"));
    assert!(response.contains("x-keep: visible"));
    assert!(!response.contains("private"));
    let forwarded = upstream.join().unwrap();
    assert!(forwarded.starts_with("get /artifact?q=hello%20world http/1.1"));
    assert!(forwarded.contains(&format!("host: 127.0.0.1:{port}")));
    assert!(forwarded.contains("authorization: bearer visible"));
    assert!(!forwarded.contains("private"));
    let event = rx.try_recv().unwrap();
    assert_eq!(event.source, NetworkDecisionSource::BaselinePolicy);
    assert_eq!(event.decision, NetworkDecision::Allow);
    assert_eq!(event.request.method(), Some("GET"));
}

fn socks_request(port: u16, target: &[u8]) -> TcpStream {
    let mut stream = client(port);
    stream.write_all(&[5, 1, 0]).unwrap();
    let mut greeting = [0; 2];
    stream.read_exact(&mut greeting).unwrap();
    assert_eq!(greeting, [5, 0]);
    stream.write_all(target).unwrap();
    stream
}

#[test]
fn limited_mode_denies_opaque_tunnels_writes_and_method_overrides_before_review() {
    let (tx, rx) = mpsc::channel();
    let (audit, events) = mpsc::sync_channel(16);
    let proxy = NetworkProxy::builder()
        .config(NetworkProxyConfig {
            mode: NetworkMode::Limited,
            ..NetworkProxyConfig::default()
        })
        .policy_decider(NetworkPolicyHandle::new(move |request, _| {
            tx.send(request).unwrap();
            async { NetworkDecision::ask("internal approval state") }
        }))
        .policy_audit_observer(audit)
        .start(&CancellationSource::new().token())
        .unwrap();
    for method in ["POST", "PUT", "DELETE", "PATCH", "TRACE", "get"] {
        let response = exchange(
            &proxy,
            &format!("{method} / HTTP/1.1\r\nHost: pending.invalid"),
        );
        let body = blocked_json(&response, "blocked-by-method-policy");
        assert_eq!(body["reason"], "method_not_allowed");
        assert_eq!(body["source"], "mode_guard");
        assert_eq!(
            events.try_recv().unwrap().source,
            NetworkDecisionSource::ModeGuard
        );
    }
    for header in [
        "X-HTTP-Method",
        "x-method-override",
        "X-HTTP-Method-Override",
    ] {
        let response = exchange(
            &proxy,
            &format!("GET / HTTP/1.1\r\nHost: pending.invalid\r\n{header}: POST"),
        );
        blocked_json(&response, "blocked-by-method-policy");
        assert_eq!(
            events.try_recv().unwrap().source,
            NetworkDecisionSource::ModeGuard
        );
    }
    let connect = exchange(
        &proxy,
        "CONNECT pending.invalid:443 HTTP/1.1\r\nHost: pending.invalid:443",
    );
    assert!(connect.starts_with("HTTP/1.1 403"));
    assert!(connect.contains("x-proxy-error: blocked-by-mitm-required"));
    assert_eq!(
        events.try_recv().unwrap().request.protocol(),
        NetworkProtocol::HttpsConnect
    );
    let mut socks = socks_request(proxy.port(), &[5, 1, 0, 1, 127, 0, 0, 1, 1, 187]);
    let mut reply = [0; 10];
    socks.read_exact(&mut reply).unwrap();
    assert_eq!(reply[1], 2);
    assert_eq!(
        events.try_recv().unwrap().request.protocol(),
        NetworkProtocol::Socks5Tcp
    );
    assert!(rx.try_recv().is_err());
    for method in ["GET", "HEAD", "OPTIONS"] {
        let response = exchange(
            &proxy,
            &format!("{method} / HTTP/1.1\r\nHost: pending.invalid"),
        );
        assert!(response.starts_with("HTTP/1.1 403"));
        assert!(!response.contains("internal approval"));
        if method != "HEAD" {
            let body = blocked_json(&response, "blocked-by-allowlist");
            assert_eq!(body["source"], "decider");
            assert_eq!(body["decision"], "ask");
        }
        let event = events.try_recv().unwrap();
        assert_eq!(event.decision, NetworkDecision::ask("not_allowed"));
        assert_eq!(event.request.method(), Some(method));
        assert_eq!(event.request, rx.try_recv().unwrap());
    }
}

#[test]
fn fixed_rules_and_unsupported_transports_cannot_be_overridden() {
    let (tx, rx) = mpsc::channel();
    let config = NetworkProxyConfig {
        domains: Some(
            serde_json::from_value(serde_json::json!({
                "**.example": "allow",
                "blocked.example": "deny",
                "127.0.0.1": "allow",
            }))
            .unwrap(),
        ),
        review_domains: vec!["approval.example".into(), "127.0.0.1".into()],
        managed_allowed_domains_only: true,
        ..NetworkProxyConfig::default()
    };
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(NetworkPolicyHandle::new(move |request, _| {
            tx.send(request).unwrap();
            async { NetworkDecision::deny("manual review denied") }
        }))
        .start(&CancellationSource::new().token())
        .unwrap();
    let forbidden = exchange(&proxy, "GET / HTTP/1.1\r\nHost: blocked.example");
    assert_eq!(
        blocked_json(&forbidden, "blocked-by-denylist")["reason"],
        "denied"
    );
    let miss = exchange(&proxy, "GET / HTTP/1.1\r\nHost: outside.invalid");
    assert_eq!(
        blocked_json(&miss, "blocked-by-allowlist")["reason"],
        "not_allowed"
    );
    let local = exchange(&proxy, "GET / HTTP/1.1\r\nHost: localhost");
    assert_eq!(
        blocked_json(&local, "blocked-by-allowlist")["reason"],
        "not_allowed_local"
    );
    let recursive = exchange(
        &proxy,
        &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}", proxy.port()),
    );
    assert_eq!(
        blocked_json(&recursive, "blocked-by-allowlist")["reason"],
        "not_allowed_local"
    );
    let unix = exchange(
        &proxy,
        "GET / HTTP/1.1\r\nHost: approval.example\r\nX-Unix-Socket: /sensitive/path",
    );
    assert!(!unix.contains("/sensitive"));
    assert_eq!(
        blocked_json(&unix, "blocked-by-policy")["reason"],
        "unix_socket_unsupported"
    );
    assert!(rx.try_recv().is_err());
    for name in ["approval.example", "127.0.0.1"] {
        let response = exchange(&proxy, &format!("GET / HTTP/1.1\r\nHost: {name}"));
        assert_eq!(
            blocked_json(&response, "blocked-by-policy")["source"],
            "decider"
        );
        assert_eq!(rx.try_recv().unwrap().host(), name);
    }
    assert!(rx.try_recv().is_err());
}

#[test]
fn missing_decider_and_unavailable_audit_consumer_fail_closed_without_blocking() {
    let (tx, rx) = mpsc::sync_channel(1);
    let proxy = NetworkProxy::builder()
        .policy_audit_observer(tx)
        .start(&CancellationSource::new().token())
        .unwrap();
    for name in ["first", "second"] {
        let response = exchange(&proxy, &format!("GET / HTTP/1.1\r\nHost: {name}.invalid"));
        assert_eq!(
            blocked_json(&response, "blocked-by-allowlist")["source"],
            "baseline_policy"
        );
    }
    assert_eq!(rx.try_recv().unwrap().request.host(), "first.invalid");
    drop(rx);
    let response = exchange(&proxy, "GET / HTTP/1.1\r\nHost: third.invalid");
    blocked_json(&response, "blocked-by-allowlist");
}

#[test]
fn cancellation_precedes_pending_decision_drop_and_releases_the_next_request() {
    struct Pending {
        token: ash_async_utils::CancellationToken,
        dropped: mpsc::Sender<bool>,
    }

    impl Drop for Pending {
        fn drop(&mut self) {
            let _ = self.dropped.send(self.token.is_cancelled());
        }
    }

    let (entered, entered_rx) = mpsc::channel();
    let (dropped, dropped_rx) = mpsc::channel();
    let policy = NetworkPolicyHandle::new(move |request: NetworkRequest, token| {
        let guard = Pending {
            token,
            dropped: dropped.clone(),
        };
        let entered = entered.clone();
        async move {
            let _guard = guard;
            let _ = entered.send(request.protocol());
            std::future::pending::<NetworkDecision>().await
        }
    });
    let source = CancellationSource::new();
    let proxy = NetworkProxy::start(policy.clone(), &source.token()).unwrap();
    for protocol in [
        NetworkProtocol::Http,
        NetworkProtocol::WebSocket,
        NetworkProtocol::HttpsConnect,
        NetworkProtocol::Socks5Tcp,
    ] {
        let stream = match protocol {
            NetworkProtocol::WebSocket => {
                let mut stream = client(proxy.port());
                stream
                    .write_all(websocket::request("pending.invalid").as_bytes())
                    .unwrap();
                stream
            }
            NetworkProtocol::Http => {
                let mut stream = client(proxy.port());
                stream
                    .write_all(b"GET / HTTP/1.1\r\nHost: pending.invalid\r\n\r\n")
                    .unwrap();
                stream
            }
            NetworkProtocol::HttpsConnect => {
                let mut stream = client(proxy.port());
                stream.write_all(b"CONNECT pending.invalid:443 HTTP/1.1\r\nHost: pending.invalid:443\r\n\r\n").unwrap();
                stream
            }
            NetworkProtocol::Socks5Tcp => {
                socks_request(proxy.port(), &[5, 1, 0, 1, 127, 0, 0, 1, 1, 187])
            }
        };
        assert_eq!(
            entered_rx.recv_timeout(Duration::from_secs(3)).unwrap(),
            protocol
        );
        drop(stream);
        assert!(
            dropped_rx
                .recv_timeout(Duration::from_secs(3))
                .unwrap_or_else(|error| panic!("{protocol:?}: {error}"))
        );
        assert!(!source.token().is_cancelled());
    }
    source.cancel();
    assert_eq!(
        NetworkProxy::start(policy, &source.token())
            .err()
            .unwrap()
            .kind(),
        std::io::ErrorKind::Interrupted
    );
}

#[test]
fn query_only_targets_and_chunked_bodies_strip_hop_fields_in_both_directions() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let headers = read_headers(&mut stream).to_ascii_lowercase();
        let chunks = read_headers(&mut stream);
        stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nTrailer: Proxy-Authentication-Info\r\nConnection: close\r\n\r\n4\r\npong\r\n0\r\nProxy-Authentication-Info: private\r\n\r\n").unwrap();
        (headers, chunks)
    });
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let mut stream = client(proxy.port());
    write!(stream, "POST http://127.0.0.1:{port}?run=1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nTransfer-Encoding: chunked\r\nTrailer: Proxy-Authorization\r\n\r\n4\r\nping\r\n0\r\nProxy-Authorization: private\r\n\r\n").unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.contains("pong"));
    assert!(!response.contains("private"));
    let (headers, chunks) = upstream.join().unwrap();
    assert!(headers.starts_with("post /?run=1 http/1.1"), "{headers}");
    assert!(!headers.contains("trailer:"));
    assert!(chunks.contains("ping"));
    assert!(!chunks.contains("private"));
}

#[test]
fn unsolicited_upgrade_cannot_turn_a_regular_get_into_a_tunnel() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let _ = read_headers(&mut stream);
        stream.write_all(b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\nprivate").unwrap();
    });
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let response = exchange(&proxy, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}"));
    assert!(response.starts_with("HTTP/1.1 502"), "{response}");
    assert!(!response.contains("private"));
    upstream.join().unwrap();
}

#[test]
fn a_persistent_http_client_needs_a_decision_for_every_destination() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let (mut stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let _ = read_headers(&mut stream);
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            .unwrap();
    });
    let (tx, rx) = mpsc::channel();
    let policy = NetworkPolicyHandle::new(move |request: NetworkRequest, _| {
        let allowed = request.host() == "127.0.0.1" && request.port() == port;
        tx.send(request).unwrap();
        async move {
            if allowed {
                NetworkDecision::Allow
            } else {
                NetworkDecision::deny("different target")
            }
        }
    });
    let proxy = NetworkProxy::start(policy, &CancellationSource::new().token()).unwrap();
    let mut stream = client(proxy.port());
    write!(
        stream,
        "GET http://127.0.0.1:{port}/ HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
    )
    .unwrap();
    assert!(read_headers(&mut stream).starts_with("HTTP/1.1 200"));
    let mut body = [0; 2];
    stream.read_exact(&mut body).unwrap();
    assert_eq!(&body, b"ok");
    upstream.join().unwrap();
    stream
        .write_all(b"GET / HTTP/1.1\r\nHost: next.invalid\r\nConnection: close\r\n\r\n")
        .unwrap();
    assert!(read_headers(&mut stream).starts_with("HTTP/1.1 403"));
    assert_eq!(rx.try_recv().unwrap().host(), "127.0.0.1");
    assert_eq!(rx.try_recv().unwrap().host(), "next.invalid");
    assert!(rx.try_recv().is_err());
}

#[test]
fn socks_domain_and_ipv6_requests_share_normalization_and_reject_invalid_addresses() {
    let (tx, rx) = mpsc::channel();
    let policy = NetworkPolicyHandle::new(move |target, _| {
        tx.send(target).unwrap();
        async { NetworkDecision::deny("no dial") }
    });
    let proxy = NetworkProxy::start(policy, &CancellationSource::new().token()).unwrap();
    for (wire, code) in [
        (&b"\x05\x01\x00\x03\x0cAPI.invalid.\x01\xbb"[..], 2),
        (
            &b"\x05\x01\x00\x04\x20\x01\x0d\xb8\0\0\0\0\0\0\0\0\0\0\0\x01\x01\xbb"[..],
            2,
        ),
        (&[5, 1, 0, 9][..], 8),
        (&[5, 1, 0, 3, 0, 1, 187][..], 4),
        (&[5, 1, 0, 1, 127, 0, 0, 1, 0, 0][..], 4),
    ] {
        let mut stream = socks_request(proxy.port(), wire);
        let mut reply = [0; 10];
        stream.read_exact(&mut reply).unwrap();
        assert_eq!(reply[1], code);
    }
    for name in ["api.invalid", "2001:db8::1"] {
        let target = rx.try_recv().unwrap();
        assert_eq!(
            target,
            NetworkRequest::new(NetworkProtocol::Socks5Tcp, name, 443).unwrap()
        );
    }
    assert!(rx.try_recv().is_err());
}
