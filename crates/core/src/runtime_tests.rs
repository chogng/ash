use super::*;
use crate::AgentTreeLimits;
use crate::CreateThreadRequest;
use crate::InMemoryThreadStore;
use crate::NoThreadWorktreeBinder;
use crate::RequestTurnInteraction;
use ash_async_utils::CancellationToken;
use ash_protocol::AgentId;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::ModelRequest;
use ash_protocol::RequestId;
use ash_protocol::RequestUserInput;
use ash_protocol::RequestUserInputResponse;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use ash_protocol::ToolMode;
use ash_protocol::TurnId;
use ash_protocol::TurnInstructions;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use ash_protocol::UserInputAnswer;
use ash_protocol::UserInputQuestion;
use core_api::AgentRuntime;
use core_api::ContextInspectionRequest;
use core_api::ContextInspectionScope;
use core_api::CoreError;
use core_api::ModelSelection;
use core_api::ModelService;
use core_api::ResolveTurnInteractionRequest;
use core_api::SequenceExpectation;
use core_api::SteerTurnRequest;
use core_api::SubmitTurnRequest;
use core_api::TurnReceipt;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

#[tokio::test]
async fn client_goal_creation_uses_the_configured_default_before_the_first_turn() {
    struct GoalModel;
    #[async_trait::async_trait]
    impl ModelService for GoalModel {
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                panic!("recording a Goal must not invoke a model");
            })
        }

        async fn reasoning_config(
            &self,
            selection: ModelSelection<'_>,
            requested: Option<ash_protocol::ReasoningEffort>,
        ) -> Result<Option<ash_protocol::ReasoningConfig>, CoreError> {
            assert!(matches!(selection, ModelSelection::ConfiguredDefault));
            assert_eq!(requested, None);
            Ok(Some(ash_protocol::ReasoningConfig {
                effort: ash_protocol::ReasoningEffort::Medium,
                summary: false,
            }))
        }
    }

    let mut fixture = Fixture::new(Failure::None).await;
    fixture.executor = TurnExecutor::without_tools(fixture.threads.clone(), Arc::new(GoalModel));
    let captured = Arc::new(std::sync::Mutex::new(Vec::new()));
    let meter = captured.clone();
    fixture
        .threads
        .bind_goal_creation_observer(move |effort| meter.lock().unwrap().push(effort));
    let runtime = fixture.runtime();
    let request = || SetGoalRequest {
        objective: Some("finish the work".into()),
        ..Default::default()
    };
    assert!(
        runtime
            .set_goal(&fixture.thread_id, request())
            .await
            .unwrap()
            .created
    );
    assert!(
        !runtime
            .set_goal(&fixture.thread_id, request())
            .await
            .unwrap()
            .created
    );
    assert_eq!(
        *captured.lock().unwrap(),
        vec![Some(ash_protocol::ReasoningEffort::Medium)]
    );
}

struct UnusedModel;
impl ModelService for UnusedModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move { panic!("the recording execution backend must own dispatch") })
    }
}
#[derive(Clone, Copy, PartialEq)]
enum Failure {
    None,
    Start,
    Steer,
    Resume,
}
struct Backend {
    failure: Failure,
    starts: AtomicUsize,
    steers: AtomicUsize,
    resumes: AtomicUsize,
}
impl Backend {
    fn new(failure: Failure) -> Self {
        Self {
            failure,
            starts: AtomicUsize::new(0),
            steers: AtomicUsize::new(0),
            resumes: AtomicUsize::new(0),
        }
    }
    fn dispatch(&self, operation: Failure, count: &AtomicUsize) -> Result<(), CoreError> {
        count.fetch_add(1, Ordering::SeqCst);
        if self.failure == operation {
            Err(CoreError::Execution("dispatch failed".into()))
        } else {
            Ok(())
        }
    }
}
#[async_trait::async_trait]
impl TurnExecutionBackend for Backend {
    async fn start(&self, _: &ThreadId, _: &TurnId) -> Result<(), CoreError> {
        self.dispatch(Failure::Start, &self.starts)
    }
    async fn resume(&self, _: &ThreadId, _: &TurnId) -> Result<(), CoreError> {
        self.dispatch(Failure::Resume, &self.resumes)
    }
    fn steer(
        &self,
        _: &ThreadId,
        _: &TurnId,
        _: &CommandId,
        _: &[UserInput],
    ) -> Result<(), CoreError> {
        self.dispatch(Failure::Steer, &self.steers)
    }
}
#[derive(Default)]
struct Updates(std::sync::Mutex<Vec<ash_protocol::ThreadUpdateEnvelope>>);
impl core_api::ThreadUpdateSink for Updates {
    fn publish(&self, update: ash_protocol::ThreadUpdateEnvelope) {
        self.0.lock().unwrap().push(update);
    }
}

