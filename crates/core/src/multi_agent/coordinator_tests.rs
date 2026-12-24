use super::CompleteDelegationRequest;
use super::JoinAgentsRequest;
use super::MultiAgentCoordinator;
use super::SendAgentMessageRequest;
use super::SpawnAgentRequest;
use super::build_context_seed;
use crate::AgentCommandDisposition;
use crate::AgentTreeLimits;
use crate::ContextBudget;
use crate::HarnessContext;
use crate::InMemoryThreadStore;
use crate::SequenceExpectation;
use crate::StartThreadRequest;
use crate::StartTurnRequest;
use crate::ThreadController;
use crate::ToolExecutionFacts;
use crate::context::ModelInvocationPreparation;
use crate::project_agent_tree;
use crate::thread_controller::PrepareModelInvocationRequest;
use ash_protocol::AgentCapabilityScope;
use ash_protocol::AgentContextMode;
use ash_protocol::AgentContextSource;
use ash_protocol::AgentJoin;
use ash_protocol::AgentJoinId;
use ash_protocol::AgentJoinPolicy;
use ash_protocol::AgentJoinStatus;
use ash_protocol::AgentMessageId;
use ash_protocol::AgentMessageProvenance;
use ash_protocol::AgentRoleSnapshot;
use ash_protocol::CommandId;
use ash_protocol::ContentDigest;
use ash_protocol::DelegatedPolicyCeiling;
use ash_protocol::DelegatedTask;
use ash_protocol::DelegationId;
use ash_protocol::DelegationResult;
use ash_protocol::DelegationResultDigest;
use ash_protocol::DelegationResultStatus;
use ash_protocol::ForkedAgentContext;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::SessionId;
use ash_protocol::SkillActivationReason;
use ash_protocol::SkillId;
use ash_protocol::SkillName;
use ash_protocol::SkillRef;
use ash_protocol::SkillSourceId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadSequenceRange;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use ash_protocol::TurnId;
use ash_protocol::UserInput;
use std::sync::Arc;

struct Fixture {
    store: Arc<InMemoryThreadStore>,
    threads: Arc<ThreadController>,
    coordinator: MultiAgentCoordinator,
    session_id: SessionId,
    parent_thread_id: ThreadId,
    parent_turn_id: TurnId,
}

struct FixedSkillActivation(FrozenSkillActivation);

#[async_trait::async_trait]
impl ash_extension_api::SkillActivationContributor for FixedSkillActivation {
    async fn contribute(
        &self,
        _: ash_extension_api::SkillActivationContext<'_>,
    ) -> Result<Vec<FrozenSkillActivation>, ash_extension_api::ExtensionError> {
        Ok(vec![self.0.clone()])
    }
}

#[tokio::test]
async fn spawn_creates_seeded_child_thread_and_initial_turn_idempotently() {
    let fixture = fixture().await;
    let first = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    let replayed = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();

    assert_eq!(first.child_thread_id, replayed.child_thread_id);
    assert_eq!(first.child_turn_id, replayed.child_turn_id);
    assert_eq!(first.disposition, AgentCommandDisposition::Committed);
    assert_eq!(replayed.disposition, AgentCommandDisposition::Replayed);
    assert_eq!(first.context_seed.parent_sequence, 4);

    let child = fixture
        .threads
        .read_thread(&first.child_thread_id)
        .await
        .unwrap();
    assert_eq!(
        child.parent_thread_id,
        Some(fixture.parent_thread_id.clone())
    );

    let child = fixture
        .threads
        .read_thread(&first.child_thread_id)
        .await
        .unwrap();
    assert_eq!(child.agent_context_seed, Some(first.context_seed));
    assert_eq!(child.turns.len(), 1);
    assert_eq!(child.turns[0].activated_skills, vec![test_activation()]);
    let ModelInvocationPreparation::Ready(invocation) = fixture
        .threads
        .prepare_model_invocation(
            &first.child_thread_id,
            PrepareModelInvocationRequest {
                turn_id: &first.child_turn_id,
                harness_context: &HarnessContext::default(),
                additional_instructions: Vec::new(),
                evidence: Vec::new(),
                tools: vec![tool_definition("allowed"), tool_definition("blocked")].into(),
                budget: ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("provider-managed context should be ready")
    };
    assert_eq!(
        invocation
            .context()
            .tools()
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["allowed"]
    );
    let facts = ToolExecutionFacts::for_turn(
        &child,
        &first.child_turn_id,
        [
            ToolName::new("allowed").unwrap(),
            ToolName::new("blocked").unwrap(),
            ToolName::new("delegated").unwrap(),
        ],
    )
    .unwrap();
    assert_eq!(
        facts
            .available_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["allowed"]
    );
    assert_eq!(
        facts
            .delegation_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["delegated"]
    );
    assert!(child.items.iter().any(|item| {
        matches!(item, ThreadItem::UserMessage { text, .. } if text == "Review the change")
    }));
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let tree = project_agent_tree(&[parent, child]);
    assert_eq!(tree.roots.len(), 1);
    assert_eq!(tree.roots[0].thread_id, fixture.parent_thread_id);
    assert_eq!(tree.roots[0].children[0].thread_id, first.child_thread_id);
    assert!(matches!(
        &tree.roots[0].children[0].origin,
        Some(ash_protocol::ThreadOrigin::AgentSpawn { parent_thread_id, delegation_id, .. })
            if parent_thread_id == &fixture.parent_thread_id && delegation_id == &first.delegation_id
    ));
}

#[tokio::test]
async fn spawn_reuses_an_explicit_agent_identity_across_sessions() {
    let fixture = fixture().await;
    let member = fixture
        .threads
        .start_thread(
            &crate::NoThreadWorktreeBinder,
            StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("create-member").unwrap(),
                title: "member".into(),
            },
        )
        .await
        .unwrap();
    let mut request = spawn_request(&fixture);
    request.agent_id = Some(member.agent_id.clone());

    let spawned = fixture.coordinator.spawn(request).await.unwrap();
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    assert_eq!(child.agent_id, member.agent_id);
    assert_ne!(child.session_id, member.session_id);
    assert_eq!(spawned.context_seed.agent_id, Some(member.agent_id.clone()));

    let mut replay = spawn_request(&fixture);
    replay.agent_id = Some(member.agent_id);
    assert_eq!(
        fixture.coordinator.spawn(replay).await.unwrap().disposition,
        AgentCommandDisposition::Replayed
    );
    assert!(matches!(
        fixture.coordinator.spawn(spawn_request(&fixture)).await,
        Err(crate::CoreError::CommandConflict)
    ));
}

