use crate::MultiAgentCoordinator;
use crate::ThreadController;
use crate::ThreadSnapshot;
use crate::TurnExecutionBackend;
use crate::TurnExecutor;
use crate::turn::recover_dispatch;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::InteractionCancelReason;
use ash_protocol::MessageCheckpoint;
use ash_protocol::RequestId;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::StableTurnError;
use ash_protocol::ThreadArchiveReason;
use ash_protocol::ThreadCommand;
use ash_protocol::ThreadGoalStatus;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::ToolProfileSnapshot;
use ash_protocol::TurnId;
use ash_protocol::TurnStatus;
use core_api::AgentRuntime;
use core_api::CommandAcceptance;
use core_api::CompactThreadRequest;
use core_api::ContextInspection;
use core_api::ContextInspectionRequest;
use core_api::CoreError;
use core_api::CreateBranchRequest;
use core_api::CreateSideChatRequest;
use core_api::ForkThreadRequest;
use core_api::InteractionLifecycle;
use core_api::InterruptTurnRequest;
use core_api::ReplaceThreadRequest;
use core_api::ResolveTurnInteractionRequest;
use core_api::RestoreMessageRequest;
use core_api::RewindThreadRequest;
use core_api::SequenceExpectation;
use core_api::SessionView;
use core_api::SetGoalRequest;
use core_api::SetGoalResult;
use core_api::StartThreadRequest;
use core_api::SteerTurnRequest;
use core_api::SubmitShellRequest;
use core_api::SubmitTurnRequest;
use core_api::SubmittedCommand;
use core_api::ThreadUpdateSink;
use core_api::ThreadView;
use core_api::ThreadWorktreeBinder;
use core_api::TurnCommandIntent;
use core_api::TurnCommandObservation;
use core_api::TurnCommandTarget;
use core_api::TurnReceipt;

use std::collections::BTreeSet;
use std::sync::Arc;

/// Operation entrypoint over the shared Thread owner and one immutable execution selection.
/// This handle owns no second Thread state. Hosts select an environment before obtaining it.
pub struct Runtime<'a> {
    threads: &'a ThreadController,
    agents: &'a MultiAgentCoordinator,
    executor: TurnExecutor,
    backend: &'a dyn TurnExecutionBackend,
    binder: &'a dyn ThreadWorktreeBinder,
    updates: Arc<dyn ThreadUpdateSink>,
}

impl<'a> Runtime<'a> {
    pub fn new(
        threads: &'a ThreadController,
        agents: &'a MultiAgentCoordinator,
        executor: TurnExecutor,
        backend: &'a dyn TurnExecutionBackend,
        binder: &'a dyn ThreadWorktreeBinder,
        updates: Arc<dyn ThreadUpdateSink>,
    ) -> Self {
        Self {
            threads,
            agents,
            executor,
            backend,
            binder,
            updates,
        }
    }

    /// Admits and binds a Turn before dispatch; host admission locks must be released
    /// before backend startup can synchronously publish a terminal update.
    pub async fn submit_turn_with_admission(
        &self,
        thread_id: &ThreadId,
        request: SubmitTurnRequest,
        admit: impl AsyncFnOnce(
            &ThreadId,
            crate::StartTurnRequest,
            Option<ash_protocol::TurnModelRouting>,
        ) -> Result<crate::StartTurnResult, CoreError>,
        schedule_title: impl FnOnce(crate::ThreadTitleRequest, Arc<dyn ThreadUpdateSink>),
    ) -> Result<TurnReceipt, CoreError> {
        let automatic_model = request.model_routing.is_some();
        let task_command = request.instructions.task_command();
        if let Some(receipt) = self
            .replay_turn(
                thread_id,
                &request.command_id,
                SubmittedCommand::Turn {
                    kind: request.kind,
                    input: &request.input,
                    tool_mode: request.tool_mode,

                    task_command,
                    automatic_model,
                },
            )
            .await?
        {
            return Ok(receipt);
        }
        let snapshot = self.threads.read_thread(thread_id).await?;
        let before = snapshot.sequence;
        let needs_title = request.kind == ash_protocol::TurnKind::Coding
            && snapshot.title.is_empty()
            && crate::thread_title::first_message(&snapshot).is_none();
        drop(snapshot);
        let command_id = request.command_id.clone();
        let input = request.input.clone();
        let tool_mode = request.tool_mode;
        let kind = request.kind;
        let mut tool_profile = self.executor.tool_profile_snapshot()?;
        tool_profile.allowed_tools = request.allowed_tools;

        let start = admit(
            thread_id,
            crate::StartTurnRequest {
                context_policy: request.context_policy,
                command_id: request.command_id,
                expected_sequence: request.expected_sequence,
                model: request.model,
                reasoning_effort: request.reasoning_effort,
                advisor: request.advisor,
                kind: request.kind,
                instructions: request.instructions,
                policy_revision: self.executor.policy_revision(),
                approval_mode: request.approval_mode,
                tool_mode,
                tool_profile: Some(tool_profile),
                activated_skills: request.activated_skills,
                input: request.input,
            },
            request.model_routing,
        )
        .await?;
        if start.disposition == crate::StartTurnDisposition::Replayed {
            return self
                .replay_turn(
                    thread_id,
                    &command_id,
                    SubmittedCommand::Turn {
                        kind,
                        input: &input,
                        tool_mode,
                        task_command,
                        automatic_model,
                    },
                )
                .await?
                .ok_or_else(|| CoreError::Journal("accepted Turn receipt is missing".into()));
        }
        self.publish(thread_id, before).await?;
        if needs_title
            && let Ok(snapshot) = self.threads.read_thread(thread_id).await
            && let Some(title) = crate::ThreadTitleRequest::for_turn(&snapshot, &start.turn_id)
        {
            schedule_title(title, Arc::clone(&self.updates));
        }
        self.dispatch(
            thread_id,
            &start.turn_id,
            self.backend.start(thread_id, &start.turn_id).await,
        )
        .await?;
        Ok(TurnReceipt {
            turn_id: start.turn_id,
            sequence: start.sequence,
        })
    }