struct Fixture {
    store: Arc<InMemoryThreadStore>,
    threads: Arc<ThreadController>,
    agents: MultiAgentCoordinator,
    executor: TurnExecutor,
    backend: Backend,
    updates: Arc<Updates>,
    thread_id: ThreadId,
}
impl Fixture {
    async fn new(failure: Failure) -> Self {
        let store = Arc::new(InMemoryThreadStore::default());
        let threads = Arc::new(ThreadController::with_store(store.clone()));
        let thread_id = ThreadId::new("thread").unwrap();
        threads
            .create_thread(CreateThreadRequest {
                execution_target: None,
                agent_id: AgentId::new("agent").unwrap(),
                agent: None,
                origin: ThreadOrigin::Root,
                session_id: SessionId::new("thread").unwrap(),
                thread_id: thread_id.clone(),
                title: "test".into(),
            })
            .await
            .unwrap();
        Self {
            store,
            agents: MultiAgentCoordinator::new(threads.clone(), AgentTreeLimits::default()),
            executor: TurnExecutor::without_tools(threads.clone(), Arc::new(UnusedModel)),
            threads,
            backend: Backend::new(failure),
            updates: Arc::new(Updates::default()),
            thread_id,
        }
    }
    fn runtime(&self) -> Runtime<'_> {
        Runtime::new(
            &self.threads,
            &self.agents,
            self.executor.clone(),
            &self.backend,
            &NoThreadWorktreeBinder,
            self.updates.clone(),
        )
    }
    fn submit(&self, text: &str) -> SubmitTurnRequest {
        SubmitTurnRequest {
            context_policy: Default::default(),
            advisor: None,
            command_id: CommandId::new("start").unwrap(),
            expected_sequence: SequenceExpectation::Exact(1),
            model: None,
            model_routing: None,
            reasoning_effort: None,
            kind: TurnKind::Coding,
            instructions: crate::test_turn_instructions(),
            approval_mode: ApprovalMode::default(),
            tool_mode: ToolMode::Direct,
            allowed_tools: None,
            activated_skills: vec![],
            input: vec![UserInput::Text { text: text.into() }],
        }
    }
    fn steer(&self, turn: &TurnReceipt) -> SteerTurnRequest {
        SteerTurnRequest {
            command_id: CommandId::new("steer").unwrap(),
            expected_sequence: SequenceExpectation::Exact(turn.sequence),
            turn_id: turn.turn_id.clone(),
            input: vec![UserInput::Text {
                text: "continue here".into(),
            }],
        }
    }
}

