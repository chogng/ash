//! Execution-scoped authorization for HTTP, WebSocket, CONNECT and SOCKS5 traffic.
//!
//! Wire contracts live in `network_policy_types`. The `server` feature enables listeners
//! and forwarding. The host supplies policy and the sandbox enforces proxy-only access.

mod environment;
mod policy;
pub use environment::ProxyEnvironment;
pub use environment::is_managed_proxy_env_var;
pub use network_policy_types::CredentialAuthMethod;
pub use network_policy_types::CredentialProviderConfig;
pub use network_policy_types::EnvironmentNetworkPolicy;
pub use network_policy_types::NetworkDecisionSource;
pub use network_policy_types::NetworkDomainPermission;
pub use network_policy_types::NetworkDomainPermissionEntry;
pub use network_policy_types::NetworkDomainPermissions;
pub use network_policy_types::NetworkPolicyDecision;
pub use network_policy_types::NetworkProtocol;
pub use network_policy_types::NetworkUnixSocketPermission;
pub use network_policy_types::NetworkUnixSocketPermissions;

#[cfg(feature = "server")]
mod address;
#[cfg(feature = "server")]
mod config;
#[cfg(feature = "server")]
mod decision;
#[cfg(feature = "server")]
mod domain_matcher;
#[cfg(feature = "host-https")]
mod host_https;
#[cfg(feature = "server")]
mod http;
#[cfg(feature = "server")]
mod server;
#[cfg(feature = "server")]
mod socks;
#[cfg(feature = "server")]
mod tcp_upstream;
#[cfg(feature = "server")]
mod websocket;

pub use policy::NetworkDecision;
pub use policy::NetworkDecisionFuture;
pub use policy::NetworkPolicy;
pub use policy::NetworkPolicyHandle;
pub use policy::NetworkRequest;

#[cfg(feature = "server")]
pub use address::is_non_public_ip;
#[cfg(feature = "server")]
pub use config::NetworkMode;
#[cfg(feature = "server")]
pub use config::NetworkProxyConfig;
#[cfg(feature = "server")]
pub use decision::NetworkPolicyAuditEvent;
#[cfg(feature = "server")]
pub use decision::NetworkPolicyAuditObserver;
#[cfg(feature = "server")]
pub use domain_matcher::canonical_allow_pattern;
#[cfg(feature = "server")]
pub use domain_matcher::canonical_deny_pattern;
#[cfg(feature = "server")]
pub use domain_matcher::canonical_review_pattern;
#[cfg(feature = "server")]
pub use server::NetworkProxy;
#[cfg(feature = "server")]
pub use server::NetworkProxyBuilder;
#[cfg(feature = "server")]
pub use tcp_upstream::TcpUpstreamProxy;

#[cfg(all(test, feature = "server"))]
#[path = "proxy_tests.rs"]
mod tests;

#[cfg(feature = "server")]
mod tcp;
#[cfg(feature = "server")]
pub use tcp::TCP_CHUNK_BYTES;
#[cfg(feature = "server")]
pub use tcp::TcpAuthorization;
#[cfg(feature = "server")]
pub use tcp::TcpStreams;

#[cfg(all(test, feature = "server"))]
mod config_tests;
#[cfg(test)]
mod environment_tests;
