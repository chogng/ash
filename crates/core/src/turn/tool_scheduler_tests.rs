use super::*;
use crate::CreateThreadRequest;
use crate::InMemoryThreadStore;
use crate::ProcessExecutionOutput;
use crate::ProcessExitStatus;
use crate::ResolveTurnInteractionRequest;
use crate::SandboxDenialOutput;
use crate::SequenceExpectation;
use crate::StartTurnRequest;
use crate::SteerTurnRequest;
use crate::ToolAuthorization;
use crate::ToolExecutionOutput;
use ash_action_policy::ActionClassifier;
use ash_action_policy::ActionPolicyEngine;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::ReviewFailurePolicy;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationSource;
use ash_execpolicy::ExecPolicyDefault;
use ash_execpolicy::ExecPolicyEffect;
use ash_execpolicy::ExecPolicyLayer;
use ash_execpolicy::ExecPolicyLayerId;
use ash_execpolicy::ExecPolicyLayerKind;
use ash_execpolicy::ExecPolicyRule;
use ash_execpolicy::ExecPolicyRuleId;
use ash_execpolicy::ExecPolicySelector;
use ash_execpolicy::ExecPolicySnapshot;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::ActionApprovalResponse;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionReviewPhase;
use ash_protocol::ActionSource;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::AssessmentId;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ClassifierAssessment;
use ash_protocol::ClassifierRecommendation;
use ash_protocol::CommandId;
use ash_protocol::DynamicToolOutput;
use ash_protocol::DynamicToolResponse;
use ash_protocol::ReviewEvidence;
use ash_protocol::ReviewEvidenceKind;
use ash_protocol::ReviewEvidenceTrust;
use ash_protocol::RiskLevel;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionAuthority;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use ash_protocol::UserAuthorization;
use ash_protocol::UserInput;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxPolicy;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use serde_json::json;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;

#[path = "result_review_tests.rs"]
mod result_review_tests;

struct DenyBeforeToolHooks;

#[derive(Default)]
struct PermissionHooks(Mutex<Vec<ash_protocol::HookEvent>>);

#[async_trait::async_trait]
impl HookService for PermissionHooks {
    fn has_enabled_event(&self, _: ash_protocol::HookEvent) -> bool {
        true
    }

    async fn event(
        &self,
        request: &HookEventRequest,
        _: &CancellationToken,
    ) -> Result<HookEventDecision, CoreError> {
        self.0.lock().unwrap().push(request.event);
        Ok(HookEventDecision::Continue)
    }

    async fn before_tool(
        &self,
        _: &BeforeToolHookRequest,
        _: &CancellationToken,
    ) -> Result<BeforeToolHookDecision, CoreError> {
        Ok(BeforeToolHookDecision::Continue)
    }

    async fn after_tool(
        &self,
        _: &AfterToolHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn turn_completed(
        &self,
        _: &crate::TurnCompletedHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

#[async_trait::async_trait]
impl HookService for DenyBeforeToolHooks {
    fn has_enabled_event(&self, _: ash_protocol::HookEvent) -> bool {
        true
    }

    async fn event(
        &self,
        _: &HookEventRequest,
        _: &CancellationToken,
    ) -> Result<HookEventDecision, CoreError> {
        Ok(HookEventDecision::Continue)
    }

    async fn before_tool(
        &self,
        _: &BeforeToolHookRequest,
        _: &CancellationToken,
    ) -> Result<BeforeToolHookDecision, CoreError> {
        Ok(BeforeToolHookDecision::Deny {
            reason: "blocked by native Ash Hook".into(),
        })
    }

    async fn after_tool(
        &self,
        _: &AfterToolHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn turn_completed(
        &self,
        _: &crate::TurnCompletedHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

#[tokio::test]
async fn before_tool_hook_denial_becomes_model_visible_tool_feedback() {
    let policy = Arc::new(ExecAllowPolicy::new());
    let mut fixture = fixture_with(Arc::new(ReviewTool::default()), policy.clone()).await;
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    )
    .with_hooks(Arc::new(DenyBeforeToolHooks));

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: true,
                    ..
                } if tool_call_id == &fixture.call_id && text == "blocked by native Ash Hook"
            ))
    );
}

#[tokio::test]
async fn tool_preparation_policy_rejection_becomes_model_visible_tool_feedback() {
    let tools = Arc::new(ReviewTool {
        preparation_error: Some(CoreError::Policy(
            "requested path is outside the authorized directories".into(),
        )),
        ..ReviewTool::default()
    });
    let fixture = fixture_with(tools, Arc::new(ExecAllowPolicy::new())).await;

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::Complete
    );

    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: true,
                    ..
                } if tool_call_id == &fixture.call_id
                    && text.contains("outside the authorized directories")
            ))
    );
}

#[tokio::test]
async fn approve_once_resumes_the_exact_tool_call() {
    let fixture = fixture().await;
    assert!(matches!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await,
        Ok(ToolSchedulingProgress::WaitingForApproval)
    ));
    resolve(&fixture, ActionApprovalDecision::ApproveOnce).await;

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::ApprovedOnce(grant)]
            if grant.tool_call_id() == &fixture.call_id
    ));
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: false,
                    ..
                } if tool_call_id == &fixture.call_id && text == "executed"
            ))
    );
}

#[tokio::test]
async fn approved_dynamic_tool_waits_for_its_owner_then_commits_the_response() {
    let fixture = fixture_with(
        Arc::new(ReviewTool {
            dynamic_interaction: true,
            ..ReviewTool::default()
        }),
        Arc::new(AskPolicy),
    )
    .await;
    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::WaitingForApproval
    );
    resolve(&fixture, ActionApprovalDecision::ApproveOnce).await;
    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::WaitingForCapability
    );

    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    let interaction = snapshot
        .turns
        .last()
        .and_then(|turn| turn.pending_interaction.clone())
        .unwrap();
    let AgentRequest::DynamicTool { call } = &interaction.request else {
        panic!("dynamic execution must request its interaction owner")
    };
    assert_eq!(call.call_id, fixture.call_id);
    assert_eq!(call.name.as_str(), "reviewed");
    assert_eq!(call.arguments, json!({"value": 1}));

    fixture
        .threads
        .resolve_turn_interaction(
            &fixture.thread_id,
            ResolveTurnInteractionRequest {
                command_id: CommandId::new("resolve-dynamic").unwrap(),
                expected_sequence: SequenceExpectation::Exact(snapshot.sequence),
                turn_id: fixture.turn_id.clone(),
                request_id: interaction.request_id,
                response: AgentResponse::DynamicTool {
                    response: DynamicToolResponse {
                        call_id: fixture.call_id.clone(),
                        content: vec![DynamicToolOutput::Text {
                            text: "client result".into(),
                        }],
                        success: true,
                    },
                },
            },
        )
        .await
        .unwrap();
    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::Complete
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult { tool_call_id, text, is_error: false, .. }
                    if tool_call_id == &fixture.call_id && text.contains("client result")
            ))
    );
}

#[tokio::test]
async fn permission_bypass_executes_with_exact_durable_authority_without_an_interaction() {
    let fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::BypassPermissions,
    )
    .await;

    assert!(matches!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    ));

    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::PermissionBypassed(grant)]
            if grant.tool_call_id() == &fixture.call_id
    ));
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(snapshot.turns.last().unwrap().pending_interaction.is_none());
    assert_eq!(
        snapshot
            .tool_execution_starts
            .get(&fixture.call_id)
            .unwrap()
            .authority,
        ToolExecutionAuthority::PermissionBypassed
    );
}

