use crate::CaptureState;
use crate::ChangeFile;
use crate::ChangeFileKind;
use crate::ChangeSetId;
use crate::CommitState;
use crate::MessageState;
use crate::TerminalTurnState;
use crate::TurnChangeError;
use crate::TurnChangeSet;
use crate::TurnChangeSetDraft;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use pretty_assertions::assert_eq;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

#[derive(Default)]
struct MemoryStore {
    records: Mutex<BTreeMap<ChangeSetId, TurnChangeSet>>,
}

#[async_trait::async_trait]
impl crate::TurnChangeStore for MemoryStore {
    async fn insert(&self, change_set: &TurnChangeSet) -> Result<(), crate::TurnChangeStoreError> {
        let mut records = self.records.lock().unwrap();
        if records.contains_key(&change_set.change_set_id) {
            return Err(crate::TurnChangeStoreError::AlreadyExists(
                change_set.change_set_id.to_string(),
            ));
        }
        records.insert(change_set.change_set_id.clone(), change_set.clone());
        Ok(())
    }

    async fn load(
        &self,
        change_set_id: &ChangeSetId,
    ) -> Result<TurnChangeSet, crate::TurnChangeStoreError> {
        self.records
            .lock()
            .unwrap()
            .get(change_set_id)
            .cloned()
            .ok_or_else(|| crate::TurnChangeStoreError::NotFound(change_set_id.to_string()))
    }

