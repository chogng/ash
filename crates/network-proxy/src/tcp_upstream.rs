//! An explicit, execution-host-owned HTTP CONNECT route for checked TCP destinations.

use crate::address::restriction_ip;
use crate::is_non_public_ip;
use bytes::Bytes;
use http_body_util::Empty;
use hyper::Method;
use hyper::Request;
use hyper::client::conn::http1;
use hyper::header;
use hyper::upgrade::Upgraded;
use hyper_util::rt::TokioIo;
use std::io;
use std::net::SocketAddr;
use std::str::FromStr;
use tokio::io::AsyncRead;
use tokio::io::AsyncWrite;
use tokio::net::TcpStream;
use tokio_util::either::Either;

pub(crate) type Upstream = Either<TcpStream, TokioIo<Upgraded>>;

/// A trusted gateway address. No URL credentials, environment lookup or bypass list.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TcpUpstreamProxy(SocketAddr);

impl FromStr for TcpUpstreamProxy {
    type Err = io::Error;

    fn from_str(value: &str) -> io::Result<Self> {
        let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "expected a proxy IP:port");
        let endpoint = value.parse::<SocketAddr>().map_err(|_| invalid())?;
        let ip = restriction_ip(endpoint.ip());
        if value.contains('%')
            || endpoint.port() == 0
            || ip.is_unspecified()
            || ip.is_multicast()
            || matches!(ip, std::net::IpAddr::V4(ip) if ip.is_broadcast())
        {
            return Err(invalid());
        }
        Ok(Self(endpoint))
    }
}

impl TcpUpstreamProxy {
    pub(crate) fn conflicts_with_listener(self, port: u16) -> bool {
        self.0.port() == port && restriction_ip(self.0.ip()).is_loopback()
    }

    pub(crate) fn permits(self, target: SocketAddr) -> bool {
        // A local address behind a gateway can identify a different machine.
        !is_non_public_ip(target.ip())
            && !(target.port() == self.0.port()
                && restriction_ip(target.ip()) == restriction_ip(self.0.ip()))
    }
}

pub(crate) async fn tunnel(
    transport: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
    authority: &str,
    authorization: Option<&header::HeaderValue>,
) -> io::Result<TokioIo<Upgraded>> {
    let (mut client, driver) = http1::Builder::new()
        .max_buf_size(32 * 1024)
        .handshake(TokioIo::new(transport))
        .await
        .map_err(io::Error::other)?;
    // The gateway only receives the host-selected authority and its own credentials.
    let mut request = Request::builder()
        .method(Method::CONNECT)
        .uri(authority)
        .header(header::HOST, authority);
    if let Some(value) = authorization {
        request = request.header(header::PROXY_AUTHORIZATION, value);
    }
    let request = request
        .body(Empty::<Bytes>::new())
        .map_err(io::Error::other)?;
    let establish = async {
        let response = client
            .send_request(request)
            .await
            .map_err(io::Error::other)?;
        if !response.status().is_success()
            || response.headers().contains_key(header::TRANSFER_ENCODING)
            || response.headers().contains_key(header::UPGRADE)
            || response
                .headers()
                .get(header::CONTENT_LENGTH)
                .is_some_and(|length| length != "0")
        {
            return Err(io::Error::other("upstream proxy rejected CONNECT"));
        }
        hyper::upgrade::on(response).await.map_err(io::Error::other)
    };
    // Keep the driver in this future. Cancellation or timeout drops the socket even
    // while the gateway is silent. Upgraded preserves bytes following the response.
    let (_, stream) = tokio::try_join!(
        async { driver.with_upgrades().await.map_err(io::Error::other) },
        establish
    )?;
    Ok(TokioIo::new(stream))
}

pub(crate) async fn connect(
    route: Option<TcpUpstreamProxy>,
    checked: &[SocketAddr],
) -> io::Result<Upstream> {
    match route {
        None => TcpStream::connect(checked).await.map(Either::Left),
        Some(proxy) => {
            // A failed CONNECT is final. Never retry directly or bypass a gateway refusal.
            let target = checked
                .first()
                .ok_or_else(|| io::Error::other("missing checked address"))?;
            let transport = TcpStream::connect(proxy.0).await?;
            tunnel(transport, &target.to_string(), None)
                .await
                .map(Either::Right)
        }
    }
}
