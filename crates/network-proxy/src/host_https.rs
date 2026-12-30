//! Host-owned routing for reviewed HTTPS tunnels. No route is selected by the child.

use crate::NetworkRequest;
use crate::address::restriction_ip;
use crate::config::Policy;
use crate::decision::BlockReason;
use crate::tcp_upstream;
use crate::tcp_upstream::Upstream;
use ash_http_client::HttpClientConfig;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::ProxyPolicy;
use hyper::Uri;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::connect::dns::Name;
use hyper_util::client::legacy::connect::proxy::SocksV5;
use hyper_util::client::proxy::matcher::Intercept;
use hyper_util::client::proxy::matcher::Matcher;
use std::io;
use std::net::IpAddr;
use std::net::SocketAddr;
use tokio::net::TcpStream;
use tokio_util::either::Either;
use tower_service::Service;

#[path = "host_tls.rs"]
mod tls;
#[path = "host_tun.rs"]
mod tun;
pub(crate) use tls::check_client_hello;

pub(crate) struct HostHttps {
    proxies: Matcher,
    tls: OutboundNetworkSnapshot,
}

impl HostHttps {
    pub(crate) fn new() -> io::Result<Self> {
        Ok(Self {
            proxies: Matcher::from_system(),
            tls: OutboundNetworkSnapshot::new(
                HttpClientConfig::new().with_proxy_policy(ProxyPolicy::Direct),
            )
            .map_err(io::Error::other)?,
        })
    }

    pub(crate) async fn route<'a>(
        &'a self,
        request: &'a NetworkRequest,
        listener: u16,
        addresses: &[SocketAddr],
        policy: &Policy,
    ) -> Result<Route<'a>, BlockReason> {
        let name = request.host();
        if !public_name(name) || addresses.is_empty() {
            return Err(BlockReason::NotAllowedLocal);
        }
        let uri = Uri::builder()
            .scheme("https")
            .authority(request.authority())
            .path_and_query("/")
            .build()
            .map_err(|_| BlockReason::NotAllowed)?;
        let proxy = self.proxies.intercept(&uri);
        if addresses.iter().all(|addr| tun::synthetic(addr.ip())) {
            // Never send a synthetic IP to a gateway. With no gateway, require
            // evidence that the OS routes every answer through a local tunnel.
            for addr in addresses {
                policy.check_address_rules(request, addr.ip())?;
            }
            if proxy.is_none() {
                return tun::Tunnel::verify(addresses)
                    .await
                    .map(Route::Tunnel)
                    .ok_or(BlockReason::NotAllowedLocal);
            }
        } else {
            // This also rejects mixed synthetic/public and synthetic/private answers.
            policy.check_addresses(request, listener, addresses)?;
        }
        match proxy {
            Some(proxy) => Ok(Route::Proxy(Gateway {
                proxy,
                tls: &self.tls,
                listener,
                name,
            })),
            None => Ok(Route::Direct),
        }
    }
}

fn public_name(host: &str) -> bool {
    // NetworkRequest has already normalized the name and checked label lengths.
    host.parse::<IpAddr>().is_err()
        && host.rsplit_once('.').is_some_and(|(_, suffix)| {
            !matches!(
                suffix,
                "localhost"
                    | "local"
                    | "internal"
                    | "home"
                    | "lan"
                    | "invalid"
                    | "test"
                    | "example"
                    | "arpa"
                    | "onion"
            )
        })
        && host
            .split('.')
            .all(|label| !label.starts_with('-') && !label.ends_with('-') && !label.contains('_'))
}

pub(super) enum Route<'a> {
    Direct,
    Tunnel(tun::Tunnel),
    Proxy(Gateway<'a>),
}

impl Route<'_> {
    pub(super) async fn connect(self, checked: &[SocketAddr]) -> io::Result<Upstream> {
        match self {
            Self::Direct => tcp_upstream::connect(None, checked).await,
            Self::Tunnel(tunnel) => tunnel.connect().await.map(Either::Left),
            Self::Proxy(gateway) => gateway.connect(checked).await,
        }
    }
}

