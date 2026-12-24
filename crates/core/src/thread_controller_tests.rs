use super::*;
use crate::thread_controller::CommitContextCheckpointRequest;
use crate::thread_controller::RecordToolExecutionStart;
use crate::thread_controller::live_interaction;
use ash_async_utils::CancellationSource;
use ash_history::StoredEvent;
use ash_protocol::ActionApprovalCapability;
use ash_protocol::ActionApprovalCapabilityKind;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::ActionApprovalRequest;
use ash_protocol::ActionApprovalResponse;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::CommandId;
use ash_protocol::ContextSourceRange;
use ash_protocol::InteractionDeadline;
use ash_protocol::ModelBillingScope;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ModelResponseBilling;
use ash_protocol::ModelUsage;
use ash_protocol::PlanStep;
use ash_protocol::PlanStepStatus;
use ash_protocol::PlanUpdate;
use ash_protocol::ProviderId;
use ash_protocol::RequestId;
use ash_protocol::RequestUserInput;
use ash_protocol::RequestUserInputResponse;
use ash_protocol::SessionId;
use ash_protocol::StableTurnError;
use ash_protocol::StableTurnErrorCode;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadGoalStatus;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::TurnId;
use ash_protocol::UserInput;
use ash_protocol::UserInputQuestion;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

struct OneShotActivation {
    calls: Arc<AtomicU64>,
}

impl ash_extension_api::SkillActivationContributor for OneShotActivation {
    fn contribute(
        &self,
        _: ash_extension_api::SkillActivationContext<'_>,
    ) -> Result<Vec<ash_protocol::FrozenSkillActivation>, ash_extension_api::ExtensionError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        Ok(Vec::new())
    }
}

struct AutomaticActivation {
    calls: Arc<AtomicU64>,
}

impl ash_extension_api::SkillActivationContributor for AutomaticActivation {
    fn contribute(
        &self,
        _: ash_extension_api::SkillActivationContext<'_>,
    ) -> Result<Vec<ash_protocol::FrozenSkillActivation>, ash_extension_api::ExtensionError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        Ok(vec![automatic_test_activation()])
    }
}

static NEXT_THREAD: AtomicU64 = AtomicU64::new(1);

fn start_request(key: &str) -> StartTurnRequest {
    StartTurnRequest {
        context_policy: Default::default(),
        advisor: None,
        kind: ash_protocol::TurnKind::Coding,
        instructions: crate::test_turn_instructions(),
        command_id: CommandId::new(key).expect("test ID is non-empty"),
        expected_sequence: SequenceExpectation::Any,
        model: None,
        reasoning_effort: None,
        policy_revision: "test-policy-v1".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        tool_mode: ash_protocol::ToolMode::Direct,
        tool_profile: None,
        activated_skills: Vec::new(),
        input: vec![UserInput::Text {
            text: "hello".into(),
        }],
    }
}

fn automatic_test_activation() -> ash_protocol::FrozenSkillActivation {
    ash_protocol::FrozenSkillActivation {
        id: ash_protocol::SkillId::new(
            ash_protocol::SkillSourceId::new("builtin:skill-source:test").unwrap(),
            ash_protocol::SkillName::new("review").unwrap(),
        ),
        content_digest: ash_protocol::ContentDigest::sha256(b"review body"),
        catalog_generation: 7,
        reason: ash_protocol::SkillActivationReason::Automatic,
    }
}

pub(super) fn create_thread(controller: &ThreadController, title: &str) -> ThreadId {
    let thread_id = ThreadId::new(format!(
        "thread_{}",
        NEXT_THREAD.fetch_add(1, Ordering::Relaxed)
    ))
    .expect("test ID is non-empty");
    controller
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session_1").expect("test ID is non-empty"),
            thread_id: thread_id.clone(),
            title: title.into(),
        })
        .unwrap();
    thread_id
}

fn root_request(command_id: &CommandId) -> StartThreadRequest {
    StartThreadRequest {
        command_id: command_id.clone(),
        access: ash_protocol::SessionAccess::Workspace,
        title: "Root".into(),
        agent_id: None,
        agent: None,
        execution_target: None,
        branch_name: None,
        worktree_start: None,
    }
}

#[test]
fn root_thread_uuid_survives_deferred_creation_and_replay() {
    let store = Arc::new(InMemoryThreadStore::default());
    let command = CommandId::new("desktop-session-11111111-2222-4333-8444-555555555555").unwrap();
    let threads = ThreadController::with_store(store.clone());
    let root = threads
        .prepare_session_thread(&NoThreadWorktreeBinder, root_request(&command))
        .unwrap();
    // This mapping is durable even when the caller only has the creation command.
    assert_eq!(
        root.thread_id.as_str(),
        "4b9a955e-8b9d-87d6-bd0e-63bd261240d4"
    );
    assert_eq!(root.session_id.as_str(), root.thread_id.as_str());
    assert!(root.catalog_hidden);
    drop(threads);

    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.read_started_thread(&command).unwrap().unwrap(),
        root
    );
    let replay = reopened
        .start_thread(&NoThreadWorktreeBinder, root_request(&command))
        .unwrap();
    assert_eq!(replay, root);
    let mut conflict = root_request(&command);
    conflict.title = "Other".into();
    assert!(matches!(
        reopened.start_thread(&NoThreadWorktreeBinder, conflict),
        Err(CoreError::CommandConflict)
    ));
}

#[test]
fn root_thread_replay_preserves_legacy_ids() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let command = CommandId::new("desktop-session-11111111-2222-4333-8444-555555555555").unwrap();
    let legacy = format!("thread:{command}");
    let root = threads
        .create_thread(CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new(format!("agent:{legacy}")).unwrap(),
            session_id: SessionId::new(&legacy).unwrap(),
            thread_id: ThreadId::new(&legacy).unwrap(),
            origin: Default::default(),
            agent: None,
            title: "Root".into(),
            execution_target: None,
        })
        .unwrap();
    assert_eq!(
        threads.read_started_thread(&command).unwrap().unwrap(),
        root
    );
    assert_eq!(
        threads
            .start_thread(&NoThreadWorktreeBinder, root_request(&command))
            .unwrap(),
        root
    );
}

#[test]
fn automation_root_keeps_its_source() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let command = CommandId::new(format!("automation-session-sha256-{}", "a".repeat(64))).unwrap();
    let root = threads
        .start_thread(&NoThreadWorktreeBinder, root_request(&command))
        .unwrap();
    assert_eq!(
        ash_protocol::SessionSource::from_session_id(&root.session_id),
        Some(ash_protocol::SessionSource::Automation)
    );
}

#[test]
fn session_execution_target_survives_catalog_reload() {
    let store = Arc::new(InMemoryThreadStore::default());
    let target = ash_protocol::SessionExecutionTarget::Local {
        root: std::path::PathBuf::from("/workspace/project"),
    };
    let session_id = SessionId::new("workspace-session").unwrap();
    let threads = ThreadController::with_store(store.clone());
    threads
        .create_thread(CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("workspace-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: ThreadId::new(session_id.as_str()).unwrap(),
            title: "Workspace session".into(),
            execution_target: Some(target.clone()),
        })
        .unwrap();
    drop(threads);

    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened
            .read_session_catalog(&session_id)
            .unwrap()
            .unwrap()
            .execution_target,
        Some(target)
    );
}

#[test]
fn restoring_a_session_replays_durably_without_reopening_children() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let session_id = SessionId::new("restore-session").unwrap();
    let root = ThreadId::new(session_id.as_str()).unwrap();
    let child = ThreadId::new("restore-child").unwrap();
    for id in [&root, &child] {
        threads
            .create_thread(CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: session_id.clone(),
                thread_id: id.clone(),
                title: id.to_string(),
            })
            .unwrap();
    }
    threads
        .start_turn(&root, start_request("before-archive"))
        .unwrap();
    threads
        .archive_session_threads(
            &session_id,
            &CommandId::new("archive").unwrap(),
            ash_protocol::ThreadArchiveReason::Completed,
        )
        .unwrap();
    let before = threads.read_thread(&root).unwrap();
    let restored = threads.restore_session(&session_id).unwrap();
    assert_eq!(restored.status, ash_protocol::ThreadStatus::Active);
    assert_eq!(restored.turns, before.turns);
    assert_eq!(restored.archived_at_unix_ms, None);
    assert_eq!(restored.archive_reason, None);
    assert_eq!(
        threads.restore_session(&session_id).unwrap().sequence,
        restored.sequence
    );
    drop(threads);
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.read_thread(&root).unwrap().status,
        ash_protocol::ThreadStatus::Active
    );
    assert_eq!(
        reopened.read_thread(&child).unwrap().status,
        ash_protocol::ThreadStatus::Archived
    );
    assert!(
        reopened
            .start_turn(&root, start_request("after-restore"))
            .is_ok()
    );
}

#[test]
fn deleting_a_session_forgets_loaded_threads_and_keeps_other_sessions() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store);
    let deleted_session = SessionId::new("session_1").unwrap();
    let first = create_thread(&threads, "First");
    let second = create_thread(&threads, "Second");
    let kept_session = SessionId::new("session_2").unwrap();
    let kept = ThreadId::new("thread_kept").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: kept_session.clone(),
            thread_id: kept.clone(),
            title: "Kept".into(),
        })
        .unwrap();
    threads.read_thread(&first).unwrap();
    threads
        .archive_session_threads(
            &deleted_session,
            &CommandId::new("archive-before-delete").unwrap(),
            ash_protocol::ThreadArchiveReason::Stopped,
        )
        .unwrap();

    let mut expected = vec![first.clone(), second.clone()];
    expected.sort();
    assert_eq!(
        threads.delete_session_threads(&deleted_session).unwrap(),
        expected
    );

    assert!(matches!(
        threads.read_thread(&first),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        threads.read_thread(&second),
        Err(CoreError::NotFound(_))
    ));
    assert_eq!(threads.read_thread(&kept).unwrap().session_id, kept_session);
    assert!(
        threads
            .list_loaded_threads()
            .unwrap()
            .iter()
            .all(|thread| thread.session_id != deleted_session)
    );
}

fn start_turn(threads: &ThreadController, thread: &ThreadId, key: &str) -> TurnId {
    threads
        .start_turn(thread, start_request(key))
        .unwrap()
        .turn_id
}

fn user_input_interaction() -> AgentRequest {
    AgentRequest::UserInput {
        request: RequestUserInput {
            plan_review: None,
            questions: vec![UserInputQuestion {
                required: true,
                id: "answer".into(),
                header: "Answer".into(),
                question: "Continue?".into(),
                options: Vec::new(),
                allow_free_form: true,
                validation: None,
            }],
        },
    }
}

fn user_input_response() -> AgentResponse {
    AgentResponse::UserInput {
        response: RequestUserInputResponse {
            answers: BTreeMap::new(),
        },
    }
}

fn approval_interaction() -> AgentRequest {
    AgentRequest::Approval {
        request: ActionApprovalRequest {
            action_digest: "a".repeat(64),
            policy_revision: "policy-1".into(),
            capabilities: vec![ActionApprovalCapability {
                kind: ActionApprovalCapabilityKind::Network,
                scope: "api.example.com".into(),
            }],
            reason: "network requires unsandboxed execution".into(),
            command: None,
            allowed_decisions: vec![
                ash_protocol::ActionApprovalDecision::ApproveOnce,
                ash_protocol::ActionApprovalDecision::Decline,
            ],
            risk_assessment: None,
            session_command_prefix: None,
            sandbox_denial: None,
        },
    }
}

fn approval_response(decision: ActionApprovalDecision) -> AgentResponse {
    AgentResponse::Approval {
        response: ActionApprovalResponse { decision },
    }
}

#[test]
fn completion_is_durable_before_snapshot_exposes_it() {
    let journal = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(journal.clone());
    let thread = create_thread(&threads, "test");
    let turn = start_turn(&threads, &thread, "completion");
    threads
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(snapshot.turns[0].turn_id, turn);
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
    assert_eq!(
        journal.events().last().unwrap().event.kind(),
        "turn.completed"
    );
}

#[test]
fn thread_catalog_marks_only_unfinished_work_for_startup_recovery() {
    let journal = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(journal);
    let thread = create_thread(&threads, "catalog");
    assert!(
        !threads
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );

    let turn = start_turn(&threads, &thread, "catalog-turn");
    assert!(
        threads
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );

    threads
        .complete_turn(&thread, &turn, "done".into())
        .unwrap();
    assert!(
        !threads
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );
}

#[test]
fn catalog_activity_tracks_turns_and_survives_organization_and_reload() {
    let journal = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(journal.clone());
    let id = create_thread(&threads, "activity");
    let created = threads.read_thread(&id).unwrap().created_at_unix_ms;
    assert_eq!(
        threads
            .thread_catalog_record(&id)
            .unwrap()
            .thread
            .last_activity_at_unix_ms,
        Some(created)
    );
    let turn = start_turn(&threads, &id, "activity-turn");
    threads.complete_turn(&id, &turn, "done".into()).unwrap();
    let last_turn = threads
        .read_thread(&id)
        .unwrap()
        .turns
        .last()
        .unwrap()
        .status_changed_at_unix_ms;
    let activity = Some(last_turn.max(created));
    threads
        .rename_thread(
            &id,
            CommandId::new("activity-rename").unwrap(),
            "Renamed".into(),
            ash_protocol::ThreadTitleSource::Manual,
        )
        .unwrap();
    threads.archive_thread(&id).unwrap();
    assert_eq!(
        threads
            .thread_catalog_record(&id)
            .unwrap()
            .thread
            .last_activity_at_unix_ms,
        activity
    );
    drop(threads);
    let reopened = ThreadController::with_store(journal);
    assert_eq!(
        reopened.list_thread_catalog().unwrap()[0]
            .thread
            .last_activity_at_unix_ms,
        activity
    );
}

#[test]
fn failure_is_durable_before_snapshot_exposes_it() {
    let journal = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(journal.clone());
    let thread = create_thread(&threads, "test");
    let turn = start_turn(&threads, &thread, "failure");
    threads
        .fail_turn(&thread, &turn, StableTurnError::model_invocation_failed())
        .unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Failed);
    assert_eq!(
        snapshot.turns[0].failure.as_ref().unwrap().code,
        StableTurnErrorCode::ModelInvocationFailed
    );
}

#[test]
fn tool_goal_creation_uses_the_invoking_turn_effort_and_does_not_count_rejections() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let meter = Arc::clone(&recorded);
    threads.bind_goal_creation_observer(move |effort| meter.lock().unwrap().push(effort));
    let thread = create_thread(&threads, "goal effort");
    let turn = threads
        .start_turn(
            &thread,
            StartTurnRequest {
                reasoning_effort: Some(ash_protocol::ReasoningEffort::High),
                ..start_request("create-goal-with-high")
            },
        )
        .unwrap()
        .turn_id;
    let snapshot = threads.read_thread(&thread).unwrap();
    let facts = crate::ToolExecutionFacts::for_turn(&snapshot, &turn, []).unwrap();
    let identity = facts.execution_identity().unwrap();
    threads
        .create_goal_from_tool(identity, "finish the implementation".into(), None)
        .unwrap();
    assert!(
        threads
            .create_goal_from_tool(identity, "a duplicate objective".into(), None)
            .is_err()
    );
    assert_eq!(
        *recorded.lock().unwrap(),
        vec![Some(ash_protocol::ReasoningEffort::High)]
    );
}

#[test]
fn thread_goal_lifecycle_is_durable_and_unfinished_goals_cannot_be_replaced() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "goal lifecycle");

    let created = threads
        .create_goal(&thread, "finish the implementation".into(), Some(100))
        .unwrap();
    assert_eq!(created.status, ThreadGoalStatus::Active);
    assert_eq!(created.tokens_used, 0);
    assert_eq!(threads.get_goal(&thread).unwrap(), Some(created.clone()));
    assert!(
        threads
            .create_goal(&thread, "a duplicate objective".into(), None)
            .is_err()
    );

    let paused = threads
        .set_goal(
            &thread,
            SetGoalRequest {
                objective: Some("finish the implementation carefully".into()),
                status: Some(ThreadGoalStatus::Paused),
                token_budget: Some(Some(200)),
            },
        )
        .unwrap()
        .goal;
    assert_eq!(paused.goal_id, created.goal_id);
    assert_eq!(paused.status, ThreadGoalStatus::Paused);
    assert!(
        threads
            .create_goal(&thread, "still a duplicate".into(), None)
            .is_err()
    );

    let completed = threads
        .set_goal(
            &thread,
            SetGoalRequest {
                status: Some(ThreadGoalStatus::Complete),
                ..SetGoalRequest::default()
            },
        )
        .unwrap()
        .goal;
    assert_eq!(completed.status, ThreadGoalStatus::Complete);
    let replacement = threads
        .create_goal(&thread, "start the next objective".into(), Some(50))
        .unwrap();
    assert_ne!(replacement.goal_id, completed.goal_id);
    assert!(threads.clear_goal(&thread).unwrap());
    assert!(!threads.clear_goal(&thread).unwrap());

    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(recovered.goal, None);
}

