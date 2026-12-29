//! A managed restart continues work in a new Turn, without replaying a user submission.
use super::*;
use crate::TurnSnapshot;

const RESTART_NOTE: &str = "managed-restart";

impl ThreadSnapshot {
    /// The host only checkpoints active local work with an accepted user request.
    /// Other durable calls and pending interactions retain their own recovery protocols.
    pub fn restart_candidate(&self) -> Option<&TurnSnapshot> {
        let turn = self.turns.last()?;
        (turn.status == TurnStatus::Running
            && self.can_continue_after_restart(turn)
            && self
                .hook_runs
                .iter()
                .all(|run| run.status != ash_protocol::HookRunStatus::Running))
        .then_some(turn)
    }

    fn can_continue_after_restart(&self, turn: &TurnSnapshot) -> bool {
        self.status == ThreadStatus::Active
            && self.origin == ThreadOrigin::Root
            && self.parent_thread_id.is_none()
            && self.turn_execution_binding.is_none()
            && ash_protocol::SessionSource::from_session_id(&self.session_id).is_none()
            && turn.kind == TurnKind::Coding
            && !turn.execution_restart_required
            && turn.execution_backend_attempt.is_none()
            && turn.pending_interaction.is_none()
            && turn
                .tool_profile
                .as_ref()
                .is_none_or(|profile| profile.artifact().is_none())
            && matches!(
                turn.directory,
                None | Some(ash_protocol::SessionExecutionTarget::Local { .. })
            )
            // A local project may bind this Thread to a separate managed worktree.
            // The host must revalidate both the route and the effective directory.
            && matches!(
                self.execution_target,
                None | Some(ash_protocol::SessionExecutionTarget::Local { .. })
            )
            && (!self.has_resumable_tool_continuation(&turn.turn_id)
                || self.only_pending_sleep(&turn.turn_id))
            && turn.instructions.as_ref().is_some_and(|instructions| {
                instructions
                    .shared()
                    .iter()
                    .any(|note| note.owner == "core" && note.id == RESTART_NOTE)
                    || self.items.iter().rev().any(|item| {
                        item.turn_id() == &turn.turn_id
                            && matches!(
                                item,
                                ThreadItem::UserMessage { .. }
                                    | ThreadItem::UserAudioAttachment { .. }
                                    | ThreadItem::UserImage { .. }
                                    | ThreadItem::UserImageAttachment { .. }
                            )
                    })
            })
    }

    // A process-local timer has no external outcome to reconcile. Treating it as a
    // recoverable action on a cold start would resurrect a stopped conversation.
    pub(super) fn only_pending_sleep(&self, turn_id: &TurnId) -> bool {
        let mut pending = self.pending_tool_calls(turn_id);
        matches!(pending.next(), Some(ThreadItem::ToolCall {name, tool_call_id, binding, ..})
            if name.as_str() == "sleep" && self.started_tool_calls.contains(tool_call_id)
                && binding.as_ref().is_none_or(|binding| binding.source_chain.iter().any(|source|
                    matches!(source, ash_protocol::ToolSourceProvenance::Extension { id } if id == "sleep"))))
            && pending.next().is_none()
    }

    /// Only the two recovery transitions in append_turn_interruption may follow the saved
    /// position. A user cancellation also has a command receipt and must never be resumed.
    pub fn interrupted_restart_turn(
        &self,
        turn_id: &TurnId,
        sequence: u64,
    ) -> Option<&TurnSnapshot> {
        let turn = self.turns.last()?;
        (&turn.turn_id == turn_id
            && turn.status == TurnStatus::Interrupted
            && sequence.checked_add(2) == Some(self.sequence)
            && self.can_continue_after_restart(turn)
            && !self.commands.iter().any(|command| {
                matches!(&command.result,
                ThreadCommandResult::TurnInterrupted { turn_id: cancelled } if cancelled == turn_id)
            }))
        .then_some(turn)
    }

    fn restart_note(&self, turn: &TurnSnapshot) -> Result<TurnInstructions, CoreError> {
        let mut note = String::from(
            "The managed server restarted during the preceding task. Continue the original user request using the saved history. Check current state before repeating any action, especially one with no recorded outcome. If a timer was interrupted, recheck the condition and wait only for the remaining time if needed.",
        );
        if let Some(ThreadItem::ToolCall {
            item_id,
            arguments_json,
            ..
        }) = self.pending_tool_calls(&turn.turn_id).next()
            && let Some(started) = self.message_times.get(item_id)
            && let Ok(arguments) = serde_json::from_str::<serde_json::Value>(arguments_json)
            && let Some(duration) = arguments["duration_ms"].as_u64()
            && let Some(deadline) = started.checked_add(duration)
        {
            note.push_str(&format!(
                " The interrupted sleep in {} was due at Unix time {deadline} ms.",
                turn.turn_id
            ));
        }
        TurnInstructions::new("core", RESTART_NOTE, "v1", note)
            .map_err(|error| CoreError::InvalidInput(error.to_string()))
    }
}

impl ThreadController {
    /// A disconnected client must not cause idle shutdown while its Turn is sleeping.
    pub fn has_live_turns(&self) -> bool {
        !self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .is_empty()
    }

    /// Live leases distinguish currently executing Turns from recovered interactions.
    pub fn executing_turns(&self) -> Vec<(ThreadId, TurnId)> {
        self.turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .keys()
            .cloned()
            .collect()
    }

    /// Revalidate a one-shot handoff against authoritative history and the current policy.
    pub(crate) async fn start_restart_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        sequence: u64,
        policy_revision: &str,
    ) -> Result<Option<StartTurnResult>, CoreError> {
        let snapshot = self.read_thread(thread_id).await?;
        let Some(turn) = snapshot.interrupted_restart_turn(turn_id, sequence) else {
            return Ok(None);
        };
        if turn.policy_revision != policy_revision {
            return Ok(None);
        }
        let Some(instructions) = turn.instructions.clone() else {
            return Ok(None);
        };
        let request = StartGoalTurnRequest {
            context_policy: snapshot.context_policy(turn_id),
            command_id: CommandId::new(format!("managed-restart:{turn_id}"))
                .expect("nonempty command"),
            model: turn.model.clone(),
            reasoning_effort: turn.reasoning_effort,
            advisor: turn.advisor.clone(),
            instructions: instructions.with_shared(&snapshot.restart_note(turn)?),
            policy_revision: turn.policy_revision.clone(),
            approval_mode: turn.approval_mode,
            tool_mode: turn.tool_mode,
            tool_profile: turn.tool_profile.clone(),
        };
        self.start_continuation(thread_id, request, Some((snapshot.sequence, turn)))
            .await
    }
}