pub(super) struct Gateway<'a> {
    proxy: Intercept,
    tls: &'a OutboundNetworkSnapshot,
    listener: u16,
    name: &'a str,
}

impl Gateway<'_> {
    // Only an explicitly selected host proxy may resolve the original name.
    // Never fall back to direct access after a gateway refusal.
    async fn connect(&self, checked: &[SocketAddr]) -> io::Result<Upstream> {
        let proxy = &self.proxy;
        let invalid = || io::Error::other("invalid host HTTPS proxy");
        let target = format!("{}:443", self.name);
        let uri = proxy.uri();
        let host = uri.host().ok_or_else(invalid)?.trim_matches(['[', ']']);
        let scheme = uri.scheme_str().ok_or_else(invalid)?;
        let default_port = match scheme {
            "http" => 80,
            "https" => 443,
            "socks5" | "socks5h" => 1080,
            _ => return Err(invalid()),
        };
        let port = uri.port_u16().unwrap_or(default_port);
        let endpoints = tokio::net::lookup_host((host, port))
            .await?
            .collect::<Vec<_>>();
        if port == 0
            || (port == 443 && host.eq_ignore_ascii_case(self.name))
            || endpoints.iter().any(|addr| {
                let ip = restriction_ip(addr.ip());
                ip.is_unspecified()
                    || ip.is_multicast()
                    || (ip.is_loopback() && port == self.listener)
                    || checked
                        .iter()
                        .any(|item| port == item.port() && ip == restriction_ip(item.ip()))
            })
        {
            return Err(invalid());
        }
        if matches!(scheme, "socks5" | "socks5h") {
            return self.connect_socks(endpoints).await;
        }
        let stream = TcpStream::connect(endpoints.as_slice()).await?;
        let auth = proxy.basic_auth();
        let tunnel = if scheme == "https" {
            let stream = self
                .tls
                .connect_tls(host, stream)
                .await
                .map_err(io::Error::other)?;
            tcp_upstream::tunnel(stream, &target, auth).await?
        } else {
            tcp_upstream::tunnel(stream, &target, auth).await?
        };
        Ok(Either::Right(tunnel))
    }

    async fn connect_socks(&self, endpoints: Vec<SocketAddr>) -> io::Result<Upstream> {
        // Only TCP establishment may fail over. Never retry a SOCKS refusal.
        let mut transport = HttpConnector::new_with_resolver(GatewayAddresses(endpoints));
        transport.set_connect_timeout(Some(crate::server::HANDSHAKE_TIMEOUT));
        // No explicit port: keep each validated socket address, including its port.
        let mut connector = SocksV5::new(Uri::from_static("http://proxy.invalid/"), transport);
        if let Some((user, password)) = self.proxy.raw_auth() {
            connector = connector.with_auth(user.into(), password.into());
        }
        let destination = format!("https://{}:443/", self.name)
            .parse()
            .map_err(io::Error::other)?;
        let stream = connector
            .call(destination)
            .await
            .map_err(io::Error::other)?;
        Ok(Either::Left(stream.into_inner()))
    }
}

// Give Hyper the checked addresses without a second DNS lookup.
#[derive(Clone)]
struct GatewayAddresses(Vec<SocketAddr>);

impl Service<Name> for GatewayAddresses {
    type Response = std::vec::IntoIter<SocketAddr>;
    type Error = std::convert::Infallible;
    type Future = std::future::Ready<Result<Self::Response, Self::Error>>;

    fn poll_ready(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), Self::Error>> {
        std::task::Poll::Ready(Ok(()))
    }

    fn call(&mut self, _: Name) -> Self::Future {
        std::future::ready(Ok(std::mem::take(&mut self.0).into_iter()))
    }
}

#[cfg(test)]
#[path = "host_https_tests.rs"]
mod tests;
