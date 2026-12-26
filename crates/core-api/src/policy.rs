use crate::CoreError;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;

/// Supplies project-bound background after action preparation. Implementations must resolve the
/// exact Thread's directory authority, recheck provenance, and never turn observations into grants.
pub trait ReviewEnvironmentService: Send + Sync {
    fn evidence<'a>(
        &'a self,
        thread: &'a ash_protocol::ThreadId,
        request: &'a ActionReviewRequest,
    ) -> PolicyFuture<'a, Vec<ash_protocol::ReviewEvidence>>;
}

/// Durable caller facts needed to scope temporary grants and reused approvals.
pub struct ActionPolicyContext<'a> {
    pub session: &'a ash_protocol::SessionId,
    pub thread: &'a ash_protocol::ThreadId,
    pub turn: &'a ash_protocol::TurnId,
}

/// Whether recording an explicit user decision changed durable permission policy.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ApprovalRecordEffect {
    Recorded,
    PolicyChanged,
}

/// An object-safe policy operation borrowing the exact reviewed action.
pub type PolicyFuture<'a, T> =
    std::pin::Pin<Box<dyn Future<Output = Result<T, CoreError>> + Send + 'a>>;

/// Evaluates one fully resolved action without executing it or mutating durable Thread state.
///
/// Implementations own the authoritative policy decision. Core checks the Turn's frozen revision
/// and applies its approval mode. `AskUser` is a request for interaction, never authorization.
#[async_trait::async_trait]
pub trait ActionPolicyService: Send + Sync {
    /// Lets policies skip automatic-review resources for manual and bypass turns.
    async fn snapshot_for_mode(
        &self,
        model: std::sync::Arc<dyn crate::ModelService>,
        _: ash_protocol::ApprovalMode,
    ) -> Result<Option<std::sync::Arc<dyn ActionPolicyService>>, CoreError> {
        self.snapshot(model).await
    }

    /// Freezes model-backed review dependencies at Turn start; permission checks remain live.
    async fn snapshot(
        &self,
        _: std::sync::Arc<dyn crate::ModelService>,
    ) -> Result<Option<std::sync::Arc<dyn ActionPolicyService>>, CoreError> {
        Ok(None)
    }

    /// Returns the current immutable policy-environment revision at a Turn safe point.
    fn revision(&self) -> String;

    /// Resolves the revision of the policy that owns this provenance. Hosts that compose
    /// independent policies must freeze the owner's revision before preparing an action.
    fn revision_for(&self, _: &ash_protocol::ActionProvenance) -> String {
        self.revision()
    }

    /// Supplies current host permission facts to both model context and action review.
    fn permission_context<'a>(
        &'a self,
        _: &'a ash_protocol::SessionId,
        _: &'a ash_protocol::ThreadId,
    ) -> PolicyFuture<'a, Vec<ash_protocol::ReviewEvidence>> {
        Box::pin(async move { Ok(Vec::new()) })
    }

    /// Checks host-enforced approval-mode ceilings before any action can enter that mode.
    fn check_approval_mode(&self, _: ash_protocol::ApprovalMode) -> Result<(), CoreError> {
        Ok(())
    }
    /// Applies host limits to the isolated Core control grant without routing it as a host tool.
    fn check_control_grant(
        &self,
        _: &ActionReviewRequest,
        _: ash_protocol::ToolExecutionAuthority,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    fn approval_decisions(
        &self,
        _: &ActionReviewRequest,
    ) -> Vec<ash_protocol::ActionApprovalDecision> {
        vec![
            ash_protocol::ActionApprovalDecision::ApproveOnce,
            ash_protocol::ActionApprovalDecision::Decline,
        ]
    }

    /// Persist a user decision to completion even if the surrounding turn is cancelled.
    fn record_approval_async<'a>(
        &'a self,
        _: &'a ActionPolicyContext<'_>,
        _: &'a ActionReviewRequest,
        decision: ash_protocol::ActionApprovalDecision,
    ) -> PolicyFuture<'a, ApprovalRecordEffect> {
        Box::pin(async move {
            match decision {
                ash_protocol::ActionApprovalDecision::ApproveOnce
                | ash_protocol::ActionApprovalDecision::Decline => {
                    Ok(ApprovalRecordEffect::Recorded)
                }
                ash_protocol::ActionApprovalDecision::ApproveForSession
                | ash_protocol::ActionApprovalDecision::ApproveFileWriteForSession
                | ash_protocol::ActionApprovalDecision::ApproveCommandPrefixForSession
                | ash_protocol::ActionApprovalDecision::ApproveAndSaveRule => Err(
                    CoreError::Policy("this host does not support reusable approvals".into()),
                ),
            }
        })
    }

    /// Rechecks hard constraints immediately before I/O, including after approval.
    fn validate_execution_async<'a>(
        &'a self,
        _: &'a ActionPolicyContext<'_>,
        _: &'a ActionReviewRequest,
        _: ash_protocol::ToolExecutionAuthority,
        _: &'a CancellationToken,
    ) -> PolicyFuture<'a, ()> {
        Box::pin(async move { Ok(()) })
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> PolicyFuture<'a, ExecutionDecision>;

    /// Start advisory work only. The returned operation may be consumed once, after
    /// the committed request has independently passed the authoritative policy.
    fn prefetch_approval<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Option<PolicyFuture<'a, DeferredApproval>> {
        None
    }

    /// Reviews a bound approval when automatic review is enabled, or returns None without a reviewer.
    fn review_approval_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
        _: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move { Ok(None) })
    }
}

/// Applies a completed assessment to the exact request after the host checks it again.
pub type DeferredApproval =
    Box<dyn FnOnce(&ActionReviewRequest) -> Result<ExecutionDecision, CoreError> + Send>;
