use crate::SqliteThreadStore;
use crate::event_store_fixture::prepare_legacy_event_store;
use ash_core::NoThreadWorktreeBinder;
use ash_core::ThreadController;
use ash_protocol::CommandId;
use ash_protocol::ThreadEvent;
use ash_protocol::WorkspaceCheckpoint;
use ash_thread_store::ThreadStore;
use core_api::CheckpointCapture;
use core_api::CoreError;
use core_api::MessageCheckpointSource;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

#[derive(Default)]
struct CaptureStats {
    committed: AtomicUsize,
    released: AtomicUsize,
}
struct Source(Arc<CaptureStats>);
struct Capture {
    stats: Arc<CaptureStats>,
    workspace: WorkspaceCheckpoint,
    committed: AtomicBool,
}
impl CheckpointCapture for Capture {
    fn workspace(&self) -> &WorkspaceCheckpoint {
        &self.workspace
    }
    fn commit(&self) {
        self.committed.store(true, Ordering::Release);
        self.stats.committed.fetch_add(1, Ordering::Relaxed);
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        if !self.committed.load(Ordering::Acquire) {
            self.stats.released.fetch_add(1, Ordering::Relaxed);
        }
    }
}
#[async_trait::async_trait]
impl MessageCheckpointSource for Source {
    fn restore<'a>(
        &'a self,
        _: &'a core_api::MoveThreadHistoryRequest,
        _: &'a WorkspaceCheckpoint,
        _: &'a WorkspaceCheckpoint,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = Result<Box<dyn core_api::WorkspaceRestoration>, CoreError>,
                > + Send
                + 'a,
        >,
    > {
        Box::pin(async {
            Err(CoreError::InvalidInput(
                "this fixture does not restore files".into(),
            ))
        })
    }
    async fn capture(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
        _: &ash_protocol::ThreadItem,
        event_id: &str,
    ) -> Result<Box<dyn CheckpointCapture>, CoreError> {
        Ok(Box::new(Capture {
            stats: self.0.clone(),
            committed: AtomicBool::new(false),
            workspace: WorkspaceCheckpoint::Git {
                source_dir_id: "dir".into(),
                repositories: vec![ash_protocol::RepositoryCheckpoint {
                    repository_id: "repository".into(),
                    relative_path: ".".into(),
                    target_branch: None,
                    target_head: "b".repeat(40),
                    target_unborn: false,
                    target_reference: format!("refs/ash/messages/{event_id}-target"),
                    tree_id: "a".repeat(40),
                    reference: format!("refs/ash/messages/{event_id}"),
                    git_directory: "/test/repository/.git".into(),
                }],
            },
        }))
    }
    async fn release(&self, _: &ash_protocol::RepositoryCheckpoint) -> Result<(), CoreError> {
        self.0.released.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
}

async fn root(threads: &ThreadController) -> ash_core::ThreadSnapshot {
    threads
        .start_thread(
            &NoThreadWorktreeBinder,
            core_api::StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent: None,
                agent_id: None,
                command_id: CommandId::new("root").unwrap(),
                title: "root".into(),
            },
        )
        .await
        .unwrap()
}
async fn start(
    threads: &ThreadController,
    thread: &ash_protocol::ThreadId,
) -> Result<ash_core::StartTurnResult, CoreError> {
    threads
        .start_turn(
            thread,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new("turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                kind: Default::default(),
                instructions: ash_protocol::TurnInstructions::new(
                    "test",
                    "test",
                    "1",
                    "test instructions",
                )
                .unwrap(),
                policy_revision: "policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![ash_protocol::UserInput::Text {
                    text: "question".into(),
                }],
            },
        )
        .await
}