    /// Admit and dispatch a managed continuation through the ordinary backend and update sink.
    pub async fn continue_after_restart(
        &self,
        thread: &ThreadId,
        turn: &TurnId,
        sequence: u64,
    ) -> Result<(), CoreError> {
        let before = self.threads.thread_sequence(thread).await?;
        let Some(start) = self
            .threads
            .start_restart_turn(thread, turn, sequence, &self.executor.policy_revision())
            .await?
        else {
            return Ok(());
        };
        if start.disposition == crate::StartTurnDisposition::Created {
            self.publish(thread, before).await?;
            self.dispatch(
                thread,
                &start.turn_id,
                self.backend.start(thread, &start.turn_id).await,
            )
            .await?;
        }
        Ok(())
    }

    async fn publish(&self, thread_id: &ThreadId, after: u64) -> Result<(), CoreError> {
        for update in self.threads.thread_updates_after(thread_id, after).await? {
            self.updates.publish_committed(update).await;
        }
        Ok(())
    }

    async fn dispatch(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        result: Result<(), CoreError>,
    ) -> Result<(), CoreError> {
        if let Err(error) = result {
            let before = self.threads.read_thread(thread_id).await?;
            if before
                .turns
                .iter()
                .any(|turn| &turn.turn_id == turn_id && turn.is_active())
            {
                self.threads
                    .fail_turn(
                        thread_id,
                        turn_id,
                        StableTurnError::model_invocation_failed(),
                    )
                    .await?;
                self.publish(thread_id, before.sequence).await?;
            }
            return Err(error);
        }
        Ok(())
    }

    fn sessions(&self) -> Result<BTreeSet<SessionId>, CoreError> {
        Ok(self
            .threads
            .list_loaded_threads()?
            .into_iter()
            .map(|thread| thread.session_id)
            .collect())
    }
}

fn command_acceptance(
    snapshot: &ThreadSnapshot,
    command_id: &CommandId,
    command: TurnCommandIntent<'_>,
) -> CommandAcceptance {
    let Some(entry) = snapshot
        .commands
        .iter()
        .find(|entry| &entry.receipt.command_id == command_id)
    else {
        return CommandAcceptance::Unseen;
    };
    let matches = match (&entry.receipt.command, command) {
        (
            ThreadCommand::StartTurn {
                input,
                tool_mode,
                approval_mode,
                model_routing,
                instructions,
                ..
            },
            TurnCommandIntent::Start {
                task_command,
                input: wanted,
                tool_mode: mode_tool,
                approval_mode: approval,
                automatic_model,
            },
        ) => {
            input == wanted
                && instructions
                    .as_ref()
                    .and_then(ash_protocol::TurnInstructions::task_command)
                    == task_command
                && *tool_mode == mode_tool
                && *approval_mode == approval
                && model_routing.is_some() == automatic_model
        }
        (
            ThreadCommand::SteerTurn { input, turn_id },
            TurnCommandIntent::Steer {
                input: wanted,
                turn_id: target,
            },
        ) => input == wanted && turn_id == target,
        _ => false,
    };
    if !matches {
        return CommandAcceptance::Conflict;
    }
    match &entry.result {
        crate::ThreadCommandResult::TurnAccepted { turn_id }
        | crate::ThreadCommandResult::TurnSteered { turn_id } => {
            CommandAcceptance::Accepted(turn_id.clone())
        }
        _ => CommandAcceptance::Conflict,
    }
}

