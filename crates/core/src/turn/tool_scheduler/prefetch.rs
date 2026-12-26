//! Speculation is owned by one model attempt. No task can publish, interact,
//! execute a tool or issue a grant.
use super::*;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ToolCallScope;
use ash_async_utils::CancellationSource;
use ash_protocol::ToolCallBinding;
use std::sync::Mutex;
use tokio::sync::oneshot;

#[derive(Clone, Default)]
pub(in crate::turn) struct EarlyReviews(Option<Arc<Mutex<Option<Job>>>>);

struct Job {
    call: ToolCall,
    scope: ToolCallScope,
    source: CancellationSource,
    input: oneshot::Receiver<(ToolCallBinding, ActionReviewRequest)>,
    worker: tokio::task::JoinHandle<Result<Option<core_api::DeferredApproval>, CoreError>>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.source.cancel();
        self.worker.abort();
    }
}

impl EarlyReviews {
    pub(super) fn take(
        &self,
        call: &ToolCall,
        binding: Option<&ToolCallBinding>,
        current: &ActionReviewRequest,
    ) -> Option<core_api::PolicyFuture<'static, Option<core_api::DeferredApproval>>> {
        let mut job = self.0.as_ref()?.lock().ok()?.take()?;
        if job.call != *call {
            return None;
        }
        // Do not wait for a second preparation. Closing first ensures the worker
        // cannot start a model request after we decide to use the ordinary path.
        job.input.close();
        let (expected, mut preview) = job.input.try_recv().ok()?;
        if Some(&expected) != binding {
            return None;
        }
        // The reloadable host pins a generation and attaches the scope only at
        // commit. Never substitute a scope supplied by a different invocation.
        if preview.tool_call_scope().is_none() && current.tool_call_scope() == Some(&job.scope) {
            preview = preview.with_tool_call_scope(job.scope.clone());
        }
        if preview != *current {
            return None;
        }
        Some(Box::pin(async move {
            (&mut job.worker).await.map_err(|error| {
                CoreError::Policy(format!("automatic review task failed: {error}"))
            })?
        }))
    }
}

impl ToolScheduler {
    pub(in crate::turn) fn prefetch(
        self,
        scope: ToolCallScope,
        call: ToolCall,
        item_id: ItemId,
        sequence: u64,
        messages: Vec<ThreadItem>,
        cancellation: &CancellationToken,
    ) -> EarlyReviews {
        let source = cancellation.child_source();
        let token = source.token();
        let (ready, input) = oneshot::channel();
        let executor = self.executor.clone();
        let pending = call.clone();
        let owner = scope.clone();
        let worker = executor.spawn(async move {
            let mut snapshot = self.threads.read_thread(&owner.thread_id).await?;
            if snapshot.sequence != sequence
                || snapshot.started_tool_calls.contains(&pending.id)
                || snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id == &pending.id))
            {
                return Ok(None);
            }
            let Some(turn) = snapshot.turns.iter().find(|turn| turn.turn_id == owner.turn_id) else {
                return Ok(None);
            };
            let mode = turn.approval_mode;
            if mode != ash_protocol::ApprovalMode::Auto || !turn.tool_mode.exposes_direct_tools()
                || self.policy.revision() != turn.policy_revision.as_str() {
                return Ok(None);
            }
            if let Some(broker) = &self.code_mode
                && broker.bind_control_call(&pending, ash_protocol::ToolCallCaller::Direct)?.is_some()
            {
                return Ok(None);
            }
            let revision = turn.policy_revision.clone();
            self.policy.check_approval_mode(mode)?;
            self.validate_tool_context(&snapshot, &owner.turn_id, &pending.id, &pending)?;
            let facts = self.review_facts(&snapshot, &owner.turn_id, &pending)?;
            let Some(preview) = self.tools.preview_review(&pending, &facts).await? else {
                return Ok(None);
            };
            // Reflect only completed, untrusted assistant messages in a private
            // snapshot. The final history and all host evidence must match exactly.
            for message in messages {
                snapshot.item_sequences.insert(message.item_id().clone(), sequence.saturating_add(1));
                snapshot.items.push(message);
            }
            let request = self.complete_review_input(
                &snapshot, &owner.turn_id, &item_id, preview.request, preview.evidence,
            ).await?;
            if request.requires_manual_confirmation()
                || !matches!(request.phase(), ash_protocol::ActionReviewPhase::Initial)
                || request.tool_call_scope().is_some_and(|scope| scope != &owner)
            {
                return Ok(None);
            }
            let context = core_api::ActionPolicyContext {
                session: &snapshot.session_id,
                thread: &owner.thread_id,
                turn: &owner.turn_id,
            };
            let decision = crate::turn_policy::authoritative_decision(
                self.policy.as_ref(), revision.as_str(), mode, &request, &token, Some(&context),
            ).await?;
            if !matches!(decision, ExecutionDecision::AskUser(approval) if !approval.requires_explicit_confirmation())
                || token.is_cancelled()
            {
                return Ok(None);
            }
            let Some(classify) = self.policy.prefetch_approval(&request, &token) else {
                return Ok(None);
            };
            if ready.send((preview.binding, request.clone())).is_err() {
                return Ok(None);
            }
            crate::turn_policy::wait_for_policy(classify, &token).await.map(Some)
        });
        EarlyReviews(Some(Arc::new(Mutex::new(Some(Job {
            call,
            scope,
            source,
            input,
            worker,
        })))))
    }
}
