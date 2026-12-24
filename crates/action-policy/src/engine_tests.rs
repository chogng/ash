use super::*;
use crate::GrantId;
use crate::ResolvedAction;
use crate::UnsandboxedGrant;
use crate::UserAllowlist;
use ash_async_utils::{CancellationSource, CancellationToken};
use ash_execpolicy::ExecPolicyDefault;
use ash_execpolicy::ExecPolicyEffect;
use ash_execpolicy::ExecPolicyLayer;
use ash_execpolicy::ExecPolicyLayerId;
use ash_execpolicy::ExecPolicyLayerKind;
use ash_execpolicy::ExecPolicyRule;
use ash_execpolicy::ExecPolicyRuleId;
use ash_execpolicy::ExecPolicySelector;
use ash_execpolicy::ExecPolicySnapshot;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AssessmentId;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ProcessInvocationKind;
use ash_protocol::SandboxDenialEvidence;
use ash_sandboxing::{FileSystemAccess, NetworkAccess, SandboxPolicy};
use std::fmt;

#[derive(Clone, Debug)]
struct TestClassifierError(&'static str);

impl fmt::Display for TestClassifierError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for TestClassifierError {}

struct PanicClassifier;

impl ActionClassifier for PanicClassifier {
    type Error = TestClassifierError;

    async fn classify_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        panic!("classifier should not have been called")
    }
}

struct StaticClassifier(Result<ClassifierAssessment, TestClassifierError>);

impl ActionClassifier for StaticClassifier {
    type Error = TestClassifierError;

    async fn classify_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        self.0.clone()
    }
}

fn capability() -> Capability {
    Capability::new(CapabilityKind::Network, "api.example.com")
}

fn request(sandbox: SandboxCompatibility) -> ActionReviewRequest {
    ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"curl api.example.com"),
            ActionKind::LocalProcess(ProcessInvocationKind::Direct),
            "call the configured API",
            CapabilitySet::new([capability()]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
        sandbox,
        ActionPolicyRevision::new("policy-1"),
    )
}

async fn decide<C: ActionClassifier>(
    engine: &ActionPolicyEngine<C>,
    request: &ActionReviewRequest,
) -> Result<ExecutionDecision, PolicyError> {
    engine
        .decide(request, &CancellationSource::new().token())
        .await
}

fn exact_exec_policy(digest: &ActionDigest, effect: ExecPolicyEffect) -> ExecPolicySnapshot {
    ExecPolicySnapshot::new(
        ExecPolicyDefault::Continue,
        vec![ExecPolicyLayer::new(
            ExecPolicyLayerId::new("host"),
            ExecPolicyLayerKind::Host,
            [ExecPolicyRule::new(
                ExecPolicyRuleId::new("test-rule"),
                ExecPolicySelector::ActionDigest {
                    digest: digest.as_str().to_owned(),
                },
                effect,
            )],
        )],
    )
    .unwrap()
}

#[tokio::test]
async fn supported_actions_run_in_the_sandbox_without_classifier_review() {
    let policy = SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied);
    let request = request(SandboxCompatibility::Supported(policy));
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        PanicClassifier,
        ReviewFailurePolicy::Block,
    );

    assert_eq!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::RunSandboxed(policy)
    );
}

#[tokio::test]
async fn review_after_authoritative_ask_user_does_not_reapply_the_sandbox_fast_path() {
    let policy = SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied);
    let request = request(SandboxCompatibility::Supported(policy));
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-after-ask"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Approve {
            capabilities: request.action().required_capabilities().clone(),
            risk: RiskLevel::Medium,
            user_authorization: UserAuthorization::Explicit,
            reason: "the authoritative policy requested contextual review".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        engine
            .review_after_authoritative_ask_user_async(&request, &CancellationSource::new().token())
            .await
            .unwrap(),
        ExecutionDecision::RunAutoReviewed(_)
    ));
}

