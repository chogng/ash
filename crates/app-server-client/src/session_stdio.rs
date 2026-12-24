use super::ShutdownError;
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::Path;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use tokio::io::BufReader;
use tokio::process::ChildStdin;
use tokio::process::ChildStdout;
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use ash_app_server_protocol::protocol::common::ClientCapabilities;
use ash_app_server_protocol::protocol::common::ClientInfo;
use ash_app_server_protocol::rpc::JsonRpcId;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_app_server_protocol::rpc::JsonRpcResponse;
use ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES;
use ash_app_server_transport::read_json_line;
use ash_app_server_transport::write_json_line;
use serde_json::Value;

use super::AppServerEvent;
use super::AppServerEvents;
use super::AppServerSession;
use super::ClientError;
use super::ConnectionCloseReason;
use super::DriverCommand;
use super::EVENT_QUEUE_CAPACITY;
use super::REQUEST_QUEUE_CAPACITY;
use super::SessionTransport;
use super::send_event;

type PendingRequests = Mutex<BTreeMap<u64, oneshot::Sender<Result<String, ClientError>>>>;

/// Product composition command used to start an App Server over stdin/stdout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StdioAppServerCommand {
    executable: PathBuf,
    arguments: Vec<OsString>,
    environment: Vec<(OsString, OsString)>,
    removed_environment: Vec<OsString>,
}

impl StdioAppServerCommand {
    /// Creates an App Server process command from a product-selected executable.
    pub fn new(executable: impl Into<PathBuf>) -> Self {
        Self {
            executable: executable.into(),
            arguments: Vec::new(),
            environment: Vec::new(),
            removed_environment: Vec::new(),
        }
    }

    /// Adds one opaque process argument selected by the product host.
    pub fn with_argument(mut self, argument: impl Into<OsString>) -> Self {
        self.arguments.push(argument.into());
        self
    }

    /// Adds one process environment variable selected by the product composition root.
    pub fn with_environment_variable(
        mut self,
        name: impl Into<OsString>,
        value: impl Into<OsString>,
    ) -> Self {
        let name = name.into();
        self.removed_environment
            .retain(|candidate| candidate != &name);
        self.environment.retain(|(candidate, _)| candidate != &name);
        self.environment.push((name, value.into()));
        self
    }

    /// Prevents one inherited environment variable from reaching the App Server process.
    pub fn without_environment_variable(mut self, name: impl Into<OsString>) -> Self {
        let name = name.into();
        self.environment.retain(|(candidate, _)| candidate != &name);
        self.removed_environment
            .retain(|candidate| candidate != &name);
        self.removed_environment.push(name);
        self
    }

    /// Returns the executable launched by this command.
    pub fn executable(&self) -> &Path {
        &self.executable
    }

    /// Returns the opaque arguments passed directly to the executable.
    pub fn arguments(&self) -> &[OsString] {
        &self.arguments
    }

    /// Returns the command arguments as lossy strings for diagnostics and focused tests.
    pub fn arguments_as_strings(&self) -> Vec<String> {
        self.arguments
            .iter()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect()
    }

    fn environment(&self) -> &[(OsString, OsString)] {
        &self.environment
    }

    fn removed_environment(&self) -> &[OsString] {
        &self.removed_environment
    }
}

pub(super) async fn start(
    command: StdioAppServerCommand,
    client_info: ClientInfo,
    capabilities: ClientCapabilities,
) -> Result<AppServerSession, ClientError> {
    let mut process_command = Command::new(command.executable());
    process_command
        .args(command.arguments())
        .envs(command.environment().iter().cloned())
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    for name in command.removed_environment() {
        process_command.env_remove(name);
    }
    let mut process = process_command
        .spawn()
        .map_err(|error| ClientError::Transport(error.to_string()))?;
    let stdin = process
        .stdin
        .take()
        .ok_or_else(|| ClientError::Transport("App Server process stdin was unavailable".into()))?;
    let stdout = process.stdout.take().ok_or_else(|| {
        ClientError::Transport("App Server process stdout was unavailable".into())
    })?;
    let (commands, requests) = mpsc::channel(REQUEST_QUEUE_CAPACITY);
    let (sender, receiver) = mpsc::channel(EVENT_QUEUE_CAPACITY);
    let closing = CancellationToken::new();
    let stop = closing.clone();
    let process_id = process.id();
    let driver = tokio::spawn(async move {
        let pending = PendingRequests::default();
        // Dropping the writer sends EOF even if other request handles still exist.
        let reason = tokio::select! {
            biased;
            _=stop.cancelled()=>ConnectionCloseReason::Shutdown,
            result=write_requests(stdin,requests,&pending)=>result,
            result=read_output(stdout,&pending,&sender)=>result,
        };
        let waiting = std::mem::take(&mut *pending.lock().unwrap());
        for (_, response) in waiting {
            let _ = response.send(Err(ClientError::Transport(
                "App Server session is closed".into(),
            )));
        }
        let (_, status) = tokio::join!(
            send_event(&sender, AppServerEvent::ConnectionClosed(reason), &stop),
            process.wait()
        );
        status
            .map(|_| ())
            .map_err(|error| ShutdownError::ProcessWait(error.to_string()))
    });
    AppServerSession {
        client: super::AppServerClient::new(SessionTransport {
            in_process: false,
            commands,
        }),
        events: Some(AppServerEvents { receiver }),
        closing,
        driver: Some(driver),
        process_id,
    }
    .initialize(client_info, capabilities)
    .await
}

