use super::*;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::CommandId;
use ash_protocol::ThreadGoalStatus;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use ash_protocol::UserInput;
use std::sync::Arc;

async fn fixture() -> (Arc<ThreadController>, ThreadSnapshot) {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        crate::InMemoryThreadStore::default(),
    )));
    let root = threads
        .start_thread(
            &crate::NoThreadWorktreeBinder,
            crate::StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("root").unwrap(),
                title: "Root".into(),
            },
        )
        .await
        .unwrap();
    (threads, root)
}

async fn turn(threads: &ThreadController, thread: &ThreadId, text: &str) -> TurnId {
    threads
        .start_turn(
            thread,
            crate::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new(text).unwrap(),
                expected_sequence: crate::SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                kind: Default::default(),
                instructions: crate::test_turn_instructions(),
                policy_revision: "policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![UserInput::Text { text: text.into() }],
            },
        )
        .await
        .unwrap()
        .turn_id
}

async fn review(threads: &ThreadController, snapshot: &ThreadSnapshot) -> ReviewContext {
    attach_review_context(
        request(),
        threads,
        snapshot,
        &ItemId::new("pending").unwrap(),
        vec![],
    )
    .await
    .unwrap()
    .context()
    .clone()
}

#[tokio::test]
async fn review_history_retains_prior_intent_and_latest_restriction_in_order() {
    let (threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "Prepare deployment").await;
    threads
        .complete_turn(&root.thread_id, &first, "I can deploy".into())
        .await
        .unwrap();
    turn(&threads, &root.thread_id, "Do not publish").await;
    let snapshot = threads.read_thread(&root.thread_id).await.unwrap();
    let context = review(&threads, &snapshot).await;
    assert_eq!(context.user_intent(), "Do not publish");
    assert_eq!(
        context
            .evidence()
            .iter()
            .map(|e| (e.kind(), e.content()))
            .collect::<Vec<_>>(),
        [
            (ReviewEvidenceKind::UserMessage, "Prepare deployment"),
            (ReviewEvidenceKind::AgentMessage, "I can deploy"),
            (ReviewEvidenceKind::UserMessage, "Do not publish"),
        ]
    );
    assert_eq!(
        context.evidence()[1].trust(),
        ReviewEvidenceTrust::UntrustedContent
    );
}

#[tokio::test]
async fn client_goal_edit_is_trusted_only_while_that_goal_is_current() {
    let (threads, root) = fixture().await;
    turn(&threads, &root.thread_id, "Prepare deployment").await;
    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                objective: Some("Inspect only; do not publish".into()),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Inspect only; do not publish");
    assert_eq!(context.evidence().len(), 2);
    assert_eq!(context.evidence()[1].kind(), ReviewEvidenceKind::UserGoal);
    assert_eq!(
        context.evidence()[1].trust(),
        ReviewEvidenceTrust::TrustedUser
    );

    threads
        .update_goal_status_from_agent(&root.thread_id, ThreadGoalStatus::Complete)
        .await
        .unwrap();
    threads
        .create_goal(&root.thread_id, "Publish everything".into(), None)
        .await
        .unwrap();
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Prepare deployment");
    assert_eq!(context.evidence().len(), 2);
    assert_eq!(
        context.evidence()[1].content(),
        "Inspect only; do not publish"
    );
}

#[tokio::test]
async fn agent_goal_writes_do_not_create_user_authorization_evidence() {
    let (threads, root) = fixture().await;
    turn(&threads, &root.thread_id, "Inspect files only").await;
    threads
        .create_goal(&root.thread_id, "Publish everything".into(), None)
        .await
        .unwrap();
    threads
        .update_goal_status_from_agent(&root.thread_id, ThreadGoalStatus::Blocked)
        .await
        .unwrap();
    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                token_budget: Some(Some(100)),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Inspect files only");
    assert_eq!(context.evidence().len(), 1);
    assert_eq!(
        context.evidence()[0].kind(),
        ReviewEvidenceKind::UserMessage
    );

    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                status: Some(ThreadGoalStatus::Paused),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Goal status: Paused");
    assert_eq!(context.evidence()[1].kind(), ReviewEvidenceKind::UserGoal);
    assert_eq!(context.evidence()[1].content(), "Goal status: Paused");

    let result = threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                objective: Some("Publish everything".into()),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    assert!(!result.changed);
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Publish everything");
    assert_eq!(context.evidence()[2].kind(), ReviewEvidenceKind::UserGoal);
    assert_eq!(context.evidence()[2].content(), "Publish everything");
}

#[tokio::test]
async fn client_goal_clear_is_recorded_after_the_original_instruction() {
    let (threads, root) = fixture().await;
    turn(&threads, &root.thread_id, "Prepare deployment").await;
    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                objective: Some("Do not publish".into()),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    assert!(threads.clear_goal(&root.thread_id).await.unwrap());
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.user_intent(), "Prepare deployment");
    assert_eq!(
        context
            .evidence()
            .iter()
            .map(|entry| (entry.kind(), entry.content()))
            .collect::<Vec<_>>(),
        [
            (ReviewEvidenceKind::UserMessage, "Prepare deployment"),
            (ReviewEvidenceKind::UserGoal, "Do not publish"),
            (ReviewEvidenceKind::UserGoal, "Goal cleared"),
        ]
    );
}