    async fn list_for_thread(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<TurnChangeSet>, crate::TurnChangeStoreError> {
        Ok(self
            .records
            .lock()
            .unwrap()
            .values()
            .filter(|record| &record.thread_id == thread_id)
            .cloned()
            .collect())
    }

    async fn compare_and_swap(
        &self,
        expected_revision: u64,
        change_set: &TurnChangeSet,
    ) -> Result<(), crate::TurnChangeStoreError> {
        let mut records = self.records.lock().unwrap();
        let current = records.get(&change_set.change_set_id).ok_or_else(|| {
            crate::TurnChangeStoreError::NotFound(change_set.change_set_id.to_string())
        })?;
        if current.revision != expected_revision {
            return Err(crate::TurnChangeStoreError::RevisionConflict {
                expected: expected_revision,
                actual: current.revision,
            });
        }
        records.insert(change_set.change_set_id.clone(), change_set.clone());
        Ok(())
    }
}

fn open_change_set() -> TurnChangeSet {
    TurnChangeSet::open(TurnChangeSetDraft {
        change_set_id: ChangeSetId::new("changes-1").unwrap(),
        session_id: SessionId::new("session-1").unwrap(),
        thread_id: ThreadId::new("thread-1").unwrap(),
        turn_id: TurnId::new("turn-1").unwrap(),
        repository_id: "repository-1".into(),
        worktree_root: PathBuf::from("/dir/repository-1"),
        git_common_dir: std::path::PathBuf::from("/dir/repository-1/.git"),
        target_branch: Some("main".into()),
        base_object_id: Some("head".into()),
        before_tree: "before".into(),
        baseline_dependency_paths: BTreeSet::new(),
        message_state: MessageState::Unconfigured,
    })
    .unwrap()
}

fn file() -> ChangeFile {
    ChangeFile {
        path: PathBuf::from("src/lib.rs"),
        previous_path: None,
        kind: ChangeFileKind::Modified,
        before_object_id: Some("old".into()),
        after_object_id: Some("new".into()),
        before_mode: Some("100644".into()),
        after_mode: Some("100644".into()),
        binary: false,
        additions: 3,
        deletions: 1,
    }
}

#[tokio::test(flavor = "current_thread")]
async fn commit_message_request_requires_the_target_turn_boundary_before_reading_git() {
    assert!(matches!(
        open_change_set().commit_message_request([], "").await,
        Err(crate::CommitMessageError::MissingTurnBoundary)
    ));
}

#[test]
fn sealed_change_set_preserves_manual_draft_when_generation_finishes() {
    let mut change_set = open_change_set();
    change_set
        .seal(
            "after".into(),
            TerminalTurnState::Completed,
            vec![file()],
            BTreeSet::new(),
        )
        .unwrap();
    change_set.queue_message().unwrap();
    change_set.begin_message_generation().unwrap();
    change_set
        .update_draft("fix(core): keep the manual wording".into())
        .unwrap();
    change_set
        .finish_message_generation("fix(core): generated wording".into())
        .unwrap();

    assert_eq!(
        (
            change_set.capture_state,
            change_set.message_state,
            change_set.generated_message.as_deref(),
            change_set.draft_message.as_deref(),
        ),
        (
            CaptureState::Sealed,
            MessageState::Ready,
            Some("fix(core): generated wording"),
            Some("fix(core): keep the manual wording"),
        )
    );
}

#[test]
fn evidence_digest_tracks_effects_but_not_commit_message_state() {
    let mut change_set = open_change_set();
    assert_eq!(
        change_set.evidence_digest(),
        Err(TurnChangeError::InvalidTransition)
    );
    change_set
        .seal(
            "after".into(),
            TerminalTurnState::Completed,
            vec![file()],
            BTreeSet::new(),
        )
        .unwrap();
    let sealed = change_set.evidence_digest().unwrap();
    change_set
        .update_draft("fix(core): describe the sealed result".into())
        .unwrap();
    assert_eq!(change_set.evidence_digest().unwrap(), sealed);

    let mut changed_effect = change_set.clone();
    changed_effect.files[0].additions += 1;
    assert_ne!(changed_effect.evidence_digest().unwrap(), sealed);
}

#[test]
fn selection_keeps_dependency_evidence_without_forcing_whole_turn_commits() {
    let mut record = open_change_set();
    record
        .seal(
            "after".into(),
            TerminalTurnState::Interrupted,
            vec![file()],
            BTreeSet::from([ChangeSetId::new("dependency").unwrap()]),
        )
        .unwrap();
    record
        .external_dependency_paths
        .insert("src/config.rs".into());
    let selection = crate::TurnCommitSelection {
        change_set_id: record.change_set_id.clone(),
        expected_revision: record.revision,
        paths: vec![file().path],
    };
    assert!(
        crate::validate_selection(
            &[record.clone()],
            &record.session_id,
            &record.thread_id,
            &[selection]
        )
        .is_ok()
    );
    assert_eq!(record.commit_state, CommitState::Idle);
    assert_eq!(
        record.dependencies,
        BTreeSet::from([ChangeSetId::new("dependency").unwrap()])
    );
}

#[test]
fn open_or_incomplete_change_set_cannot_be_selected_for_commit() {
    let mut record = open_change_set();
    for state in [crate::CaptureState::Open, crate::CaptureState::Incomplete] {
        record.capture_state = state;
        let selection = crate::TurnCommitSelection {
            change_set_id: record.change_set_id.clone(),
            expected_revision: record.revision,
            paths: vec![file().path],
        };
        assert!(
            crate::validate_selection(
                &[record.clone()],
                &record.session_id,
                &record.thread_id,
                &[selection]
            )
            .is_err()
        );
    }
}

#[tokio::test]
async fn ledger_seals_rename_mode_and_line_statistics_from_immutable_trees() {
    let directory = tempfile::tempdir().unwrap();
    run_git(
        directory.path(),
        &["init", "--quiet", "--initial-branch=main"],
    );
    std::fs::write(directory.path().join("before.txt"), "one\ntwo\n").unwrap();
    run_git(directory.path(), &["add", "."]);
    run_git(directory.path(), &["commit", "--quiet", "-m", "initial"]);
    let head = run_git(directory.path(), &["rev-parse", "HEAD"]);
    let store = std::sync::Arc::new(MemoryStore::default());
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store);
    let session_id = SessionId::new("session-1").unwrap();
    let thread_id = ThreadId::new("thread-1").unwrap();
    let turn_id = TurnId::new("turn-1").unwrap();
    ledger
        .begin_turn(crate::TurnChangeBeginRequest {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            repositories: vec![crate::RepositoryCaptureTarget {
                repository_id: "repository-1".into(),
                worktree_root: directory.path().to_path_buf(),
                target_branch: Some("main".into()),
                base_object_id: Some(head),
                baseline_tree: run_git(directory.path(), &["rev-parse", "HEAD^{tree}"]),
            }],
            commit_message_configured: true,
            opaque_dependencies: false,
        })
        .await
        .unwrap();