async fn write_requests(
    mut stdin: ChildStdin,
    mut requests: mpsc::Receiver<DriverCommand>,
    pending: &PendingRequests,
) -> ConnectionCloseReason {
    while let Some(DriverCommand { request, response }) = requests.recv().await {
        if response.is_closed() {
            continue;
        }
        let id = match request_id(&request) {
            Ok(id) => id,
            Err(error) => {
                let _ = response.send(Err(error));
                continue;
            }
        };
        if pending.lock().unwrap().insert(id, response).is_some() {
            return ConnectionCloseReason::ProtocolFailure(
                "Duplicate pending App Server request".into(),
            );
        }
        if let Err(error) = write_json_line(&mut stdin, &request, DEFAULT_MAX_MESSAGE_BYTES).await {
            if let Some(response) = pending.lock().unwrap().remove(&id) {
                let _ = response.send(Err(ClientError::Transport(error.to_string())));
            }
            return ConnectionCloseReason::DriverStopped;
        }
    }
    ConnectionCloseReason::Shutdown
}

async fn read_output(
    stdout: ChildStdout,
    pending: &PendingRequests,
    events: &mpsc::Sender<AppServerEvent>,
) -> ConnectionCloseReason {
    let mut reader = BufReader::new(stdout);
    loop {
        let raw = match read_json_line(&mut reader, DEFAULT_MAX_MESSAGE_BYTES).await {
            Ok(Some(raw)) => raw,
            Ok(None) => return ConnectionCloseReason::DriverStopped,
            Err(error) => return ConnectionCloseReason::ProtocolFailure(error.to_string()),
        };
        let value: Value = match serde_json::from_str(&raw) {
            Ok(value) => value,
            Err(error) => return ConnectionCloseReason::ProtocolFailure(error.to_string()),
        };
        if value.get("method").is_some() {
            if value.get("id").is_some() {
                return ConnectionCloseReason::ProtocolFailure(
                    "App Server sent an unsupported client request".into(),
                );
            }
            let notification = match super::notification::decode(&raw) {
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
            continue;
        }
        let id = match response_id(&raw) {
            Ok(id) => id,
            Err(error) => return ConnectionCloseReason::ProtocolFailure(error.to_string()),
        };
        let Some(response) = pending.lock().unwrap().remove(&id) else {
            return ConnectionCloseReason::ProtocolFailure(
                "App Server response did not match a pending request".into(),
            );
        };
        let _ = response.send(Ok(raw));
    }
}

fn request_id(raw: &str) -> Result<u64, ClientError> {
    let request: JsonRpcRequest<Value> =
        serde_json::from_str(raw).map_err(|error| ClientError::Protocol(error.to_string()))?;
    request
        .id
        .as_u64()
        .filter(|request_id| *request_id > 0)
        .ok_or_else(|| {
            ClientError::Protocol("App Server request ID must be a positive integer".into())
        })
}

fn response_id(raw: &str) -> Result<u64, ClientError> {
    let response: JsonRpcResponse<Value, Value> =
        serde_json::from_str(raw).map_err(|error| ClientError::Protocol(error.to_string()))?;
    let id = match response {
        JsonRpcResponse::Success(response) => response.id,
        JsonRpcResponse::Failure(response) => response.id,
    };
    match id {
        JsonRpcId::Number(request_id) if request_id > 0 => Ok(request_id),
        JsonRpcId::Number(_) | JsonRpcId::String(_) | JsonRpcId::Null(()) => Err(
            ClientError::Protocol("App Server response ID must be a positive integer".into()),
        ),
    }
}

#[cfg(test)]
#[path = "session_stdio_tests.rs"]
mod tests;