#[tokio::test]
async fn scheduler_invokes_automatic_review_only_for_interactive_auto_review() {
    use ash_protocol::ApprovalMode;
    use std::sync::atomic::Ordering;

    for mode in [
        ApprovalMode::Manual,
        ApprovalMode::Auto,
        ApprovalMode::BypassPermissions,
    ] {
        let policy = Arc::new(ReviewingPolicy {
            base: Arc::new(AskPolicy),
            reviews: Default::default(),
        });
        let fixture =
            fixture_with_approval_mode(Arc::new(ReviewTool::default()), policy.clone(), mode).await;
        let watches = Arc::new(ash_turn_milestones::MilestoneWatches::new(|_| {}));
        let turn = Arc::new(watches.start(
            &fixture.thread_id,
            &fixture.turn_id,
            ash_protocol::TurnKind::Coding,
        ));
        let progress = fixture
            .scheduler
            .with_milestones(Some(turn.clone()))
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap();
        let timing = turn.path().snapshot().unwrap().durations;
        assert_eq!(
            timing.auto_review > std::time::Duration::ZERO,
            mode == ApprovalMode::Auto
        );
        assert_eq!(timing.auto_review_overhead, Some(timing.auto_review));
        // A direct call starts before policy evaluation, including calls
        // that suspend for approval before entering the tool service.
        assert!(timing.tools > std::time::Duration::ZERO);
        let snapshot = fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap();
        assert_eq!(
            policy.reviews.load(Ordering::SeqCst),
            usize::from(mode == ApprovalMode::Auto)
        );
        match mode {
            ApprovalMode::Manual => {
                assert_eq!(progress, ToolSchedulingProgress::WaitingForApproval);
                assert!(snapshot.turns.last().unwrap().pending_interaction.is_some());
                assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
            }
            ApprovalMode::Auto => {
                assert_eq!(progress, ToolSchedulingProgress::Complete);
                assert!(snapshot.turns.last().unwrap().pending_interaction.is_none());
                assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
                assert!(snapshot.items.iter().any(|item| matches!(
                    item, ThreadItem::ToolResult { is_error: true, text, .. }
                        if text.contains("review denied")
                )));
            }
            ApprovalMode::BypassPermissions => {
                assert_eq!(progress, ToolSchedulingProgress::Complete);
                assert!(matches!(
                    fixture.tools.authorizations.lock().unwrap().as_slice(),
                    [ToolAuthorization::PermissionBypassed(_)]
                ));
            }
        }
    }
}

#[tokio::test]
async fn scheduler_preserves_deterministic_decisions_without_automatic_review() {
    let policy = Arc::new(ReviewingPolicy {
        base: Arc::new(ExecAllowPolicy::new()),
        reviews: Default::default(),
    });
    let fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        policy.clone(),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(policy.reviews.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::ExecPolicyGranted(_)]
    ));
}

#[tokio::test]
async fn steering_cancels_a_pending_assessment_without_waiting_for_a_model_reply() {
    struct SlowReviewer {
        started: Mutex<Option<tokio::sync::oneshot::Sender<CancellationToken>>>,
        intents: Mutex<Vec<String>>,
    }
    impl ActionPolicyService for SlowReviewer {
        fn revision(&self) -> String {
            AskPolicy.revision()
        }

        fn decide_async<'a>(
            &'a self,
            context: Option<&'a core_api::ActionPolicyContext<'_>>,
            request: &'a ActionReviewRequest,
            cancellation: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            AskPolicy.decide_async(context, request, cancellation)
        }

        fn review_approval_async<'a>(
            &'a self,
            request: &'a ActionReviewRequest,
            cancellation: &'a CancellationToken,
            _: Option<ash_utils_critical_path::ReviewExecution>,
        ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
            Box::pin(async move {
                self.intents
                    .lock()
                    .unwrap()
                    .push(request.context().user_intent().to_owned());
                let first = self.started.lock().unwrap().take();
                if let Some(started) = first {
                    started.send(cancellation.clone()).unwrap();
                    std::future::pending::<()>().await;
                }
                Ok(None)
            })
        }
    }
    let (started, pending) = tokio::sync::oneshot::channel();
    let policy = Arc::new(SlowReviewer {
        started: Mutex::new(Some(started)),
        intents: Mutex::new(Vec::new()),
    });
    let fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        policy.clone(),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let turn = CancellationSource::new().token();
    let (progress, old_attempt) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        tokio::join!(
            fixture
                .scheduler
                .run_pending(&fixture.thread_id, &fixture.turn_id, &turn),
            async {
                let old = pending.await.unwrap();
                assert!(!old.is_cancelled());
                steer_during_review(&fixture.threads, &fixture.thread_id, &fixture.turn_id).await;
                old
            }
        )
    })
    .await
    .expect("an obsolete assessment must not hold up the new review");
    assert!(old_attempt.is_cancelled());
    assert!(!turn.is_cancelled());
    assert_eq!(
        policy.intents.lock().unwrap().as_slice(),
        ["run", "Do not publish"]
    );
    assert_eq!(progress, Ok(ToolSchedulingProgress::WaitingForApproval));
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
}

#[tokio::test]
async fn scores_while_publishing_but_rechecks_withdrawn_authorization_before_execution() {
    let fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(ContextAwarePolicy {
        engine: ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::None,
            },
            ReviewFailurePolicy::Block,
        ),
    });
    let scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    );
    let publish = async {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while observed.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("review must not wait for publication");
        assert_eq!(observed.lock().unwrap().as_slice(), ["run"]);
        assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
        steer_during_review(&fixture.threads, &fixture.thread_id, &fixture.turn_id).await;
    };
    let result = scheduler
        .run_while_publishing(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
            publish,
        )
        .await;
    assert_eq!(result, Ok(ToolSchedulingProgress::Complete));
    assert_eq!(
        observed.lock().unwrap().as_slice(),
        ["run", "Do not publish"]
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(
        !snapshot
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
}

#[tokio::test]
async fn auto_review_rechecks_user_input_added_during_review() {
    let mut fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(ContextAwarePolicy {
        engine: ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::Steer,
            },
            ReviewFailurePolicy::Block,
        ),
    });
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    );

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(
        observed.lock().unwrap().as_slice(),
        ["run", "Do not publish"]
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        !fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
}

#[tokio::test]
async fn auto_review_rechecks_client_goal_changed_during_review() {
    let mut fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(ContextAwarePolicy {
        engine: ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::ClientGoal,
            },
            ReviewFailurePolicy::Block,
        ),
    });
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    );

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(
        observed.lock().unwrap().as_slice(),
        ["run", "Do not publish"]
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        !fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
}

#[tokio::test]
async fn auto_review_rechecks_user_input_added_before_execution_start() {
    let mut fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(ContextAwarePolicy {
        engine: ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::None,
            },
            ReviewFailurePolicy::Block,
        ),
    });
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    )
    .with_hooks(Arc::new(SteerBeforeToolHook {
        threads: fixture.threads.clone(),
        thread_id: fixture.thread_id.clone(),
        turn_id: fixture.turn_id.clone(),
        called: Mutex::new(false),
    }));

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(
        observed.lock().unwrap().as_slice(),
        ["run", "Do not publish"]
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        !fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
}

