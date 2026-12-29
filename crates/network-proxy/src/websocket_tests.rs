use super::*;
use std::net::Shutdown;
use tokio_tungstenite::tungstenite;
use tokio_tungstenite::tungstenite::Message;

const KEY: &str = "dGhlIHNhbXBsZSBub25jZQ==";
const ACCEPT: &str = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

pub(super) fn request(authority: &str) -> String {
    format!(
        "GET ws://{authority}/events?topic=build HTTP/1.1\r\nHost: {authority}\r\n\
         Connection: keep-alive, X-Hop, Upgrade\r\nUpgrade: WebSocket\r\n\
         Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {KEY}\r\n\
         Sec-WebSocket-Protocol: stream.V2, chat\r\n\
         Sec-WebSocket-Extensions: permessage-deflate\r\n\
         Origin: https://client.example\r\nProxy-Authorization: secret\r\nX-Hop: private\r\n\r\n"
    )
}

pub(super) fn switching() -> String {
    format!(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade, X-Hop\r\nUpgrade: websocket\r\n\
         Sec-WebSocket-Accept: {ACCEPT}\r\nSec-WebSocket-Protocol: stream.V2\r\n\
         X-Hop: private\r\nProxy-Authenticate: hidden\r\n\r\n"
    )
}

fn closed(stream: &mut TcpStream) {
    let mut byte = [0];
    match stream.read(&mut byte) {
        Ok(count) => assert_eq!(count, 0),
        Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ConnectionReset),
    }
}

#[test]
fn malformed_handshakes_never_reach_authorization() {
    let (observed, requests) = mpsc::channel();
    let proxy = NetworkProxy::start(
        NetworkPolicyHandle::new(move |target, _| {
            observed.send(target).unwrap();
            async { NetworkDecision::deny("unexpected request") }
        }),
        &CancellationSource::new().token(),
    )
    .unwrap();
    let valid = request("chat.example");
    for broken in [
        valid.replace("GET ", "POST "),
        valid.replace("HTTP/1.1", "HTTP/1.0"),
        valid.replace("ws://", "wss://"),
        valid.replace("ws://", "https://"),
        valid.replace("Host: chat.example\r\n", ""),
        valid.replace("Host: chat.example", "Host: other.example"),
        valid.replace("Upgrade: WebSocket", "Upgrade: h2c"),
        valid.replace("Upgrade: WebSocket", "Upgrade: websocket, h2c"),
        valid.replace("X-Hop, Upgrade", "X-Hop"),
        valid.replace("X-Hop, Upgrade", "close, Upgrade"),
        valid.replace("X-Hop, Upgrade", "Sec-WebSocket-Key, Upgrade"),
        valid.replace("Version: 13", "Version: 12"),
        valid.replace(KEY, "bm90LTE2LWJ5dGVz"),
        valid.replace(KEY, "!!!!!!!!!!!!!!!!!!!!!!!!"),
        valid.replace(KEY, &format!("{KEY}\r\nSec-WebSocket-Key: {KEY}")),
        valid.replace("stream.V2, chat", "chat, chat"),
        valid.replace("stream.V2, chat", "bad token"),
        valid.replace("X-Hop: private", "Content-Length: 1"),
        valid.replace("X-Hop: private", "Transfer-Encoding: chunked"),
        valid.replace("X-Hop: private", "Sec-WebSocket-Accept: client"),
    ] {
        let mut stream = client(proxy.port());
        stream.write_all(broken.as_bytes()).unwrap();
        let response = read_headers(&mut stream);
        assert!(response.contains(" 400 "), "{broken} -> {response}");
    }
    assert!(requests.try_recv().is_err());
}

#[test]
fn ordinary_http_and_static_grants_cannot_authorize_an_upgrade() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    origin.set_nonblocking(true).unwrap();
    let address = origin.local_addr().unwrap();
    let domains = NetworkDomainPermissions {
        entries: vec![NetworkDomainPermissionEntry {
            pattern: "127.0.0.1".into(),
            permission: NetworkDomainPermission::Allow,
        }],
    };
    for (mode, expected) in [
        (NetworkMode::Full, "policy_denied"),
        (NetworkMode::Limited, "method_not_allowed"),
    ] {
        let (seen, requests) = mpsc::channel();
        let proxy = NetworkProxy::builder()
            .config(NetworkProxyConfig {
                mode,
                domains: Some(domains.clone()),
                ..Default::default()
            })
            .policy_decider(NetworkPolicyHandle::new(
                move |target: NetworkRequest, _| {
                    seen.send(target.clone()).unwrap();
                    async move {
                        if target.protocol() == NetworkProtocol::Http {
                            NetworkDecision::Allow
                        } else {
                            NetworkDecision::deny("private reason")
                        }
                    }
                },
            ))
            .start(&CancellationSource::new().token())
            .unwrap();
        let mut stream = client(proxy.port());
        stream
            .write_all(request(&address.to_string()).as_bytes())
            .unwrap();
        let headers = read_headers(&mut stream);
        assert!(headers.starts_with("HTTP/1.1 403"), "{headers}");
        let length = headers
            .lines()
            .find_map(|line| line.strip_prefix("content-length: "))
            .unwrap();
        let mut body = vec![0; length.parse().unwrap()];
        stream.read_exact(&mut body).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["protocol"], "ws");
        assert_eq!(json["reason"], expected);
        assert!(!json.to_string().contains("private reason"));
        if mode == NetworkMode::Full {
            let target = requests.try_recv().unwrap();
            assert_eq!(target.protocol(), NetworkProtocol::WebSocket);
            assert_eq!(target.method(), Some("GET"));
        }
        assert!(requests.try_recv().is_err());
        assert_eq!(
            origin.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}

