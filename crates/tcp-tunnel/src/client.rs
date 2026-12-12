use async_utils::CancelOnDrop;
use async_utils::CancellationSource;
use async_utils::CancellationToken;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio::task::JoinSet;
use tokio::time::timeout;

use crate::ConnectTarget;
use crate::Credentials;
use crate::Error;
use crate::LocalForward;
use crate::ProxyConfig;
use crate::Result;
use crate::TunnelStream;
use crate::transport;

/// Draining is observed when the proxy refuses a new request after GOAWAY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ConnectionState {
    Connected,
    Draining,
    Closed(Error),
}

/// The connection lifetime covers every listener and both halves of each stream.
pub struct ProxyClient {
    session: Arc<Session>,
    shutdown: CancelOnDrop,
    driver: JoinHandle<Result<()>>,
}

pub(super) struct Session {
    pub(super) lifetime: CancellationToken,
    status: watch::Sender<ConnectionState>,
    request_timeout: Duration,
    // Admission and teardown share this lock. Once the driver takes the
    // resources, its task set is complete and no new work can be registered.
    active: Mutex<Option<Active>>,
}

struct Active {
    sender: transport::Sender,
    credentials: Credentials,
    children: JoinSet<()>,
}

impl ProxyClient {
    /// Resolves and authenticates the configured origin. The caller's token
    /// remains effective until the connection and all its streams are closed.
    pub async fn connect(
        config: ProxyConfig,
        credentials: Credentials,
        cancellation: CancellationToken,
    ) -> Result<Self> {
        let lifetime = cancellation.child_source();
        let token = lifetime.token();
        let request_timeout = config.request_timeout;
        let (transport, sender) = tokio::select! {
            biased;
            _ = token.cancelled() => return Err(Error::Cancelled),
            attempt = timeout(config.connect_timeout, transport::dial(config)) =>
                attempt.map_err(|_| Error::ConnectionTimeout)??,
        };
        let session = Arc::new(Session {
            lifetime: token,
            status: watch::Sender::new(ConnectionState::Connected),
            request_timeout,
            active: Mutex::new(Some(Active {
                sender,
                credentials,
                children: JoinSet::new(),
            })),
        });
        let shutdown = lifetime.cancel_on_drop();
        let driver = tokio::spawn(Arc::clone(&session).drive(transport, lifetime));
        Ok(Self {
            session,
            shutdown,
            driver,
        })
    }

    /// Returns only after the proxy accepts this target. Dropping the future
    /// abandons this CONNECT. Cancelling the token also ends the returned stream.
    pub async fn open_stream(
        &self,
        target: ConnectTarget,
        cancellation: CancellationToken,
    ) -> Result<TunnelStream> {
        self.session.open(target, cancellation).await
    }

    /// New requests take a fresh snapshot. Accepted streams remain authorized.
    pub fn update_credentials(&self, credentials: Credentials) -> Result<()> {
        self.session
            .access(|active| active.credentials = credentials)
    }

    pub fn state(&self) -> ConnectionState {
        self.session.status.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<ConnectionState> {
        self.session.subscribe()
    }

    /// The returned address is listening. The proxy will be contacted separately
    /// for each socket accepted by this listener.
    pub async fn listen_loopback(
        &self,
        target: ConnectTarget,
        address: SocketAddr,
    ) -> Result<LocalForward> {
        LocalForward::bind(&self.session, target, address).await
    }

    /// Waits for all connection-owned work without shutting down the executor.
    pub async fn close(self) -> Result<()> {
        drop(self.shutdown);
        self.driver.await.map_err(|_| Error::Task)?
    }
}

impl Session {
    pub(super) fn subscribe(&self) -> watch::Receiver<ConnectionState> {
        self.status.subscribe()
    }

    fn access<T>(&self, operation: impl FnOnce(&mut Active) -> T) -> Result<T> {
        let mut slot = self.active.lock().map_err(|_| Error::Task)?;
        if self.lifetime.is_cancelled() {
            return Err(Error::Closed);
        }
        Ok(operation(slot.as_mut().ok_or(Error::Closed)?))
    }

    pub(super) fn launch(&self, work: impl Future<Output = ()> + Send + 'static) -> Result<()> {
        self.access(|active| {
            while let Some(done) = active.children.try_join_next() {
                done.map_err(|_| Error::Task)?;
            }
            active.children.spawn(work);
            Ok(())
        })?
    }

    async fn drive(
        self: Arc<Self>,
        mut transport: transport::Transport,
        lifetime: CancellationSource,
    ) -> Result<()> {
        let cause = tokio::select! {
            biased;
            _ = self.lifetime.cancelled() => Error::Closed,
            _ = transport.http.wait_idle() => Error::Transport,
        };
        let Active { mut children, .. } = self
            .active
            .lock()
            .map_err(|_| Error::Task)?
            .take()
            .ok_or(Error::Task)?;
        self.status.send_replace(ConnectionState::Closed(cause));
        lifetime.cancel();
        transport.endpoint.close(0_u8.into(), b"");
        let mut outcome = Ok(());
        while let Some(joined) = children.join_next().await {
            if joined.is_err() {
                outcome = Err(Error::Task);
            }
        }
        transport.endpoint.wait_idle().await;
        outcome
    }

    pub(super) async fn open(
        &self,
        target: ConnectTarget,
        cancellation: CancellationToken,
    ) -> Result<TunnelStream> {
        match &*self.status.borrow() {
            ConnectionState::Connected => {}
            ConnectionState::Draining => return Err(Error::Draining),
            ConnectionState::Closed(_) => return Err(Error::Closed),
        }
        let (sender, credentials) =
            self.access(|active| (active.sender.clone(), active.credentials.clone()))?;
        // Keep setup in the caller future. Dropping that future releases
        // its HTTP/3 request even while the proxy withholds response headers.
        let request = transport::connect(sender, target, credentials);
        let response = tokio::select! {
            biased;
            _ = self.lifetime.cancelled() => return Err(Error::Closed),
            _ = cancellation.cancelled() => return Err(Error::Cancelled),
            response = timeout(self.request_timeout, request) =>
                response.map_err(|_| Error::RequestTimeout)?,
        };
        if matches!(response, Err(Error::Draining)) {
            self.status.send_if_modified(|state| {
                if *state != ConnectionState::Connected {
                    return false;
                }
                *state = ConnectionState::Draining;
                true
            });
        }
        TunnelStream::start(response?, self, cancellation)
    }
}
