use super::*;

#[test]
fn upstream_configuration_rejects_direct_networking_and_url_credentials() {
    for (network, endpoint, diagnostic) in [
        ("denied", "127.0.0.1:8080", "requires --network managed"),
        ("allowed", "127.0.0.1:8080", "requires --network managed"),
        (
            "managed",
            "http://user:secret@127.0.0.1:8080",
            "invalid upstream proxy",
        ),
        ("managed", "127.0.0.1:0", "invalid upstream proxy"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_ash-exec-server"))
            .args(["--network", network, "--tcp-upstream-proxy", endpoint])
            .output()
            .unwrap();
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(!output.status.success());
        assert!(error.contains(diagnostic), "{error}");
        assert!(!error.contains("secret"));
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[cfg_attr(
    target_os = "linux",
    ignore = "requires user namespaces, Bubblewrap, slirp4netns, iptables and curl"
)]
#[test]
fn remote_upgrade_waits_for_its_own_approval_before_using_the_host_gateway() {
    use std::io::ErrorKind;
    use std::io::Write;
    use std::net::TcpListener;

    let gateway = TcpListener::bind("127.0.0.1:0").unwrap();
    gateway.set_nonblocking(true).unwrap();
    let endpoint = gateway.local_addr().unwrap().to_string();
    let host = Host::with_options(
        "read-only",
        &[("HTTP_PROXY", "http://127.0.0.1:1"), ("NO_PROXY", "*")],
        &["--network", "managed", "--tcp-upstream-proxy", &endpoint],
    );
    let client = host.client();
    for (id, allow) in [("rejected-upgrade", false), ("approved-upgrade", true)] {
        let start = command(
            id,
            "/usr/bin/curl -q -sS --http1.1 --max-time 8 -H 'Connection: Upgrade' \
             -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
             -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' http://1.1.1.1:8080/events",
        );
        client.request(Request::ProcessStart(start)).unwrap();
        let deadline = Instant::now() + Duration::from_secs(7);
        let pending = loop {
            let Response::ProcessNetworkRequests(mut requests) = client
                .request(Request::ProcessNetworkRequests {
                    operation_id: id.into(),
                })
                .unwrap()
            else {
                panic!("missing pending network requests");
            };
            if let Some(request) = requests.pop() {
                assert!(requests.is_empty());
                break request;
            }
            let snapshot = read(&client, id);
            assert_eq!(snapshot.state, ProcessState::Running, "{snapshot:?}");
            assert!(Instant::now() < deadline, "no approval requested");
            std::thread::sleep(Duration::from_millis(15));
        };
        assert_eq!(pending.protocol.as_str(), "ws");
        assert_eq!(pending.method.as_deref(), Some("GET"));
        assert_eq!(pending.host, "1.1.1.1");
        assert_eq!(pending.port, 8080);
        assert_eq!(gateway.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
        client
            .request(Request::ResolveProcessNetworkRequest {
                operation_id: id.into(),
                request_id: pending.request_id,
                allow,
            })
            .unwrap();
        if allow {
            let mut stream = loop {
                match gateway.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e) if e.kind() == ErrorKind::WouldBlock && Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    Err(e) => panic!("approved connection missing: {e}"),
                }
            };
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let read_headers = |stream: &mut std::net::TcpStream| {
                let mut reader = BufReader::new(stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert_ne!(reader.read_line(&mut headers).unwrap(), 0);
                    assert!(headers.len() <= 8192);
                }
                headers.to_ascii_lowercase()
            };
            assert_eq!(
                read_headers(&mut stream),
                "connect 1.1.1.1:8080 http/1.1\r\nhost: 1.1.1.1:8080\r\n\r\n"
            );
            stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
            let request = read_headers(&mut stream);
            assert!(request.starts_with("get /events http/1.1"));
            assert!(request.contains("upgrade: websocket"));
            // A normal origin response also has to cross the approved tunnel.
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nrouted",
                )
                .unwrap();
        }
        let result = finish(&client, id);
        assert_eq!(
            result.state,
            ProcessState::Exited { code: Some(0) },
            "{result:?}"
        );
        if allow {
            assert_eq!(result.stdout.text, "routed");
        } else {
            assert!(result.stdout.text.contains("policy_denied"), "{result:?}");
            assert_eq!(gateway.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
        }
    }
}
