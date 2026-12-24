#[cfg(feature = "in-process")]
use crate::in_process::{InProcessClientOptions, open_in_process_app_server};
use crate::notification;
use crate::{AppServerClient, ClientError, JsonRpcTransport, ServerNotification};
use ash_app_server_protocol::protocol::common::ClientCapabilities;
use ash_app_server_protocol::protocol::common::ClientInfo;
use ash_app_server_protocol::protocol::initialize::{
    InitializeParams, REQUIRED_SESSION_CAPABILITIES, ensure_protocol_compatible,
};
use std::fmt;
use std::sync::mpsc::RecvTimeoutError;
use std::sync::mpsc::TryRecvError;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

#[path = "session_stdio.rs"]
mod stdio;

pub use stdio::StdioAppServerCommand;

const REQUEST_QUEUE_CAPACITY: usize = 64;
const EVENT_QUEUE_CAPACITY: usize = 1_024;

/// A cloneable request transport backed by an owned App Server session driver.
#[derive(Clone)]
pub struct SessionTransport {
    pub(super) in_process: bool,
    commands: mpsc::Sender<DriverCommand>,
}

/// The cloneable typed request handle delivered by [`AppServerSession`].
pub type AppServerRequestHandle = AppServerClient<SessionTransport>;

/// One event emitted independently from request completion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AppServerEvent {
    Notification(ServerNotification),
    ConnectionClosed(ConnectionCloseReason),
}

/// The reason an App Server event stream reached its terminal boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ConnectionCloseReason {
    Shutdown,
    DriverStopped,
    ProtocolFailure(String),
}

/// The single-consumer event endpoint for one App Server session.
pub struct AppServerEvents {
    receiver: mpsc::Receiver<AppServerEvent>,
}

impl AppServerEvents {
    /// Waits until the next event arrives or the connection event channel closes.
    pub async fn recv(&mut self) -> Option<AppServerEvent> {
        self.receiver.recv().await
    }

    /// Attempts to receive one event without blocking.
    pub fn try_recv(&mut self) -> Result<AppServerEvent, TryRecvError> {
        self.receiver.try_recv().map_err(|error| match error {
            mpsc::error::TryRecvError::Empty => TryRecvError::Empty,
            mpsc::error::TryRecvError::Disconnected => TryRecvError::Disconnected,
        })
    }

    /// Waits up to `timeout` for the next event.
    pub async fn recv_timeout(
        &mut self,
        timeout: Duration,
    ) -> Result<AppServerEvent, RecvTimeoutError> {
        tokio::time::timeout(timeout, self.recv())
            .await
            .map_err(|_| RecvTimeoutError::Timeout)?
            .ok_or(RecvTimeoutError::Disconnected)
    }
}

/// Owns one initialized App Server connection and its background drivers.
///
/// Product hosts connect to an App Server process through JSON Lines stdio. Contract tests can
/// also compose the server in-process when the `in-process` feature is enabled.
pub struct AppServerSession {
    client: AppServerRequestHandle,
    events: Option<AppServerEvents>,
    closing: CancellationToken,
    driver: Option<JoinHandle<Result<(), ShutdownError>>>,
    process_id: Option<u32>,
}

impl AppServerSession {
    /// Starts a session on the current host runtime and owns the queue until shutdown.
    #[cfg(feature = "in-process")]
    pub async fn start_embedded(options: InProcessClientOptions) -> Result<Self, ClientError> {
        let host = open_in_process_app_server(options).await?;
        let client_info = host.client_info.clone();
        let capabilities = host.capabilities.clone();
        let (commands, requests) = mpsc::channel(REQUEST_QUEUE_CAPACITY);
        let (sender, receiver) = mpsc::channel(EVENT_QUEUE_CAPACITY);
        let closing = CancellationToken::new();
        let driver = tokio::spawn(drive_connection(host, requests, sender, closing.clone()));
        Self {
            client: AppServerClient::new(SessionTransport {
                in_process: true,
                commands,
            }),
            events: Some(AppServerEvents { receiver }),
            closing,
            driver: Some(driver),
            process_id: None,
        }
        .initialize(client_info, capabilities)
        .await
    }

    async fn initialize(
        mut self,
        client_info: ClientInfo,
        capabilities: ClientCapabilities,
    ) -> Result<Self, ClientError> {
        let result = self
            .client
            .initialize(InitializeParams {
                client_info,
                capabilities,
            })
            .await
            .and_then(|initialized| {
                ensure_protocol_compatible(&initialized, REQUIRED_SESSION_CAPABILITIES)
                    .map_err(|error| ClientError::Protocol(error.to_string()))
            });
        if let Err(error) = result {
            self.shutdown()
                .await
                .map_err(|cleanup| ClientError::Transport(format!("{error}; {cleanup}")))?;
            return Err(error);
        }
        Ok(self)
    }

