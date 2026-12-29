//! Wire types for execution environments, authorization results and credential declarations.
//! Transport, host matching and access to the process environment belong to their consumers.

mod domains;

pub use domains::NetworkDomainPermission;
pub use domains::NetworkDomainPermissionEntry;
pub use domains::NetworkDomainPermissions;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;

/// Restrictions an execution environment supplies to its controller.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentNetworkPolicy {
    /// Requiring a proxy never grants direct network access.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub requires_proxy: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub transparent_tcp: bool,
    pub domains: Option<NetworkDomainPermissions>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_domains: Vec<String>,
    pub unix_sockets: Option<NetworkUnixSocketPermissions>,
    pub allow_upstream_proxy: bool,
    pub dangerously_allow_all_unix_sockets: bool,
    /// An absent value inherits the controller's setting. False explicitly restricts it.
    pub allow_local_binding: Option<bool>,
    pub managed_allowed_domains_only: bool,
}

/// Paths must survive transport verbatim so the executor can apply its own path rules.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(transparent)]
pub struct NetworkUnixSocketPermissions {
    pub entries: BTreeMap<String, NetworkUnixSocketPermission>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkUnixSocketPermission {
    Allow,
    Deny,
}

/// Protocols the execution host can report for an observed request.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkProtocol {
    Http,
    /// An HTTP/1.1 upgrade to a full-duplex, unencrypted WebSocket.
    #[serde(rename = "ws")]
    WebSocket,
    HttpsConnect,
    Socks5Tcp,
}

impl NetworkProtocol {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Http => "http",
            Self::WebSocket => "ws",
            Self::HttpsConnect => "https_connect",
            Self::Socks5Tcp => "socks5_tcp",
        }
    }
}

/// Both outcomes block the current connection. Only an explicit grant permits a dial.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkPolicyDecision {
    Deny,
    Ask,
}

impl NetworkPolicyDecision {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Deny => "deny",
            Self::Ask => "ask",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkDecisionSource {
    BaselinePolicy,
    ModeGuard,
    ProxyState,
    Decider,
}

impl NetworkDecisionSource {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BaselinePolicy => "baseline_policy",
            Self::ModeGuard => "mode_guard",
            Self::ProxyState => "proxy_state",
            Self::Decider => "decider",
        }
    }
}

/// Describes credential sources and authorized destinations without reading any secrets.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct CredentialProviderConfig {
    pub env: Vec<String>,
    pub patterns: Vec<String>,
    pub url_prefixes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url_prefix_from_env: Option<String>,
    pub auth: Vec<CredentialAuthMethod>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prefix: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CredentialAuthMethod {
    Bearer,
    Token,
    Basic,
    Header,
}

#[cfg(test)]
mod tests;