#[test]
fn thread_goal_usage_accumulates_across_turns_without_inventing_missing_input() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "goal usage");
    threads
        .create_goal(&thread, "finish the implementation".into(), Some(15))
        .unwrap();

    let first_turn = start_turn(&threads, &thread, "goal-usage-first");
    threads
        .record_model_usage(
            &thread,
            &first_turn,
            Some(ModelUsage {
                input_tokens: Some(10),
                cached_input_tokens: Some(2),
                cache_write_input_tokens: Some(0),
                output_tokens: Some(3),
                reasoning_tokens: None,
            }),
        )
        .unwrap();
    threads
        .complete_turn(&thread, &first_turn, "first answer".into())
        .unwrap();

    let second_turn = start_turn(&threads, &thread, "goal-usage-second");
    threads
        .record_model_usage(
            &thread,
            &second_turn,
            Some(ModelUsage {
                input_tokens: Some(4),
                cached_input_tokens: Some(0),
                cache_write_input_tokens: Some(0),
                output_tokens: Some(0),
                reasoning_tokens: None,
            }),
        )
        .unwrap();
    assert_eq!(threads.get_goal(&thread).unwrap().unwrap().tokens_used, 15);
    threads
        .record_model_usage(
            &thread,
            &second_turn,
            Some(ModelUsage {
                input_tokens: Some(1),
                cached_input_tokens: Some(0),
                cache_write_input_tokens: Some(0),
                output_tokens: Some(2),
                reasoning_tokens: None,
            }),
        )
        .unwrap();
    threads
        .complete_turn(&thread, &second_turn, "second answer".into())
        .unwrap();

    let third_turn = start_turn(&threads, &thread, "goal-usage-third");
    threads
        .record_model_usage(
            &thread,
            &third_turn,
            Some(ModelUsage {
                input_tokens: Some(100),
                cached_input_tokens: None,
                cache_write_input_tokens: None,
                output_tokens: Some(100),
                reasoning_tokens: None,
            }),
        )
        .unwrap();

    let goal = threads.get_goal(&thread).unwrap().unwrap();
    assert_eq!(goal.tokens_used, 18);
    assert_eq!(goal.status, ThreadGoalStatus::BudgetLimited);
    assert_eq!(goal.remaining_tokens(), Some(0));

    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(recovered.goal, Some(goal));
}

#[test]
fn completed_fast_response_records_the_reported_price() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "fast accounting");
    let requested_model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-5.6").unwrap(),
    );
    let mut request = start_request("fast-accounting");
    request.model = Some(requested_model.clone());
    let turn = threads.start_turn(&thread, request).unwrap().turn_id;

    threads
        .record_model_invocation(
            &thread,
            &turn,
            Some(&requested_model),
            Some(&ModelResponseBilling {
                resolved_model: Some(ModelId::new("gpt-5.6-sol").unwrap()),
                applied_service_tier: Some("priority".into()),
            }),
            ModelBillingScope::PublicApi,
            Some(ModelUsage {
                input_tokens: Some(1_100),
                cached_input_tokens: Some(100),
                cache_write_input_tokens: Some(0),
                output_tokens: Some(50),
                reasoning_tokens: None,
            }),
            None,
            None,
            1_788_480_000_000,
            1_788_480_000_100,
            None,
        )
        .unwrap();

    let events = store.events();
    let ash_protocol::ThreadEvent::ModelInvocationRecorded { record, .. } =
        &events.last().unwrap().event
    else {
        panic!("expected a model invocation fact");
    };
    let ash_protocol::ModelReferenceCostRecord::Complete { cost } = &record.reference_cost else {
        panic!("expected a complete reference cost");
    };
    assert_eq!(
        record.resolved_model.as_ref().unwrap().as_str(),
        "gpt-5.6-sol"
    );
    assert_eq!(cost.amount.pico_units, "10080000000");
    assert_eq!(
        threads.read_thread(&thread).unwrap().reference_cost,
        ash_protocol::ModelReferenceCostSummary {
            known_amounts: vec![ash_protocol::ModelMoneyAmount {
                currency: "USD".into(),
                pico_units: "10080000000".into(),
            }],
            complete: true,
        }
    );
}

#[test]
fn thread_goal_turn_failures_stop_the_goal_with_their_stable_category() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "goal failure");
    threads
        .create_goal(&thread, "finish the implementation".into(), None)
        .unwrap();

    let blocked_turn = start_turn(&threads, &thread, "goal-blocked");
    threads
        .fail_turn(
            &thread,
            &blocked_turn,
            StableTurnError::model_invocation_failed(),
        )
        .unwrap();
    assert_eq!(
        threads.get_goal(&thread).unwrap().unwrap().status,
        ThreadGoalStatus::Blocked
    );

    threads
        .set_goal(
            &thread,
            SetGoalRequest {
                status: Some(ThreadGoalStatus::Active),
                ..SetGoalRequest::default()
            },
        )
        .unwrap();
    let limited_turn = start_turn(&threads, &thread, "goal-usage-limited");
    threads
        .fail_turn(&thread, &limited_turn, StableTurnError::usage_limited())
        .unwrap();
    assert_eq!(
        threads.get_goal(&thread).unwrap().unwrap().status,
        ThreadGoalStatus::UsageLimited
    );
}

#[test]
fn terminal_turn_cannot_restart() {
    assert!(
        crate::state::transition_turn_status(TurnStatus::Completed, TurnStatus::Running).is_err()
    );
}

#[test]
fn accepted_turn_can_be_cancelled_before_it_starts_running() {
    assert_eq!(
        crate::state::transition_turn_status(TurnStatus::Created, TurnStatus::Cancelling).unwrap(),
        TurnStatus::Cancelling
    );
}

#[test]
fn item_and_tool_terminal_states_are_distinct() {
    assert_eq!(
        ItemStatus::Created
            .transition(ItemStatus::InProgress)
            .unwrap(),
        ItemStatus::InProgress
    );
    assert_eq!(
        ToolCallStatus::AwaitingApproval
            .transition(ToolCallStatus::Declined)
            .unwrap(),
        ToolCallStatus::Declined
    );
    assert!(
        ToolCallStatus::Declined
            .transition(ToolCallStatus::Running)
            .is_err()
    );
}

struct ToggleStore {
    reject_writes: AtomicBool,
}

impl agent_graph_store::AgentGraphStore for ToggleStore {
    fn read_agent(
        &self,
        _agent_id: &ash_protocol::AgentId,
    ) -> Result<Option<agent_graph_store::AgentRecord>, agent_graph_store::AgentGraphStoreError>
    {
        Ok(None)
    }
    fn read_thread_binding(
        &self,
        _thread_id: &ThreadId,
    ) -> Result<Option<agent_graph_store::ThreadBinding>, agent_graph_store::AgentGraphStoreError>
    {
        Ok(None)
    }
    fn list_agent_threads(
        &self,
        _agent_id: &ash_protocol::AgentId,
    ) -> Result<Vec<agent_graph_store::ThreadBinding>, agent_graph_store::AgentGraphStoreError>
    {
        Ok(Vec::new())
    }
    fn list_spawn_children(
        &self,
        _thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, agent_graph_store::AgentGraphStoreError> {
        Ok(Vec::new())
    }
    fn list_spawn_descendants(
        &self,
        _thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, agent_graph_store::AgentGraphStoreError> {
        Ok(Vec::new())
    }
}

impl ThreadStore for ToggleStore {
    fn environment_ids(
        &self,
        _: &SessionId,
        _: &[ash_environment_id::RegisteredEnvironmentId],
    ) -> Result<Vec<ash_environment_id::EnvironmentIdPair>, ThreadStoreError> {
        unreachable!("no execution environments installed")
    }

    fn recent_tool_calls(
        &self,
        _: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, ThreadStoreError> {
        Ok(ash_thread_store::RecentToolCalls::default())
    }
    fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError> {
        Ok(Vec::new())
    }
    fn acknowledge_checkpoint_cleanup(&self, _: &str) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    fn load_history_prefix(
        &self,
        _prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        Err(ThreadStoreError::Storage("no history prefix".into()))
    }

    fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let _ = session_id;
        Ok(Vec::new())
    }

    fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn load(&self, _: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn list_catalog(&self) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn list_sessions(&self) -> Result<Vec<ash_protocol::Session>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn read_session(
        &self,
        _: &SessionId,
    ) -> Result<Option<ash_protocol::Session>, ThreadStoreError> {
        Ok(None)
    }

    fn session_catalog(
        &self,
        _: &SessionId,
    ) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn backfill_catalog(
        &self,
        _: &ash_thread_store::ThreadCatalogRecord,
    ) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    fn rebuild_session(&self, _: &SessionId) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    fn delete_session(&self, _: &SessionId) -> Result<Vec<ThreadId>, ThreadStoreError> {
        Ok(Vec::new())
    }

    fn append_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        if self.reject_writes.load(Ordering::Relaxed) {
            Err(ThreadStoreError::Storage("simulated write failure".into()))
        } else {
            validate_append_batch(batch, batch.expected_sequence)
        }
    }
}

#[test]
fn failed_writes_do_not_expose_uncommitted_projection_changes() {
    let store = Arc::new(ToggleStore {
        reject_writes: AtomicBool::new(false),
    });
    let threads = ThreadController::with_stores(
        store.clone(),
        Arc::new(InMemoryThreadStore::default()),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let thread = create_thread(&threads, "test");
    store.reject_writes.store(true, Ordering::Relaxed);

    assert!(
        threads
            .start_turn(&thread, start_request("failed-start"))
            .is_err()
    );
    assert!(threads.read_thread(&thread).unwrap().turns.is_empty());
}

#[test]
fn context_checkpoint_is_durable_before_projection_and_recovers_exactly() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "checkpoint");
    let turn = start_turn(&threads, &thread, "checkpoint-turn");
    threads
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();
    let source = threads.read_thread(&thread).unwrap();
    let checkpoint = threads
        .commit_context_checkpoint(&thread, checkpoint_request(&source, source.sequence))
        .unwrap();

    assert_eq!(
        store.events().last().unwrap().event.kind(),
        "context.checkpoint_committed"
    );
    assert_eq!(
        threads.read_thread(&thread).unwrap().context_checkpoints,
        vec![checkpoint.clone()]
    );
    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(recovered.context_checkpoints, vec![checkpoint]);
}

#[test]
fn fork_retains_large_history_without_copying_turn_events() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let source_thread_id = create_thread(&threads, "large-fork-source");
    for index in 0..64 {
        let turn_id = start_turn(&threads, &source_thread_id, &format!("fork-turn-{index}"));
        threads
            .complete_turn(
                &source_thread_id,
                &turn_id,
                format!("answer-{index}-{}", "x".repeat(4_096)),
            )
            .unwrap();
    }
    let source_sequence = threads.read_thread(&source_thread_id).unwrap().sequence;
    let child_thread_id = ThreadId::new("large-fork-child").unwrap();

    let child = threads
        .create_forked_thread(CreateForkedThreadRequest {
            session_id: SessionId::new("session_1").unwrap(),
            thread_id: child_thread_id.clone(),
            title: "large fork child".into(),
            source_thread_id,
            source_sequence,
        })
        .unwrap();

    assert_eq!(child.turns.len(), 64);
    let child_events = store
        .events()
        .into_iter()
        .filter(|event| event.thread_id == child_thread_id)
        .collect::<Vec<_>>();
    assert_eq!(child_events.len(), 2);
    let ThreadEvent::HistoryPrefixBound { prefix, .. } = &child_events[1].event else {
        panic!("fork must bind an immutable prefix");
    };
    let retained = store.load_history_prefix(prefix).unwrap();
    assert_eq!(retained.events.len() as u64, source_sequence);
    assert!(
        retained
            .events
            .iter()
            .all(|event| event.thread_id == prefix.source_thread_id)
    );
    let restarted = ThreadController::with_store(store);
    assert_eq!(restarted.read_thread(&child_thread_id).unwrap(), child);
}

#[test]
fn forked_thread_can_supersede_an_inherited_checkpoint() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let source_thread_id = create_thread(&threads, "checkpoint-source");
    let source_turn_id = start_turn(&threads, &source_thread_id, "checkpoint-source-turn");
    threads
        .complete_turn(&source_thread_id, &source_turn_id, "source answer".into())
        .unwrap();
    let source = threads.read_thread(&source_thread_id).unwrap();
    let inherited = threads
        .commit_context_checkpoint(
            &source_thread_id,
            checkpoint_request(&source, source.sequence),
        )
        .unwrap();
    let source_sequence = threads.read_thread(&source_thread_id).unwrap().sequence;
    let child_thread_id = ThreadId::new("checkpoint-child").unwrap();
    threads
        .create_forked_thread(CreateForkedThreadRequest {
            session_id: SessionId::new("session_1").unwrap(),
            thread_id: child_thread_id.clone(),
            title: "checkpoint child".into(),
            source_thread_id,
            source_sequence,
        })
        .unwrap();
    let child_turn_id = start_turn(&threads, &child_thread_id, "checkpoint-child-turn");
    threads
        .complete_turn(&child_thread_id, &child_turn_id, "child answer".into())
        .unwrap();
    let child = threads.read_thread(&child_thread_id).unwrap();

    let child_checkpoint = threads
        .commit_context_checkpoint(&child_thread_id, checkpoint_request(&child, child.sequence))
        .unwrap();

    let checkpoints = threads
        .read_thread(&child_thread_id)
        .unwrap()
        .context_checkpoints;
    assert_eq!(checkpoints, vec![inherited, child_checkpoint.clone()]);
    assert_eq!(child_checkpoint.source_thread_id, child_thread_id);
}

#[test]
fn context_overflow_recovery_checkpoint_is_bound_once_to_the_running_turn() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "overflow-checkpoint");
    let history_turn = start_turn(&threads, &thread, "overflow-history");
    threads
        .complete_turn(&thread, &history_turn, "history".repeat(100))
        .unwrap();
    let current_turn = start_turn(&threads, &thread, "overflow-current");
    let source = threads.read_thread(&thread).unwrap();
    let covered_end_sequence = source
        .items
        .iter()
        .filter(|item| item.turn_id() == &history_turn)
        .filter_map(|item| source.item_sequences.get(item.item_id()))
        .copied()
        .max()
        .unwrap();

    let checkpoint = threads
        .commit_context_overflow_recovery(
            &thread,
            &current_turn,
            checkpoint_request(&source, covered_end_sequence),
        )
        .unwrap();

    assert_eq!(
        store.events().last().unwrap().event.kind(),
        "context.overflow_recovery_committed"
    );
    let committed = threads.read_thread(&thread).unwrap();
    assert_eq!(committed.context_checkpoints, vec![checkpoint.clone()]);
    assert_eq!(
        committed.context_overflow_recoveries.get(&current_turn),
        Some(&checkpoint.checkpoint_id)
    );
    assert!(
        threads
            .commit_context_overflow_recovery(
                &thread,
                &current_turn,
                checkpoint_request(&committed, covered_end_sequence),
            )
            .is_err()
    );
    assert_eq!(
        threads
            .read_thread(&thread)
            .unwrap()
            .context_checkpoints
            .len(),
        1
    );

    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(
        recovered.context_overflow_recoveries.get(&current_turn),
        Some(&checkpoint.checkpoint_id)
    );
    assert_eq!(recovered.context_checkpoints, vec![checkpoint]);
    assert_eq!(
        recovered
            .turns
            .iter()
            .find(|turn| turn.turn_id == current_turn)
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
}