    std::fs::rename(
        directory.path().join("before.txt"),
        directory.path().join("after.txt"),
    )
    .unwrap();
    std::fs::write(directory.path().join("after.txt"), "one\ntwo\nthree\n").unwrap();
    ledger
        .record_tool_scope(crate::ToolChangeScope {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            read_paths: BTreeSet::from([PathBuf::from("before.txt")]),
            write_paths: BTreeSet::from([PathBuf::from("before.txt"), PathBuf::from("after.txt")]),
            repository_paths: BTreeMap::from([("repository-1".into(), PathBuf::from("."))]),
            opaque_dependencies: false,
        })
        .await
        .unwrap();
    let open = ledger
        .refresh_turn(session_id.clone(), thread_id.clone(), turn_id.clone())
        .await
        .unwrap();
    assert_eq!(open[0].capture_state, CaptureState::Open);
    assert!(
        open[0].after_tree.is_some(),
        "live summaries need an immutable endpoint"
    );
    assert_eq!(open[0].files.len(), 1);
    assert_eq!(open[0].files[0].kind, ChangeFileKind::Renamed);
    let sealed = ledger
        .seal_turn(crate::TurnChangeSealRequest {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            terminal_state: TerminalTurnState::Completed,
        })
        .await
        .unwrap();

    assert_eq!(sealed.len(), 1);
    assert_eq!(sealed[0].capture_state, CaptureState::Sealed);
    assert_eq!(sealed[0].files.len(), 1);
    assert_eq!(sealed[0].files[0].kind, ChangeFileKind::Renamed);
    assert_eq!(sealed[0].files[0].path, PathBuf::from("after.txt"));
    assert_eq!(
        sealed[0].files[0].previous_path,
        Some(PathBuf::from("before.txt"))
    );
    assert_eq!(sealed[0].files[0].additions, 1);
    assert_eq!(sealed[0].files[0].deletions, 0);
    assert_eq!(sealed[0].files[0].before_mode.as_deref(), Some("100644"));
    assert_eq!(sealed[0].files[0].after_mode.as_deref(), Some("100644"));
    assert_eq!(
        ledger
            .refresh_turn(session_id, thread_id, turn_id)
            .await
            .unwrap(),
        sealed
    );
}

#[tokio::test]
async fn message_checkpoint_pins_survive_ledger_restart_and_a_conflicting_capture() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    run_git(root, &["init", "--quiet", "--initial-branch=main"]);
    std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
    run_git(root, &["add", "."]);
    run_git(root, &["commit", "--quiet", "-m", "initial"]);
    let head = run_git(root, &["rev-parse", "HEAD"]);
    let target = crate::MessageCaptureTarget {
        repository_id: "repository".into(),
        worktree_root: root.to_path_buf(),
        relative_path: PathBuf::from("."),
        target_branch: Some("main".into()),
        target_head: head.clone(),
        target_unborn: false,
    };
    let store = std::sync::Arc::new(MemoryStore::default());
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store.clone());
    let [first]: [_; 1] = ledger
        .capture_message("first".into(), vec![target.clone()], None)
        .await
        .unwrap()
        .checkpoints
        .try_into()
        .unwrap();
    drop(ledger);

    std::fs::write(root.join("tracked.txt"), "external edit\n").unwrap();
    std::fs::write(root.join("new.txt"), "untracked file\n").unwrap();
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store);
    assert_eq!(
        run_git(root, &["show", &format!("{}:tracked.txt", first.reference)]),
        "initial"
    );
    // Leave only the destination ref, so Git has to reject the whole pair when
    // the second create collides. The rejected capture must also leave that ref alone.
    run_git(root, &["update-ref", "-d", &first.reference]);
    assert!(
        ledger
            .capture_message("first".into(), vec![target.clone()], None)
            .await
            .is_err()
    );
    assert_eq!(
        run_git(
            root,
            &["for-each-ref", "--format=%(refname)", "refs/ash/messages/"]
        ),
        first.target_reference
    );
    assert_eq!(run_git(root, &["rev-parse", &first.target_reference]), head);

    let [second]: [_; 1] = ledger
        .capture_message("second".into(), vec![target], None)
        .await
        .unwrap()
        .checkpoints
        .try_into()
        .unwrap();
    ledger.release_message(first).await.unwrap();
    drop(ledger);
    assert_eq!(
        run_git(
            root,
            &["show", &format!("{}:tracked.txt", second.reference)]
        ),
        "external edit"
    );
    assert_eq!(
        run_git(root, &["show", &format!("{}:new.txt", second.reference)]),
        "untracked file"
    );
    assert_eq!(
        run_git(root, &["rev-parse", &second.target_reference]),
        head
    );
}