#[test]
fn invalid_upstream_switch_never_releases_buffered_bytes() {
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let valid = switching();
    for broken in [
        valid.replace(ACCEPT, "unrelated"),
        valid.replace(
            ACCEPT,
            &format!("{ACCEPT}\r\nSec-WebSocket-Accept: {ACCEPT}"),
        ),
        valid.replace("Upgrade: websocket", "Upgrade: h2c"),
        valid.replace("Upgrade, X-Hop", "X-Hop"),
        valid.replace("Upgrade, X-Hop", "Upgrade, Sec-WebSocket-Accept"),
        valid.replace("stream.V2", "stream.v2"),
        valid.replace("stream.V2", "unrequested"),
        valid.replace("stream.V2", "stream.V2, chat"),
        valid.replace("stream.V2", "stream.V2\r\nSec-WebSocket-Protocol: chat"),
        valid.replace(
            "X-Hop: private",
            "Sec-WebSocket-Extensions: permessage-deflate",
        ),
        valid.replace("X-Hop: private", "Content-Length: 12"),
    ] {
        let origin = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = origin.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut upstream, _) = origin.accept().unwrap();
            upstream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            read_headers(&mut upstream);
            write!(upstream, "{broken}not a tunnel").unwrap();
            closed(&mut upstream);
        });
        let mut stream = client(proxy.port());
        write!(stream, "{}pending data", request(&address.to_string())).unwrap();
        let response = read_headers(&mut stream);
        assert!(response.starts_with("HTTP/1.1 502"), "{response}");
        assert!(!response.contains("Sec-WebSocket"));
        server.join().unwrap();
    }
}

#[test]
fn origin_form_serves_real_websocket_peers() {
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/events", origin.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (stream, _) = origin.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut websocket = tungstenite::accept(stream).unwrap();
        let message = websocket.read().unwrap();
        assert_eq!(message, Message::text("ping"));
        websocket.send(Message::text("pong")).unwrap();
    });
    let proxy = NetworkProxy::start(allow(), &CancellationSource::new().token()).unwrap();
    let (mut websocket, response) =
        tungstenite::client(url.as_str(), client(proxy.port())).unwrap();
    assert_eq!(response.status(), 101);
    websocket.send(Message::text("ping")).unwrap();
    assert_eq!(websocket.read().unwrap(), Message::text("pong"));
    server.join().unwrap();
}

#[test]
fn sanitized_upgrade_preserves_coalesced_frames_and_stops_both_directions() {
    for end in ["client", "origin", "cancel", "drop"] {
        let origin = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = origin.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = origin.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let headers = read_headers(&mut stream);
            assert!(
                headers.starts_with("GET /events?topic=build HTTP/1.1\r\n"),
                "{headers}"
            );
            assert!(headers.contains("stream.V2, chat"));
            assert!(headers.contains("https://client.example"));
            assert!(!headers.contains("permessage-deflate"));
            assert!(!headers.contains("private"));
            assert!(!headers.contains("secret"));
            let mut response = switching().into_bytes();
            response.extend([0x81, 2, b'o', b'k']);
            stream.write_all(&response).unwrap();
            let mut frame = [0; 8];
            stream.read_exact(&mut frame).unwrap();
            assert_eq!(frame, [0x81, 0x82, 1, 2, 3, 4, b'h' ^ 1, b'i' ^ 2]);
            stream
        });
        let (events, received) = mpsc::sync_channel(1);
        let source = CancellationSource::new();
        let proxy = NetworkProxy::builder()
            .policy_decider(allow())
            .policy_audit_observer(events)
            .start(&source.token())
            .unwrap();
        let mut downstream = client(proxy.port());
        let mut handshake = request(&address.to_string())
            .replace("ws://", "http://")
            .into_bytes();
        handshake.extend([0x81, 0x82, 1, 2, 3, 4, b'h' ^ 1, b'i' ^ 2]);
        downstream.write_all(&handshake).unwrap();
        let headers = read_headers(&mut downstream);
        assert!(headers.starts_with("HTTP/1.1 101"), "{headers}");
        assert!(headers.contains(ACCEPT));
        assert!(headers.contains("stream.V2"));
        assert!(!headers.contains("private"));
        assert!(!headers.contains("hidden"));
        let mut reply = [0; 4];
        downstream.read_exact(&mut reply).unwrap();
        assert_eq!(reply, [0x81, 2, b'o', b'k']);
        let mut upstream = server.join().unwrap();
        let event = received.try_recv().unwrap();
        assert_eq!(event.request.protocol(), NetworkProtocol::WebSocket);
        assert_eq!(event.request.method(), Some("GET"));
        assert_eq!(event.request.authority(), address.to_string());
        assert_eq!(event.decision, NetworkDecision::Allow);
        match end {
            "client" => downstream.shutdown(Shutdown::Both).unwrap(),
            "origin" => upstream.shutdown(Shutdown::Both).unwrap(),
            "cancel" => {
                source.cancel();
            }
            "drop" => drop(proxy),
            _ => unreachable!(),
        }
        if end != "client" {
            closed(&mut downstream);
        }
        if end != "origin" {
            closed(&mut upstream);
        }
    }
}
