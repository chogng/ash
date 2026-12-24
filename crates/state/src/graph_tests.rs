use crate::SqliteThreadStore;
use crate::event_store_fixture::prepare_legacy_event_store;
use agent_graph_store::AgentGraphStore;
use ash_core::CreateThreadRequest;
use ash_core::NoThreadWorktreeBinder;
use ash_core::ThreadController;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use ash_thread_store::ThreadStore;
use core_api::ForkThreadRequest;
use core_api::ReplaceThreadRequest;
use core_api::StartThreadRequest;
use std::sync::Arc;

async fn start(
    threads: &ThreadController,
    command: &str,
    agent_id: Option<AgentId>,
) -> ash_core::ThreadSnapshot {
    threads
        .start_thread(
            &NoThreadWorktreeBinder,
            StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id,
                agent: None,
                command_id: CommandId::new(command).unwrap(),
                title: command.into(),
            },
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn one_agent_retains_independent_branches_and_tasks_after_restart_and_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = start(&threads, "first", None).await;
    let other_task = start(&threads, "second", Some(root.agent_id.clone())).await;
    let fork = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    assert_ne!(root.session_id, other_task.session_id);
    assert_eq!(root.agent_id, fork.agent_id);
    assert!(
        store
            .list_spawn_descendants(&root.thread_id)
            .await
            .unwrap()
            .is_empty()
    );
    threads.archive_thread(&root.thread_id).await.unwrap();
    let replacement = threads
        .replace_thread(
            &NoThreadWorktreeBinder,
            ReplaceThreadRequest {
                command_id: CommandId::new("replacement").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "replacement".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(replacement.agent_id, root.agent_id);
    assert!(replacement.turns.is_empty());
    assert!(matches!(
        replacement.origin,
        ThreadOrigin::Replacement { .. }
    ));
    let expected = store.list_agent_threads(&root.agent_id).await.unwrap();
    assert_eq!(expected.len(), 4);
    drop(threads);
    drop(store);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let recovered = ThreadController::with_store(store.clone());
    assert_eq!(
        store.list_agent_threads(&root.agent_id).await.unwrap(),
        expected
    );
    assert_eq!(
        recovered.read_thread(&replacement.thread_id).await.unwrap(),
        replacement
    );
    assert_eq!(
        recovered
            .list_session_threads(&other_task.session_id)
            .await
            .unwrap()
            .len(),
        1
    );
    store.delete_session(&root.session_id).await.unwrap();
    assert_eq!(
        store
            .list_agent_threads(&root.agent_id)
            .await
            .unwrap()
            .len(),
        1
    );
    store.delete_session(&other_task.session_id).await.unwrap();
    assert!(
        store
            .list_agent_threads(&root.agent_id)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(store.read_agent(&root.agent_id).await.unwrap().is_some());
    let next = start(&recovered, "third", Some(root.agent_id.clone())).await;
    assert_eq!(next.agent_id, root.agent_id);
}

#[tokio::test]
async fn invalid_binding_rolls_back_thread_events_catalog_and_agent_creation() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        SqliteThreadStore::open(dir.path().join("state.sqlite"))
            .await
            .unwrap(),
    );
    let threads = ThreadController::with_store(store.clone());
    let root = start(&threads, "root", None).await;
    let wrong_agent = AgentId::new("wrong-agent").unwrap();
    let child = ThreadId::new("invalid-child").unwrap();
    let result = threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: wrong_agent.clone(),
            origin: ThreadOrigin::Fork {
                parent_thread_id: root.thread_id.clone(),
                parent_sequence: root.sequence,
            },
            agent: None,
            session_id: root.session_id.clone(),
            thread_id: child.clone(),
            title: "invalid".into(),
        })
        .await;
    assert!(result.is_err());
    assert!(store.load(&child).await.unwrap().is_empty());
    assert!(store.read_thread_binding(&child).await.unwrap().is_none());
    assert!(store.read_agent(&wrong_agent).await.unwrap().is_none());
    assert_eq!(store.list_thread_ids().await.unwrap(), vec![root.thread_id]);
}

#[tokio::test]
async fn session_queries_do_not_replay_unrelated_corrupt_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let wanted = start(&threads, "wanted", None).await;
    let unrelated = start(&threads, "unrelated", None).await;
    drop(threads);
    let mut connection = crate::test_connection(&path).await;
    sqlx::query(
        "UPDATE history_records SET record_json = 'invalid' WHERE digest IN (SELECT record_digest FROM thread_events WHERE thread_id = ?1)",
    ).bind(unrelated.thread_id.as_str()).execute(&mut connection).await
        .unwrap();
    let recovered = ThreadController::with_store(store);
    assert_eq!(
        recovered
            .list_session_threads(&wanted.session_id)
            .await
            .unwrap(),
        vec![wanted]
    );
    assert!(recovered.read_thread(&unrelated.thread_id).await.is_err());
}

