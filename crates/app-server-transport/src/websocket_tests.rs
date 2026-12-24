use std::io::BufRead;
use std::io::BufReader;
use std::io::ErrorKind;
use std::io::Read;
use std::io::Write;
use std::net::Ipv4Addr;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures::SinkExt;
use futures::StreamExt;
use sha2::Digest;
use sha2::Sha256;
use tokio::io::AsyncReadExt;
use tokio::io::DuplexStream;
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::sync::watch;
use tokio::time::Instant;
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::client_async;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::Role;

use super::CapabilityTokenSha256;
use super::IDLE_BEFORE_PING;
use super::PONG_TIMEOUT;
use super::WRITE_TIMEOUT;
use super::WebSocketReader;
use super::WebSocketWriter;
use super::parse_loopback_websocket_bind;
use super::serve_websocket;
use super::start_websocket_acceptor;

const TOKEN: &str = "test-only-high-entropy-capability-token";

#[test]
fn bind_address_requires_a_numeric_loopback_websocket_url() {
    assert_eq!(
        parse_loopback_websocket_bind("ws://127.0.0.1:0").unwrap(),
        SocketAddr::from((Ipv4Addr::LOCALHOST, 0))
    );
    assert!(parse_loopback_websocket_bind("ws://192.0.2.1:0").is_err());
    assert!(parse_loopback_websocket_bind("http://127.0.0.1:0").is_err());
    assert!(parse_loopback_websocket_bind("ws://localhost:0").is_err());
}

#[test]
fn listener_authenticates_and_isolates_connections() {
    runtime().block_on(async {
        let listener = start_websocket_acceptor(
            SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            token_digest(),
            |reader, mut writer| async move {
                tokio::task::spawn_blocking(move || {
                    let mut reader = BufReader::new(reader);
                    loop {
                        let mut request = String::new();
                        match reader.read_line(&mut request) {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {
                                writer.write_all(request.as_bytes()).unwrap();
                                writer.flush().unwrap();
                            }
                        }
                    }
                })
                .await
                .unwrap()
            },
        )
        .await
        .unwrap();
        let address = listener.address();

        let unauthorized = connect(address, None).await.unwrap_err();
        assert!(matches!(
            unauthorized,
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status() == StatusCode::UNAUTHORIZED
        ));
        let with_origin = connect_with_headers(address, Some(TOKEN), Some("https://example.test"))
            .await
            .unwrap_err();
        assert!(matches!(
            with_origin,
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status() == StatusCode::FORBIDDEN
        ));
        let wrong_path = connect_endpoint(format!("ws://{address}/rpc"), Some(TOKEN), None)
            .await
            .unwrap_err();
        assert!(matches!(
            wrong_path,
            tokio_tungstenite::tungstenite::Error::Http(response)
                if response.status() == StatusCode::NOT_FOUND
        ));

        let mut first = connect(address, Some(TOKEN)).await.unwrap();
        let mut second = connect(address, Some(TOKEN)).await.unwrap();
        let request = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#;
        first.send(Message::Text(request.into())).await.unwrap();
        second.send(Message::Text(request.into())).await.unwrap();
        assert_eq!(
            first.next().await.unwrap().unwrap().into_text().unwrap(),
            request
        );
        assert_eq!(
            second.next().await.unwrap().unwrap().into_text().unwrap(),
            request
        );

        listener.run_until(std::future::ready(())).await.unwrap();
    });
}

#[test]
fn a_backpressured_connection_preserves_frames_and_does_not_block_another_connection() {
    runtime().block_on(async {
        let listener = start_websocket_acceptor(
            SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            token_digest(),
            |reader, mut writer| async move {
                tokio::task::spawn_blocking(move || {
                    let mut reader = BufReader::new(reader);
                    loop {
                        let mut request = String::new();
                        match reader.read_line(&mut request) {
                            Ok(0) | Err(_) => break,
                            Ok(_) if request.trim() == "slow" => {
                                std::thread::sleep(std::time::Duration::from_millis(200));
                            }
                            Ok(_) => {
                                writer.write_all(request.as_bytes()).unwrap();
                                writer.flush().unwrap();
                            }
                        }
                    }
                })
                .await
                .unwrap()
            },
        )
        .await
        .unwrap();
        let address = listener.address();
        let mut slow = connect(address, Some(TOKEN)).await.unwrap();
        let mut healthy = connect(address, Some(TOKEN)).await.unwrap();

        for _ in 0..4 {
            slow.send(Message::Text("slow".into())).await.unwrap();
        }
        healthy.send(Message::Text("healthy".into())).await.unwrap();
        assert_eq!(
            healthy.next().await.unwrap().unwrap().into_text().unwrap(),
            "healthy"
        );
        slow.send(Message::Text("resumed".into())).await.unwrap();
        let resumed = tokio::time::timeout(std::time::Duration::from_secs(2), slow.next())
            .await
            .expect("backpressured connection did not resume");
        assert_eq!(resumed.unwrap().unwrap().into_text().unwrap(), "resumed");

        listener.shutdown().await.unwrap();
    });
}

