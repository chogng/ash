//! Turn policy composition and approval-mode enforcement.
use crate::ActionPolicyService;
use crate::CoreError;
use ash_action_policy::ActionPolicyEngine;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::PermissionBypassGrant;
use ash_action_policy::ReviewFailurePolicy;
use ash_async_utils::CancellationToken;
use ash_async_utils::FutureCancellationExt;
use ash_protocol::ApprovalMode;
use ash_utils_critical_path::CriticalPath;
use ash_utils_critical_path::ReviewExecution;
use std::sync::Arc;
/// Composes the policies used by one Turn execution environment.
///
/// Host actions use the base policy; isolated Code Mode controls use Core-owned authority.
/// The policy revision includes the configured reviewer. Core invokes that reviewer only after
/// an interactive decision in automatic review mode.
/// Host-owned factory; called once at Turn start, before any assessment can run.
pub type ApprovalReviewerFactory = Arc<
    dyn Fn(
            Arc<dyn crate::ModelService>,
        ) -> std::pin::Pin<
            Box<dyn Future<Output = Result<ash_extension_api::ApprovalReviewer, CoreError>> + Send>,
        > + Send
        + Sync,
>;

pub struct TurnActionPolicy {
    factory: Option<ApprovalReviewerFactory>,
    revision_identity: Option<String>,
    base: Arc<dyn ActionPolicyService>,
    reviewer: ash_extension_api::ApprovalReviewer,
}

impl TurnActionPolicy {
    pub fn new(
        base: Arc<dyn ActionPolicyService>,
        reviewer: ash_extension_api::ApprovalReviewer,
    ) -> Self {
        Self {
            base,
            reviewer,
            factory: None,
            revision_identity: None,
        }
    }
}

impl TurnActionPolicy {
    pub fn with_reviewer_factory(
        base: Arc<dyn ActionPolicyService>,
        factory: ApprovalReviewerFactory,
    ) -> Self {
        Self {
            base,
            reviewer: ash_extension_api::ApprovalReviewer::Unavailable,
            factory: Some(factory),
            revision_identity: Some("profile-review".into()),
        }
    }
}

#[async_trait::async_trait]
impl ActionPolicyService for TurnActionPolicy {
    async fn snapshot_for_mode(
        &self,
        model: Arc<dyn crate::ModelService>,
        mode: ApprovalMode,
    ) -> Result<Option<Arc<dyn ActionPolicyService>>, CoreError> {
        if mode != ApprovalMode::Auto {
            return Ok(None);
        }
        self.snapshot(model).await
    }

    async fn snapshot(
        &self,
        model: Arc<dyn crate::ModelService>,
    ) -> Result<Option<Arc<dyn ActionPolicyService>>, CoreError> {
        let Some(factory) = &self.factory else {
            return Ok(None);
        };
        Ok(Some(Arc::new(Self {
            base: self.base.clone(),
            reviewer: factory(model).await?,
            factory: None,
            revision_identity: self.revision_identity.clone(),
        })))
    }

    fn revision(&self) -> String {
        let reviewer = self
            .revision_identity
            .as_deref()
            .unwrap_or_else(|| match &self.reviewer {
                ash_extension_api::ApprovalReviewer::Unavailable => "unavailable",
                ash_extension_api::ApprovalReviewer::Configured { identity, .. } => {
                    identity.as_str()
                }
            });
        format!(
            "{}:auto-review={reviewer}:isolated-controls=v1",
            self.base.revision()
        )
    }

