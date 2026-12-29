use super::SqliteThreadStore;
use super::SqliteTurnChangeStore;
use super::SqliteUsageStore;
use super::TurnChangeCommandOutcome;
use crate::event_store_fixture::prepare_legacy_event_store;
use ash_core::CreateThreadRequest;
use ash_core::NoThreadWorktreeBinder;
use ash_core::RequestTurnInteraction;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_history::CURRENT_STORED_EVENT_SCHEMA_VERSION;
use ash_history::EventId;
use ash_history::StoredEvent;
use ash_history::Timestamp;
use ash_protocol::CommandId;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::SessionManagerInfo;
use ash_protocol::SessionThread;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadStatus;
use ash_protocol::TurnId;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadEventBatch;
use ash_thread_store::ThreadStore;
use ash_thread_store::ThreadStoreError;
use ash_thread_store::session_from_catalog;
use ash_usage_store::UsageStore;
use git_turn_changes::ChangeSetId;
use git_turn_changes::MessageState;
use git_turn_changes::TerminalTurnState;
use git_turn_changes::TurnChangeSet;
use git_turn_changes::TurnChangeSetDraft;
use git_turn_changes::TurnChangeStore;
use git_turn_changes::TurnChangeStoreError;
use git_turn_changes::TurnCommitStore;
use sqlx::Row;
use std::collections::BTreeMap;
use std::fs;
use std::sync::Arc;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

fn database_path(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "ash-sqlite-{label}-{}-{}.sqlite3",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

#[tokio::test]
async fn session_search_backfills_version_two_history_without_replaying_events() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-backfill.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 2).await;
    let events = store.load(&thread_id).await.unwrap();
    drop(threads);
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("DROP TABLE session_search_keys;
             DROP TABLE session_message_search;
             UPDATE ash_schema_migrations SET version = 2 WHERE component = 'thread-history-index';").execute(&mut connection).await
        .unwrap();
    drop(connection);
    let store = SqliteThreadStore::open(&path).await.unwrap();
    let results = store
        .list_sessions_page(&ash_thread_store::SessionCatalogQuery {
            search: Some("contin tas".into()),
            after: None,
            limit: std::num::NonZeroU32::new(1).unwrap(),
            access: Some(ash_protocol::SessionAccess::Workspace),
            archived: Some(false),
        })
        .await
        .unwrap();
    assert_eq!(results.sessions.len(), 1);
    assert_eq!(results.sessions[0].session_id.as_str(), thread_id.as_str());
    assert_eq!(store.load(&thread_id).await.unwrap(), events);
}

#[tokio::test]
async fn manual_pull_requests_survive_reopen_and_follow_session_deletion() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let session = SessionId::new("session").unwrap();
    let root = ThreadId::new("session").unwrap();
    let other_session = SessionId::new("other").unwrap();
    let other = ThreadId::new("other").unwrap();
    let repository =
        github::Repository::new("GitHub.com".into(), "TEAM".into(), "Repo".into()).unwrap();
    let normalized =
        github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    {
        let store = SqliteThreadStore::open(&path).await.unwrap();
        append_created_thread(&store, &session, &root, 1).await;
        append_created_thread(&store, &other_session, &other, 2).await;
        assert!(
            store
                .attach_pull_request(&root, &repository, 7)
                .await
                .unwrap()
        );
        assert!(
            !store
                .attach_pull_request(&root, &normalized, 7)
                .await
                .unwrap()
        );
        assert!(
            store
                .record_pull_request(&root, &normalized, 7)
                .await
                .unwrap()
        );
        assert!(
            !store
                .record_pull_request(&root, &normalized, 7)
                .await
                .unwrap()
        );
        assert!(
            !store
                .attach_pull_request(&root, &normalized, 7)
                .await
                .unwrap()
        );
        store
            .attach_pull_request(&other, &normalized, 8)
            .await
            .unwrap();
        assert!(
            store
                .attach_pull_request(&root, &repository, 0)
                .await
                .is_err()
        );
    }
    let store = SqliteThreadStore::open(&path).await.unwrap();
    let artifact_id = store
        .pull_request_artifact_id(&root, &normalized, 7)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        store.list_pull_requests(&root).await.unwrap(),
        vec![(normalized.clone(), 7, true, Some(artifact_id.clone()), None)]
    );
    assert!(
        store
            .detach_pull_request(&root, &repository, 7)
            .await
            .unwrap()
    );
    assert!(
        !store
            .detach_pull_request(&root, &repository, 7)
            .await
            .unwrap()
    );
    assert!(
        store
            .record_pull_request(&root, &repository, 7)
            .await
            .unwrap()
    );
    assert_ne!(
        store
            .pull_request_artifact_id(&root, &repository, 7)
            .await
            .unwrap()
            .as_deref(),
        Some(artifact_id.as_str())
    );
    store.delete_session(&session).await.unwrap();
    assert!(store.list_pull_requests(&root).await.unwrap().is_empty());
    assert_eq!(
        store.list_pull_requests(&other).await.unwrap(),
        vec![(normalized, 8, false, None, None)]
    );
}

#[tokio::test]
async fn manual_artifact_action_is_durable_and_scoped_to_its_attachment() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let session = SessionId::new("session").unwrap();
    let root = ThreadId::new("session").unwrap();
    let repository =
        github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &root, 1).await;
    store
        .record_pull_request(&root, &repository, 7)
        .await
        .unwrap();
    let artifact = store
        .pull_request_artifact_id(&root, &repository, 7)
        .await
        .unwrap()
        .unwrap();
    let head = "a".repeat(40);
    let request = |operation_id| crate::ArtifactActionRequest {
        operation_id,
        thread: &root,
        artifact: &artifact,
        repository: &repository,
        number: 7,
        action: "merge",
        method: "squash",
        head: &head,
    };
    for action in ["markReady", "disableAutoMerge"] {
        let lifecycle = |id| crate::ArtifactActionRequest {
            action,
            method: "",
            ..request(id)
        };
        store
            .begin_artifact_action(lifecycle(action))
            .await
            .unwrap();
        assert!(
            store
                .begin_artifact_action(lifecycle("duplicate"))
                .await
                .is_err()
        );
        store.finish_artifact_action(action, true).await.unwrap();
        let recorded = &store.latest_artifact_actions(&root).await.unwrap()[&artifact];
        assert_eq!(recorded.action, action);
        assert_eq!(recorded.state, "accepted");
    }
    store.begin_artifact_action(request("first")).await.unwrap();
    drop(store);
    let store = SqliteThreadStore::open(&path).await.unwrap();
    assert!(store.begin_artifact_action(request("first")).await.is_err());
    assert!(
        store
            .begin_artifact_action(request("independent-monitor"))
            .await
            .is_err()
    );
    assert_eq!(
        store.latest_artifact_actions(&root).await.unwrap()[&artifact].state,
        "unconfirmed"
    );
    store.finish_artifact_action("first", false).await.unwrap();
    assert_eq!(
        store.latest_artifact_actions(&root).await.unwrap()[&artifact].state,
        "rejected"
    );
    store
        .begin_artifact_action(request("second"))
        .await
        .unwrap();
    store.finish_artifact_action("second", true).await.unwrap();
    store.finish_artifact_action("second", false).await.unwrap();
    assert_eq!(
        store.latest_artifact_actions(&root).await.unwrap()[&artifact].state,
        "accepted"
    );
    store
        .detach_pull_request(&root, &repository, 7)
        .await
        .unwrap();
    store
        .record_pull_request(&root, &repository, 7)
        .await
        .unwrap();
    assert!(store.begin_artifact_action(request("third")).await.is_err());
    assert!(
        store
            .latest_artifact_actions(&root)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn manual_issues_survive_reopen_and_follow_session_deletion() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let session = SessionId::new("session").unwrap();
    let root = ThreadId::new("session").unwrap();
    let other_session = SessionId::new("other").unwrap();
    let other = ThreadId::new("other").unwrap();
    let repository =
        github::Repository::new("GitHub.com".into(), "TEAM".into(), "Repo".into()).unwrap();
    let normalized =
        github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    {
        let store = SqliteThreadStore::open(&path).await.unwrap();
        append_created_thread(&store, &session, &root, 1).await;
        append_created_thread(&store, &other_session, &other, 2).await;
        assert!(store.attach_issue(&root, &repository, 7).await.unwrap());
        assert!(!store.attach_issue(&root, &normalized, 7).await.unwrap());
        store.attach_issue(&other, &normalized, 8).await.unwrap();
        assert!(store.attach_issue(&root, &repository, 0).await.is_err());
    }
    let store = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(
        store.list_issues(&root).await.unwrap(),
        vec![(normalized.clone(), 7)]
    );
    assert!(store.detach_issue(&root, &repository, 7).await.unwrap());
    assert!(!store.detach_issue(&root, &repository, 7).await.unwrap());
    store.attach_issue(&root, &repository, 9).await.unwrap();
    store.delete_session(&session).await.unwrap();
    assert!(store.list_issues(&root).await.unwrap().is_empty());
    assert_eq!(
        store.list_issues(&other).await.unwrap(),
        vec![(normalized, 8)]
    );
}

#[tokio::test]
async fn schema_13_upgrade_keeps_prs_and_adds_issue_references_with_freeze_triggers() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let session = SessionId::new("upgrade").unwrap();
    let root = ThreadId::new("upgrade").unwrap();
    let repository =
        github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    {
        let store = SqliteThreadStore::open(&path).await.unwrap();
        append_created_thread(&store, &session, &root, 1).await;
        store
            .attach_pull_request(&root, &repository, 7)
            .await
            .unwrap();
    }
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("DROP TABLE thread_issues; ALTER TABLE thread_pull_requests DROP COLUMN artifact_source_turn; ALTER TABLE thread_pull_requests DROP COLUMN artifact_source_thread; ALTER TABLE thread_pull_requests DROP COLUMN artifact_id; ALTER TABLE thread_pull_requests DROP COLUMN is_artifact;").execute(&mut connection).await.unwrap();
    prepare_legacy_event_store(&mut connection, 13).await;
    drop(connection);
    let store = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(
        store.list_pull_requests(&root).await.unwrap(),
        vec![(repository.clone(), 7, false, None, None)]
    );
    assert!(store.attach_issue(&root, &repository, 7).await.unwrap());
    assert_eq!(
        store.list_issues(&root).await.unwrap(),
        vec![(repository, 7)]
    );
    let mut connection = crate::test_connection(&path).await;
    let triggers: u32 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'thread_issues'",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(triggers, 3);
}

fn open_change_set(thread_id: ThreadId) -> TurnChangeSet {
    TurnChangeSet::open(TurnChangeSetDraft {
        change_set_id: ChangeSetId::new("changes-1").unwrap(),
        session_id: SessionId::new("session-1").unwrap(),
        thread_id,
        turn_id: TurnId::new("turn-1").unwrap(),
        repository_id: "repository-1".into(),
        worktree_root: std::path::PathBuf::from("/dir/repository-1"),
        git_common_dir: std::path::PathBuf::from("/dir/repository-1/.git"),
        target_branch: Some("main".into()),
        base_object_id: Some("head".into()),
        before_tree: "before".into(),
        baseline_dependency_paths: std::collections::BTreeSet::new(),
        message_state: MessageState::Unconfigured,
    })
    .unwrap()
}

fn catalog(session_id: &SessionId, thread_id: &ThreadId, sequence: u64) -> ThreadCatalogRecord {
    ThreadCatalogRecord {
        access: ash_protocol::SessionAccess::Workspace,
        model: None,
        resumable_model_providers: Some(Default::default()),
        directory_configured: false,
        catalog_hidden: false,
        execution_target: None,
        binding: agent_graph_store::ThreadBinding {
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            origin: Default::default(),
        },
        session_id: session_id.clone(),
        preview: None,
        thread: SessionThread {
            origin: None,
            recap: None,
            manager: None,
            thread_id: thread_id.clone(),
            title: "Primary".into(),
            created_at_unix_ms: 1,
            last_activity_at_unix_ms: Some(1),
            completed_turn_duration_ms: 0,
            active_turn_started_at_unix_ms: None,
            usage: Default::default(),
            parent_thread_id: None,
            forked_from_id: None,
            status: ThreadStatus::Active,
        },
        sequence,
        manager: SessionManagerInfo::default(),
        archived_at_unix_ms: None,
        stopped: false,
        requires_startup_recovery: false,
    }
}

#[test]
fn legacy_catalog_target_is_read_without_rewriting_the_record() {
    let session_id = SessionId::new("session_1").unwrap();
    let thread_id = ThreadId::new("thread_1").unwrap();
    let mut expected = catalog(&session_id, &thread_id, 1);
    expected.execution_target = Some(ash_protocol::SessionExecutionTarget::Local {
        root: "/repo".into(),
    });
    let mut legacy = serde_json::to_value(&expected).unwrap();
    let fields = legacy.as_object_mut().unwrap();
    let target = fields.remove("execution_target").unwrap();
    fields.insert("workspace".into(), target);
    let restored: ThreadCatalogRecord = serde_json::from_value(legacy).unwrap();
    assert_eq!(restored, expected);
}

async fn append_created_thread(
    store: &SqliteThreadStore,
    session_id: &SessionId,
    thread_id: &ThreadId,
    ordinal: u64,
) {
    append_thread_with_origin(store, session_id, thread_id, ordinal, Default::default()).await;
}