#[tokio::test]
async fn result_checkpoint_refreshes_open_changes_without_claiming_external_edits() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    run_git(root, &["init", "--quiet", "--initial-branch=main"]);
    std::fs::write(root.join("tracked.txt"), "original\n").unwrap();
    run_git(root, &["add", "."]);
    run_git(root, &["commit", "--quiet", "-m", "initial"]);
    let head = run_git(root, &["rev-parse", "HEAD"]);
    let turn = crate::MessageCaptureTurn {
        session_id: SessionId::new("session").unwrap(),
        thread_id: ThreadId::new("thread").unwrap(),
        turn_id: TurnId::new("turn").unwrap(),
    };
    let target = crate::MessageCaptureTarget {
        repository_id: "repository".into(),
        worktree_root: root.to_path_buf(),
        relative_path: PathBuf::from("."),
        target_branch: Some("main".into()),
        target_head: head.clone(),
        target_unborn: false,
    };
    let ledger = crate::TurnChangeLedger::start(
        &tokio::runtime::Handle::current(),
        std::sync::Arc::new(MemoryStore::default()),
    );
    ledger
        .begin_turn(crate::TurnChangeBeginRequest {
            session_id: turn.session_id.clone(),
            thread_id: turn.thread_id.clone(),
            turn_id: turn.turn_id.clone(),
            repositories: vec![crate::RepositoryCaptureTarget {
                repository_id: target.repository_id.clone(),
                worktree_root: target.worktree_root.clone(),
                target_branch: target.target_branch.clone(),
                base_object_id: Some(head),
                baseline_tree: run_git(root, &["rev-parse", "HEAD^{tree}"]),
            }],
            commit_message_configured: false,
            opaque_dependencies: false,
        })
        .await
        .unwrap();
    let call = ledger
        .capture_message("call".into(), vec![target.clone()], None)
        .await
        .unwrap();

    std::fs::write(root.join("tracked.txt"), "external edit\n").unwrap();
    std::fs::write(root.join("new.txt"), "untracked\n").unwrap();
    let result = ledger
        .capture_message("result".into(), vec![target], Some(turn.clone()))
        .await
        .unwrap();
    let [live]: [_; 1] = result.refreshed.unwrap().try_into().unwrap();
    assert_eq!(live.capture_state, CaptureState::Open);
    assert_eq!(
        live.after_tree.as_deref(),
        Some(result.checkpoints[0].tree_id.as_str())
    );
    assert_eq!(live.files.len(), 2);
    assert!(live.write_paths.is_empty());
    assert_eq!(
        run_git(
            root,
            &[
                "show",
                &format!("{}:tracked.txt", call.checkpoints[0].reference)
            ]
        ),
        "original"
    );
    assert_eq!(
        run_git(
            root,
            &[
                "show",
                &format!("{}:new.txt", result.checkpoints[0].reference)
            ]
        ),
        "untracked"
    );
    std::fs::write(root.join("after.txt"), "another external edit\n").unwrap();
    let sealed = ledger
        .seal_turn(crate::TurnChangeSealRequest {
            session_id: turn.session_id,
            thread_id: turn.thread_id,
            turn_id: turn.turn_id,
            terminal_state: TerminalTurnState::Completed,
        })
        .await
        .unwrap();
    assert_eq!(sealed[0].capture_state, CaptureState::Incomplete);
    assert_eq!(sealed[0].files.len(), 3);
}