#[tokio::test]
async fn auto_review_stops_when_context_keeps_changing() {
    let mut fixture = fixture_with_approval_mode(
        Arc::new(ReviewTool::default()),
        Arc::new(AskPolicy),
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let policy = Arc::new(AlwaysChangingReviewPolicy {
        threads: fixture.threads.clone(),
        thread_id: fixture.thread_id.clone(),
        turn_id: fixture.turn_id.clone(),
        reviews: std::sync::atomic::AtomicUsize::new(0),
    });
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy.clone(),
    );

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(policy.reviews.load(std::sync::atomic::Ordering::SeqCst), 3);
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(
        !snapshot
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult { tool_call_id, text, is_error: true, .. }
            if tool_call_id == &fixture.call_id && text.contains("context kept changing")
    )));
}

struct AlwaysChangingReviewPolicy {
    threads: Arc<ThreadController>,
    thread_id: ThreadId,
    turn_id: TurnId,
    reviews: std::sync::atomic::AtomicUsize,
}

impl ActionPolicyService for AlwaysChangingReviewPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { AskPolicy.decide_async(None, request, cancellation).await })
    }

    fn review_approval_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
        _: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move {
            let review = self
                .reviews
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            ash_async_utils::block_on(self.threads.steer_turn(
                &self.thread_id,
                SteerTurnRequest {
                    command_id: CommandId::new(format!("review-change-{review}")).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    turn_id: self.turn_id.clone(),
                    input: vec![UserInput::Text {
                        text: "reconsider".into(),
                    }],
                },
            ))?;
            Ok(Some(ExecutionDecision::Block(
                ash_action_policy::BlockReason::ReviewerDenied {
                    assessment_id: AssessmentId::new(format!("review-{review}")),
                    reason: "context changed".into(),
                },
            )))
        })
    }
}

struct ContextAwarePolicy {
    engine: ActionPolicyEngine<ContextAwareClassifier>,
}

impl ActionPolicyService for ContextAwarePolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { AskPolicy.decide_async(None, request, cancellation).await })
    }

    fn review_approval_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
        _: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move {
            self.engine
                .review_after_authoritative_ask_user_async(request, cancellation)
                .await
                .map(Some)
                .map_err(|error| CoreError::Policy(error.to_string()))
        })
    }
}

struct ContextAwareClassifier {
    threads: Arc<ThreadController>,
    thread_id: ThreadId,
    turn_id: TurnId,
    observed: Arc<Mutex<Vec<String>>>,
    edit_during_review: ReviewEdit,
}

#[derive(Clone, Copy)]
enum ReviewEdit {
    None,
    Steer,
    ClientGoal,
}

impl ActionClassifier for ContextAwareClassifier {
    type Error = ContextClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        let first = {
            let mut observed = self.observed.lock().unwrap();
            observed.push(request.context().user_intent().to_owned());
            observed.len() == 1
        };
        if first {
            match self.edit_during_review {
                ReviewEdit::None => {}
                ReviewEdit::Steer => {
                    ash_async_utils::block_on(steer_during_review(
                        &self.threads,
                        &self.thread_id,
                        &self.turn_id,
                    ));
                }
                ReviewEdit::ClientGoal => {
                    ash_async_utils::block_on(self.threads.set_goal(
                        &self.thread_id,
                        crate::SetGoalRequest {
                            objective: Some("Do not publish".into()),
                            ..crate::SetGoalRequest::default()
                        },
                    ))
                    .unwrap();
                }
            }
        }
        let recommendation = if request.context().user_intent() == "Do not publish" {
            ClassifierRecommendation::Deny {
                reason: "user withdrew authorization".into(),
            }
        } else {
            ClassifierRecommendation::Approve {
                capabilities: request.action().required_capabilities().clone(),
                risk: RiskLevel::Medium,
                user_authorization: UserAuthorization::Implicit,
                reason: "matches the current user request".into(),
            }
        };
        Ok(ClassifierAssessment::new(
            AssessmentId::new("context-aware-review"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            recommendation,
        ))
    }
}

struct SteerBeforeToolHook {
    threads: Arc<ThreadController>,
    thread_id: ThreadId,
    turn_id: TurnId,
    called: Mutex<bool>,
}

#[async_trait::async_trait]
impl HookService for SteerBeforeToolHook {
    fn has_enabled_event(&self, _: ash_protocol::HookEvent) -> bool {
        true
    }

    async fn event(
        &self,
        _: &HookEventRequest,
        _: &CancellationToken,
    ) -> Result<HookEventDecision, CoreError> {
        Ok(HookEventDecision::Continue)
    }

    async fn before_tool(
        &self,
        _: &BeforeToolHookRequest,
        _: &CancellationToken,
    ) -> Result<BeforeToolHookDecision, CoreError> {
        let mut called = self.called.lock().unwrap();
        if !*called {
            ash_async_utils::block_on(steer_during_review(
                &self.threads,
                &self.thread_id,
                &self.turn_id,
            ));
            *called = true;
        }
        Ok(BeforeToolHookDecision::Continue)
    }

    async fn after_tool(
        &self,
        _: &AfterToolHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn turn_completed(
        &self,
        _: &crate::TurnCompletedHookRequest,
        _: &CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

async fn steer_during_review(threads: &ThreadController, thread_id: &ThreadId, turn_id: &TurnId) {
    threads
        .steer_turn(
            thread_id,
            SteerTurnRequest {
                command_id: CommandId::new("steer-during-review").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn_id.clone(),
                input: vec![UserInput::Text {
                    text: "Do not publish".into(),
                }],
            },
        )
        .await
        .unwrap();
}

struct ReviewingPolicy {
    base: Arc<dyn ActionPolicyService>,
    reviews: std::sync::atomic::AtomicUsize,
}

impl ActionPolicyService for ReviewingPolicy {
    fn revision(&self) -> String {
        self.base.revision()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { self.base.decide_async(None, request, cancellation).await })
    }

    fn review_approval_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
        execution: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move {
            if let Some(execution) = execution {
                execution.observe();
            }
            self.reviews
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(Some(ExecutionDecision::Block(
                ash_action_policy::BlockReason::ReviewerDenied {
                    assessment_id: AssessmentId::new("test-review"),
                    reason: "review denied".into(),
                },
            )))
        })
    }
}

#[tokio::test]
async fn exec_policy_grant_is_exactly_bound_and_recorded_before_execution() {
    let fixture = fixture_with(
        Arc::new(ReviewTool::default()),
        Arc::new(ExecAllowPolicy::new()),
    )
    .await;

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::Complete
    );

    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::ExecPolicyGranted(grant)]
            if grant.tool_call_id() == &fixture.call_id
                && grant.policy_grant().source().rule_id().as_str() == "allow-reviewed"
    ));
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .tool_execution_starts
            .get(&fixture.call_id)
            .unwrap()
            .authority,
        ToolExecutionAuthority::ExecPolicyGranted {
            layer_id: "host".into(),
            rule_id: "allow-reviewed".into(),
            exec_policy_revision: ExecAllowPolicy::snapshot().revision().to_string(),
        }
    );
}

#[tokio::test]
async fn decline_records_a_tool_failure_without_execution() {
    let mut fixture = fixture().await;
    let hooks = Arc::new(PermissionHooks::default());
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        Arc::new(AskPolicy),
    )
    .with_hooks(hooks.clone());
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    resolve(&fixture, ActionApprovalDecision::Decline).await;

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: true,
                    ..
                } if tool_call_id == &fixture.call_id && text.contains("declined")
            ))
    );
    assert_eq!(
        *hooks.0.lock().unwrap(),
        vec![
            ash_protocol::HookEvent::PermissionRequest,
            ash_protocol::HookEvent::PermissionDenied,
            ash_protocol::HookEvent::PostToolBatch,
        ]
    );
}

