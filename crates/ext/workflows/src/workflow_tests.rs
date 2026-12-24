use super::*;
use ash_core::AgentTreeLimits;
use ash_core::InMemoryThreadStore;
use ash_core::NoThreadWorktreeBinder;
use core_api::SequenceExpectation;
use core_api::StartThreadRequest;
use protocol::CommandId;
use protocol::ToolName;
use protocol::ToolProfileSnapshot;
use protocol::UserInput;
use std::sync::Arc;
use std::sync::Mutex;

#[derive(Default)]
struct Backend(
    Mutex<Vec<(ThreadId, TurnId)>>,
    std::sync::atomic::AtomicBool,
);
#[async_trait::async_trait]
impl TurnExecutionBackend for Backend {
    async fn start(&self, thread: &ThreadId, turn: &TurnId) -> Result<(), CoreError> {
        if self.1.swap(false, std::sync::atomic::Ordering::SeqCst) {
            return Err(CoreError::Execution("executor unavailable".into()));
        }
        self.0.lock().unwrap().push((thread.clone(), turn.clone()));
        Ok(())
    }
    async fn resume(&self, thread: &ThreadId, turn: &TurnId) -> Result<(), CoreError> {
        self.start(thread, turn).await
    }
}

struct Fixture {
    threads: Arc<ThreadController>,
    agents: MultiAgentCoordinator,
    store: Store,
    backend: Backend,
    root: ThreadId,
}

#[tokio::test]
async fn prepared_artifact_workflow_retains_its_authority_across_restart() {
    for revoke in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("state.sqlite3");
        let history = Arc::new(state::SqliteThreadStore::open(&database).await.unwrap());
        let threads = Arc::new(ThreadController::with_store(history.clone()));
        let root = threads
            .start_thread(
                &NoThreadWorktreeBinder,
                StartThreadRequest {
                    access: protocol::SessionAccess::Workspace,
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new("source").unwrap(),
                    title: "Workflow source".into(),
                },
            )
            .await
            .unwrap()
            .thread_id;
        let repository = serde_json::from_value(
            serde_json::json!({"host":"github.com","owner":"team","name":"repo"}),
        )
        .unwrap();
        history
            .record_pull_request(&root, &repository, 7)
            .await
            .unwrap();
        let precondition = ash_core::ThreadEventPrecondition::PullRequestArtifact {
            source_thread_id: root.clone(),
            artifact_id: history
                .pull_request_artifact_id(&root, &repository, 7)
                .await
                .unwrap()
                .unwrap(),
        };
        let mut fixture = Fixture {
            agents: MultiAgentCoordinator::new(threads.clone(), AgentTreeLimits::default()),
            threads,
            root,
            store: Store::open(&database).await.unwrap(),
            backend: Backend::default(),
        };
        let text = "/team Fix CI";
        let interrupted = fixture
            .runtime()
            .execute_with_turn_submission(
                &fixture.root,
                Command::parse(text).unwrap().unwrap(),
                fixture.request("repair", text).await,
                None,
                Some(precondition.clone()),
                async |_, _, _| Err(CoreError::Execution("shutdown before admission".into())),
            )
            .await;
        assert!(
            matches!(interrupted, Err(CoreError::Execution(message)) if message == "shutdown before admission")
        );
        let changed_authority = fixture
            .runtime()
            .execute_with_turn_submission(
                &fixture.root,
                Command::parse(text).unwrap().unwrap(),
                fixture.request("repair", text).await,
                None,
                None,
                async |_, _, _| unreachable!("a retry cannot drop its frozen authority"),
            )
            .await;
        assert!(matches!(changed_authority, Err(CoreError::CommandConflict)));
        if revoke {
            history
                .detach_pull_request(&fixture.root, &repository, 7)
                .await
                .unwrap();
            history
                .record_pull_request(&fixture.root, &repository, 7)
                .await
                .unwrap();
        }
        // Reopen both owners, including Core's in-memory Thread projections.
        fixture.threads = Arc::new(ThreadController::with_store(Arc::new(
            state::SqliteThreadStore::open(&database).await.unwrap(),
        )));
        fixture.agents =
            MultiAgentCoordinator::new(fixture.threads.clone(), AgentTreeLimits::default());
        fixture.store = Store::open(&database).await.unwrap();
        assert_eq!(fixture.recover().await.unwrap(), 1);
        assert_eq!(fixture.recover().await.unwrap(), 0);
        let source = fixture.threads.read_thread(&fixture.root).await.unwrap();
        assert_eq!(source.turns.len(), usize::from(!revoke));
        assert_eq!(source.delegations.len(), usize::from(!revoke));
        assert_eq!(
            fixture.backend.0.lock().unwrap().len(),
            usize::from(!revoke)
        );
    }
}