#[tokio::test]
async fn ledger_reuses_existing_baseline_after_git_metadata_becomes_unavailable() {
    let directory = tempfile::tempdir().unwrap();
    run_git(directory.path(), &["init", "--quiet"]);
    std::fs::write(
        directory.path().join("baseline.txt"),
        "pre-existing change\n",
    )
    .unwrap();
    run_git(directory.path(), &["add", "baseline.txt"]);
    let request = crate::TurnChangeBeginRequest {
        session_id: SessionId::new("session-baseline").unwrap(),
        thread_id: ThreadId::new("thread-baseline").unwrap(),
        turn_id: TurnId::new("turn-baseline").unwrap(),
        repositories: vec![crate::RepositoryCaptureTarget {
            repository_id: "repository-baseline".into(),
            worktree_root: directory.path().to_path_buf(),
            target_branch: None,
            base_object_id: None,
            baseline_tree: run_git(directory.path(), &["write-tree"]),
        }],
        commit_message_configured: false,
        opaque_dependencies: false,
    };
    let store = std::sync::Arc::new(MemoryStore::default());
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store.clone());
    let records = ledger.begin_turn(request.clone()).await.unwrap();
    assert_eq!(
        records[0].baseline_dependency_paths,
        BTreeSet::from([PathBuf::from("baseline.txt")])
    );
    drop(ledger);

    std::fs::rename(
        directory.path().join(".git"),
        directory.path().join("git-metadata"),
    )
    .unwrap();
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store);
    assert_eq!(ledger.begin_turn(request.clone()).await.unwrap(), records);
    assert!(matches!(
        ledger
            .begin_turn(crate::TurnChangeBeginRequest {
                turn_id: TurnId::new("turn-without-capture").unwrap(),
                ..request
            })
            .await,
        Err(crate::TurnChangeLedgerError::Baseline(_))
    ));
}

#[tokio::test]
async fn opaque_reads_do_not_claim_writes_outside_a_recorded_execution_window() {
    let directory = tempfile::tempdir().unwrap();
    run_git(
        directory.path(),
        &["init", "--quiet", "--initial-branch=main"],
    );
    std::fs::write(directory.path().join("tracked.txt"), "before\n").unwrap();
    run_git(directory.path(), &["add", "."]);
    run_git(directory.path(), &["commit", "--quiet", "-m", "initial"]);
    let head = run_git(directory.path(), &["rev-parse", "HEAD"]);
    let store = std::sync::Arc::new(MemoryStore::default());
    let ledger = crate::TurnChangeLedger::start(&tokio::runtime::Handle::current(), store);
    let session_id = SessionId::new("session-opaque").unwrap();
    let thread_id = ThreadId::new("thread-opaque").unwrap();
    let turn_id = TurnId::new("turn-opaque").unwrap();
    ledger
        .begin_turn(crate::TurnChangeBeginRequest {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            repositories: vec![crate::RepositoryCaptureTarget {
                repository_id: "repository-opaque".into(),
                worktree_root: directory.path().to_path_buf(),
                target_branch: Some("main".into()),
                base_object_id: Some(head),
                baseline_tree: run_git(directory.path(), &["rev-parse", "HEAD^{tree}"]),
            }],
            commit_message_configured: false,
            opaque_dependencies: true,
        })
        .await
        .unwrap();

    std::fs::write(directory.path().join("tracked.txt"), "outside lifecycle\n").unwrap();
    let sealed = ledger
        .seal_turn(crate::TurnChangeSealRequest {
            session_id,
            thread_id,
            turn_id,
            terminal_state: TerminalTurnState::Completed,
        })
        .await
        .unwrap();

    assert_eq!(sealed[0].capture_state, CaptureState::Incomplete);
    assert!(
        sealed[0].warnings[0].contains("writes outside a known Tool lifecycle"),
        "warning was {:?}",
        sealed[0].warnings
    );
}