#[tokio::test]
async fn retained_prefixes_share_original_records_and_survive_source_removal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let stats = Arc::new(CaptureStats::default());
    let capture: Arc<dyn MessageCheckpointSource> = Arc::new(Source(stats.clone()));
    let root = root(&threads).await;
    threads
        .install_message_checkpoint_source(root.thread_id.clone(), capture.clone())
        .unwrap();
    let turn = start(&threads, &root.thread_id).await.unwrap();
    threads
        .complete_turn(&root.thread_id, &turn.turn_id, "answer".into())
        .await
        .unwrap();
    let point = threads
        .message_checkpoints(&root.thread_id)
        .await
        .unwrap()
        .last()
        .unwrap()
        .clone();
    let before = store.load(&root.thread_id).await.unwrap().len();
    let mut branches = Vec::new();
    for id in ["first", "second"] {
        branches.push(
            threads
                .fork_thread(
                    &NoThreadWorktreeBinder,
                    core_api::ForkThreadRequest {
                        command_id: CommandId::new(id).unwrap(),
                        source_thread_id: root.thread_id.clone(),
                        title: id.into(),
                    },
                )
                .await
                .unwrap(),
        );
    }
    let mut sql = crate::test_connection(&path).await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM history_prefixes")
            .fetch_one(&mut sql)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM history_records")
            .fetch_one(&mut sql)
            .await
            .unwrap(),
        before as i64 + 4
    );
    // Simulate pruning the archived source index. Retained prefixes must not read live source rows.
    for table in [
        "agent_threads",
        "thread_catalog",
        "thread_events",
        "thread_batches",
        "thread_streams",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE thread_id = ?1"
        )))
        .bind(root.thread_id.as_str())
        .execute(&mut sql)
        .await
        .unwrap();
    }
    drop(threads);
    let reopened =
        ThreadController::with_store(Arc::new(SqliteThreadStore::open(&path).await.unwrap()));
    let restored = reopened
        .restore_message(
            &NoThreadWorktreeBinder,
            core_api::RestoreMessageRequest {
                history_only: false,
                command_id: CommandId::new("restore").unwrap(),
                source_thread_id: branches[0].thread_id.clone(),
                item_id: point.item_id,
                boundary: ash_protocol::MessageBoundary::After,
                title: "restored".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(restored.items, branches[0].items);
    assert!(store.pending_checkpoint_cleanup().await.unwrap().is_empty());
    store.delete_session(&root.session_id).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM history_records")
            .fetch_one(&mut sql)
            .await
            .unwrap(),
        0
    );
    assert_eq!(store.pending_checkpoint_cleanup().await.unwrap().len(), 2);
    reopened
        .collect_message_checkpoints(capture.as_ref())
        .await
        .unwrap();
    assert!(store.pending_checkpoint_cleanup().await.unwrap().is_empty());
    assert_eq!(stats.released.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn rejected_message_commit_releases_its_file_snapshot_reservation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = root(&threads).await;
    let stats = Arc::new(CaptureStats::default());
    let source: Arc<dyn MessageCheckpointSource> = Arc::new(Source(stats.clone()));
    threads
        .install_message_checkpoint_source(root.thread_id.clone(), source.clone())
        .unwrap();
    let mut sql = crate::test_connection(&path).await;
    sqlx::raw_sql("CREATE TRIGGER reject_messages BEFORE INSERT ON thread_events BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;").execute(&mut sql).await.unwrap();
    assert!(start(&threads, &root.thread_id).await.is_err());
    assert_eq!(stats.committed.load(Ordering::Relaxed), 0);
    assert_eq!(stats.released.load(Ordering::Relaxed), 1);
    assert_eq!(store.load(&root.thread_id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn corrupted_shared_record_fails_recovery_instead_of_reading_the_live_parent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = root(&threads).await;
    let branch = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            core_api::ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    let records = store.load(&branch.thread_id).await.unwrap();
    let ThreadEvent::HistoryPrefixBound { prefix, .. } = &records[1].event else {
        panic!("missing prefix")
    };
    let mut sql = crate::test_connection(&path).await;
    sqlx::query(
        "UPDATE history_records SET record_json = '{}' WHERE digest IN (SELECT record_digest FROM history_prefix_records WHERE prefix_digest = ?1)",
    ).bind(prefix.digest.as_str()).execute(&mut sql).await.unwrap();
    let reopened = ThreadController::with_store(store);
    assert!(
        reopened
            .read_thread(&branch.thread_id)
            .await
            .unwrap_err()
            .to_string()
            .contains("digest")
    );
}

#[tokio::test]
async fn version_14_prefix_index_migrates_without_rewriting_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let root = root(&threads).await;
    let turn = start(&threads, &root.thread_id).await.unwrap();
    threads
        .complete_turn(&root.thread_id, &turn.turn_id, "answer".into())
        .await
        .unwrap();
    let branch = threads
        .restore_message(
            &NoThreadWorktreeBinder,
            core_api::RestoreMessageRequest {
                history_only: false,
                command_id: CommandId::new("branch").unwrap(),
                source_thread_id: root.thread_id.clone(),
                item_id: threads.read_thread(&root.thread_id).await.unwrap().items[0]
                    .item_id()
                    .clone(),
                boundary: ash_protocol::MessageBoundary::After,
                title: "branch".into(),
            },
        )
        .await
        .unwrap();
    let bytes = serde_json::to_vec(&store.load(&branch.thread_id).await.unwrap()).unwrap();
    drop(threads);
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("ALTER TABLE thread_history_prefixes RENAME TO cursor_prefixes;
        CREATE TABLE thread_history_prefixes (thread_id TEXT PRIMARY KEY REFERENCES thread_streams(thread_id), prefix_digest TEXT NOT NULL REFERENCES history_prefixes(digest));
        INSERT INTO thread_history_prefixes SELECT thread_id, prefix_digest FROM cursor_prefixes;
        DROP TABLE cursor_prefixes;").execute(&mut connection).await.unwrap();
    prepare_legacy_event_store(&mut connection, 14).await;
    drop(connection);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    assert_eq!(
        serde_json::to_vec(&store.load(&branch.thread_id).await.unwrap()).unwrap(),
        bytes
    );
    let threads = ThreadController::with_store(store);
    let before = threads.read_thread(&branch.thread_id).await.unwrap();
    let undone = threads
        .move_thread_history(core_api::MoveThreadHistoryRequest {
            command_id: CommandId::new("undo").unwrap(),
            thread_id: branch.thread_id.clone(),
            expected_sequence: before.sequence,
            direction: ash_protocol::HistoryDirection::Undo,
        })
        .await
        .unwrap();
    assert!(undone.items.is_empty());
    let redone = threads
        .move_thread_history(core_api::MoveThreadHistoryRequest {
            command_id: CommandId::new("redo").unwrap(),
            thread_id: branch.thread_id,
            expected_sequence: undone.sequence,
            direction: ash_protocol::HistoryDirection::Redo,
        })
        .await
        .unwrap();
    assert_eq!(redone.items, before.items);
}