#[tokio::test]
async fn reviewer_approval_executes_with_bound_authority_and_user_context() {
    let observed = Arc::new(Mutex::new(None));
    let tools = Arc::new(ReviewTool {
        requires_escalation: true,
        evidence: vec![ReviewEvidence::new(
            ReviewEvidenceKind::DirectoryFile,
            ReviewEvidenceTrust::UntrustedContent,
            "script.py",
            "print('safe')",
        )],
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        ContextApprovingClassifier {
            observed: observed.clone(),
        },
        ReviewFailurePolicy::Block,
    );
    let mut fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;
    struct EnvironmentEvidence;
    impl core_api::ReviewEnvironmentService for EnvironmentEvidence {
        fn evidence<'a>(
            &'a self,
            thread: &'a ThreadId,
            _: &'a ActionReviewRequest,
        ) -> core_api::PolicyFuture<'a, Vec<ReviewEvidence>> {
            Box::pin(async move {
                assert!(!thread.as_str().is_empty());
                Ok(vec![ReviewEvidence::new(
                    ReviewEvidenceKind::EnvironmentFact,
                    ReviewEvidenceTrust::UntrustedContent,
                    "environment:package.json",
                    "Background only: script.py uses Python",
                )])
            })
        }
    }
    fixture.scheduler = fixture
        .scheduler
        .with_review_environment(Some(Arc::new(EnvironmentEvidence)));
    fixture
        .threads
        .set_goal(
            &fixture.thread_id,
            crate::SetGoalRequest {
                objective: Some("Inspect before running".into()),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();

    assert!(matches!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    ));

    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::AutoReviewed(grant)]
            if grant.tool_call_id() == &fixture.call_id
                && grant.policy_grant().assessment_id()
                    == &AssessmentId::new("auto-assessment")
    ));
    let context = observed.lock().unwrap();
    let context = context.as_ref().unwrap();
    assert_eq!(context.user_intent(), "Inspect before running");
    assert_eq!(context.evidence().len(), 4);
    assert_eq!(
        context.evidence()[0].kind(),
        ReviewEvidenceKind::UserMessage
    );
    assert_eq!(
        context.evidence()[0].trust(),
        ReviewEvidenceTrust::TrustedUser
    );
    assert_eq!(context.evidence()[1].kind(), ReviewEvidenceKind::UserGoal);
    assert_eq!(
        context.evidence()[1].trust(),
        ReviewEvidenceTrust::TrustedUser
    );
    assert_eq!(context.evidence()[2].source(), "script.py");
    assert_eq!(
        context.evidence()[3].kind(),
        ReviewEvidenceKind::EnvironmentFact
    );
    assert_eq!(
        context.evidence()[3].trust(),
        ReviewEvidenceTrust::UntrustedContent
    );
    assert_eq!(context.evidence()[3].source(), "environment:package.json");
}

#[tokio::test]
async fn changed_review_environment_requires_a_new_assessment_before_execution() {
    struct ChangingEnvironment(Arc<Mutex<u32>>);
    impl core_api::ReviewEnvironmentService for ChangingEnvironment {
        fn evidence<'a>(
            &'a self,
            _: &'a ThreadId,
            _: &'a ActionReviewRequest,
        ) -> core_api::PolicyFuture<'a, Vec<ReviewEvidence>> {
            Box::pin(async move {
                Ok(vec![ReviewEvidence::new(
                    ReviewEvidenceKind::EnvironmentTarget,
                    ReviewEvidenceTrust::TrustedUser,
                    format!("revision-{}", *self.0.lock().unwrap()),
                    "Background only: staging.example.com",
                )])
            })
        }
    }
    struct UpdatingClassifier {
        version: Arc<Mutex<u32>>,
        observed: Arc<Mutex<Vec<String>>>,
    }
    impl ActionClassifier for UpdatingClassifier {
        type Error = ContextClassifierError;
        async fn classify_async<'a>(
            &'a self,
            request: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> Result<ClassifierAssessment, Self::Error> {
            let source = request
                .context()
                .evidence()
                .iter()
                .find(|entry| entry.kind() == ReviewEvidenceKind::EnvironmentTarget)
                .unwrap()
                .source()
                .to_owned();
            self.observed.lock().unwrap().push(source);
            let recommendation = if *self.version.lock().unwrap() == 1 {
                *self.version.lock().unwrap() = 2;
                ClassifierRecommendation::Approve {
                    capabilities: request.action().required_capabilities().clone(),
                    risk: RiskLevel::Medium,
                    user_authorization: UserAuthorization::Implicit,
                    reason: "approved original background".into(),
                }
            } else {
                ClassifierRecommendation::Deny {
                    reason: "changed target needs confirmation".into(),
                }
            };
            Ok(ClassifierAssessment::new(
                AssessmentId::new("changing-review"),
                request.action().digest().clone(),
                request.action_policy_revision().clone(),
                "test-prompt",
                recommendation,
            ))
        }
    }
    let version = Arc::new(Mutex::new(1));
    let observed = Arc::new(Mutex::new(Vec::new()));
    let tools = Arc::new(ReviewTool {
        requires_escalation: true,
        ..ReviewTool::default()
    });
    let policy = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        UpdatingClassifier {
            version: version.clone(),
            observed: observed.clone(),
        },
        ReviewFailurePolicy::Block,
    );
    let mut fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(policy)),
    )
    .await;
    fixture.scheduler = fixture
        .scheduler
        .with_review_environment(Some(Arc::new(ChangingEnvironment(version))));
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(
        observed.lock().unwrap().as_slice(),
        ["revision-1", "revision-2"]
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        !fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .tool_execution_starts
            .contains_key(&fixture.call_id)
    );
}

#[tokio::test]
async fn safe_sandbox_denial_is_reviewed_and_retried_once() {
    let observed = Arc::new(Mutex::new(Vec::new()));
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([
            ToolExecutionOutput::SandboxDenied(SandboxDenialOutput::safe_to_retry(
                "network access denied",
                ProcessExecutionOutput::from_captured_streams(
                    ProcessExitStatus::Code(1),
                    "",
                    "connect: operation not permitted",
                ),
            )),
            ToolExecutionOutput::Success("executed outside sandbox".into()),
        ])),
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        DenialApprovingClassifier {
            observed: observed.clone(),
        },
        ReviewFailurePolicy::Block,
    );
    let mut fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;

    struct RefreshEvidence(Arc<Mutex<Vec<ActionReviewPhase>>>);
    impl core_api::ReviewEnvironmentService for RefreshEvidence {
        fn evidence<'a>(
            &'a self,
            _: &'a ThreadId,
            request: &'a ActionReviewRequest,
        ) -> core_api::PolicyFuture<'a, Vec<ReviewEvidence>> {
            Box::pin(async move {
                self.0.lock().unwrap().push(request.phase().clone());
                Ok(Vec::new())
            })
        }
    }
    let reads = Arc::new(Mutex::new(Vec::new()));
    fixture.scheduler = fixture
        .scheduler
        .with_review_environment(Some(Arc::new(RefreshEvidence(reads.clone()))));
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(
        reads.lock().unwrap().as_slice(),
        [
            ActionReviewPhase::Initial,
            ActionReviewPhase::SandboxDenial(_),
            ActionReviewPhase::SandboxDenial(_)
        ]
    ));
    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::Sandboxed(_), ToolAuthorization::AutoReviewed(grant)]
            if grant.tool_call_id() == &fixture.call_id
    ));
    let phases = observed.lock().unwrap();
    assert!(matches!(
        phases.as_slice(),
        [ActionReviewPhase::SandboxDenial(denial)]
            if denial.reason() == "network access denied"
                && denial.output() == "connect: operation not permitted"
    ));
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(snapshot.escalated_tool_calls.contains(&fixture.call_id));
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult {
            tool_call_id,
            text,
            is_error: false,
            ..
        } if tool_call_id == &fixture.call_id && text == "executed outside sandbox"
    )));
    let recovered = ThreadController::with_store(fixture.store.clone())
        .recover_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(recovered.escalated_tool_calls.contains(&fixture.call_id));
    assert_eq!(
        recovered
            .tool_execution_starts
            .get(&fixture.call_id)
            .unwrap()
            .action_digest,
        snapshot
            .tool_execution_starts
            .get(&fixture.call_id)
            .unwrap()
            .action_digest
    );
}