#[test]
fn failed_checkpoint_commit_does_not_expose_an_uncommitted_summary() {
    let store = Arc::new(ToggleStore {
        reject_writes: AtomicBool::new(false),
    });
    let threads = ThreadController::with_stores(
        store.clone(),
        Arc::new(InMemoryThreadStore::default()),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let thread = create_thread(&threads, "checkpoint-failure");
    let turn = start_turn(&threads, &thread, "checkpoint-failure-turn");
    threads
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();
    let source_sequence = threads.read_thread(&thread).unwrap().sequence;
    store.reject_writes.store(true, Ordering::Relaxed);

    assert!(
        threads
            .commit_context_checkpoint(
                &thread,
                checkpoint_request(&threads.read_thread(&thread).unwrap(), source_sequence),
            )
            .is_err()
    );
    assert!(
        threads
            .read_thread(&thread)
            .unwrap()
            .context_checkpoints
            .is_empty()
    );
}

fn checkpoint_request(
    snapshot: &ThreadSnapshot,
    covered_end_sequence: u64,
) -> CommitContextCheckpointRequest {
    CommitContextCheckpointRequest {
        source_thread_sequence: snapshot.sequence,
        referenced_items: snapshot
            .items
            .iter()
            .filter(|item| {
                snapshot
                    .item_sequences
                    .get(item.item_id())
                    .is_some_and(|sequence| *sequence <= covered_end_sequence)
            })
            .map(|item| item.item_id().clone())
            .collect(),
        covered: ContextSourceRange {
            start_sequence: 1,
            end_sequence: covered_end_sequence,
        },
        summary: "durable summary".into(),
        schema_revision: "context-checkpoint-v1".into(),
        prompt_revision: "compaction-v2".into(),
        context_policy_revision: "context-policy-v1".into(),
        generator_model: None,
    }
}

#[test]
fn failed_thread_creation_does_not_register_a_projection() {
    let store = Arc::new(ToggleStore {
        reject_writes: AtomicBool::new(true),
    });
    let threads = ThreadController::with_stores(
        store,
        Arc::new(InMemoryThreadStore::default()),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let thread_id = ThreadId::new("failed").expect("test ID is non-empty");

    assert!(
        threads
            .create_thread(CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: SessionId::new("session_1").expect("test ID is non-empty"),
                thread_id,
                title: "test".into(),
            })
            .is_err()
    );
    assert!(threads.list_threads().unwrap().is_empty());
}

#[test]
fn one_thread_durable_commit_does_not_block_another_thread() {
    let store = Arc::new(PerThreadBlockingStore::default());
    let threads = Arc::new(ThreadController::with_stores(
        store.clone(),
        store.inner.clone(),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    ));
    let blocked_thread = create_thread(&threads, "blocked");
    let independent_thread = create_thread(&threads, "independent");
    store.block_next_append_for(blocked_thread.clone());
    let blocked_threads = threads.clone();
    let blocked_thread_for_task = blocked_thread.clone();
    let blocked = thread::spawn(move || {
        blocked_threads
            .start_turn(&blocked_thread_for_task, start_request("blocked-start"))
            .unwrap();
    });
    store.wait_until_blocked();
    let independent_threads = threads.clone();
    let (completed_tx, completed_rx) = mpsc::channel();

    thread::spawn(move || {
        let result =
            independent_threads.start_turn(&independent_thread, start_request("independent-start"));
        completed_tx.send(result).unwrap();
    });

    let independent = completed_rx.recv_timeout(Duration::from_secs(1));
    store.release();
    blocked.join().unwrap();
    independent
        .expect("independent Thread commit was blocked")
        .unwrap();
}

#[test]
fn recovery_interrupts_non_terminal_turns() {
    let journal = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(journal.clone());
    let thread = create_thread(&original, "recover me");
    let turn = start_turn(&original, &thread, "recovery");
    let recovered = ThreadController::with_store(journal.clone());
    let snapshot = recovered.recover_thread(&thread).unwrap();
    assert_eq!(snapshot.title, "recover me");
    assert_eq!(snapshot.turns[0].turn_id, turn);
    assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
}

#[derive(Default)]
struct PerThreadBlockingStore {
    inner: Arc<InMemoryThreadStore>,
    full_reads: AtomicU64,
    range_reads: Mutex<Vec<(u64, usize)>>,
    on_range: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    state: Mutex<PerThreadBlockingState>,
    changed: Condvar,
}

#[derive(Default)]
struct PerThreadBlockingState {
    blocked_thread: Option<ThreadId>,
    entered: bool,
    released: bool,
}

impl PerThreadBlockingStore {
    fn block_next_append_for(&self, thread_id: ThreadId) {
        let mut state = self.state.lock().unwrap();
        state.blocked_thread = Some(thread_id);
        state.entered = false;
        state.released = false;
    }

    fn wait_until_blocked(&self) {
        let mut state = self.state.lock().unwrap();
        while !state.entered {
            state = self.changed.wait(state).unwrap();
        }
    }

    fn release(&self) {
        let mut state = self.state.lock().unwrap();
        state.released = true;
        self.changed.notify_all();
    }
}

impl agent_graph_store::AgentGraphStore for PerThreadBlockingStore {
    fn read_agent(
        &self,
        agent_id: &ash_protocol::AgentId,
    ) -> Result<Option<agent_graph_store::AgentRecord>, agent_graph_store::AgentGraphStoreError>
    {
        self.inner.read_agent(agent_id)
    }
    fn read_thread_binding(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<agent_graph_store::ThreadBinding>, agent_graph_store::AgentGraphStoreError>
    {
        self.inner.read_thread_binding(thread_id)
    }
    fn list_agent_threads(
        &self,
        agent_id: &ash_protocol::AgentId,
    ) -> Result<Vec<agent_graph_store::ThreadBinding>, agent_graph_store::AgentGraphStoreError>
    {
        self.inner.list_agent_threads(agent_id)
    }
    fn list_spawn_children(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, agent_graph_store::AgentGraphStoreError> {
        self.inner.list_spawn_children(thread_id)
    }
    fn list_spawn_descendants(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, agent_graph_store::AgentGraphStoreError> {
        self.inner.list_spawn_descendants(thread_id)
    }
}

impl ThreadStore for PerThreadBlockingStore {
    fn environment_ids(
        &self,
        session: &SessionId,
        registered: &[ash_environment_id::RegisteredEnvironmentId],
    ) -> Result<Vec<ash_environment_id::EnvironmentIdPair>, ThreadStoreError> {
        self.inner.environment_ids(session, registered)
    }

    fn history_index_sequence(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<u64>, ThreadStoreError> {
        self.inner.history_index_sequence(thread_id)
    }
    fn read_history_page(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<Option<ash_thread_store::ThreadHistoryPage>, ThreadStoreError> {
        self.inner.read_history_page(thread_id, window)
    }
    fn backfill_history_index(
        &self,
        index: &ash_thread_store::ThreadHistoryIndexUpdate,
    ) -> Result<(), ThreadStoreError> {
        self.inner.backfill_history_index(index)
    }
    fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        self.range_reads.lock().unwrap().push((after, limit));
        let page = self.inner.load_range(thread_id, after, limit)?;
        let callback = self.on_range.lock().unwrap().take();
        if let Some(callback) = callback {
            callback();
        }
        Ok(page)
    }

    fn recent_tool_calls(
        &self,
        query: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, ThreadStoreError> {
        self.inner.recent_tool_calls(query)
    }
    fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError> {
        Ok(Vec::new())
    }
    fn acknowledge_checkpoint_cleanup(&self, _: &str) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    fn load_history_prefix(
        &self,
        prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        self.inner.load_history_prefix(prefix)
    }

    fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.inner.list_session_thread_ids(session_id)
    }

    fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.inner.list_thread_ids()
    }

    fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        self.full_reads.fetch_add(1, Ordering::Relaxed);
        self.inner.load(thread_id)
    }

    fn list_catalog(&self) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, ThreadStoreError> {
        self.inner.list_catalog()
    }

    fn list_sessions(&self) -> Result<Vec<ash_protocol::Session>, ThreadStoreError> {
        self.inner.list_sessions()
    }

    fn read_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<ash_protocol::Session>, ThreadStoreError> {
        self.inner.read_session(session_id)
    }

    fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ash_thread_store::ThreadCatalogRecord>, ThreadStoreError> {
        self.inner.session_catalog(session_id)
    }

    fn backfill_catalog(
        &self,
        record: &ash_thread_store::ThreadCatalogRecord,
    ) -> Result<(), ThreadStoreError> {
        self.inner.backfill_catalog(record)
    }

    fn rebuild_session(&self, session_id: &SessionId) -> Result<(), ThreadStoreError> {
        self.inner.rebuild_session(session_id)
    }

    fn delete_session(&self, session_id: &SessionId) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.inner.delete_session(session_id)
    }

    fn append_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        let should_block = self
            .state
            .lock()
            .unwrap()
            .blocked_thread
            .as_ref()
            .is_some_and(|thread_id| thread_id == &batch.thread_id);
        if should_block {
            let mut state = self.state.lock().unwrap();
            state.blocked_thread = None;
            state.entered = true;
            self.changed.notify_all();
            while !state.released {
                state = self.changed.wait(state).unwrap();
            }
        }
        self.inner.append_batch(batch)
    }
}

#[test]
fn waiting_interaction_survives_recovery_and_resolves_idempotently() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "interaction");
    let turn = start_turn(&original, &thread, "interaction-start");
    let requested = original
        .request_turn_interaction(
            &thread,
            &turn,
            RequestTurnInteraction {
                request_id: RequestId::new("request_1").expect("test ID is non-empty"),
                item_id: None,
                request: user_input_interaction(),
                deadline: Some(InteractionDeadline {
                    expires_at_unix_ms: 12_345,
                }),
            },
        )
        .unwrap();
    assert_eq!(requested.sequence, 5);
    assert_eq!(
        original.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::WaitingForUserInput
    );

    let recovered = ThreadController::with_store(store.clone());
    let snapshot = recovered.recover_thread(&thread).unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::WaitingForUserInput);
    assert_eq!(
        snapshot.turns[0]
            .pending_interaction
            .as_ref()
            .unwrap()
            .deadline,
        Some(InteractionDeadline {
            expires_at_unix_ms: 12_345,
        })
    );

    let resolve = || ResolveTurnInteractionRequest {
        command_id: CommandId::new("resolve_1").expect("test ID is non-empty"),
        expected_sequence: SequenceExpectation::Exact(requested.sequence),
        turn_id: turn.clone(),
        request_id: RequestId::new("request_1").expect("test ID is non-empty"),
        response: user_input_response(),
    };
    assert_eq!(
        recovered
            .replay_interaction_resolution(&thread, &resolve())
            .unwrap(),
        None
    );
    let resolved = recovered
        .resolve_turn_interaction(&thread, resolve())
        .unwrap();
    let replayed = recovered
        .resolve_turn_interaction(&thread, resolve())
        .unwrap();
    let cold = ThreadController::with_store(store.clone());
    assert_eq!(
        cold.replay_interaction_resolution(&thread, &resolve())
            .unwrap(),
        Some(resolved.sequence)
    );
    let mut conflict = resolve();
    conflict.request_id = RequestId::new("another-request").unwrap();
    assert!(matches!(
        cold.replay_interaction_resolution(&thread, &conflict),
        Err(CoreError::CommandConflict)
    ));

    assert_eq!(
        resolved.disposition,
        ResolveTurnInteractionDisposition::Resolved
    );
    assert_eq!(
        replayed.disposition,
        ResolveTurnInteractionDisposition::Replayed
    );
    assert_eq!(
        recovered.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::Running
    );
    assert!(
        recovered.read_thread(&thread).unwrap().turns[0]
            .pending_interaction
            .is_none()
    );
    assert!(matches!(
        store.events().last().unwrap().event,
        ThreadEvent::InteractionResolved { .. }
    ));
}

#[test]
fn durable_resolution_wakes_the_exact_live_tool_interaction_without_restarting_the_turn() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "live interaction");
    let turn = start_turn(&threads, &thread, "live-interaction-start");
    let request_id = RequestId::new("live_request_1").unwrap();
    let waiter = threads
        .live_interactions
        .register(live_interaction::LiveInteractionKey {
            thread_id: thread.clone(),
            turn_id: turn.clone(),
            request_id: request_id.clone(),
        })
        .unwrap();
    let requested = threads
        .request_turn_interaction(
            &thread,
            &turn,
            RequestTurnInteraction {
                request_id: request_id.clone(),
                item_id: None,
                request: user_input_interaction(),
                deadline: None,
            },
        )
        .unwrap();
    let cancellation = CancellationSource::new();
    let waiting = thread::spawn(move || waiter.wait(&cancellation.token()).unwrap());

    let response = user_input_response();
    let resolved = threads
        .resolve_turn_interaction(
            &thread,
            ResolveTurnInteractionRequest {
                command_id: CommandId::new("resolve_live_1").unwrap(),
                expected_sequence: SequenceExpectation::Exact(requested.sequence),
                turn_id: turn,
                request_id,
                response: response.clone(),
            },
        )
        .unwrap();

    assert!(resolved.live_execution_woken);
    assert!(matches!(
        waiting.join().unwrap(),
        live_interaction::LiveInteractionOutcome::Response(actual) if actual == response
    ));
}

#[test]
fn approval_interaction_is_durable_bound_and_recoverable() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "approval");
    let turn = start_turn(&original, &thread, "approval-start");
    let requested = original
        .request_turn_interaction(
            &thread,
            &turn,
            RequestTurnInteraction {
                request_id: RequestId::new("approval_1").unwrap(),
                item_id: None,
                request: approval_interaction(),
                deadline: None,
            },
        )
        .unwrap();
    assert_eq!(
        original.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::WaitingForApproval
    );

    let recovered = ThreadController::with_store(store.clone());
    let snapshot = recovered.recover_thread(&thread).unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::WaitingForApproval);
    assert_eq!(
        snapshot.turns[0]
            .pending_interaction
            .as_ref()
            .unwrap()
            .request,
        approval_interaction()
    );

    recovered
        .resolve_turn_interaction(
            &thread,
            ResolveTurnInteractionRequest {
                command_id: CommandId::new("approve_1").unwrap(),
                expected_sequence: SequenceExpectation::Exact(requested.sequence),
                turn_id: turn,
                request_id: RequestId::new("approval_1").unwrap(),
                response: approval_response(ActionApprovalDecision::ApproveOnce),
            },
        )
        .unwrap();
    assert_eq!(
        recovered.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::Running
    );
    assert!(matches!(
        &store.events().last().unwrap().event,
        ThreadEvent::InteractionResolved {
            response: AgentResponse::Approval {
                response: ActionApprovalResponse {
                    decision: ActionApprovalDecision::ApproveOnce
                }
            },
            ..
        }
    ));
}

#[test]
fn interaction_resolution_rejects_a_response_for_another_request() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "interaction");
    let turn = start_turn(&threads, &thread, "interaction-start");
    let requested = threads
        .request_turn_interaction(
            &thread,
            &turn,
            RequestTurnInteraction {
                request_id: RequestId::new("request_1").expect("test ID is non-empty"),
                item_id: None,
                request: user_input_interaction(),
                deadline: None,
            },
        )
        .unwrap();

    assert!(
        threads
            .resolve_turn_interaction(
                &thread,
                ResolveTurnInteractionRequest {
                    command_id: CommandId::new("wrong-request").expect("test ID is non-empty"),
                    expected_sequence: SequenceExpectation::Exact(requested.sequence),
                    turn_id: turn,
                    request_id: RequestId::new("request_2").expect("test ID is non-empty"),
                    response: user_input_response(),
                },
            )
            .is_err()
    );
    assert_eq!(
        threads.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::WaitingForUserInput
    );
}

#[test]
fn interrupt_closes_an_outstanding_interaction_before_the_turn() {
    for (request, waiting) in [
        (user_input_interaction(), TurnStatus::WaitingForUserInput),
        (approval_interaction(), TurnStatus::WaitingForApproval),
    ] {
        let store = Arc::new(InMemoryThreadStore::default());
        let threads = ThreadController::with_store(store.clone());
        let thread = create_thread(&threads, "interaction");
        let turn = start_turn(&threads, &thread, "interaction-start");
        let request_id = RequestId::new("request_1").unwrap();
        let requested = threads
            .request_turn_interaction(
                &thread,
                &turn,
                RequestTurnInteraction {
                    request_id: request_id.clone(),
                    item_id: None,
                    request,
                    deadline: None,
                },
            )
            .unwrap();
        assert_eq!(
            threads.read_thread(&thread).unwrap().turns[0].status,
            waiting
        );

        threads
            .interrupt_turn(
                &thread,
                InterruptTurnRequest {
                    command_id: CommandId::new("interrupt-wait").unwrap(),
                    expected_sequence: SequenceExpectation::Exact(requested.sequence),
                    turn_id: turn,
                },
            )
            .unwrap();

        let events = store.events();
        assert!(matches!(
            &events[events.len() - 3].event,
            ThreadEvent::InteractionCancelled { request_id: cancelled, .. } if cancelled == &request_id
        ));
        let snapshot = threads.read_thread(&thread).unwrap();
        assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
        assert!(snapshot.turns[0].pending_interaction.is_none());
    }
}

#[test]
fn start_turn_replays_typed_command_without_creating_another_turn() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store);
    let thread = create_thread(&threads, "test");

    let created = threads
        .start_turn(&thread, start_request("replay"))
        .unwrap();
    let replayed = threads
        .start_turn(&thread, start_request("replay"))
        .unwrap();

    assert_eq!(created.disposition, StartTurnDisposition::Created);
    assert_eq!(replayed.disposition, StartTurnDisposition::Replayed);
    assert_eq!(replayed.turn_id, created.turn_id);
    assert_eq!(threads.read_thread(&thread).unwrap().turns.len(), 1);
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(snapshot.items.len(), 1);
    assert_eq!(
        snapshot.items[0].client_id(),
        Some(&CommandId::new("replay").unwrap())
    );
}

#[test]
fn context_compaction_command_is_frozen_and_replayed_without_another_turn() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "compact");
    let history_turn = start_turn(&threads, &thread, "history");
    threads
        .complete_turn(&thread, &history_turn, "durable history".into())
        .unwrap();
    let request = |body: &str| StartContextCompactionRequest {
        compact_guidance: Some(ash_protocol::InstructionText {
            owner: "models-manager".into(),
            id: "model/test/model/compact".into(),
            revision: ash_protocol::ContentDigest::sha256(body.as_bytes()).to_string(),
            body: body.into(),
        }),
        command_id: CommandId::new("compact-command").unwrap(),
        expected_sequence: SequenceExpectation::Any,
        model: Some(ModelRef::new(
            ProviderId::new("test").unwrap(),
            ModelId::new("model").unwrap(),
        )),
        policy_revision: "test-policy-v1".into(),
        retention_prompt: Some("  preserve the deployment decision  ".into()),
    };

    let mut tampered = request("Original guidance");
    tampered.compact_guidance.as_mut().unwrap().body = "Changed without a new digest".into();
    assert!(threads.start_context_compaction(&thread, tampered).is_err());
    let created = threads
        .start_context_compaction(&thread, request("Original guidance"))
        .unwrap();
    let recovered = ThreadController::with_store(store);
    let replayed = recovered
        .start_context_compaction(&thread, request("Changed after restart"))
        .unwrap();
    let snapshot = recovered.read_thread(&thread).unwrap();

    assert_eq!(created.disposition, StartTurnDisposition::Created);
    assert_eq!(replayed.disposition, StartTurnDisposition::Replayed);
    assert_eq!(replayed.turn_id, created.turn_id);
    assert_eq!(snapshot.turns.len(), 2);
    assert_eq!(
        snapshot.turns[1].instructions.as_ref().unwrap().body(),
        "Original guidance"
    );
    assert!(matches!(
        &snapshot.commands.last().unwrap().receipt.command,
        ash_protocol::ThreadCommand::CompactContext {
            retention_prompt: Some(prompt),
            ..
        } if prompt == "preserve the deployment decision"
    ));
    assert_eq!(
        snapshot.turns[1].kind,
        ash_protocol::TurnKind::ContextCompaction
    );
}

#[test]
fn context_compaction_rejects_a_nonterminal_existing_turn() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "compact");
    start_turn(&threads, &thread, "active");

    let error = match threads.start_context_compaction(
        &thread,
        StartContextCompactionRequest {
            compact_guidance: None,
            command_id: CommandId::new("compact-command").unwrap(),
            expected_sequence: SequenceExpectation::Any,
            model: None,
            policy_revision: "test-policy-v1".into(),
            retention_prompt: None,
        },
    ) {
        Ok(_) => panic!("active Turn must prevent manual compaction"),
        Err(error) => error,
    };

    assert!(matches!(error, CoreError::InvalidInput(message) if message.contains("terminal")));
    assert_eq!(threads.read_thread(&thread).unwrap().turns.len(), 1);
}