#[tokio::test]
async fn websocket_does_not_start_handler_after_shutdown_sender_drops() {
    let (socket, _peer) = tokio::io::duplex(128);
    let websocket = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
    let (shutdown, stopping) = watch::channel(false);
    drop(shutdown);

    let (started, mut observed_start) = mpsc::unbounded_channel();
    let handler = Arc::new(move |_, _| {
        started.send(()).unwrap();
        async {}
    });
    serve_websocket(websocket, handler, stopping).await;

    assert_eq!(observed_start.recv().await, None);
}

#[test]
fn stalled_websocket_writes_release_the_connection_on_deadline_or_shutdown() {
    runtime().block_on(async {
        for shutdown_during_write in [false, true] {
            let (socket, mut peer) = tokio::io::duplex(128);
            let websocket = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
            let (shutdown, stopping) = watch::channel(false);
            let (handler_closed, mut observed_close) = mpsc::channel(1);
            let handler = Arc::new(
                move |mut reader: WebSocketReader, mut writer: WebSocketWriter| {
                    let handler_closed = handler_closed.clone();
                    async move {
                        tokio::task::spawn_blocking(move || {
                            writeln!(writer, "{}", "x".repeat(4096)).unwrap();
                            let error = reader.read(&mut [0]).unwrap_err();
                            handler_closed.blocking_send(error.kind()).unwrap();
                        })
                        .await
                        .unwrap()
                    }
                },
            );
            let connection = tokio::spawn(serve_websocket(websocket, handler, stopping));

            // Observe the start of the first write, then leave the carrier's tiny buffer full.
            timeout(Duration::from_secs(2), peer.read_exact(&mut [0]))
                .await
                .expect("WebSocket did not start writing")
                .unwrap();
            let limit = if shutdown_during_write {
                shutdown.send(true).unwrap();
                Duration::from_secs(2)
            } else {
                WRITE_TIMEOUT + Duration::from_secs(2)
            };
            timeout(limit, connection)
                .await
                .expect("stalled WebSocket kept the connection open")
                .unwrap();
            assert_eq!(
                timeout(Duration::from_secs(2), observed_close.recv())
                    .await
                    .unwrap(),
                Some(ErrorKind::ConnectionReset),
            );
        }
    });
}

#[test]
fn stalled_websocket_close_has_a_write_deadline() {
    runtime().block_on(async {
        // Even the two-byte Close frame cannot finish writing until the peer reads.
        let (socket, mut peer) = tokio::io::duplex(1);
        let websocket = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
        let (_shutdown, stopping) = watch::channel(false);

        timeout(
            WRITE_TIMEOUT + Duration::from_secs(2),
            serve_websocket(websocket, Arc::new(|_, _| async { {} }), stopping),
        )
        .await
        .expect("stalled Close frame kept the connection open");
        let mut frame_start = [0];
        peer.read_exact(&mut frame_start).await.unwrap();
        assert_eq!(frame_start, [0x88], "the server started a Close frame");
    });
}

#[tokio::test(start_paused = true)]
async fn idle_websocket_accepts_a_matching_pong_and_expires_on_a_stale_pong() {
    let (socket, peer) = tokio::io::duplex(128);
    let websocket = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
    let mut peer = WebSocketStream::from_raw_socket(peer, Role::Client, None).await;
    let (_shutdown, stopping) = watch::channel(false);
    let (handler_closed, observed_close) = std::sync::mpsc::channel();
    let handler = Arc::new(move |mut reader: WebSocketReader, _| {
        let handler_closed = handler_closed.clone();
        async move {
            tokio::task::spawn_blocking(move || {
                let error = reader.read(&mut [0]).unwrap_err();
                handler_closed.send(error.kind()).unwrap();
            })
            .await
            .unwrap()
        }
    });
    let connection = tokio::spawn(serve_websocket(websocket, handler, stopping));

    let idle_since = Instant::now();
    let first_ping = next_ping(&mut peer).await;
    assert!(idle_since.elapsed() >= IDLE_BEFORE_PING);
    peer.flush().await.unwrap(); // Flush tungstenite's automatic matching Pong.

    let acknowledged_at = Instant::now();
    let second_ping = next_ping(&mut peer).await;
    assert!(acknowledged_at.elapsed() >= IDLE_BEFORE_PING);
    assert_ne!(first_ping, second_ping);
    // An explicit Pong replaces the automatic reply for the second Ping.
    peer.send(Message::Pong(first_ping)).await.unwrap();
    let waiting_since = Instant::now();
    timeout(PONG_TIMEOUT + Duration::from_secs(1), connection)
        .await
        .expect("stale Pong kept the idle connection alive")
        .unwrap();
    assert!(waiting_since.elapsed() >= PONG_TIMEOUT);
    assert_eq!(
        observed_close.recv_timeout(Duration::from_secs(2)).unwrap(),
        ErrorKind::ConnectionReset,
    );
}

async fn next_ping(peer: &mut WebSocketStream<DuplexStream>) -> Bytes {
    let message = timeout(IDLE_BEFORE_PING + Duration::from_secs(1), peer.next())
        .await
        .expect("idle WebSocket did not send Ping")
        .expect("WebSocket closed before Ping")
        .unwrap();
    match message {
        Message::Ping(payload) => payload,
        other => panic!("expected Ping, got {other:?}"),
    }
}

