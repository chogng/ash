//! TLS, HTTP/3 session negotiation and authority-form CONNECT requests.

use crate::ConnectTarget;
use crate::Credentials;
use crate::Error;
use crate::ProxyConfig;
use crate::Result;
use bytes::Bytes;
use h3::error::Code;
use h3::error::StreamError;
use http::Method;
use http::Request;
use quinn::ClientConfig;
use quinn::Endpoint;
use quinn::TransportConfig;
use quinn::crypto::rustls::QuicClientConfig;
use rustls::RootCertStore;
use std::net::Ipv4Addr;
use std::net::Ipv6Addr;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::lookup_host;
use tokio::time::Instant;
use tokio::time::timeout;
use url::Host;

pub(super) type Sender = h3::client::SendRequest<h3_quinn::OpenStreams, Bytes>;
pub(super) type Stream = h3::client::RequestStream<h3_quinn::BidiStream<Bytes>, Bytes>;

pub(super) struct Transport {
    pub endpoint: Endpoint,
    pub http: h3::client::Connection<h3_quinn::Connection, Bytes>,
}

fn client_config(roots: RootCertStore) -> Result<ClientConfig> {
    let provider = rustls::crypto::aws_lc_rs::default_provider();
    let mut tls = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| Error::TlsConfiguration)?
        .with_root_certificates(roots)
        .with_no_client_auth();
    tls.alpn_protocols.push(b"h3".to_vec());
    let quic = QuicClientConfig::try_from(tls).map_err(|_| Error::TlsConfiguration)?;
    let mut client = ClientConfig::new(Arc::new(quic));
    let mut settings = TransportConfig::default();
    settings
        .keep_alive_interval(Some(Duration::from_secs(10)))
        .max_idle_timeout(Some(
            Duration::from_secs(30)
                .try_into()
                .map_err(|_| Error::TlsConfiguration)?,
        ));
    client.transport_config(Arc::new(settings));
    Ok(client)
}

pub(super) async fn dial(config: ProxyConfig) -> Result<(Transport, Sender)> {
    let started = Instant::now();
    let name = match config.origin.host().ok_or(Error::Resolution)? {
        Host::Domain(domain) => domain.to_owned(),
        Host::Ipv4(ip) => ip.to_string(),
        Host::Ipv6(ip) => ip.to_string(),
    };
    let port = config
        .origin
        .port_or_known_default()
        .ok_or(Error::Resolution)?;
    let mut candidates = lookup_host((name.as_str(), port))
        .await
        .map_err(|_| Error::Resolution)?
        .collect::<Vec<_>>()
        .into_iter();
    let client = client_config(config.roots)?;
    let mut failure = Error::Resolution;
    while let Some(remote) = candidates.next() {
        // Give a silent address only its share of the remaining handshake
        // deadline so a later address family still has a chance to connect.
        let remaining = config.connect_timeout.saturating_sub(started.elapsed());
        let budget = remaining / (candidates.len() as u32 + 1);
        match timeout(budget, handshake(remote, &name, client.clone())).await {
            Ok(Ok(pair)) => return Ok(pair),
            Ok(Err(error)) => failure = error,
            Err(_) => failure = Error::ConnectionTimeout,
        }
    }
    Err(failure)
}

async fn handshake(
    remote: SocketAddr,
    name: &str,
    client: ClientConfig,
) -> Result<(Transport, Sender)> {
    let local = match remote {
        SocketAddr::V4(_) => SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)),
        SocketAddr::V6(_) => SocketAddr::from((Ipv6Addr::UNSPECIFIED, 0)),
    };
    let endpoint = Endpoint::client(local).map_err(|_| Error::Connection)?;
    let connection = endpoint
        .connect_with(client, remote, name)
        .map_err(|_| Error::Connection)?
        .await
        .map_err(|_| Error::Connection)?;
    let (http, sender) = h3::client::new(h3_quinn::Connection::new(connection))
        .await
        .map_err(|_| Error::Transport)?;
    Ok((Transport { endpoint, http }, sender))
}

fn opening_error(error: StreamError) -> Error {
    match error {
        StreamError::RemoteClosing { .. } => Error::Draining,
        StreamError::RemoteTerminate {
            code: Code::H3_REQUEST_REJECTED,
            ..
        } => Error::RequestRejected,
        _ => Error::Transport,
    }
}

pub(super) async fn connect(
    mut sender: Sender,
    target: ConnectTarget,
    credentials: Credentials,
) -> Result<Stream> {
    // Ordinary CONNECT uses only :authority, with no scheme, path or body.
    let mut request = Request::new(());
    *request.method_mut() = Method::CONNECT;
    *request.uri_mut() = target.0.into();
    *request.headers_mut() = credentials.headers;
    let mut stream = sender.send_request(request).await.map_err(opening_error)?;
    loop {
        let status = stream
            .recv_response()
            .await
            .map_err(opening_error)?
            .status();
        if status.is_success() {
            return Ok(stream);
        }
        if !status.is_informational() {
            return Err(Error::Rejected(status));
        }
    }
}