#[tokio::test]
async fn code_mode_agent_scope_keeps_controls_and_limits_nested_tools() {
    let fixture = fixture_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let parent_facts = ToolExecutionFacts::for_turn(
        &parent,
        &fixture.parent_turn_id,
        [
            ToolName::new("allowed").unwrap(),
            ToolName::new("blocked").unwrap(),
            ToolName::new("delegated").unwrap(),
        ],
    )
    .unwrap();
    assert_eq!(
        parent_facts
            .available_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["allowed", "blocked", "delegated", "exec", "wait"]
    );
    assert_eq!(
        parent_facts
            .delegation_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["allowed", "blocked", "delegated", "exec", "wait"]
    );

    let mut request = spawn_request(&fixture);
    request.capability_scope.tools.extend([
        ToolName::new("exec").unwrap(),
        ToolName::new("wait").unwrap(),
    ]);
    let spawned = fixture.coordinator.spawn(request).await.unwrap();
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    let ModelInvocationPreparation::Ready(invocation) = fixture
        .threads
        .prepare_model_invocation(
            &spawned.child_thread_id,
            PrepareModelInvocationRequest {
                turn_id: &spawned.child_turn_id,
                harness_context: &HarnessContext::default(),
                additional_instructions: Vec::new(),
                evidence: Vec::new(),
                tools: vec![
                    tool_definition("exec"),
                    tool_definition("wait"),
                    tool_definition("blocked"),
                ]
                .into(),
                budget: ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("provider-managed context should be ready")
    };
    assert_eq!(
        invocation
            .context()
            .tools()
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["exec", "wait"]
    );
    let child_facts = ToolExecutionFacts::for_turn(
        &child,
        &spawned.child_turn_id,
        [
            ToolName::new("allowed").unwrap(),
            ToolName::new("blocked").unwrap(),
            ToolName::new("delegated").unwrap(),
        ],
    )
    .unwrap();
    assert_eq!(
        child_facts
            .available_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["allowed", "exec", "wait"]
    );
    assert_eq!(
        child_facts
            .delegation_tools()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        vec!["delegated"]
    );
}

#[tokio::test]
async fn selected_and_forked_context_are_materialized_into_the_immutable_child_seed() {
    let fixture = fixture().await;
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let item_id = parent.items[0].item_id().clone();
    let mut selected = spawn_request_with_id(&fixture, "delegation-selected");
    selected.inheritance = AgentContextMode::Selected {
        sources: vec![AgentContextSource::Item {
            source_thread_id: fixture.parent_thread_id.clone(),
            source_sequence: parent.sequence,
            item_id,
        }],
    };
    let selected = fixture.coordinator.spawn(selected).await.unwrap();
    assert_eq!(selected.context_seed.materialized_context.len(), 1);

    let mut forked = spawn_request_with_id(&fixture, "delegation-forked");
    forked.inheritance = AgentContextMode::ForkedPrefix {
        selection: ForkedAgentContext::LastTurns { count: 1 },
    };
    let forked = fixture.coordinator.spawn(forked).await.unwrap();
    assert_eq!(forked.context_seed.materialized_context.len(), 1);
    let ModelInvocationPreparation::Ready(invocation) = fixture
        .threads
        .prepare_model_invocation(
            &forked.child_thread_id,
            PrepareModelInvocationRequest {
                turn_id: &forked.child_turn_id,
                harness_context: &HarnessContext::default(),
                additional_instructions: Vec::new(),
                evidence: Vec::new(),
                tools: vec![tool_definition("allowed")].into(),
                budget: ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("forked context should be ready")
    };
    assert!(
        invocation
            .context()
            .instructions()
            .iter()
            .any(|instruction| {
                instruction.body().contains("Delegate a review")
                    && instruction.body().contains("inherited-agent-context")
            })
    );
}

#[tokio::test]
async fn joins_freeze_targets_and_satisfy_all_any_and_quorum_durably() {
    let fixture = fixture().await;
    let first = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-first"))
        .await
        .unwrap();
    let second = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-second"))
        .await
        .unwrap();
    for spawned in [&first, &second] {
        fixture
            .threads
            .complete_turn(
                &spawned.child_thread_id,
                &spawned.child_turn_id,
                "done".into(),
            )
            .await
            .unwrap();
    }
    fixture
        .coordinator
        .complete_delegation(CompleteDelegationRequest {
            parent_thread_id: fixture.parent_thread_id.clone(),
            delegation_id: first.delegation_id.clone(),
            status: DelegationResultStatus::Completed,
            summary: "first".into(),
            artifacts: Vec::new(),
        })
        .await
        .unwrap();

    let any = fixture
        .coordinator
        .join(JoinAgentsRequest {
            join_id: AgentJoinId::new("join-any").unwrap(),
            parent_thread_id: fixture.parent_thread_id.clone(),
            policy: AgentJoinPolicy::Any,
            delegations: None,
        })
        .await
        .unwrap();
    assert_eq!(any.join.status, AgentJoinStatus::Satisfied);
    assert_eq!(any.results.len(), 1);
    let all = fixture
        .coordinator
        .join(JoinAgentsRequest {
            join_id: AgentJoinId::new("join-all").unwrap(),
            parent_thread_id: fixture.parent_thread_id.clone(),
            policy: AgentJoinPolicy::All,
            delegations: None,
        })
        .await
        .unwrap();
    assert_eq!(all.join.status, AgentJoinStatus::Waiting);
    let quorum = fixture
        .coordinator
        .join(JoinAgentsRequest {
            join_id: AgentJoinId::new("join-quorum").unwrap(),
            parent_thread_id: fixture.parent_thread_id.clone(),
            policy: AgentJoinPolicy::Quorum { count: 2 },
            delegations: None,
        })
        .await
        .unwrap();
    assert_eq!(quorum.join.status, AgentJoinStatus::Waiting);

    fixture
        .coordinator
        .complete_delegation(CompleteDelegationRequest {
            parent_thread_id: fixture.parent_thread_id.clone(),
            delegation_id: second.delegation_id,
            status: DelegationResultStatus::Completed,
            summary: "second".into(),
            artifacts: Vec::new(),
        })
        .await
        .unwrap();
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert_eq!(
        parent
            .agent_joins
            .get(&AgentJoinId::new("join-all").unwrap())
            .unwrap()
            .status,
        AgentJoinStatus::Satisfied
    );
    assert_eq!(
        parent
            .agent_joins
            .get(&AgentJoinId::new("join-quorum").unwrap())
            .unwrap()
            .status,
        AgentJoinStatus::Satisfied
    );

    let first_child = fixture
        .threads
        .read_thread(&first.child_thread_id)
        .await
        .unwrap();
    let second_child = fixture
        .threads
        .read_thread(&second.child_thread_id)
        .await
        .unwrap();
    let tree = project_agent_tree(&[parent, first_child, second_child]);
    assert_eq!(tree.roots[0].joins.len(), 3);
    assert!(
        tree.roots[0]
            .joins
            .iter()
            .all(|join| join.status == AgentJoinStatus::Satisfied)
    );
    assert!(tree.roots[0].children.iter().all(|child| {
        child
            .result
            .as_ref()
            .is_some_and(|result| result.status == DelegationResultStatus::Completed)
    }));
}

#[tokio::test]
async fn failed_child_is_reconciled_to_one_terminal_result() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    fixture
        .threads
        .record_agent_message(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "The change looks correct so far".into(),
        )
        .await
        .unwrap();
    fixture
        .threads
        .fail_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            ash_protocol::StableTurnError::model_invocation_failed(),
        )
        .await
        .unwrap();

    let first = fixture
        .coordinator
        .reconcile_terminal_delegation(&spawned.child_thread_id)
        .await
        .unwrap()
        .unwrap();
    let replayed = fixture
        .coordinator
        .reconcile_terminal_delegation(&spawned.child_thread_id)
        .await
        .unwrap()
        .unwrap();

    assert_eq!(first, replayed);
    assert_eq!(first.status, DelegationResultStatus::Failed);
    assert_eq!(first.summary, "Model invocation failed");
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert_eq!(parent.received_delegation_results.len(), 1);
    assert!(parent.items.iter().all(|item| {
        !matches!(item, ThreadItem::AgentMessage { text, .. } if text == &first.summary)
    }));
}