#[tokio::test]
async fn sandbox_denial_review_reads_user_input_added_during_the_first_attempt() {
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([
            safe_sandbox_denial(),
            ToolExecutionOutput::Success("outside sandbox".into()),
        ])),
        ..ReviewTool::default()
    });
    let mut fixture = fixture_with(tools, Arc::new(ExecAllowPolicy::new())).await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(crate::approval_request::tests::EnginePolicy(
        ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::None,
            },
            ReviewFailurePolicy::Block,
        ),
    ));
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    )
    .with_hooks(Arc::new(SteerBeforeToolHook {
        threads: fixture.threads.clone(),
        thread_id: fixture.thread_id.clone(),
        turn_id: fixture.turn_id.clone(),
        called: Mutex::new(false),
    }));

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(observed.lock().unwrap().as_slice(), ["Do not publish"]);
    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    assert!(
        !fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .escalated_tool_calls
            .contains(&fixture.call_id)
    );
}

#[tokio::test]
async fn sandbox_denial_review_rejects_user_input_added_during_secondary_review() {
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([
            safe_sandbox_denial(),
            ToolExecutionOutput::Success("outside sandbox".into()),
        ])),
        ..ReviewTool::default()
    });
    let mut fixture = fixture_with(tools, Arc::new(ExecAllowPolicy::new())).await;
    let observed = Arc::new(Mutex::new(Vec::new()));
    let policy = Arc::new(crate::approval_request::tests::EnginePolicy(
        ActionPolicyEngine::with_no_exec_rules(
            ActionPolicyRevision::new("policy-v1"),
            ContextAwareClassifier {
                threads: fixture.threads.clone(),
                thread_id: fixture.thread_id.clone(),
                turn_id: fixture.turn_id.clone(),
                observed: observed.clone(),
                edit_during_review: ReviewEdit::Steer,
            },
            ReviewFailurePolicy::Block,
        ),
    ));
    fixture.scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        fixture.threads.clone(),
        fixture.tools.clone(),
        policy,
    );

    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token(),
            )
            .await,
        Ok(ToolSchedulingProgress::Complete)
    );
    assert_eq!(observed.lock().unwrap().as_slice(), ["run"]);
    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(!snapshot.escalated_tool_calls.contains(&fixture.call_id));
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult { tool_call_id, text, is_error: true, .. }
            if tool_call_id == &fixture.call_id
                && text.contains("automatic review context changed")
    )));
}

#[tokio::test]
async fn safe_sandbox_denial_waits_for_one_time_approval_and_resumes_after_recovery() {
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([
            safe_sandbox_denial(),
            ToolExecutionOutput::Success("approved outside sandbox".into()),
        ])),
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        DenialAskingClassifier,
        ReviewFailurePolicy::Block,
    );
    let policy: Arc<dyn ActionPolicyService> =
        Arc::new(crate::approval_request::tests::EnginePolicy(engine));
    let fixture = fixture_with(tools, Arc::clone(&policy)).await;

    assert!(matches!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await,
        Ok(ToolSchedulingProgress::WaitingForApproval)
    ));
    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    let interaction = snapshot
        .turns
        .last()
        .and_then(|turn| turn.pending_interaction.as_ref())
        .unwrap();
    let AgentRequest::Approval { request } = &interaction.request else {
        panic!("sandbox escalation must request approval");
    };
    let denial = request.sandbox_denial.as_ref().unwrap();
    assert_eq!(denial.reason(), "network access denied");
    assert_eq!(denial.replay_safety(), crate::ToolReplaySafety::SafeToRetry);

    resolve(&fixture, ActionApprovalDecision::ApproveOnce).await;
    let recovered = Arc::new(ThreadController::with_store(fixture.store.clone()));
    recovered.recover_thread(&fixture.thread_id).await.unwrap();
    ToolScheduler::new(
        tokio::runtime::Handle::current(),
        recovered.clone(),
        fixture.tools.clone(),
        policy,
    )
    .run_pending(
        &fixture.thread_id,
        &fixture.turn_id,
        &CancellationSource::new().token(),
    )
    .await
    .unwrap();

    let authorizations = fixture.tools.authorizations.lock().unwrap();
    assert!(matches!(
        authorizations.as_slice(),
        [ToolAuthorization::Sandboxed(_), ToolAuthorization::ApprovedOnce(grant)]
            if grant.tool_call_id() == &fixture.call_id
    ));
    let snapshot = recovered.read_thread(&fixture.thread_id).await.unwrap();
    assert!(snapshot.escalated_tool_calls.contains(&fixture.call_id));
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult {
            tool_call_id,
            text,
            is_error: false,
            ..
        } if tool_call_id == &fixture.call_id && text == "approved outside sandbox"
    )));
}

#[tokio::test]
async fn declining_sandbox_escalation_does_not_retry_the_tool() {
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([safe_sandbox_denial()])),
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        DenialAskingClassifier,
        ReviewFailurePolicy::Block,
    );
    let fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;

    assert!(matches!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await,
        Ok(ToolSchedulingProgress::WaitingForApproval)
    ));
    resolve(&fixture, ActionApprovalDecision::Decline).await;
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(!snapshot.escalated_tool_calls.contains(&fixture.call_id));
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult {
            tool_call_id,
            text,
            is_error: true,
            ..
        } if tool_call_id == &fixture.call_id && text.contains("declined")
    )));
}

#[tokio::test]
async fn interrupted_approved_sandbox_escalation_is_not_retried() {
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([safe_sandbox_denial()])),
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        DenialAskingClassifier,
        ReviewFailurePolicy::Block,
    );
    let fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    let interaction = snapshot
        .turns
        .last()
        .and_then(|turn| turn.pending_interaction.clone())
        .unwrap();
    let denial = match &interaction.request {
        AgentRequest::Approval { request } => request.sandbox_denial.clone().unwrap(),
        _ => panic!("sandbox escalation must request approval"),
    };
    resolve(&fixture, ActionApprovalDecision::ApproveOnce).await;
    let reviewed = review_request(&durable_call(&fixture).await, false);
    fixture
        .threads
        .record_tool_execution_escalated(
            &fixture.thread_id,
            &fixture.turn_id,
            crate::thread_controller::RecordToolExecutionEscalation {
                tool_call_id: fixture.call_id.clone(),
                action_digest: reviewed.action().digest().as_str().to_owned(),
                policy_revision: reviewed.action_policy_revision().as_str().to_owned(),
                denial,
                authority: ToolExecutionAuthority::ApprovedOnce {
                    request_id: interaction.request_id,
                },
                expected_review_sequence: None,
            },
        )
        .await
        .unwrap();

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: true,
                    ..
                } if tool_call_id == &fixture.call_id
                    && text.contains("process interruption")
                    && text.contains("not retried")
            ))
    );
}