    /// Starts a child process and negotiates a protocol session on the host runtime.
    pub async fn start_stdio(
        command: StdioAppServerCommand,
        client_info: ClientInfo,
        capabilities: ClientCapabilities,
    ) -> Result<Self, ClientError> {
        stdio::start(command, client_info, capabilities).await
    }

    /// Returns a cloneable typed request handle for this initialized connection.
    pub fn client(&self) -> AppServerRequestHandle {
        self.client.clone()
    }

    /// Returns the operating-system process ID when this session owns a stdio App Server child.
    ///
    /// Embedded sessions share the caller process and therefore return `None`.
    pub fn process_id(&self) -> Option<u32> {
        self.process_id
    }

    /// Takes the single event stream for this connection.
    pub fn take_events(&mut self) -> Result<AppServerEvents, TakeEventsError> {
        self.events.take().ok_or(TakeEventsError)
    }

    /// Closes the connection, rejects future requests, and joins both background drivers.
    ///
    /// For stdio, closes stdin and waits for the command's EOF cleanup and process exit.
    pub async fn shutdown(mut self) -> Result<(), ShutdownError> {
        self.closing.cancel();
        if let Some(driver) = self.driver.take() {
            driver
                .await
                .map_err(|_| ShutdownError::TaskPanicked("connection driver"))??;
        }
        Ok(())
    }
}

impl Drop for AppServerSession {
    fn drop(&mut self) {
        // The driver retains the child or embedded host until cleanup completes.
        self.closing.cancel();
    }
}

impl JsonRpcTransport for SessionTransport {
    async fn round_trip(&mut self, request: &str) -> Result<String, ClientError> {
        let (response, receiver) = oneshot::channel();
        self.commands
            .send(DriverCommand {
                request: request.to_owned(),
                response,
            })
            .await
            .map_err(|_| ClientError::Transport("App Server session is closed".into()))?;
        receiver
            .await
            .map_err(|_| ClientError::Transport("App Server request driver stopped".into()))?
    }

    fn drain_notifications(&mut self) -> Result<Vec<String>, ClientError> {
        Err(ClientError::Protocol(
            "session notifications must be consumed through AppServerEvents".into(),
        ))
    }
}

pub(super) struct DriverCommand {
    request: String,
    response: oneshot::Sender<Result<String, ClientError>>,
}

#[cfg(feature = "in-process")]
async fn drive_connection(
    host: crate::in_process::InProcessAppServer,
    mut requests: mpsc::Receiver<DriverCommand>,
    events: mpsc::Sender<AppServerEvent>,
    closing: CancellationToken,
) -> Result<(), ShutdownError> {
    let server = host.server();
    let mut connection = server.connection();
    let notifications = server.connection_notifications(&connection);
    // Keep notifications generated by a request behind its response.
    let delivery = tokio::sync::Mutex::new(());
    let driver = async {
        while let Some(DriverCommand { request, response }) = requests.recv().await {
            if response.is_closed() {
                continue;
            }
            let _delivery = delivery.lock().await;
            let result = server.handle_json(&mut connection, &request).await;
            let _ = response.send(Ok(result));
        }
        ConnectionCloseReason::DriverStopped
    };
    let pump = async {
        while notifications.wait().await {
            let batch = {
                let _delivery = delivery.lock().await;
                notifications.drain()
            };
            for raw in batch {
                let notification = match notification::decode(&raw) {
                    Ok(value) => value,
                    Err(error) => return ConnectionCloseReason::ProtocolFailure(error.to_string()),
                };
                if events
                    .send(AppServerEvent::Notification(notification))
                    .await
                    .is_err()
                {
                    return ConnectionCloseReason::DriverStopped;
                }
            }
        }
        ConnectionCloseReason::DriverStopped
    };
    let reason = tokio::select! {
        biased;
        _=closing.cancelled()=>ConnectionCloseReason::Shutdown,
        reason=driver=>reason,
        reason=pump=>reason,
    };
    drop(requests);
    notifications.close();
    server.close_connection(connection).await;
    host.shutdown().await;
    send_event(&events, AppServerEvent::ConnectionClosed(reason), &closing).await;
    Ok(())
}

pub(super) async fn send_event(
    events: &mpsc::Sender<AppServerEvent>,
    event: AppServerEvent,
    closing: &CancellationToken,
) -> bool {
    tokio::select! {
        biased;
        slot=events.reserve()=>match slot {
           Ok(slot)=>{ slot.send(event); true }
           Err(_)=>false,
        },
        _=closing.cancelled()=>false,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TakeEventsError;

impl fmt::Display for TakeEventsError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("App Server event stream has already been taken")
    }
}

impl std::error::Error for TakeEventsError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ShutdownError {
    TaskPanicked(&'static str),
    ProcessWait(String),
}

impl fmt::Display for ShutdownError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TaskPanicked(task) => write!(formatter, "App Server {task} panicked"),
            Self::ProcessWait(message) => {
                write!(formatter, "App Server process wait failed: {message}")
            }
        }
    }
}

impl std::error::Error for ShutdownError {}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
