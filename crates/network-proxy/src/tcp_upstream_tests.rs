use super::*;

fn gateway() -> (TcpListener, NetworkProxyConfig) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = listener.local_addr().unwrap().to_string().parse().unwrap();
    let config = NetworkProxyConfig {
        tcp_upstream_proxy: Some(endpoint),
        ..Default::default()
    };
    (listener, config)
}

fn accept(listener: &TcpListener, target: &str) -> TcpStream {
    let (mut stream, _) = listener.accept().unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let headers = read_headers(&mut stream).to_ascii_lowercase();
    assert_eq!(
        headers,
        format!("connect {target} http/1.1\r\nhost: {target}\r\n\r\n")
    );
    stream
}

#[test]
fn gateway_is_explicit_and_must_be_permitted_by_the_environment() {
    for invalid in [
        "127.0.0.1",
        "127.0.0.1:0",
        "127.0.0.1:65536",
        "user:secret@127.0.0.1:3128",
        "proxy.example:3128",
        "http://127.0.0.1:3128",
        "0.0.0.0:3128",
        "[::]:3128",
        "[fe80::1%1]:8080",
        "224.0.0.1:1080",
        "[::ffff:0.0.0.0]:80",
    ] {
        let error = invalid.parse::<TcpUpstreamProxy>().unwrap_err();
        assert!(!error.to_string().contains("secret"));
    }
    let mut policy: EnvironmentNetworkPolicy = serde_json::from_value(serde_json::json!({
        "allowUpstreamProxy": false,
        "dangerouslyAllowAllUnixSockets": false,
        "managedAllowedDomainsOnly": false
    }))
    .unwrap();
    let route = "[::1]:3128".parse::<TcpUpstreamProxy>().unwrap();
    assert!(route.conflicts_with_listener(3128));
    assert_eq!(
        NetworkProxyConfig::from_environment_policy(policy.clone(), Some(route))
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::PermissionDenied
    );
    policy.allow_upstream_proxy = true;
    assert!(
        NetworkProxyConfig::try_from(policy.clone())
            .unwrap()
            .tcp_upstream_proxy
            .is_none()
    );
    let imported = NetworkProxyConfig::from_environment_policy(policy, Some(route)).unwrap();
    assert_eq!(imported.tcp_upstream_proxy, Some(route));
}