async fn append_thread_with_origin(
    store: &SqliteThreadStore,
    session_id: &SessionId,
    thread_id: &ThreadId,
    ordinal: u64,
    origin: ash_protocol::ThreadOrigin,
) {
    let mut record = catalog(session_id, thread_id, 1);
    record.binding.origin = origin.clone();
    if let ash_protocol::ThreadOrigin::Rewind {
        parent_thread_id, ..
    } = &origin
    {
        record.thread.forked_from_id = Some(parent_thread_id.clone());
    }
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: format!("thread-batch-{ordinal}"),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![StoredEvent {
                encoding: Default::default(),
                time_context: None,
                schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                event_id: EventId(format!("thread-event-{ordinal}")),
                sequence: 1,
                thread_id: thread_id.clone(),
                recorded_at: Timestamp(u128::from(ordinal)),
                command: None,
                event: ThreadEvent::ThreadCreated {
                    access: ash_protocol::SessionAccess::Workspace,
                    execution_target: None,
                    agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
                    origin,
                    agent: None,
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                    title: "Primary".into(),
                },
            }],
            catalog: record,
        })
        .await
        .unwrap();
}

async fn append_recent_activity(
    store: &SqliteThreadStore,
    label: &str,
    root: &str,
    time: u64,
    count: usize,
) {
    append_recent_activity_with_padding(store, label, root, time, count, 0).await;
}

async fn append_recent_activity_with_padding(
    store: &SqliteThreadStore,
    label: &str,
    root: &str,
    time: u64,
    count: usize,
    argument_bytes: usize,
) {
    let session = SessionId::new(label).unwrap();
    let thread = ThreadId::new(label).unwrap();
    let turn = TurnId::new(format!("turn-{label}")).unwrap();
    let target = ash_protocol::SessionExecutionTarget::Local { root: root.into() };
    let mut events = vec![ThreadEvent::ThreadCreated {
        access: ash_protocol::SessionAccess::Workspace,
        execution_target: Some(target.clone()),
        agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
        origin: Default::default(),
        agent: None,
        session_id: session.clone(),
        thread_id: thread.clone(),
        title: label.into(),
    }];
    for index in 0..count {
        events.push(ThreadEvent::ItemCompleted {
            checkpoint_after_sequence: None, workspace_checkpoint: None, thread_id: thread.clone(), turn_id: turn.clone(),
            item: ash_protocol::ThreadItem::ToolCall {
                item_id: ash_protocol::ItemId::new(format!("item-{label}-{index}")).unwrap(), turn_id: turn.clone(),
                tool_call_id: ash_protocol::ToolCallId::new(format!("call-{label}-{index}")).unwrap(),
                name: ash_protocol::ToolName::new("shell-command").unwrap(), binding: None,
                arguments_json: serde_json::json!({"program":"curl", "arguments":[format!("https://{label}.example.com"), "x".repeat(argument_bytes)], "working_directory":root}).to_string(),
            },
        });
        if label != "pending" {
            events.push(ThreadEvent::ItemCompleted {
                checkpoint_after_sequence: None,
                workspace_checkpoint: None,
                thread_id: thread.clone(),
                turn_id: turn.clone(),
                item: ash_protocol::ThreadItem::ToolResult {
                    item_id: ash_protocol::ItemId::new(format!("result-{label}-{index}")).unwrap(),
                    turn_id: turn.clone(),
                    tool_call_id: ash_protocol::ToolCallId::new(format!("call-{label}-{index}"))
                        .unwrap(),
                    text: "Private output must not become background".into(),
                    content: None,
                    is_error: label == "denied",
                },
            });
        }
    }
    events.push(ThreadEvent::ItemCompleted {
        checkpoint_after_sequence: None,
        workspace_checkpoint: None,
        thread_id: thread.clone(),
        turn_id: turn.clone(),
        item: ash_protocol::ThreadItem::UserMessage {
            client_id: None,
            item_id: ash_protocol::ItemId::new(format!("message-{label}")).unwrap(),
            turn_id: turn,
            text: "A private user message must never appear in command observations".into(),
        },
    });
    let mut record = catalog(&session, &thread, events.len() as u64);
    record.execution_target = Some(target);
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: format!("activity-{label}"),
            thread_id: thread.clone(),
            expected_sequence: 0,
            catalog: record,
            events: events
                .into_iter()
                .enumerate()
                .map(|(index, event)| StoredEvent {
                    encoding: Default::default(),
                    time_context: None,
                    schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                    event_id: EventId(format!("event-{label}-{index}")),
                    sequence: index as u64 + 1,
                    thread_id: thread.clone(),
                    recorded_at: Timestamp(u128::from(time)),
                    command: None,
                    event,
                })
                .collect(),
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn recent_tool_calls_apply_the_byte_budget_after_interleaving_sessions() {
    let root = tempfile::tempdir().unwrap();
    let store = SqliteThreadStore::open(root.path().join("activity.sqlite"))
        .await
        .unwrap();
    append_recent_activity_with_padding(&store, "busy", "/project", 90, 500, 30_000).await;
    append_recent_activity(&store, "quiet", "/project", 50, 1).await;
    let history = store
        .recent_tool_calls(&ash_thread_store::RecentToolCallsQuery {
            root: "/project".into(),
            since_unix_ms: 0,
            until_unix_ms: 100,
            sessions: 50,
            commands_per_session: 2000,
        })
        .await
        .unwrap();
    assert_eq!(history.sessions_available, 2);
    assert_eq!(history.commands_available, 501);
    assert!(history.calls.len() < 501);
    assert_eq!(history.calls[0].session_id.as_str(), "busy");
    assert_eq!(history.calls[1].session_id.as_str(), "quiet");
    let total = history
        .calls
        .iter()
        .map(|call| call.arguments_json.len())
        .sum::<usize>();
    assert!(total <= ash_thread_store::MAX_RECENT_ARGUMENT_TOTAL_BYTES);
    assert!(total > ash_thread_store::MAX_RECENT_ARGUMENT_TOTAL_BYTES - 31_000);
}

#[tokio::test]
async fn recent_tool_calls_are_scoped_bounded_and_removed_with_their_sessions() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("activity.sqlite");
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_recent_activity(&store, "older", "/project", 49, 1).await;
    append_recent_activity(&store, "first", "/project", 50, 2).await;
    append_recent_activity(&store, "second", "/project", 60, 1).await;
    append_recent_activity(&store, "future", "/project", 101, 1).await;
    append_recent_activity(&store, "other", "/project-neighbor", 99, 100).await;
    append_recent_activity(&store, "remote", "/project", 98, 1).await;
    append_recent_activity(&store, "pending", "/project", 98, 1).await;
    append_recent_activity(&store, "denied", "/project", 98, 1).await;
    sqlx::query(
        "INSERT INTO history_imports (source, digest, host, thread_count) VALUES ('import', 'fixture', 'remote.example.com', 1)",
    ).execute(&mut crate::test_connection(&path).await).await.unwrap();
    sqlx::query(
        "INSERT INTO remote_history_bindings (thread_id, source, host, root) VALUES ('remote', 'import', 'remote.example.com', '/project')",
    ).execute(&mut crate::test_connection(&path).await).await.unwrap();
    let query = ash_thread_store::RecentToolCallsQuery {
        root: "/project".into(),
        since_unix_ms: 50,
        until_unix_ms: 100,
        sessions: 50,
        commands_per_session: 200,
    };
    let history = store.recent_tool_calls(&query).await.unwrap();
    assert_eq!(
        (history.sessions_available, history.commands_available),
        (2, 3)
    );
    let calls = &history.calls;
    assert_eq!(
        calls
            .iter()
            .map(|call| (
                call.session_id.as_str(),
                call.sequence,
                call.recorded_at_unix_ms
            ))
            .collect::<Vec<_>>(),
        [("second", 2, 60), ("first", 4, 50), ("first", 2, 50)]
    );
    assert!(
        calls
            .iter()
            .all(|call| call.name == "shell-command"
                && !call.arguments_json.contains("private user"))
    );
    drop(store);
    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(reopened.recent_tool_calls(&query).await.unwrap(), history);
    reopened
        .delete_session(&SessionId::new("second").unwrap())
        .await
        .unwrap();
    assert_eq!(
        reopened.recent_tool_calls(&query).await.unwrap().calls,
        calls[1..]
    );
    for index in 0..10 {
        append_recent_activity(
            &reopened,
            &format!("recent-{index}"),
            "/project",
            70 + index,
            1,
        )
        .await;
    }
    let sessions = reopened.recent_tool_calls(&query).await.unwrap();
    assert_eq!(sessions.sessions_available, 11);
    assert_eq!(sessions.calls.len(), 12);
    let narrow = ash_thread_store::RecentToolCallsQuery {
        sessions: 2,
        ..query.clone()
    };
    let selected = reopened.recent_tool_calls(&narrow).await.unwrap();
    assert_eq!(
        selected
            .calls
            .iter()
            .map(|call| call.session_id.as_str())
            .collect::<Vec<_>>(),
        ["recent-9", "recent-8"]
    );
    append_recent_activity(&reopened, "bulk", "/project", 90, 100).await;
    let fair = ash_thread_store::RecentToolCallsQuery {
        commands_per_session: 3,
        ..query.clone()
    };
    let bounded = reopened.recent_tool_calls(&fair).await.unwrap();
    assert_eq!(
        (bounded.sessions_available, bounded.commands_available),
        (12, 112)
    );
    assert_eq!(bounded.calls.len(), 15);
    assert_eq!(
        bounded
            .calls
            .iter()
            .filter(|call| call.session_id.as_str() == "bulk")
            .count(),
        3
    );
    assert!(
        bounded
            .calls
            .iter()
            .any(|call| call.session_id.as_str() == "first")
    );
    // Selecting by recency supports quiet projects too; an age filter is an explicit choice.
    assert!(
        reopened
            .recent_tool_calls(&ash_thread_store::RecentToolCallsQuery {
                since_unix_ms: 0,
                ..query.clone()
            })
            .await
            .unwrap()
            .calls
            .iter()
            .any(|call| call.session_id.as_str() == "older")
    );
    for index in 0..55 {
        append_recent_activity(
            &reopened,
            &format!("expanded-{index}"),
            "/project",
            200 + index,
            1,
        )
        .await;
    }
    let wider = ash_thread_store::RecentToolCallsQuery {
        until_unix_ms: 1000,
        ..query
    };
    let default = reopened.recent_tool_calls(&wider).await.unwrap();
    assert_eq!(default.calls.len(), 50);
    assert!(
        default
            .calls
            .iter()
            .all(|call| call.session_id.as_str().starts_with("expanded-"))
    );
    let expanded = reopened
        .recent_tool_calls(&ash_thread_store::RecentToolCallsQuery {
            sessions: 100,
            ..wider
        })
        .await
        .unwrap();
    assert!(
        expanded
            .calls
            .iter()
            .any(|call| call.session_id.as_str() == "first")
    );
}