#[test]
fn shell_turn_atomically_persists_its_exact_command_and_tool_call() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread_id = create_thread(&threads, "shell");
    let request = || StartShellTurnRequest {
        command_id: CommandId::new("shell-start").unwrap(),
        expected_sequence: SequenceExpectation::Any,
        policy_revision: "test-policy-v1".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        tool_call_id: ToolCallId::new("shell-turn-shell-start").unwrap(),
        binding: ash_protocol::ToolCallBinding {
            registry_incarnation: None,
            registry_generation: 1,
            definition_digest: "shell-definition".into(),
            source_chain: vec![ash_protocol::ToolSourceProvenance::Product {
                component: "test".into(),
            }],
            activity: Some(ash_protocol::ToolActivity::Run),
            caller: ash_protocol::ToolCallCaller::Direct,
        },
        invocation: ShellTurnInvocation {
            command: "cargo test -p ash-core".into(),
            program: "/bin/sh".into(),
            arguments: vec!["-lc".into(), "cargo test -p ash-core".into()],
            working_directory: ".".into(),
        },
    };

    let created = threads.start_shell_turn(&thread_id, request()).unwrap();
    let replayed = threads.start_shell_turn(&thread_id, request()).unwrap();
    let snapshot = threads.read_thread(&thread_id).unwrap();

    assert_eq!(created.turn_id, replayed.turn_id);
    assert_eq!(replayed.disposition, StartTurnDisposition::Replayed);
    assert_eq!(snapshot.turns.len(), 1);
    assert_eq!(snapshot.turns[0].kind, ash_protocol::TurnKind::Shell);
    assert!(matches!(
        &snapshot.commands[0].receipt.command,
        ash_protocol::ThreadCommand::StartShellTurn { command, .. }
            if command == "cargo test -p ash-core"
    ));
    let ThreadItem::ToolCall {
        turn_id,
        name,
        arguments_json,
        binding,
        ..
    } = &snapshot.items[0]
    else {
        panic!("Shell Turn must own one durable Tool Call");
    };
    assert_eq!(turn_id, &created.turn_id);
    assert_eq!(name.as_str(), "shell-command");
    assert_eq!(
        binding.as_ref().map(|binding| binding.registry_generation),
        Some(1)
    );
    let arguments: serde_json::Value = serde_json::from_str(arguments_json).unwrap();
    assert_eq!(arguments["program"], "/bin/sh");
    assert_eq!(
        arguments["arguments"],
        serde_json::json!(["-lc", "cargo test -p ash-core"])
    );
    assert_eq!(arguments["working_directory"], ".");

    let mut state = None;
    for mut record in store.events() {
        if let ThreadEvent::TurnAccepted { kind, .. } = &mut record.event {
            *kind = ash_protocol::TurnKind::Coding;
            assert!(matches!(
                crate::reduce_thread_event(state, &record),
                Err(CoreError::Journal(message)) if message.contains("matching start-Turn command")
            ));
            return;
        }
        state = Some(crate::reduce_thread_event(state, &record).unwrap());
    }
    panic!("missing Shell acceptance event");
}

#[test]
fn typed_command_rejects_reusing_an_id_with_different_input() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "test");
    threads
        .start_turn(&thread, start_request("conflict"))
        .unwrap();
    let conflicting = StartTurnRequest {
        context_policy: Default::default(),
        advisor: None,
        kind: ash_protocol::TurnKind::Coding,
        instructions: crate::test_turn_instructions(),
        command_id: CommandId::new("conflict").expect("test ID is non-empty"),
        expected_sequence: SequenceExpectation::Any,
        model: None,
        reasoning_effort: None,
        policy_revision: "test-policy-v1".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        tool_mode: ash_protocol::ToolMode::Direct,
        tool_profile: None,
        activated_skills: Vec::new(),
        input: vec![UserInput::Text {
            text: "different".into(),
        }],
    };

    assert!(matches!(
        threads.start_turn(&thread, conflicting),
        Err(CoreError::CommandConflict)
    ));
}

#[test]
fn replay_does_not_reinvoke_extension_activation() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let calls = Arc::new(AtomicU64::new(0));
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.skill_activation_contributor(Arc::new(OneShotActivation {
        calls: Arc::clone(&calls),
    }));
    threads
        .install_extensions(Arc::new(extensions.build()))
        .unwrap();
    let thread = create_thread(&threads, "extension replay");

    threads
        .start_turn(&thread, start_request("extension-replay"))
        .unwrap();
    threads
        .start_turn(&thread, start_request("extension-replay"))
        .unwrap();

    assert_eq!(calls.load(Ordering::Relaxed), 1);
}

#[test]
fn replay_reuses_durable_extension_automatic_activation_without_a_false_conflict() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let calls = Arc::new(AtomicU64::new(0));
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.skill_activation_contributor(Arc::new(AutomaticActivation {
        calls: Arc::clone(&calls),
    }));
    threads
        .install_extensions(Arc::new(extensions.build()))
        .unwrap();
    let thread = create_thread(&threads, "automatic extension replay");

    let first = threads
        .start_turn(&thread, start_request("automatic-extension-replay"))
        .unwrap();
    let replayed = threads
        .start_turn(&thread, start_request("automatic-extension-replay"))
        .unwrap();

    assert_eq!(first.turn_id, replayed.turn_id);
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    assert_eq!(
        threads.read_thread(&thread).unwrap().turns[0].activated_skills,
        vec![automatic_test_activation()]
    );
}

#[test]
fn legacy_replay_infers_host_automatic_activations_only_when_the_field_is_absent() {
    let automatic = automatic_test_activation();

    assert_eq!(
        crate::thread_controller::replay_host_activations(None, std::slice::from_ref(&automatic),),
        vec![automatic.clone()]
    );
    assert!(crate::thread_controller::replay_host_activations(Some(&[]), &[automatic]).is_empty());
}

#[test]
fn replay_rejects_different_host_seeded_automatic_activations() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "automatic activation replay");
    let mut initial = start_request("automatic-activation-replay");
    initial.activated_skills = vec![ash_protocol::FrozenSkillActivation {
        id: ash_protocol::SkillId::new(
            ash_protocol::SkillSourceId::new("user:skill-source:test").unwrap(),
            ash_protocol::SkillName::new("review").unwrap(),
        ),
        content_digest: ash_protocol::ContentDigest::sha256(b"review body"),
        catalog_generation: 7,
        reason: ash_protocol::SkillActivationReason::Automatic,
    }];
    threads.start_turn(&thread, initial).unwrap();

    assert!(matches!(
        threads.start_turn(&thread, start_request("automatic-activation-replay")),
        Err(CoreError::CommandConflict)
    ));
}

#[test]
fn start_turn_snapshots_the_selected_model_and_instructions() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "model");
    let model = ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("openai").unwrap(),
        ash_protocol::ModelId::new("gpt-5.6").unwrap(),
    );
    let mut request = start_request("model-turn");
    request.model = Some(model.clone());

    let started = threads.start_turn(&thread, request).unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();

    let turn = snapshot
        .turns
        .iter()
        .find(|turn| turn.turn_id == started.turn_id)
        .unwrap();
    assert_eq!(turn.model, Some(model));
    assert_eq!(turn.instructions, Some(crate::test_turn_instructions()));
}

#[test]
fn start_turn_replay_rejects_different_frozen_instructions() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "instructions");
    threads
        .start_turn(&thread, start_request("instructions-conflict"))
        .unwrap();
    let mut conflicting = start_request("instructions-conflict");
    conflicting.instructions = ash_protocol::TurnInstructions::new(
        "core-tests",
        "test/review-instructions",
        "review-v1",
        "review instructions",
    )
    .unwrap();

    assert!(matches!(
        threads.start_turn(&thread, conflicting),
        Err(CoreError::CommandConflict)
    ));
}

#[test]
fn start_turn_freezes_the_selected_approval_mode() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "approval-mode");
    let mut request = start_request("approval-mode-start");
    request.approval_mode = ash_protocol::ApprovalMode::BypassPermissions;

    let started = threads.start_turn(&thread, request).unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    let turn = snapshot
        .turns
        .iter()
        .find(|turn| turn.turn_id == started.turn_id)
        .unwrap();

    assert_eq!(
        turn.approval_mode,
        ash_protocol::ApprovalMode::BypassPermissions
    );
}

#[test]
fn recovered_command_replays_without_creating_another_turn() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "test");
    let created = original
        .start_turn(&thread, start_request("recovered-replay"))
        .unwrap();
    original
        .complete_turn(&thread, &created.turn_id, "answer".into())
        .unwrap();

    let recovered = ThreadController::with_store(store);
    recovered.recover_thread(&thread).unwrap();
    let replayed = recovered
        .start_turn(&thread, start_request("recovered-replay"))
        .unwrap();

    assert_eq!(replayed.disposition, StartTurnDisposition::Replayed);
    assert_eq!(replayed.turn_id, created.turn_id);
}

#[test]
fn interrupt_turn_is_a_retry_safe_typed_command() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "test");
    let turn = start_turn(&threads, &thread, "turn");
    let request = || InterruptTurnRequest {
        command_id: CommandId::new("interrupt").expect("test ID is non-empty"),
        expected_sequence: SequenceExpectation::Any,
        turn_id: turn.clone(),
    };

    let interrupted = threads.interrupt_turn(&thread, request()).unwrap();
    let replayed = threads.interrupt_turn(&thread, request()).unwrap();

    assert_eq!(
        interrupted.disposition,
        InterruptTurnDisposition::Interrupted
    );
    assert_eq!(replayed.disposition, InterruptTurnDisposition::Replayed);
    assert_eq!(
        threads.read_thread(&thread).unwrap().turns[0].status,
        TurnStatus::Interrupted
    );
}

#[test]
fn interrupt_tolerates_progress_only_within_the_target_turn() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "stop while executing");
    let before = threads.thread_sequence(&thread).unwrap();
    let turn = start_turn(&threads, &thread, "start");
    let call = threads
        .record_tool_call(
            &thread,
            &turn,
            RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("search").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .unwrap();
    let observed = threads.thread_sequence(&thread).unwrap();
    threads
        .record_tool_result(
            &thread,
            &turn,
            RecordToolResultRequest {
                tool_call_id: call.tool_call_id,
                output: ToolCallOutput::Success("result".into()),
            },
        )
        .unwrap();
    let current = threads.thread_sequence(&thread).unwrap();
    let interrupt = |sequence| {
        threads.interrupt_turn(
            &thread,
            InterruptTurnRequest {
                command_id: CommandId::new("stop").unwrap(),
                expected_sequence: SequenceExpectation::Exact(sequence),
                turn_id: turn.clone(),
            },
        )
    };
    for invalid in [before, current + 1] {
        assert!(matches!(
            interrupt(invalid),
            Err(CoreError::ThreadStore(
                ash_thread_store::ThreadStoreError::SequenceConflict { .. }
            ))
        ));
    }
    let stopped = interrupt(observed).unwrap();
    assert_eq!(stopped.sequence, current + 2);
    let next = start_turn(&threads, &thread, "next");
    assert_eq!(
        interrupt(observed).unwrap().disposition,
        InterruptTurnDisposition::Replayed
    );
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(
        snapshot.find_turn(&turn).unwrap().status,
        TurnStatus::Interrupted
    );
    assert_eq!(
        snapshot.find_turn(&next).unwrap().status,
        TurnStatus::Running
    );
}

#[test]
fn completed_turn_rejects_a_late_interrupt() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "test");
    let turn = start_turn(&threads, &thread, "turn");
    let running_sequence = threads.read_thread(&thread).unwrap().sequence;
    threads
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();
    let completed_sequence = threads.read_thread(&thread).unwrap().sequence;
    let interrupt = |sequence| {
        threads.interrupt_turn(
            &thread,
            InterruptTurnRequest {
                command_id: CommandId::new("late-interrupt").unwrap(),
                expected_sequence: SequenceExpectation::Exact(sequence),
                turn_id: turn.clone(),
            },
        )
    };

    assert!(matches!(
        interrupt(running_sequence),
        Err(CoreError::ThreadStore(
            ash_thread_store::ThreadStoreError::SequenceConflict { .. }
        ))
    ));
    assert!(matches!(
        interrupt(completed_sequence),
        Err(CoreError::InvalidTransition { .. })
    ));
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(snapshot.sequence, completed_sequence);
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
}

#[test]
fn recovery_finishes_cancelling_turns_with_unresolved_tool_calls() {
    for execution_started in [false, true] {
        let store = Arc::new(InMemoryThreadStore::default());
        let original = ThreadController::with_store(store.clone());
        let thread = create_thread(&original, "cancelling tools");
        let turn = start_turn(&original, &thread, "cancelled-tool-turn");
        let call = original
            .record_tool_call(
                &thread,
                &turn,
                RecordToolCallRequest {
                    tool_call_id: None,
                    name: ToolName::new("search").unwrap(),
                    arguments_json: "{}".into(),
                    binding: None,
                },
            )
            .unwrap();
        if execution_started {
            original
                .record_tool_execution_started(
                    &thread,
                    &turn,
                    RecordToolExecutionStart {
                        tool_call_id: call.tool_call_id.clone(),
                        action_digest: "action".into(),
                        policy_revision: "policy".into(),
                        authority: ash_protocol::ToolExecutionAuthority::Sandboxed,
                        expected_review_sequence: None,
                    },
                )
                .unwrap();
        }
        // Replay a valid rollout prefix left by a process that persisted cancellation first.
        let mut cancelling = store.load(&thread).unwrap().pop().unwrap();
        cancelling.event_id = ash_history::EventId("recover-cancellation".into());
        cancelling.sequence += 1;
        cancelling.command = None;
        cancelling.event = ThreadEvent::TurnCancelling {
            thread_id: thread.clone(),
            turn_id: turn.clone(),
        };
        let mut catalog = original.thread_catalog_record(&thread).unwrap();
        catalog.sequence = cancelling.sequence;
        store
            .append_batch(&ThreadEventBatch {
                history_index: None,
                history_prefixes: Vec::new(),
                batch_id: "recover-cancellation".into(),
                thread_id: thread.clone(),
                expected_sequence: cancelling.sequence - 1,
                events: vec![cancelling],
                catalog,
            })
            .unwrap();
        drop(original);

        let recovered = ThreadController::with_store(store);
        let before = recovered.read_thread(&thread).unwrap();
        assert_eq!(before.turns[0].status, TurnStatus::Cancelling);
        assert!(before.has_resumable_tool_continuation(&turn));
        let snapshot = recovered.recover_thread(&thread).unwrap();
        assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
        assert_eq!(snapshot.sequence, before.sequence + 1);
        assert_eq!(snapshot.items, before.items);
        assert_eq!(snapshot.started_tool_calls, before.started_tool_calls);
        assert!(
            !recovered
                .thread_catalog_record(&thread)
                .unwrap()
                .requires_startup_recovery
        );
        assert_eq!(
            recovered.recover_thread(&thread).unwrap().sequence,
            snapshot.sequence
        );
    }
}

