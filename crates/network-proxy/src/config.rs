//! Trusted, execution-scoped settings. No settings are read from the child process.

use crate::EnvironmentNetworkPolicy;
use crate::NetworkDomainPermissions;
use crate::NetworkProtocol;
use crate::NetworkRequest;
use crate::TcpUpstreamProxy;
use crate::address::restriction_ip;
use crate::decision::BlockReason;
use crate::domain_matcher::DomainRules;
use crate::domain_matcher::local_literal;
use crate::is_non_public_ip;
use std::io;
use std::net::IpAddr;
use std::net::SocketAddr;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum NetworkMode {
    #[default]
    Full,
    /// Only allow inspectable HTTP requests with read-only methods.
    Limited,
}

impl NetworkMode {
    pub fn allows_method(self, method: &str) -> bool {
        match self {
            Self::Full => true,
            Self::Limited => matches!(method, "GET" | "HEAD" | "OPTIONS"),
        }
    }
}

/// A host may supply static grants or delegate each destination to its own decider.
/// Static grants cover every port on the host. Use a decider for port-specific permissions.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct NetworkProxyConfig {
    pub mode: NetworkMode,
    /// A mandatory HTTP CONNECT gateway selected by the trusted execution host.
    pub tcp_upstream_proxy: Option<TcpUpstreamProxy>,
    /// Without a list the host decides every request, including literal addresses.
    /// With a list, local destinations always require explicit entries.
    pub domains: Option<NetworkDomainPermissions>,
    /// These destinations require a decision even when already on the allowlist.
    pub review_domains: Vec<String>,
    /// A decider may review existing grants but cannot add new destinations.
    pub managed_allowed_domains_only: bool,
}

impl TryFrom<EnvironmentNetworkPolicy> for NetworkProxyConfig {
    type Error = io::Error;

    fn try_from(policy: EnvironmentNetworkPolicy) -> io::Result<Self> {
        Self::from_environment_policy(policy, None)
    }
}

impl NetworkProxyConfig {
    /// An environment may permit a gateway. Only the controller supplies its address.
    pub fn from_environment_policy(
        policy: EnvironmentNetworkPolicy,
        tcp_upstream_proxy: Option<TcpUpstreamProxy>,
    ) -> io::Result<Self> {
        if tcp_upstream_proxy.is_some() && !policy.allow_upstream_proxy {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "upstream proxy forbidden by environment policy",
            ));
        }
        if policy.transparent_tcp
            || policy.dangerously_allow_all_unix_sockets
            || policy.allow_local_binding == Some(true)
            || policy
                .unix_sockets
                .as_ref()
                .is_some_and(|rules| !rules.entries.is_empty())
        {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "unsupported execution network policy",
            ));
        }
        Ok(Self {
            tcp_upstream_proxy,
            // Imported policies always enforce the local-address restriction.
            domains: Some(policy.domains.unwrap_or_default()),
            review_domains: policy.review_domains,
            managed_allowed_domains_only: policy.managed_allowed_domains_only,
            mode: NetworkMode::Full,
        })
    }
}

pub(crate) enum Admission {
    Allow,
    Review,
}

pub(crate) struct Policy {
    pub(crate) mode: NetworkMode,
    pub(crate) tcp_upstream_proxy: Option<TcpUpstreamProxy>,
    rules: DomainRules,
    restrict_local: bool,
    fixed: bool,
}

fn points_at_loopback(ip: IpAddr) -> bool {
    let ip = restriction_ip(ip);
    ip.is_loopback() || ip.is_unspecified()
}

impl Policy {
    pub(crate) fn compile(config: &NetworkProxyConfig) -> io::Result<Self> {
        Ok(Self {
            mode: config.mode,
            tcp_upstream_proxy: config.tcp_upstream_proxy,
            rules: DomainRules::new(config.domains.as_ref(), &config.review_domains)?,
            restrict_local: config.domains.is_some(),
            fixed: config.managed_allowed_domains_only,
        })
    }

    pub(crate) fn check_target(
        &self,
        request: &NetworkRequest,
        proxy_port: u16,
    ) -> Result<Admission, BlockReason> {
        if self.mode == NetworkMode::Limited {
            match request.protocol() {
                NetworkProtocol::HttpsConnect => return Err(BlockReason::MitmRequired),
                NetworkProtocol::Socks5Tcp if request.port() == 443 => {
                    return Err(BlockReason::MitmRequired);
                }
                NetworkProtocol::Socks5Tcp | NetworkProtocol::WebSocket => {
                    return Err(BlockReason::MethodNotAllowed);
                }
                NetworkProtocol::Http => {
                    if !request
                        .method()
                        .is_some_and(|method| self.mode.allows_method(method))
                    {
                        return Err(BlockReason::MethodNotAllowed);
                    }
                }
            }
        }
        let host = request.host();
        if self.rules.denies(host) {
            return Err(BlockReason::Denied);
        }
        if let Some(proxy) = self.tcp_upstream_proxy
            && (host == "localhost"
                || host.ends_with(".localhost")
                || host
                    .parse()
                    .is_ok_and(|ip| !proxy.permits(SocketAddr::new(ip, request.port()))))
        {
            return Err(BlockReason::UpstreamRestricted);
        }
        let allowed = self.rules.allows(host);
        if (request.port() == proxy_port
            && (host == "localhost" || host.parse().is_ok_and(points_at_loopback)))
            || (self.restrict_local && local_literal(host) && !allowed)
        {
            return Err(BlockReason::NotAllowedLocal);
        }
        if !allowed && self.fixed {
            return Err(BlockReason::NotAllowed);
        }
        // A host grant alone must not turn an ordinary GET into a bidirectional tunnel.
        if !allowed || self.rules.reviews(host) || request.protocol() == NetworkProtocol::WebSocket
        {
            Ok(Admission::Review)
        } else {
            Ok(Admission::Allow)
        }
    }

    /// Check the entire answer before trying any address.
    pub(crate) fn check_addresses(
        &self,
        request: &NetworkRequest,
        proxy_port: u16,
        addresses: &[SocketAddr],
    ) -> Result<(), BlockReason> {
        let literal = request.host().parse::<IpAddr>().ok();
        for address in addresses {
            let ip = address.ip();
            if self
                .tcp_upstream_proxy
                .is_some_and(|proxy| !proxy.permits(*address))
            {
                return Err(BlockReason::UpstreamRestricted);
            }
            if (points_at_loopback(ip) && address.port() == proxy_port)
                || (is_non_public_ip(ip)
                    && literal != Some(ip)
                    && !(request.host() == "localhost" && ip.is_loopback()))
            {
                return Err(BlockReason::NotAllowedLocal);
            }
            self.check_address_rules(request, ip)?;
        }
        Ok(())
    }

    pub(crate) fn check_address_rules(
        &self,
        request: &NetworkRequest,
        ip: IpAddr,
    ) -> Result<(), BlockReason> {
        let host = ip.to_string();
        if self.rules.denies(&host) {
            return Err(BlockReason::Denied);
        }
        // A decision on a hostname alone cannot satisfy a review of a different
        // destination. The host must itself have gone through mandatory review.
        if self.rules.reviews(&host) && !self.rules.reviews(request.host()) {
            return Err(BlockReason::NotAllowed);
        }
        Ok(())
    }
}