impl Fixture {
    async fn new(store: Store) -> Self {
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let root = threads
            .start_thread(
                &NoThreadWorktreeBinder,
                StartThreadRequest {
                    access: protocol::SessionAccess::Workspace,
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new("root").unwrap(),
                    title: "Workflow".into(),
                },
            )
            .await
            .unwrap()
            .thread_id;
        Self {
            agents: MultiAgentCoordinator::new(threads.clone(), AgentTreeLimits::default()),
            threads,
            store,
            backend: Backend::default(),
            root,
        }
    }
    fn runtime(&self) -> Runtime<'_> {
        Runtime {
            store: &self.store,
            threads: &self.threads,
            agents: &self.agents,
            backend: &self.backend,
        }
    }
    async fn recover(&self) -> Result<usize, CoreError> {
        self.runtime()
            .recover(|thread, request, routing, precondition| async move {
                self.threads
                    .start_turn_with_admission(
                        &thread,
                        request,
                        None,
                        routing,
                        precondition.as_ref(),
                    )
                    .await
            })
            .await
    }
    async fn request(&self, id: &str, text: &str) -> StartTurnRequest {
        StartTurnRequest {
            context_policy: Default::default(),
            command_id: CommandId::new(id).unwrap(),
            expected_sequence: SequenceExpectation::Exact(
                self.threads.read_thread(&self.root).await.unwrap().sequence,
            ),
            model: None,
            reasoning_effort: None,
            advisor: None,
            kind: protocol::TurnKind::Coding,
            instructions: prompts::AGENT_INSTRUCTIONS.freeze(),
            policy_revision: "workflow-test".into(),
            approval_mode: protocol::ApprovalMode::Manual,
            tool_mode: protocol::ToolMode::Direct,
            tool_profile: Some(ToolProfileSnapshot {
                requested: None,
                id: "test".into(),
                revision: "1".into(),
                definition_digest: format!("sha256:{}", "a".repeat(64)),
                parallel_tool_calls: true,
                disabled_tools: Vec::new(),
                allowed_tools: None,
                tool_names: [
                    "read_file",
                    "grep",
                    "glob",
                    "write_file",
                    "shell-command",
                    "board_read",
                    "board_write",
                    "spawn_agent",
                    "send_agent_message",
                    "wait_agent",
                    "web_search",
                ]
                .into_iter()
                .map(|name| ToolName::new(name).unwrap())
                .collect(),
            }),
            activated_skills: Vec::new(),
            input: vec![UserInput::Text { text: text.into() }],
        }
    }
    async fn command(&self, id: &str, text: &str) -> Result<Receipt, CoreError> {
        self.runtime()
            .execute(
                &self.root,
                Command::parse(text)?.unwrap(),
                self.request(id, text).await,
            )
            .await
    }
    async fn complete(&self, child: &ThreadId, report: &str) {
        let snapshot = self.threads.read_thread(child).await.unwrap();
        let turn = &snapshot.turns.last().unwrap().turn_id;
        self.threads
            .complete_turn_with_agent_message(
                child,
                turn,
                ItemId::new(format!("result:{turn}")).unwrap(),
                report.into(),
            )
            .await
            .unwrap();
    }
    async fn report(&self) -> String {
        self.threads
            .read_thread(&self.root)
            .await
            .unwrap()
            .items
            .iter()
            .rev()
            .find_map(|item| match item {
                ThreadItem::AgentMessage { text, .. } => Some(text.clone()),
                _ => None,
            })
            .unwrap()
    }
}