#[test]
fn steering_is_ordered_retry_safe_and_recovers_without_duplicate_items() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "steering");
    let turn = start_turn(&threads, &thread, "steering-turn");
    let request = |command_id: &str, text: &str| SteerTurnRequest {
        command_id: CommandId::new(command_id).unwrap(),
        expected_sequence: SequenceExpectation::Any,
        turn_id: turn.clone(),
        input: vec![UserInput::Text { text: text.into() }],
    };

    let first = threads
        .steer_turn(&thread, request("steer-1", "first update"))
        .unwrap();
    let replayed = threads
        .steer_turn(&thread, request("steer-1", "first update"))
        .unwrap();
    let delivered = threads
        .mark_turn_steer_delivered(&thread, &turn, &CommandId::new("steer-1").unwrap())
        .unwrap();
    assert_eq!(
        threads
            .mark_turn_steer_delivered(&thread, &turn, &CommandId::new("steer-1").unwrap(),)
            .unwrap(),
        delivered
    );
    let second = threads
        .steer_turn(&thread, request("steer-2", "second update"))
        .unwrap();

    assert_eq!(first.disposition, SteerTurnDisposition::Steered);
    assert_eq!(replayed.disposition, SteerTurnDisposition::Replayed);
    assert_eq!(replayed.sequence, first.sequence);
    assert!(second.sequence > first.sequence);
    let snapshot = threads.read_thread(&thread).unwrap();
    let texts = snapshot
        .items
        .iter()
        .filter_map(|item| match item {
            ThreadItem::UserMessage { text, .. } => Some(text.clone()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(texts, ["hello", "first update", "second update"]);
    assert_eq!(
        snapshot
            .items
            .iter()
            .map(|item| item.client_id().unwrap().as_str())
            .collect::<Vec<_>>(),
        ["steering-turn", "steer-1", "steer-2"],
    );

    let recovered = ThreadController::with_store(store);
    recovered.recover_thread(&thread).unwrap();
    let recovered_replay = recovered
        .steer_turn(&thread, request("steer-1", "first update"))
        .unwrap();
    assert_eq!(recovered_replay.disposition, SteerTurnDisposition::Replayed);
    assert_eq!(
        recovered
            .read_thread(&thread)
            .unwrap()
            .items
            .iter()
            .map(|item| item.client_id().unwrap().as_str().to_owned())
            .collect::<Vec<_>>(),
        ["steering-turn", "steer-1", "steer-2"],
    );
    assert_eq!(
        recovered
            .read_thread(&thread)
            .unwrap()
            .steer_deliveries
            .get(&CommandId::new("steer-1").unwrap()),
        Some(&delivered)
    );
    assert_eq!(
        recovered
            .read_thread(&thread)
            .unwrap()
            .items
            .iter()
            .filter(|item| matches!(item, ThreadItem::UserMessage { text, .. } if text == "first update"))
            .count(),
        1
    );
}

#[test]
fn steering_accepts_interaction_waits_and_rejects_terminal_turns() {
    for (title, request) in [
        ("approval steering", approval_interaction()),
        ("user-input steering", user_input_interaction()),
    ] {
        let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
        let thread = create_thread(&threads, title);
        let turn = start_turn(&threads, &thread, title);
        threads
            .request_turn_interaction(
                &thread,
                &turn,
                RequestTurnInteraction {
                    request_id: RequestId::new(format!("request-{title}")).unwrap(),
                    item_id: None,
                    request,
                    deadline: None,
                },
            )
            .unwrap();
        threads
            .steer_turn(
                &thread,
                SteerTurnRequest {
                    command_id: CommandId::new(format!("steer-{title}")).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    turn_id: turn.clone(),
                    input: vec![UserInput::Text {
                        text: "remember this".into(),
                    }],
                },
            )
            .unwrap();
        let turn = threads
            .read_thread(&thread)
            .unwrap()
            .turns
            .into_iter()
            .find(|candidate| candidate.turn_id == turn)
            .unwrap();
        assert!(matches!(
            turn.status,
            TurnStatus::WaitingForApproval | TurnStatus::WaitingForUserInput
        ));
    }

    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "terminal steering");
    let turn = start_turn(&threads, &thread, "terminal-steering-turn");
    assert!(matches!(
        threads.steer_turn(
            &thread,
            SteerTurnRequest {
                command_id: CommandId::new("skill-steer").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn.clone(),
                input: vec![UserInput::Skill {
                    skill: ash_protocol::SkillRef::follow_latest(ash_protocol::SkillId::new(
                        ash_protocol::SkillSourceId::new("user:skill-source:test").unwrap(),
                        ash_protocol::SkillName::new("review").unwrap(),
                    )),
                }],
            }
        ),
        Err(CoreError::InvalidInput(message)) if message.contains("frozen Skill")
    ));
    threads
        .complete_turn(&thread, &turn, "done".into())
        .unwrap();
    assert!(matches!(
        threads.steer_turn(
            &thread,
            SteerTurnRequest {
                command_id: CommandId::new("late-steer").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn,
                input: vec![UserInput::Text {
                    text: "too late".into()
                }],
            }
        ),
        Err(CoreError::InvalidInput(message)) if message.contains("Completed")
    ));
}

#[test]
fn thread_projections_preserve_interleaved_item_order_and_empty_turns() {
    let writer = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&writer, "interleaved");
    let first = start_turn(&writer, &thread, "first");
    writer
        .complete_turn(&thread, &first, "done".into())
        .unwrap();
    let empty = start_turn(&writer, &thread, "empty");
    writer
        .complete_turn(&thread, &empty, "done".into())
        .unwrap();
    let last = start_turn(&writer, &thread, "last");
    let mut snapshot = writer.read_thread(&thread).unwrap();
    let message = |turn: &TurnId, id: &str| ThreadItem::AgentMessage {
        item_id: ash_protocol::ItemId::new(id).unwrap(),
        turn_id: turn.clone(),
        text: id.to_owned(),
        citations: None,
        phase: None,
    };
    snapshot.items = vec![
        message(&last, "a"),
        message(&first, "b"),
        message(&last, "c"),
    ];
    let public = snapshot.public_thread();
    assert_eq!(public.turns[0].items, [message(&first, "b")]);
    assert!(public.turns[1].items.is_empty());
    assert_eq!(
        public.turns[2].items,
        [message(&last, "a"), message(&last, "c")]
    );
    let view = core_api::ThreadView::from(snapshot);
    assert_eq!(view.public_thread(), public);
    assert_eq!(
        view.public_thread_with_latest_turns(2).turns,
        public.turns[1..]
    );
}

#[test]
fn tool_execution_start_projects_into_live_and_recovered_history() {
    let store = Arc::new(InMemoryThreadStore::default());
    let writer = ThreadController::with_store(store.clone());
    let thread = create_thread(&writer, "silent tool");
    let older = start_turn(&writer, &thread, "older");
    writer
        .complete_turn(&thread, &older, "done".into())
        .unwrap();
    let turn = start_turn(&writer, &thread, "running");
    let call = writer
        .record_tool_call(
            &thread,
            &turn,
            RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("silent").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .unwrap();
    let window = ash_thread_store::ThreadHistoryWindow::Latest {
        turn_limit: std::num::NonZeroU32::new(1).unwrap(),
    };
    assert_eq!(
        writer
            .read_thread_history(&thread, &window)
            .unwrap()
            .thread
            .turns[0]
            .started_tool_call_ids,
        Some(Vec::new())
    );
    writer
        .record_tool_execution_started(
            &thread,
            &turn,
            RecordToolExecutionStart {
                tool_call_id: call.tool_call_id.clone(),
                action_digest: "action".into(),
                policy_revision: "policy".into(),
                authority: ash_protocol::ToolExecutionAuthority::Sandboxed,
                expected_review_sequence: None,
            },
        )
        .unwrap();
    let snapshot = writer.read_thread(&thread).unwrap();
    let public = snapshot.public_thread();
    assert_eq!(public.turns[0].started_tool_call_ids, Some(Vec::new()));
    assert_eq!(
        public.turns[1].started_tool_call_ids,
        Some(vec![call.tool_call_id.clone()])
    );
    let view = core_api::ThreadView::from(snapshot);
    assert_eq!(view.public_thread(), public);
    assert_eq!(
        view.public_thread_with_latest_turns(1).turns,
        public.turns[1..]
    );
    assert!(view.public_thread_with_latest_turns(0).turns.is_empty());
    assert_eq!(view.public_thread_with_latest_turns(usize::MAX), public);
    // History indexing must advance for execution facts even when no Turn or Item text changes.
    assert_eq!(
        writer
            .read_thread_history(&thread, &window)
            .unwrap()
            .thread
            .turns,
        public.turns[1..]
    );
    drop(writer);
    let reader = ThreadController::with_store(store);
    assert_eq!(reader.read_thread(&thread).unwrap().public_thread(), public);
    assert_eq!(
        reader
            .read_thread_history(&thread, &window)
            .unwrap()
            .thread
            .turns,
        public.turns[1..]
    );
    let mut legacy = serde_json::to_value(&public.turns[1]).unwrap();
    legacy.as_object_mut().unwrap().remove("startedToolCallIds");
    assert_eq!(
        serde_json::from_value::<ash_protocol::Turn>(legacy)
            .unwrap()
            .started_tool_call_ids,
        None
    );
}

#[test]
fn durable_projection_contains_messages_tools_and_session_identity() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "test");
    let turn = start_turn(&original, &thread, "items");
    let call = original
        .record_tool_call(
            &thread,
            &turn,
            RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("search").expect("test tool name is valid"),
                arguments_json: r#"{"query":"ash"}"#.into(),
                binding: None,
            },
        )
        .unwrap();
    original
        .record_tool_result(
            &thread,
            &turn,
            RecordToolResultRequest {
                tool_call_id: call.tool_call_id,
                output: ToolCallOutput::Success("result".into()),
            },
        )
        .unwrap();
    original
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();

    let snapshot = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(
        snapshot.public_thread().session_id,
        SessionId::new("session_1").expect("test ID is non-empty")
    );
    assert!(matches!(
        &snapshot.items[0],
        ThreadItem::UserMessage { text, .. } if text == "hello"
    ));
    assert!(matches!(
        &snapshot.items[1],
        ThreadItem::ToolCall { name, .. } if name.as_str() == "search"
    ));
    assert!(matches!(
        &snapshot.items[2],
        ThreadItem::ToolResult {
            text,
            is_error: false,
            ..
        } if text == "result"
    ));
}

#[test]
fn repeated_tool_failures_persist_one_reminder_and_recover_as_a_stable_failure() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "tool repetition");
    let turn = start_turn(&original, &thread, "tool-repetition");

    for index in 1..=5 {
        let call = original
            .record_tool_call(
                &thread,
                &turn,
                RecordToolCallRequest {
                    tool_call_id: Some(ToolCallId::new(format!("repeat-{index}")).unwrap()),
                    name: ToolName::new("search").unwrap(),
                    arguments_json: if index % 2 == 0 {
                        r#"{"limit":5,"query":"ash"}"#.into()
                    } else {
                        r#"{"query":"ash","limit":5}"#.into()
                    },
                    binding: None,
                },
            )
            .unwrap();
        let result = original
            .record_tool_result(
                &thread,
                &turn,
                RecordToolResultRequest {
                    tool_call_id: call.tool_call_id,
                    output: ToolCallOutput::Failure("search failed".into()),
                },
            )
            .unwrap();
        assert_eq!(
            matches!(
                result.item,
                ThreadItem::ToolResult { ref text, .. }
                    if text.contains(crate::tool_failure_streak::TOOL_REPETITION_REMINDER)
            ),
            index == 3
        );
    }

    let snapshot = original.read_thread(&thread).unwrap();
    assert_eq!(snapshot.turns[0].status, crate::TurnStatus::Running);
    assert_eq!(
        snapshot
            .items
            .iter()
            .filter(|item| matches!(
                item,
                ThreadItem::ToolResult { text, .. }
                    if text.contains(crate::tool_failure_streak::TOOL_REPETITION_REMINDER)
            ))
            .count(),
        1
    );

    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(recovered.turns[0].status, crate::TurnStatus::Failed);
    assert_eq!(
        recovered.turns[0].failure.as_ref().map(|error| error.code),
        Some(StableTurnErrorCode::ToolRepetition)
    );
}

#[test]
fn tool_image_content_is_prepared_before_it_becomes_durable() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = ThreadController::with_store(store.clone());
    let thread = create_thread(&original, "tool image");
    let turn = start_turn(&original, &thread, "tool-image");
    let call = original
        .record_tool_call(
            &thread,
            &turn,
            RecordToolCallRequest {
                tool_call_id: Some(
                    ToolCallId::new("tool-image-call").expect("test tool call ID is non-empty"),
                ),
                name: ToolName::new("image-tool").expect("test tool name is valid"),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .unwrap();

    original
        .record_tool_result(
            &thread,
            &turn,
            RecordToolResultRequest {
                tool_call_id: call.tool_call_id,
                output: ToolCallOutput::SuccessContent(vec![
                    ash_protocol::ContentPart::Text("before".into()),
                    ash_protocol::ContentPart::ImageUrl {
                        url: crate::test_image::one_pixel_png_data_url(),
                        detail: ash_protocol::ImageDetail::High,
                    },
                ]),
            },
        )
        .unwrap();

    let snapshot = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert!(matches!(
        &snapshot.items[2],
        ThreadItem::ToolResult {
            content: Some(content),
            ..
        } if matches!(content.as_slice(), [
            ash_protocol::ContentPart::Text(text),
            ash_protocol::ContentPart::ImageAttachment { .. },
        ] if text == "before")
    ));
}

#[test]
fn start_turn_persists_ordered_text_and_normalized_image_attachment_items() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "image");
    let image_url = crate::test_image::one_pixel_png_data_url();

    let result = threads
        .start_turn(
            &thread,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("image-turn").expect("test ID is non-empty"),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![
                    UserInput::Text {
                        text: "describe".into(),
                    },
                    UserInput::Image {
                        url: image_url.clone(),
                    },
                ],
            },
        )
        .unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();

    assert!(matches!(
        &snapshot.items[0],
        ThreadItem::UserMessage { turn_id, text, .. }
            if turn_id == &result.turn_id && text == "describe"
    ));
    assert!(
        snapshot
            .items
            .iter()
            .all(|item| { item.client_id() == Some(&CommandId::new("image-turn").unwrap()) })
    );
    assert!(matches!(
        &snapshot.items[1],
        ThreadItem::UserImageAttachment { turn_id, attachment, .. }
            if turn_id == &result.turn_id
                && threads.attachments().verify(attachment).is_ok()
    ));
    assert!(matches!(
        &snapshot.commands[0].receipt.command,
        ash_protocol::ThreadCommand::StartTurn { input, .. }
            if matches!(input[1], UserInput::ImageAttachment { .. })
    ));
}

#[test]
fn update_plan_is_idempotent_and_recovers_as_canonical_turn_state() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "plan");
    let turn = start_turn(&threads, &thread, "plan-turn");
    let plan = PlanUpdate {
        explanation: Some("Implement S3".into()),
        steps: vec![
            PlanStep {
                step: "Implement".into(),
                status: PlanStepStatus::InProgress,
            },
            PlanStep {
                step: "Verify".into(),
                status: PlanStepStatus::Pending,
            },
        ],
    };

    let changed = threads.update_plan(&thread, &turn, plan.clone()).unwrap();
    assert_eq!(changed.disposition, UpdatePlanDisposition::Changed);
    let unchanged = threads.update_plan(&thread, &turn, plan.clone()).unwrap();
    assert_eq!(unchanged.disposition, UpdatePlanDisposition::Unchanged);
    assert_eq!(unchanged.sequence, changed.sequence);

    let recovered = ThreadController::with_store(store)
        .recover_thread(&thread)
        .unwrap();
    assert_eq!(recovered.turns[0].plan.as_ref(), Some(&plan));
    assert!(matches!(
        recovered.public_thread().turns[0].plan.as_ref(),
        Some(projected) if projected == &plan
    ));
}

#[derive(Default)]
struct LifecycleLog(Mutex<Vec<(u64, ash_extension_api::ThreadLifecycle)>>);
impl ash_extension_api::LifecycleObserver for LifecycleLog {
    fn thread_changed(
        &self,
        context: ash_extension_api::ThreadContext<'_>,
        event: &ash_extension_api::ThreadLifecycle,
    ) {
        self.0
            .lock()
            .unwrap()
            .push((context.sequence, event.clone()));
    }
    fn config_changed(&self, _: u64) {}
}

#[test]
fn extension_lifecycle_observes_commits_without_replaying_reads() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    let log = Arc::new(LifecycleLog::default());
    let mut builder = ash_extension_api::ExtensionRegistryBuilder::new();
    builder.lifecycle_observer("test", log.clone());
    controller
        .install_extensions(Arc::new(builder.build()))
        .unwrap();
    let thread_id = create_thread(&controller, "lifecycle");
    let start = controller
        .start_turn(&thread_id, start_request("lifecycle-turn"))
        .unwrap();
    controller
        .complete_turn(&thread_id, &start.turn_id, "done".into())
        .unwrap();
    let events = log.0.lock().unwrap().clone();
    assert_eq!(
        events.first().unwrap().1,
        ash_extension_api::ThreadLifecycle::Created
    );
    assert!(events.iter().any(|(_,event)| matches!(event,ash_extension_api::ThreadLifecycle::TurnCompleted(id) if id==&start.turn_id)));
    assert!(events.windows(2).all(|pair| pair[0].0 < pair[1].0));
    controller.read_thread(&thread_id).unwrap();
    controller
        .start_turn(&thread_id, start_request("lifecycle-turn"))
        .unwrap();
    assert_eq!(*log.0.lock().unwrap(), events);
}

#[test]
fn agent_bindings_cannot_change_through_catalog_backfill() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread_id = create_thread(&threads, "agent-binding");
    let original = threads.thread_catalog_record(&thread_id).unwrap();
    let mut changed = original.clone();
    changed.binding.agent_id = ash_protocol::AgentId::new("different-agent").unwrap();
    assert!(store.backfill_catalog(&changed).is_err());
    assert_eq!(
        agent_graph_store::AgentGraphStore::read_thread_binding(store.as_ref(), &thread_id)
            .unwrap(),
        Some(original.binding)
    );
    assert!(
        agent_graph_store::AgentGraphStore::read_agent(store.as_ref(), &changed.binding.agent_id)
            .unwrap()
            .is_none()
    );
}

#[test]
fn audio_admission_is_durable_recoverable_and_rejects_forged_metadata_before_commit() {
    let root = tempfile::tempdir().unwrap();
    let open = || {
        Arc::new(ash_attachments::Attachments::new(Arc::new(
            attachment_store::FileAttachmentStore::open(root.path()).unwrap(),
        )))
    };
    let attachments = open();
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store_and_attachments(store.clone(), attachments.clone());
    let thread = create_thread(&threads, "audio");
    let audio = audio::load_bytes(
        include_bytes!("../../utils/audio/tests/fixtures/tone.wav")
            .as_slice()
            .into(),
        audio::AudioFormat::Wav,
    )
    .unwrap();
    let mut request = start_request("audio");
    request.input = vec![UserInput::Audio {
        url: audio.data_url(),
    }];
    let started = threads.start_turn(&thread, request).unwrap();
    threads
        .complete_turn(&thread, &started.turn_id, "heard".into())
        .unwrap();
    let original = threads.read_thread(&thread).unwrap();
    let attachment = original
        .items
        .iter()
        .find_map(|item| match item {
            ThreadItem::UserAudioAttachment { attachment, .. } => Some(attachment.clone()),
            _ => None,
        })
        .unwrap();
    assert!(
        !serde_json::to_string(&original.public_thread())
            .unwrap()
            .contains("data:audio")
    );
    drop(threads);
    drop(attachments);
    let recovered = ThreadController::with_store_and_attachments(store, open());
    let snapshot = recovered.recover_thread(&thread).unwrap();
    assert_eq!(snapshot.items, original.items);
    assert!(
        recovered
            .attachments()
            .materialize_audio_data_url(&attachment)
            .unwrap()
            .starts_with("data:audio/wav;base64,")
    );
    let before = recovered.read_thread(&thread).unwrap().sequence;
    let mut forged = attachment;
    forged.duration_ms += 1;
    let mut invalid = start_request("forged-audio");
    invalid.input = vec![UserInput::AudioAttachment { attachment: forged }];
    assert!(recovered.start_turn(&thread, invalid).is_err());
    assert_eq!(recovered.read_thread(&thread).unwrap().sequence, before);
}