#[tokio::test]
async fn sqlite_turn_changes_compare_and_swap_complete_records() {
    let path = database_path("turn-changes-cas");
    let thread_id = ThreadId::new("thread-1").unwrap();
    let store = SqliteTurnChangeStore::open(&path).await.unwrap();
    let original = open_change_set(thread_id.clone());
    store.insert(&original).await.unwrap();

    let mut sealed = original.clone();
    sealed
        .seal(
            "after".into(),
            TerminalTurnState::Completed,
            Vec::new(),
            Default::default(),
        )
        .unwrap();
    store
        .compare_and_swap(original.revision, &sealed)
        .await
        .unwrap();

    assert_eq!(store.load(&sealed.change_set_id).await.unwrap(), sealed);
    assert_eq!(
        store.list_for_thread(&thread_id).await.unwrap(),
        vec![sealed.clone()]
    );
    assert_eq!(
        store.compare_and_swap(original.revision, &sealed).await,
        Err(TurnChangeStoreError::RevisionConflict {
            expected: original.revision,
            actual: sealed.revision,
        })
    );
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_turn_change_commands_replay_the_original_response() {
    let path = database_path("turn-changes-command");
    let thread_id = ThreadId::new("thread-1").unwrap();
    let store = SqliteTurnChangeStore::open(&path).await.unwrap();
    let original = open_change_set(thread_id);
    store.insert(&original).await.unwrap();

    let mut updated = original.clone();
    updated
        .update_draft("feat: keep the receipt".into())
        .unwrap();
    assert_eq!(
        store
            .apply_command(
                "command-1",
                "fingerprint-1",
                None,
                &[updated.clone()],
                r#"{"revision":2}"#,
            )
            .await
            .unwrap(),
        TurnChangeCommandOutcome::Applied
    );

    let mut advanced = updated.clone();
    advanced.update_draft("feat: later edit".into()).unwrap();
    store
        .compare_and_swap(updated.revision, &advanced)
        .await
        .unwrap();
    assert_eq!(
        store
            .replay_command("command-1", "fingerprint-1")
            .await
            .unwrap(),
        Some(r#"{"revision":2}"#.into())
    );
    assert_eq!(
        store
            .apply_command("command-1", "fingerprint-1", None, &[updated], "ignored",)
            .await
            .unwrap(),
        TurnChangeCommandOutcome::Replayed(r#"{"revision":2}"#.into())
    );
    assert!(matches!(
        store.replay_command("command-1", "different").await,
        Err(TurnChangeStoreError::CommandConflict(_))
    ));
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_store_recovers_typed_events() {
    let path = database_path("recovery");
    let session_id = SessionId::new("session_1").unwrap();
    let thread_id = ThreadId::new("thread_1").unwrap();
    let thread_event = StoredEvent {
        encoding: Default::default(),
        time_context: None,
        schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
        event_id: EventId("thread-event-1".into()),
        sequence: 1,
        thread_id: thread_id.clone(),
        recorded_at: Timestamp(2),
        command: None,
        event: ThreadEvent::ThreadCreated {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Primary".into(),
        },
    };

    let expected_catalog = catalog(&session_id, &thread_id, 1);
    SqliteThreadStore::open(&path)
        .await
        .unwrap()
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "thread-batch-1".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![thread_event.clone()],
            catalog: expected_catalog.clone(),
        })
        .await
        .unwrap();

    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(reopened.load(&thread_id).await.unwrap(), vec![thread_event]);
    assert_eq!(
        reopened.list_catalog().await.unwrap(),
        vec![expected_catalog]
    );
    drop(reopened);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_session_catalog_reads_only_the_requested_session() {
    let path = database_path("session-catalog");
    let first_session = SessionId::new("session-first").unwrap();
    let second_session = SessionId::new("session-second").unwrap();
    let first_thread = ThreadId::new("thread-first").unwrap();
    let second_thread = ThreadId::new("thread-second").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &first_session, &first_thread, 1).await;
    append_created_thread(&store, &second_session, &second_thread, 2).await;
    assert_eq!(
        store
            .read_session(&first_session)
            .await
            .unwrap()
            .unwrap()
            .session_id,
        first_session
    );
    assert!(
        store
            .read_session(&SessionId::new("missing").unwrap())
            .await
            .unwrap()
            .is_none()
    );
    sqlx::query("UPDATE thread_catalog SET record_json = 'invalid' WHERE thread_id = ?1")
        .bind(second_thread.as_str())
        .execute(&mut crate::test_connection(&path).await)
        .await
        .unwrap();
    assert_eq!(
        store
            .read_session(&second_session)
            .await
            .unwrap()
            .unwrap()
            .session_id,
        second_session
    );

    assert_eq!(
        store.session_catalog(&first_session).await.unwrap(),
        vec![catalog(&first_session, &first_thread, 1)]
    );
    assert!(
        store
            .session_catalog(&SessionId::new("missing").unwrap())
            .await
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        store.session_catalog(&second_session).await,
        Err(ThreadStoreError::CatalogDamaged(thread_id)) if thread_id == second_thread
    ));
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_session_list_reads_one_verified_row_per_session() {
    let path = database_path("session-list");
    let session_id = SessionId::new("session-list").unwrap();
    let thread_id = ThreadId::new("thread-list").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let expected = store.list_sessions().await.unwrap();
    assert_eq!(expected.len(), 1);
    assert_eq!(expected[0].threads[0].thread_id, thread_id);

    let mut connection = crate::test_connection(&path).await;
    sqlx::query("UPDATE thread_catalog SET record_json = 'invalid' WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    assert_eq!(store.list_sessions().await.unwrap(), expected);
    sqlx::query("UPDATE session_catalog SET record_json = 'invalid' WHERE session_id = ?1")
        .bind(session_id.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(matches!(
        store.list_sessions().await,
        Err(ThreadStoreError::SessionCatalogDamaged(damaged)) if damaged == session_id
    ));
    store
        .backfill_catalog(&catalog(&session_id, &thread_id, 1))
        .await
        .unwrap();
    assert_eq!(store.list_sessions().await.unwrap(), expected);
    drop(connection);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_session_list_migrates_existing_thread_catalog() {
    let path = database_path("session-list-migration");
    let session_id = SessionId::new("session-migration").unwrap();
    let thread_id = ThreadId::new("thread-migration").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let expected = store.list_sessions().await.unwrap();
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    prepare_legacy_event_store(&mut connection, 8).await;
    drop(connection);

    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(reopened.list_sessions().await.unwrap(), expected);
    drop(reopened);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_session_list_tracks_thread_archive_in_the_event_transaction() {
    let path = database_path("session-list-archive");
    let session_id = SessionId::new("session-archive").unwrap();
    let thread_id = ThreadId::new("thread-archive").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql(
        "CREATE TABLE session_write_count (count INTEGER NOT NULL);
             INSERT INTO session_write_count VALUES (0);
             CREATE TRIGGER count_session_writes AFTER UPDATE ON session_catalog
             BEGIN UPDATE session_write_count SET count = count + 1; END;",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "advisor-batch".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 1,
            events: vec![StoredEvent {
                encoding: Default::default(),
                time_context: None,
                schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                event_id: EventId("advisor-event".into()),
                sequence: 2,
                thread_id: thread_id.clone(),
                recorded_at: Timestamp(2),
                command: None,
                event: ThreadEvent::AdvisorConfigured {
                    thread_id: thread_id.clone(),
                    selection: Default::default(),
                },
            }],
            catalog: catalog(&session_id, &thread_id, 2),
        })
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count FROM session_write_count")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        0
    );

    let mut archived = catalog(&session_id, &thread_id, 3);
    archived.thread.status = ThreadStatus::Archived;
    archived.archived_at_unix_ms = Some(2);
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "archive-batch".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 2,
            events: vec![StoredEvent {
                encoding: Default::default(),
                time_context: None,
                schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                event_id: EventId("archive-event".into()),
                sequence: 3,
                thread_id: thread_id.clone(),
                recorded_at: Timestamp(2),
                command: None,
                event: ThreadEvent::ThreadArchived {
                    thread_id,
                    reason: Default::default(),
                },
            }],
            catalog: archived,
        })
        .await
        .unwrap();

    assert_eq!(
        store.list_sessions().await.unwrap()[0].status,
        ash_protocol::SessionStatus::Archived
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count FROM session_write_count")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        1
    );
    drop(connection);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_session_cache_migration_retains_outer_branch_management_without_history_replay() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("branch-management.sqlite3");
    let session_id = SessionId::new("branch-management").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let mut record = catalog(&session_id, &thread_id, 1);
    record.manager = SessionManagerInfo {
        status: ash_protocol::SessionManagerStatus::NeedsInput,
        status_changed_at_unix_ms: 23,
        activity: Some(ash_protocol::SessionManagerActivity::Question {
            text: "Choose a path".into(),
        }),
        summary: None,
        ready_result: None,
    };
    store.backfill_catalog(&record).await.unwrap();
    let mut cached =
        serde_json::to_value(store.read_session(&session_id).await.unwrap().unwrap()).unwrap();
    cached["threads"][0]
        .as_object_mut()
        .unwrap()
        .remove("manager");
    let cached = serde_json::to_string(&cached).unwrap();
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    sqlx::query(
        "UPDATE session_catalog SET record_json = ?1, record_version = 2, record_digest = ?2",
    )
    .bind(&cached)
    .bind(ash_protocol::ContentDigest::sha256(cached.as_bytes()).as_str())
    .execute(&mut connection)
    .await
    .unwrap();
    sqlx::raw_sql("DELETE FROM thread_events;")
        .execute(&mut connection)
        .await
        .unwrap();
    prepare_legacy_event_store(&mut connection, 12).await;
    let before: (String, i64, String) =
        sqlx::query("SELECT record_json, record_version, record_digest FROM thread_catalog")
            .try_map(|row: sqlx::sqlite::SqliteRow| {
                Ok((row.try_get(0)?, row.try_get(1)?, row.try_get(2)?))
            })
            .fetch_one(&mut connection)
            .await
            .unwrap();
    drop(connection);

    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert!(
        matches!(reopened.load(&thread_id).await, Err(ThreadStoreError::Storage(message)) if message.contains("durable event tail"))
    );
    let restored = reopened.read_session(&session_id).await.unwrap().unwrap();
    let wire = serde_json::to_value(&restored).unwrap();
    assert_eq!(
        wire["threads"][0]["manager"],
        serde_json::to_value(&record.manager).unwrap()
    );
    assert_eq!(restored.manager, record.manager);
    let mut connection = crate::test_connection(&path).await;
    let after =
        sqlx::query("SELECT record_json, record_version, record_digest FROM thread_catalog")
            .try_map(|row: sqlx::sqlite::SqliteRow| {
                Ok((
                    row.try_get::<String, _>(0)?,
                    row.try_get::<i64, _>(1)?,
                    row.try_get::<String, _>(2)?,
                ))
            })
            .fetch_one(&mut connection)
            .await
            .unwrap();
    assert_eq!(after, before);
    assert_eq!(
        sqlx::query("SELECT record_version FROM session_catalog")
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        4
    );
}

#[tokio::test]
async fn legacy_session_cache_recovers_revisions_from_thread_bindings() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("revisions.sqlite3");
    let session = SessionId::new("original").unwrap();
    let parent = ThreadId::new(session.as_str()).unwrap();
    let child = ThreadId::new("revision").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &parent, 1).await;
    let origin = ash_protocol::ThreadOrigin::Rewind {
        parent_thread_id: parent,
        before_turn_id: ash_protocol::TurnId::new("original-turn").unwrap(),
    };
    append_thread_with_origin(&store, &session, &child, 2, origin.clone()).await;
    let mut cached = store.read_session(&session).await.unwrap().unwrap();
    assert_eq!(cached.threads[1].origin.take(), Some(origin.clone()));
    let json = serde_json::to_string(&cached).unwrap();
    sqlx::query(
        "UPDATE session_catalog SET record_version = 3, record_json = ?1, record_digest = ?2",
    )
    .bind(&json)
    .bind(ash_protocol::ContentDigest::sha256(json.as_bytes()).as_str())
    .execute(&mut crate::test_connection(&path).await)
    .await
    .unwrap();
    let restored = store.read_session(&session).await.unwrap().unwrap();
    assert_eq!(restored.threads[1].origin, Some(origin));
}

#[tokio::test]
async fn sqlite_session_catalog_persists_and_recovers_automation_source() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("automation-source.sqlite3");
    let id = format!("thread:automation-session-sha256-{}", "b".repeat(64));
    let session_id = SessionId::new(&id).unwrap();
    let thread_id = ThreadId::new(&id).unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    drop(store);

    let mut connection = crate::test_connection(&path).await;
    let json: String = sqlx::query_scalar("SELECT record_json FROM session_catalog")
        .fetch_one(&mut connection)
        .await
        .unwrap();
    let mut legacy: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(
        legacy.as_object_mut().unwrap().remove("source").unwrap(),
        "automation"
    );
    let json = serde_json::to_string(&legacy).unwrap();
    sqlx::query("UPDATE session_catalog SET record_json = ?1, record_digest = ?2")
        .bind(&json)
        .bind(ash_protocol::ContentDigest::sha256(json.as_bytes()).as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    drop(connection);

    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    let source = Some(ash_protocol::SessionSource::Automation);
    assert_eq!(
        reopened
            .read_session(&session_id)
            .await
            .unwrap()
            .unwrap()
            .source,
        source
    );
    assert_eq!(reopened.list_sessions().await.unwrap()[0].source, source);
}

#[tokio::test]
async fn sqlite_session_catalog_tracks_model_only_updates() {
    assert_session_catalog_fact_updates(
        Some(ModelRef::new(
            ProviderId::new("test").unwrap(),
            ModelId::new("selected-model").unwrap(),
        )),
        None,
    )
    .await;
}

#[tokio::test]
async fn session_activity_metadata_is_repaired_from_history_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("activity-backfill.sqlite3");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let session_id = SessionId::new("activity-backfill").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let history = store.load(&thread_id).await.unwrap();
    let mut connection = crate::test_connection(&path).await;
    for table in ["thread_catalog", "session_catalog"] {
        let json: String = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT record_json FROM {table}"
        )))
        .fetch_one(&mut connection)
        .await
        .unwrap();
        let mut value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let thread = if table == "thread_catalog" {
            &mut value["thread"]
        } else {
            &mut value["threads"][0]
        };
        thread
            .as_object_mut()
            .unwrap()
            .remove("lastActivityAtUnixMs");
        let json = serde_json::to_string(&value).unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE {table} SET record_json = ?1, record_digest = ?2"
        )))
        .bind(&json)
        .bind(ash_protocol::ContentDigest::sha256(json.as_bytes()).as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    }
    let threads = ThreadController::with_store(store.clone());
    assert_eq!(
        threads.list_sessions().await.unwrap()[0].threads[0].last_activity_at_unix_ms,
        Some(1)
    );
    assert_eq!(store.load(&thread_id).await.unwrap(), history);
    drop(threads);
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.list_sessions().await.unwrap()[0].threads[0].last_activity_at_unix_ms,
        Some(1)
    );
    assert!(reopened.list_loaded_threads().unwrap().is_empty());
}

#[tokio::test]
async fn sqlite_session_catalog_tracks_target_only_updates() {
    assert_session_catalog_fact_updates(
        None,
        Some(ash_protocol::SessionExecutionTarget::Local {
            root: std::env::temp_dir().join("catalog-project"),
        }),
    )
    .await;
}

async fn assert_session_catalog_fact_updates(
    model: Option<ModelRef>,
    execution_target: Option<ash_protocol::SessionExecutionTarget>,
) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("catalog-facts.sqlite3");
    let session_id = SessionId::new("catalog-facts").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    // The store accepts the caller's complete catalog, independently from event reduction.
    // Isolate exported facts that can change without changing Thread display metadata.
    for (index, (model, execution_target)) in [(model, execution_target), (None, None)]
        .into_iter()
        .enumerate()
    {
        let sequence = index as u64 + 2;
        let mut record = catalog(&session_id, &thread_id, sequence);
        record.model = model;
        record.execution_target = execution_target;
        store
            .append_batch(&ThreadEventBatch {
                history_index: None,
                history_prefixes: Vec::new(),
                batch_id: format!("catalog-facts-{sequence}"),
                thread_id: thread_id.clone(),
                expected_sequence: sequence - 1,
                events: vec![StoredEvent {
                    encoding: Default::default(),
                    time_context: None,
                    schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                    event_id: EventId(format!("catalog-facts-{sequence}")),
                    sequence,
                    thread_id: thread_id.clone(),
                    recorded_at: Timestamp(u128::from(sequence)),
                    command: None,
                    event: ThreadEvent::AdvisorConfigured {
                        thread_id: thread_id.clone(),
                        selection: Default::default(),
                    },
                }],
                catalog: record.clone(),
            })
            .await
            .unwrap();
        let expected = session_from_catalog(vec![record.clone()]).unwrap();
        assert_eq!(
            store.session_catalog(&session_id).await.unwrap(),
            vec![record]
        );
        assert_eq!(
            store.read_session(&session_id).await.unwrap(),
            Some(expected.clone())
        );
        assert_eq!(store.list_sessions().await.unwrap(), vec![expected.clone()]);
        let reopened = SqliteThreadStore::open(&path).await.unwrap();
        assert_eq!(
            reopened.read_session(&session_id).await.unwrap(),
            Some(expected.clone())
        );
        assert_eq!(reopened.list_sessions().await.unwrap(), vec![expected]);
    }
    let expected = store.list_sessions().await.unwrap();
    drop(store);
    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(reopened.list_sessions().await.unwrap(), expected);
}