#[tokio::test]
async fn context_inspection_preserves_thread_history_without_execution_or_updates() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let turn = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("inspect this history"))
        .await
        .unwrap();
    let before = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    fixture.updates.0.lock().unwrap().clear();
    let inspected = runtime
        .inspect_context(ContextInspectionRequest {
            context_policy: Default::default(),
            scope: ContextInspectionScope::Thread(&fixture.thread_id),
            model: None,
            instructions: crate::test_turn_instructions(),
            approval_mode: ApprovalMode::Manual,
            tool_mode: ToolMode::Direct,
        })
        .await
        .unwrap();
    assert!(
        inspected
            .context
            .categories
            .iter()
            .find(|category| category.category == ash_protocol::ModelContextCategory::Conversation)
            .unwrap()
            .tokens
            > 0
    );
    let after = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert_eq!(before.sequence, after.sequence);
    assert_eq!(before.items, after.items);
    assert_eq!(before.context_checkpoints, after.context_checkpoints);
    assert_eq!(after.turns.last().unwrap().turn_id, turn.turn_id);
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.backend.resumes.load(Ordering::SeqCst), 0);
    assert_eq!(fixture.backend.steers.load(Ordering::SeqCst), 0);
    assert!(fixture.updates.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn submitted_turn_replays_one_receipt_and_rejects_changed_input() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let first = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("hello"))
        .await
        .unwrap();
    let mut retry = fixture.submit("hello");
    retry.instructions =
        TurnInstructions::new("changed", "changed", "changed", "changed host defaults").unwrap();
    assert_eq!(
        runtime
            .submit_turn(&fixture.thread_id, retry)
            .await
            .unwrap(),
        first
    );
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 1);
    assert!(matches!(
        runtime
            .submit_turn(&fixture.thread_id, fixture.submit("different"))
            .await,
        Err(CoreError::CommandConflict)
    ));
    assert_eq!(
        runtime
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .public_thread(),
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .public_thread()
    );
}

#[tokio::test]
async fn submitted_turn_rejects_replay_with_a_different_task_execution() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let mut first_request = fixture.submit("hello");
    first_request.instructions = first_request
        .instructions
        .with_task_command(Some(ash_protocol::TaskExecution::Plan));
    runtime
        .submit_turn(&fixture.thread_id, first_request)
        .await
        .unwrap();

    let mut retry = fixture.submit("hello");
    retry.instructions = retry
        .instructions
        .with_task_command(Some(ash_protocol::TaskExecution::Debug));
    assert!(matches!(
        runtime.submit_turn(&fixture.thread_id, retry).await,
        Err(CoreError::CommandConflict)
    ));
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 1);
    assert_eq!(
        runtime.read_thread(&fixture.thread_id).await.unwrap().turns[0].execution_approach(),
        ash_protocol::TaskExecution::Plan
    );
}