#[tokio::test]
async fn team_without_a_final_report_requires_a_new_attempt() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let child = fixture
        .command("begin", "/team improve search")
        .await
        .unwrap()
        .child
        .unwrap();
    let snapshot = fixture.threads.read_thread(&child).await.unwrap();
    let turn = &snapshot.turns.last().unwrap().turn_id;
    fixture
        .threads
        .complete_turn_with_agent_message(
            &child,
            turn,
            ItemId::new("empty-report").unwrap(),
            " ".into(),
        )
        .await
        .unwrap();
    fixture.command("status", "/team status").await.unwrap();
    assert!(fixture.report().await.contains("without a final report"));
    assert!(fixture.report().await.contains("active"));
    let retry = fixture
        .command("retry", "/team resume")
        .await
        .unwrap()
        .child
        .unwrap();
    assert_ne!(retry, child);
}

#[tokio::test]
async fn team_cancel_interrupts_the_coordinator_and_replay_does_not_create_another_child() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let first = fixture
        .command("begin", "/team improve search")
        .await
        .unwrap();
    let child = first.child.unwrap();
    let snapshot = fixture.threads.read_thread(&child).await.unwrap();
    assert_eq!(
        snapshot
            .agent_configuration()
            .unwrap()
            .role
            .as_ref()
            .unwrap()
            .name,
        "team/coordinator"
    );
    assert!(
        fixture
            .command("different", "/team other work")
            .await
            .is_err()
    );
    fixture.command("cancel", "/team cancel").await.unwrap();
    assert_eq!(
        fixture.threads.read_thread(&child).await.unwrap().turns[0].status,
        TurnStatus::Interrupted
    );
    fixture
        .command("begin", "/team improve search")
        .await
        .unwrap();
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.root)
            .await
            .unwrap()
            .delegations
            .len(),
        1
    );
    assert!(fixture.report().await.contains("cancelled"));
}

#[tokio::test]
async fn unavailable_tools_fail_before_accepting_a_command_and_children_cannot_control_workflows() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let mut request = fixture.request("unavailable", "/team work").await;
    request.tool_profile.as_mut().unwrap().tool_names.clear();
    assert!(
        fixture
            .runtime()
            .execute(
                &fixture.root,
                Command::parse("/team work").unwrap().unwrap(),
                request
            )
            .await
            .is_err()
    );
    assert!(
        fixture
            .threads
            .read_thread(&fixture.root)
            .await
            .unwrap()
            .turns
            .is_empty()
    );
    let child = fixture
        .command("start", "/team work")
        .await
        .unwrap()
        .child
        .unwrap();
    assert!(
        fixture
            .runtime()
            .execute(
                &child,
                Command::parse("/team work").unwrap().unwrap(),
                fixture.request("child", "/team work").await
            )
            .await
            .is_err()
    );
}

#[test]
fn command_parser_rejects_malformed_controls_and_leaves_ordinary_text_alone() {
    assert!(Command::parse("please /team work").unwrap().is_none());
    assert!(Command::parse("/teams work").unwrap().is_none());
    for text in [
        "/develop",
        "/develop work",
        "/develop accept 1",
        "/develop status",
    ] {
        assert!(Command::parse(text).unwrap().is_none());
    }
    assert!(Command::parse("/team cancel extra").is_err());
}

#[tokio::test]
async fn parallel_develop_command_is_not_reinterpreted_as_generic_team_work() {
    assert!(Command::parse("/team develop").is_err());
    let command = Command::parse("/team develop implement two independent changes")
        .unwrap()
        .unwrap();
    assert_eq!(command.mode, Mode::ParallelDevelop);

    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let sequence_before = fixture
        .threads
        .read_thread(&fixture.root)
        .await
        .unwrap()
        .sequence;
    let result = fixture
        .runtime()
        .execute(
            &fixture.root,
            command,
            fixture
                .request(
                    "parallel-start",
                    "/team develop implement two independent changes",
                )
                .await,
        )
        .await;
    assert!(matches!(result, Err(CoreError::InvalidInput(_))));
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.root)
            .await
            .unwrap()
            .sequence,
        sequence_before
    );
}

