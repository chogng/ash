use std::fmt;

/// A safe failure produced while configuring or executing a raw HTTP request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HttpClientError {
    InvalidRequest(String),
    InvalidConfiguration(String),
    Transport(String),
    Connection(HttpConnectionFailure),
    /// The configured body bound was exceeded; replaying cannot raise that bound.
    ResponseTooLarge,
    /// The complete redirect chain exhausted its configured hop bound.
    RedirectLimitExceeded,
}

/// The failed stage of a connection attempt, without peer addresses or credentials.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HttpConnectionFailure {
    Dns,
    /// Every DNS answer is in the benchmark range used by synthetic DNS proxies.
    SyntheticDns,
    Proxy,
    Tls,
    CertificateConfiguration,
    Connect,
    Timeout,
}

impl fmt::Display for HttpConnectionFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Dns => "DNS lookup failed",
            Self::SyntheticDns => "DNS returned only reserved synthetic addresses",
            Self::Proxy => "proxy connection or tunnel failed",
            Self::Tls => "TLS certificate or handshake failed",
            Self::CertificateConfiguration => "system certificate verifier could not be created",
            Self::Connect => "connection failed",
            Self::Timeout => "connection timed out",
        })
    }
}

impl fmt::Display for HttpClientError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(message) => write!(formatter, "invalid HTTP request: {message}"),
            Self::InvalidConfiguration(message) => {
                write!(formatter, "invalid HTTP client configuration: {message}")
            }
            Self::Transport(message) => write!(formatter, "HTTP transport failed: {message}"),
            Self::Connection(failure) => write!(formatter, "HTTP connection failed: {failure}"),
            Self::ResponseTooLarge => formatter
                .write_str("HTTP transport failed: response body exceeded configured limit"),
            Self::RedirectLimitExceeded => {
                formatter.write_str("HTTP transport failed: redirect limit exceeded")
            }
        }
    }
}

impl std::error::Error for HttpClientError {}
