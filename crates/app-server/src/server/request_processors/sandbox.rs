//! One authenticated, one-use desktop relay per open request, owned by the requesting connection.
use super::ConnectionAuthority;
use super::ConnectionState;
use super::RpcError;
use super::github_processor::GitHubRequestProcessor;
use super::github_processor::github_authentication_error;
use super::github_processor::github_error;
use ash_app_server_protocol::protocol::github::GitHubSandboxAction as Action;
use ash_app_server_protocol::protocol::github::GitHubSandboxParams;
use ash_app_server_protocol::protocol::github::GitHubSandboxPort;
use ash_app_server_protocol::protocol::github::GitHubSandboxResult as Reply;
use ash_async_utils::CancellationToken;
use ash_http_client::HttpHeader;
use ash_http_client::OutboundNetworkSnapshot;
use ash_websocket_client::WebSocketClientConfig;
use ash_websocket_client::WebSocketClientError;
use ash_websocket_client::WebSocketConnection;
use ash_websocket_client::WebSocketConnector;
use ash_websocket_client::WebSocketLimits;
use ash_websocket_client::WebSocketMessage;
use ash_websocket_client::WebSocketRequest;
use futures::SinkExt;
use futures::StreamExt;
use github::SandboxAction;
use github::SandboxResult;
use std::collections::BTreeMap;
use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::Request;
use tokio_tungstenite::tungstenite::handshake::server::Response;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_util::sync::CancellationToken as Stop;

const MAX_PAYLOAD: NonZeroUsize = NonZeroUsize::new(8 << 20).unwrap();

#[derive(Debug, Default)]
pub(super) struct Relays {
    lifetime: Stop,
    active: Mutex<BTreeMap<String, Stop>>,
}

impl Relays {
    pub(super) fn close_all(&self) {
        self.lifetime.cancel();
    }

    fn close(&self, id: &str) {
        if let Some(stop) = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id)
        {
            stop.cancel();
        }
    }

    async fn attach(self: &Arc<Self>, upstream: WebSocketConnection) -> Result<Reply, RpcError> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| failed())?;
        let port = listener.local_addr().map_err(|_| failed())?.port();
        let id = nonce()?;
        let path = format!("/{}", nonce()?);
        let url = format!("ws://127.0.0.1:{port}{path}");
        let stop = self.lifetime.child_token();
        {
            let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if active.len() >= 16 || stop.is_cancelled() {
                return Err(failed());
            }
            active.insert(id.clone(), stop.clone());
        }
        let owner = Arc::downgrade(self);
        let key = id.clone();
        tokio::spawn(async move {
            tokio::select! {
                () = stop.cancelled() => {},
                () = async {
                    if let Ok(Some(local)) = timeout(Duration::from_secs(60), accept(listener, &path)).await {
                        bridge(local, upstream).await;
                    }
                } => {},
            }
            if let Some(owner) = owner.upgrade() {
                owner.close(&key);
            }
        });
        Ok(Reply::Opened { id, url })
    }
}

impl Drop for Relays {
    fn drop(&mut self) {
        self.close_all();
    }
}

fn nonce() -> Result<String, RpcError> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| failed())?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

fn failed() -> RpcError {
    github_error(github::Error::OperationFailed(
        "Desktop relay failed".into(),
    ))
}

async fn accept(listener: TcpListener, path: &str) -> Option<WebSocketStream<TcpStream>> {
    let host = listener.local_addr().ok()?.to_string();
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_PAYLOAD.get()))
        .max_frame_size(Some(MAX_PAYLOAD.get()));
    loop {
        let (tcp, _) = listener.accept().await.ok()?;
        let handshake = tokio_tungstenite::accept_hdr_async_with_config(
            tcp,
            |request: &Request, mut response: Response| {
                if request.uri().path() != path
                    || request.uri().query().is_some()
                    || request.headers().get("host").and_then(|v| v.to_str().ok())
                        != Some(host.as_str())
                    || request
                        .headers()
                        .get("sec-websocket-protocol")
                        .and_then(|v| v.to_str().ok())
                        != Some("binary")
                {
                    let mut error = tokio_tungstenite::tungstenite::http::Response::new(None);
                    *error.status_mut() =
                        tokio_tungstenite::tungstenite::http::StatusCode::NOT_FOUND;
                    return Err(error);
                }
                response.headers_mut().insert(
                    "sec-websocket-protocol",
                    tokio_tungstenite::tungstenite::http::HeaderValue::from_static("binary"),
                );
                Ok(response)
            },
            Some(config),
        );
        if let Ok(Ok(socket)) = timeout(Duration::from_secs(3), handshake).await {
            return Some(socket);
        }
    }
}

// Await each write before reading again. A stalled peer cannot accumulate a queue of frames.
async fn bridge(mut local: WebSocketStream<TcpStream>, mut upstream: WebSocketConnection) {
    loop {
        tokio::select! {
            message = local.next() => {
                let outgoing = match message {
                    Some(Ok(Message::Binary(data))) => WebSocketMessage::Binary(data.to_vec()),
                    Some(Ok(Message::Text(data))) => WebSocketMessage::Text(data.to_string()),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break,
                };
                if upstream.send(outgoing).await.is_err() { break; }
            }
            message = upstream.receive() => {
                let outgoing = match message {
                    Ok(WebSocketMessage::Binary(data)) => Message::Binary(data.into()),
                    Ok(WebSocketMessage::Text(data)) => Message::Text(data.into()),
                    Ok(WebSocketMessage::Ping(_) | WebSocketMessage::Pong(_)) => continue,
                    _ => break,
                };
                if local.send(outgoing).await.is_err() { break; }
            }
        }
    }
    let _ = timeout(Duration::from_secs(1), local.close(None)).await;
}