impl AgentRuntime for Runtime<'_> {
    async fn read_thread_history(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<ash_thread_store::ThreadHistoryPage, CoreError> {
        self.threads.read_thread_history(thread_id, window).await
    }
    async fn read_history_item(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        ordinal: u32,
    ) -> Result<Option<ash_protocol::ThreadItem>, CoreError> {
        self.threads
            .read_history_item(session_id, thread_id, turn_id, ordinal)
            .await
    }

    async fn inspect_context(
        &self,
        request: ContextInspectionRequest<'_>,
    ) -> Result<ContextInspection, CoreError> {
        self.executor.inspect_context(request).await
    }

    async fn submit_turn(
        &self,
        thread_id: &ThreadId,
        request: SubmitTurnRequest,
    ) -> Result<TurnReceipt, CoreError> {
        self.submit_turn_with_admission(
            thread_id,
            request,
            async |thread, request, routing| {
                self.threads
                    .start_turn_with_model_routing(thread, request, None, routing)
                    .await
            },
            |_, _| {},
        )
        .await
    }

    async fn submit_tool(
        &self,
        thread_id: &ThreadId,
        request: core_api::SubmitToolRequest,
    ) -> Result<TurnReceipt, CoreError> {
        let before = self.threads.read_thread(thread_id).await?;
        let start = self
            .threads
            .start_tool_turn(
                thread_id,
                crate::StartToolTurnRequest {
                    command_id: request.command_id,
                    expected_sequence: request.expected_sequence,
                    policy_revision: self.executor.policy_revision(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    call: request.call,
                    binding: request.binding,
                },
            )
            .await?;
        if start.disposition == crate::StartTurnDisposition::Replayed {
            validate_replayed_turn(&before, &start.turn_id)?;
        } else {
            self.publish(thread_id, before.sequence).await?;
            self.dispatch(
                thread_id,
                &start.turn_id,
                self.executor.start(thread_id, &start.turn_id).await,
            )
            .await?;
        }
        Ok(TurnReceipt {
            turn_id: start.turn_id,
            sequence: start.sequence,
        })
    }

    async fn submit_shell(
        &self,
        thread_id: &ThreadId,
        request: SubmitShellRequest,
    ) -> Result<TurnReceipt, CoreError> {
        let before = self.threads.read_thread(thread_id).await?;
        let tool_call_id = ToolCallId::new(format!("shell-turn-{}", request.command_id))
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        let call = ToolCall {
            id: tool_call_id.clone(),
            name: ToolName::new("shell-command").expect("static Tool name"),
            arguments: serde_json::json!({"program": request.invocation.program, "arguments": request.invocation.arguments, "working_directory": request.invocation.working_directory}),
        };
        let start = self
            .threads
            .start_shell_turn(
                thread_id,
                crate::StartShellTurnRequest {
                    command_id: request.command_id,
                    expected_sequence: request.expected_sequence,
                    policy_revision: self.executor.policy_revision(),
                    approval_mode: request.approval_mode,
                    tool_call_id,
                    binding: self
                        .executor
                        .bind_tool_call(&call, ToolCallCaller::Direct)?,
                    invocation: request.invocation,
                },
            )
            .await?;
        if start.disposition == crate::StartTurnDisposition::Replayed {
            validate_replayed_turn(&before, &start.turn_id)?;
        } else {
            self.publish(thread_id, before.sequence).await?;
            self.dispatch(
                thread_id,
                &start.turn_id,
                self.executor.start(thread_id, &start.turn_id).await,
            )
            .await?;
        }
        Ok(TurnReceipt {
            turn_id: start.turn_id,
            sequence: start.sequence,
        })
    }

    async fn compact_thread(
        &self,
        thread_id: &ThreadId,
        request: CompactThreadRequest,
    ) -> Result<TurnReceipt, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let start = self
            .threads
            .start_context_compaction(
                thread_id,
                crate::StartContextCompactionRequest {
                    command_id: request.command_id,
                    expected_sequence: request.expected_sequence,
                    model: request.model,
                    compact_guidance: request.compact_guidance,
                    retention_prompt: request.retention_prompt,
                    policy_revision: self.executor.policy_revision(),
                },
            )
            .await?;
        if start.disposition == crate::StartTurnDisposition::Created {
            self.publish(thread_id, before).await?;
            self.dispatch(
                thread_id,
                &start.turn_id,
                self.backend.start(thread_id, &start.turn_id).await,
            )
            .await?;
        }
        Ok(TurnReceipt {
            turn_id: start.turn_id,
            sequence: start.sequence,
        })
    }

    async fn replay_turn(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        command: SubmittedCommand<'_>,
    ) -> Result<Option<TurnReceipt>, CoreError> {
        let snapshot = self.threads.read_thread(thread_id).await?;
        let Some(entry) = snapshot
            .commands
            .iter()
            .find(|entry| &entry.receipt.command_id == command_id)
        else {
            return Ok(None);
        };
        let matches = match (&entry.receipt.command, command) {
            (
                ThreadCommand::StartTurn {
                    input,
                    tool_mode,
                    kind,
                    model_routing,
                    instructions,
                    ..
                },
                SubmittedCommand::Turn {
                    kind: wanted_kind,
                    input: wanted,
                    tool_mode: wanted_tool_mode,

                    task_command,
                    automatic_model,
                },
            ) => {
                input == wanted
                    && *tool_mode == wanted_tool_mode
                    && *kind == wanted_kind
                    && instructions
                        .as_ref()
                        .and_then(ash_protocol::TurnInstructions::task_command)
                        == task_command
                    && model_routing.is_some() == automatic_model
            }
            (
                ThreadCommand::StartTurn {
                    input,
                    instructions,
                    ..
                },
                SubmittedCommand::Input {
                    input: wanted,
                    task_command,
                },
            ) => {
                input == wanted
                    && instructions
                        .as_ref()
                        .and_then(ash_protocol::TurnInstructions::task_command)
                        == task_command
            }
            _ => false,
        };
        if !matches {
            return Err(CoreError::CommandConflict);
        }
        let turn_id = match &entry.result {
            crate::ThreadCommandResult::TurnAccepted { turn_id } => turn_id,
            _ => return Err(CoreError::CommandConflict),
        };
        validate_replayed_turn(&snapshot, turn_id)?;
        Ok(Some(TurnReceipt {
            turn_id: turn_id.clone(),
            sequence: entry.response_sequence,
        }))
    }

    async fn observe_turn_command(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        command: TurnCommandIntent<'_>,
    ) -> Result<TurnCommandObservation, CoreError> {
        self.threads
            .with_thread_snapshot(thread_id, |snapshot| {
                let target = match &command {
                    TurnCommandIntent::Start { .. } if snapshot.has_active_turn() => {
                        TurnCommandTarget::StartBusy
                    }
                    TurnCommandIntent::Start { .. } => TurnCommandTarget::StartReady,
                    TurnCommandIntent::Steer { turn_id, .. } => match snapshot
                        .turns
                        .iter()
                        .rev()
                        .find(|turn| &turn.turn_id == *turn_id)
                    {
                        Some(turn) if turn.is_active() => TurnCommandTarget::SteerActive {
                            turn_id: turn.turn_id.clone(),
                            mode: turn.execution_approach(),
                        },
                        Some(turn) => TurnCommandTarget::SteerFinished {
                            mode: turn.execution_approach(),
                        },
                        None => TurnCommandTarget::SteerMissing,
                    },
                };
                Ok(TurnCommandObservation {
                    session_id: snapshot.session_id.clone(),
                    sequence: snapshot.sequence,
                    status: snapshot.status,
                    target,
                    acceptance: command_acceptance(&snapshot, command_id, command),
                })
            })
            .await
    }

    async fn accepted_turn(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
    ) -> Result<Option<TurnId>, CoreError> {
        Ok(self
            .threads
            .read_thread(thread_id)
            .await?
            .commands
            .iter()
            .find(|entry| &entry.receipt.command_id == command_id)
            .and_then(|entry| match &entry.result {
                crate::ThreadCommandResult::TurnAccepted { turn_id } => Some(turn_id.clone()),
                _ => None,
            }))
    }

    async fn steer_turn(
        &self,
        thread_id: &ThreadId,
        request: SteerTurnRequest,
    ) -> Result<TurnReceipt, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let turn_id = request.turn_id.clone();
        let command_id = request.command_id.clone();
        let input = request.input.clone();
        let result = self.threads.steer_turn(thread_id, request).await?;
        let sequence = match result.disposition {
            crate::SteerTurnDisposition::Steered => {
                self.publish(thread_id, before).await?;
                self.dispatch(
                    thread_id,
                    &turn_id,
                    self.backend.steer(thread_id, &turn_id, &command_id, &input),
                )
                .await?;
                let sequence = self
                    .threads
                    .mark_turn_steer_delivered(thread_id, &turn_id, &command_id)
                    .await?;
                self.publish(thread_id, result.sequence).await?;
                sequence
            }
            crate::SteerTurnDisposition::Replayed => self
                .threads
                .read_thread(thread_id)
                .await?
                .steer_deliveries
                .get(&command_id)
                .copied()
                .ok_or_else(|| CoreError::Execution("steer delivery was not completed".into()))?,
        };
        Ok(TurnReceipt { turn_id, sequence })
    }

    async fn replay_steer(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        turn_id: &TurnId,
        input: &[ash_protocol::UserInput],
    ) -> Result<Option<TurnReceipt>, CoreError> {
        let snapshot = self.threads.read_thread(thread_id).await?;
        let Some(&sequence) = snapshot.steer_deliveries.get(command_id) else {
            return Ok(None);
        };
        let matches = snapshot.commands.iter().any(|entry| {
            &entry.receipt.command_id == command_id
                && matches!(&entry.receipt.command, ThreadCommand::SteerTurn {
                    turn_id: original_turn, input: original_input,
                } if original_turn == turn_id && original_input == input)
        });
        if !matches {
            return Err(CoreError::CommandConflict);
        }
        Ok(Some(TurnReceipt {
            turn_id: turn_id.clone(),
            sequence,
        }))
    }

    async fn interrupt_turn(
        &self,
        thread_id: &ThreadId,
        request: InterruptTurnRequest,
    ) -> Result<u64, CoreError> {
        let before = self.threads.read_thread(thread_id).await?;
        let sequences = self
            .threads
            .list_session_threads(&before.session_id)
            .await?;
        let turn_id = request.turn_id.clone();
        let interrupted = self.threads.interrupt_turn(thread_id, request).await?;
        // Retries finish the original cancellation saga without touching a later Turn's children.
        self.agents
            .cancel_turn_descendants(thread_id, &turn_id)
            .await?;
        for thread in sequences {
            self.publish(&thread.thread_id, thread.sequence).await?;
        }
        Ok(interrupted.sequence)
    }

    async fn resolve_interaction(
        &self,
        thread_id: &ThreadId,
        request: ResolveTurnInteractionRequest,
    ) -> Result<u64, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let turn_id = request.turn_id.clone();
        let result = self
            .threads
            .resolve_turn_interaction(thread_id, request)
            .await?;
        self.publish(thread_id, before).await?;
        if result.disposition == crate::ResolveTurnInteractionDisposition::Resolved
            && !result.live_execution_woken
        {
            self.dispatch(
                thread_id,
                &turn_id,
                self.backend.resume(thread_id, &turn_id).await,
            )
            .await?;
        }
        Ok(result.sequence)
    }

    async fn replay_interaction_resolution(
        &self,
        thread_id: &ThreadId,
        request: &ResolveTurnInteractionRequest,
    ) -> Result<Option<u64>, CoreError> {
        self.threads
            .replay_interaction_resolution(thread_id, request)
            .await
    }

    async fn replay_advisor_configuration(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        selection: &ash_protocol::AdvisorSelection,
    ) -> Result<Option<u64>, CoreError> {
        let snapshot = self.threads.read_thread(thread_id).await?;
        let Some(entry) = snapshot
            .commands
            .iter()
            .find(|entry| &entry.receipt.command_id == command_id)
        else {
            return Ok(None);
        };
        if entry.receipt.command
            != (ThreadCommand::ConfigureAdvisor {
                selection: selection.clone(),
            })
        {
            return Err(CoreError::CommandConflict);
        }
        Ok(Some(entry.response_sequence))
    }

    async fn rename_thread(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        title: String,
        source: ash_protocol::ThreadTitleSource,
    ) -> Result<u64, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let sequence = self
            .threads
            .rename_thread(thread_id, command_id, title, source)
            .await?;
        self.publish(thread_id, before).await?;
        Ok(sequence)
    }

    async fn configure_advisor(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        expected_sequence: SequenceExpectation,
        selection: ash_protocol::AdvisorSelection,
    ) -> Result<u64, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let sequence = self
            .threads
            .configure_advisor(thread_id, command_id, expected_sequence, selection)
            .await?;
        self.publish(thread_id, before).await?;
        Ok(sequence)
    }

    async fn set_goal(
        &self,
        thread_id: &ThreadId,
        request: SetGoalRequest,
    ) -> Result<SetGoalResult, CoreError> {
        let snapshot = self.threads.read_thread(thread_id).await?;
        let result = self.threads.set_goal(thread_id, request).await?;
        if result.created {
            self.threads
                .observe_goal_creation(async || {
                    self.executor
                        .goal_creation_effort(snapshot.turns.last())
                        .await
                })
                .await;
        }
        let before = snapshot.sequence;
        drop(snapshot);
        self.publish(thread_id, before).await?;
        if result.changed && result.goal.status == ThreadGoalStatus::Active {
            self.executor
                .resume_extension_continuation(thread_id)
                .await?;
        }
        Ok(result)
    }
    async fn clear_goal(&self, thread_id: &ThreadId) -> Result<bool, CoreError> {
        let before = self.threads.thread_sequence(thread_id).await?;
        let cleared = self.threads.clear_goal(thread_id).await?;
        self.publish(thread_id, before).await?;
        Ok(cleared)
    }
    async fn archive_session(
        &self,
        session_id: &SessionId,
        command_id: &CommandId,
        reason: ThreadArchiveReason,
    ) -> Result<(), CoreError> {
        let before = self.threads.list_session_threads(session_id).await?;
        self.threads
            .archive_session_threads(session_id, command_id, reason)
            .await?;
        if reason == ThreadArchiveReason::Stopped {
            for thread in &before {
                self.agents.cancel_descendants(&thread.thread_id).await?;
            }
        }
        for thread in before {
            self.publish(&thread.thread_id, thread.sequence).await?;
        }
        Ok(())
    }
    async fn archive_thread(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        command_id: &CommandId,
    ) -> Result<(), CoreError> {
        if thread_id.as_str() == session_id.as_str() {
            return Err(CoreError::InvalidInput(
                "Archive the main Thread through its Session".into(),
            ));
        }
        let before = self.threads.thread_sequence(thread_id).await?;
        self.threads
            .archive_session_thread(
                session_id,
                thread_id,
                command_id,
                ThreadArchiveReason::Completed,
            )
            .await?;
        self.publish(thread_id, before).await
    }
    async fn delete_session_threads(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, CoreError> {
        self.threads.delete_session_threads(session_id).await
    }
    fn has_active_turns(&self) -> Result<bool, CoreError> {
        Ok(self
            .threads
            .list_loaded_threads()?
            .iter()
            .any(|thread| thread.has_active_turn()))
    }
    fn tool_profile(&self) -> Result<ToolProfileSnapshot, CoreError> {
        self.executor.tool_profile_snapshot()
    }

    fn agent_tool_catalog(&self) -> core_api::AgentToolCatalog {
        self.executor.agent_tool_catalog()
    }
    fn resolve_tool_scope(
        &self,
        scope: &ash_protocol::ToolScope,
    ) -> Result<Vec<ToolName>, CoreError> {
        self.executor.resolve_tool_scope(scope)
    }
    async fn cancel_interaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request_id: &RequestId,
        reason: InteractionCancelReason,
    ) -> Result<(), CoreError> {
        let before = self.threads.read_thread(thread_id).await?;
        if !before
            .turns
            .iter()
            .find(|turn| &turn.turn_id == turn_id)
            .and_then(|turn| turn.pending_interaction.as_ref())
            .is_some_and(|interaction| &interaction.request_id == request_id)
        {
            return Ok(());
        }
        let cancelled = self
            .threads
            .cancel_turn_interaction(
                thread_id,
                crate::CancelTurnInteractionRequest {
                    turn_id: turn_id.clone(),
                    request_id: request_id.clone(),
                    reason,
                },
            )
            .await?;
        self.publish(thread_id, before.sequence).await?;
        if !cancelled.live_execution_woken {
            self.dispatch(
                thread_id,
                turn_id,
                self.backend.resume(thread_id, turn_id).await,
            )
            .await?;
        }
        Ok(())
    }
    async fn recover_agents(&self) -> Result<usize, CoreError> {
        let mut count = 0;
        for session_id in self.sessions()? {
            for spawned in self.agents.recover_session(&session_id).await? {
                let child = self.threads.read_thread(&spawned.child_thread_id).await?;
                if child.turns.iter().any(|turn| {
                    turn.turn_id == spawned.child_turn_id
                        && turn.status == TurnStatus::Running
                        && !child.has_resumable_tool_continuation(&turn.turn_id)
                }) {
                    if recover_dispatch(
                        self.threads,
                        self.updates.as_ref(),
                        &spawned.child_thread_id,
                        &spawned.child_turn_id,
                        self.backend
                            .start(&spawned.child_thread_id, &spawned.child_turn_id)
                            .await,
                    )
                    .await?
                    {
                        count += 1;
                    }
                }
            }
        }
        Ok(count)
    }
    async fn recover_tools(&self) -> Result<usize, CoreError> {
        self.executor
            .resume_recovered_tool_continuations_in_sessions(&self.sessions()?)
            .await
    }
    async fn recover_extensions(&self) -> Result<usize, CoreError> {
        self.executor
            .resume_recovered_extension_turns_in_sessions(&self.sessions()?)
            .await
    }
    async fn read_thread(&self, thread_id: &ThreadId) -> Result<ThreadView, CoreError> {
        self.threads.read_thread(thread_id).await.map(Into::into)
    }

    async fn has_local_execution_root(
        &self,
        thread_id: &ThreadId,
        directory: &std::path::Path,
    ) -> Result<bool, CoreError> {
        self.threads.with_execution_target(thread_id, |target| {
            matches!(target, Some(SessionExecutionTarget::Local { root }) if root == directory)
        }).await
    }

    async fn read_voice_history(
        &self,
        query: &ash_protocol::VoiceHistoryQuery,
    ) -> Result<ash_protocol::VoiceHistoryPage, CoreError> {
        self.threads.read_voice_history(query).await
    }
    async fn read_transcript_metadata(
        &self,
        thread: &ash_protocol::Thread,
    ) -> Result<core_api::ThreadTranscriptMetadata, CoreError> {
        self.threads.read_transcript_metadata(thread).await
    }
    async fn read_started_thread(
        &self,
        command_id: &CommandId,
    ) -> Result<Option<ThreadView>, CoreError> {
        self.threads
            .read_started_thread(command_id)
            .await
            .map(|thread| thread.map(Into::into))
    }
    async fn read_session(&self, session_id: &SessionId) -> Result<SessionView, CoreError> {
        let threads = self.threads.list_session_threads(session_id).await?;
        let agent_tree = crate::project_agent_tree(&threads);
        Ok(SessionView {
            threads: threads.into_iter().map(Into::into).collect(),
            agent_tree,
        })
    }

    async fn read_session_history(
        &self,
        session_id: &SessionId,
        turn_limit: std::num::NonZeroU32,
    ) -> Result<core_api::SessionHistoryView, CoreError> {
        self.threads
            .read_session_history(session_id, turn_limit)
            .await
    }
    async fn list_sessions(&self) -> Result<Vec<ash_protocol::Session>, CoreError> {
        self.threads.list_sessions().await
    }

    async fn daily_model_usage(
        &self,
        boundaries: &[u64],
        access: Option<ash_protocol::SessionAccess>,
    ) -> Result<Vec<Vec<ash_protocol::ModelUsageGroup>>, CoreError> {
        crate::model_usage::daily_model_usage(self.threads.usage.as_ref(), boundaries, access).await
    }

    async fn usage_by_session(
        &self,
        boundaries: &[u64],
        access: Option<ash_protocol::SessionAccess>,
    ) -> Result<Vec<ash_protocol::ModelSessionUsage>, CoreError> {
        crate::model_usage::session_usage(self.threads.usage.as_ref(), boundaries, access).await
    }

    async fn clear_model_usage(&self) -> Result<u64, CoreError> {
        self.threads
            .usage
            .clear_usage()
            .await
            .map_err(|err| CoreError::Journal(err.to_string()))
    }

    async fn list_sessions_page(
        &self,
        query: &ash_thread_store::SessionCatalogQuery,
    ) -> Result<ash_thread_store::SessionCatalogPage, CoreError> {
        self.threads.list_sessions_page(query).await
    }
    async fn list_sessions_by_ids(
        &self,
        ids: &[SessionId],
    ) -> Result<Vec<ash_protocol::Session>, CoreError> {
        self.threads.list_sessions_by_ids(ids).await
    }
    async fn read_session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<ash_protocol::Session>, CoreError> {
        self.threads.read_session_catalog(session_id).await
    }
    async fn list_thread_catalog(
        &self,
    ) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, CoreError> {
        self.threads.list_thread_catalog().await
    }
    async fn session_thread_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, CoreError> {
        self.threads.session_thread_catalog(session_id).await
    }
    async fn read_agent(
        &self,
        agent_id: &AgentId,
    ) -> Result<agent_graph_store::AgentRecord, CoreError> {
        self.threads.read_agent(agent_id).await
    }
    async fn list_agent_threads(
        &self,
        agent_id: &AgentId,
    ) -> Result<Vec<agent_graph_store::ThreadBinding>, CoreError> {
        self.threads.list_agent_threads(agent_id).await
    }
    async fn message_checkpoints(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<MessageCheckpoint>, CoreError> {
        self.threads.message_checkpoints(thread_id).await
    }
    async fn move_thread_history(
        &self,
        request: core_api::MoveThreadHistoryRequest,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .move_thread_history(request)
            .await
            .map(Into::into)
    }
    async fn thread_history_state(
        &self,
        thread_id: &ThreadId,
    ) -> Result<ash_protocol::ThreadHistoryState, CoreError> {
        self.threads.thread_history_state(thread_id).await
    }
    async fn restore_session(&self, session_id: &SessionId) -> Result<ThreadView, CoreError> {
        self.threads
            .restore_session(session_id)
            .await
            .map(Into::into)
    }
    async fn thread_updates_after(
        &self,
        thread_id: &ThreadId,
        after_sequence: u64,
    ) -> Result<Vec<ThreadUpdateEnvelope>, CoreError> {
        self.threads
            .thread_updates_after(thread_id, after_sequence)
            .await
    }
    async fn start_thread(&self, request: StartThreadRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .start_thread(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn prepare_session_thread(
        &self,
        request: StartThreadRequest,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .prepare_session_thread(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn publish_session_thread(&self, thread_id: &ThreadId) -> Result<(), CoreError> {
        self.threads.publish_session_thread(thread_id).await
    }
    async fn create_branch(&self, request: CreateBranchRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .create_branch(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn fork_thread(&self, request: ForkThreadRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .fork_thread(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn fork_team_member(
        &self,
        request: ForkThreadRequest,
        member: core_api::TeamMemberFork,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .fork_team_member(self.binder, request, member)
            .await
            .map(Into::into)
    }
    async fn create_side_chat(
        &self,
        request: CreateSideChatRequest,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .create_side_chat(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn fork_session(&self, request: ForkThreadRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .fork_session(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn move_thread_to_session(
        &self,
        thread_id: &ThreadId,
        source: &SessionId,
        destination: &SessionId,
        command_id: CommandId,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .move_thread_to_session(thread_id, source, destination, command_id)
            .await
            .map(Into::into)
    }
    async fn change_session_directory<Prepare, Activate>(
        &self,
        session_id: &SessionId,
        root: Option<&std::path::Path>,
        command_id: CommandId,
        prepare: impl FnMut(&ThreadId, Option<&SessionExecutionTarget>) -> Prepare + Send,
        activate: impl FnMut(&ThreadId, u64) -> Activate + Send,
    ) -> Result<ThreadView, CoreError>
    where
        Prepare: Future<Output = Result<(), CoreError>> + Send,
        Activate: Future<Output = Result<(), CoreError>> + Send,
    {
        self.threads
            .change_session_directory(session_id, root, command_id, prepare, activate)
            .await
            .map(Into::into)
    }
    async fn fork_comparison(
        &self,
        request: ForkThreadRequest,
        comparison: core_api::ComparisonFork,
    ) -> Result<ThreadView, CoreError> {
        self.threads
            .fork_comparison(self.binder, request, comparison)
            .await
            .map(Into::into)
    }
    async fn replace_thread(&self, request: ReplaceThreadRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .replace_thread(self.binder, request)
            .await
            .map(Into::into)
    }
    async fn rewind_thread(&self, request: RewindThreadRequest) -> Result<ThreadView, CoreError> {
        self.threads
            .rewind_thread(self.binder, request)
            .await
            .map(Into::into)
    }

    async fn read_rewound_thread(
        &self,
        request: &RewindThreadRequest,
    ) -> Result<Option<ThreadView>, CoreError> {
        self.threads
            .read_rewound_thread(request)
            .await
            .map(|thread| thread.map(Into::into))
    }

    async fn restore_message(
        &self,
        request: RestoreMessageRequest,
    ) -> Result<ThreadView, CoreError> {
        let command = request.command_id.clone();
        let thread_id = request.source_thread_id.clone();
        let history_only = request.history_only;
        let restored = self.threads.restore_message(self.binder, request).await?;
        if history_only {
            return Ok(restored.into());
        }
        let ThreadOrigin::Message {
            parent_sequence, ..
        } = restored.origin
        else {
            return Err(CoreError::Journal("restoration origin is missing".into()));
        };
        let source = self
            .threads
            .read_thread_at_sequence(&thread_id, parent_sequence)
            .await?;
        for turn in source.turns.iter().filter(|turn| turn.is_active()) {
            let current = self.threads.read_thread(&thread_id).await?;
            if current
                .turns
                .iter()
                .any(|candidate| candidate.turn_id == turn.turn_id && candidate.is_active())
            {
                self.interrupt_turn(
                    &thread_id,
                    InterruptTurnRequest {
                        command_id: CommandId::new(format!(
                            "restore-interrupt:{}:{}",
                            command, turn.turn_id
                        ))
                        .map_err(|error| CoreError::InvalidInput(error.to_string()))?,
                        expected_sequence: SequenceExpectation::Exact(current.sequence),
                        turn_id: turn.turn_id.clone(),
                    },
                )
                .await?;
            }
        }
        Ok(restored.into())
    }
}

fn validate_replayed_turn(snapshot: &ThreadSnapshot, turn_id: &TurnId) -> Result<(), CoreError> {
    let turn = snapshot
        .turns
        .iter()
        .find(|turn| &turn.turn_id == turn_id)
        .ok_or_else(|| CoreError::Journal("accepted Turn is missing".into()))?;
    match turn.status {
        TurnStatus::Failed | TurnStatus::Interrupted => Err(CoreError::Execution(
            "accepted Turn has terminated unsuccessfully".into(),
        )),
        TurnStatus::Cancelling => Err(CoreError::Execution("accepted Turn is cancelling".into())),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

impl InteractionLifecycle for ThreadController {
    async fn expire_interaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request_id: &RequestId,
        now_unix_ms: u64,
    ) -> Result<Option<Vec<ThreadUpdateEnvelope>>, CoreError> {
        let snapshot = self.read_thread(thread_id).await?;
        let expired = snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == turn_id)
            .and_then(|turn| turn.pending_interaction.as_ref())
            .filter(|interaction| &interaction.request_id == request_id)
            .and_then(|interaction| interaction.deadline)
            .is_some_and(|deadline| deadline.expires_at_unix_ms <= now_unix_ms);
        if !expired {
            return Ok(None);
        }
        self.cancel_turn_interaction(
            thread_id,
            crate::CancelTurnInteractionRequest {
                turn_id: turn_id.clone(),
                request_id: request_id.clone(),
                reason: InteractionCancelReason::DeadlineElapsed,
            },
        )
        .await?;
        self.fail_turn(
            thread_id,
            turn_id,
            StableTurnError::interaction_deadline_elapsed(),
        )
        .await?;
        self.thread_updates_after(thread_id, snapshot.sequence)
            .await
            .map(Some)
    }
}