async fn start_catalog_model_turn(
    threads: &ThreadController,
    thread_id: &ThreadId,
    command: &str,
    model: ModelRef,
) -> TurnId {
    threads
        .start_turn(thread_id, catalog_model_turn_request(command, model))
        .await
        .unwrap()
        .turn_id
}

fn catalog_model_turn_request(command: &str, model: ModelRef) -> StartTurnRequest {
    StartTurnRequest {
        context_policy: Default::default(),
        advisor: None,
        command_id: ash_protocol::CommandId::new(command).unwrap(),
        expected_sequence: core_api::SequenceExpectation::Any,
        model: Some(model),
        reasoning_effort: None,
        kind: Default::default(),
        instructions: ash_protocol::TurnInstructions::new(
            "test",
            "catalog-model",
            "1",
            "Test catalog model persistence",
        )
        .unwrap(),
        policy_revision: "catalog-policy".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        tool_mode: ash_protocol::ToolMode::Direct,
        tool_profile: None,
        activated_skills: Vec::new(),
        input: vec![ash_protocol::UserInput::Text {
            text: "Continue the task".into(),
        }],
    }
}

#[tokio::test]
async fn sqlite_replays_a_saved_session_directory_change_and_preserves_history() {
    let profile = tempfile::tempdir().unwrap();
    let path = profile.path().join("directory-switch.sqlite");
    let previous = profile.path().join("previous");
    let destination = profile.path().join("destination");
    let id = SessionId::new("directory-session").unwrap();
    let thread_id = ThreadId::new(id.as_str()).unwrap();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    threads
        .create_thread(CreateThreadRequest {
            session_id: id.clone(),
            thread_id: thread_id.clone(),
            agent_id: ash_protocol::AgentId::new("directory-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            title: "Existing conversation".into(),
            execution_target: Some(ash_protocol::SessionExecutionTarget::Local {
                root: previous.clone(),
            }),
        })
        .await
        .unwrap();
    let model = ModelRef::new(
        ProviderId::new("directory-provider").unwrap(),
        ModelId::new("directory-model").unwrap(),
    );
    let before =
        start_catalog_model_turn(&threads, &thread_id, "before-directory", model.clone()).await;
    threads
        .complete_turn(&thread_id, &before, "Before".into())
        .await
        .unwrap();
    let original = store.load(&thread_id).await.unwrap();
    let command = ash_protocol::CommandId::new("directory-command").unwrap();
    assert!(
        threads
            .change_session_directory(
                &id,
                Some(&destination),
                command.clone(),
                |_, _| async {
                    Err(core_api::CoreError::InvalidInput(
                        "destination unavailable".into(),
                    ))
                },
                |_, _| async { unreachable!() }
            )
            .await
            .is_err()
    );
    assert_eq!(store.load(&thread_id).await.unwrap(), original);
    let changed = threads
        .change_session_directory(
            &id,
            Some(&destination),
            command.clone(),
            |_, _| async { Ok(()) },
            |_, _| async { Ok(()) },
        )
        .await
        .unwrap();
    let retried = threads
        .change_session_directory(
            &id,
            Some(&destination),
            command,
            |_, _| async { unreachable!() },
            |_, _| async { Ok(()) },
        )
        .await
        .unwrap();
    assert_eq!(changed.sequence, retried.sequence);
    let after = start_catalog_model_turn(&threads, &thread_id, "after-directory", model).await;
    threads
        .complete_turn(&thread_id, &after, "After".into())
        .await
        .unwrap();
    drop(threads);
    drop(store);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let target = Some(ash_protocol::SessionExecutionTarget::Local { root: destination });
    assert_eq!(
        store
            .read_session(&id)
            .await
            .unwrap()
            .unwrap()
            .execution_target,
        target
    );
    let threads = ThreadController::with_store(store.clone());
    let replayed = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(replayed.execution_target, target);
    assert_eq!(replayed.title, "Existing conversation");
    let expected_directories = [
        Some(ash_protocol::SessionExecutionTarget::Local { root: previous }),
        target.clone(),
    ];
    assert_eq!(
        replayed
            .turns
            .iter()
            .map(|turn| turn.directory.clone())
            .collect::<Vec<_>>(),
        expected_directories
    );
    let page = threads
        .read_thread_history(&thread_id, &latest_history_window(2))
        .await
        .unwrap();
    assert_eq!(
        page.thread
            .turns
            .iter()
            .map(|turn| turn.directory.clone())
            .collect::<Vec<_>>(),
        expected_directories
    );
    assert_eq!(
        &store.load(&thread_id).await.unwrap()[..original.len()],
        original.as_slice()
    );
    threads
        .change_session_directory(
            &id,
            None,
            ash_protocol::CommandId::new("clear-directory").unwrap(),
            |_, _| async { Ok(()) },
            |_, _| async { Ok(()) },
        )
        .await
        .unwrap();
    drop(threads);
    drop(store);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    assert_eq!(
        store
            .read_session(&id)
            .await
            .unwrap()
            .unwrap()
            .execution_target,
        None
    );
    let cleared = ThreadController::with_store(store.clone())
        .read_thread(&thread_id)
        .await
        .unwrap();
    assert_eq!(cleared.execution_target, None);
    assert_eq!(cleared.title, "Existing conversation");
    assert_eq!(
        &store.load(&thread_id).await.unwrap()[..original.len()],
        original.as_slice()
    );
}

#[tokio::test]
async fn sqlite_session_directory_checks_all_members_before_commit() {
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(
        SqliteThreadStore::open(&profile.path().join("members.sqlite"))
            .await
            .unwrap(),
    );
    let controller = ThreadController::with_store(store.clone());
    let session = SessionId::new("first").unwrap();
    let make = async |name: &str| {
        controller
            .create_thread(CreateThreadRequest {
                session_id: session.clone(),
                thread_id: ThreadId::new(name).unwrap(),
                agent_id: ash_protocol::AgentId::new(format!("agent-{name}")).unwrap(),
                origin: Default::default(),
                agent: None,
                title: name.into(),
                execution_target: None,
            })
            .await
    };
    let root = make("first").await.unwrap();
    let peer = make("second").await.unwrap();
    let command = ash_protocol::CommandId::new("bind-members").unwrap();
    let change = async |prepare: &mut dyn FnMut(
        &ThreadId,
        Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<(), core_api::CoreError>| {
        controller
            .change_session_directory(
                &session,
                Some(profile.path()),
                command.clone(),
                |thread, target| std::future::ready(prepare(thread, target)),
                |_, _| async { Ok(()) },
            )
            .await
    };
    assert!(
        change(&mut |thread, _| if thread == &peer.thread_id {
            Err(core_api::CoreError::InvalidInput(
                "workspace unavailable".into(),
            ))
        } else {
            Ok(())
        })
        .await
        .is_err()
    );
    assert_eq!(controller.read_thread(&root.thread_id).await.unwrap(), root);
    assert_eq!(controller.read_thread(&peer.thread_id).await.unwrap(), peer);
    assert!(
        change(&mut |thread, _| {
            if thread == &peer.thread_id {
                async_utils::block_on(make("third"))?;
            }
            Ok(())
        })
        .await
        .is_err()
    );
    assert_eq!(controller.read_thread(&root.thread_id).await.unwrap(), root);
    assert_eq!(controller.read_thread(&peer.thread_id).await.unwrap(), peer);
    let switched = change(&mut |_, _| Ok(())).await.unwrap();
    assert_eq!(change(&mut |_, _| unreachable!()).await.unwrap(), switched);
    assert!(make("stale-unbound").await.is_err());
    for id in ["first", "second", "third"] {
        assert_eq!(
            controller
                .read_thread(&ThreadId::new(id).unwrap())
                .await
                .unwrap()
                .execution_target,
            switched.execution_target
        );
    }
}

#[tokio::test]
async fn sqlite_moves_an_independent_thread_and_replays_its_new_session() {
    use agent_graph_store::AgentGraphStore;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("move-thread.sqlite3");
    let source = SessionId::new("move-source").unwrap();
    let destination = SessionId::new("move-target").unwrap();
    let thread_id = ThreadId::new("move-conversation").unwrap();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let create = async |id: &str, session_id: &SessionId| {
        threads
            .create_thread(CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new(format!("agent-{id}")).unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: session_id.clone(),
                thread_id: ThreadId::new(id).unwrap(),
                title: id.into(),
            })
            .await
            .unwrap()
    };
    let source_root = create(source.as_str(), &source).await;
    create(destination.as_str(), &destination).await;
    let before = create(thread_id.as_str(), &source).await;
    threads
        .rename_thread(
            &thread_id,
            ash_protocol::CommandId::new("name-before-move").unwrap(),
            "Conversation history".into(),
            ash_protocol::ThreadTitleSource::Manual,
        )
        .await
        .unwrap();
    let original_history = store.load(&thread_id).await.unwrap();
    let command = || ash_protocol::CommandId::new("move-thread").unwrap();
    assert!(
        threads
            .move_thread_to_session(&source_root.thread_id, &source, &destination, command())
            .await
            .is_err()
    );
    assert!(
        threads
            .move_thread_to_session(
                &thread_id,
                &source,
                &SessionId::new("missing").unwrap(),
                command()
            )
            .await
            .is_err()
    );
    assert_eq!(store.load(&thread_id).await.unwrap(), original_history);

    let moved = threads
        .move_thread_to_session(&thread_id, &source, &destination, command())
        .await
        .unwrap();
    assert_eq!(moved.thread_id, thread_id);
    assert_eq!(moved.agent_id, before.agent_id);
    assert_eq!(moved.session_id, destination);
    assert_eq!(
        threads
            .move_thread_to_session(&thread_id, &source, &destination, command())
            .await
            .unwrap()
            .sequence,
        moved.sequence
    );
    assert_eq!(
        store.list_session_thread_ids(&source).await.unwrap(),
        vec![source_root.thread_id]
    );
    assert!(
        store
            .read_session(&destination)
            .await
            .unwrap()
            .unwrap()
            .threads
            .iter()
            .any(|thread| thread.thread_id == thread_id)
    );
    assert_eq!(
        store
            .read_thread_binding(&thread_id)
            .await
            .unwrap()
            .unwrap()
            .session_id,
        destination
    );
    drop(threads);
    drop(store);

    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let replayed = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(replayed.session_id, destination);
    assert_eq!(replayed.title, "Conversation history");
    let replayed_events = store.load(&thread_id).await.unwrap();
    assert_eq!(replayed_events.len(), original_history.len() + 1);
    assert_eq!(
        &replayed_events[..original_history.len()],
        original_history.as_slice()
    );
    assert!(
        store
            .read_session(&source)
            .await
            .unwrap()
            .unwrap()
            .threads
            .iter()
            .all(|thread| thread.thread_id != thread_id)
    );
}

#[tokio::test]
async fn sqlite_model_provider_migration_backfills_legacy_catalog_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("model-migration.sqlite3");
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let id = ThreadId::new("legacy-catalog").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("legacy-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new(id.as_str()).unwrap(),
            thread_id: id.clone(),
            title: "Legacy catalog".into(),
        })
        .await
        .unwrap();
    let events = store.load(&id).await.unwrap();
    let mut catalog = serde_json::to_value(store.list_catalog().await.unwrap().remove(0)).unwrap();
    catalog
        .as_object_mut()
        .unwrap()
        .remove("resumable_model_providers");
    let json = serde_json::to_string(&catalog).unwrap();
    sqlx::query(
        "UPDATE thread_catalog SET record_json = ?1, record_digest = ?2 WHERE thread_id = ?3",
    )
    .bind(&json)
    .bind(ash_protocol::ContentDigest::sha256(json.as_bytes()).as_str())
    .bind(id.as_str())
    .execute(&mut crate::test_connection(&path).await)
    .await
    .unwrap();
    drop(threads);
    drop(store);
    let old = ProviderId::new("legacy-provider").unwrap();
    let new = ProviderId::new("current-provider").unwrap();
    let mapping = [(old.clone(), new.clone())].into_iter().collect();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    threads.migrate_model_providers(&mapping).await.unwrap();
    assert_eq!(threads.list_loaded_threads().unwrap().len(), 1);
    assert_eq!(store.load(&id).await.unwrap(), events);
    assert_eq!(
        store.list_catalog().await.unwrap()[0].resumable_model_providers,
        Some(Default::default())
    );
    drop(threads);
    drop(store);

    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    threads.migrate_model_providers(&mapping).await.unwrap();
    assert!(threads.list_loaded_threads().unwrap().is_empty());
    // History added after an earlier migration must still be discovered from its own catalog.
    threads
        .configure_advisor(
            &id,
            ash_protocol::CommandId::new("new-legacy-selection").unwrap(),
            core_api::SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Model {
                config: ash_protocol::AdvisorConfig::new(ModelRef::new(
                    old,
                    ModelId::new("model").unwrap(),
                )),
            },
        )
        .await
        .unwrap();
    drop(threads);
    let threads = ThreadController::with_store(store.clone());
    threads.migrate_model_providers(&mapping).await.unwrap();
    assert!(matches!(threads.read_thread(&id).await.unwrap().advisor,
        ash_protocol::AdvisorSelection::Model { config } if config.model.as_ref().is_some_and(|model| model.provider == new)));
    let events = store.load(&id).await.unwrap();
    drop(threads);
    let threads = ThreadController::with_store(store.clone());
    threads.migrate_model_providers(&mapping).await.unwrap();
    assert!(threads.list_loaded_threads().unwrap().is_empty());
    assert_eq!(store.load(&id).await.unwrap(), events);
}