#[tokio::test]
async fn terminal_child_summary_does_not_reuse_an_earlier_turn_answer() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "Earlier review passed".into(),
        )
        .await
        .unwrap();
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    let turn = fixture
        .threads
        .start_turn(
            &spawned.child_thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("continue-review").unwrap(),
                expected_sequence: SequenceExpectation::Exact(child.sequence),
                model: None,
                reasoning_effort: None,
                policy_revision: "policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Check the new changes".into(),
                }],
            },
        )
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn_without_agent_message(&spawned.child_thread_id, &turn.turn_id)
        .await
        .unwrap();
    let result = fixture
        .coordinator
        .reconcile_terminal_delegation(&spawned.child_thread_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result.status, DelegationResultStatus::Completed);
    assert_eq!(result.summary, "Child Agent completed without a summary.");
    assert_eq!(
        fixture
            .coordinator
            .reconcile_terminal_delegation(&spawned.child_thread_id)
            .await
            .unwrap(),
        Some(result),
    );
}

#[tokio::test]
async fn interrupted_children_distinguish_policy_stops_from_cancellation() {
    for policy_stop in [false, true] {
        let fixture = fixture().await;
        let spawned = fixture
            .coordinator
            .spawn(spawn_request(&fixture))
            .await
            .unwrap();
        fixture
            .threads
            .record_agent_message(
                &spawned.child_thread_id,
                &spawned.child_turn_id,
                "Work is still progressing".into(),
            )
            .await
            .unwrap();
        let reason = if policy_stop {
            crate::thread_controller::TurnInterruption::PolicyCircuitBreaker(
                "three actions rejected by automatic review".into(),
            )
        } else {
            crate::thread_controller::TurnInterruption::Cancelled
        };
        fixture
            .threads
            .interrupt_execution(&spawned.child_thread_id, &spawned.child_turn_id, reason)
            .await
            .unwrap();
        let result = fixture
            .coordinator
            .reconcile_terminal_delegation(&spawned.child_thread_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            result.status,
            if policy_stop {
                DelegationResultStatus::PolicyDenied
            } else {
                DelegationResultStatus::Cancelled
            }
        );
        if policy_stop {
            assert!(result.summary.contains("three actions rejected"));
            assert!(result.summary.contains("Inform the user"));
            assert!(result.summary.contains("Do not resume"));
        }
        assert_eq!(
            fixture
                .coordinator
                .reconcile_terminal_delegation(&spawned.child_thread_id)
                .await
                .unwrap()
                .unwrap(),
            result
        );
        let parent = fixture
            .threads
            .read_thread(&fixture.parent_thread_id)
            .await
            .unwrap();
        assert_eq!(parent.received_delegation_results.len(), 1);
        assert_eq!(
            parent
                .received_delegation_results
                .get(&spawned.context_seed.delegation_id),
            Some(&result)
        );
    }
}

