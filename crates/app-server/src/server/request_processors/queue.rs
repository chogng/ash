use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::operations::ThreadMutation;
use super::operations::TurnModelSelection;
use super::operations::TurnToolModeSelection;
use super::operations::resolve_task_command;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::queue::QueueCancelParams;
use ash_app_server_protocol::protocol::queue::QueueEditAction;
use ash_app_server_protocol::protocol::queue::QueueEditParams;
use ash_app_server_protocol::protocol::queue::QueueEnqueueParams;
use ash_app_server_protocol::protocol::queue::QueueListParams;
use ash_app_server_protocol::protocol::queue::QueueListResult;
use core_api::AgentRuntime;
use core_api::CommandAcceptance;
use core_api::TurnCommandIntent;
use core_api::TurnCommandTarget;
use queue::Delivery;
use queue::QueueError;
use queue::QueuedMessage;
use queue::ReferenceReadScope;
use serde_json::Value;

/// Coordinates the existing owners needed by the queue adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait QueueRequestProcessorContext: Send + Sync {
    fn artifact_host(
        &self,
        connection: u64,
        intent: &ash_protocol::ArtifactIntent,
    ) -> Option<String>;
    fn artifact_connection(
        &self,
        instance: &str,
        intent: Option<&ash_protocol::ArtifactIntent>,
    ) -> Option<u64>;
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_;
    fn bind_session_runtime(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), core_api::CoreError>;
    async fn normalize_input(
        &self,
        owner: Option<u64>,
        session_id: &ash_protocol::SessionId,
        input: Vec<ash_app_server_protocol::protocol::turn::InputItem>,
    ) -> Result<Vec<ash_protocol::UserInput>, super::RpcError>;
    async fn read_session_thread(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ash_protocol::Thread, super::RpcError>;
    fn refresh_analytics(&self) -> Result<(), super::RpcError>;
    async fn resolve_turn_approval_mode(
        &self,
        session_id: &ash_protocol::SessionId,
        requested: Option<ash_protocol::ApprovalMode>,
    ) -> Result<ash_protocol::ApprovalMode, RpcError>;
    async fn queue_uses_profile_host(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<bool, core_api::CoreError>;
    async fn start_agent_turn_request(
        &self,
        mutation: super::operations::ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: ash_protocol::ApprovalMode,
        mode: ash_protocol::TaskExecution,
        tool_mode_selection: super::operations::TurnToolModeSelection,
        input: Vec<ash_protocol::UserInput>,
        kind: ash_protocol::TurnKind,
        selection: super::operations::TurnInstructionSelection,
        model_selection: super::operations::TurnModelSelection,
        reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<ash_app_server_protocol::protocol::turn::TurnStartResult, super::RpcError>;
    fn turn_instruction_selection(
        &self,
        input: &mut Vec<ash_protocol::UserInput>,
        command_interpretation: ash_protocol::CommandInterpretation,
    ) -> Result<super::operations::TurnInstructionSelection, super::RpcError>;
}

pub(super) struct QueueRequestProcessor<'ctx, C: QueueRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    agent_extensions: &'ctx super::Arc<super::ExtensionRegistry>,
    analytics: &'ctx super::Arc<analytics::Analytics>,
    config: &'ctx Option<super::Arc<super::ConfigStore>>,
    queue: &'ctx Option<super::Arc<queue::QueueStore>>,
    queue_directory: &'ctx Option<String>,
    updates: &'ctx super::Arc<super::UpdateBroker>,
}

impl<'ctx, C: QueueRequestProcessorContext + ?Sized> QueueRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        agent_extensions: &'ctx super::Arc<super::ExtensionRegistry>,
        analytics: &'ctx super::Arc<analytics::Analytics>,
        config: &'ctx Option<super::Arc<super::ConfigStore>>,
        queue: &'ctx Option<super::Arc<queue::QueueStore>>,
        queue_directory: &'ctx Option<String>,
        updates: &'ctx super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            context,
            agent_extensions,
            analytics,
            config,
            queue,
            queue_directory,
            updates,
        }
    }
}

impl<'ctx, C: QueueRequestProcessorContext + ?Sized> QueueRequestProcessor<'ctx, C> {
    pub async fn queued_message_ready(&self, message: &QueuedMessage) -> Result<bool, String> {
        let snapshot =
            observe_queued_command(&self.context.agent_runtime(), &message.request).await?;
        Ok(snapshot.acceptance != CommandAcceptance::Unseen
            || snapshot.target != TurnCommandTarget::StartBusy)
    }