#[test]
fn invalid_tool_audio_does_not_commit_a_result_and_the_call_can_still_finish() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "tool audio");
    let turn = start_turn(&threads, &thread, "tool-audio");
    let call = threads
        .record_tool_call(
            &thread,
            &turn,
            RecordToolCallRequest {
                tool_call_id: Some(ToolCallId::new("audio-call").unwrap()),
                name: ToolName::new("audio-tool").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .unwrap();
    let before = threads.read_thread(&thread).unwrap().sequence;
    assert!(
        threads
            .record_tool_result(
                &thread,
                &turn,
                RecordToolResultRequest {
                    tool_call_id: call.tool_call_id.clone(),
                    output: ToolCallOutput::SuccessContent(vec![
                        ash_protocol::ContentPart::AudioUrl {
                            url: "data:audio/wav;base64,AA==".into()
                        }
                    ]),
                }
            )
            .is_err()
    );
    assert_eq!(threads.read_thread(&thread).unwrap().sequence, before);
    let url = audio::load_bytes(
        include_bytes!("../../utils/audio/tests/fixtures/tone.wav")
            .as_slice()
            .into(),
        audio::AudioFormat::Wav,
    )
    .unwrap()
    .data_url();
    threads
        .record_tool_result(
            &thread,
            &turn,
            RecordToolResultRequest {
                tool_call_id: call.tool_call_id,
                output: ToolCallOutput::SuccessContent(vec![ash_protocol::ContentPart::AudioUrl {
                    url,
                }]),
            },
        )
        .unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    assert!(
        matches!(&snapshot.items[2], ThreadItem::ToolResult { content: Some(content), .. } if matches!(content.as_slice(), [ash_protocol::ContentPart::AudioAttachment { .. }]))
    );
}

#[test]
fn advisor_chat_inheritance_freezes_each_chats_model_and_effort() {
    let controller = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let preference: ash_protocol::AdvisorConfig = serde_json::from_value(serde_json::json!({
        "enabled": true, "maxCalls": 7, "maxOutputTokens": 8192
    }))
    .unwrap();
    for (name, effort) in [
        ("first", ash_protocol::ReasoningEffort::High),
        ("second", ash_protocol::ReasoningEffort::Low),
    ] {
        let id = create_thread(&controller, name);
        let model = ModelRef {
            provider: ProviderId::new("test").unwrap(),
            model: ModelId::new(name).unwrap(),
        };
        let mut request = start_request(name);
        request.model = Some(model.clone());
        request.reasoning_effort = Some(effort);
        request.advisor = Some(preference.clone());
        controller.start_turn(&id, request).unwrap();
        let snapshot = controller.read_thread(&id).unwrap();
        let frozen = snapshot.turns[0].advisor.as_ref().unwrap();
        assert_eq!(frozen.model.as_ref(), Some(&model));
        assert_eq!(frozen.reasoning_effort, Some(effort));
        assert_eq!((frozen.max_calls, frozen.max_output_tokens), (7, 8192));
    }
    assert_eq!(preference.model, None);
}

#[test]
fn advisor_selection_is_retry_safe_and_inherited_at_the_fork_boundary() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    let id = create_thread(&controller, "advisor");
    let before = controller.read_thread(&id).unwrap();
    let command = CommandId::new("advisor-selection").unwrap();
    let config = ash_protocol::AdvisorConfig::new(ModelRef {
        provider: ProviderId::new("test").unwrap(),
        model: ModelId::new("advisor").unwrap(),
    });
    let selection = ash_protocol::AdvisorSelection::Model { config };
    let sequence = controller
        .configure_advisor(
            &id,
            command.clone(),
            SequenceExpectation::Exact(before.sequence),
            selection.clone(),
        )
        .unwrap();
    assert_eq!(
        controller
            .configure_advisor(
                &id,
                command.clone(),
                SequenceExpectation::Exact(before.sequence),
                selection.clone()
            )
            .unwrap(),
        sequence
    );
    assert_eq!(
        controller.configure_advisor(
            &id,
            command,
            SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Off
        ),
        Err(CoreError::CommandConflict)
    );
    let branch = controller
        .create_forked_thread(CreateForkedThreadRequest {
            session_id: before.session_id,
            thread_id: ThreadId::new("advisor-branch").unwrap(),
            title: "branch".into(),
            source_thread_id: id.clone(),
            source_sequence: sequence,
        })
        .unwrap();
    assert_eq!(branch.advisor, selection);
    controller
        .configure_advisor(
            &id,
            CommandId::new("advisor-off").unwrap(),
            SequenceExpectation::Exact(sequence),
            ash_protocol::AdvisorSelection::Off,
        )
        .unwrap();
    let recovered = ThreadController::with_store(store);
    assert_eq!(
        recovered.read_thread(&id).unwrap().advisor,
        ash_protocol::AdvisorSelection::Off
    );
    assert_eq!(
        recovered.read_thread(&branch.thread_id).unwrap().advisor,
        selection
    );
}

#[test]
fn model_identity_migration_catalog_covers_all_resumable_selections() {
    let controller = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let id = create_thread(&controller, "migration-selections");
    controller
        .start_turn(&id, start_request("selection-turn"))
        .unwrap();
    let mut snapshot = controller.read_thread(&id).unwrap();
    let model = |provider: &str| {
        ModelRef::new(
            ProviderId::new(provider).unwrap(),
            ModelId::new("model").unwrap(),
        )
    };
    let instructions = |provider: &str| {
        ash_prompts::AGENT_INSTRUCTIONS
            .freeze()
            .with_model_guidance(ash_protocol::ModelInstructionSelection::Generic {
                model: Some(model(provider)),
            })
    };
    snapshot.agent = Some(ash_protocol::AgentConfiguration {
        role: Some(ash_protocol::AgentRoleSnapshot {
            name: "role".into(),
            instructions: "role".into(),
            model: Some(model("role-provider")),
            definition: None,
        }),
        capability_scope: ash_protocol::AgentCapabilityScope {
            tools: Vec::new(),
            delegation_tools: Vec::new(),
            skills: Vec::new(),
        },
        base_instructions: Some(instructions("agent-instructions-provider")),
    });
    snapshot.advisor = ash_protocol::AdvisorSelection::Model {
        config: ash_protocol::AdvisorConfig::new(model("thread-advisor-provider")),
    };
    snapshot.turns[0].model = Some(model("turn-provider"));
    snapshot.turns[0].advisor = Some(ash_protocol::AdvisorConfig::new(model(
        "turn-advisor-provider",
    )));
    snapshot.turns[0].instructions = Some(instructions("turn-instructions-provider"));
    let all: std::collections::BTreeSet<_> = [
        "role-provider",
        "agent-instructions-provider",
        "thread-advisor-provider",
        "turn-provider",
        "turn-advisor-provider",
        "turn-instructions-provider",
    ]
    .into_iter()
    .map(|id| ProviderId::new(id).unwrap())
    .collect();
    for status in [
        TurnStatus::Created,
        TurnStatus::Running,
        TurnStatus::WaitingForApproval,
        TurnStatus::WaitingForUserInput,
        TurnStatus::WaitingForCapability,
        TurnStatus::Cancelling,
    ] {
        snapshot.turns[0].status = status;
        assert_eq!(
            crate::thread_reducer::resumable_model_providers(&snapshot),
            all
        );
        let mut migrated = snapshot.clone();
        let mapping = all
            .iter()
            .cloned()
            .map(|old| (old, ProviderId::new("current-provider").unwrap()))
            .collect();
        crate::thread_reducer::migrate_model_providers(&mut migrated, &mapping);
        assert_eq!(
            crate::thread_reducer::resumable_model_providers(&migrated),
            [ProviderId::new("current-provider").unwrap()]
                .into_iter()
                .collect()
        );
    }
    let future: std::collections::BTreeSet<_> = [
        "role-provider",
        "agent-instructions-provider",
        "thread-advisor-provider",
    ]
    .into_iter()
    .map(|id| ProviderId::new(id).unwrap())
    .collect();
    for status in [
        TurnStatus::Completed,
        TurnStatus::Failed,
        TurnStatus::Interrupted,
    ] {
        snapshot.turns[0].status = status;
        assert_eq!(
            crate::thread_reducer::resumable_model_providers(&snapshot),
            future
        );
    }
}

#[test]
fn model_identity_migration_keeps_unaffected_history_unloaded() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    create_thread(&controller, "migration-empty");
    let completed = create_thread(&controller, "migration-completed");
    let current = create_thread(&controller, "migration-current");
    let old = ProviderId::new("legacy-provider").unwrap();
    let new = ProviderId::new("current-provider").unwrap();
    for (thread, provider) in [(&completed, old.clone()), (&current, new.clone())] {
        let mut request = start_request(thread.as_str());
        request.model = Some(ModelRef::new(provider, ModelId::new("test-model").unwrap()));
        let turn = controller.start_turn(thread, request).unwrap().turn_id;
        if thread == &completed {
            controller
                .complete_turn(thread, &turn, "done".into())
                .unwrap();
        }
    }
    let events = store.events();
    drop(controller);

    let reopened = ThreadController::with_store(store.clone());
    reopened
        .migrate_model_providers(&[(old, new)].into_iter().collect())
        .unwrap();
    assert!(reopened.list_loaded_threads().unwrap().is_empty());
    assert_eq!(store.events(), events);
}

#[test]
fn model_identity_migration_replays_once_and_preserves_completed_turns() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    let thread = create_thread(&controller, "migration");
    let old = ModelRef {
        provider: ProviderId::new("bigmodel-coding-plan").unwrap(),
        model: ModelId::new("glm-5.1").unwrap(),
    };
    let mut completed = start_request("completed");
    completed.model = Some(old.clone());
    let turn = controller.start_turn(&thread, completed).unwrap().turn_id;
    controller
        .complete_turn(&thread, &turn, "historical answer".into())
        .unwrap();
    controller
        .configure_advisor(
            &thread,
            CommandId::new("advisor").unwrap(),
            SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Model {
                config: ash_protocol::AdvisorConfig::new(old.clone()),
            },
        )
        .unwrap();
    let mut pending = start_request("pending");
    pending.model = Some(old.clone());
    controller.start_turn(&thread, pending).unwrap();
    let before = controller.read_thread(&thread).unwrap();
    let mapping = [(old.provider.clone(), ProviderId::new("zai").unwrap())]
        .into_iter()
        .collect();
    controller.migrate_model_providers(&mapping).unwrap();
    let after = controller.read_thread(&thread).unwrap();
    assert_eq!(after.sequence, before.sequence + 1);
    assert_eq!(after.turns[0], before.turns[0]);
    assert_eq!(after.items, before.items);
    assert_eq!(
        after.turns[1].model.as_ref().unwrap().provider.as_str(),
        "zai"
    );
    assert!(
        matches!(&after.advisor, ash_protocol::AdvisorSelection::Model { config }
        if config.model.as_ref().is_some_and(|model| model.provider.as_str() == "zai"))
    );
    let reopened = ThreadController::with_store(store);
    reopened.migrate_model_providers(&mapping).unwrap();
    assert!(reopened.list_loaded_threads().unwrap().is_empty());
    assert_eq!(reopened.read_thread(&thread).unwrap(), after);
    assert_eq!(
        reopened.read_thread(&thread).unwrap().sequence,
        after.sequence
    );
}

#[test]
fn session_catalog_uses_root_model_even_when_a_child_uses_a_different_model() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let session_id = SessionId::new("model-session").unwrap();
    let root = ThreadId::new(session_id.as_str()).unwrap();
    let child = ThreadId::new("child-model").unwrap();
    for thread_id in [&root, &child] {
        threads
            .create_thread(CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new(format!("agent-{thread_id}")).unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                title: thread_id.to_string(),
            })
            .unwrap();
    }
    let model = ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("openai").unwrap(),
        ash_protocol::ModelId::new("root-model").unwrap(),
    );
    for (thread_id, name) in [(&root, "root-model"), (&child, "child-model")] {
        let mut request = start_request(&format!("turn-{name}"));
        request.model = Some(ash_protocol::ModelRef::new(
            ash_protocol::ProviderId::new("openai").unwrap(),
            ash_protocol::ModelId::new(name).unwrap(),
        ));
        let turn = threads.start_turn(thread_id, request).unwrap();
        threads
            .complete_turn(thread_id, &turn.turn_id, "done".into())
            .unwrap();
    }
    assert_eq!(
        threads.list_sessions().unwrap()[0].model,
        Some(model.clone())
    );
    drop(threads);
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened
            .read_session_catalog(&session_id)
            .unwrap()
            .unwrap()
            .model,
        Some(model)
    );
}

#[test]
fn passive_branch_management_follows_wait_stop_completion_and_failure() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "branch management");
    let session_id = SessionId::new("session_1").unwrap();
    let assert_status = |status| {
        let record = threads.thread_catalog_record(&thread).unwrap();
        let session = threads.read_session_catalog(&session_id).unwrap().unwrap();
        assert_eq!(record.manager.status, status);
        assert_eq!(record.thread.manager, None);
        assert_eq!(session.threads[0].manager, Some(record.manager));
    };
    assert_status(ash_protocol::SessionManagerStatus::Idle);
    let turn = start_turn(&threads, &thread, "management-wait");
    assert_status(ash_protocol::SessionManagerStatus::Working);
    threads
        .request_turn_interaction(
            &thread,
            &turn,
            RequestTurnInteraction {
                request_id: RequestId::new("management-question").unwrap(),
                item_id: None,
                request: user_input_interaction(),
                deadline: None,
            },
        )
        .unwrap();
    assert_status(ash_protocol::SessionManagerStatus::NeedsInput);
    threads
        .interrupt_turn(
            &thread,
            InterruptTurnRequest {
                command_id: CommandId::new("management-stop").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn,
            },
        )
        .unwrap();
    assert_status(ash_protocol::SessionManagerStatus::Stopped);
    let turn = start_turn(&threads, &thread, "management-complete");
    threads
        .complete_turn(&thread, &turn, "done".into())
        .unwrap();
    assert_status(ash_protocol::SessionManagerStatus::ReadyForReview);
    let turn = start_turn(&threads, &thread, "management-fail");
    threads
        .fail_turn(&thread, &turn, StableTurnError::model_invocation_failed())
        .unwrap();
    assert_status(ash_protocol::SessionManagerStatus::Failed);
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.read_session_catalog(&session_id).unwrap(),
        threads.read_session_catalog(&session_id).unwrap()
    );
}

#[test]
fn hook_observations_recover_without_execution_or_model_visible_items() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "Hooks");
    let turn = start_turn(&threads, &thread, "hook-turn");
    let scope = core_api::HookEventScope::Turn {
        session_id: SessionId::new("session_1").unwrap(),
        thread_id: thread.clone(),
        turn_id: turn.clone(),
    };
    let run = ash_protocol::HookRunRecord {
        run_id: "hook-run".into(),
        hook_id: "user:hook:test".into(),
        event: ash_protocol::HookEvent::PreToolUse,
        status: ash_protocol::HookRunStatus::Running,
        started_at_unix_ms: 1,
        duration_ms: 0,
        turn_id: Some(turn.clone()),
        tool_call_id: Some(ToolCallId::new("tool").unwrap()),
        tool_name: Some("shell-command".into()),
    };
    let before = threads.read_thread(&thread).unwrap().items;
    let mut mismatched = run.clone();
    mismatched.turn_id = None;
    assert!(matches!(
        threads.record_hook_run(&scope, &mismatched, None),
        Err(CoreError::InvalidInput(_))
    ));
    threads.record_hook_run(&scope, &run, None).unwrap();
    assert_eq!(threads.read_thread(&thread).unwrap().items, before);
    drop(threads);
    let restored = ThreadController::with_store(store);
    let recovered = restored.recover_thread(&thread).unwrap();
    assert_eq!(recovered.hook_runs[0].run_id, run.run_id);
    assert!(matches!(
        recovered.hook_runs[0].status,
        ash_protocol::HookRunStatus::Cancelled { .. }
    ));
    assert_eq!(recovered.items, before);
    let sequence = recovered.sequence;
    assert_eq!(restored.recover_thread(&thread).unwrap().sequence, sequence);
    assert!(
        !restored
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );
}

#[test]
fn session_hook_without_a_turn_requires_recovery_until_its_completion() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "Session Hooks");
    let scope = core_api::HookEventScope::Session {
        session_id: SessionId::new("session_1").unwrap(),
    };
    let run = ash_protocol::HookRunRecord {
        run_id: "session-hook".into(),
        hook_id: "user:hook:test".into(),
        event: ash_protocol::HookEvent::SessionStart,
        status: ash_protocol::HookRunStatus::Running,
        started_at_unix_ms: 1,
        duration_ms: 0,
        turn_id: None,
        tool_call_id: None,
        tool_name: None,
    };
    threads.record_hook_run(&scope, &run, None).unwrap();
    assert!(
        threads
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );
    drop(threads);
    let restored = ThreadController::with_store(store);
    assert!(matches!(
        restored.recover_thread(&thread).unwrap().hook_runs[0].status,
        ash_protocol::HookRunStatus::Cancelled { .. }
    ));
    assert!(
        !restored
            .thread_catalog_record(&thread)
            .unwrap()
            .requires_startup_recovery
    );
}