#[tokio::test]
async fn structural_agent_budget_rejects_a_second_live_child_without_partial_delegation() {
    let fixture = fixture().await;
    let coordinator = MultiAgentCoordinator::new(
        Arc::clone(&fixture.threads),
        AgentTreeLimits::new(4, 1, 16).unwrap(),
    );
    coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-first"))
        .await
        .unwrap();

    let Err(error) = coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-over-budget"))
        .await
    else {
        panic!("structural Agent budget must reject the second live child")
    };

    assert!(matches!(
        error,
        crate::CoreError::InvalidInput(message)
            if message.contains("maximum live-child count")
    ));
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert!(
        !parent
            .delegations
            .contains_key(&DelegationId::new("delegation-over-budget").unwrap())
    );
}

#[tokio::test]
async fn later_child_turns_cannot_expand_the_spawned_skill_ceiling() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "first turn complete".into(),
        )
        .await
        .unwrap();
    let disallowed = FrozenSkillActivation {
        id: SkillId::new(
            SkillSourceId::new("builtin:skill-source:other").unwrap(),
            SkillName::new("other").unwrap(),
        ),
        content_digest: ContentDigest::sha256(b"other body"),
        catalog_generation: 9,
        reason: SkillActivationReason::Automatic,
    };
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.skill_activation_contributor(Arc::new(FixedSkillActivation(disallowed.clone())));
    fixture
        .threads
        .install_extensions(Arc::new(extensions.build()))
        .unwrap();

    let second = fixture
        .threads
        .start_turn(
            &spawned.child_thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("child-second-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Continue without expanding capabilities".into(),
                }],
            },
        )
        .await
        .unwrap();
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    assert!(child.turns[1].activated_skills.is_empty());
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &second.turn_id,
            "second turn complete".into(),
        )
        .await
        .unwrap();

    let mut explicit = disallowed;
    explicit.reason = SkillActivationReason::Explicit;
    let explicit_ref = SkillRef::pinned(explicit.id.clone(), explicit.content_digest.clone());
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.skill_activation_contributor(Arc::new(FixedSkillActivation(explicit)));
    fixture
        .threads
        .install_extensions(Arc::new(extensions.build()))
        .unwrap();
    let result = fixture
        .threads
        .start_turn(
            &spawned.child_thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("child-third-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Skill {
                    skill: explicit_ref,
                }],
            },
        )
        .await;
    assert!(matches!(
        result,
        Err(crate::CoreError::InvalidInput(message))
            if message.contains("outside its frozen capability ceiling")
    ));
}

#[tokio::test]
async fn cancelling_a_parent_delegation_interrupts_every_live_descendant() {
    let fixture = fixture().await;
    let child = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-child"))
        .await
        .unwrap();
    let grandchild = fixture
        .coordinator
        .spawn(SpawnAgentRequest {
            agent_id: None,
            base_instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
            delegation_id: DelegationId::new("delegation-grandchild").unwrap(),
            session_id: fixture.session_id.clone(),
            parent_thread_id: child.child_thread_id.clone(),
            parent_turn_id: child.child_turn_id.clone(),
            task: DelegatedTask {
                title: "nested".into(),
                instructions: "Check one nested detail".into(),
            },
            role: Some(AgentRoleSnapshot {
                name: "nested".into(),
                instructions: "Return the nested detail.".into(),
                model: None,
                definition: None,
            }),
            inheritance: AgentContextMode::Fresh,
            policy_ceiling: DelegatedPolicyCeiling {
                policy_revision: "policy-v1".into(),
            },
            capability_scope: AgentCapabilityScope {
                tools: Vec::new().into(),
                delegation_tools: Vec::new().into(),
                skills: Vec::new(),
            },
        })
        .await
        .unwrap();

    let result = fixture
        .coordinator
        .cancel_delegation(&fixture.parent_thread_id, &child.delegation_id)
        .await
        .unwrap();
    assert_eq!(result.status, DelegationResultStatus::Cancelled);
    let child_snapshot = fixture
        .threads
        .read_thread(&child.child_thread_id)
        .await
        .unwrap();
    assert!(
        child_snapshot
            .agent_cancellations_received
            .contains(&child.delegation_id)
    );
    assert_eq!(
        child_snapshot.turns[0].status,
        ash_protocol::TurnStatus::Interrupted
    );
    assert_eq!(
        child_snapshot
            .received_delegation_results
            .get(&grandchild.delegation_id)
            .unwrap()
            .status,
        DelegationResultStatus::Cancelled
    );
    let grandchild_snapshot = fixture
        .threads
        .read_thread(&grandchild.child_thread_id)
        .await
        .unwrap();
    assert_eq!(
        grandchild_snapshot.turns[0].status,
        ash_protocol::TurnStatus::Interrupted
    );
}