fn safe_sandbox_denial() -> ToolExecutionOutput {
    ToolExecutionOutput::SandboxDenied(SandboxDenialOutput::safe_to_retry(
        "network access denied",
        ProcessExecutionOutput::from_captured_streams(
            ProcessExitStatus::Code(1),
            "",
            "connect: operation not permitted",
        ),
    ))
}

#[tokio::test]
async fn sandbox_denial_with_possible_side_effects_is_not_retried() {
    let observed = Arc::new(Mutex::new(Vec::new()));
    let tools = Arc::new(ReviewTool {
        outputs: Mutex::new(VecDeque::from([ToolExecutionOutput::SandboxDenied(
            SandboxDenialOutput::may_have_side_effects(
                "write denied after process launch",
                ProcessExecutionOutput::from_captured_streams(
                    ProcessExitStatus::Code(1),
                    "partial output",
                    "",
                ),
            ),
        )])),
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        DenialApprovingClassifier {
            observed: observed.clone(),
        },
        ReviewFailurePolicy::Block,
    );
    let fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(_)]
    ));
    assert!(observed.lock().unwrap().is_empty());
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(!snapshot.escalated_tool_calls.contains(&fixture.call_id));
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult {
            tool_call_id,
            text,
            is_error: true,
            ..
        } if tool_call_id == &fixture.call_id
            && text.contains("may have produced side effects")
            && text.contains("partial output")
    )));
}

#[tokio::test]
async fn reviewer_revision_returns_structured_safer_path_feedback() {
    let tools = Arc::new(ReviewTool {
        requires_escalation: true,
        ..ReviewTool::default()
    });
    let engine = ActionPolicyEngine::with_no_exec_rules(
        ActionPolicyRevision::new("policy-v1"),
        RevisingClassifier,
        ReviewFailurePolicy::Block,
    );
    let fixture = fixture_with(
        tools,
        Arc::new(crate::approval_request::tests::EnginePolicy(engine)),
    )
    .await;

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    text,
                    is_error: true,
                    ..
                } if text.starts_with("ash_action_policy_feedback:")
                    && text.contains("\"kind\":\"revise_action\"")
                    && text.contains("\"maximum_capabilities\"")
            ))
    );
}

#[tokio::test]
async fn started_call_without_a_result_is_not_retried() {
    let fixture = fixture().await;
    let call = durable_call(&fixture).await;
    let reviewed = review_request(&call, false);
    fixture
        .threads
        .record_tool_execution_started(
            &fixture.thread_id,
            &fixture.turn_id,
            crate::thread_controller::RecordToolExecutionStart {
                tool_call_id: fixture.call_id.clone(),
                action_digest: reviewed.action().digest().as_str().to_owned(),
                policy_revision: reviewed.action_policy_revision().as_str().to_owned(),
                authority: ash_protocol::ToolExecutionAuthority::Sandboxed,
                expected_review_sequence: None,
            },
        )
        .await
        .unwrap();

    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: true,
                    ..
                } if tool_call_id == &fixture.call_id && text.contains("not retried")
            ))
    );
}

async fn durable_call(fixture: &Fixture) -> ToolCall {
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    snapshot
        .items
        .iter()
        .find_map(|item| match item {
            ThreadItem::ToolCall {
                tool_call_id,
                name,
                arguments_json,
                ..
            } if tool_call_id == &fixture.call_id => Some(ToolCall {
                id: tool_call_id.clone(),
                name: name.clone(),
                arguments: serde_json::from_str(arguments_json).unwrap(),
            }),
            _ => None,
        })
        .unwrap()
}

#[tokio::test]
async fn resolved_approval_survives_recovery_as_a_resumable_continuation() {
    let fixture = fixture().await;
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    resolve(&fixture, ActionApprovalDecision::ApproveOnce).await;

    let recovered = Arc::new(ThreadController::with_store(fixture.store.clone()));
    let snapshot = recovered.recover_thread(&fixture.thread_id).await.unwrap();
    assert_eq!(snapshot.turns.last().unwrap().status, TurnStatus::Running);

    ToolScheduler::new(
        tokio::runtime::Handle::current(),
        recovered.clone(),
        fixture.tools.clone(),
        Arc::new(AskPolicy),
    )
    .run_pending(
        &fixture.thread_id,
        &fixture.turn_id,
        &CancellationSource::new().token(),
    )
    .await
    .unwrap();
    assert!(matches!(
        fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::ApprovedOnce(_)]
    ));
}

#[tokio::test]
async fn recovered_tool_continuation_fails_closed_after_policy_revision_changes() {
    let fixture = fixture().await;
    let recovered = Arc::new(ThreadController::with_store(fixture.store.clone()));
    recovered.recover_thread(&fixture.thread_id).await.unwrap();

    let result = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        recovered.clone(),
        fixture.tools.clone(),
        Arc::new(ChangedPolicy),
    )
    .run_pending(
        &fixture.thread_id,
        &fixture.turn_id,
        &CancellationSource::new().token(),
    )
    .await;
    let error = match result {
        Ok(_) => panic!("recovered continuation must reject a changed policy revision"),
        Err(error) => error,
    };

    assert!(
        matches!(error, CoreError::Policy(message) if message.contains("changed from test-policy-v1 to test-policy-v2"))
    );
    assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
    assert!(
        recovered
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .pending_interaction
            .is_none()
    );
}

struct Fixture {
    store: Arc<InMemoryThreadStore>,
    threads: Arc<ThreadController>,
    scheduler: ToolScheduler,
    tools: Arc<ReviewTool>,
    thread_id: ThreadId,
    turn_id: TurnId,
    call_id: ToolCallId,
}