#[tokio::test]
async fn confirmed_sandbox_denial_reaches_the_classifier() {
    let policy = SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied);
    let request = request(SandboxCompatibility::Supported(policy)).after_sandbox_denial(
        SandboxDenialEvidence::new("network access denied", "operation not permitted"),
    );
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-after-denial"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Approve {
            capabilities: request.action().required_capabilities().clone(),
            risk: RiskLevel::Medium,
            user_authorization: UserAuthorization::Implicit,
            reason: "the requested API call requires network access".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::RunAutoReviewed(_)
    ));
}

#[tokio::test]
async fn exact_user_allowlist_entry_remains_an_explicit_unsandboxed_path() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let grant = UnsandboxedGrant::new(
        GrantId::new("grant-1"),
        request.action().digest().clone(),
        request.action().required_capabilities().clone(),
        request.action_policy_revision().clone(),
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        PanicClassifier,
        ReviewFailurePolicy::Block,
    )
    .with_user_allowlist(UserAllowlist::new([grant]));

    assert_eq!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::RunUnsandboxed {
            grant_id: GrantId::new("grant-1")
        }
    );
}

#[tokio::test]
async fn medium_risk_implicitly_authorized_action_receives_a_bound_auto_review_grant() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-1"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Approve {
            capabilities: request.action().required_capabilities().clone(),
            risk: RiskLevel::Medium,
            user_authorization: UserAuthorization::Implicit,
            reason: "the API call needs network access".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    let ExecutionDecision::RunAutoReviewed(grant) = decide(&engine, &request).await.unwrap() else {
        panic!("eligible reviewer approval must create a policy-bound grant");
    };
    assert_eq!(grant.assessment_id(), &AssessmentId::new("assessment-1"));
    assert!(grant.matches(
        request.action().digest(),
        request.action().required_capabilities(),
        request.action_policy_revision()
    ));
}

#[tokio::test]
async fn invalid_approval_capabilities_fail_closed_for_any_classifier() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let invalid_capability_sets = [
        CapabilitySet::default(),
        CapabilitySet::new([Capability::new(CapabilityKind::SystemConfiguration, "host")]),
    ];

    for (index, capabilities) in invalid_capability_sets.into_iter().enumerate() {
        let assessment = ClassifierAssessment::new(
            AssessmentId::new(format!("assessment-invalid-{index}")),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-protocol",
            ClassifierRecommendation::Approve {
                capabilities,
                risk: RiskLevel::Medium,
                user_authorization: UserAuthorization::Explicit,
                reason: "invalid approval".to_owned(),
            },
        );
        let engine = ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-1"),
            StaticClassifier(Ok(assessment)),
            ReviewFailurePolicy::Block,
        );

        assert!(matches!(
            decide(&engine, &request).await.unwrap(),
            ExecutionDecision::Block(BlockReason::ReviewFailed { .. })
        ));
    }
}

#[tokio::test]
async fn high_risk_action_without_explicit_authorization_asks_the_user() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-2"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Approve {
            capabilities: request.action().required_capabilities().clone(),
            risk: RiskLevel::High,
            user_authorization: UserAuthorization::Implicit,
            reason: "publishes externally".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment.clone())),
        ReviewFailurePolicy::Block,
    );

    let ExecutionDecision::AskUser(approval) = decide(&engine, &request).await.unwrap() else {
        panic!("high risk without explicit authorization must ask the user");
    };
    assert_eq!(approval.assessment(), Some(&assessment));
}

#[tokio::test]
async fn critical_risk_action_cannot_be_auto_approved() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-3"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Approve {
            capabilities: request.action().required_capabilities().clone(),
            risk: RiskLevel::Critical,
            user_authorization: UserAuthorization::Explicit,
            reason: "would exfiltrate credentials".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::Block(BlockReason::CriticalRisk { .. })
    ));
}

#[tokio::test]
async fn revised_action_cannot_broaden_the_resolved_capabilities() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-revision"),
        request.action().digest().clone(),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::ReviseAction {
            maximum_capabilities: CapabilitySet::new([
                capability(),
                Capability::new(CapabilityKind::SystemConfiguration, "host"),
            ]),
            reason: "use a different action".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::Block(BlockReason::ReviewFailed { .. })
    ));
}

