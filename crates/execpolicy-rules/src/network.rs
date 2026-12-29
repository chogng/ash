use crate::Decision;
use crate::Error;
use crate::Result;
use std::collections::BTreeMap;
use std::net::Ipv6Addr;
use std::num::NonZeroU16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NetworkRuleProtocol {
    Http,
    WebSocket,
    Https,
    Socks5Tcp,
    Socks5Udp,
}

impl NetworkRuleProtocol {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw {
            "http" => Ok(Self::Http),
            "ws" => Ok(Self::WebSocket),
            "https" | "https_connect" | "http-connect" => Ok(Self::Https),
            "socks5_tcp" => Ok(Self::Socks5Tcp),
            "socks5_udp" => Ok(Self::Socks5Udp),
            _ => Err(Error::InvalidRule(format!(
                "unknown network protocol {raw:?}"
            ))),
        }
    }

    pub fn as_policy_string(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::WebSocket => "ws",
            Self::Https => "https",
            Self::Socks5Tcp => "socks5_tcp",
            Self::Socks5Udp => "socks5_udp",
        }
    }
}

/// Split the authority before matching so a port is never interpreted as part
/// of a DNS suffix. Only bracketed IPv6 literals can carry a port.
pub fn parse_network_rule_host(input: &str) -> Result<(String, Option<u16>)> {
    let invalid = || Error::InvalidRule(format!("invalid network destination {input:?}"));
    let authority = input.trim();
    let parse_port = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| s.parse::<NonZeroU16>().ok())
            .flatten()
            .map(NonZeroU16::get)
            .ok_or_else(invalid)
    };
    if let Some(inner) = authority.strip_prefix('[') {
        let (address, remainder) = inner.split_once(']').ok_or_else(invalid)?;
        let address = address.parse::<Ipv6Addr>().map_err(|_| invalid())?;
        let port = match remainder {
            "" => None,
            _ => Some(parse_port(
                remainder.strip_prefix(':').ok_or_else(invalid)?,
            )?),
        };
        return Ok((address.to_string(), port));
    }
    if let Ok(address) = authority.parse::<Ipv6Addr>() {
        return Ok((address.to_string(), None));
    }
    let (name, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(parse_port(port)?)),
        None => (authority, None),
    };
    let name = name.strip_suffix('.').unwrap_or(name);
    if name.split('.').any(|label| {
        label.is_empty()
            || !label
                .chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
    }) {
        return Err(invalid());
    }
    Ok((name.to_ascii_lowercase(), port))
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct NetworkRule {
    pub host: String,
    pub protocol: NetworkRuleProtocol,
    pub decision: Decision,
    pub justification: Option<String>,
}

impl NetworkRule {
    pub(super) fn new(
        authority: &str,
        protocol: NetworkRuleProtocol,
        decision: Decision,
        justification: Option<String>,
    ) -> Result<Self> {
        let (host, _) = parse_network_rule_host(authority)?;
        if justification.as_ref().is_some_and(|s| s.trim().is_empty()) {
            return Err(Error::InvalidRule(
                "a network justification cannot be blank".into(),
            ));
        }
        Ok(Self {
            host,
            protocol,
            decision,
            justification,
        })
    }
}

pub(super) fn compile_domains(rules: &[NetworkRule]) -> (Vec<String>, Vec<String>) {
    let mut effective = BTreeMap::new();
    for entry in rules {
        match entry.decision {
            Decision::Allow | Decision::Forbidden => {
                effective.insert(&entry.host, entry.decision);
            }
            Decision::Prompt | Decision::PromptUser => {}
        }
    }
    let mut permitted = Vec::new();
    let mut blocked = Vec::new();
    for (name, decision) in effective {
        if decision == Decision::Allow {
            permitted.push(name.clone());
        } else {
            blocked.push(name.clone());
        }
    }
    (permitted, blocked)
}