    fn permission_context<'a>(
        &'a self,
        session: &'a ash_protocol::SessionId,
        thread: &'a ash_protocol::ThreadId,
    ) -> core_api::PolicyFuture<'a, Vec<ash_protocol::ReviewEvidence>> {
        self.base.permission_context(session, thread)
    }

    fn check_approval_mode(&self, mode: ApprovalMode) -> Result<(), CoreError> {
        self.base.check_approval_mode(mode)
    }

    fn approval_decisions(
        &self,
        request: &ActionReviewRequest,
    ) -> Vec<ash_protocol::ActionApprovalDecision> {
        self.base.approval_decisions(request)
    }

    fn record_approval_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'_>,
        request: &'a ActionReviewRequest,
        decision: ash_protocol::ActionApprovalDecision,
    ) -> core_api::PolicyFuture<'a, core_api::ApprovalRecordEffect> {
        self.base.record_approval_async(context, request, decision)
    }

    fn validate_execution_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'_>,
        request: &'a ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        // The isolated control grant belongs to Core. Recheck its full contract before
        // recording the start. Nested tools still validate with their own policy.
        if request.provenance().source() == &ash_protocol::ActionSource::BuiltInTool
            && request.provenance().source_id() == "code-mode"
        {
            return Box::pin(async move {
                match (
                    authority,
                    self.decide_async(Some(context), request, cancellation)
                        .await?,
                ) {
                    (
                        ash_protocol::ToolExecutionAuthority::UnsandboxedGrant { grant_id: actual },
                        ExecutionDecision::RunUnsandboxed { grant_id },
                    ) if grant_id.as_str() == actual => Ok(()),
                    _ => Err(CoreError::Policy(
                        "Code Mode control grant changed before execution".into(),
                    )),
                }
            });
        }
        self.base
            .validate_execution_async(context, request, authority, cancellation)
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            if request.provenance().source() == &ash_protocol::ActionSource::BuiltInTool
                && request.provenance().source_id() == "code-mode"
            {
                cancellation
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                let capabilities =
                    ash_protocol::CapabilitySet::new([ash_protocol::Capability::new(
                        ash_protocol::CapabilityKind::SystemConfiguration,
                        "code-mode",
                    )]);
                if request.action().kind() != &ash_protocol::ActionKind::SystemOperation
                    || request.action().required_capabilities() != &capabilities
                    || request.action_policy_revision().as_str() != self.revision()
                    || !matches!(request.phase(), ash_protocol::ActionReviewPhase::Initial)
                    || !matches!(
                        request.sandbox(),
                        ash_action_policy::SandboxCompatibility::NotApplicable { .. }
                    )
                {
                    return Err(CoreError::Policy(
                        "Code Mode control request exceeds its isolated runtime authority".into(),
                    ));
                }
                self.base.check_control_grant(
                    request,
                    ash_protocol::ToolExecutionAuthority::UnsandboxedGrant {
                        grant_id: "host-code-mode-control".into(),
                    },
                )?;
                // The runtime has no ambient host authority. Every nested tool re-enters its own policy.
                return Ok(ash_action_policy::ExecutionDecision::RunUnsandboxed {
                    grant_id: ash_action_policy::GrantId::new("host-code-mode-control"),
                });
            }
            self.base.decide_async(context, request, cancellation).await
        })
    }

    fn prefetch_approval<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> Option<core_api::PolicyFuture<'a, core_api::DeferredApproval>> {
        let ash_extension_api::ApprovalReviewer::Configured {
            registry,
            supports_prefetch: true,
            ..
        } = &self.reviewer
        else {
            return None;
        };
        Some(Box::pin(async move {
            let outcome = registry.review_async(request, cancellation, None).await;
            let engine = ActionPolicyEngine::with_no_exec_rules(
                request.action_policy_revision().clone(),
                RegistryReviewer(registry.clone(), None),
                ReviewFailurePolicy::AskUser,
            );
            // Do not create an execution grant until the scheduler has validated
            // the committed call and repeated the live deterministic decision.
            let finish: core_api::DeferredApproval = Box::new(move |current| {
                engine
                    .finish_review(current, outcome)
                    .map_err(|error| CoreError::Policy(error.to_string()))
            });
            Ok(finish)
        }))
    }

    fn review_approval_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
        execution: Option<ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move {
            let ash_extension_api::ApprovalReviewer::Configured { registry, .. } = &self.reviewer
            else {
                return Ok(None);
            };
            let engine = ActionPolicyEngine::with_no_exec_rules(
                request.action_policy_revision().clone(),
                RegistryReviewer(registry.clone(), execution),
                ReviewFailurePolicy::AskUser,
            );
            let reviewed = engine
                .review_after_authoritative_ask_user_async(request, cancellation)
                .await
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            Ok(Some(reviewed))
        })
    }
}