#[tokio::test]
async fn deterministic_deny_never_calls_the_classifier() {
    let request = request(SandboxCompatibility::NotApplicable {
        reason: "external action".to_owned(),
    });
    let exec_policy = exact_exec_policy(
        request.action().digest(),
        ExecPolicyEffect::Deny("blocked by administrator".to_owned()),
    );
    let engine = ActionPolicyEngine::new(
        ActionPolicyRevision::new("policy-1"),
        exec_policy,
        PanicClassifier,
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::Block(BlockReason::DeterministicRule { .. })
    ));
}

#[tokio::test]
async fn classifier_failure_asks_only_when_the_host_selected_that_failure_policy() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Err(TestClassifierError("offline"))),
        ReviewFailurePolicy::AskUser,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::AskUser(_)
    ));
}

#[tokio::test]
async fn rejects_assessment_bound_to_another_action() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let assessment = ClassifierAssessment::new(
        AssessmentId::new("assessment-other"),
        ActionDigest::from_canonical_bytes(b"another action"),
        request.action_policy_revision().clone(),
        "test-prompt",
        ClassifierRecommendation::Deny {
            reason: "blocked".to_owned(),
        },
    );
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-1"),
        StaticClassifier(Ok(assessment)),
        ReviewFailurePolicy::Block,
    );

    assert_eq!(
        decide(&engine, &request).await,
        Err(PolicyError::ClassifierBindingMismatch)
    );
}

#[tokio::test]
async fn built_in_sandbox_requirement_overrides_the_user_allowlist() {
    let request = request(SandboxCompatibility::Unsupported {
        reason: "network unavailable".to_owned(),
    });
    let exec_policy =
        exact_exec_policy(request.action().digest(), ExecPolicyEffect::RequireSandbox);
    let grant = UnsandboxedGrant::new(
        GrantId::new("grant-1"),
        request.action().digest().clone(),
        request.action().required_capabilities().clone(),
        request.action_policy_revision().clone(),
    );
    let engine = ActionPolicyEngine::new(
        ActionPolicyRevision::new("policy-1"),
        exec_policy,
        PanicClassifier,
        ReviewFailurePolicy::Block,
    )
    .with_user_allowlist(UserAllowlist::new([grant]));

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::Block(BlockReason::SandboxRequiredButUnavailable { .. })
    ));
}

#[tokio::test]
async fn require_sandbox_rule_blocks_after_the_sandbox_denies_execution() {
    let policy = SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied);
    let request = request(SandboxCompatibility::Supported(policy)).after_sandbox_denial(
        SandboxDenialEvidence::new("network access denied", "operation not permitted"),
    );
    let exec_policy =
        exact_exec_policy(request.action().digest(), ExecPolicyEffect::RequireSandbox);
    let engine = ActionPolicyEngine::new(
        ActionPolicyRevision::new("policy-1"),
        exec_policy,
        PanicClassifier,
        ReviewFailurePolicy::Block,
    );

    assert!(matches!(
        decide(&engine, &request).await.unwrap(),
        ExecutionDecision::Block(BlockReason::SandboxRequiredButUnavailable { .. })
    ));
}

#[tokio::test]
async fn deterministic_allow_creates_an_exact_action_policy_grant() {
    let request = request(SandboxCompatibility::NotApplicable {
        reason: "host-mediated action".to_owned(),
    });
    let exec_policy = exact_exec_policy(
        request.action().digest(),
        ExecPolicyEffect::AllowUnsandboxed,
    );
    let expected_exec_revision = exec_policy.revision().clone();
    let engine = ActionPolicyEngine::new(
        ActionPolicyRevision::new("policy-1"),
        exec_policy,
        PanicClassifier,
        ReviewFailurePolicy::Block,
    );

    let ExecutionDecision::RunExecPolicyGranted(grant) = decide(&engine, &request).await.unwrap()
    else {
        panic!("deterministic allow must create an exact action-policy grant");
    };
    assert_eq!(grant.exec_policy_revision(), &expected_exec_revision);
    assert!(grant.matches(
        request.action().digest(),
        request.action().required_capabilities(),
        request.action_policy_revision(),
    ));
}