#[test]
fn hook_logs_do_not_invalidate_auto_review_but_concurrent_execution_facts_do() {
    for changed in [false, true] {
        let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
        let thread = create_thread(&threads, "review");
        let turn = start_turn(&threads, &thread, "review-turn");
        let call = threads
            .record_tool_call(
                &thread,
                &turn,
                RecordToolCallRequest {
                    tool_call_id: None,
                    name: ToolName::new("shell-command").unwrap(),
                    arguments_json: "{}".into(),
                    binding: None,
                },
            )
            .unwrap();
        let reviewed_sequence = threads.read_thread(&thread).unwrap().sequence;
        let scope = core_api::HookEventScope::Turn {
            session_id: SessionId::new("session_1").unwrap(),
            thread_id: thread.clone(),
            turn_id: turn.clone(),
        };
        let mut run = ash_protocol::HookRunRecord {
            run_id: "review-hook".into(),
            hook_id: "user:hook:test".into(),
            event: ash_protocol::HookEvent::PreToolUse,
            status: ash_protocol::HookRunStatus::Running,
            started_at_unix_ms: 1,
            duration_ms: 0,
            turn_id: Some(turn.clone()),
            tool_call_id: Some(call.tool_call_id.clone()),
            tool_name: Some("shell-command".into()),
        };
        threads.record_hook_run(&scope, &run, None).unwrap();
        run.status = ash_protocol::HookRunStatus::Continued;
        threads.record_hook_run(&scope, &run, None).unwrap();
        if changed {
            threads
                .record_agent_message(&thread, &turn, "concurrent execution fact".into())
                .unwrap();
        }
        let result = threads.record_tool_execution_started(
            &thread,
            &turn,
            RecordToolExecutionStart {
                tool_call_id: call.tool_call_id.clone(),
                action_digest: "action".into(),
                policy_revision: "policy".into(),
                authority: ash_protocol::ToolExecutionAuthority::AutoReviewed {
                    assessment_id: "review".into(),
                },
                expected_review_sequence: Some(reviewed_sequence),
            },
        );
        if changed {
            assert!(matches!(result, Err(CoreError::ReviewContextChanged)));
        } else {
            result.unwrap();
            assert!(
                threads
                    .read_thread(&thread)
                    .unwrap()
                    .started_tool_calls
                    .contains(&call.tool_call_id)
            );
        }
    }
}

#[test]
fn thread_history_replay_uses_bounded_ranges_and_a_fixed_tail() {
    let store = Arc::new(PerThreadBlockingStore::default());
    let writer = Arc::new(ThreadController::with_store(store.inner.clone()));
    let thread_id = ThreadId::new("history-replay").unwrap();
    let session_id = SessionId::new(thread_id.as_str()).unwrap();
    writer
        .create_thread(CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("replay-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Replay".into(),
            execution_target: None,
        })
        .unwrap();
    for _ in 0..300 {
        writer.archive_thread(&thread_id).unwrap();
        writer.restore_session(&session_id).unwrap();
    }
    let events = store.inner.events();
    let tail = events.last().unwrap().sequence;
    let expected = events
        .into_iter()
        .skip(1)
        .map(|event| ash_protocol::ThreadUpdateEnvelope {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            durable_sequence: event.sequence,
            recorded_at_unix_ms: event.message_timestamp(),
            stream_cursor: None,
            update: ash_protocol::ThreadUpdate::Committed { event: event.event },
        })
        .collect::<Vec<_>>();
    let advancing = writer.clone();
    let advancing_id = thread_id.clone();
    *store.on_range.lock().unwrap() = Some(Box::new(move || {
        advancing.archive_thread(&advancing_id).unwrap();
    }));
    let reader = ThreadController::with_stores(
        store.clone(),
        store.inner.clone(),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    assert_eq!(
        reader.thread_updates_after(&thread_id, 1).unwrap(),
        expected
    );
    assert_eq!(
        *store.range_reads.lock().unwrap(),
        vec![(1, 500), (501, 100)]
    );
    assert_eq!(store.full_reads.load(Ordering::Relaxed), 0);
    let next = reader.thread_updates_after(&thread_id, tail).unwrap();
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].durable_sequence, tail + 1);
    assert!(matches!(
        next[0].update,
        ash_protocol::ThreadUpdate::Committed {
            event: ThreadEvent::ThreadArchived { .. }
        }
    ));
    assert!(reader.thread_updates_after(&thread_id, tail + 2).is_err());
    assert_eq!(store.full_reads.load(Ordering::Relaxed), 0);
}

#[test]
fn thread_history_window_selects_before_cloning_the_execution_snapshot() {
    let store = Arc::new(PerThreadBlockingStore::default());
    let writer = ThreadController::with_stores(
        store.clone(),
        store.inner.clone(),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let thread_id = create_thread(&writer, "History window");
    for index in 0..5 {
        let turn = start_turn(&writer, &thread_id, &format!("history-{index}"));
        writer
            .complete_turn(&thread_id, &turn, "x".repeat(32 * 1024))
            .unwrap();
    }
    let expected =
        core_api::ThreadView::from(writer.read_thread(&thread_id).unwrap()).public_thread();
    store.full_reads.store(0, Ordering::Relaxed);
    let reader = ThreadController::with_stores(
        store.clone(),
        store.inner.clone(),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let page = reader
        .read_thread_history(
            &thread_id,
            &ash_thread_store::ThreadHistoryWindow::Latest {
                turn_limit: std::num::NonZeroU32::new(2).unwrap(),
            },
        )
        .unwrap();
    assert_eq!(page.thread.turns, expected.turns[3..]);
    assert_eq!(page.thread.sequence, expected.sequence);
    assert!(page.has_older_turns);
    assert_eq!(store.full_reads.load(Ordering::Relaxed), 0);

    let metadata = reader.read_transcript_metadata(&page.thread).unwrap();
    let recorded_times = store
        .inner
        .events()
        .into_iter()
        .filter_map(|record| {
            let timestamp = record.message_timestamp()?;
            let ThreadEvent::ItemCompleted { item, .. } = record.event else {
                unreachable!()
            };
            Some((item.item_id().clone(), timestamp))
        })
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(metadata.message_times.len(), 4);
    for item in page.thread.turns.iter().flat_map(|turn| &turn.items) {
        if let Some(timestamp) = recorded_times.get(item.item_id()) {
            assert_eq!(metadata.message_times.get(item.item_id()), Some(timestamp));
        }
    }
}

#[test]
fn tool_turn_persists_one_bound_call_and_replays_only_the_same_invocation() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "app");
    let request = |value| crate::StartToolTurnRequest {
        command_id: CommandId::new("app-call").unwrap(),
        expected_sequence: SequenceExpectation::Any,
        policy_revision: "test-policy-v1".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        call: ash_protocol::ToolCall {
            id: ToolCallId::new("app-call-tool").unwrap(),
            name: ToolName::new("increment").unwrap(),
            arguments: serde_json::json!({"value":value}),
        },
        binding: ash_protocol::ToolCallBinding {
            registry_incarnation: None,
            registry_generation: 1,
            definition_digest: "sha256:definition".into(),
            source_chain: vec![ash_protocol::ToolSourceProvenance::Mcp {
                server_id: "server".into(),
                remote_name: "increment".into(),
                catalog_generation: 1,
                connection_generation: 1,
            }],
            activity: None,
            caller: ash_protocol::ToolCallCaller::Direct,
        },
    };
    let created = threads.start_tool_turn(&thread, request(7)).unwrap();
    let replayed = threads.start_tool_turn(&thread, request(7)).unwrap();
    assert_eq!(created.turn_id, replayed.turn_id);
    assert_eq!(replayed.disposition, StartTurnDisposition::Replayed);
    assert!(matches!(
        threads.start_tool_turn(&thread, request(8)),
        Err(CoreError::CommandConflict)
    ));
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(snapshot.turns.len(), 1);
    assert_eq!(snapshot.turns[0].kind, ash_protocol::TurnKind::Tool);
    assert!(matches!(
        threads.steer_turn(
            &thread,
            crate::SteerTurnRequest {
                command_id: CommandId::new("message-during-tool").unwrap(),
                expected_sequence: SequenceExpectation::Exact(snapshot.sequence),
                turn_id: created.turn_id,
                input: vec![UserInput::Text {
                    text: "Answer this follow-up".into()
                }],
            }
        ),
        Err(CoreError::InvalidInput(_))
    ));
    assert_eq!(
        threads.read_thread(&thread).unwrap().sequence,
        snapshot.sequence
    );
    assert!(
        matches!(&snapshot.items[0], ThreadItem::ToolCall { name, arguments_json, binding: Some(binding), .. } if name.as_str() == "increment" && arguments_json == "{\"value\":7}" && binding.registry_generation == 1)
    );
    assert!(
        matches!(&snapshot.commands[0].receipt.command, ash_protocol::ThreadCommand::StartToolTurn { arguments_json, .. } if arguments_json == "{\"value\":7}")
    );
}

#[test]
fn voice_transcripts_merge_in_the_original_thread_without_starting_or_steering_a_turn() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    let thread = create_thread(&controller, "Voice");
    start_turn(&controller, &thread, "coding");
    let before = controller.read_thread(&thread).unwrap();
    let request = |speaker, text: &str, epoch, end_ms| crate::RecordVoiceTranscriptRequest {
        voice_session_id: "voice-source".into(),
        media_epoch: epoch,
        speaker,
        text: text.into(),
        start_ms: 0,
        end_ms,
    };
    let first = controller
        .record_voice_transcript(
            &thread,
            request(
                ash_protocol::VoiceTranscriptSpeaker::User,
                "Review ",
                1,
                100,
            ),
        )
        .unwrap();
    let second = controller
        .record_voice_transcript(
            &thread,
            request(
                ash_protocol::VoiceTranscriptSpeaker::User,
                "these changes",
                1,
                200,
            ),
        )
        .unwrap();
    assert_eq!(first.transcript.item_id, second.transcript.item_id);
    assert_eq!(second.transcript.text, "Review these changes");
    assert_eq!(
        second.transcript.after_item_id,
        before.items.last().map(|item| item.item_id().clone())
    );
    let output = controller
        .record_voice_transcript(
            &thread,
            request(
                ash_protocol::VoiceTranscriptSpeaker::Assistant,
                "I will review them.",
                1,
                300,
            ),
        )
        .unwrap();
    assert_ne!(output.transcript.item_id, second.transcript.item_id);
    let restarted = controller
        .record_voice_transcript(
            &thread,
            request(
                ash_protocol::VoiceTranscriptSpeaker::User,
                "New epoch",
                2,
                100,
            ),
        )
        .unwrap();
    assert_ne!(restarted.transcript.item_id, second.transcript.item_id);
    let after = controller.read_thread(&thread).unwrap();
    assert_eq!(after.turns, before.turns);
    assert_eq!(after.items, before.items);
    assert_eq!(after.commands, before.commands);
    assert_eq!(after.voice_transcripts.len(), 3);
    let mut first_history = after.public_thread();
    first_history.sequence = first.sequence;
    assert_eq!(
        controller
            .read_transcript_metadata(&first_history)
            .unwrap()
            .voice_transcripts[0]
            .text,
        "Review "
    );
    let child = ThreadId::new("voice-fork").unwrap();
    let fork = controller
        .create_forked_thread(CreateForkedThreadRequest {
            session_id: before.session_id.clone(),
            thread_id: child.clone(),
            title: "Voice fork".into(),
            source_thread_id: thread.clone(),
            source_sequence: first.sequence,
        })
        .unwrap();
    assert_eq!(fork.voice_transcripts, vec![first.transcript.clone()]);
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.read_thread(&child).unwrap().voice_transcripts,
        fork.voice_transcripts
    );
    assert_eq!(
        reopened.read_thread(&thread).unwrap().voice_transcripts,
        after.voice_transcripts
    );
    controller
        .record_agent_message(
            &thread,
            &before.turns[0].turn_id,
            "Execution continued".into(),
        )
        .unwrap();
    let current = controller.read_thread(&thread).unwrap();
    let next = controller
        .record_voice_transcript(
            &thread,
            request(
                ash_protocol::VoiceTranscriptSpeaker::User,
                "A later request",
                2,
                200,
            ),
        )
        .unwrap();
    assert_ne!(next.transcript.item_id, restarted.transcript.item_id);
    assert_eq!(
        next.transcript.after_item_id,
        current.items.last().map(|item| item.item_id().clone())
    );
    assert!(
        controller
            .record_voice_transcript(
                &thread,
                request(
                    ash_protocol::VoiceTranscriptSpeaker::User,
                    &"a".repeat(16385),
                    2,
                    200
                )
            )
            .is_err()
    );
}

#[test]
fn speech_committed_during_a_model_request_does_not_supersede_the_original_response() {
    let controller = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&controller, "Concurrent voice");
    let turn = start_turn(&controller, &thread, "original-coding");
    let requested = controller.read_thread(&thread).unwrap();
    controller
        .record_voice_transcript(
            &thread,
            crate::RecordVoiceTranscriptRequest {
                voice_session_id: "voice-source".into(),
                media_epoch: 1,
                speaker: ash_protocol::VoiceTranscriptSpeaker::User,
                text: "I am still speaking".into(),
                start_ms: 0,
                end_ms: 100,
            },
        )
        .unwrap();
    let result = controller
        .commit_model_response(
            &thread,
            &turn,
            requested.sequence,
            vec![ThreadItem::AgentMessage {
                item_id: ash_protocol::ItemId::new("original-response").unwrap(),
                turn_id: turn.clone(),
                text: "The original answer".into(),
                phase: Some(ash_protocol::MessagePhase::FinalAnswer),
                citations: None,
            }],
            ash_protocol::TurnLoopDecision {
                action: ash_protocol::TurnLoopAction::Complete,
                reason: ash_protocol::TurnLoopReason::FinalAnswer,
                stop_reason: ash_protocol::StopReason::Completed,
                message_phases: vec![None],
                tool_call_count: 0,
            },
            None,
        )
        .unwrap();
    assert!(matches!(
        result,
        crate::thread_controller::CommitModelResponseResult::Completed(_)
    ));
    let completed = controller.read_thread(&thread).unwrap();
    assert_eq!(completed.turns.len(), 1);
    assert_eq!(
        completed.turns[0].status,
        ash_protocol::TurnStatus::Completed
    );
    assert_eq!(completed.commands, requested.commands);
    assert_eq!(completed.voice_transcripts[0].text, "I am still speaking");
    assert!(completed.items.iter().any(|item| matches!(item, ThreadItem::AgentMessage { text, .. } if text == "The original answer")));
}

#[test]
fn thread_names_are_retry_safe_and_manual_names_win_after_recovery() {
    let store = Arc::new(InMemoryThreadStore::default());
    let controller = ThreadController::with_store(store.clone());
    let id = create_thread(&controller, "New Chat");
    let seed = CommandId::new("initial-title").unwrap();
    let sequence = controller
        .rename_thread(
            &id,
            seed.clone(),
            "Fix the parser".into(),
            ash_protocol::ThreadTitleSource::Automatic,
        )
        .unwrap();
    assert_eq!(
        controller
            .rename_thread(
                &id,
                seed.clone(),
                "Fix the parser".into(),
                ash_protocol::ThreadTitleSource::Automatic
            )
            .unwrap(),
        sequence
    );
    assert_eq!(
        controller.rename_thread(
            &id,
            seed,
            "Changed input".into(),
            ash_protocol::ThreadTitleSource::Automatic
        ),
        Err(CoreError::CommandConflict)
    );
    // Marking the same visible title as manual still changes future authority.
    controller
        .rename_thread(
            &id,
            CommandId::new("manual-title").unwrap(),
            "Fix the parser".into(),
            ash_protocol::ThreadTitleSource::Manual,
        )
        .unwrap();
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.rename_thread(
            &id,
            CommandId::new("late-title").unwrap(),
            "Stale automatic name".into(),
            ash_protocol::ThreadTitleSource::Automatic
        ),
        Err(CoreError::CommandConflict)
    );
    let snapshot = reopened.read_thread(&id).unwrap();
    assert_eq!(snapshot.title, "Fix the parser");
    assert!(snapshot.turns.is_empty());
    assert_eq!(
        reopened
            .read_session_catalog(&snapshot.session_id)
            .unwrap()
            .unwrap()
            .title,
        "Fix the parser"
    );
    assert!(
        reopened
            .rename_thread(
                &id,
                CommandId::new("empty-title").unwrap(),
                "  ".into(),
                ash_protocol::ThreadTitleSource::Manual
            )
            .is_err()
    );
}

#[test]
fn artifact_target_and_narrowed_selection_survive_steering_and_replay() {
    use ash_protocol::ArtifactIntent;
    use ash_protocol::ArtifactKind;
    use ash_protocol::ArtifactOrigin;
    use ash_protocol::ToolName;

    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "two documents");
    let mut start = start_request("artifact-turn");
    let read = ToolName::new("read_bound_artifact").unwrap();
    let mut profile = crate::tool_profile::snapshot_tool_profile(&[]).unwrap();
    profile.allowed_tools = Some(vec![read.clone()]);
    start.tool_profile = Some(profile);
    let target = |id: &str| ArtifactIntent::Bound {
        kind: ArtifactKind::Docs,
        origin: ArtifactOrigin::Chat,
        binding_id: id.into(),
    };
    let selection = |id: &str| UserInput::ToolSelection {
        artifact: Some(target(id)),
        disabled: vec![],
        allowed: None,
    };
    start.input.push(selection("first"));
    let turn_id = threads.start_turn(&thread, start).unwrap().turn_id;
    let steer = |id: &str| SteerTurnRequest {
        command_id: CommandId::new(id).unwrap(),
        expected_sequence: SequenceExpectation::Any,
        turn_id: turn_id.clone(),
        input: vec![
            UserInput::Text {
                text: "continue".into(),
            },
            selection(id),
        ],
    };
    assert!(matches!(
        threads.steer_turn(&thread, steer("second")),
        Err(CoreError::InvalidInput(reason)) if reason.contains("steering cannot change")
    ));
    threads.steer_turn(&thread, steer("first")).unwrap();

    let recovered = ThreadController::with_store(store);
    recovered.recover_thread(&thread).unwrap();
    let snapshot = recovered.read_thread(&thread).unwrap();
    let frozen = snapshot
        .turns
        .last()
        .unwrap()
        .tool_profile
        .as_ref()
        .unwrap();
    assert_eq!(frozen.artifact(), Some(&target("first")));
    assert!(frozen.allows_tool(&read));
    assert!(!frozen.allows_tool(&ToolName::new("exec").unwrap()));
    let replay = recovered.steer_turn(&thread, steer("first")).unwrap();
    assert_eq!(replay.disposition, SteerTurnDisposition::Replayed);
}

