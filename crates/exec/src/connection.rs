use ash_app_server_client::AppServerEvent;
use ash_app_server_client::AppServerEvents;
use ash_app_server_client::AppServerRequestHandle;
use ash_app_server_client::AppServerSession;
use ash_app_server_client::ServerNotification;
use ash_app_server_client::StdioAppServerCommand;
use ash_app_server_protocol::protocol::common::ClientCapabilities;
use ash_app_server_protocol::protocol::common::ClientInfo;
use ash_app_server_protocol::protocol::model::ModelAvailabilityParams;
use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
use ash_app_server_protocol::protocol::session::SessionCreateParams;
use ash_app_server_protocol::protocol::session::SessionReadParams;
use ash_app_server_protocol::protocol::session::SessionRequest;
use ash_app_server_protocol::protocol::session::SessionRequestParams;
use ash_app_server_protocol::protocol::session::SessionRequestResult;
use ash_app_server_protocol::protocol::session::SessionStartTurnParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::session::SessionThreadSubscribeParams;
use ash_app_server_protocol::protocol::session::SessionThreadUnsubscribeParams;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_app_server_protocol::protocol::turn::TurnStartResult;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::Session;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::Thread;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::TurnId;
use std::fmt;
use std::path::PathBuf;
use std::sync::mpsc::RecvTimeoutError;
use std::time::Duration;

pub(crate) struct ThreadSubscription {
    pub thread: Thread,
    pub updates: Vec<ThreadUpdateEnvelope>,
}

pub(crate) enum ConnectionEvent {
    ThreadUpdated(Box<ThreadUpdateEnvelope>),
    Other,
    TimedOut,
    Closed(String),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ConnectionError {
    message: String,
}

impl ConnectionError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for ConnectionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

pub(crate) trait ExecConnection {
    /// Identifies a model with a confirmed unavailable connection before opening a Thread.
    async fn unavailable_model_connection(
        &mut self,
        model: Option<ash_protocol::ModelRef>,
    ) -> Option<ash_protocol::ModelRef>;

    async fn create_session(
        &mut self,
        command_id: CommandId,
        title: String,
    ) -> Result<Session, ConnectionError>;

    async fn read_session(&mut self, session_id: SessionId) -> Result<Session, ConnectionError>;

    async fn fork_thread(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        parent_thread_id: ThreadId,
        title: String,
    ) -> Result<ThreadId, ConnectionError>;

    async fn read_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
    ) -> Result<Thread, ConnectionError>;

    async fn subscribe_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
        after_sequence: u64,
    ) -> Result<ThreadSubscription, ConnectionError>;

    async fn unsubscribe_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
    ) -> Result<(), ConnectionError>;

    async fn start_turn(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        thread_id: ThreadId,
        expected_sequence: u64,
        approval_mode: ApprovalMode,
        model: Option<ash_protocol::ModelRef>,
        input: Vec<InputItem>,
    ) -> Result<TurnStartResult, ConnectionError>;

    async fn interrupt_turn(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        thread_id: ThreadId,
        turn_id: TurnId,
        expected_sequence: u64,
    ) -> Result<(), ConnectionError>;

    async fn poll_event(&mut self, timeout: Duration) -> Result<ConnectionEvent, ConnectionError>;

    async fn close(&mut self) -> Result<(), ConnectionError>;
}

pub(crate) struct ServerConnection {
    session: Option<AppServerSession>,
    client: AppServerRequestHandle,
    events: AppServerEvents,
    execution_root: PathBuf,
}

impl ServerConnection {
    pub async fn start_stdio(
        command: StdioAppServerCommand,
        client_info: ClientInfo,
        execution_root: PathBuf,
    ) -> Result<Self, ConnectionError> {
        let session = AppServerSession::start_stdio(
            command,
            client_info,
            ClientCapabilities {
                notifications: Some(true),
                ..ClientCapabilities::default()
            },
        )
        .await
        .map_err(|error| ConnectionError::new(error.to_string()))?;
        Self::from_session(session, execution_root).await
    }

    async fn from_session(
        mut session: AppServerSession,
        execution_root: PathBuf,
    ) -> Result<Self, ConnectionError> {
        let client = session.client();
        let events = match session.take_events() {
            Ok(events) => events,
            Err(error) => {
                let _ = session.shutdown().await;
                return Err(ConnectionError::new(error.to_string()));
            }
        };
        Ok(Self {
            session: Some(session),
            client,
            events,
            execution_root,
        })
    }

    async fn request_thread(
        &mut self,
        params: SessionRequestParams,
        operation: &'static str,
    ) -> Result<ThreadId, ConnectionError> {
        match self
            .client
            .request_session(params)
            .await
            .map_err(|error| ConnectionError::new(error.to_string()))?
        {
            SessionRequestResult::Thread(result) => Ok(result.thread_id),
            _ => Err(ConnectionError::new(format!(
                "App Server returned an unexpected result for {operation}"
            ))),
        }
    }
}

impl ExecConnection for ServerConnection {
    async fn unavailable_model_connection(
        &mut self,
        model: Option<ash_protocol::ModelRef>,
    ) -> Option<ash_protocol::ModelRef> {
        let availability = self
            .client
            .model_availability(ModelAvailabilityParams {
                model: model.clone(),
            })
            .await
            .ok()?;
        let (model, status) = match model {
            Some(model) => (Some(model), availability.selected),
            None => (
                availability.configured_default,
                availability.default_availability,
            ),
        };
        match status {
            ModelExecutionAvailability::ConnectionUnavailable => model,
            ModelExecutionAvailability::Ready
            | ModelExecutionAvailability::Unknown
            | ModelExecutionAvailability::ContextUnavailable
            | ModelExecutionAvailability::Retired
            | ModelExecutionAvailability::ModelUnavailable => None,
        }
    }