#[tokio::test]
async fn recovery_finishes_waiting_joins_and_committed_tree_cancellation() {
    let fixture = fixture().await;
    let completed = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-completed"))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(
            &completed.child_thread_id,
            &completed.child_turn_id,
            "done".into(),
        )
        .await
        .unwrap();
    fixture
        .coordinator
        .complete_delegation(CompleteDelegationRequest {
            parent_thread_id: fixture.parent_thread_id.clone(),
            delegation_id: completed.delegation_id.clone(),
            status: DelegationResultStatus::Completed,
            summary: "done".into(),
            artifacts: Vec::new(),
        })
        .await
        .unwrap();
    let join_id = AgentJoinId::new("join-recovery").unwrap();
    fixture
        .threads
        .record_agent_join_requested(
            &fixture.parent_thread_id,
            AgentJoin {
                join_id: join_id.clone(),
                parent_thread_id: fixture.parent_thread_id.clone(),
                policy: AgentJoinPolicy::All,
                delegations: vec![completed.delegation_id],
                status: AgentJoinStatus::Waiting,
                satisfied_by: Vec::new(),
            },
        )
        .await
        .unwrap();
    let cancelled = fixture
        .coordinator
        .spawn(spawn_request_with_id(
            &fixture,
            "delegation-cancel-recovery",
        ))
        .await
        .unwrap();
    fixture
        .threads
        .record_delegation_cancellation_requested(
            &fixture.parent_thread_id,
            cancelled.delegation_id.clone(),
        )
        .await
        .unwrap();

    fixture
        .coordinator
        .recover_session(&fixture.session_id)
        .await
        .unwrap();

    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert_eq!(
        parent.agent_joins.get(&join_id).unwrap().status,
        AgentJoinStatus::Satisfied
    );
    assert_eq!(
        parent
            .received_delegation_results
            .get(&cancelled.delegation_id)
            .unwrap()
            .status,
        DelegationResultStatus::Cancelled
    );
}

#[tokio::test]
async fn recovery_finishes_a_spawn_after_only_the_parent_request_committed() {
    let fixture = fixture().await;
    let request = spawn_request(&fixture);
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let seed = build_context_seed(request, parent.sequence).unwrap();
    fixture
        .threads
        .record_delegation_requested(&fixture.parent_thread_id, seed)
        .await
        .unwrap();

    let recovered = fixture
        .coordinator
        .recover_session(&fixture.session_id)
        .await
        .unwrap();

    assert_eq!(recovered.len(), 1);
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let delegation = parent
        .delegations
        .get(&DelegationId::new("delegation-review").unwrap())
        .unwrap();
    assert_eq!(
        delegation.child_thread_id,
        Some(recovered[0].child_thread_id.clone())
    );
}

#[tokio::test]
async fn messages_and_results_apply_exactly_once_across_threads() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    let delivered = fixture
        .coordinator
        .send_message(message_request(&fixture, &spawned.child_thread_id))
        .await
        .unwrap();
    let replayed = fixture
        .coordinator
        .send_message(message_request(&fixture, &spawned.child_thread_id))
        .await
        .unwrap();
    assert_eq!(delivered.message, replayed.message);

    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    assert_eq!(child.received_agent_messages.len(), 1);
    let ModelInvocationPreparation::Ready(invocation) = fixture
        .threads
        .prepare_model_invocation(
            &spawned.child_thread_id,
            PrepareModelInvocationRequest {
                turn_id: &spawned.child_turn_id,
                harness_context: &HarnessContext::default(),
                additional_instructions: Vec::new(),
                evidence: Vec::new(),
                tools: vec![tool_definition("allowed")].into(),
                budget: ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("provider-managed context should be ready")
    };
    assert!(
        invocation
            .context()
            .instructions()
            .iter()
            .any(|instruction| {
                instruction
                    .body()
                    .contains("Also inspect cancellation handling")
            })
    );

    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "No regressions found".into(),
        )
        .await
        .unwrap();
    let first = fixture
        .coordinator
        .complete_delegation(CompleteDelegationRequest {
            parent_thread_id: fixture.parent_thread_id.clone(),
            delegation_id: spawned.delegation_id.clone(),
            status: DelegationResultStatus::Completed,
            summary: "No regressions found".into(),
            artifacts: Vec::new(),
        })
        .await
        .unwrap();
    let replayed = fixture
        .coordinator
        .complete_delegation(CompleteDelegationRequest {
            parent_thread_id: fixture.parent_thread_id.clone(),
            delegation_id: spawned.delegation_id,
            status: DelegationResultStatus::Completed,
            summary: "No regressions found".into(),
            artifacts: Vec::new(),
        })
        .await
        .unwrap();
    assert_eq!(first, replayed);

    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert_eq!(parent.received_delegation_results.len(), 1);
    assert_eq!(parent.received_agent_messages.len(), 1);
}

#[tokio::test]
async fn completed_child_rejects_new_messages_but_replays_prior_delivery() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    let request = message_request(&fixture, &spawned.child_thread_id);
    let delivered = fixture.coordinator.send_message(request).await.unwrap();
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "done".into(),
        )
        .await
        .unwrap();

    let replayed = fixture
        .coordinator
        .send_message(message_request(&fixture, &spawned.child_thread_id))
        .await
        .unwrap();
    assert_eq!(replayed.message, delivered.message);

    let mut new_message = message_request(&fixture, &spawned.child_thread_id);
    new_message.message_id = AgentMessageId::new("new-after-completion").unwrap();
    assert!(matches!(
        fixture.coordinator.send_message(new_message).await,
        Err(crate::CoreError::InvalidInput(message)) if message.contains("completed Agent delegation")
    ));
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    assert_eq!(child.received_agent_messages.len(), 1);
}

#[tokio::test]
async fn messages_cannot_cross_their_exact_delegation_route() {
    let fixture = fixture().await;
    let first = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-first"))
        .await
        .unwrap();
    let second = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "delegation-second"))
        .await
        .unwrap();

    let result = fixture
        .coordinator
        .send_message(SendAgentMessageRequest {
            message_id: AgentMessageId::new("wrong-delegation-route").unwrap(),
            delegation_id: Some(first.delegation_id),
            sender_thread_id: fixture.parent_thread_id.clone(),
            receiver_thread_id: second.child_thread_id.clone(),
            text: "This must not reach the sibling delegation".into(),
            provenance: AgentMessageProvenance::Agent,
        })
        .await;
    let Err(error) = result else {
        panic!("cross-delegation message must be rejected")
    };

    assert!(matches!(
        error,
        crate::CoreError::InvalidInput(message)
            if message.contains("does not bind the sender and receiver Threads")
    ));
    let second_child = fixture
        .threads
        .read_thread(&second.child_thread_id)
        .await
        .unwrap();
    assert!(second_child.received_agent_messages.is_empty());
}

