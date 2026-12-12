//! One authenticated HTTP/3 connection multiplexes independent TCP targets.
//! The caller controls proxy policy, credential rotation and reconnection.
//! Each CONNECT stays on the connection where it started.

mod client;
mod config;
mod forward;
mod stream;
mod transport;

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

use http::StatusCode;

pub use client::ConnectionState;
pub use client::ProxyClient;
pub use config::ConnectTarget;
pub use config::Credentials;
pub use config::ProxyConfig;
pub use forward::ForwardEvent;
pub use forward::LocalForward;
pub use stream::TunnelStream;

/// Stable, credential-safe failures; raw peer messages and header values are excluded.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    InvalidInput(&'static str),
    #[error("proxy origin is not approved")]
    UntrustedProxy,
    #[error("TLS configuration failed")]
    TlsConfiguration,
    #[error("proxy name resolution failed")]
    Resolution,
    #[error("proxy connection failed")]
    Connection,
    #[error("proxy connection timed out")]
    ConnectionTimeout,
    #[error("CONNECT response timed out")]
    RequestTimeout,
    #[error("CONNECT rejected with HTTP {0}")]
    Rejected(StatusCode),
    #[error("proxy is draining")]
    Draining,
    #[error("proxy rejected CONNECT before processing it")]
    RequestRejected,
    #[error("HTTP/3 transport failed")]
    Transport,
    #[error("proxy client is closed")]
    Closed,
    #[error("operation cancelled")]
    Cancelled,
    #[error("local TCP I/O failed")]
    LocalIo,
    #[error("tunnel task failed")]
    Task,
}

pub type Result<T> = std::result::Result<T, Error>;