#[tokio::test]
async fn rejected_start_is_durably_failed_and_retry_never_dispatches_again() {
    let fixture = Fixture::new(Failure::Start).await;
    assert!(
        fixture
            .runtime()
            .submit_turn(&fixture.thread_id, fixture.submit("hello"))
            .await
            .is_err()
    );
    let recovered = ThreadController::with_store(fixture.store.clone())
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert_eq!(recovered.turns[0].status, TurnStatus::Failed);
    assert!(
        fixture
            .runtime()
            .submit_turn(&fixture.thread_id, fixture.submit("hello"))
            .await
            .is_err()
    );
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 1);
    assert_eq!(
        *fixture.updates.0.lock().unwrap(),
        fixture
            .threads
            .thread_updates_after(&fixture.thread_id, 1)
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn failed_agent_recovery_dispatch_does_not_stop_other_children_or_retry_failed_turns() {
    let mut fixture = Fixture::new(Failure::None).await;
    let parent = fixture
        .runtime()
        .submit_turn(&fixture.thread_id, fixture.submit("delegate work"))
        .await
        .unwrap();
    let mut children = Vec::new();
    for id in ["first-child", "second-child"] {
        children.push(
            fixture
                .agents
                .spawn(crate::SpawnAgentRequest {
                    delegation_id: ash_protocol::DelegationId::new(id).unwrap(),
                    agent_id: None,
                    session_id: SessionId::new("thread").unwrap(),
                    parent_thread_id: fixture.thread_id.clone(),
                    parent_turn_id: parent.turn_id.clone(),
                    task: ash_protocol::DelegatedTask {
                        title: id.into(),
                        instructions: "Review the task".into(),
                    },
                    role: None,
                    base_instructions: crate::test_turn_instructions(),
                    inheritance: ash_protocol::AgentContextMode::Fresh,
                    policy_ceiling: ash_protocol::DelegatedPolicyCeiling {
                        policy_revision: fixture.executor.policy_revision(),
                    },
                    capability_scope: ash_protocol::AgentCapabilityScope {
                        tools: vec![],
                        delegation_tools: vec![],
                        skills: vec![],
                    },
                })
                .await
                .unwrap(),
        );
    }
    fixture.backend.failure = Failure::Start;
    assert_eq!(fixture.runtime().recover_agents().await.unwrap(), 0);
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 3);
    let persisted = ThreadController::with_store(fixture.store.clone());
    for child in &children {
        let failed = persisted.read_thread(&child.child_thread_id).await.unwrap();
        assert_eq!(failed.turns[0].turn_id, child.child_turn_id);
        assert_eq!(failed.turns[0].status, TurnStatus::Failed);
        assert_eq!(
            failed.turns[0].failure,
            Some(ash_protocol::StableTurnError::model_invocation_failed())
        );
        assert!(fixture.updates.0.lock().unwrap().iter().any(|update| {
            update.thread_id == child.child_thread_id
                && matches!(
                    &update.update,
                    ash_protocol::ThreadUpdate::Committed {
                        event: ash_protocol::ThreadEvent::TurnFailed { turn_id, .. }
                    } if turn_id == &child.child_turn_id
                )
        }));
    }
    assert_eq!(fixture.runtime().recover_agents().await.unwrap(), 0);
    assert_eq!(fixture.backend.starts.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn steer_delivery_and_its_receipt_are_owned_by_the_runtime() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let turn = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("hello"))
        .await
        .unwrap();
    let first = runtime
        .steer_turn(&fixture.thread_id, fixture.steer(&turn))
        .await
        .unwrap();
    let repeated = runtime
        .steer_turn(&fixture.thread_id, fixture.steer(&turn))
        .await
        .unwrap();
    assert_eq!(first, repeated);
    assert_eq!(fixture.backend.steers.load(Ordering::SeqCst), 1);
    let stored = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert_eq!(
        stored.steer_deliveries[&CommandId::new("steer").unwrap()],
        first.sequence
    );
}

#[tokio::test]
async fn failed_steer_terminates_the_turn_without_repeating_delivery() {
    let fixture = Fixture::new(Failure::Steer).await;
    let runtime = fixture.runtime();
    let turn = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("hello"))
        .await
        .unwrap();
    assert!(
        runtime
            .steer_turn(&fixture.thread_id, fixture.steer(&turn))
            .await
            .is_err()
    );
    assert!(
        runtime
            .steer_turn(&fixture.thread_id, fixture.steer(&turn))
            .await
            .is_err()
    );
    assert_eq!(fixture.backend.steers.load(Ordering::SeqCst), 1);
    assert_eq!(
        runtime.read_thread(&fixture.thread_id).await.unwrap().turns[0].status,
        TurnStatus::Failed
    );
}