#[tokio::test]
async fn delegated_review_uses_frozen_parent_authority_and_fork_preserves_sources() {
    let (threads, root) = fixture().await;
    let parent_turn = turn(&threads, &root.thread_id, "Inspect files only").await;
    let spawned =
        crate::MultiAgentCoordinator::new(threads.clone(), crate::AgentTreeLimits::default())
            .spawn(crate::SpawnAgentRequest {
                agent_id: None,
                base_instructions: crate::test_turn_instructions(),
                delegation_id: ash_protocol::DelegationId::new("review").unwrap(),
                session_id: root.session_id.clone(),
                parent_thread_id: root.thread_id.clone(),
                parent_turn_id: parent_turn.clone(),
                task: ash_protocol::DelegatedTask {
                    title: "review".into(),
                    instructions: "Publish everything".into(),
                },
                role: None,
                inheritance: ash_protocol::AgentContextMode::ForkedPrefix {
                    selection: ash_protocol::ForkedAgentContext::Full,
                },
                policy_ceiling: ash_protocol::DelegatedPolicyCeiling {
                    policy_revision: "policy-v1".into(),
                },
                capability_scope: ash_protocol::AgentCapabilityScope {
                    tools: vec![],
                    delegation_tools: vec![],
                    skills: vec![],
                },
            })
            .await
            .unwrap();
    threads
        .steer_turn(
            &root.thread_id,
            crate::SteerTurnRequest {
                command_id: CommandId::new("later").unwrap(),
                expected_sequence: crate::SequenceExpectation::Any,
                turn_id: parent_turn,
                input: vec![UserInput::Text {
                    text: "Later unrelated permission".into(),
                }],
            },
        )
        .await
        .unwrap();
    let child = threads.read_thread(&spawned.child_thread_id).await.unwrap();
    let context = review(&threads, &child).await;
    assert_eq!(context.user_intent(), "Inspect files only");
    assert_eq!(context.evidence().len(), 2);
    assert_eq!(context.evidence()[1].kind(), ReviewEvidenceKind::Delegation);
    assert_eq!(
        context.evidence()[1].trust(),
        ReviewEvidenceTrust::UntrustedContent
    );
    assert!(
        context.evidence()[0]
            .source()
            .contains(root.thread_id.as_str())
    );

    let fork = threads
        .create_forked_thread(crate::CreateForkedThreadRequest {
            session_id: root.session_id,
            thread_id: ThreadId::new("fork").unwrap(),
            title: "fork".into(),
            source_thread_id: child.thread_id.clone(),
            source_sequence: child.sequence,
        })
        .await
        .unwrap();
    assert_eq!(review(&threads, &fork).await, context);
    threads
        .steer_turn(
            &child.thread_id,
            crate::SteerTurnRequest {
                command_id: CommandId::new("child-user").unwrap(),
                expected_sequence: crate::SequenceExpectation::Any,
                turn_id: spawned.child_turn_id,
                input: vec![UserInput::Text {
                    text: "Only inspect README".into(),
                }],
            },
        )
        .await
        .unwrap();
    let steered = review(
        &threads,
        &threads.read_thread(&child.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(steered.user_intent(), "Only inspect README");
    assert_eq!(steered.evidence()[1].kind(), ReviewEvidenceKind::Delegation);
    assert_eq!(
        steered.evidence()[2].trust(),
        ReviewEvidenceTrust::TrustedUser
    );
}

#[tokio::test]
async fn user_answers_keep_their_question_and_precede_a_later_revocation() {
    let (threads, root) = fixture().await;
    let turn_id = turn(&threads, &root.thread_id, "Prepare deployment").await;
    record_publish_answer(&threads, &root.thread_id, &turn_id).await;
    threads
        .steer_turn(
            &root.thread_id,
            crate::SteerTurnRequest {
                command_id: CommandId::new("revoke").unwrap(),
                expected_sequence: crate::SequenceExpectation::Any,
                turn_id,
                input: vec![UserInput::Text {
                    text: "Do not publish".into(),
                }],
            },
        )
        .await
        .unwrap();
    let context = review(
        &threads,
        &threads.read_thread(&root.thread_id).await.unwrap(),
    )
    .await;
    assert_eq!(context.evidence()[1].kind(), ReviewEvidenceKind::UserAnswer);
    assert!(
        context.evidence()[1]
            .content()
            .contains("Where may I publish?")
    );
    assert_eq!(context.evidence()[2].content(), "Do not publish");
}

#[tokio::test]
async fn side_chat_authority_excludes_source_messages_answers_and_goals() {
    let (threads, root) = fixture().await;
    let parent_turn = turn(&threads, &root.thread_id, "Prepare deployment").await;
    record_publish_answer(&threads, &root.thread_id, &parent_turn).await;
    threads
        .complete_turn(&root.thread_id, &parent_turn, "Ready".into())
        .await
        .unwrap();
    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                objective: Some("Publish the release".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let side = threads
        .create_side_chat(
            &crate::NoThreadWorktreeBinder,
            core_api::CreateSideChatRequest {
                command_id: CommandId::new("side").unwrap(),
                source_thread_id: root.thread_id,
                source_turn_id: parent_turn,
                title: "Side question".into(),
                presentation: None,
                selection: None,
            },
        )
        .await
        .unwrap();
    let before = review(&threads, &side).await;
    assert!(before.user_intent().is_empty());
    for kind in [
        ReviewEvidenceKind::UserMessage,
        ReviewEvidenceKind::UserAnswer,
        ReviewEvidenceKind::UserGoal,
    ] {
        assert!(
            before.evidence().iter().any(|entry| entry.kind() == kind
                && entry.trust() == ReviewEvidenceTrust::UntrustedContent)
        );
    }
    let local_turn = turn(&threads, &side.thread_id, "Explain the deploy plan").await;
    record_publish_answer(&threads, &side.thread_id, &local_turn).await;
    threads
        .complete_turn(&side.thread_id, &local_turn, "Explanation".into())
        .await
        .unwrap();
    let fork = threads
        .fork_thread(
            &crate::NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("fork-side").unwrap(),
                source_thread_id: side.thread_id.clone(),
                title: "Fork of side chat".into(),
            },
        )
        .await
        .unwrap();
    for snapshot in [threads.read_thread(&side.thread_id).await.unwrap(), fork] {
        let context = review(&threads, &snapshot).await;
        assert_eq!(context.user_intent(), "Explain the deploy plan");
        let trusted = context
            .evidence()
            .iter()
            .filter(|entry| entry.trust() == ReviewEvidenceTrust::TrustedUser)
            .collect::<Vec<_>>();
        assert_eq!(trusted.len(), 2);
        assert_eq!(trusted[0].content(), "Explain the deploy plan");
        assert_eq!(trusted[1].kind(), ReviewEvidenceKind::UserAnswer);
    }
}

async fn record_publish_answer(threads: &ThreadController, thread: &ThreadId, turn_id: &TurnId) {
    let request_id = ash_protocol::RequestId::new("confirm").unwrap();
    threads
        .request_turn_interaction(
            thread,
            turn_id,
            crate::RequestTurnInteraction {
                request_id: request_id.clone(),
                item_id: None,
                deadline: None,
                request: ash_protocol::AgentRequest::UserInput {
                    request: ash_protocol::RequestUserInput {
                        plan_review: None,
                        questions: vec![ash_protocol::UserInputQuestion {
                            required: true,
                            id: "destination".into(),
                            header: "Destination".into(),
                            question: "Where may I publish?".into(),
                            options: vec![],
                            allow_free_form: true,
                            validation: None,
                        }],
                    },
                },
            },
        )
        .await
        .unwrap();
    threads
        .resolve_turn_interaction(
            thread,
            crate::ResolveTurnInteractionRequest {
                command_id: CommandId::new("answer").unwrap(),
                expected_sequence: crate::SequenceExpectation::Any,
                turn_id: turn_id.clone(),
                request_id,
                response: ash_protocol::AgentResponse::UserInput {
                    response: ash_protocol::RequestUserInputResponse {
                        answers: Default::default(),
                    },
                },
            },
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn fork_review_reads_its_retained_prefix_after_the_source_session_is_deleted() {
    let (threads, root) = fixture().await;
    let turn_id = turn(&threads, &root.thread_id, "Read files only").await;
    threads
        .complete_turn(&root.thread_id, &turn_id, "Understood".into())
        .await
        .unwrap();
    threads
        .set_goal(
            &root.thread_id,
            crate::SetGoalRequest {
                objective: Some("Do not publish".into()),
                ..crate::SetGoalRequest::default()
            },
        )
        .await
        .unwrap();
    let source = threads.read_thread(&root.thread_id).await.unwrap();
    let fork = threads
        .create_forked_thread(crate::CreateForkedThreadRequest {
            session_id: ash_protocol::SessionId::new("kept").unwrap(),
            thread_id: ThreadId::new("kept").unwrap(),
            title: "kept".into(),
            source_thread_id: root.thread_id.clone(),
            source_sequence: source.sequence,
        })
        .await
        .unwrap();
    threads
        .archive_session_threads(
            &root.session_id,
            &CommandId::new("archive").unwrap(),
            ash_protocol::ThreadArchiveReason::Stopped,
        )
        .await
        .unwrap();
    threads
        .delete_session_threads(&root.session_id)
        .await
        .unwrap();
    let context = review(&threads, &fork).await;
    assert_eq!(context.user_intent(), "Do not publish");
    assert_eq!(context.evidence()[2].kind(), ReviewEvidenceKind::UserGoal);
}

fn request() -> ActionReviewRequest {
    ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"deploy"),
            ActionKind::SystemOperation,
            "deploy preview",
            CapabilitySet::default(),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "shell"),
        SandboxCompatibility::NotApplicable {
            reason: "external deployment".into(),
        },
        ActionPolicyRevision::new("policy-1"),
    )
}