#[tokio::test]
async fn recovery_reconciles_a_terminal_child_result_once_without_a_join() {
    let fixture = fixture().await;
    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "Recovered result".into(),
        )
        .await
        .unwrap();

    fixture
        .coordinator
        .recover_session(&fixture.session_id)
        .await
        .unwrap();
    fixture
        .coordinator
        .recover_session(&fixture.session_id)
        .await
        .unwrap();

    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    assert_eq!(child.produced_delegation_results.len(), 1);
    assert_eq!(parent.received_delegation_results.len(), 1);
    assert_eq!(
        parent
            .received_delegation_results
            .get(&spawned.delegation_id)
            .unwrap()
            .summary,
        "Recovered result"
    );
}

#[tokio::test]
async fn reducers_reject_corrupted_seed_and_result_digests() {
    let fixture = fixture().await;
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let mut seed = build_context_seed(spawn_request(&fixture), parent.sequence).unwrap();
    seed.digest =
        ash_protocol::ContextSeedDigest::new(format!("sha256:{}", "0".repeat(64))).unwrap();
    assert!(
        fixture
            .threads
            .record_delegation_requested(&fixture.parent_thread_id, seed)
            .await
            .is_err()
    );

    let spawned = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(
            &spawned.child_thread_id,
            &spawned.child_turn_id,
            "done".into(),
        )
        .await
        .unwrap();
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    let corrupted = DelegationResult {
        delegation_id: spawned.delegation_id,
        child_thread_id: spawned.child_thread_id.clone(),
        status: DelegationResultStatus::Completed,
        summary: "done".into(),
        artifacts: Vec::new(),
        source_range: ThreadSequenceRange {
            start_sequence: 1,
            end_sequence: child.sequence,
        },
        digest: DelegationResultDigest::new(format!("sha256:{}", "0".repeat(64))).unwrap(),
    };
    assert!(
        fixture
            .threads
            .record_delegation_result_produced(&spawned.child_thread_id, corrupted)
            .await
            .is_err()
    );
}

async fn fixture() -> Fixture {
    fixture_with_tool_mode(ash_protocol::ToolMode::Direct).await
}

async fn fixture_with_tool_mode(tool_mode: ash_protocol::ToolMode) -> Fixture {
    fixture_with_agent(tool_mode, None).await
}

async fn fixture_with_agent(
    tool_mode: ash_protocol::ToolMode,
    agent: Option<ash_protocol::AgentConfiguration>,
) -> Fixture {
    fixture_with_profile(tool_mode, agent, None).await
}

async fn fixture_with_profile(
    tool_mode: ash_protocol::ToolMode,
    agent: Option<ash_protocol::AgentConfiguration>,
    tool_profile: Option<ash_protocol::ToolProfileSnapshot>,
) -> Fixture {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let parent = threads
        .start_thread(
            &crate::NoThreadWorktreeBinder,
            StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent,
                command_id: CommandId::new("create-parent").unwrap(),
                title: "parent".into(),
            },
        )
        .await
        .unwrap();
    let turn = threads
        .start_turn(
            &parent.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-parent").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode,
                tool_profile,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Delegate a review".into(),
                }],
            },
        )
        .await
        .unwrap();
    Fixture {
        store,
        coordinator: MultiAgentCoordinator::new(Arc::clone(&threads), AgentTreeLimits::default()),
        threads,
        session_id: parent.session_id,
        parent_thread_id: parent.thread_id,
        parent_turn_id: turn.turn_id,
    }
}

fn spawn_request(fixture: &Fixture) -> SpawnAgentRequest {
    spawn_request_with_id(fixture, "delegation-review")
}

fn spawn_request_with_id(fixture: &Fixture, delegation_id: &str) -> SpawnAgentRequest {
    SpawnAgentRequest {
        agent_id: None,
        base_instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
        delegation_id: DelegationId::new(delegation_id).unwrap(),
        session_id: fixture.session_id.clone(),
        parent_thread_id: fixture.parent_thread_id.clone(),
        parent_turn_id: fixture.parent_turn_id.clone(),
        task: DelegatedTask {
            title: "reviewer".into(),
            instructions: "Review the change".into(),
        },
        role: Some(AgentRoleSnapshot {
            name: "reviewer".into(),
            instructions: "Review code and report concrete findings.".into(),
            model: None,
            definition: None,
        }),
        inheritance: AgentContextMode::Fresh,
        policy_ceiling: DelegatedPolicyCeiling {
            policy_revision: "policy-v1".into(),
        },
        capability_scope: AgentCapabilityScope {
            tools: vec![ToolName::new("allowed").unwrap()],
            delegation_tools: vec![ToolName::new("delegated").unwrap()],
            skills: vec![test_activation()],
        },
    }
}

fn tool_definition(name: &str) -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(name).unwrap(),
        description: name.into(),
        parameters: serde_json::json!({"type": "object"}),
        strict: true,
    }
}

fn test_activation() -> FrozenSkillActivation {
    FrozenSkillActivation {
        id: SkillId::new(
            SkillSourceId::new("user:skill-source:test").unwrap(),
            SkillName::new("review").unwrap(),
        ),
        content_digest: ContentDigest::sha256(b"review body"),
        catalog_generation: 7,
        reason: SkillActivationReason::Automatic,
    }
}