/// Evaluates an action under the Turn's frozen policy revision and approval mode.
///
/// Every execution path uses this operation before constructing Tool authorization. Host policies
/// cannot override the revision check or apply automatic review to a deterministic decision.
pub async fn decide_turn_action(
    policy: &dyn ActionPolicyService,
    frozen_revision: &str,
    approval_mode: ApprovalMode,
    request: &ActionReviewRequest,
    cancellation: &CancellationToken,
) -> Result<ExecutionDecision, CoreError> {
    decide_turn_action_in_context(
        policy,
        frozen_revision,
        approval_mode,
        request,
        cancellation,
        None,
        None,
        None,
    )
    .await
}

// Pre-execution assessments are read-only and may be dropped on cancellation.
// Once execution is registered, the handler must instead settle its own outcome.
pub(crate) async fn wait_for_policy<T>(
    operation: core_api::PolicyFuture<'_, T>,
    cancellation: &CancellationToken,
) -> Result<T, CoreError> {
    operation
        .with_cancellation(cancellation.clone())
        .await
        .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?
}

pub(crate) async fn authoritative_decision(
    policy: &dyn ActionPolicyService,
    frozen_revision: &str,
    approval_mode: ApprovalMode,
    request: &ActionReviewRequest,
    cancellation: &CancellationToken,
    context: Option<&core_api::ActionPolicyContext<'_>>,
) -> Result<ExecutionDecision, CoreError> {
    let current_revision = policy.revision();
    if current_revision != frozen_revision {
        return Err(CoreError::Policy(format!(
            "Turn policy revision changed from {frozen_revision} to {current_revision}; continuation requires explicit authorization"
        )));
    }
    policy.check_approval_mode(approval_mode)?;
    wait_for_policy(
        policy.decide_async(context, request, cancellation),
        cancellation,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn decide_turn_action_in_context(
    policy: &dyn ActionPolicyService,
    frozen_revision: &str,
    approval_mode: ApprovalMode,
    request: &ActionReviewRequest,
    cancellation: &CancellationToken,
    context: Option<&core_api::ActionPolicyContext<'_>>,
    path: Option<&CriticalPath>,
    prefetched: Option<core_api::PolicyFuture<'_, Option<core_api::DeferredApproval>>>,
) -> Result<ExecutionDecision, CoreError> {
    let decision = authoritative_decision(
        policy,
        frozen_revision,
        approval_mode,
        request,
        cancellation,
        context,
    )
    .await?;
    if !matches!(&decision, ExecutionDecision::AskUser(approval) if !approval.requires_explicit_confirmation())
    {
        return Ok(decision);
    }
    match approval_mode {
        ApprovalMode::Manual => Ok(decision),
        ApprovalMode::BypassPermissions => Ok(ExecutionDecision::RunWithPermissionBypass(
            PermissionBypassGrant::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                request.action_policy_revision().clone(),
            ),
        )),
        ApprovalMode::Auto if request.requires_manual_confirmation() => Ok(decision),
        ApprovalMode::Auto => {
            let review = path.map(CriticalPath::start_review);
            if let Some(pending) = prefetched
                && let Some(finish) = wait_for_policy(pending, cancellation).await?
            {
                cancellation
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                return finish(request);
            }
            Ok(wait_for_policy(
                policy.review_approval_async(
                    request,
                    cancellation,
                    review.as_ref().map(|review| review.execution()),
                ),
                cancellation,
            )
            .await?
            .unwrap_or(decision))
        }
    }
}

pub(crate) struct UnavailableActionPolicyService;

impl ActionPolicyService for UnavailableActionPolicyService {
    fn revision(&self) -> String {
        "unavailable-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Err(CoreError::Policy(
                "no action policy service is configured".into(),
            ))
        })
    }
}

struct RegistryReviewer(
    Arc<ash_extension_api::ExtensionRegistry>,
    Option<ReviewExecution>,
);
impl ash_action_policy::ActionClassifier for RegistryReviewer {
    type Error = ash_extension_api::ExtensionError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> Result<ash_protocol::ClassifierAssessment, Self::Error> {
        self.0
            .review_async(request, cancellation, self.1.clone())
            .await
    }
}