#[tokio::test]
async fn sqlite_session_catalog_follows_waiting_turn_model_migration_and_reopen() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("catalog-model-migration.sqlite3");
    let session_id = SessionId::new("catalog-model-migration").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("catalog-model-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Model migration".into(),
        })
        .await
        .unwrap();
    let old = ModelRef::new(
        ProviderId::new("legacy-provider").unwrap(),
        ModelId::new("selected-model").unwrap(),
    );
    let new = ModelRef::new(
        ProviderId::new("current-provider").unwrap(),
        old.model.clone(),
    );
    let completed = start_catalog_model_turn(&threads, &thread_id, "completed", old.clone()).await;
    threads
        .complete_turn(&thread_id, &completed, "Historical answer".into())
        .await
        .unwrap();
    let waiting = start_catalog_model_turn(&threads, &thread_id, "waiting", old.clone()).await;
    threads
        .request_turn_interaction(
            &thread_id,
            &waiting,
            RequestTurnInteraction {
                request_id: ash_protocol::RequestId::new("catalog-question").unwrap(),
                item_id: None,
                request: ash_protocol::AgentRequest::UserInput {
                    request: ash_protocol::RequestUserInput {
                        plan_review: None,
                        questions: vec![ash_protocol::UserInputQuestion {
                            required: true,
                            id: "continue".into(),
                            header: "Continue".into(),
                            question: "Continue the task?".into(),
                            options: Vec::new(),
                            allow_free_form: true,
                            validation: None,
                        }],
                    },
                },
                deadline: None,
            },
        )
        .await
        .unwrap();
    let before = threads.read_thread(&thread_id).await.unwrap();
    let before_catalog = store.session_catalog(&session_id).await.unwrap();
    assert_eq!(
        before.turns[1].status,
        ash_protocol::TurnStatus::WaitingForUserInput
    );
    assert_eq!(
        store.list_sessions().await.unwrap()[0].model,
        Some(old.clone())
    );
    drop(threads);
    drop(store);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    assert_eq!(threads.recover_thread(&thread_id).await.unwrap(), before);
    let mapping = [(old.provider, new.provider.clone())].into_iter().collect();
    threads.migrate_model_providers(&mapping).await.unwrap();
    let after = threads.read_thread(&thread_id).await.unwrap();
    let after_catalog = store.session_catalog(&session_id).await.unwrap();
    assert_eq!(after_catalog[0].thread, before_catalog[0].thread);
    assert_eq!(after_catalog[0].manager, before_catalog[0].manager);
    assert_eq!(after.sequence, before.sequence + 1);
    assert_eq!(after.turns[0], before.turns[0]);
    assert_eq!(after.items, before.items);
    assert_eq!(
        after.turns[1].pending_interaction,
        before.turns[1].pending_interaction
    );
    assert_eq!(after.turns[1].status, before.turns[1].status);
    assert_eq!(after.turns[1].model, Some(new.clone()));
    assert_eq!(
        store
            .read_history_page(&thread_id, &latest_history_window(2))
            .await
            .unwrap()
            .unwrap()
            .thread,
        core_api::ThreadView::from(after.clone()).public_thread()
    );
    let expected = session_from_catalog(after_catalog).unwrap();
    assert_eq!(expected.model, Some(new.clone()));
    assert_eq!(
        store.read_session(&session_id).await.unwrap(),
        Some(expected.clone())
    );
    assert_eq!(store.list_sessions().await.unwrap(), vec![expected.clone()]);
    threads.migrate_model_providers(&mapping).await.unwrap();
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().sequence,
        after.sequence
    );
    drop(threads);
    drop(store);
    let reopened = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let recovered = ThreadController::with_store(reopened.clone());
    assert_eq!(recovered.read_thread(&thread_id).await.unwrap(), after);
    assert_eq!(
        recovered.read_session_catalog(&session_id).await.unwrap(),
        Some(expected.clone())
    );
    assert_eq!(reopened.list_sessions().await.unwrap(), vec![expected]);
}

#[tokio::test]
#[ignore = "manual warm-list performance comparison"]
async fn benchmark_session_list_against_thread_catalog_assembly() {
    for threads_per_session in [1, 5] {
        let path = database_path("session-list-benchmark");
        let store = SqliteThreadStore::open(&path).await.unwrap();
        let mut ordinal = 1;
        for index in 0..300 {
            let session_id = SessionId::new(format!("session-{index}")).unwrap();
            for branch in 0..threads_per_session {
                let thread_id = ThreadId::new(format!("thread-{index}-{branch}")).unwrap();
                append_created_thread(&store, &session_id, &thread_id, ordinal).await;
                ordinal += 1;
            }
        }
        let old = async || {
            let mut grouped = BTreeMap::<SessionId, Vec<ThreadCatalogRecord>>::new();
            for record in store.list_catalog().await.unwrap() {
                grouped
                    .entry(record.session_id.clone())
                    .or_default()
                    .push(record);
            }
            grouped
                .into_values()
                .map(session_from_catalog)
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
        };
        assert_eq!(old().await, store.list_sessions().await.unwrap());
        let mut old_ns = 0;
        let mut new_ns = 0;
        for _ in 0..10 {
            let start = Instant::now();
            std::hint::black_box(old().await);
            old_ns += start.elapsed().as_nanos();
            let start = Instant::now();
            std::hint::black_box(store.list_sessions().await.unwrap());
            new_ns += start.elapsed().as_nanos();
        }
        eprintln!(
            "300 sessions x {threads_per_session} threads: old {:.3} ms, new {:.3} ms per warm list",
            old_ns as f64 / 10_000_000.0,
            new_ns as f64 / 10_000_000.0
        );
        drop(store);
        let mut connection = crate::test_connection(&path).await;
        prepare_legacy_event_store(&mut connection, 8).await;
        drop(connection);
        let start = Instant::now();
        let migrated = SqliteThreadStore::open(&path).await.unwrap();
        eprintln!(
            "300 sessions x {threads_per_session} threads: one-time migration {:.3} ms",
            start.elapsed().as_secs_f64() * 1000.0
        );
        assert_eq!(migrated.list_sessions().await.unwrap().len(), 300);
        drop(migrated);
        fs::remove_file(path).unwrap();
    }
}

#[tokio::test]
async fn sqlite_catalog_startup_queries_read_only_missing_and_resumable_threads() {
    let path = database_path("catalog-startup");
    let session_id = SessionId::new("session-startup").unwrap();
    let healthy = ThreadId::new("thread-healthy").unwrap();
    let missing = ThreadId::new("thread-missing").unwrap();
    let resumable = ThreadId::new("thread-resumable").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &healthy, 1).await;
    append_created_thread(&store, &session_id, &missing, 2).await;
    append_created_thread(&store, &session_id, &resumable, 3).await;
    let mut connection = crate::test_connection(&path).await;
    sqlx::query("DELETE FROM thread_catalog WHERE thread_id = ?1")
        .bind(missing.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query("UPDATE thread_catalog SET requires_startup_recovery = 1 WHERE thread_id = ?1")
        .bind(resumable.as_str())
        .execute(&mut connection)
        .await
        .unwrap();

    assert_eq!(
        store.missing_catalog_thread_ids().await.unwrap(),
        vec![missing]
    );
    assert_eq!(
        store.startup_recovery_thread_ids().await.unwrap(),
        vec![resumable]
    );
    drop(connection);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_store_opens_current_catalog_while_another_connection_writes() {
    let path = database_path("catalog-open-read");
    let store = SqliteThreadStore::open(&path).await.unwrap();
    let mut writer = crate::test_connection(&path).await;
    sqlx::raw_sql("BEGIN IMMEDIATE")
        .execute(&mut writer)
        .await
        .unwrap();

    let reader = SqliteThreadStore::open(&path).await.unwrap();
    assert!(reader.list_catalog().await.unwrap().is_empty());

    sqlx::raw_sql("ROLLBACK")
        .execute(&mut writer)
        .await
        .unwrap();
    drop(reader);
    drop(writer);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_delete_session_removes_all_thread_history_and_change_sets_atomically() {
    let path = database_path("delete-session");
    let deleted_session = SessionId::new("session-delete").unwrap();
    let kept_session = SessionId::new("session-keep").unwrap();
    let first = ThreadId::new("thread-delete-1").unwrap();
    let second = ThreadId::new("thread-delete-2").unwrap();
    let kept = ThreadId::new("thread-keep").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &deleted_session, &first, 1).await;
    append_created_thread(&store, &deleted_session, &second, 2).await;
    append_created_thread(&store, &kept_session, &kept, 3).await;
    let change_store = SqliteTurnChangeStore::open(&path).await.unwrap();
    let capture = open_change_set(first.clone());
    change_store.insert(&capture).await.unwrap();
    let commit = git_turn_changes::TurnCommitRecord {
        commit_id: "deletion-preview".into(),
        session_id: deleted_session.clone(),
        thread_id: first.clone(),
        repository_id: capture.repository_id.clone(),
        target_branch: "main".into(),
        sources: Vec::new(),
        message: "preview retained with source records".into(),
        warnings: Vec::new(),
        publication: git_turn_changes::TurnPublication::MigratedDelta {
            before_tree: "before".into(),
            after_tree: "after".into(),
        },
        state: git_turn_changes::TurnCommitState::Preview,
        revision: 1,
    };
    change_store
        .save_preview(&commit, "deletion-preview", "preview", "{}")
        .await
        .unwrap();
    let mut connection = crate::test_connection(&path).await;
    let mut pending = commit.clone();
    pending.state = git_turn_changes::TurnCommitState::Publishing;
    sqlx::query("UPDATE turn_commits SET record_json = ?1 WHERE commit_id = ?2")
        .bind(serde_json::to_string(&pending).unwrap())
        .bind(&pending.commit_id)
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(store.delete_session(&deleted_session).await.is_err());
    pending.state = git_turn_changes::TurnCommitState::Recovering {
        paths: vec!["note".into()],
        error: None,
    };
    sqlx::query("UPDATE turn_commits SET record_json = ?1 WHERE commit_id = ?2")
        .bind(serde_json::to_string(&pending).unwrap())
        .bind(&pending.commit_id)
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(store.delete_session(&deleted_session).await.is_err());
    assert!(!store.load(&first).await.unwrap().is_empty());
    assert!(change_store.load(&capture.change_set_id).await.is_ok());
    sqlx::query("UPDATE turn_commits SET record_json = ?1 WHERE commit_id = ?2")
        .bind(serde_json::to_string(&commit).unwrap())
        .bind(&commit.commit_id)
        .execute(&mut connection)
        .await
        .unwrap();
    drop(connection);

    assert_eq!(
        store.delete_session(&deleted_session).await.unwrap(),
        vec![first.clone(), second.clone()]
    );

    assert!(store.load(&first).await.unwrap().is_empty());
    assert!(store.load(&second).await.unwrap().is_empty());
    assert_eq!(store.load(&kept).await.unwrap().len(), 1);
    assert_eq!(store.list_sessions().await.unwrap().len(), 1);
    assert_eq!(
        store.list_sessions().await.unwrap()[0].session_id,
        kept_session
    );
    assert_eq!(
        store.list_catalog().await.unwrap(),
        vec![catalog(&kept_session, &kept, 1)]
    );
    assert!(
        change_store
            .list_for_thread(&first)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(change_store.list_commits(&first).await.unwrap().is_empty());
    drop(change_store);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_catalog_rejects_index_metadata_mismatch() {
    let path = database_path("catalog-metadata");
    let session_id = SessionId::new("session_1").unwrap();
    let thread_id = ThreadId::new("thread_1").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "thread-batch-1".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![StoredEvent {
                encoding: Default::default(),
                time_context: None,
                schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                event_id: EventId("thread-event-1".into()),
                sequence: 1,
                thread_id: thread_id.clone(),
                recorded_at: Timestamp(2),
                command: None,
                event: ThreadEvent::ThreadCreated {
                    access: ash_protocol::SessionAccess::Workspace,
                    execution_target: None,
                    agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
                    origin: Default::default(),
                    agent: None,
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                    title: "Primary".into(),
                },
            }],
            catalog: catalog(&session_id, &thread_id, 1),
        })
        .await
        .unwrap();
    drop(store);

    sqlx::query("UPDATE thread_catalog SET session_id = 'wrong-session' WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .execute(&mut crate::test_connection(&path).await)
        .await
        .unwrap();
    assert!(matches!(
        SqliteThreadStore::open(&path).await.unwrap().list_catalog().await,
        Err(ThreadStoreError::CatalogDamaged(damaged)) if damaged == thread_id
    ));
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_catalog_rejects_changed_record_content() {
    let path = database_path("catalog-digest");
    let session_id = SessionId::new("session-digest").unwrap();
    let thread_id = ThreadId::new("thread-digest").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    sqlx::query(
        "UPDATE thread_catalog SET record_json = REPLACE(record_json, 'Primary', 'Altered')
             WHERE thread_id = ?1",
    )
    .bind(thread_id.as_str())
    .execute(&mut crate::test_connection(&path).await)
    .await
    .unwrap();

    assert!(matches!(
        store.session_catalog(&session_id).await,
        Err(ThreadStoreError::CatalogDamaged(damaged)) if damaged == thread_id
    ));
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_catalog_migrates_old_rows_and_marks_invalid_rows_for_rebuild() {
    let path = database_path("catalog-migration");
    let session_id = SessionId::new("session-migration").unwrap();
    let healthy = ThreadId::new("thread-healthy").unwrap();
    let invalid = ThreadId::new("thread-invalid").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &healthy, 1).await;
    append_created_thread(&store, &session_id, &invalid, 2).await;
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("PRAGMA foreign_keys = OFF;
             BEGIN;
             CREATE TABLE old_catalog (
                 thread_id TEXT PRIMARY KEY,
                 session_id TEXT NOT NULL,
                 requires_startup_recovery INTEGER NOT NULL,
                 record_json TEXT NOT NULL,
                 FOREIGN KEY (thread_id) REFERENCES thread_streams(thread_id)
             );
             INSERT INTO old_catalog
             SELECT thread_id, session_id, requires_startup_recovery, record_json FROM thread_catalog;
             DROP TABLE thread_catalog;
             ALTER TABLE old_catalog RENAME TO thread_catalog;
             UPDATE thread_catalog SET record_json = 'invalid' WHERE thread_id = 'thread-invalid';
             COMMIT;").execute(&mut connection).await
        .unwrap();
    prepare_legacy_event_store(&mut connection, 7).await;
    drop(connection);

    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    // Migrated rows predate the authoritative model field, even when their JSON is valid.
    assert_eq!(
        reopened.missing_catalog_thread_ids().await.unwrap(),
        vec![healthy.clone(), invalid.clone()]
    );
    reopened
        .backfill_catalog(&catalog(&session_id, &healthy, 1))
        .await
        .unwrap();
    assert_eq!(
        reopened.missing_catalog_thread_ids().await.unwrap(),
        vec![invalid.clone()]
    );
    reopened
        .backfill_catalog(&catalog(&session_id, &invalid, 1))
        .await
        .unwrap();
    assert_eq!(
        reopened.session_catalog(&session_id).await.unwrap(),
        vec![
            catalog(&session_id, &healthy, 1),
            catalog(&session_id, &invalid, 1)
        ]
    );
    drop(reopened);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_append_is_atomic_and_sequence_checked() {
    let path = database_path("sequence");
    let session_id = SessionId::new("session_1").unwrap();
    let thread_id = ThreadId::new("thread_1").unwrap();
    let event = StoredEvent {
        encoding: Default::default(),
        time_context: None,
        schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
        event_id: EventId("event-1".into()),
        sequence: 1,
        thread_id: thread_id.clone(),
        recorded_at: Timestamp(1),
        command: None,
        event: ThreadEvent::ThreadCreated {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Primary".into(),
        },
    };
    let store = SqliteThreadStore::open(&path).await.unwrap();
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "batch-1".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![event.clone()],
            catalog: catalog(&session_id, &thread_id, 1),
        })
        .await
        .unwrap();
    let stale = store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "batch-2".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![event],
            catalog: catalog(&session_id, &thread_id, 1),
        })
        .await;

    assert!(matches!(
        stale,
        Err(ThreadStoreError::SequenceConflict {
            expected: 0,
            actual: 1
        })
    ));
    assert_eq!(store.load(&thread_id).await.unwrap().len(), 1);
    drop(store);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn sqlite_thread_recovery_rejects_metadata_mismatch_and_accepts_legacy_schema() {
    let path = database_path("legacy-schema");
    let session_id = SessionId::new("session_1").unwrap();
    let thread_id = ThreadId::new("thread_1").unwrap();
    let mut event = StoredEvent {
        encoding: Default::default(),
        time_context: None,
        schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
        event_id: EventId("event-1".into()),
        sequence: 1,
        thread_id: thread_id.clone(),
        recorded_at: Timestamp(1),
        command: None,
        event: ThreadEvent::ThreadCreated {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            agent_id: Some(ash_protocol::AgentId::new("agent-test").unwrap()),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Primary".into(),
        },
    };
    let store = SqliteThreadStore::open(&path).await.unwrap();
    store
        .append_batch(&ThreadEventBatch {
            history_index: None,
            history_prefixes: Vec::new(),
            batch_id: "batch-1".into(),
            thread_id: thread_id.clone(),
            expected_sequence: 0,
            events: vec![event.clone()],
            catalog: catalog(&session_id, &thread_id, 1),
        })
        .await
        .unwrap();
    drop(store);

    let mut connection = crate::test_connection(&path).await;
    sqlx::query(
        "UPDATE thread_events SET schema_version = ?1 WHERE thread_id = ?2 AND sequence = 1",
    )
    .bind(ash_history::MINIMUM_SUPPORTED_EVENT_SCHEMA_VERSION)
    .bind(thread_id.as_str())
    .execute(&mut connection)
    .await
    .unwrap();
    assert!(matches!(
        SqliteThreadStore::open(&path).await
            .unwrap()
            .load(&thread_id).await,
        Err(ThreadStoreError::Storage(message))
            if message.contains("metadata disagrees")
    ));

    event.schema_version = ash_history::MINIMUM_SUPPORTED_EVENT_SCHEMA_VERSION;
    let json = serde_json::to_string(&event).unwrap();
    let digest = ash_protocol::ContentDigest::sha256(json.as_bytes());
    sqlx::query("INSERT INTO history_records (digest, record_json) VALUES (?1, ?2)")
        .bind(digest.as_str())
        .bind(&json)
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE thread_events SET record_digest = ?1 WHERE thread_id = ?2 AND sequence = 1",
    )
    .bind(digest.as_str())
    .bind(thread_id.as_str())
    .execute(&mut connection)
    .await
    .unwrap();

    assert_eq!(
        SqliteThreadStore::open(&path)
            .await
            .unwrap()
            .load(&thread_id)
            .await
            .unwrap(),
        vec![event.clone()]
    );
    sqlx::query("UPDATE thread_streams SET current_sequence = 2 WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(matches!(
        SqliteThreadStore::open(&path).await
            .unwrap()
            .load(&thread_id).await,
        Err(ThreadStoreError::Storage(message))
            if message.contains("durable event tail")
    ));
    drop(connection);
    fs::remove_file(path).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn sqlite_authority_database_is_private_to_the_host_user() {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::fs::PermissionsExt;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    // Keep a connection alive so a delayed last-close WAL checkpoint cannot change ctime.
    let _owner = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    drop(SqliteThreadStore::open(&path).await.unwrap());
    let before = fs::metadata(&path).unwrap();
    assert_eq!(before.mode() & 0o777, 0o600);

    drop(SqliteThreadStore::open(&path).await.unwrap());
    let after = fs::metadata(&path).unwrap();
    assert_eq!(
        (after.ctime(), after.ctime_nsec()),
        (before.ctime(), before.ctime_nsec())
    );
}

#[tokio::test]
async fn sqlite_catalog_model_upgrade_requires_history_rebuild_and_preserves_root_model() {
    let path = database_path("catalog-model-upgrade");
    let session_id = SessionId::new("model-root").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session_id, &thread_id, 1).await;
    let mut record = catalog(&session_id, &thread_id, 1);
    record.model = Some(ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("test").unwrap(),
        ash_protocol::ModelId::new("root-model").unwrap(),
    ));
    store.backfill_catalog(&record).await.unwrap();
    assert_eq!(store.list_sessions().await.unwrap()[0].model, record.model);
    let mut connection = crate::test_connection(&path).await;
    sqlx::query("UPDATE thread_catalog SET record_version = 1")
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query("UPDATE session_catalog SET record_version = 1")
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(matches!(
        store.list_sessions().await,
        Err(ThreadStoreError::SessionCatalogDamaged(_))
    ));
    assert!(matches!(
        store.session_catalog(&session_id).await,
        Err(ThreadStoreError::CatalogDamaged(_))
    ));
    store.backfill_catalog(&record).await.unwrap();
    drop(store);
    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.list_sessions().await.unwrap()[0].model,
        record.model
    );
    drop(reopened);
    drop(connection);
    fs::remove_file(path).unwrap();
}