#[tokio::test]
async fn workflow_delegation_preserves_debug_and_replaces_swarm_with_agent() {
    for mode in [
        protocol::TaskExecution::Agent,
        protocol::TaskExecution::Debug,
        protocol::TaskExecution::Swarm,
    ] {
        let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
        let mut request = fixture.request("begin", "/team improve search").await;
        request.instructions = request
            .instructions
            .with_task_instructions(&task_command_templates::instructions(mode))
            .with_task_command((!mode.is_default()).then_some(mode));
        let receipt = fixture
            .runtime()
            .execute(
                &fixture.root,
                Command::parse("/team improve search").unwrap().unwrap(),
                request,
            )
            .await
            .unwrap();
        assert_eq!(
            fixture
                .threads
                .read_thread(&fixture.root)
                .await
                .unwrap()
                .turns[0]
                .execution_approach(),
            mode
        );
        let child = fixture
            .threads
            .read_thread(&receipt.child.unwrap())
            .await
            .unwrap();
        let child_turn = child.turns.last().unwrap();
        assert_eq!(child_turn.execution_approach(), mode.delegated());
        assert_eq!(
            child_turn
                .instructions
                .as_ref()
                .unwrap()
                .task_instructions(),
            Some(&task_command_templates::instructions(mode.delegated()).as_text()),
        );
        let mut request = fixture.request("begin", "/team improve search").await;
        request.instructions = request
            .instructions
            .with_task_command(Some(protocol::TaskExecution::Ask));
        assert!(matches!(
            fixture
                .runtime()
                .execute(
                    &fixture.root,
                    Command::parse("/team improve search").unwrap().unwrap(),
                    request,
                )
                .await,
            Err(CoreError::CommandConflict)
        ));
    }
}

#[tokio::test]
async fn prepared_and_accepted_commands_recover_once_with_core_and_workflow_in_the_same_database() {
    for accept_before_restart in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("state.db");
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            state::SqliteThreadStore::open(&database).await.unwrap(),
        )));
        let root = threads
            .start_thread(
                &NoThreadWorktreeBinder,
                StartThreadRequest {
                    access: protocol::SessionAccess::Workspace,
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new("durable-root").unwrap(),
                    title: "Durable workflow".into(),
                },
            )
            .await
            .unwrap()
            .thread_id;
        let mut fixture = Fixture {
            agents: MultiAgentCoordinator::new(threads.clone(), AgentTreeLimits::default()),
            threads,
            store: Store::open(&database).await.unwrap(),
            backend: Backend::default(),
            root,
        };
        let mut request = fixture.request("start", "/team durable feature").await;
        let execution = protocol::TaskExecution::Swarm;
        request.reasoning_effort = Some(protocol::ReasoningEffort::High);
        request.instructions = request
            .instructions
            .with_task_instructions(&task_command_templates::instructions(execution))
            .with_task_command(Some(execution));
        let plan = fixture
            .runtime()
            .prepare(
                &fixture.root,
                Command::parse("/team durable feature").unwrap().unwrap(),
                request,
            )
            .await
            .unwrap();
        assert!(
            fixture
                .threads
                .read_thread(&fixture.root)
                .await
                .unwrap()
                .turns
                .is_empty()
        );
        if accept_before_restart {
            fixture
                .threads
                .start_turn(&fixture.root, plan.submission.request())
                .await
                .unwrap();
        }
        fixture.store = Store::open(&database).await.unwrap();
        assert_eq!(fixture.recover().await.unwrap(), 1);
        assert_eq!(fixture.recover().await.unwrap(), 0);
        let snapshot = fixture.threads.read_thread(&fixture.root).await.unwrap();
        assert_eq!(snapshot.turns.len(), 1);
        assert_eq!(
            snapshot.turns[0].execution_approach(),
            protocol::TaskExecution::Swarm
        );
        assert_eq!(
            snapshot.turns[0].reasoning_effort,
            Some(protocol::ReasoningEffort::High)
        );
        assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
        assert_eq!(snapshot.delegations.len(), 1);
        let child = snapshot
            .delegations
            .values()
            .next()
            .unwrap()
            .child_thread_id
            .as_ref()
            .unwrap();
        assert_eq!(
            fixture
                .threads
                .read_thread(child)
                .await
                .unwrap()
                .turns
                .iter()
                .filter(|turn| turn.status == TurnStatus::Running)
                .count(),
            1
        );
        assert_eq!(fixture.backend.0.lock().unwrap().len(), 1);
        let child_snapshot = fixture.threads.read_thread(child).await.unwrap();
        let child_turn = child_snapshot.turns.last().unwrap();
        assert_eq!(
            child_turn.execution_approach(),
            protocol::TaskExecution::Agent
        );
        assert_eq!(
            child_turn
                .instructions
                .as_ref()
                .unwrap()
                .task_instructions(),
            Some(&task_command_templates::instructions(protocol::TaskExecution::Agent).as_text()),
        );
        fixture.complete(child, "durable report").await;
        fixture.command("status", "/team status").await.unwrap();
        assert!(fixture.report().await.contains("durable report"));
        assert!(fixture.report().await.contains("completed"));
    }
}