    async fn create_session(
        &mut self,
        command_id: CommandId,
        title: String,
    ) -> Result<Session, ConnectionError> {
        self.client
            .create_session(SessionCreateParams {
                defer_catalog: false,
                access: ash_protocol::SessionAccess::Workspace,
                branch_name: None,
                worktree_start: None,
                environment_variables: None,
                agent_id: None,
                agent: ash_protocol::AgentRoleSelection::Default,
                command_id,
                title,
                execution_target: Some(SessionExecutionTarget::Local {
                    root: self.execution_root.clone(),
                }),
            })
            .await
            .map(|result| result.session)
            .map_err(|error| ConnectionError::new(error.to_string()))
    }

    async fn read_session(&mut self, session_id: SessionId) -> Result<Session, ConnectionError> {
        self.client
            .read_session(SessionReadParams { session_id })
            .await
            .map(|result| result.session)
            .map_err(|error| ConnectionError::new(error.to_string()))
    }

    async fn fork_thread(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        parent_thread_id: ThreadId,
        title: String,
    ) -> Result<ThreadId, ConnectionError> {
        self.request_thread(
            SessionRequestParams {
                command_id,
                session_id,
                request: SessionRequest::ForkThread {
                    parent_thread_id,
                    title,
                },
            },
            "ForkThread",
        )
        .await
    }

    async fn read_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
    ) -> Result<Thread, ConnectionError> {
        self.client
            .read_session_thread(SessionThreadReadParams {
                session_id,
                thread_id,
                history: None,
            })
            .await
            .map(|result| result.thread)
            .map_err(|error| ConnectionError::new(error.to_string()))
    }

    async fn subscribe_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
        after_sequence: u64,
    ) -> Result<ThreadSubscription, ConnectionError> {
        self.client
            .subscribe_session_thread(SessionThreadSubscribeParams {
                session_id,
                thread_id,
                after_sequence,
                history: None,
            })
            .await
            .map(|result| ThreadSubscription {
                thread: result.thread,
                updates: result.updates,
            })
            .map_err(|error| ConnectionError::new(error.to_string()))
    }

    async fn unsubscribe_thread(
        &mut self,
        session_id: SessionId,
        thread_id: ThreadId,
    ) -> Result<(), ConnectionError> {
        self.client
            .unsubscribe_session_thread(SessionThreadUnsubscribeParams {
                session_id,
                thread_id,
            })
            .await
            .map_err(|error| ConnectionError::new(error.to_string()))
    }

    async fn start_turn(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        thread_id: ThreadId,
        expected_sequence: u64,
        approval_mode: ApprovalMode,
        model: Option<ash_protocol::ModelRef>,
        input: Vec<InputItem>,
    ) -> Result<TurnStartResult, ConnectionError> {
        match self
            .client
            .request_session(SessionRequestParams {
                command_id,
                session_id,
                request: SessionRequest::StartTurn(SessionStartTurnParams {
                    command_interpretation: None,
                    ide_window_id: None,
                    thread_id,
                    expected_sequence,
                    approval_mode: Some(approval_mode),
                    model,
                    model_routing: None,
                    reasoning_effort: None,
                    tool_mode: None,
                    input,
                }),
            })
            .await
            .map_err(|error| ConnectionError::new(error.to_string()))?
        {
            SessionRequestResult::Turn(result) => Ok(result),
            _ => Err(ConnectionError::new(
                "App Server returned an unexpected result for StartTurn",
            )),
        }
    }

    async fn interrupt_turn(
        &mut self,
        command_id: CommandId,
        session_id: SessionId,
        thread_id: ThreadId,
        turn_id: TurnId,
        expected_sequence: u64,
    ) -> Result<(), ConnectionError> {
        match self
            .client
            .request_session(SessionRequestParams {
                command_id,
                session_id,
                request: SessionRequest::InterruptTurn {
                    thread_id,
                    expected_sequence,
                    turn_id,
                },
            })
            .await
            .map_err(|error| ConnectionError::new(error.to_string()))?
        {
            SessionRequestResult::TurnInterrupt(_) => Ok(()),
            _ => Err(ConnectionError::new(
                "App Server returned an unexpected result for InterruptTurn",
            )),
        }
    }

    async fn poll_event(&mut self, timeout: Duration) -> Result<ConnectionEvent, ConnectionError> {
        match self.events.recv_timeout(timeout).await {
            Ok(AppServerEvent::Notification(ServerNotification::SessionThreadUpdate(update))) => {
                Ok(ConnectionEvent::ThreadUpdated(update))
            }
            Ok(AppServerEvent::Notification(_)) => Ok(ConnectionEvent::Other),
            Ok(AppServerEvent::ConnectionClosed(reason)) => {
                Ok(ConnectionEvent::Closed(format!("{reason:?}")))
            }
            Err(RecvTimeoutError::Timeout) => Ok(ConnectionEvent::TimedOut),
            Err(RecvTimeoutError::Disconnected) => {
                Ok(ConnectionEvent::Closed("event channel disconnected".into()))
            }
        }
    }

    async fn close(&mut self) -> Result<(), ConnectionError> {
        match self.session.take() {
            Some(session) => session
                .shutdown()
                .await
                .map_err(|error| ConnectionError::new(error.to_string())),
            None => Ok(()),
        }
    }
}