#[tokio::test(start_paused = true)]
async fn inbound_backpressure_can_outlast_the_liveness_deadline() {
    let (socket, peer) = tokio::io::duplex(1);
    let websocket = WebSocketStream::from_raw_socket(socket, Role::Server, None).await;
    let peer = WebSocketStream::from_raw_socket(peer, Role::Client, None).await;
    let (mut sender, mut receiver) = peer.split();
    let (shutdown, stopping) = watch::channel(false);
    let (resume, blocked) = std::sync::mpsc::channel();
    let blocked = Arc::new(std::sync::Mutex::new(blocked));
    let handler = Arc::new(
        move |reader: WebSocketReader, mut writer: WebSocketWriter| {
            let blocked = Arc::clone(&blocked);
            async move {
                tokio::task::spawn_blocking(move || {
                    if blocked.lock().unwrap().recv().is_ok() {
                        for line in BufReader::new(reader).lines().map_while(Result::ok) {
                            if writeln!(writer, "{line}").is_err() {
                                break;
                            }
                        }
                    }
                })
                .await
                .unwrap()
            }
        },
    );
    let connection = tokio::spawn(serve_websocket(websocket, handler, stopping));
    sender.send(Message::Text("first".into())).await.unwrap();
    sender.send(Message::Text("second".into())).await.unwrap();

    // The first two frames fill the inbound queue and its pending slot. The tiny peer
    // buffer then stalls a third send until the server grants more read credit.
    let third = sender.send(Message::Text("third".into()));
    tokio::pin!(third);
    assert!(
        timeout(
            IDLE_BEFORE_PING + PONG_TIMEOUT + Duration::from_secs(1),
            &mut third
        )
        .await
        .is_err()
    );
    assert!(!connection.is_finished());

    tokio::time::resume();
    resume.send(()).unwrap();
    timeout(Duration::from_secs(2), async {
        let read_responses = async {
            for expected in ["first", "second", "third"] {
                let reply = receiver.next().await.unwrap().unwrap();
                assert_eq!(reply, Message::Text(expected.into()));
            }
        };
        let (sent, ()) = tokio::join!(third, read_responses);
        sent.unwrap();
    })
    .await
    .expect("backpressured connection did not resume");
    shutdown.send(true).unwrap();
    let _ = timeout(Duration::from_secs(2), receiver.next())
        .await
        .unwrap();
    timeout(Duration::from_secs(2), connection)
        .await
        .unwrap()
        .unwrap();
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn accepts_a_single_frame_larger_than_the_library_default() {
    runtime().block_on(async {
        let listener = start_websocket_acceptor(
            SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
            token_digest(),
            |reader, mut writer| async move {
                tokio::task::spawn_blocking(move || {
                    for line in BufReader::new(reader).lines() {
                        let Ok(line) = line else {
                            break;
                        };
                        if writeln!(writer, "{}", line.len()).is_err() {
                            break;
                        }
                    }
                })
                .await
                .unwrap()
            },
        )
        .await
        .unwrap();
        let mut connection = connect(listener.address(), Some(TOKEN)).await.unwrap();
        let size = 17 * 1024 * 1024;
        connection
            .send(Message::Text("x".repeat(size).into()))
            .await
            .unwrap();
        let response = tokio::time::timeout(std::time::Duration::from_secs(10), connection.next())
            .await
            .unwrap();
        assert_eq!(
            response.unwrap().unwrap().into_text().unwrap(),
            size.to_string()
        );
        listener.shutdown().await.unwrap();
    });
}

fn token_digest() -> CapabilityTokenSha256 {
    let digest = Sha256::digest(TOKEN.as_bytes());
    CapabilityTokenSha256::from_hex(&format!("{digest:x}")).unwrap()
}

async fn connect(
    address: SocketAddr,
    token: Option<&str>,
) -> Result<tokio_tungstenite::WebSocketStream<TcpStream>, tokio_tungstenite::tungstenite::Error> {
    connect_with_headers(address, token, None).await
}

async fn connect_with_headers(
    address: SocketAddr,
    token: Option<&str>,
    origin: Option<&str>,
) -> Result<tokio_tungstenite::WebSocketStream<TcpStream>, tokio_tungstenite::tungstenite::Error> {
    connect_endpoint(format!("ws://{address}"), token, origin).await
}

async fn connect_endpoint(
    endpoint: String,
    token: Option<&str>,
    origin: Option<&str>,
) -> Result<tokio_tungstenite::WebSocketStream<TcpStream>, tokio_tungstenite::tungstenite::Error> {
    let mut request = endpoint.into_client_request().unwrap();
    if let Some(token) = token {
        request.headers_mut().insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
    }
    if let Some(origin) = origin {
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_str(origin).unwrap());
    }
    let address = request.uri().authority().unwrap().as_str();
    let stream = TcpStream::connect(address).await.unwrap();
    client_async(request, stream)
        .await
        .map(|(websocket, _)| websocket)
}