#[tokio::test]
async fn event_ranges_read_only_the_requested_committed_index_and_reject_gaps() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("range.sqlite");
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_recent_activity(&store, "range", "/project", 1, 4).await;
    let thread = ThreadId::new("range").unwrap();
    let expected = store.load(&thread).await.unwrap();
    let store = std::sync::Arc::new(store);

    let page = store.clone().load_range(&thread, 2, 3).await.unwrap();
    assert!(store.clone().load_range(&thread, 0, 501).await.is_err());
    assert_eq!(page.current_sequence, expected.len() as u64);
    assert_eq!(page.events, expected[2..5]);
    assert!(
        store
            .load_range(&thread, expected.len() as u64 + 1, 1)
            .await
            .is_err()
    );
    assert!(store.load_range(&thread, 0, 0).await.is_err());
    assert!(store.load_range(&thread, 0, 501).await.is_err());
    let mut connection = crate::test_connection(&path).await;
    sqlx::query("DELETE FROM thread_events WHERE thread_id = 'range' AND sequence = 1")
        .execute(&mut connection)
        .await
        .unwrap();
    // An unrelated earlier damaged record must not be read again for a later page.
    assert_eq!(
        store.load_range(&thread, 2, 3).await.unwrap().events,
        expected[2..5]
    );
    assert!(store.load_range(&thread, 0, 2).await.is_err());
    sqlx::query("DELETE FROM thread_events WHERE thread_id = 'range' AND sequence = 4")
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(store.load_range(&thread, 2, 3).await.is_err());
}