#[test]
fn steering_preserves_frozen_context_and_tool_selection_through_replay() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "steering frozen inputs");
    let mut start = start_request("steering-frozen-turn");
    let mut profile = crate::tool_profile::snapshot_tool_profile(&[]).unwrap();
    profile.allowed_tools = Some(vec![]);
    start.tool_profile = Some(profile);
    let turn = threads.start_turn(&thread, start).unwrap().turn_id;
    let command = CommandId::new("steer-frozen-inputs").unwrap();
    let request = || SteerTurnRequest {
        command_id: command.clone(),
        expected_sequence: SequenceExpectation::Any,
        turn_id: turn.clone(),
        input: vec![
            UserInput::Text {
                text: "Edited queued text".into(),
            },
            UserInput::Context {
                local_attachment: None,
                source_url: None,
                name: "frozen".into(),
                content: "Captured original bytes".into(),
            },
            UserInput::ToolSelection {
                artifact: None,
                disabled: vec![],
                allowed: Some(vec![]),
            },
        ],
    };
    let first = threads.steer_turn(&thread, request()).unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    assert_eq!(
        snapshot
            .items
            .iter()
            .filter(|item| item.client_id() == Some(&command))
            .count(),
        2
    );
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::UserContext { name, content, .. } if name == "frozen" && content == "Captured original bytes")));
    let recovered = ThreadController::with_store(store);
    recovered.recover_thread(&thread).unwrap();
    let replay = recovered.steer_turn(&thread, request()).unwrap();
    assert_eq!(replay.disposition, SteerTurnDisposition::Replayed);
    assert_eq!(replay.sequence, first.sequence);
    assert_eq!(
        recovered.read_thread(&thread).unwrap().items,
        snapshot.items
    );
    let mut changed = request();
    changed.command_id = CommandId::new("different-frozen-tools").unwrap();
    changed.input[2] = UserInput::ToolSelection {
        artifact: None,
        disabled: vec![],
        allowed: None,
    };
    assert!(recovered.steer_turn(&thread, changed).is_err());
    assert_eq!(
        recovered.read_thread(&thread).unwrap().items,
        snapshot.items
    );
}

#[test]
fn steering_chat_references_preserve_the_admitted_excerpt_and_check_the_source_session() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let source = create_thread(&threads, "source");
    let destination = create_thread(&threads, "destination");
    let first = start_turn(&threads, &source, "first-source");
    threads
        .complete_turn(&source, &first, "First source reply".into())
        .unwrap();
    let active = start_turn(&threads, &destination, "destination-turn");
    let request = || SteerTurnRequest {
        command_id: CommandId::new("steer-references").unwrap(),
        expected_sequence: SequenceExpectation::Any,
        turn_id: active.clone(),
        input: vec![
            UserInput::ChatReference {
                name: "source".into(),
                session_id: threads.read_thread(&source).unwrap().session_id,
                thread_id: source.clone(),
            },
            UserInput::ChatReference {
                name: "wrong session".into(),
                session_id: SessionId::new("another-session").unwrap(),
                thread_id: source.clone(),
            },
        ],
    };
    let sent = threads.steer_turn(&destination, request()).unwrap();
    let items = threads.read_thread(&destination).unwrap().items;
    assert!(items.iter().any(|item| matches!(item,
        ThreadItem::UserContext { name, content, .. }
            if name == "source" && content.contains("First source reply")
    )));
    assert!(items.iter().any(|item| matches!(item,
        ThreadItem::UserContext { name, content, .. }
            if name == "wrong session" && content.ends_with("The referenced conversation is unavailable.")
    )));
    let second = start_turn(&threads, &source, "second-source");
    threads
        .complete_turn(&source, &second, "New source reply".into())
        .unwrap();
    let recovered = ThreadController::with_store(store);
    recovered.recover_thread(&destination).unwrap();
    let replayed = recovered.steer_turn(&destination, request()).unwrap();
    assert_eq!(replayed.disposition, SteerTurnDisposition::Replayed);
    assert_eq!(replayed.sequence, sent.sequence);
    assert_eq!(recovered.read_thread(&destination).unwrap().items, items);
}

#[test]
fn thread_recap_persists_without_blocking_the_next_turn_or_overwriting_newer_history() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread_id = create_thread(&threads, "recap");
    let first = start_turn(&threads, &thread_id, "recap-first");
    let completed = threads
        .complete_turn(&thread_id, &first, "First reply".into())
        .unwrap();
    let source_item = completed.item.item_id();
    let first_item_sequence = completed.sequence - 1;
    let recap_sequence = threads
        .save_thread_recap(
            &thread_id,
            &first,
            source_item,
            first_item_sequence,
            None,
            "First task is complete.".into(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(recap_sequence, completed.sequence + 1);
    assert_eq!(
        threads
            .save_thread_recap(
                &thread_id,
                &first,
                source_item,
                first_item_sequence,
                None,
                "Duplicate".into(),
            )
            .unwrap(),
        None
    );

    // The second request was composed before the background recap was saved.
    let mut second_request = start_request("recap-second");
    second_request.expected_sequence = SequenceExpectation::Exact(completed.sequence);
    let second = threads
        .start_turn(&thread_id, second_request)
        .unwrap()
        .turn_id;
    let second_completion = threads
        .complete_turn(&thread_id, &second, "Second reply".into())
        .unwrap();
    start_turn(&threads, &thread_id, "recap-third");
    assert_eq!(
        threads
            .save_thread_recap(
                &thread_id,
                &second,
                second_completion.item.item_id(),
                second_completion.sequence - 1,
                Some(recap_sequence),
                "Stale recap".into(),
            )
            .unwrap(),
        None
    );

    let reopened = ThreadController::with_store(store);
    let snapshot = reopened.read_thread(&thread_id).unwrap();
    assert_eq!(snapshot.recap.unwrap().text, "First task is complete.");
}

#[test]
fn automatic_recap_requires_three_completed_turns_then_two_new_turns() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "recap-thresholds");
    let complete = |index: u32| {
        let mut request = start_request(&format!("recap-turn-{index}"));
        request.model = Some(ModelRef::new(
            ProviderId::new("openai").unwrap(),
            ModelId::new("gpt-6-luna").unwrap(),
        ));
        let turn = threads.start_turn(&thread, request).unwrap().turn_id;
        let completed = threads
            .complete_turn(&thread, &turn, format!("Reply {index}"))
            .unwrap();
        (turn, completed)
    };
    let eligible = |automatic| {
        crate::ThreadRecapRequest::prepare(&threads, &thread, automatic)
            .unwrap()
            .is_some()
    };

    complete(1);
    assert!(eligible(false));
    assert!(!eligible(true));
    complete(2);
    assert!(!eligible(true));
    let (third, completed) = complete(3);
    assert!(eligible(true));
    threads
        .save_thread_recap(
            &thread,
            &third,
            completed.item.item_id(),
            completed.sequence - 1,
            None,
            "First recap".into(),
        )
        .unwrap()
        .unwrap();
    assert!(!eligible(true));
    assert!(eligible(false));
    complete(4);
    assert!(eligible(false));
    assert!(!eligible(true));
    complete(5);
    assert!(eligible(true));
    start_turn(&threads, &thread, "running-after-five");
    assert!(!eligible(true));
    assert!(!eligible(false));
}

#[test]
fn voice_write_failure_keeps_the_projection_unchanged_and_retryable() {
    let store = Arc::new(ToggleStore {
        reject_writes: AtomicBool::new(false),
    });
    let threads = ThreadController::with_stores(
        store.clone(),
        Arc::new(InMemoryThreadStore::default()),
        None,
        Arc::new(ash_attachments::Attachments::in_memory()),
    );
    let thread = create_thread(&threads, "voice");
    let before = threads.read_thread(&thread).unwrap();
    let request = || crate::RecordVoiceTranscriptRequest {
        voice_session_id: "call".into(),
        media_epoch: 1,
        speaker: ash_protocol::VoiceTranscriptSpeaker::User,
        text: "retained".into(),
        start_ms: 0,
        end_ms: 10,
    };
    store.reject_writes.store(true, Ordering::SeqCst);
    assert!(threads.record_voice_transcript(&thread, request()).is_err());
    assert_eq!(threads.read_thread(&thread).unwrap(), before);
    store.reject_writes.store(false, Ordering::SeqCst);
    let receipt = threads.record_voice_transcript(&thread, request()).unwrap();
    assert_eq!(receipt.sequence, before.sequence + 1);
    assert_eq!(
        threads.read_thread(&thread).unwrap().voice_transcripts,
        [receipt.transcript]
    );
}

#[test]
fn observation_time_floor_survives_clock_rollback_compaction_and_recovery() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let thread = create_thread(&threads, "clock");
    // Model a history written while the host clock was ahead of today's wall clock.
    let future = ash_history::Timestamp(4_000_000_000_000);
    let mut events = store.load(&thread).unwrap();
    for event in &mut events {
        event.recorded_at = future;
    }
    let catalog = store
        .list_catalog()
        .unwrap()
        .into_iter()
        .find(|record| record.thread.thread_id == thread)
        .unwrap();
    drop(threads);
    let store = Arc::new(InMemoryThreadStore::default());
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "clock-history".into(),
            thread_id: thread.clone(),
            expected_sequence: 0,
            events,
            catalog,
        })
        .unwrap();
    let threads = ThreadController::with_store(store.clone());
    let turn = start_turn(&threads, &thread, "after-rollback");
    threads
        .complete_turn(&thread, &turn, "answer".into())
        .unwrap();
    let snapshot = threads.read_thread(&thread).unwrap();
    threads
        .commit_context_checkpoint(&thread, checkpoint_request(&snapshot, snapshot.sequence))
        .unwrap();
    drop(threads);
    let threads = ThreadController::with_store(store.clone());
    threads
        .record_voice_transcript(
            &thread,
            crate::RecordVoiceTranscriptRequest {
                voice_session_id: "call".into(),
                media_epoch: 1,
                speaker: ash_protocol::VoiceTranscriptSpeaker::User,
                text: "after restart".into(),
                start_ms: 0,
                end_ms: 10,
            },
        )
        .unwrap();
    let events = store.events();
    assert!(events.iter().all(|event| event.recorded_at >= future));
    assert!(
        events
            .windows(2)
            .all(|pair| pair[0].recorded_at <= pair[1].recorded_at)
    );
}

#[test]
fn daily_model_usage_groups_by_completion_across_threads_and_retains_missing_reports() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let day = 86_400_000;
    for label in ["first", "second"] {
        let requested = ModelRef::new(
            ProviderId::new(label).unwrap(),
            ModelId::new("shared").unwrap(),
        );
        let thread = create_thread(&threads, label);
        let turn = start_turn(&threads, &thread, label);
        for (time, input_tokens) in [
            (day - 1, Some(7)),
            (day, Some(4)),
            (day, None),
            (3 * day, Some(99)),
        ] {
            threads
                .record_model_invocation(
                    &thread,
                    &turn,
                    input_tokens.map(|_| &requested),
                    None,
                    ModelBillingScope::Unavailable,
                    input_tokens.map(|input| ModelUsage {
                        input_tokens: Some(input),
                        ..Default::default()
                    }),
                    None,
                    None,
                    time - 1,
                    time,
                    None,
                )
                .unwrap();
        }
    }
    let days = crate::model_usage::daily_model_usage(
        threads.usage.as_ref(),
        &[0, day, 2 * day, 3 * day],
        None,
    )
    .unwrap();
    assert_eq!(days[0].len(), 2);
    assert_eq!(days[0][0].provider.as_ref().unwrap().as_str(), "first");
    assert_eq!(days[0][1].provider.as_ref().unwrap().as_str(), "second");
    for group in &days[0] {
        assert_eq!(group.model.as_ref().unwrap().as_str(), "shared");
        assert_eq!(group.usage.input_tokens.reported, 7);
        assert!(group.usage.input_tokens.complete);
    }
    assert_eq!(days[1].len(), 3);
    assert_eq!(days[1][0].model, None);
    assert_eq!(days[1][0].usage.model_invocations, 2);
    assert!(!days[1][0].usage.input_tokens.complete);
    assert_eq!(days[1][1].usage.input_tokens.reported, 4);
    assert!(days[2].is_empty());
}

#[test]
fn background_usage_counts_responses_without_changing_turn_context_or_journal() {
    use ash_protocol::ModelUsagePurpose;
    struct BackgroundModel;
    impl core_api::ModelService for BackgroundModel {
        fn invoke(
            &self,
            _: core_api::ModelSelection<'_>,
            _: &ash_protocol::ModelRequest,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<ash_protocol::ModelResponse, CoreError> {
            Ok(ash_protocol::ModelResponse {
                output: vec![],
                stop_reason: ash_protocol::StopReason::MaxOutputTokens,
                usage: Some(ModelUsage {
                    input_tokens: Some(10),
                    output_tokens: Some(3),
                    cached_input_tokens: Some(4),
                    reasoning_tokens: Some(2),
                    ..Default::default()
                }),
                billing: Some(ModelResponseBilling {
                    resolved_model: Some(ModelId::new("actual").unwrap()),
                    applied_service_tier: None,
                }),
            })
        }
    }
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread = create_thread(&threads, "background");
    let turn = start_turn(&threads, &thread, "conversation");
    let model = ModelRef::new(
        ProviderId::new("test").unwrap(),
        ModelId::new("actual").unwrap(),
    );
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    threads
        .record_model_invocation(
            &thread,
            &turn,
            Some(&model),
            None,
            ModelBillingScope::Unavailable,
            Some(ModelUsage {
                input_tokens: Some(50),
                output_tokens: Some(5),
                ..Default::default()
            }),
            None,
            None,
            now,
            now,
            None,
        )
        .unwrap();
    let before = threads.read_thread(&thread).unwrap();
    let selected = crate::LightweightModelService::new(
        &BackgroundModel,
        ModelRef::new(model.provider.clone(), ModelId::new("alias").unwrap()),
        None,
    );
    let purposes = [
        ModelUsagePurpose::ActivityTitle,
        ModelUsagePurpose::ThreadTitle,
        ModelUsagePurpose::ThreadRecap,
    ];
    let cancellation = CancellationSource::new();
    for purpose in purposes {
        assert!(
            selected
                .generate(
                    &threads,
                    (&before.session_id, before.access),
                    purpose,
                    "input".into(),
                    "title",
                    120,
                    &cancellation.token()
                )
                .unwrap()
                .is_none()
        );
    }
    cancellation.cancel();
    assert!(
        selected
            .generate(
                &threads,
                (&before.session_id, before.access),
                ModelUsagePurpose::ActivityTitle,
                "input".into(),
                "title",
                120,
                &cancellation.token()
            )
            .unwrap()
            .is_none()
    );
    assert_eq!(threads.read_thread(&thread).unwrap(), before);
    let days = crate::model_usage::daily_model_usage(
        threads.usage.as_ref(),
        &[now, now + 86_400_000],
        None,
    )
    .unwrap();
    let groups = &days[0];
    assert_eq!(groups.len(), 4);
    assert_eq!(groups[0].purpose, ModelUsagePurpose::Conversation);
    assert_eq!(groups[0].usage.input_tokens.reported, 50);
    for (group, purpose) in groups[1..].iter().zip(purposes) {
        assert_eq!(group.purpose, purpose);
        assert_eq!(group.model.as_ref(), Some(&model.model));
        assert_eq!(group.provider.as_ref(), Some(&model.provider));
        assert_eq!(group.usage.model_invocations, 1);
        assert_eq!(group.usage.input_tokens.reported, 10);
        assert_eq!(group.usage.output_tokens.reported, 3);
        assert_eq!(group.usage.cached_input_tokens.reported, 4);
        assert_eq!(group.usage.reasoning_tokens.reported, 2);
    }
    let by_session = || {
        crate::model_usage::session_usage(
            threads.usage.as_ref(),
            &[now, now + 86_400_000],
            Some(before.access),
        )
        .unwrap()
    };
    let report = by_session();
    assert_eq!(report.len(), 1);
    assert_eq!(report[0].usage.model_invocations, 4);
    assert_eq!(report[0].usage.input_tokens.reported, 80);
    assert!(!report[0].reference_cost.complete);
    let label = report[0].label.as_ref().unwrap();
    assert_eq!(label.status, ash_protocol::ModelUsageSessionStatus::Active);
    threads.delete_session_threads(&before.session_id).unwrap();
    assert!(threads.read_thread(&thread).is_err());
    let deleted = by_session();
    assert_eq!(deleted.len(), 1);
    assert_eq!(report[0].usage, deleted[0].usage);
    let deleted_label = deleted[0].label.as_ref().unwrap();
    assert_eq!(
        deleted_label.status,
        ash_protocol::ModelUsageSessionStatus::Deleted
    );
    assert_eq!(deleted_label.id, label.id);
    assert!(deleted_label.deleted_at_unix_ms.is_some());
    assert_eq!(
        crate::model_usage::daily_model_usage(
            threads.usage.as_ref(),
            &[now, now + 86_400_000],
            Some(before.access)
        )
        .unwrap(),
        days
    );
}