    pub(super) async fn queue_edit(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let QueueEditParams {
            session_id,
            thread_id,
            command_id,
            expected_revision,
            command_interpretation,
            action,
        } = decode(value)?;
        self.context
            .read_session_thread(&session_id, &thread_id)
            .await?;
        let scope = connection.reference_read_scope();
        let message_for_edit = async || {
            let message = self
                .queue_store()?
                .get(&command_id)
                .await
                .map_err(error)?
                .filter(|message| {
                    message.request.session_id == session_id
                        && message.request.thread_id == thread_id
                })
                .ok_or_else(|| error(QueueError::NotFound))?;
            if message.revision != expected_revision {
                return Err(error(QueueError::Conflict));
            }
            Ok(message)
        };
        if matches!(scope, ReferenceReadScope::Workspace)
            && matches!(
                &action,
                QueueEditAction::Resume
                    | QueueEditAction::Send { .. }
                    | QueueEditAction::ReplaceText { .. }
                    | QueueEditAction::ReplaceTextWithDelivery { .. }
            )
        {
            self.check_reference_sources(scope, &message_for_edit().await?.request.input)
                .await?;
        }
        let action = match action {
            QueueEditAction::Pause => queue::QueueEdit::Pause,
            QueueEditAction::Resume => queue::QueueEdit::Resume,
            QueueEditAction::ReplaceText { text } => {
                let existing = message_for_edit().await?;
                let task_command = resolve_task_command(
                    &[ash_protocol::UserInput::Text { text: text.clone() }],
                    command_interpretation.unwrap_or(existing.request.command_interpretation),
                );
                queue::QueueEdit::ReplaceText {
                    text,
                    task_command,
                    command_interpretation,
                }
            }
            QueueEditAction::ReplaceTextWithDelivery { text, delivery } => {
                let existing = message_for_edit().await?;
                let task_command = resolve_task_command(
                    &[ash_protocol::UserInput::Text { text: text.clone() }],
                    command_interpretation.unwrap_or(existing.request.command_interpretation),
                );
                queue::QueueEdit::ReplaceTextWithDelivery {
                    text,
                    delivery,
                    task_command,
                    command_interpretation,
                }
            }
            QueueEditAction::Move { direction } => queue::QueueEdit::Move { direction },
            QueueEditAction::Send { turn_id } => queue::QueueEdit::Send { turn_id },
            QueueEditAction::Replace { input } => {
                super::operations::check_local_attachments(connection, &input)?;
                let existing = message_for_edit().await?;
                let mut input = self
                    .context
                    .normalize_input(Some(connection.connection_id), &session_id, input)
                    .await?;
                if ash_protocol::ArtifactIntent::from_input(&input)
                    != ash_protocol::ArtifactIntent::from_input(&existing.request.input)
                {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                self.check_reference_sources(scope, &input).await?;
                let interpretation =
                    command_interpretation.unwrap_or(existing.request.command_interpretation);
                let task_command = resolve_task_command(&input, interpretation);
                if task_command.is_none() {
                    self.context
                        .turn_instruction_selection(&mut input, interpretation)?;
                }
                queue::QueueEdit::Replace {
                    input,
                    task_command,
                    command_interpretation,
                }
            }
        };
        let message = self
            .queue_store()?
            .edit_scoped(
                &session_id,
                &thread_id,
                &command_id,
                expected_revision,
                &action,
                scope,
            )
            .await
            .map_err(error)?;
        self.updates
            .publish_queue_changed(&session_id, Some(&thread_id));
        result(&message)
    }

    async fn check_reference_sources(
        &self,
        scope: ReferenceReadScope,
        input: &[ash_protocol::UserInput],
    ) -> Result<(), RpcError> {
        super::check_chat_reference_sources(
            &self.context.agent_runtime(),
            scope,
            input.iter().filter_map(chat_reference_source),
        )
        .await
    }

    pub(super) async fn take_web_search(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::extension_items::{
            GroundedWebAnswer, SearchSource, WebSearchTakeParams, WebSearchTakeResult,
        };
        let params: WebSearchTakeParams = decode(value)?;
        if !connection.allows_search_display()
            || !self.updates.observes_session_thread(
                connection.connection_id,
                &params.session_id,
                &params.thread_id,
            )
        {
            return result(&WebSearchTakeResult { answer: None });
        }
        self.context
            .read_session_thread(&params.session_id, &params.thread_id)
            .await?;
        let answer = ash_web_search_extension::take_grounded_answer(
            self.agent_extensions.state(),
            &params.session_id,
            &params.thread_id,
            &params.turn_id,
            &params.tool_call_id,
        )
        .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?
        .map(|answer| GroundedWebAnswer {
            text: answer.text,
            sources: answer
                .sources
                .into_iter()
                .map(|source| SearchSource {
                    title: source.title,
                    url: source.url,
                })
                .collect(),
            suggestions_html: answer.suggestions_html,
        });
        result(&WebSearchTakeResult { answer })
    }

    pub(super) async fn extension_items(&self, value: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_items::ExtensionItemsParams =
            decode(value)?;
        let thread = self
            .context
            .read_session_thread(&params.session_id, &params.thread_id)
            .await?;
        let items = self
            .agent_extensions
            .contribute_items(ash_extension_api::ThreadContext {
                session_id: &params.session_id,
                thread_id: &params.thread_id,
                sequence: thread.sequence,
            })
            .await
            .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?;
        result(&ash_app_server_protocol::protocol::extension_items::ExtensionItemsResult { items })
    }

    pub async fn queue_needs_host(&self) -> Result<bool, String> {
        let pending = match &self.queue {
            Some(store) => store
                .needs_host()
                .await
                .map_err(|error| error.to_string())?,
            None => false,
        };
        let active = self
            .context
            .agent_runtime()
            .has_active_turns()
            .map_err(|error| error.to_string())?;
        Ok(pending || active)
    }

    pub(super) async fn queue_enqueue(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: QueueEnqueueParams = decode(value)?;
        super::operations::check_local_attachments(connection, &params.input)?;
        TurnModelSelection::from_request(params.model.clone(), params.model_routing)?;
        let snapshot = self
            .context
            .read_session_thread(&params.session_id, &params.thread_id)
            .await?;
        let store = self.queue_store()?;
        // Retries resolve against the accepted queue request even after a feature is disabled.
        let existing = store.get(&params.command_id).await.map_err(error)?;
        if existing.is_none()
            && let Some(config) = &self.config
            && !features::Feature::Queue.enabled(
                &config
                    .read_snapshot_async()
                    .await
                    .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                    .values
                    .features,
            )
        {
            return Err(RpcError::new(-32125, AppServerErrorName::FeatureDisabled));
        }
        if snapshot.status != ash_protocol::ThreadStatus::Active {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if self.queue_directory.is_none()
            && !self
                .context
                .queue_uses_profile_host(&params.session_id, &params.thread_id)
                .await
                .map_err(super::core_error)?
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let mut input = self
            .context
            .normalize_input(
                Some(connection.connection_id),
                &params.session_id,
                params.input,
            )
            .await?;
        let scope = connection.reference_read_scope();
        self.check_reference_sources(scope, &input).await?;
        let interpretation = params.command_interpretation.unwrap_or_default();
        let task_command = resolve_task_command(&input, interpretation);
        if task_command.is_none() {
            self.context
                .turn_instruction_selection(&mut input, interpretation)?;
        }
        let artifact_host = if let Some(intent) = ash_protocol::ArtifactIntent::from_input(&input) {
            Some(
                self.context
                    .artifact_host(connection.connection_id, intent)
                    .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?,
            )
        } else {
            None
        };
        let tool_mode = match (params.tool_mode, existing.as_ref()) {
            _ if artifact_host.is_some() => ash_protocol::ToolMode::Direct,
            (Some(mode), _) => mode,
            (None, Some(message)) => message.request.tool_mode,
            (None, None) => match &self.config {
                Some(config) => {
                    config
                        .read_snapshot_async()
                        .await
                        .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                        .values
                        .tool_mode
                }
                None => ash_protocol::ToolMode::Direct,
            },
        };
        let approval_mode = match (params.approval_mode, existing.as_ref()) {
            (None, Some(message)) => message.request.approval_mode,
            (requested, _) => {
                self.context
                    .resolve_turn_approval_mode(&params.session_id, requested)
                    .await?
            }
        };
        self.context.refresh_analytics()?;
        let queued = store
            .enqueue_scoped(
                &queue::QueueInput {
                    artifact_host,
                    window: existing
                        .as_ref()
                        .map_or_else(|| connection.window(), |message| message.request.window),
                    command_id: params.command_id,
                    session_id: params.session_id,
                    thread_id: params.thread_id,
                    directory: self.queue_directory.clone(),
                    input,

                    task_command,
                    command_interpretation: interpretation,
                    model: params.model,
                    model_routing: params.model_routing,
                    reasoning_effort: params.reasoning_effort,
                    tool_mode,
                    approval_mode,
                    steer_turn: None,
                },
                scope,
            )
            .await
            .map_err(error)?;
        if existing.is_none() {
            self.analytics.record(analytics::UsageEvent::MessageQueued);
        }
        self.updates
            .publish_queue_changed(&queued.request.session_id, Some(&queued.request.thread_id));
        result(&queued)
    }

    pub(super) async fn queue_list(&self, value: &Value) -> Result<Value, RpcError> {
        let params: QueueListParams = decode(value)?;
        self.context
            .read_session_thread(&params.session_id, &params.thread_id)
            .await?;
        result(&QueueListResult {
            messages: self
                .queue_store()?
                .list(&params.session_id, &params.thread_id)
                .await
                .map_err(error)?,
        })
    }

    pub(super) async fn queue_cancel(&self, value: &Value) -> Result<Value, RpcError> {
        let params: QueueCancelParams = decode(value)?;
        self.context
            .read_session_thread(&params.session_id, &params.thread_id)
            .await?;
        let cancelled = self
            .queue_store()?
            .cancel(
                &params.session_id,
                &params.thread_id,
                &params.command_id,
                params.expected_revision,
            )
            .await
            .map_err(error)?;
        self.updates
            .publish_queue_changed(&params.session_id, Some(&params.thread_id));
        result(&cancelled)
    }

    fn queue_store(&self) -> Result<&'ctx queue::QueueStore, RpcError> {
        self.queue
            .as_deref()
            .ok_or_else(|| RpcError::new(-32120, AppServerErrorName::QueueUnavailable))
    }

    /// Delivers one durable queue identity through the ordinary Agent Turn entrypoint.
    pub async fn deliver_queued_message(
        &self,
        message: &QueuedMessage,
    ) -> Result<Delivery, String> {
        let request = &message.request;
        if self.queue_directory != &request.directory {
            return Err("queue execution directory does not match the selected environment".into());
        }
        let snapshot = observe_queued_command(&self.context.agent_runtime(), request).await?;
        if snapshot.session_id != request.session_id {
            return Ok(Delivery::Rejected("sessionMismatch".into()));
        }
        if request.steer_turn.is_some() && request.task_command.is_some() {
            return Ok(Delivery::Rejected("taskCommandRequiresNewTurn".into()));
        }
        let mode = request.task_command.unwrap_or_default();
        // Steering must match the accepted task execution. Check the immutable target before replaying it.
        if let TurnCommandTarget::SteerActive { mode: target, .. }
        | TurnCommandTarget::SteerFinished { mode: target } = &snapshot.target
            && *target != mode
        {
            return Ok(Delivery::Rejected("steerModeMismatch".into()));
        }
        if let Some(delivery) = recorded_delivery(snapshot.acceptance) {
            return Ok(delivery);
        }
        if request
            .input
            .iter()
            .any(|item| chat_reference_source(item).is_some())
        {
            let scope = self
                .queue_store()
                .map_err(|error| format!("{:?}", error.message))?
                .reference_read_scope(message)
                .await
                .map_err(|error| error.to_string())?;
            let Some(scope) = scope else {
                return Ok(Delivery::Waiting);
            };
            if self
                .check_reference_sources(scope, &request.input)
                .await
                .is_err()
            {
                return Ok(Delivery::Rejected("referenceUnavailable".into()));
            }
        }
        if snapshot.status != ash_protocol::ThreadStatus::Active {
            return Ok(Delivery::Rejected("threadInactive".into()));
        }
        if request.directory.is_none()
            && !self
                .context
                .queue_uses_profile_host(&request.session_id, &request.thread_id)
                .await
                .map_err(|error| error.to_string())?
        {
            return Ok(Delivery::Rejected("executionTargetChanged".into()));
        }
        match snapshot.target {
            TurnCommandTarget::StartReady => {
                self.start_queued_turn(request, snapshot.sequence).await
            }
            TurnCommandTarget::StartBusy => Ok(Delivery::Waiting),
            TurnCommandTarget::SteerFinished { .. } | TurnCommandTarget::SteerMissing => {
                Ok(Delivery::Rejected("steerTargetFinished".into()))
            }
            TurnCommandTarget::SteerActive { turn_id, .. } => {
                self.steer_queued_message(request, turn_id).await
            }
        }
    }

    async fn start_queued_turn(
        &self,
        request: &queue::QueueInput,
        expected_sequence: u64,
    ) -> Result<Delivery, String> {
        self.context
            .bind_session_runtime(&request.session_id)
            .map_err(|error| error.to_string())?;
        let mut input = request.input.clone();
        let selection = if request.task_command.is_some() {
            super::operations::TurnInstructionSelection::TaskCommand
        } else {
            self.context
                .turn_instruction_selection(&mut input, request.command_interpretation)
                .map_err(|error| format!("{:?}", error.message))?
        };
        let connection_id = if let Some(host) = request.artifact_host.as_deref() {
            let Some(connection) = self
                .context
                .artifact_connection(host, ash_protocol::ArtifactIntent::from_input(&input))
            else {
                return Ok(Delivery::Rejected("artifactHostUnavailable".into()));
            };
            Some(connection)
        } else {
            None
        };
        let start = self
            .context
            .start_agent_turn_request(
                ThreadMutation {
                    window: request.window,
                    ide_window_id: None,
                    connection_id,
                    command_id: request.command_id.clone(),
                    session_id: request.session_id.clone(),
                    expected_sequence,
                },
                request.thread_id.clone(),
                request.approval_mode,
                request.task_command.unwrap_or_default(),
                TurnToolModeSelection::Explicit(request.tool_mode),
                input,
                ash_protocol::TurnKind::Coding,
                selection,
                TurnModelSelection::from_request(request.model.clone(), request.model_routing)
                    .map_err(|error| format!("{:?}", error.message))?,
                request.reasoning_effort,
            )
            .await;
        let current = observe_queued_command(&self.context.agent_runtime(), request).await?;
        if let Some(delivery) = recorded_delivery(current.acceptance) {
            return Ok(delivery);
        }
        if current.target == TurnCommandTarget::StartBusy || current.sequence != expected_sequence {
            return Ok(Delivery::Waiting);
        }
        match start {
            Err(error) => Ok(Delivery::Rejected(format!("{:?}", error.message))),
            Ok(_) => Err("queue command acceptance is not observable".into()),
        }
    }

    async fn steer_queued_message(
        &self,
        request: &queue::QueueInput,
        turn_id: ash_protocol::TurnId,
    ) -> Result<Delivery, String> {
        let runtime = self.context.agent_runtime();
        let result = runtime.steer_turn(
            &request.thread_id,
            core_api::SteerTurnRequest {
                command_id: request.command_id.clone(),
                // Streaming can advance the sequence. Core checks the addressed Turn atomically.
                expected_sequence: core_api::SequenceExpectation::Any,
                turn_id: turn_id.clone(),
                input: request.input.clone(),
            },
        );
        match result.await {
            Ok(_) => Ok(Delivery::Started(turn_id)),
            Err(error) => {
                // Dispatch may fail after Core persisted the command. A retry must
                // reconcile that receipt exactly as it would for a new Turn.
                let current = observe_queued_command(&runtime, request).await?;
                if let Some(delivery) = recorded_delivery(current.acceptance) {
                    return Ok(delivery);
                }
                eprintln!("App Server queued steering failed: {error}");
                Ok(Delivery::Rejected("steeringRejected".into()))
            }
        }
    }
}

fn recorded_delivery(acceptance: CommandAcceptance) -> Option<Delivery> {
    match acceptance {
        CommandAcceptance::Accepted(turn) => Some(Delivery::Started(turn)),
        CommandAcceptance::Conflict => Some(Delivery::Rejected("commandConflict".into())),
        CommandAcceptance::Unseen => None,
    }
}

fn chat_reference_source(
    input: &ash_protocol::UserInput,
) -> Option<(&ash_protocol::SessionId, &ash_protocol::ThreadId)> {
    if let ash_protocol::UserInput::ChatReference {
        session_id,
        thread_id,
        ..
    } = input
    {
        Some((session_id, thread_id))
    } else {
        None
    }
}

async fn observe_queued_command(
    runtime: &impl AgentRuntime,
    request: &queue::QueueInput,
) -> Result<core_api::TurnCommandObservation, String> {
    let command = match request.steer_turn.as_ref() {
        Some(turn_id) => TurnCommandIntent::Steer {
            input: &request.input,
            turn_id,
        },
        None => TurnCommandIntent::Start {
            task_command: request.task_command,
            input: &request.input,
            tool_mode: request.tool_mode,
            approval_mode: request.approval_mode,
            automatic_model: request.model_routing.is_some(),
        },
    };
    runtime
        .observe_turn_command(&request.thread_id, &request.command_id, command)
        .await
        .map_err(|error| error.to_string())
}

fn error(error: QueueError) -> RpcError {
    match error {
        QueueError::Invalid(_) => RpcError::new(-32602, AppServerErrorName::InvalidParams),
        QueueError::NotFound => RpcError::new(-32121, AppServerErrorName::QueueNotFound),
        QueueError::Conflict => RpcError::new(-32122, AppServerErrorName::QueueConflict),
        QueueError::Busy => RpcError::new(-32123, AppServerErrorName::QueueBusy),
        QueueError::Storage(_) => RpcError::new(-32124, AppServerErrorName::QueueOperationFailed),
    }
}