async fn history_window_fixture(
    path: &std::path::Path,
    count: usize,
) -> (
    Arc<SqliteThreadStore>,
    ThreadController,
    ThreadId,
    ash_protocol::Thread,
) {
    let store = Arc::new(SqliteThreadStore::open(path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let thread_id = ThreadId::new("history-window").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("history-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new(thread_id.as_str()).unwrap(),
            thread_id: thread_id.clone(),
            title: "History window".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    for index in 0..count {
        let turn = start_catalog_model_turn(
            &threads,
            &thread_id,
            &format!("history-{index}"),
            ModelRef::new(
                ProviderId::new("test").unwrap(),
                ModelId::new("test").unwrap(),
            ),
        )
        .await;
        threads
            .complete_turn(
                &thread_id,
                &turn,
                format!("Answer {index}: {}", "x".repeat(32 * 1024)),
            )
            .await
            .unwrap();
    }
    let expected =
        core_api::ThreadView::from(threads.read_thread(&thread_id).await.unwrap()).public_thread();
    (store, threads, thread_id, expected)
}

fn latest_history_window(limit: u32) -> ash_thread_store::ThreadHistoryWindow {
    ash_thread_store::ThreadHistoryWindow::Latest {
        turn_limit: std::num::NonZeroU32::new(limit).unwrap(),
    }
}

#[tokio::test]
async fn sqlite_reopens_agent_plan_and_swarm_history() {
    use ash_protocol::TaskExecution;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("task-history.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 0).await;
    let model = ModelRef::new(
        ProviderId::new("test").unwrap(),
        ModelId::new("test").unwrap(),
    );
    let executions = [
        TaskExecution::Agent,
        TaskExecution::Plan,
        TaskExecution::Swarm,
    ];
    for (execution, (command_id, message)) in executions.into_iter().zip([
        ("agent", "Inspect the workspace"),
        ("plan", "/plan Document the workflow"),
        ("swarm", "/swarm Check independent modules"),
    ]) {
        let mut request = catalog_model_turn_request(command_id, model.clone());
        request.input = vec![ash_protocol::UserInput::Text {
            text: message.into(),
        }];
        if !execution.is_default() {
            let task_instructions = ash_protocol::TurnInstructions::new(
                "test",
                command_id,
                "1",
                "Follow the explicit task command",
            )
            .unwrap();
            request.instructions = request
                .instructions
                .with_task_instructions(&task_instructions)
                .with_task_command(Some(execution));
        }
        let turn = threads
            .start_turn(&thread_id, request)
            .await
            .unwrap()
            .turn_id;
        threads
            .complete_turn(&thread_id, &turn, format!("Answer to {message}"))
            .await
            .unwrap();
    }
    let expected =
        core_api::ThreadView::from(threads.read_thread(&thread_id).await.unwrap()).public_thread();
    let original = store.load(&thread_id).await.unwrap();
    assert!(
        original
            .iter()
            .all(|record| record.schema_version == CURRENT_STORED_EVENT_SCHEMA_VERSION)
    );
    drop(threads);
    drop(store);

    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let page = store
        .read_history_page(&thread_id, &latest_history_window(3))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.thread, expected);
    assert_eq!(
        page.thread
            .turns
            .iter()
            .map(ash_protocol::Turn::execution_approach)
            .collect::<Vec<_>>(),
        executions
    );
    let threads = ThreadController::with_store(store.clone());
    let replayed = core_api::ThreadView::from(threads.recover_thread(&thread_id).await.unwrap())
        .public_thread();
    assert_eq!(replayed, expected);
    assert_eq!(store.load(&thread_id).await.unwrap(), original);
}

#[tokio::test]
async fn history_window_cold_reads_and_reconnect_skip_unrequested_records() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-window.sqlite");
    let (store, threads, thread_id, expected) = history_window_fixture(&path, 6).await;
    let cursor = expected.sequence - 3;
    let gap = store
        .load_range(&thread_id, cursor, 3)
        .await
        .unwrap()
        .events
        .into_iter()
        .map(|record| ash_protocol::ThreadUpdateEnvelope {
            session_id: expected.session_id.clone(),
            thread_id: thread_id.clone(),
            durable_sequence: record.sequence,
            recorded_at_unix_ms: record.message_timestamp(),
            stream_cursor: None,
            update: ash_protocol::ThreadUpdate::Committed {
                event: record.event,
            },
        })
        .collect::<Vec<_>>();
    drop(threads);
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    // Both sources would fail decoding if the reader loaded the complete history before selecting.
    sqlx::query(
        "UPDATE history_records SET record_json = 'invalid' WHERE digest = (SELECT record_digest FROM thread_events WHERE thread_id = ?1 AND sequence = 1)",
    ).bind(thread_id.as_str()).execute(&mut connection).await.unwrap();
    sqlx::query(
        "UPDATE thread_history_turns SET turn_json = 'invalid' WHERE thread_id = ?1 AND ordinal = 0",
    ).bind(thread_id.as_str()).execute(&mut connection).await.unwrap();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let cold = ThreadController::with_store(store.clone());
    let page = cold
        .read_thread_history(&thread_id, &latest_history_window(2))
        .await
        .unwrap();
    let mut latest = expected.clone();
    latest.turns = expected.turns[4..].to_vec();
    assert_eq!(page.thread, latest);
    assert!(page.has_older_turns);
    let older = cold
        .read_thread_history(
            &thread_id,
            &ash_thread_store::ThreadHistoryWindow::Before {
                turn_id: expected.turns[3].turn_id.clone(),
                turn_limit: std::num::NonZeroU32::new(2).unwrap(),
            },
        )
        .await
        .unwrap();
    let mut previous = expected.clone();
    previous.turns = expected.turns[1..3].to_vec();
    assert_eq!(older.thread, previous);
    assert!(older.has_older_turns);
    assert_eq!(
        cold.thread_updates_after(&thread_id, cursor).await.unwrap(),
        gap
    );
    assert!(
        cold.thread_updates_after(&thread_id, expected.sequence + 1)
            .await
            .is_err()
    );
    assert!(cold.read_thread(&thread_id).await.is_err());
}

#[tokio::test]
async fn history_window_repairs_missing_stale_and_damaged_indexes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-repair.sqlite");
    let (store, threads, thread_id, expected) = history_window_fixture(&path, 3).await;
    drop(threads);
    let mut latest = expected.clone();
    latest.turns = expected.turns[1..].to_vec();
    let mut connection = crate::test_connection(&path).await;
    for damage in [
        "DELETE FROM thread_history_index WHERE thread_id = ?1",
        "UPDATE thread_history_index SET sequence = 0 WHERE thread_id = ?1",
        "UPDATE thread_history_index SET header_json = 'invalid' WHERE thread_id = ?1",
        "UPDATE thread_history_turns SET turn_json = 'invalid' WHERE thread_id = ?1 AND ordinal = 2",
    ] {
        sqlx::query(damage)
            .bind(thread_id.as_str())
            .execute(&mut connection)
            .await
            .unwrap();
        let cold = ThreadController::with_store(store.clone());
        assert_eq!(
            cold.read_thread_history(&thread_id, &latest_history_window(2))
                .await
                .unwrap()
                .thread,
            latest
        );
        assert_eq!(
            store
                .read_history_page(&thread_id, &latest_history_window(2))
                .await
                .unwrap()
                .unwrap()
                .thread,
            latest
        );
    }

    sqlx::query("DELETE FROM thread_history_turns WHERE thread_id = ?1 AND turn_id = ?2")
        .bind(thread_id.as_str())
        .bind(expected.turns[2].turn_id.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    let older = ash_thread_store::ThreadHistoryWindow::Before {
        turn_id: expected.turns[2].turn_id.clone(),
        turn_limit: std::num::NonZeroU32::new(2).unwrap(),
    };
    let cold = ThreadController::with_store(store.clone());
    assert_eq!(
        cold.read_thread_history(&thread_id, &older)
            .await
            .unwrap()
            .thread
            .turns,
        expected.turns[..2]
    );
    assert!(
        store
            .read_history_page(&thread_id, &older)
            .await
            .unwrap()
            .is_some()
    );

    let first = ThreadController::with_store(store.clone())
        .read_thread_history(
            &thread_id,
            &ash_thread_store::ThreadHistoryWindow::Before {
                turn_id: expected.turns[0].turn_id.clone(),
                turn_limit: std::num::NonZeroU32::new(2).unwrap(),
            },
        )
        .await
        .unwrap();
    assert!(first.thread.turns.is_empty());
    assert!(!first.has_older_turns);
    assert!(matches!(
        ThreadController::with_store(store.clone())
            .read_thread_history(
                &thread_id,
                &ash_thread_store::ThreadHistoryWindow::Before {
                    turn_id: TurnId::new("missing").unwrap(),
                    turn_limit: std::num::NonZeroU32::new(2).unwrap()
                }
            )
            .await,
        Err(core_api::CoreError::InvalidInput(_))
    ));
}

#[tokio::test]
async fn history_window_retains_live_interactions_outside_an_older_page() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-interaction.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 2).await;
    let turn = start_catalog_model_turn(
        &threads,
        &thread_id,
        "waiting",
        ModelRef::new(
            ProviderId::new("test").unwrap(),
            ModelId::new("test").unwrap(),
        ),
    )
    .await;
    threads
        .request_turn_interaction(
            &thread_id,
            &turn,
            RequestTurnInteraction {
                request_id: ash_protocol::RequestId::new("history-question").unwrap(),
                item_id: None,
                request: ash_protocol::AgentRequest::UserInput {
                    request: ash_protocol::RequestUserInput {
                        plan_review: None,
                        questions: vec![ash_protocol::UserInputQuestion {
                            required: true,
                            id: "continue".into(),
                            header: "Continue".into(),
                            question: "Continue?".into(),
                            options: Vec::new(),
                            allow_free_form: true,
                            validation: None,
                        }],
                    },
                },
                deadline: None,
            },
        )
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let expected = ash_protocol::AgentRequestEnvelope {
        session_id: snapshot.session_id.clone(),
        thread_id: thread_id.clone(),
        turn_id: turn.clone(),
        interaction: snapshot
            .turns
            .last()
            .unwrap()
            .pending_interaction
            .clone()
            .unwrap(),
    };
    drop(threads);
    let cold = ThreadController::with_store(store);
    let page = cold
        .read_thread_history(
            &thread_id,
            &ash_thread_store::ThreadHistoryWindow::Before {
                turn_id: turn,
                turn_limit: std::num::NonZeroU32::new(1).unwrap(),
            },
        )
        .await
        .unwrap();
    assert_eq!(page.thread.turns.len(), 1);
    assert_eq!(
        page.thread.turns[0].status,
        ash_protocol::TurnStatus::Completed
    );
    assert_eq!(page.pending_interactions, vec![expected]);
}

#[tokio::test]
async fn session_environment_ids_survive_restart_and_fork_independently() {
    use ash_environment_id::RegisteredEnvironmentId;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("environments.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 1).await;
    let session = SessionId::new(thread_id.as_str()).unwrap();
    let remote = RegisteredEnvironmentId::new("remote").unwrap();
    let local = RegisteredEnvironmentId::local();
    let original = store
        .environment_ids(&session, &[remote.clone(), local.clone()])
        .await
        .unwrap();
    store
        .set_session_mcp_enabled(&session, "fixture", false)
        .await
        .unwrap();
    assert!(
        store
            .disabled_mcp_servers(&session)
            .await
            .unwrap()
            .contains("fixture")
    );
    store
        .set_session_mcp_enabled(&session, "fixture", true)
        .await
        .unwrap();
    assert!(
        store
            .disabled_mcp_servers(&session)
            .await
            .unwrap()
            .is_empty()
    );
    drop(threads);
    drop(store);

    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let threads = ThreadController::with_store(store.clone());
    let reordered = threads
        .environment_ids(&session, &[local, remote.clone()])
        .await
        .unwrap();
    assert_eq!(reordered, [original[1].clone(), original[0].clone()]);
    let fork = threads
        .fork_session(
            &NoThreadWorktreeBinder,
            core_api::ForkThreadRequest {
                command_id: CommandId::new("environment-fork").unwrap(),
                source_thread_id: thread_id.clone(),
                title: "Fork".into(),
            },
        )
        .await
        .unwrap();
    let parent = threads
        .environment_ids(&session, &[RegisteredEnvironmentId::new("parent").unwrap()])
        .await
        .unwrap();
    let child = threads
        .environment_ids(
            &fork.session_id,
            &[RegisteredEnvironmentId::new("child").unwrap()],
        )
        .await
        .unwrap();
    assert_eq!(parent[0].model(), child[0].model());
    assert_ne!(parent[0].registered(), child[0].registered());
    threads.archive_thread(&thread_id).await.unwrap();
    threads.delete_session_threads(&session).await.unwrap();
    assert_eq!(
        threads
            .environment_ids(&fork.session_id, &[remote])
            .await
            .unwrap(),
        original[..1]
    );
    let mut db = crate::test_connection(&path).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT session_id FROM session_environment_ids")
            .fetch_one(&mut db)
            .await
            .unwrap(),
        fork.session_id.as_str()
    );
}

#[tokio::test]
async fn history_window_fork_index_survives_source_deletion() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-fork.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 4).await;
    let fork = threads
        .fork_session(
            &ash_core::NoThreadWorktreeBinder,
            core_api::ForkThreadRequest {
                command_id: ash_protocol::CommandId::new("history-fork").unwrap(),
                source_thread_id: thread_id.clone(),
                title: "Fork".into(),
            },
        )
        .await
        .unwrap();
    let mut expected = core_api::ThreadView::from(fork.clone()).public_thread();
    expected.turns = expected.turns[2..].to_vec();
    threads.archive_thread(&thread_id).await.unwrap();
    threads
        .delete_session_threads(&SessionId::new(thread_id.as_str()).unwrap())
        .await
        .unwrap();
    drop(threads);
    drop(store);
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    let cold = ThreadController::with_store(store.clone());
    assert_eq!(
        cold.read_thread_history(&fork.thread_id, &latest_history_window(2))
            .await
            .unwrap()
            .thread,
        expected
    );
    assert_eq!(
        store.history_index_sequence(&thread_id).await.unwrap(),
        None
    );
}

#[tokio::test]
async fn history_window_index_failure_rolls_back_the_event_commit() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-index-atomic.sqlite");
    let (store, threads, thread_id, expected) = history_window_fixture(&path, 2).await;
    let events = store.load(&thread_id).await.unwrap();
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("CREATE TRIGGER reject_history_index BEFORE UPDATE ON thread_history_index BEGIN SELECT RAISE(ABORT, 'forced history index failure'); END;").execute(&mut connection).await.unwrap();
    assert!(threads.archive_thread(&thread_id).await.is_err());
    assert_eq!(store.load(&thread_id).await.unwrap(), events);
    assert_eq!(
        core_api::ThreadView::from(threads.read_thread(&thread_id).await.unwrap()).public_thread(),
        expected
    );
    assert_eq!(
        store
            .read_history_page(&thread_id, &latest_history_window(2))
            .await
            .unwrap()
            .unwrap()
            .thread,
        expected
    );
    sqlx::raw_sql("DROP TRIGGER reject_history_index")
        .execute(&mut connection)
        .await
        .unwrap();
    let archived = threads.archive_thread(&thread_id).await.unwrap();
    let page = store
        .read_history_page(&thread_id, &latest_history_window(2))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(page.thread.sequence, archived.sequence);
    assert_eq!(page.thread.status, ThreadStatus::Archived);
}

#[tokio::test]
async fn history_window_metadata_updates_do_not_rewrite_existing_message_bodies() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-incremental.sqlite");
    let (store, threads, thread_id, _) = history_window_fixture(&path, 1).await;
    let turn = start_catalog_model_turn(
        &threads,
        &thread_id,
        "plan-update",
        ModelRef::new(
            ProviderId::new("test").unwrap(),
            ModelId::new("test").unwrap(),
        ),
    )
    .await;
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("CREATE TRIGGER reject_old_item_rewrite BEFORE UPDATE ON thread_history_items BEGIN SELECT RAISE(ABORT, 'old item was rewritten'); END; CREATE TRIGGER reject_old_item_delete BEFORE DELETE ON thread_history_items BEGIN SELECT RAISE(ABORT, 'old item was deleted'); END;").execute(&mut connection).await.unwrap();
    threads
        .update_plan(
            &thread_id,
            &turn,
            ash_protocol::PlanUpdate {
                explanation: None,
                steps: vec![ash_protocol::PlanStep {
                    step: "Continue".into(),
                    status: ash_protocol::PlanStepStatus::InProgress,
                }],
            },
        )
        .await
        .unwrap();
    threads
        .complete_turn(&thread_id, &turn, "Final answer".into())
        .await
        .unwrap();
    let expected =
        core_api::ThreadView::from(threads.read_thread(&thread_id).await.unwrap()).public_thread();
    assert_eq!(
        store
            .read_history_page(&thread_id, &latest_history_window(2))
            .await
            .unwrap()
            .unwrap()
            .thread,
        expected
    );
    // Keep the count and row present but change the body; a subsequent metadata write must not read or repair it.
    sqlx::query(
        "UPDATE thread_history_items SET item_json = 'invalid' WHERE thread_id = ?1 AND turn_id = ?2 AND ordinal = 0",
    ).bind(thread_id.as_str()).bind(expected.turns[0].turn_id.as_str()).execute(&mut connection).await.map(|result|result.rows_affected()).unwrap_err();
    sqlx::raw_sql("DROP TRIGGER reject_old_item_rewrite; DROP TRIGGER reject_old_item_delete")
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE thread_history_items SET item_json = 'invalid' WHERE thread_id = ?1 AND turn_id = ?2 AND ordinal = 0",
    ).bind(thread_id.as_str()).bind(expected.turns[0].turn_id.as_str()).execute(&mut connection).await.unwrap();
    threads.archive_thread(&thread_id).await.unwrap();
    let body: String = sqlx::query_scalar("SELECT item_json FROM thread_history_items WHERE thread_id = ?1 AND turn_id = ?2 AND ordinal = 0").bind(thread_id.as_str()).bind(expected.turns[0].turn_id.as_str()).fetch_one(&mut connection).await.unwrap();
    assert_eq!(body, "invalid");
    let rebuilt = threads
        .read_thread_history(&thread_id, &latest_history_window(2))
        .await
        .unwrap();
    assert_eq!(rebuilt.thread.status, ThreadStatus::Archived);
    assert_eq!(rebuilt.thread.turns, expected.turns);
}

