use super::*;
use ash_core::ThreadController;
use ash_thread_store::ThreadEventPrecondition;

use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

async fn start(
    threads: &ThreadController,
    thread: &ThreadId,
    precondition: &ThreadEventPrecondition,
) -> Result<ash_core::StartTurnResult, core_api::CoreError> {
    threads
        .start_turn_with_admission(
            thread,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: ash_protocol::CommandId::new("repair").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                kind: Default::default(),
                instructions: ash_protocol::TurnInstructions::new(
                    "test",
                    "admission",
                    "1",
                    "Fix CI",
                )
                .unwrap(),
                policy_revision: "test".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "Fix CI".into(),
                }],
            },
            None,
            None,
            Some(precondition),
        )
        .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_revocation_and_turn_acceptance_have_one_order_across_connections() {
    for deletion_first in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.sqlite3");
        let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
        let deleting = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
        let threads = ThreadController::with_store(store.clone());
        let source = threads
            .start_thread(
                &ash_core::NoThreadWorktreeBinder,
                core_api::StartThreadRequest {
                    access: ash_protocol::SessionAccess::Workspace,
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                    command_id: ash_protocol::CommandId::new("source").unwrap(),
                    title: "Artifact source".into(),
                },
            )
            .await
            .unwrap()
            .thread_id;
        let repository =
            Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
        store
            .record_pull_request(&source, &repository, 7)
            .await
            .unwrap();
        let precondition = ThreadEventPrecondition::PullRequestArtifact {
            source_thread_id: source.clone(),
            artifact_id: store
                .pull_request_artifact_id(&source, &repository, 7)
                .await
                .unwrap()
                .unwrap(),
        };
        let before = threads.read_thread(&source).await.unwrap().sequence;
        let (inside, reached) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let mut resume = Some(resume);
        let mut pause = move || {
            if let Some(resume) = resume.take() {
                inside.send(()).unwrap();
                resume.recv_timeout(Duration::from_secs(10)).unwrap();
            }
        };
        if deletion_first {
            deleting
                .connection
                .lock()
                .await
                .lock_handle()
                .await
                .unwrap()
                .set_update_hook(move |update| {
                    if update.table == "thread_pull_requests" {
                        pause();
                    }
                });
        } else {
            store
                .with_writer_handle(|handle| {
                    handle.set_update_hook(move |update| {
                        if update.table == "thread_events" {
                            pause();
                        }
                    })
                })
                .await;
        }
        let (contended, waiting) = mpsc::channel();
        if !deletion_first {
            let mut contended = Some(contended);
            deleting
                .connection
                .lock()
                .await
                .lock_handle()
                .await
                .unwrap()
                .set_progress_handler(1, move || {
                    if let Some(signal) = contended.take() {
                        signal.send(()).unwrap();
                    }
                    true
                });
        }
        {
            let threads = Arc::new(threads);
            let admit = {
                let threads = threads.clone();
                let source = source.clone();
                let precondition = precondition.clone();
                move || async_utils::block_on(start(&threads, &source, &precondition))
            };
            let detach = {
                let source = source.clone();
                let repository = repository.clone();
                async move { deleting.detach_pull_request(&source, &repository, 7).await }
            };
            let (admission, deletion) = if deletion_first {
                let deletion = tokio::spawn(detach);
                reached.recv_timeout(Duration::from_secs(10)).unwrap();
                // Observe BEGIN IMMEDIATE on the SQLx worker while deletion owns the write lock.
                let (started, waiting) = mpsc::channel();
                let mut started = Some(started);
                store
                    .with_writer_handle(|handle| {
                        handle.set_progress_handler(1, move || {
                            if let Some(started) = started.take() {
                                started.send(()).unwrap();
                            }
                            true
                        })
                    })
                    .await;
                let admission = tokio::task::spawn_blocking(admit);
                waiting.recv_timeout(Duration::from_secs(10)).unwrap();
                release.send(()).unwrap();
                let deleted = deletion.await.unwrap();
                (admission.await.unwrap(), deleted)
            } else {
                let admission = tokio::task::spawn_blocking(admit);
                reached.recv_timeout(Duration::from_secs(10)).unwrap();
                let deletion = tokio::spawn(detach);
                waiting.recv_timeout(Duration::from_secs(10)).unwrap();
                release.send(()).unwrap();
                let accepted = admission.await.unwrap();

                (accepted, deletion.await.unwrap())
            };
            assert!(deletion.unwrap());
            if deletion_first {
                assert!(matches!(
                    admission,
                    Err(core_api::CoreError::ThreadStore(
                        ThreadStoreError::AuthorizationRevoked
                    ))
                ));
                let snapshot = threads.read_thread(&source).await.unwrap();
                assert_eq!(snapshot.sequence, before);
                assert!(snapshot.turns.is_empty());
            } else {
                let accepted = admission.unwrap();
                assert_eq!(threads.read_thread(&source).await.unwrap().turns.len(), 1);
                // A retry reconciles the existing receipt; it cannot add another Turn
                // or turn a committed admission into a post-revocation rejection.
                assert_eq!(
                    start(&threads, &source, &precondition)
                        .await
                        .unwrap()
                        .turn_id,
                    accepted.turn_id
                );
                assert_eq!(threads.read_thread(&source).await.unwrap().turns.len(), 1);
            }
        }
        assert_eq!(
            store
                .pull_request_artifact_id(&source, &repository, 7)
                .await
                .unwrap(),
            None
        );
    }
}