#[tokio::test]
async fn stale_command_admission_leaves_workflow_state_unchanged() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let mut request = fixture.request("stale", "/team feature").await;
    request.expected_sequence = SequenceExpectation::Exact(0);
    assert!(
        fixture
            .runtime()
            .execute(
                &fixture.root,
                Command::parse("/team feature").unwrap().unwrap(),
                request
            )
            .await
            .is_err()
    );
    assert!(fixture.store.pending().await.unwrap().is_empty());
    fixture.command("start", "/team feature").await.unwrap();
}

#[tokio::test]
async fn waiting_coordinator_keeps_its_identity_and_cancellation_reaches_its_pending_interaction() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    let child = fixture
        .command("start", "/team feature")
        .await
        .unwrap()
        .child
        .unwrap();
    let snapshot = fixture.threads.read_thread(&child).await.unwrap();
    let turn = &snapshot.turns.last().unwrap().turn_id;
    fixture
        .threads
        .request_turn_interaction(
            &child,
            turn,
            ash_core::RequestTurnInteraction {
                request_id: protocol::RequestId::new("question").unwrap(),
                item_id: None,
                deadline: None,
                request: protocol::AgentRequest::UserInput {
                    request: protocol::RequestUserInput {
                        plan_review: None,
                        questions: vec![protocol::UserInputQuestion {
                            required: true,
                            id: "choice".into(),
                            header: "Choice".into(),
                            question: "Which scope?".into(),
                            options: Vec::new(),
                            allow_free_form: true,
                            validation: None,
                        }],
                    },
                },
            },
        )
        .await
        .unwrap();
    fixture.command("status", "/team status").await.unwrap();
    assert!(fixture.report().await.contains("Agent running"));
    let resumed = fixture.command("resume", "/team resume").await.unwrap();
    assert_eq!(resumed.child.as_ref(), Some(&child));
    assert_eq!(
        fixture
            .threads
            .read_thread(&fixture.root)
            .await
            .unwrap()
            .delegations
            .len(),
        1
    );
    fixture.command("cancel", "/team cancel").await.unwrap();
    assert_eq!(
        fixture
            .threads
            .read_thread(&child)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
}

#[tokio::test]
async fn dispatch_failure_is_visible_and_can_be_retried_without_a_stuck_command() {
    let fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    fixture
        .backend
        .1
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let failed = fixture
        .command("start", "/team feature")
        .await
        .unwrap()
        .child
        .unwrap();
    assert_eq!(
        fixture
            .threads
            .read_thread(&failed)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Failed
    );
    assert!(fixture.report().await.contains("executor unavailable"));
    assert!(fixture.store.pending().await.unwrap().is_empty());
    let retry = fixture
        .command("retry", "/team resume")
        .await
        .unwrap()
        .child
        .unwrap();
    assert_ne!(retry, failed);
    assert_eq!(
        fixture
            .threads
            .read_thread(&retry)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Running
    );
}