#[tokio::test]
async fn session_catalog_search_indexes_only_user_input_and_forgets_deleted_history() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("search.sqlite");
    let (store, _threads, thread_id, _) = history_window_fixture(&path, 2).await;
    let find = async |search: &str| {
        store
            .list_sessions_page(&ash_thread_store::SessionCatalogQuery {
                search: Some(search.into()),
                after: None,
                limit: std::num::NonZeroU32::new(5).unwrap(),
                access: None,
                archived: None,
            })
            .await
            .unwrap()
            .sessions
            .len()
    };
    assert_eq!(find("History Window").await, 1);
    assert_eq!(find("contin tas").await, 1);
    assert_eq!(find("Answer").await, 0);
    assert_eq!(find("Continue OR unrelated").await, 0);
    assert_eq!(find("\"").await, 0);
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("PRAGMA foreign_keys = ON")
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query("DELETE FROM thread_history_index WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    assert_eq!(find("contin tas").await, 0);
    assert_eq!(find("History").await, 1);
}

#[tokio::test]
async fn history_window_cache_encoding_upgrade_preserves_canonical_events() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history-cache-upgrade.sqlite");
    let (store, threads, thread_id, expected) = history_window_fixture(&path, 2).await;
    let events = store.load(&thread_id).await.unwrap();
    drop(threads);
    drop(store);
    let mut connection = crate::test_connection(&path).await;
    sqlx::query(
        "UPDATE ash_schema_migrations SET version = 1 WHERE component = 'thread-history-index'",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let store = Arc::new(SqliteThreadStore::open(&path).await.unwrap());
    assert_eq!(
        store.history_index_sequence(&thread_id).await.unwrap(),
        None
    );
    assert_eq!(store.load(&thread_id).await.unwrap(), events);
    assert_eq!(
        ThreadController::with_store(store.clone())
            .read_thread_history(&thread_id, &latest_history_window(2))
            .await
            .unwrap()
            .thread,
        expected
    );
    let version: i64 = sqlx::query_scalar(
        "SELECT version FROM ash_schema_migrations WHERE component = 'thread-history-index'",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(version, 3);
}

#[path = "sqlite/voice_history_tests.rs"]
mod voice_history_tests;

#[tokio::test]
async fn model_usage_commits_with_history_and_survives_reopen_and_deletion() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("usage.sqlite");
    let session = SessionId::new("usage").unwrap();
    let thread = ThreadId::new("usage").unwrap();
    let turn = TurnId::new("turn").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &thread, 1).await;
    let usage = ash_protocol::ModelUsage {
        input_tokens: Some(7),
        ..Default::default()
    };
    let event = ThreadEvent::ModelInvocationRecorded {
        thread_id: thread.clone(),
        turn_id: turn.clone(),
        record: ash_protocol::ModelInvocationRecord {
            thread_id: thread.clone(),
            turn_id: turn,
            invocation_id: ash_protocol::ModelInvocationId::new("call").unwrap(),
            started_at_unix_ms: 10,
            completed_at_unix_ms: 20,
            time_context: None,
            tool_call_id: None,
            requested_model: Some(ash_protocol::ModelRef::new(
                ash_protocol::ProviderId::new("test").unwrap(),
                ash_protocol::ModelId::new("alias").unwrap(),
            )),
            resolved_model: Some(ash_protocol::ModelId::new("resolved").unwrap()),
            billing: None,
            timing: None,
            outcome: ash_protocol::ModelInvocationOutcome::Completed,
            usage: Some(usage.clone()),
            input_estimate: None,
            reference_cost: ash_protocol::ModelReferenceCostRecord::Unpriced {
                reason: ash_protocol::ModelReferenceCostReason::MissingRate,
            },
        },
    };
    let batch = ThreadEventBatch {
        history_index: None,
        history_prefixes: Vec::new(),
        batch_id: "usage".into(),
        thread_id: thread.clone(),
        expected_sequence: 1,
        catalog: catalog(&session, &thread, 2),
        events: vec![StoredEvent {
            event_id: EventId("usage-event".into()),
            sequence: 2,
            recorded_at: Timestamp(30),
            event,
            ..store.load(&thread).await.unwrap().remove(0)
        }],
    };
    let read = async |range, kind| {
        let mut values = Vec::new();
        SqliteUsageStore::open(&path)
            .await
            .unwrap()
            .visit_model_usage(range, kind, &mut |event| {
                assert_eq!(event.provider.unwrap().as_str(), "test");
                assert_eq!(event.model.unwrap().as_str(), "resolved");
                values.push((event.purpose, event.completed_at_ms, event.usage));
                Ok(())
            })
            .await
            .unwrap();
        values
    };
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql(
        "CREATE TRIGGER reject_append BEFORE INSERT ON thread_events
         BEGIN SELECT RAISE(ABORT, 'rollback'); END;",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    assert!(store.append_batch(&batch).await.is_err());
    assert!(read(0..40, None).await.is_empty());
    sqlx::raw_sql("DROP TRIGGER reject_append")
        .execute(&mut connection)
        .await
        .unwrap();
    store.append_batch(&batch).await.unwrap();
    assert!(store.append_batch(&batch).await.is_err());
    let expected = vec![(
        ash_protocol::ModelUsagePurpose::Conversation,
        20,
        Some(usage),
    )];
    assert_eq!(read(20..21, Some(SessionAccess::Workspace)).await, expected);
    assert!(read(0..20, None).await.is_empty());
    assert!(read(0..40, Some(SessionAccess::Profile)).await.is_empty());
    drop(store);

    let current = SqliteUsageStore::open(&path).await.unwrap();
    let label = current.session_label(&session).await.unwrap().unwrap();
    current
        .visit_model_usage(0..40, None, &mut |row| {
            assert_eq!(row.label.as_ref(), Some(&label));
            assert_eq!(row.invocation_id.unwrap().as_str(), "call");
            assert!(matches!(
                row.reference_cost,
                Some(ash_protocol::ModelReferenceCostRecord::Unpriced {
                    reason: ash_protocol::ModelReferenceCostReason::MissingRate,
                })
            ));
            Ok(())
        })
        .await
        .unwrap();
    drop(current);
    let store = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(read(0..40, None).await, expected);
    store.delete_session(&session).await.unwrap();
    assert!(store.list_thread_ids().await.unwrap().is_empty());
    drop(store);
    let _reopened = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(read(0..40, Some(SessionAccess::Workspace)).await, expected);
    assert!(read(0..40, Some(SessionAccess::Profile)).await.is_empty());
}

#[tokio::test]
async fn new_ledger_labels_existing_sessions_without_replaying_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let session = SessionId::new("existing").unwrap();
    let thread = ThreadId::new("existing").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &thread, 1).await;
    let history = store.load(&thread).await.unwrap();
    drop(store);

    let mut db = crate::test_connection(&path).await;
    sqlx::raw_sql(
        "DROP TABLE profile_model_usage;
         DROP TABLE profile_usage_labels;
         DELETE FROM ash_schema_migrations WHERE component = 'thread-usage-index';",
    )
    .execute(&mut db)
    .await
    .unwrap();
    drop(db);

    let store = SqliteThreadStore::open(&path).await.unwrap();
    assert_eq!(store.load(&thread).await.unwrap(), history);
    let label = store.session_label(&session).await.unwrap().unwrap();
    assert_eq!(label.created_at_unix_ms, 1);
    store
        .visit_model_usage(0..10, None, &mut |_| panic!("unexpected usage"))
        .await
        .unwrap();
    drop(store);
    let reopened = SqliteUsageStore::open(&path).await.unwrap();
    assert_eq!(reopened.session_label(&session).await.unwrap(), Some(label));
}

#[tokio::test]
async fn profile_usage_can_be_written_and_reopened_without_a_thread_store() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let event = ash_usage_store::ModelUsageEvent {
        invocation_id: None,
        label: None,
        reference_cost: None,
        completed_at_ms: 42,
        purpose: ash_protocol::ModelUsagePurpose::ActivityTitle,
        provider: None,
        model: None,
        usage: None,
    };
    SqliteUsageStore::open(&path)
        .await
        .unwrap()
        .record_usage(SessionAccess::Profile, event.clone())
        .await
        .unwrap();

    let mut calls = Vec::new();
    SqliteUsageStore::open(&path)
        .await
        .unwrap()
        .visit_model_usage(42..43, Some(SessionAccess::Profile), &mut |call| {
            calls.push(call);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(calls, [event]);
}

#[tokio::test]
async fn background_usage_preserves_scope_after_deletion_and_counts_late_responses() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("background.sqlite");
    let session = SessionId::new("background").unwrap();
    let thread = ThreadId::new("background").unwrap();
    let event = ash_usage_store::ModelUsageEvent {
        invocation_id: None,
        label: None,
        reference_cost: None,
        completed_at_ms: 20,
        purpose: ash_protocol::ModelUsagePurpose::ThreadTitle,
        provider: Some(ash_protocol::ProviderId::new("test").unwrap()),
        model: Some(ash_protocol::ModelId::new("small").unwrap()),
        usage: Some(ash_protocol::ModelUsage {
            input_tokens: Some(10),
            output_tokens: Some(2),
            ..Default::default()
        }),
    };
    let usage = SqliteUsageStore::open(&path).await.unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &thread, 1).await;
    let mut missing = event.clone();
    missing.purpose = ash_protocol::ModelUsagePurpose::ThreadRecap;
    missing.usage = None;
    for response in [&event, &missing] {
        usage
            .record_usage(SessionAccess::Workspace, response.clone())
            .await
            .unwrap();
    }
    drop(usage);
    let usage = SqliteUsageStore::open(path).await.unwrap();
    let read = async |range, access| {
        let mut rows = Vec::new();
        usage
            .visit_model_usage(range, access, &mut |row| {
                rows.push(row);
                Ok(())
            })
            .await
            .unwrap();
        rows.sort_by_key(|row| row.purpose);
        rows
    };
    assert_eq!(store.load(&thread).await.unwrap().len(), 1);
    assert!(read(0..20, None).await.is_empty());
    assert!(read(20..21, Some(SessionAccess::Profile)).await.is_empty());
    assert_eq!(
        read(20..21, Some(SessionAccess::Workspace)).await,
        [event.clone(), missing.clone()]
    );
    store.delete_session(&session).await.unwrap();
    usage
        .record_usage(SessionAccess::Profile, event.clone())
        .await
        .unwrap();
    assert_eq!(
        read(0..40, Some(SessionAccess::Workspace)).await,
        [event.clone(), missing]
    );
    assert_eq!(read(0..40, Some(SessionAccess::Profile)).await, [event]);
    assert_eq!(read(0..40, None).await.len(), 3);
}

#[tokio::test]
async fn usage_label_survives_archive_deletion_and_late_responses_until_cleared() {
    use ash_protocol::ModelUsageSessionStatus::{Active, Archived, Deleted};
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ledger.sqlite");
    let session = SessionId::new("private-session").unwrap();
    let thread = ThreadId::new("private-session").unwrap();
    let store = SqliteThreadStore::open(&path).await.unwrap();
    append_created_thread(&store, &session, &thread, 1).await;
    let usage = SqliteUsageStore::open(&path).await.unwrap();
    let label = usage.session_label(&session).await.unwrap().unwrap();
    assert_eq!(label.created_at_unix_ms, 1);
    assert_eq!(label.status, Active);
    assert_ne!(label.id, session.as_str());
    let mut event = ash_usage_store::ModelUsageEvent {
        invocation_id: Some(ash_protocol::ModelInvocationId::new("call-1").unwrap()),
        label: Some(label.clone()),
        reference_cost: Some(ash_protocol::ModelReferenceCostRecord::Complete {
            cost: ash_protocol::RatedModelCost {
                amount: ash_protocol::ModelMoneyAmount {
                    currency: "USD".into(),
                    pico_units: "123456".into(),
                },
                revision: "original".into(),
                line_items: vec![],
            },
        }),
        completed_at_ms: 42,
        purpose: ash_protocol::ModelUsagePurpose::ThreadTitle,
        provider: None,
        model: None,
        usage: None,
    };
    for _ in 0..2 {
        usage
            .record_usage(SessionAccess::Workspace, event.clone())
            .await
            .unwrap();
    }
    let mut record = catalog(&session, &thread, 1);
    record.thread.status = ThreadStatus::Archived;
    record.archived_at_unix_ms = Some(2);
    store.backfill_catalog(&record).await.unwrap();
    let archived = usage.session_label(&session).await.unwrap().unwrap();
    assert_eq!(archived.status, Archived);
    assert_eq!(archived.id, label.id);
    store
        .backfill_catalog(&catalog(&session, &thread, 1))
        .await
        .unwrap();
    assert_eq!(usage.session_label(&session).await.unwrap().unwrap(), label);
    store.delete_session(&session).await.unwrap();
    assert!(usage.session_label(&session).await.unwrap().is_none());
    event.invocation_id = Some(ash_protocol::ModelInvocationId::new("call-2").unwrap());
    usage
        .record_usage(SessionAccess::Workspace, event.clone())
        .await
        .unwrap();
    drop(usage);
    let usage = SqliteUsageStore::open(&path).await.unwrap();
    let mut rows = Vec::new();
    usage
        .visit_model_usage(0..50, None, &mut |row| {
            rows.push(row);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let deleted = row.label.unwrap();
        assert_eq!(deleted.id, label.id);
        assert_eq!(deleted.status, Deleted);
        assert!(deleted.deleted_at_unix_ms.is_some());
        assert_eq!(row.reference_cost, event.reference_cost);
    }

    append_created_thread(&store, &session, &thread, 2).await;
    let replacement = usage.session_label(&session).await.unwrap().unwrap();
    assert_ne!(replacement.id, label.id);
    assert_eq!(usage.clear_usage().await.unwrap(), 2);
    assert_eq!(
        usage.session_label(&session).await.unwrap().unwrap(),
        replacement
    );
    assert_eq!(store.load(&thread).await.unwrap().len(), 1);
    SqliteUsageStore::open(&path)
        .await
        .unwrap()
        .visit_model_usage(0..50, None, &mut |_| panic!("cleared call returned"))
        .await
        .unwrap();
}
