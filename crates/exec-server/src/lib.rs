//! Local and remote execution environments beneath the product business backend.

mod client;
mod environment;
pub mod execution;
mod file_transfer;
mod network_approval;
mod process;
#[cfg(feature = "local-sandbox")]
mod sandbox;
mod service_package;
mod ssh;
pub mod terminal;
mod transport;

pub use client::ConnectionAvailability;
pub use client::ExecClient;
pub use client::RemoteEndpoint;
pub use environment::ExecutionEnvironment;
pub use environment::LocalEnvironment;
#[cfg(feature = "local-sandbox")]
pub use sandbox::LocalSandbox;
pub use service_package::sync_service_package;
pub use ssh::SshEndpoint;
pub use transport::ExecListener;
pub use transport::serve_authenticated_stream;

use exec_server_protocol::ExecError;
use std::fmt;

#[derive(Debug)]
pub enum Error {
    Remote(ExecError),
    Transport(std::io::Error),
    Protocol,
    Cancelled(String),
    OutcomeUnknown,
    FileNotPublished(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Remote(error) => write!(f, "execution rejected: {error:?}"),
            Self::Transport(error) => write!(f, "execution connection failed: {error}"),
            Self::Protocol => f.write_str("invalid execution response"),
            Self::Cancelled(reason) => write!(f, "execution cancelled: {reason}"),
            Self::OutcomeUnknown => f.write_str("file publication outcome is unknown"),
            Self::FileNotPublished(reason) => write!(f, "file was not published: {reason}"),
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(value: std::io::Error) -> Self {
        Self::Transport(value)
    }
}

pub(crate) fn random_id() -> Result<String, Error> {
    let mut bytes = [0; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| Error::Protocol)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}