#[tokio::test]
async fn spawn_capacity_failure_allows_cancellation() {
    let mut fixture = Fixture::new(Store::in_memory().await.unwrap()).await;
    fixture.agents = MultiAgentCoordinator::new(
        fixture.threads.clone(),
        AgentTreeLimits::new(1, 1, 1).unwrap(),
    );
    let first = fixture
        .command("start", "/team feature")
        .await
        .unwrap()
        .child
        .unwrap();
    fixture.complete(&first, "Completed the first task").await;
    let next = fixture
        .command("next", "/team another feature")
        .await
        .unwrap();
    assert!(next.child.is_none());
    assert!(fixture.report().await.contains("maximum"));
    assert!(fixture.store.pending().await.unwrap().is_empty());
    fixture.command("cancel", "/team cancel").await.unwrap();
    assert!(fixture.report().await.contains("cancelled"));
}

#[tokio::test]
async fn retired_work_does_not_resume_or_block_team_in_the_same_thread() {
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("state.db");
    let mut fixture = Fixture::new(Store::open(&database).await.unwrap()).await;
    let session = fixture
        .threads
        .read_thread(&fixture.root)
        .await
        .unwrap()
        .session_id;
    let connection = ash_sqlite::Database::open(&database, ash_sqlite::SqliteDurability::Durable)
        .await
        .unwrap();
    let work = serde_json::json!({"mode":"develop","stage":"intent","status":"active"});
    let plan = serde_json::json!({"transition":{"work":work}});
    {
        sqlx::query("INSERT INTO agent_workflows(session, root, state) VALUES (?1, ?2, ?3)")
            .bind(session.as_str())
            .bind(fixture.root.as_str())
            .bind(work.to_string())
            .execute(&mut *connection.lock().await)
            .await
            .unwrap()
    };
    {
        sqlx::query(
            "INSERT INTO agent_workflow_commands(session, root, command, request, plan, finished)
             VALUES (?1, ?2, 'old-start', 'old-request', ?3, 1)",
        )
        .bind(session.as_str())
        .bind(fixture.root.as_str())
        .bind(plan.to_string())
        .execute(&mut *connection.lock().await)
        .await
        .unwrap()
    };
    fixture.store = Store::open(&database).await.unwrap();
    assert_eq!(fixture.recover().await.unwrap(), 0);
    assert!(fixture.command("status", "/team status").await.is_err());
    let team = fixture
        .command("start", "/team improve search")
        .await
        .unwrap();
    assert!(team.child.is_some());
    assert_eq!(fixture.backend.0.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn completed_receipts_do_not_require_an_executable_workflow() {
    let directory = tempfile::tempdir().unwrap();
    let database = directory.path().join("state.db");
    let fixture = Fixture::new(Store::open(&database).await.unwrap()).await;
    let session = fixture
        .threads
        .read_thread(&fixture.root)
        .await
        .unwrap()
        .session_id;
    let request = fixture.request("historical", "/develop status").await;
    let key = store::command_request_key(
        &request.input,
        None,
        request.tool_mode,
        request.approval_mode,
        false,
    )
    .unwrap();
    let plan = serde_json::json!({
        "turn": "historical-turn", "response_sequence": 7,
        "transition": {"work": {"mode": "develop", "stage": "intent"}}
    });
    {
        sqlx::query(
            "INSERT INTO agent_workflow_commands(session, root, command, request, plan, finished)
         VALUES (?1, ?2, ?3, ?4, ?5, 2)",
        )
        .bind(session.as_str())
        .bind(fixture.root.as_str())
        .bind(request.command_id.as_str())
        .bind(key)
        .bind(plan.to_string())
        .execute(
            &mut *ash_sqlite::Database::open(&database, ash_sqlite::SqliteDurability::Durable)
                .await
                .unwrap()
                .lock()
                .await,
        )
        .await
        .unwrap()
    };
    let receipt = fixture
        .store
        .replay_completed(
            &session,
            &fixture.root,
            &request.command_id,
            &request.input,
            None,
            request.tool_mode,
            request.approval_mode,
            false,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(receipt.turn_id.as_str(), "historical-turn");
    assert_eq!(receipt.sequence, 7);
    assert_eq!(fixture.recover().await.unwrap(), 0);
}