#[tokio::test]
async fn tool_execution_start_is_published_before_a_silent_tool_executes() {
    struct ObserveStart {
        tools: Arc<ReviewTool>,
        seen: std::sync::atomic::AtomicBool,
    }
    impl crate::ThreadUpdateSink for ObserveStart {
        fn publish(&self, update: ash_protocol::ThreadUpdateEnvelope) {
            if matches!(
                update.update,
                ash_protocol::ThreadUpdate::Committed {
                    event: ash_protocol::ThreadEvent::ToolExecutionStarted { .. }
                }
            ) {
                assert!(self.tools.authorizations.lock().unwrap().is_empty());
                self.seen.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
    let mut fixture = fixture_with(
        Arc::new(ReviewTool::default()),
        Arc::new(ExecAllowPolicy::new()),
    )
    .await;
    let updates = Arc::new(ObserveStart {
        tools: fixture.tools.clone(),
        seen: Default::default(),
    });
    fixture.scheduler = fixture.scheduler.with_thread_updates(updates.clone());
    fixture
        .scheduler
        .run_pending(
            &fixture.thread_id,
            &fixture.turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(updates.seen.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(fixture.tools.authorizations.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn analysis_sandbox_denial_never_reviews_or_retries_outside_the_sandbox() {
    let policy = Arc::new(ReviewingPolicy {
        base: Arc::new(AskPolicy),
        reviews: Default::default(),
    });
    let fixture = fixture_with_modes(
        Arc::new(ReviewTool {
            action_kind: ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Shell),
            outputs: Mutex::new(VecDeque::from([safe_sandbox_denial()])),
            ..Default::default()
        }),
        policy.clone(),
        ash_protocol::TaskExecution::Plan,
        ash_protocol::ApprovalMode::BypassPermissions,
    )
    .await;
    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::Complete
    );
    assert_eq!(fixture.tools.authorizations.lock().unwrap().len(), 1);
    assert_eq!(policy.reviews.load(std::sync::atomic::Ordering::SeqCst), 0);
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(snapshot.escalated_tool_calls.is_empty());
    assert!(snapshot.turns.last().unwrap().pending_interaction.is_none());
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { text, is_error: true, .. } if text.contains("cannot expand"))));
}

#[tokio::test]
async fn read_only_commands_block_mutation_before_review_or_execution_in_every_permission_mode() {
    for mode in [
        ash_protocol::TaskExecution::Plan,
        ash_protocol::TaskExecution::Ask,
    ] {
        for approval in [
            ash_protocol::ApprovalMode::Manual,
            ash_protocol::ApprovalMode::Auto,
            ash_protocol::ApprovalMode::BypassPermissions,
        ] {
            for kind in [
                ActionKind::FileSystemMutation,
                ActionKind::ExternalServiceMutation,
            ] {
                let policy = Arc::new(ReviewingPolicy {
                    base: Arc::new(AskPolicy),
                    reviews: Default::default(),
                });
                let fixture = fixture_with_modes(
                    Arc::new(ReviewTool {
                        action_kind: kind,
                        ..Default::default()
                    }),
                    policy.clone(),
                    mode,
                    approval,
                )
                .await;
                assert_eq!(
                    fixture
                        .scheduler
                        .run_pending(
                            &fixture.thread_id,
                            &fixture.turn_id,
                            &CancellationSource::new().token()
                        )
                        .await
                        .unwrap(),
                    ToolSchedulingProgress::Complete
                );
                assert!(fixture.tools.authorizations.lock().unwrap().is_empty());
                assert_eq!(policy.reviews.load(std::sync::atomic::Ordering::SeqCst), 0);
                let snapshot = fixture
                    .threads
                    .read_thread(&fixture.thread_id)
                    .await
                    .unwrap();
                assert!(snapshot.tool_execution_starts.is_empty());
                assert!(snapshot.turns.last().unwrap().pending_interaction.is_none());
                assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { text, is_error: true, .. } if text.contains("Plan and Ask"))));
            }
        }
    }
}

#[tokio::test]
async fn analysis_investigation_process_keeps_read_only_sandbox_after_permission_bypass() {
    let fixture = fixture_with_modes(
        Arc::new(ReviewTool {
            action_kind: ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Shell),
            ..Default::default()
        }),
        Arc::new(AskPolicy),
        ash_protocol::TaskExecution::Plan,
        ash_protocol::ApprovalMode::BypassPermissions,
    )
    .await;
    assert_eq!(
        fixture
            .scheduler
            .run_pending(
                &fixture.thread_id,
                &fixture.turn_id,
                &CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ToolSchedulingProgress::Complete
    );
    assert!(
        matches!(fixture.tools.authorizations.lock().unwrap().as_slice(),
        [ToolAuthorization::Sandboxed(policy)] if *policy == SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied))
    );
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert_eq!(
        snapshot.tool_execution_starts[&fixture.call_id].authority,
        ToolExecutionAuthority::Sandboxed
    );
    assert_eq!(
        snapshot.turns.last().unwrap().approval_mode,
        ash_protocol::ApprovalMode::BypassPermissions
    );
}

async fn fixture() -> Fixture {
    fixture_with(Arc::new(ReviewTool::default()), Arc::new(AskPolicy)).await
}

async fn fixture_with(tools: Arc<ReviewTool>, policy: Arc<dyn ActionPolicyService>) -> Fixture {
    fixture_with_approval_mode(tools, policy, ash_protocol::ApprovalMode::Manual).await
}

async fn fixture_with_approval_mode(
    tools: Arc<ReviewTool>,
    policy: Arc<dyn ActionPolicyService>,
    approval_mode: ash_protocol::ApprovalMode,
) -> Fixture {
    fixture_with_modes(
        tools,
        policy,
        ash_protocol::TaskExecution::Agent,
        approval_mode,
    )
    .await
}

async fn fixture_with_modes(
    tools: Arc<ReviewTool>,
    policy: Arc<dyn ActionPolicyService>,
    mode: ash_protocol::TaskExecution,
    approval_mode: ash_protocol::ApprovalMode,
) -> Fixture {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let policy_revision = policy.revision();
    let thread_id = ThreadId::new("thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session").unwrap(),
            thread_id: thread_id.clone(),
            title: "scheduler".into(),
        })
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),

                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions()
                    .with_task_command((!mode.is_default()).then_some(mode)),
                command_id: CommandId::new("start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision,
                approval_mode,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text { text: "run".into() }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let call_id = ToolCallId::new("call-1").unwrap();
    let call = ToolCall {
        id: call_id.clone(),
        name: ToolName::new("reviewed").unwrap(),
        arguments: json!({"value": 1}),
    };
    let binding = tools
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    threads
        .record_model_tool_call(&thread_id, &turn_id, &call, binding)
        .await
        .unwrap();
    let scheduler = ToolScheduler::new(
        tokio::runtime::Handle::current(),
        threads.clone(),
        tools.clone(),
        policy,
    );
    Fixture {
        store,
        threads,
        scheduler,
        tools,
        thread_id,
        turn_id,
        call_id,
    }
}

async fn resolve(fixture: &Fixture, decision: ActionApprovalDecision) {
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    let interaction = snapshot
        .turns
        .iter()
        .find(|turn| turn.turn_id == fixture.turn_id)
        .and_then(|turn| turn.pending_interaction.clone())
        .unwrap();
    fixture
        .threads
        .resolve_turn_interaction(
            &fixture.thread_id,
            ResolveTurnInteractionRequest {
                command_id: CommandId::new(format!("resolve-{decision:?}")).unwrap(),
                expected_sequence: SequenceExpectation::Exact(snapshot.sequence),
                turn_id: fixture.turn_id.clone(),
                request_id: interaction.request_id,
                response: AgentResponse::Approval {
                    response: ActionApprovalResponse { decision },
                },
            },
        )
        .await
        .unwrap();
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Running
    );
}

struct ReviewTool {
    action_kind: ActionKind,
    authorizations: Mutex<Vec<ToolAuthorization>>,
    outputs: Mutex<VecDeque<ToolExecutionOutput>>,
    requires_escalation: bool,
    evidence: Vec<ReviewEvidence>,
    dynamic_interaction: bool,
    preparation_error: Option<CoreError>,
}

impl Default for ReviewTool {
    fn default() -> Self {
        Self {
            action_kind: ActionKind::ExternalServiceMutation,
            authorizations: Mutex::new(Vec::new()),
            outputs: Mutex::new(VecDeque::new()),
            requires_escalation: false,
            evidence: Vec::new(),
            dynamic_interaction: false,
            preparation_error: None,
        }
    }
}