#[tokio::test]
async fn concurrent_replacements_commit_only_one_successor() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = start(&threads, "root", None).await;
    threads.archive_thread(&root.thread_id).await.unwrap();
    let barrier = std::sync::Barrier::new(2);
    let contenders = [
        SqliteThreadStore::open(&path).await.unwrap(),
        SqliteThreadStore::open(&path).await.unwrap(),
    ];
    let successes = std::thread::scope(|scope| {
        let handles = contenders
            .into_iter()
            .enumerate()
            .map(|(i, contender)| {
                let barrier = &barrier;
                let root = &root;
                scope.spawn(move || {
                    let threads = ThreadController::with_store(Arc::new(contender));
                    barrier.wait();
                    async_utils::block_on(threads.replace_thread(
                        &NoThreadWorktreeBinder,
                        ReplaceThreadRequest {
                            command_id: CommandId::new(format!("replace-{i}")).unwrap(),
                            source_thread_id: root.thread_id.clone(),
                            title: "replacement".into(),
                        },
                    ))
                    .is_ok()
                })
            })
            .collect::<Vec<_>>();
        handles
            .into_iter()
            .map(|handle| usize::from(handle.join().unwrap()))
            .sum::<usize>()
    });
    assert_eq!(successes, 1);
    assert_eq!(
        store
            .list_agent_threads(&root.agent_id)
            .await
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn migration_indexes_legacy_identity_without_rewriting_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = start(&threads, "legacy", None).await;
    drop(threads);
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    let raw: String = sqlx::query_scalar("SELECT records.record_json FROM thread_events events JOIN history_records records ON records.digest = events.record_digest WHERE events.thread_id = ?1").bind(root.thread_id.as_str()).fetch_one(&mut connection).await
        .unwrap();
    let mut legacy: serde_json::Value = serde_json::from_str(&raw).unwrap();
    legacy["schemaVersion"] = serde_json::json!(15);
    legacy["event"].as_object_mut().unwrap().remove("agentId");
    legacy["event"].as_object_mut().unwrap().remove("origin");
    let legacy = serde_json::to_string(&legacy).unwrap();
    sqlx::raw_sql("CREATE TABLE legacy_thread_events (thread_id TEXT, sequence INTEGER, event_id TEXT, schema_version INTEGER, envelope_json TEXT);").execute(&mut connection).await.unwrap();
    sqlx::query(
        "INSERT INTO legacy_thread_events SELECT thread_id, sequence, event_id, 15, ?1 FROM thread_events",
    ).bind(&legacy).execute(&mut connection).await.unwrap();
    sqlx::raw_sql("DROP TABLE profile_model_usage; DROP TABLE profile_usage_labels;
        DELETE FROM ash_schema_migrations WHERE component = 'thread-usage-index';
        DROP TABLE thread_events; ALTER TABLE legacy_thread_events RENAME TO thread_events;
        DROP TABLE thread_history_prefixes; DROP TABLE history_prefix_links; DROP TABLE history_prefix_records; DROP TABLE history_prefixes;
        DROP TABLE history_workspace_refs; DROP TABLE history_checkpoint_cleanup; DROP TABLE history_records;
        DROP TABLE agent_threads; DROP TABLE agents;
        CREATE TABLE legacy_thread_catalog (thread_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, requires_startup_recovery INTEGER NOT NULL, record_json TEXT NOT NULL);
        INSERT INTO legacy_thread_catalog SELECT thread_id, session_id, requires_startup_recovery, record_json FROM thread_catalog;
        DROP TABLE thread_catalog; ALTER TABLE legacy_thread_catalog RENAME TO thread_catalog;").execute(&mut connection).await.unwrap();
    prepare_legacy_event_store(&mut connection, 5).await;
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let recovered = threads.read_thread(&root.thread_id).await.unwrap();
    assert_eq!(
        recovered.agent_id.as_str(),
        format!("legacy-agent:{}", root.thread_id)
    );
    assert_eq!(
        store
            .read_thread_binding(&root.thread_id)
            .await
            .unwrap()
            .unwrap()
            .agent_id,
        recovered.agent_id
    );
    assert_eq!(
        threads.list_thread_catalog().await.unwrap()[0]
            .binding
            .agent_id,
        recovered.agent_id
    );
    let after: String = sqlx::query_scalar("SELECT records.record_json FROM thread_events events JOIN history_records records ON records.digest = events.record_digest WHERE events.thread_id = ?1").bind(root.thread_id.as_str()).fetch_one(&mut connection).await
        .unwrap();
    assert_eq!(after, legacy);
    let fork = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            ForkThreadRequest {
                command_id: CommandId::new("after-migration").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(fork.agent_id, recovered.agent_id);
    assert_eq!(
        store
            .list_agent_threads(&recovered.agent_id)
            .await
            .unwrap()
            .len(),
        2
    );
}

#[tokio::test]
async fn delegation_queries_keep_breadth_first_order_and_exclude_forks() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        SqliteThreadStore::open(dir.path().join("state.sqlite"))
            .await
            .unwrap(),
    );
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let root = start(&threads, "root", None).await;
    let instructions =
        ash_protocol::TurnInstructions::new("tests", "agent-tests", "1", "Complete the task")
            .unwrap();
    let turn = threads
        .start_turn(
            &root.thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new("start").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: instructions.clone(),
                policy_revision: "policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![ash_protocol::UserInput::Text {
                    text: "Delegate".into(),
                }],
            },
        )
        .await
        .unwrap();
    let coordinator =
        ash_core::MultiAgentCoordinator::new(threads.clone(), ash_core::AgentTreeLimits::default());
    let spawn = async |name: &str, parent: &ThreadId, turn: &ash_protocol::TurnId| {
        coordinator
            .spawn(ash_core::SpawnAgentRequest {
                agent_id: None,
                delegation_id: ash_protocol::DelegationId::new(name).unwrap(),
                session_id: root.session_id.clone(),
                parent_thread_id: parent.clone(),
                parent_turn_id: turn.clone(),
                task: ash_protocol::DelegatedTask {
                    title: name.into(),
                    instructions: "Complete delegated work".into(),
                },
                role: None,
                base_instructions: instructions.clone(),
                inheritance: ash_protocol::AgentContextMode::Fresh,
                policy_ceiling: ash_protocol::DelegatedPolicyCeiling {
                    policy_revision: "policy".into(),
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
    let b = spawn("b", &root.thread_id, &turn.turn_id).await;
    let a = spawn("a", &root.thread_id, &turn.turn_id).await;
    let c = spawn("c", &a.child_thread_id, &a.child_turn_id).await;
    let fork = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(fork.agent_id, root.agent_id);
    assert_ne!(
        threads
            .read_thread(&a.child_thread_id)
            .await
            .unwrap()
            .agent_id,
        root.agent_id
    );
    assert_eq!(
        store.list_spawn_children(&root.thread_id).await.unwrap(),
        vec![a.child_thread_id.clone(), b.child_thread_id.clone()]
    );
    let expected = vec![a.child_thread_id, b.child_thread_id, c.child_thread_id];
    assert_eq!(
        store.list_spawn_descendants(&root.thread_id).await.unwrap(),
        expected
    );
    coordinator
        .cancel_descendants(&root.thread_id)
        .await
        .unwrap();
    assert_eq!(
        store.list_spawn_descendants(&root.thread_id).await.unwrap(),
        expected
    );
}

#[tokio::test]
async fn fork_creation_commits_its_history_and_retries_at_the_original_anchor() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let source = start(&threads, "source", None).await;
    let request = || ForkThreadRequest {
        command_id: CommandId::new("fork").unwrap(),
        source_thread_id: source.thread_id.clone(),
        title: "fork".into(),
    };
    let fork = threads
        .fork_thread(&NoThreadWorktreeBinder, request())
        .await
        .unwrap();
    let mut connection = crate::test_connection(&path).await;
    let batches: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM thread_batches WHERE thread_id = ?1")
            .bind(fork.thread_id.as_str())
            .fetch_one(&mut connection)
            .await
            .unwrap();
    assert_eq!(batches, 1);
    assert_eq!(fork.sequence, 2);
    threads.archive_thread(&source.thread_id).await.unwrap();
    assert_eq!(
        threads
            .fork_thread(&NoThreadWorktreeBinder, request())
            .await
            .unwrap(),
        fork
    );
    drop(threads);
    let recovered = ThreadController::with_store(store);
    assert_eq!(
        recovered
            .fork_thread(&NoThreadWorktreeBinder, request())
            .await
            .unwrap(),
        fork
    );
}