fn private_target(address: &str, port: u16, machine: &str) -> Option<String> {
    let (uuid, region) = machine.split_once('.')?;
    if uuid.len() != 36
        || !uuid.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_uppercase()
            }
        })
        || !(1..=63).contains(&region.len())
        || region.starts_with('-')
        || region.ends_with('-')
        || !region
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return None;
    }
    let host = format!("{uuid}--{port}.{region}.adcproxy.io");
    let expected = format!("https://{host}");
    (address == expected || address == format!("{expected}/")).then(|| format!("wss://{host}/"))
}

fn item(port: github::SandboxPort) -> GitHubSandboxPort {
    GitHubSandboxPort {
        port: port.port,
        url: port.url,
    }
}

pub(super) async fn execute(
    processor: &GitHubRequestProcessor,
    connection: &ConnectionState,
    network: Option<OutboundNetworkSnapshot>,
    params: GitHubSandboxParams,
    cancellation: &CancellationToken,
) -> Result<Reply, RpcError> {
    let environment = &params.environment_id;
    let action = match params.action {
        Action::Close { id } => {
            connection.sandbox_relays.close(&id);
            return Ok(Reply::Done);
        }
        Action::Open { .. }
            if network.is_none()
                || !matches!(
                    connection.authority,
                    ConnectionAuthority::Client | ConnectionAuthority::ProductHost
                ) =>
        {
            return Ok(Reply::Unsupported);
        }
        Action::Environment => SandboxAction::Environment,
        Action::List | Action::Open { .. } => SandboxAction::List,
        Action::Forward { port } => SandboxAction::Forward(port),
        Action::Stop { port } => SandboxAction::Stop(port),
    };
    let client = processor
        .selected_client(cancellation, &params.account_id)
        .await?;
    let response = client
        .sandbox(environment, action)
        .await
        .map_err(github_error)?;
    if let Action::Open { port, machine } = params.action {
        let Some(network) = network else {
            return Ok(Reply::Unsupported);
        };
        let SandboxResult::Ports(ports) = response else {
            return Err(failed());
        };
        let listed = |number| {
            ports
                .iter()
                .find(|p| p.port == number)
                .and_then(|p| private_target(&p.url, number, &machine))
        };
        let Some(target) = listed(port) else {
            return Ok(Reply::NotForwarded);
        };
        if !matches!(port, 6080 | 6081) || listed(6080).is_none() {
            return Ok(Reply::NotForwarded);
        }
        let SandboxResult::Environment(features) = client
            .sandbox(environment, SandboxAction::Environment)
            .await
            .map_err(github_error)?
        else {
            return Err(failed());
        };
        if !features.iter().any(|s| s == "desktop-preview")
            || (port == 6081 && !features.iter().any(|s| s == "desktop-control"))
        {
            return Ok(Reply::Unsupported);
        }
        let credential = processor
            .credentials()
            .token(client.authorization())
            .await
            .map_err(github_authentication_error)?;
        let token = std::str::from_utf8(credential.expose()).map_err(|_| failed())?;
        let request = WebSocketRequest::new(
            target,
            vec![
                HttpHeader::new("Authorization", format!("Bearer {token}")),
                HttpHeader::new("Sec-WebSocket-Protocol", "binary"),
            ],
        )
        .map_err(|_| failed())?;
        let connector = WebSocketConnector::new(network).with_config(
            WebSocketClientConfig::new()
                .with_limits(WebSocketLimits::new(MAX_PAYLOAD, MAX_PAYLOAD)),
        );
        let connected = tokio::select! {
            _ = cancellation.cancelled() => return Err(github_error(github::Error::Cancelled)),
            () = connection.sandbox_relays.lifetime.cancelled() => return Err(github_error(github::Error::Cancelled)),
            result = timeout(Duration::from_secs(20), connector.connect(request)) => result.map_err(|_| github_error(github::Error::TimedOut))?,
        };
        return match connected {
            Ok((upstream, _)) => connection.sandbox_relays.attach(upstream).await,
            Err(WebSocketClientError::HandshakeRejected(401 | 403)) => Ok(Reply::Unauthorized),
            Err(WebSocketClientError::HandshakeRejected(404)) => Ok(Reply::NotForwarded),
            Err(WebSocketClientError::HandshakeRejected(502)) => Ok(Reply::NotListening),
            Err(_) => Err(failed()),
        };
    }
    Ok(match response {
        SandboxResult::Environment(features) => Reply::Environment { features },
        SandboxResult::Ports(ports) => Reply::Ports {
            ports: ports.into_iter().map(item).collect(),
        },
        SandboxResult::Forwarded(port) => Reply::Forwarded { item: item(port) },
        SandboxResult::Stopped => Reply::Done,
    })
}

#[cfg(test)]
#[path = "sandbox_tests.rs"]
mod tests;
