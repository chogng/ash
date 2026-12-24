use super::*;
use ash_action_policy::ActionClassifier;
use ash_action_policy::ActionPolicyEngine;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::ApprovalMode;
use ash_protocol::AssessmentId;
use ash_protocol::Capability;
use ash_protocol::CapabilitySet;
use ash_protocol::ClassifierAssessment;
use ash_protocol::ClassifierRecommendation;
use ash_protocol::ProcessInvocationKind;
use core_api::ActionPolicyService;
use std::fmt;

#[derive(Debug)]
struct ClassifierError;

impl fmt::Display for ClassifierError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("classifier failed")
    }
}

impl std::error::Error for ClassifierError {}

struct AskClassifier;

impl ActionClassifier for AskClassifier {
    type Error = ClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        Ok(ClassifierAssessment::new(
            AssessmentId::new("ask-assessment"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            ClassifierRecommendation::AskUser {
                reason: "needs a person".into(),
            },
        ))
    }
}

fn review_request() -> ActionReviewRequest {
    ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"curl api.example.com"),
            ActionKind::LocalProcess(ProcessInvocationKind::Direct),
            "call the configured API",
            CapabilitySet::new([Capability::new(CapabilityKind::Network, "api.example.com")]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
        SandboxCompatibility::Unsupported {
            reason: "network is unavailable".into(),
        },
        ActionPolicyRevision::new("policy-1"),
    )
}

#[tokio::test]
async fn approval_request_keeps_ask_user_non_authoritative_and_builds_bound_payload() {
    let request = review_request();
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        AskClassifier,
        ash_action_policy::ReviewFailurePolicy::Block,
    );
    let engine = EnginePolicy(engine);
    let service: &dyn ActionPolicyService = &engine;
    let decision = service
        .decide_async(None, &request, &CancellationSource::new().token())
        .await
        .unwrap();
    let ExecutionDecision::AskUser(approval) = decision else {
        panic!("classifier advice must become a user approval request");
    };

    let durable = durable_approval_request(&request, &approval).unwrap();
    assert_eq!(durable.action_digest, request.action().digest().as_str());
    assert_eq!(durable.policy_revision, "policy-1");
    assert_eq!(durable.capabilities.len(), 1);
    assert_eq!(
        durable.capabilities[0].kind,
        ActionApprovalCapabilityKind::Network
    );
    assert_eq!(durable.capabilities[0].scope, "api.example.com");
    assert_eq!(durable.risk_assessment, None);
}

#[tokio::test]
async fn durable_approval_retains_the_bound_advisory_risk_and_explanation() {
    struct RiskClassifier;
    impl ActionClassifier for RiskClassifier {
        type Error = ClassifierError;

        async fn classify_async<'a>(
            &'a self,
            request: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> Result<ClassifierAssessment, Self::Error> {
            Ok(ClassifierAssessment::new(
                AssessmentId::new("risk-assessment"),
                request.action().digest().clone(),
                request.action_policy_revision().clone(),
                "test-prompt",
                ClassifierRecommendation::Approve {
                    capabilities: request.action().required_capabilities().clone(),
                    risk: ash_protocol::RiskLevel::High,
                    user_authorization: ash_protocol::UserAuthorization::Implicit,
                    reason: "publishes externally".into(),
                },
            ))
        }
    }
    let request = review_request();
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        RiskClassifier,
        ash_action_policy::ReviewFailurePolicy::Block,
    );
    let ExecutionDecision::AskUser(approval) = engine
        .decide(&request, &CancellationSource::new().token())
        .await
        .unwrap()
    else {
        panic!("risk assessment cannot authorize this action");
    };
    let durable = durable_approval_request(&request, &approval).unwrap();
    assert_eq!(
        durable.risk_assessment,
        Some(ash_protocol::ActionApprovalRiskAssessment {
            assessment_id: "risk-assessment".into(),
            risk_level: ash_protocol::RiskLevel::High,
            reason: "publishes externally".into(),
        })
    );
    assert_eq!(durable.action_digest, request.action().digest().as_str());
    assert_eq!(durable.policy_revision, "policy-1");
}

#[test]
fn durable_approval_rejects_a_capability_set_from_another_action() {
    let request = review_request();
    let approval = ApprovalRequest::new(
        request.action().digest().clone(),
        CapabilitySet::new([Capability::new(CapabilityKind::FileWrite, "dir")]),
        "wrong capabilities",
    );

    assert_eq!(
        durable_approval_request(&request, &approval)
            .unwrap_err()
            .to_string(),
        "policy error: approval request is not bound to the reviewed action"
    );
}

#[tokio::test]
async fn permission_bypass_replaces_only_a_bound_ask_user_decision() {
    let request = review_request();
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        AskClassifier,
        ash_action_policy::ReviewFailurePolicy::Block,
    );
    let engine = EnginePolicy(engine);
    let service: &dyn ActionPolicyService = &engine;

    let decision = crate::decide_turn_action(
        service,
        "policy-1",
        ApprovalMode::BypassPermissions,
        &request,
        &CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let ExecutionDecision::RunWithPermissionBypass(grant) = decision else {
        panic!("permission bypass should replace the interactive approval");
    };
    assert!(grant.matches(
        request.action().digest(),
        request.action().required_capabilities(),
        request.action_policy_revision(),
    ));
}

#[tokio::test]
async fn ask_permissions_keeps_the_same_action_interactive() {
    let request = review_request();
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        AskClassifier,
        ash_action_policy::ReviewFailurePolicy::Block,
    );
    let engine = EnginePolicy(engine);
    let service: &dyn ActionPolicyService = &engine;

    assert!(matches!(
        crate::decide_turn_action(
            service,
            "policy-1",
            ApprovalMode::Manual,
            &request,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
}

/// Adapts the policy engine for Core's execution tests.
pub(crate) struct EnginePolicy<C>(pub(crate) ActionPolicyEngine<C>);

impl<C: ActionClassifier> ActionPolicyService for EnginePolicy<C> {
    fn revision(&self) -> String {
        self.0.revision().as_str().to_owned()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            self.0
                .decide(request, cancellation)
                .await
                .map_err(|error| CoreError::Policy(error.to_string()))
        })
    }
}