impl ToolService for ReviewTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ToolName::new("reviewed").unwrap(),
            description: "reviewed test tool".into(),
            parameters: json!({
                "type": "object",
                "properties": {"value": {"type": "integer"}},
                "required": ["value"],
                "additionalProperties": false
            }),
            strict: true,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            if let Some(error) = &self.preparation_error {
                return Err(error.clone());
            }
            Ok(review_request_for_kind(
                call,
                self.requires_escalation,
                self.action_kind.clone(),
            ))
        })
    }

    fn execution_interaction(&self, call: &ToolCall) -> Result<Option<AgentRequest>, CoreError> {
        Ok(self.dynamic_interaction.then(|| AgentRequest::DynamicTool {
            call: ash_protocol::DynamicToolCall {
                call_id: call.id.clone(),
                name: call.name.clone(),
                definition_digest: "a".repeat(64),
                arguments: call.arguments.clone(),
            },
        }))
    }

    fn resolve_execution_interaction(
        &self,
        call: &ToolCall,
        request: &AgentRequest,
        response: &AgentResponse,
    ) -> Result<Option<ToolExecutionOutput>, CoreError> {
        if !self.dynamic_interaction {
            return Ok(None);
        }
        let (
            AgentRequest::DynamicTool {
                call: requested_call,
            },
            AgentResponse::DynamicTool { response },
        ) = (request, response)
        else {
            return Ok(None);
        };
        if requested_call.call_id != call.id || response.call_id != call.id {
            return Err(CoreError::Policy(
                "dynamic response does not match Tool Call".into(),
            ));
        }
        let text = serde_json::to_string(&response.content).unwrap();
        Ok(Some(if response.success {
            ToolExecutionOutput::Success(text)
        } else {
            ToolExecutionOutput::Failure(text)
        }))
    }

    fn review_evidence(&self, _: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        Ok(self.evidence.clone())
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            self.authorizations
                .lock()
                .unwrap()
                .push(authorization.clone());
            Ok(self
                .outputs
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| ToolExecutionOutput::Success("executed".into())))
        })
    }
}

struct AskPolicy;

struct ExecAllowPolicy {
    snapshot: ExecPolicySnapshot,
}

impl ExecAllowPolicy {
    fn snapshot() -> ExecPolicySnapshot {
        ExecPolicySnapshot::new(
            ExecPolicyDefault::Continue,
            vec![ExecPolicyLayer::new(
                ExecPolicyLayerId::new("host"),
                ExecPolicyLayerKind::Host,
                [ExecPolicyRule::new(
                    ExecPolicyRuleId::new("allow-reviewed"),
                    ExecPolicySelector::source(
                        Some("built_in_tool".into()),
                        Some("reviewed".into()),
                    ),
                    ExecPolicyEffect::AllowUnsandboxed,
                )],
            )],
        )
        .unwrap()
    }

    fn new() -> Self {
        Self {
            snapshot: Self::snapshot(),
        }
    }
}

struct NeverClassify;

impl ActionClassifier for NeverClassify {
    type Error = std::convert::Infallible;

    async fn classify_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        panic!("deterministic allow must not call the classifier")
    }
}

impl ActionPolicyService for ExecAllowPolicy {
    fn revision(&self) -> String {
        "policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            ActionPolicyEngine::new(
                ActionPolicyRevision::new(self.revision()),
                self.snapshot.clone(),
                NeverClassify,
                ReviewFailurePolicy::Block,
            )
            .decide(request, cancellation)
            .await
            .map_err(|error| CoreError::Policy(error.to_string()))
        })
    }
}

struct ChangedPolicy;

impl ActionPolicyService for ChangedPolicy {
    fn revision(&self) -> String {
        "test-policy-v2".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            panic!("revision mismatch must fail before evaluating the changed policy")
        })
    }
}

impl ActionPolicyService for AskPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                "external mutation requires approval",
            )))
        })
    }
}

struct ContextApprovingClassifier {
    observed: Arc<Mutex<Option<ash_protocol::ReviewContext>>>,
}

struct DenialApprovingClassifier {
    observed: Arc<Mutex<Vec<ActionReviewPhase>>>,
}

struct DenialAskingClassifier;

#[derive(Debug)]
struct ContextClassifierError;

impl std::fmt::Display for ContextClassifierError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("context classifier failed")
    }
}

impl std::error::Error for ContextClassifierError {}

impl ActionClassifier for ContextApprovingClassifier {
    type Error = ContextClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        *self.observed.lock().unwrap() = Some(request.context().clone());
        Ok(ClassifierAssessment::new(
            AssessmentId::new("auto-assessment"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            ClassifierRecommendation::Approve {
                capabilities: request.action().required_capabilities().clone(),
                risk: RiskLevel::Medium,
                user_authorization: UserAuthorization::Implicit,
                reason: "matches the requested operation".into(),
            },
        ))
    }
}

impl ActionClassifier for DenialApprovingClassifier {
    type Error = ContextClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        self.observed.lock().unwrap().push(request.phase().clone());
        Ok(ClassifierAssessment::new(
            AssessmentId::new("denial-assessment"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            ClassifierRecommendation::Approve {
                capabilities: request.action().required_capabilities().clone(),
                risk: RiskLevel::Medium,
                user_authorization: UserAuthorization::Implicit,
                reason: "outside-sandbox retry is allowed".into(),
            },
        ))
    }
}

impl ActionClassifier for DenialAskingClassifier {
    type Error = ContextClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        assert!(matches!(
            request.phase(),
            ActionReviewPhase::SandboxDenial(_)
        ));
        Ok(ClassifierAssessment::new(
            AssessmentId::new("denial-user-assessment"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            ClassifierRecommendation::Approve {
                capabilities: request.action().required_capabilities().clone(),
                risk: RiskLevel::High,
                user_authorization: UserAuthorization::Implicit,
                reason: "outside-sandbox retry requires explicit user approval".into(),
            },
        ))
    }
}

struct RevisingClassifier;

impl ActionClassifier for RevisingClassifier {
    type Error = ContextClassifierError;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        Ok(ClassifierAssessment::new(
            AssessmentId::new("revise-assessment"),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            "test-prompt",
            ClassifierRecommendation::ReviseAction {
                maximum_capabilities: CapabilitySet::default(),
                reason: "use a read-only inspection first".into(),
            },
        ))
    }
}

fn review_request(call: &ToolCall, requires_escalation: bool) -> ActionReviewRequest {
    review_request_for_kind(
        call,
        requires_escalation,
        ActionKind::ExternalServiceMutation,
    )
}

fn review_request_for_kind(
    call: &ToolCall,
    requires_escalation: bool,
    kind: ActionKind,
) -> ActionReviewRequest {
    let capabilities = CapabilitySet::new([Capability::new(
        CapabilityKind::ExternalMutation,
        "reviewed/value/1",
    )]);
    ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(format!("{}:{}", call.name, call.arguments)),
            kind,
            "mutate reviewed value",
            capabilities,
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "reviewed"),
        if requires_escalation {
            SandboxCompatibility::NotApplicable {
                reason: "external mutation".into(),
            }
        } else {
            SandboxCompatibility::Supported(SandboxPolicy::new(
                FileSystemAccess::ReadOnly,
                NetworkAccess::Denied,
            ))
        },
        ActionPolicyRevision::new("policy-v1"),
    )
}

#[tokio::test]
async fn cancellation_while_queued_for_admission_never_registers_a_tool_start() {
    let fixture = fixture().await;
    let gate = fixture.scheduler.gate.clone();
    let cancellation = CancellationSource::new();
    ash_async_utils::block_on(async {
        let _writer = gate.admit(ToolAdmission::Exclusive, None).await;
        let mut queued = std::pin::pin!(fixture.scheduler.dispatch_one(
            fixture.thread_id.clone(),
            fixture.turn_id,
            fixture.call_id,
            ToolAdmission::Parallel,
            cancellation.token(),
            ToolTiming::Disabled,
        ));
        std::future::poll_fn(|context| {
            assert!(queued.as_mut().poll(context).is_pending());
            std::task::Poll::Ready(())
        })
        .await;
        cancellation.cancel();
        assert!(matches!(queued.await, Err(CoreError::Cancelled(_))));
    });
    let snapshot = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert!(snapshot.started_tool_calls.is_empty());
    assert!(snapshot.turns[0].pending_interaction.is_none());
}