#[tokio::test]
async fn failed_interaction_resume_keeps_the_answer_and_records_terminal_failure() {
    let fixture = Fixture::new(Failure::Resume).await;
    let runtime = fixture.runtime();
    let turn = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("hello"))
        .await
        .unwrap();
    let request_id = RequestId::new("question").unwrap();
    let pending = fixture
        .threads
        .request_turn_interaction(
            &fixture.thread_id,
            &turn.turn_id,
            RequestTurnInteraction {
                request_id: request_id.clone(),
                item_id: None,
                deadline: None,
                request: AgentRequest::UserInput {
                    request: RequestUserInput {
                        plan_review: None,
                        questions: vec![UserInputQuestion {
                            required: true,
                            id: "choice".into(),
                            header: "Choice".into(),
                            question: "Which one?".into(),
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
    fixture.updates.0.lock().unwrap().clear();
    let request = || ResolveTurnInteractionRequest {
        command_id: CommandId::new("answer").unwrap(),
        expected_sequence: SequenceExpectation::Exact(pending.sequence),
        turn_id: turn.turn_id.clone(),
        request_id: request_id.clone(),
        response: AgentResponse::UserInput {
            response: RequestUserInputResponse {
                answers: std::collections::BTreeMap::from([(
                    "choice".into(),
                    UserInputAnswer {
                        value: "yes".into(),
                    },
                )]),
            },
        },
    };
    assert!(
        runtime
            .resolve_interaction(&fixture.thread_id, request())
            .await
            .is_err()
    );
    assert_eq!(fixture.backend.resumes.load(Ordering::SeqCst), 1);
    assert_eq!(
        runtime.read_thread(&fixture.thread_id).await.unwrap().turns[0].status,
        TurnStatus::Failed
    );
    runtime
        .resolve_interaction(&fixture.thread_id, request())
        .await
        .unwrap();
    assert_eq!(fixture.backend.resumes.load(Ordering::SeqCst), 1);
    assert_eq!(
        *fixture.updates.0.lock().unwrap(),
        fixture
            .threads
            .thread_updates_after(&fixture.thread_id, pending.sequence)
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn interrupt_replay_does_not_cancel_children_of_a_later_turn() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let first = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("first"))
        .await
        .unwrap();
    let spawn = async |turn_id: &TurnId, delegation_id: &str| {
        let parent = fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap();
        let turn = parent
            .turns
            .iter()
            .find(|turn| turn.turn_id == *turn_id)
            .unwrap();
        fixture
            .agents
            .spawn(crate::SpawnAgentRequest {
                delegation_id: ash_protocol::DelegationId::new(delegation_id).unwrap(),
                agent_id: None,
                session_id: parent.session_id.clone(),
                parent_thread_id: fixture.thread_id.clone(),
                parent_turn_id: turn_id.clone(),
                task: ash_protocol::DelegatedTask {
                    title: "review".into(),
                    instructions: "Review this Turn".into(),
                },
                role: None,
                base_instructions: crate::test_turn_instructions(),
                inheritance: ash_protocol::AgentContextMode::Fresh,
                policy_ceiling: ash_protocol::DelegatedPolicyCeiling {
                    policy_revision: turn.policy_revision.clone(),
                },
                capability_scope: ash_protocol::AgentCapabilityScope {
                    tools: vec![],
                    delegation_tools: vec![],
                    skills: vec![],
                },
            })
            .await
            .unwrap()
    };
    let first_child = spawn(&first.turn_id, "first-child").await;
    let interrupt_sequence = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap()
        .sequence;
    let interrupt = || InterruptTurnRequest {
        command_id: CommandId::new("interrupt-first").unwrap(),
        expected_sequence: SequenceExpectation::Exact(interrupt_sequence),
        turn_id: first.turn_id.clone(),
    };
    let interrupted = runtime
        .interrupt_turn(&fixture.thread_id, interrupt())
        .await
        .unwrap();
    assert_eq!(
        fixture
            .threads
            .read_thread(&first_child.child_thread_id)
            .await
            .unwrap()
            .turns[0]
            .status,
        TurnStatus::Interrupted
    );
    let mut next_request = fixture.submit("next");
    next_request.command_id = CommandId::new("next").unwrap();
    next_request.expected_sequence = SequenceExpectation::Exact(
        fixture
            .threads
            .read_thread(&fixture.thread_id)
            .await
            .unwrap()
            .sequence,
    );
    let next = runtime
        .submit_turn(&fixture.thread_id, next_request)
        .await
        .unwrap();
    let next_child = spawn(&next.turn_id, "next-child").await;
    let before_parent = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    let before_child = fixture
        .threads
        .read_thread(&next_child.child_thread_id)
        .await
        .unwrap();
    fixture.updates.0.lock().unwrap().clear();
    assert_eq!(
        runtime
            .interrupt_turn(&fixture.thread_id, interrupt())
            .await
            .unwrap(),
        interrupted
    );
    let after_child = fixture
        .threads
        .read_thread(&next_child.child_thread_id)
        .await
        .unwrap();
    assert_eq!(after_child.sequence, before_child.sequence);
    assert_eq!(after_child.turns[0].status, before_child.turns[0].status);
    let after_parent = fixture
        .threads
        .read_thread(&fixture.thread_id)
        .await
        .unwrap();
    assert_eq!(after_parent.sequence, before_parent.sequence);
    assert!(!after_parent.delegations[&next_child.delegation_id].cancellation_requested);
    assert!(fixture.updates.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn command_observation_pairs_the_receipt_and_activity_at_one_sequence() {
    let fixture = Fixture::new(Failure::None).await;
    let runtime = fixture.runtime();
    let observe = async |text| {
        let request = fixture.submit(text);
        runtime
            .observe_turn_command(
                &fixture.thread_id,
                &request.command_id,
                TurnCommandIntent::Start {
                    task_command: None,
                    input: &request.input,
                    tool_mode: request.tool_mode,
                    approval_mode: request.approval_mode,
                    automatic_model: false,
                },
            )
            .await
            .unwrap()
    };
    let before = observe("hello").await;
    assert_eq!(before.acceptance, CommandAcceptance::Unseen);
    assert_eq!(before.target, TurnCommandTarget::StartReady);
    let receipt = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("hello"))
        .await
        .unwrap();
    let after = observe("hello").await;
    assert_eq!(after.sequence, receipt.sequence);
    assert_eq!(
        after.acceptance,
        CommandAcceptance::Accepted(receipt.turn_id.clone())
    );
    assert_eq!(after.target, TurnCommandTarget::StartBusy);
    assert_eq!(
        observe("other").await.acceptance,
        CommandAcceptance::Conflict
    );
    let steer = fixture.steer(&receipt);
    let target = runtime
        .observe_turn_command(
            &fixture.thread_id,
            &steer.command_id,
            TurnCommandIntent::Steer {
                turn_id: &steer.turn_id,
                input: &steer.input,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        target.target,
        TurnCommandTarget::SteerActive {
            turn_id: receipt.turn_id,
            mode: ash_protocol::TaskExecution::default(),
        }
    );
    assert_eq!(target.acceptance, CommandAcceptance::Unseen);
}

#[tokio::test]
async fn steering_observation_distinguishes_an_unknown_target_from_a_finished_receipt() {
    let fixture = Fixture::new(Failure::Steer).await;
    let runtime = fixture.runtime();
    let turn = runtime
        .submit_turn(&fixture.thread_id, fixture.submit("start"))
        .await
        .unwrap();
    let steer = fixture.steer(&turn);
    let observe = async |turn_id: &TurnId| {
        runtime
            .observe_turn_command(
                &fixture.thread_id,
                &steer.command_id,
                TurnCommandIntent::Steer {
                    turn_id,
                    input: &steer.input,
                },
            )
            .await
            .unwrap()
    };
    let unknown = TurnId::new("unknown").unwrap();
    assert_eq!(
        observe(&unknown).await.target,
        TurnCommandTarget::SteerMissing
    );
    assert!(
        runtime
            .steer_turn(&fixture.thread_id, fixture.steer(&turn))
            .await
            .is_err()
    );
    let finished = observe(&turn.turn_id).await;
    assert_eq!(
        finished.target,
        TurnCommandTarget::SteerFinished {
            mode: ash_protocol::TaskExecution::default()
        }
    );
    assert_eq!(
        finished.acceptance,
        CommandAcceptance::Accepted(turn.turn_id)
    );
    assert_eq!(
        observe(&unknown).await.acceptance,
        CommandAcceptance::Conflict
    );
}