fn run_git(root: &std::path::Path, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=Ash Test",
            "-c",
            "user.email=ash@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
        ])
        .args(arguments)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {arguments:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

#[tokio::test]
async fn checkpoint_leases_exclude_writes_only_in_their_own_thread() {
    let tracker = crate::WriteLifecycleTracker::default();
    let first = ThreadId::new("first").unwrap();
    let second = ThreadId::new("second").unwrap();
    let turn = TurnId::new("turn").unwrap();
    tracker.begin(&first, &turn).await.unwrap();
    assert!(tracker.try_checkpoint(&first).unwrap().is_none());
    let lease = tracker.try_checkpoint(&second).unwrap().unwrap();
    tracker.end(&first, &turn);
    assert!(tracker.try_checkpoint(&first).unwrap().is_some());
    let writer = tracker.begin(&second, &turn);
    tokio::pin!(writer);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(30), &mut writer)
            .await
            .is_err()
    );
    drop(lease);
    tokio::time::timeout(std::time::Duration::from_secs(2), writer)
        .await
        .unwrap()
        .unwrap();
    tracker.end(&second, &turn);
    assert!(tracker.try_checkpoint(&second).unwrap().is_some());
}

#[test]
fn selection_rejects_stale_repeated_unknown_and_wrong_owner_changes() {
    let mut record = open_change_set();
    record
        .seal(
            "after".into(),
            TerminalTurnState::Completed,
            vec![file()],
            BTreeSet::new(),
        )
        .unwrap();
    let valid = crate::TurnCommitSelection {
        change_set_id: record.change_set_id.clone(),
        expected_revision: record.revision,
        paths: vec![file().path],
    };
    for selection in [
        crate::TurnCommitSelection {
            expected_revision: valid.expected_revision - 1,
            ..valid.clone()
        },
        crate::TurnCommitSelection {
            paths: Vec::new(),
            ..valid.clone()
        },
        crate::TurnCommitSelection {
            paths: vec![file().path, file().path],
            ..valid.clone()
        },
        crate::TurnCommitSelection {
            paths: vec!["unknown.rs".into()],
            ..valid.clone()
        },
    ] {
        assert!(
            crate::validate_selection(
                &[record.clone()],
                &record.session_id,
                &record.thread_id,
                &[selection]
            )
            .is_err()
        );
    }
    assert!(
        crate::validate_selection(
            &[record.clone()],
            &record.session_id,
            &record.thread_id,
            &[valid.clone(), valid.clone()]
        )
        .is_err()
    );
    assert!(
        crate::validate_selection(
            &[record.clone()],
            &SessionId::new("other").unwrap(),
            &record.thread_id,
            &[valid.clone()]
        )
        .is_err()
    );
    assert!(
        crate::validate_selection(
            &[record.clone()],
            &record.session_id,
            &ThreadId::new("other").unwrap(),
            &[valid]
        )
        .is_err()
    );
}

#[tokio::test]
async fn relocated_object_store_does_not_change_sealed_evidence() {
    use crate::TurnChangeStore;
    let store = MemoryStore::default();
    let mut record = open_change_set();
    record
        .seal(
            "after".into(),
            TerminalTurnState::Completed,
            vec![file()],
            BTreeSet::new(),
        )
        .unwrap();
    let evidence = record.evidence_digest().unwrap();
    store.insert(&record).await.unwrap();
    crate::relocate_capture_objects(
        &store,
        &record.thread_id,
        &record.repository_id,
        std::path::Path::new("/other/.git"),
    )
    .await
    .unwrap();
    let relocated = store.load(&record.change_set_id).await.unwrap();
    assert_eq!(relocated.evidence_digest().unwrap(), evidence);
    assert_eq!(relocated.revision, record.revision + 1);
    assert_eq!(relocated.git_common_dir, PathBuf::from("/other/.git"));
    crate::relocate_capture_objects(
        &store,
        &record.thread_id,
        &record.repository_id,
        &relocated.git_common_dir,
    )
    .await
    .unwrap();
    assert_eq!(store.load(&record.change_set_id).await.unwrap(), relocated);
}