fn message_request(fixture: &Fixture, child_thread_id: &ThreadId) -> SendAgentMessageRequest {
    SendAgentMessageRequest {
        message_id: AgentMessageId::new("steer-review").unwrap(),
        delegation_id: Some(DelegationId::new("delegation-review").unwrap()),
        sender_thread_id: fixture.parent_thread_id.clone(),
        receiver_thread_id: child_thread_id.clone(),
        text: "Also inspect cancellation handling".into(),
        provenance: AgentMessageProvenance::Agent,
    }
}

#[tokio::test]
async fn root_role_and_default_worker_share_rules_without_inheriting_responsibilities() {
    for tool_mode in [
        ash_protocol::ToolMode::Direct,
        ash_protocol::ToolMode::CodeModeOnly,
    ] {
        let fixture = fixture_with_agent(
            tool_mode,
            Some(ash_protocol::AgentConfiguration {
                role: Some(AgentRoleSnapshot {
                    name: "coordinator".into(),
                    instructions:
                        "PARENT_ROLE_ONLY_MARKER: coordinate work without implementing it.".into(),
                    model: None,
                    definition: None,
                }),
                capability_scope: AgentCapabilityScope {
                    tools: vec![ToolName::new("allowed").unwrap()],
                    delegation_tools: vec![
                        ToolName::new("allowed").unwrap(),
                        ToolName::new("delegated").unwrap(),
                    ],
                    skills: vec![test_activation()],
                },
                base_instructions: Some(ash_prompts::AGENT_INSTRUCTIONS.freeze()),
            }),
        )
        .await;
        let mut forbidden = spawn_request_with_id(&fixture, "too-broad");
        forbidden
            .capability_scope
            .tools
            .push(ToolName::new("blocked").unwrap());
        assert!(fixture.coordinator.spawn(forbidden).await.is_err());
        assert!(
            fixture
                .threads
                .read_thread(&fixture.parent_thread_id)
                .await
                .unwrap()
                .delegations
                .is_empty()
        );
        let mut request = spawn_request(&fixture);
        request.role = None;
        request.inheritance = AgentContextMode::ForkedPrefix {
            selection: ForkedAgentContext::Full,
        };
        let spawned = fixture.coordinator.spawn(request).await.unwrap();
        let child = fixture
            .threads
            .read_thread(&spawned.child_thread_id)
            .await
            .unwrap();
        assert!(child.agent_configuration().unwrap().role.is_none());
        for (thread_id, turn_id, expects_parent_role) in [
            (&fixture.parent_thread_id, &fixture.parent_turn_id, true),
            (&spawned.child_thread_id, &spawned.child_turn_id, false),
        ] {
            let ModelInvocationPreparation::Ready(invocation) = fixture
                .threads
                .prepare_model_invocation(
                    thread_id,
                    PrepareModelInvocationRequest {
                        turn_id,
                        harness_context: &HarnessContext::default(),
                        additional_instructions: Vec::new(),
                        evidence: Vec::new(),
                        tools: ["allowed", "blocked", "exec", "wait"]
                            .into_iter()
                            .map(tool_definition)
                            .collect::<Vec<_>>()
                            .into(),
                        budget: ContextBudget::provider_managed(),
                    },
                )
                .await
                .unwrap()
            else {
                panic!("fixture context should fit")
            };
            let body = invocation
                .context()
                .instructions()
                .iter()
                .map(|fragment| fragment.body())
                .collect::<Vec<_>>()
                .join("\n");
            assert!(body.contains(ash_prompts::AGENT_INSTRUCTIONS.body().trim()));
            assert!(body.contains("## Tool permissions"));
            assert!(body.contains("Approval mode is `manual`"));
            assert_eq!(
                body.contains("PARENT_ROLE_ONLY_MARKER"),
                expects_parent_role
            );
            let tools = invocation
                .context()
                .tools()
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>();
            assert!(!tools.contains(&"blocked"));
            assert_eq!(tools.contains(&"exec"), tool_mode.requires_code_mode());
        }
    }
}