#[test]
fn denied_and_local_destinations_never_contact_the_gateway() {
    let (listener, config) = gateway();
    listener.set_nonblocking(true).unwrap();
    let (seen, decisions) = mpsc::channel();
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(NetworkPolicyHandle::new(
            move |target: NetworkRequest, _| {
                seen.send(target.host().to_owned()).unwrap();
                async { NetworkDecision::deny("test") }
            },
        ))
        .start(&CancellationSource::new().token())
        .unwrap();
    for host in [
        "localhost",
        "a.localhost",
        "127.1",
        "192.168.2.1",
        "[::1]",
        "[::ffff:127.0.0.1]",
    ] {
        let response = exchange(&proxy, &format!("GET / HTTP/1.1\r\nHost: {host}"));
        assert_eq!(
            blocked_json(&response, "blocked-by-policy")["reason"],
            "upstream_restricted"
        );
    }
    assert!(decisions.try_recv().is_err());
    let response = exchange(&proxy, "GET / HTTP/1.1\r\nHost: denied.invalid");
    assert_eq!(
        blocked_json(&response, "blocked-by-policy")["reason"],
        "policy_denied"
    );
    assert_eq!(decisions.try_recv().unwrap(), "denied.invalid");
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn every_dns_answer_must_be_safe_to_send_to_the_gateway() {
    let config = NetworkProxyConfig {
        tcp_upstream_proxy: Some("8.8.8.8:8443".parse().unwrap()),
        ..Default::default()
    };
    let rules = crate::config::Policy::compile(&config).unwrap();
    let name = NetworkRequest::new(NetworkProtocol::HttpsConnect, "service.test", 8443).unwrap();
    for unsafe_target in [
        "8.8.8.8:8443",
        "[::ffff:8.8.8.8]:8443",
        "10.0.0.1:8443",
        "[::1]:8443",
    ] {
        let answers = [
            "1.1.1.1:8443".parse().unwrap(),
            unsafe_target.parse().unwrap(),
        ];
        assert_eq!(
            rules.check_addresses(&name, 123, &answers),
            Err(crate::decision::BlockReason::UpstreamRestricted)
        );
    }
    let gateway = NetworkRequest::new(NetworkProtocol::HttpsConnect, "8.8.8.8", 8443).unwrap();
    assert!(matches!(
        rules.check_target(&gateway, 123),
        Err(crate::decision::BlockReason::UpstreamRestricted)
    ));
}

#[test]
fn failed_gateway_handshakes_do_not_leak_or_retry() {
    let (listener, config) = gateway();
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(allow())
        .start(&CancellationSource::new().token())
        .unwrap();
    for status in [
        "407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=secret",
        "302 Found\r\nLocation: http://secret/",
        "101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket",
        "200 OK\r\nContent-Length: 12",
    ] {
        let mut stream = client(proxy.port());
        stream
            .write_all(b"CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\n\r\n")
            .unwrap();
        let mut upstream = accept(&listener, "1.1.1.1:443");
        write!(upstream, "HTTP/1.1 {status}\r\n\r\nsecret bytes").unwrap();
        let headers = read_headers(&mut stream);
        assert!(headers.starts_with("HTTP/1.1 502"), "{headers}");
        assert!(!headers.contains("secret"));
    }
    listener.set_nonblocking(true).unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn cancellation_closes_a_pending_gateway_handshake() {
    let (listener, config) = gateway();
    let source = CancellationSource::new();
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(allow())
        .start(&source.token())
        .unwrap();
    let mut stream = client(proxy.port());
    stream
        .write_all(b"CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\n\r\n")
        .unwrap();
    let upstream = accept(&listener, "1.1.1.1:443");
    source.cancel();
    for mut socket in [stream, upstream] {
        match socket.read(&mut [0]) {
            Ok(count) => assert_eq!(count, 0),
            Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ConnectionReset),
        }
    }
}

#[test]
fn gateway_connect_contains_only_the_checked_socket_and_preserves_early_data() {
    let (listener, config) = gateway();
    let server = thread::spawn(move || {
        for target in ["1.1.1.1:443", "[2606:4700:4700::1111]:22"] {
            let mut stream = accept(&listener, target);
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\nhello")
                .unwrap();
            let mut received = [0; 4];
            stream.read_exact(&mut received).unwrap();
            assert_eq!(&received, b"ping");
        }
    });
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(allow())
        .start(&CancellationSource::new().token())
        .unwrap();
    let mut http = client(proxy.port());
    http.write_all(b"CONNECT 1.1.1.1:443 HTTP/1.1\r\nHost: 1.1.1.1:443\r\nProxy-Authorization: secret\r\nCookie: personal\r\n\r\n").unwrap();
    assert!(read_headers(&mut http).starts_with("HTTP/1.1 200"));
    let mut greeting = [0; 5];
    http.read_exact(&mut greeting).unwrap();
    assert_eq!(&greeting, b"hello");
    http.write_all(b"ping").unwrap();
    let mut request = vec![5, 1, 0, 4];
    request.extend(
        "2606:4700:4700::1111"
            .parse::<std::net::Ipv6Addr>()
            .unwrap()
            .octets(),
    );
    request.extend(22_u16.to_be_bytes());
    let mut socks = socks_request(proxy.port(), &request);
    let mut reply = [0; 15];
    socks.read_exact(&mut reply).unwrap();
    assert_eq!(&reply[..2], &[5, 0]);
    assert_eq!(&reply[10..], b"hello");
    socks.write_all(b"ping").unwrap();
    server.join().unwrap();
}

#[test]
fn http_and_websocket_share_the_pinned_route() {
    let (listener, config) = gateway();
    let server = thread::spawn(move || {
        let mut http = accept(&listener, "1.1.1.1:8080");
        http.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        let headers = read_headers(&mut http);
        assert!(headers.starts_with("GET /build?stage=1 HTTP/1.1"));
        assert!(headers.contains("host: 1.1.1.1:8080"));
        assert!(!headers.contains("secret"));
        http.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
            .unwrap();
        let mut ws = accept(&listener, "1.1.1.1:8080");
        ws.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
        let headers = read_headers(&mut ws);
        assert!(headers.starts_with("GET /events?topic=build HTTP/1.1"));
        assert!(!headers.contains("secret"));
        ws.write_all(websocket::switching().as_bytes()).unwrap();
        ws.write_all(&[0x81, 2, b'o', b'k']).unwrap();
    });
    let proxy = NetworkProxy::builder()
        .config(config)
        .policy_decider(allow())
        .start(&CancellationSource::new().token())
        .unwrap();
    let response = exchange(
        &proxy,
        "GET http://1.1.1.1:8080/build?stage=1 HTTP/1.1\r\nHost: 1.1.1.1:8080\r\nProxy-Authorization: secret",
    );
    assert!(response.ends_with("ok"), "{response}");
    let mut ws = client(proxy.port());
    ws.write_all(websocket::request("1.1.1.1:8080").as_bytes())
        .unwrap();
    assert!(read_headers(&mut ws).starts_with("HTTP/1.1 101"));
    let mut frame = [0; 4];
    ws.read_exact(&mut frame).unwrap();
    assert_eq!(frame, [0x81, 2, b'o', b'k']);
    server.join().unwrap();
}