#[tokio::test]
async fn checkpoint_summary_nets_renames_reversals_and_isolates_repository_paths() {
    let directory = tempfile::tempdir().unwrap();
    run_git(
        directory.path(),
        &["init", "--quiet", "--initial-branch=main"],
    );
    std::fs::write(directory.path().join("note"), "baseline\n").unwrap();
    run_git(directory.path(), &["add", "."]);
    let before = run_git(directory.path(), &["write-tree"]);
    std::fs::write(directory.path().join("note"), "middle\n").unwrap();
    run_git(directory.path(), &["add", "."]);
    let middle = run_git(directory.path(), &["write-tree"]);
    std::fs::write(directory.path().join("note"), "baseline\n").unwrap();
    std::fs::rename(
        directory.path().join("note"),
        directory.path().join("renamed"),
    )
    .unwrap();
    std::fs::write(directory.path().join("binary"), [0, 1, 2]).unwrap();
    run_git(directory.path(), &["add", "-A"]);
    run_git(directory.path(), &["update-index", "--chmod=+x", "renamed"]);
    let after = run_git(directory.path(), &["write-tree"]);
    let comparison = |id: &str, tree: &str| crate::CheckpointComparison {
        repository_id: id.into(),
        git_directory: directory.path().join(".git"),
        before: ash_git::GitTreeId::new(before.clone()).unwrap(),
        after: ash_git::GitTreeId::new(tree.to_string()).unwrap(),
    };
    let inputs = crate::CheckpointComparisonSet::new(
        3,
        vec![comparison("b", &after), comparison("a", &after)],
    );
    let ordered = crate::CheckpointComparisonSet::new(
        3,
        vec![comparison("a", &after), comparison("b", &after)],
    );
    assert_eq!(inputs.revision(), ordered.revision());
    let summary = inputs.summarize().await.unwrap();
    assert_eq!(summary.revision, inputs.revision());
    assert_eq!(summary.repositories.len(), 2);
    for repository in &summary.repositories {
        assert_eq!(repository.files.len(), 2);
        assert!(repository.files.iter().any(|file| file.binary));
        let rename = repository
            .files
            .iter()
            .find(|file| file.kind == ChangeFileKind::Renamed)
            .unwrap();
        assert_eq!(rename.previous_path, Some(PathBuf::from("note")));
        assert_eq!((rename.additions, rename.deletions), (0, 0));
        assert_eq!(rename.before_mode.as_deref(), Some("100644"));
        assert_eq!(rename.after_mode.as_deref(), Some("100755"));
    }
    let restored = crate::CheckpointComparisonSet::new(4, vec![comparison("a", &middle)])
        .summarize()
        .await
        .unwrap();
    assert_eq!(
        restored.repositories[0].files[0].path,
        PathBuf::from("note")
    );
    assert_eq!(restored.repositories[0].files.len(), 1);
    let reversed = crate::CheckpointComparisonSet::new(5, vec![comparison("a", &before)])
        .summarize()
        .await
        .unwrap();
    assert!(reversed.repositories[0].files.is_empty());
    let aba = crate::CheckpointComparisonSet::new(6, vec![comparison("a", &before)]);
    assert_ne!(reversed.revision, aba.revision());
}

#[tokio::test]
async fn watcher_rechecks_writes_started_during_git_refresh() {
    use crate::TurnChangeStore;
    let tracker = crate::WriteLifecycleTracker::default();
    let store = MemoryStore::default();
    let mut snapshot = open_change_set();
    snapshot.files.push(file());
    store.insert(&snapshot).await.unwrap();
    let check = |record| crate::watcher::has_unexplained_write(record, &store, &tracker);
    let observed = std::slice::from_ref(&snapshot);
    assert!(check(observed).await);
    tracker
        .begin(&snapshot.thread_id, &snapshot.turn_id)
        .await
        .unwrap();
    assert!(!check(observed).await);
    let mut current = snapshot.clone();
    current.record_tool_scope([], [file().path], false).unwrap();
    store
        .compare_and_swap(snapshot.revision, &current)
        .await
        .unwrap();
    tracker.end(&snapshot.thread_id, &snapshot.turn_id);
    assert!(!check(observed).await);
    let mut external = snapshot.clone();
    external.files[0].previous_path = Some("unowned.rs".into());
    assert!(crate::watcher::has_unexplained_write(&[external], &store, &tracker).await);
}