#[tokio::test]
async fn completed_children_release_live_capacity_and_recorded_delegations_keep_their_configuration()
 {
    let mut fixture = fixture().await;
    fixture.coordinator = MultiAgentCoordinator::new(
        fixture.threads.clone(),
        AgentTreeLimits::new(4, 1, 4).unwrap(),
    );
    let first = fixture
        .coordinator
        .spawn(spawn_request_with_id(&fixture, "first-completed"))
        .await
        .unwrap();
    fixture
        .threads
        .complete_turn(&first.child_thread_id, &first.child_turn_id, "done".into())
        .await
        .unwrap();
    let before = fixture
        .threads
        .read_thread(&first.child_thread_id)
        .await
        .unwrap();
    let resumed = fixture
        .coordinator
        .resume_delegation(&fixture.parent_thread_id, &first.delegation_id)
        .await
        .unwrap();
    assert_eq!(resumed.context_seed, first.context_seed);
    assert_eq!(
        fixture
            .threads
            .read_thread(&first.child_thread_id)
            .await
            .unwrap(),
        before
    );
    assert!(
        fixture
            .coordinator
            .spawn(spawn_request_with_id(&fixture, "second-live"))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn concurrent_spawns_reserve_capacity_once_per_session() {
    let fixture = fixture().await;
    let barrier = std::sync::Barrier::new(8);
    let succeeded = std::thread::scope(|scope| {
        let handles = (0..8)
            .map(|index| {
                let fixture = &fixture;
                let barrier = &barrier;
                scope.spawn(move || {
                    let coordinator = MultiAgentCoordinator::new(
                        fixture.threads.clone(),
                        AgentTreeLimits::new(4, 2, 8).unwrap(),
                    );
                    barrier.wait();
                    ash_async_utils::block_on(
                        coordinator
                            .spawn(spawn_request_with_id(fixture, &format!("parallel-{index}"))),
                    )
                    .is_ok()
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .map(|handle| usize::from(handle.join().unwrap()))
            .sum::<usize>()
    });
    assert_eq!(succeeded, 2);
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.parent_thread_id)
            .await
            .unwrap()
            .delegations
            .len(),
        2
    );
}

#[tokio::test]
async fn full_context_uses_original_history_and_appends_delegation_after_the_prefix() {
    let fixture = fixture().await;
    let parent = fixture
        .threads
        .read_thread(&fixture.parent_thread_id)
        .await
        .unwrap();
    let mut request = spawn_request(&fixture);
    request.inheritance = AgentContextMode::ForkedPrefix {
        selection: ForkedAgentContext::Full,
    };
    let spawned = fixture.coordinator.spawn(request).await.unwrap();
    assert!(spawned.context_seed.materialized_context.is_empty());
    let child = fixture
        .threads
        .read_thread(&spawned.child_thread_id)
        .await
        .unwrap();
    assert_eq!(&child.items[..parent.items.len()], parent.items.as_slice());
    let prefix = child.history_sources.get(&parent.thread_id).unwrap();
    assert_eq!(prefix.source_sequence, parent.sequence);
    let ModelInvocationPreparation::Ready(invocation) = fixture
        .threads
        .prepare_model_invocation(
            &child.thread_id,
            PrepareModelInvocationRequest {
                turn_id: &spawned.child_turn_id,
                harness_context: &HarnessContext::default(),
                additional_instructions: vec![],
                evidence: vec![],
                tools: vec![tool_definition("allowed")].into(),
                budget: ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("context must fit");
    };
    let request = crate::context::ContextAssembler::assemble(invocation.context()).unwrap();
    let boundary = request.prompt_cache_prefix_end.unwrap() as usize;
    let prefix = serde_json::to_string(&request.input[..=boundary]).unwrap();
    let suffix = serde_json::to_string(&request.input[boundary + 1..]).unwrap();
    assert!(prefix.contains("Delegate a review"));
    assert!(!prefix.contains("This is delegated work"));
    assert!(suffix.contains("This is delegated work"));
}

#[tokio::test]
async fn positive_tool_scope_constrains_direct_child_creation_and_further_delegation() {
    let name = |name: &str| ToolName::new(name).unwrap();
    for (allowed, disabled, permits_spawn) in [
        (vec![name("allowed"), name("delegated")], vec![], true),
        (vec![name("allowed")], vec![], false),
        (vec![], vec![], false),
        (
            vec![name("allowed"), name("delegated")],
            vec![name("delegated")],
            false,
        ),
    ] {
        let mut profile = crate::tool_profile::snapshot_tool_profile(&[
            tool_definition("allowed"),
            tool_definition("delegated"),
            tool_definition("blocked"),
        ])
        .unwrap();
        profile.allowed_tools = Some(allowed);
        profile.disabled_tools = disabled;
        let fixture =
            fixture_with_profile(ash_protocol::ToolMode::Direct, None, Some(profile)).await;
        let mut forbidden = spawn_request_with_id(&fixture, "outside-own-scope");
        forbidden.capability_scope.tools = vec![name("blocked")];
        assert!(fixture.coordinator.spawn(forbidden).await.is_err());
        let mut forbidden = spawn_request_with_id(&fixture, "outside-delegation-scope");
        forbidden.capability_scope.delegation_tools = vec![name("blocked")];
        assert!(fixture.coordinator.spawn(forbidden).await.is_err());
        let parent = fixture
            .threads
            .read_thread(&fixture.parent_thread_id)
            .await
            .unwrap();
        assert!(parent.delegations.is_empty());
        assert_eq!(
            fixture
                .coordinator
                .spawn(spawn_request(&fixture))
                .await
                .is_ok(),
            permits_spawn
        );
    }
}

#[tokio::test]
async fn message_delivery_metadata_survives_compaction_and_replay_without_another_delivery() {
    let fixture = fixture().await;
    let child = fixture
        .coordinator
        .spawn(spawn_request(&fixture))
        .await
        .unwrap();
    let delivered = fixture
        .coordinator
        .send_message(message_request(&fixture, &child.child_thread_id))
        .await
        .unwrap();
    let before = fixture
        .threads
        .read_thread(&child.child_thread_id)
        .await
        .unwrap();
    fixture
        .threads
        .commit_context_checkpoint(
            &child.child_thread_id,
            crate::thread_controller::CommitContextCheckpointRequest {
                source_thread_sequence: before.sequence,
                covered: ash_protocol::ContextSourceRange {
                    start_sequence: 1,
                    end_sequence: before.sequence,
                },
                referenced_items: before
                    .items
                    .iter()
                    .map(|item| item.item_id().clone())
                    .collect(),
                summary: "Retain the parent's cancellation review request.".into(),
                schema_revision: "context-checkpoint-v1".into(),
                prompt_revision: "compaction-v2".into(),
                context_policy_revision: "context-policy-v1".into(),
                generator_model: None,
            },
        )
        .await
        .unwrap();
    let events = fixture.store.events();
    let received = events.iter().find(|event| matches!(&event.event, ash_protocol::ThreadEvent::AgentMessageReceived { message, .. } if message.message_id == delivered.message.message_id)).unwrap().clone();
    let restored = ThreadController::with_store(fixture.store.clone());
    let state = restored.read_thread(&child.child_thread_id).await.unwrap();
    assert_eq!(
        state.received_agent_messages,
        before.received_agent_messages
    );
    assert_eq!(state.context_checkpoints.len(), 1);
    restored
        .record_agent_message_received(&child.child_thread_id, delivered.message)
        .await
        .unwrap();
    let after = fixture.store.events();
    assert_eq!(after.len(), events.len());
    assert!(
        after.contains(&received),
        "the original message identity, timestamp and provenance must survive"
    );
}
