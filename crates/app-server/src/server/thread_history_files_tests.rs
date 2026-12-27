use super::*;
use crate::AppServer;
use crate::AppServerOptions;
use crate::ConnectionState;
use crate::open_app_server;
use serde_json::Value;

async fn rpc(
    server: &AppServer,
    connection: &mut ConnectionState,
    method: &str,
    params: Value,
) -> Value {
    static REQUEST_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = REQUEST_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    serde_json::from_str(
        &server
            .handle_json(
                connection,
                &serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
                    .to_string(),
            )
            .await,
    )
    .unwrap()
}

async fn call(
    server: &AppServer,
    connection: &mut ConnectionState,
    method: &str,
    params: Value,
) -> Value {
    let response = rpc(server, connection, method, params).await;
    assert!(response.get("error").is_none(), "{method}: {response}");
    response["result"].clone()
}

async fn initialize(server: &AppServer, connection: &mut ConnectionState) {
    call(
        server,
        connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"history-test","version":"1"},"capabilities":{}}),
    )
    .await;
}

async fn history(
    server: &AppServer,
    connection: &mut ConnectionState,
    session: &str,
    thread: &str,
) -> Value {
    call(
        server,
        connection,
        "session/thread/history",
        serde_json::json!({"sessionId":session,"threadId":thread}),
    )
    .await
}

async fn move_history(
    server: &AppServer,
    connection: &mut ConnectionState,
    session: &str,
    thread: &str,
    command: &str,
    direction: &str,
) {
    let state = history(server, connection, session, thread).await;
    let result = call(
        server,
        connection,
        "session/request",
        serde_json::json!({"commandId":command,"sessionId":session,"request":{"type":"moveThreadHistory","threadId":thread,"expectedSequence":state["sequence"],"direction":direction}}),
    ).await;
    assert_eq!(result["value"]["threadId"], thread);
}

async fn conversation_changes(
    server: &AppServer,
    connection: &mut ConnectionState,
    session: &str,
    thread: &str,
) -> Value {
    call(
        server,
        connection,
        "turnChanges/summary",
        serde_json::json!({"sessionId":session,"threadId":thread}),
    )
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_nested_write_is_owned_and_can_publish_a_commit_selection() {
    use core_api::ModelService;
    use git_turn_changes::TurnChangeStore;
    use git_turn_changes::TurnCommitStore;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;

    struct WriteModel(AtomicUsize);
    impl ModelService for WriteModel {
        fn execute_async<'a>(
            &'a self,
            _: core_api::ModelSelection<'a>,
            _: &'a ash_protocol::ModelRequest,
            _: &'a ash_async_utils::CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                let first = self.0.fetch_add(1, Ordering::SeqCst) == 0;
                Ok(ash_protocol::ModelResponse {
                    output: if first {
                        vec![ash_protocol::ResponseItem::ToolCall(
                            ash_protocol::ToolCall {
                                id: ash_protocol::ToolCallId::new("nested-write").unwrap(),
                                name: ash_protocol::ToolName::new("exec").unwrap(),
                                arguments: serde_json::json!({"source":"await tools.read_file({path: 'note'}); text(await tools.write_file({path: 'note', content: 'nested edit\\n'}));"}),
                            },
                        )]
                    } else {
                        vec![ash_protocol::ResponseItem::Text("done".into())]
                    },
                    usage: None,
                    billing: None,
                    stop_reason: if first {
                        ash_protocol::StopReason::ToolUse
                    } else {
                        ash_protocol::StopReason::Completed
                    },
                })
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    std::fs::write(source.path().join("note"), "initial\n").unwrap();
    for arguments in [
        vec!["init", "--quiet", "--initial-branch=main"],
        vec!["config", "user.name", "Nested tool test"],
        vec!["config", "user.email", "nested@example.invalid"],
        vec!["config", "commit.gpgsign", "false"],
        vec!["config", "core.autocrlf", "false"],
        vec!["config", "core.hooksPath", "/dev/null"],
        vec!["add", "note"],
        vec!["commit", "--quiet", "-m", "baseline"],
    ] {
        let output = std::process::Command::new("git")
            .current_dir(source.path())
            .args(arguments)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(source.path())
            .with_agent_model_service(Arc::new(WriteModel(AtomicUsize::new(0)))),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap()
    .with_model_catalog(crate::model_catalog::unavailable_model_catalog());
    let mut connection = server.product_host_connection();
    initialize(&server, &mut connection).await;
    let created = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({
            "commandId":"nested-session", "title":"Nested write", "access":"workspace", "executionTarget":{"type":"local","root":source.path()}
        }),
    ).await;
    let session = created["session"]["sessionId"].as_str().unwrap();
    let thread = ash_protocol::ThreadId::new(session).unwrap();
    call(
        &server,
        &mut connection,
        "session/request",
        serde_json::json!({
            "commandId":"nested-turn", "sessionId":session, "request":{
                "type":"startTurn", "threadId":thread, "expectedSequence":1, "toolMode":"codeModeOnly", "approvalMode":"bypassPermissions",
                "input":[{"type":"text", "text":"Write note using Code Mode"}]
            }
        }),
    ).await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let snapshot = server.threads().read_thread(&thread).await.unwrap();
        if snapshot.turns.last().is_some_and(|turn| {
            matches!(
                turn.status,
                ash_protocol::TurnStatus::Completed
                    | ash_protocol::TurnStatus::Failed
                    | ash_protocol::TurnStatus::Interrupted
            )
        }) {
            assert_eq!(
                snapshot.turns.last().unwrap().status,
                ash_protocol::TurnStatus::Completed,
                "{snapshot:?}"
            );
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "nested write did not finish"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let runtime = server.git_turn_changes.as_ref().unwrap();
    let binding = runtime.binding(&thread).unwrap();
    assert_eq!(
        std::fs::read_to_string(binding.dir().join("note")).unwrap(),
        "nested edit\n",
        "{:?}",
        server.threads().read_thread(&thread).await.unwrap().items
    );
    // Listing an open change set requests another Git refresh on the same
    // ledger that is sealing the turn. Observe committed records without adding work.
    let notifications = server.connection_notifications(&connection);
    let records = tokio::time::timeout(std::time::Duration::from_secs(30), async {
        loop {
            let records = runtime.store.list_for_thread(&thread).await.unwrap();
            if records
                .iter()
                .any(|record| record.capture_state != git_turn_changes::CaptureState::Open)
            {
                break records;
            }
            assert!(
                notifications.wait().await,
                "connection closed before sealing"
            );
            notifications.drain_values();
        }
    })
    .await
    .expect("nested changes were not sealed");
    assert_eq!(
        records[0].capture_state,
        git_turn_changes::CaptureState::Sealed,
        "{records:?}"
    );
    let records = runtime
        .list(&ash_protocol::SessionId::new(session).unwrap(), &thread)
        .await
        .unwrap();
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert!(!record.attribution_incomplete, "{record:?}");
    let preview = call(
        &server,
        &mut connection,
        "turnChanges/prepareCommit",
        serde_json::json!({
            "commandId":"nested-preview", "sessionId":session, "threadId":thread,
            "selections":[{"changeSetId":record.change_set_id, "expectedRevision":record.revision, "paths":["note"]}],
            "message":"Preserve nested tool ownership"
        }),
    ).await;
    assert_eq!(preview["files"].as_array().unwrap().len(), 1);
    call(
        &server,
        &mut connection,
        "turnChanges/commit",
        serde_json::json!({
            "commandId":"nested-commit", "sessionId":session, "threadId":thread, "commitId":preview["commitId"]
        }),
    ).await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let commit = runtime
            .store
            .load_commit(preview["commitId"].as_str().unwrap())
            .await
            .unwrap();
        match commit.state {
            git_turn_changes::TurnCommitState::Committed { .. } => break,
            git_turn_changes::TurnCommitState::Queued
            | git_turn_changes::TurnCommitState::Publishing => {}
            state => panic!("selection failed: {state:?}"),
        }
        assert!(
            std::time::Instant::now() < deadline,
            "selection did not publish"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let committed = std::process::Command::new("git")
        .current_dir(source.path())
        .args(["show", "HEAD:note"])
        .output()
        .unwrap();
    assert!(committed.status.success());
    assert_eq!(
        String::from_utf8(committed.stdout).unwrap(),
        "nested edit\n"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_and_directory_history_restore_files_and_keep_the_same_thread_after_restart() {
    for git in [true, false] {
        let profile = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        std::fs::write(source.path().join("note"), "initial\n").unwrap();
        if git {
            for arguments in [
                vec!["init", "--quiet", "--initial-branch=main"],
                vec!["config", "core.autocrlf", "false"],
                vec!["add", "."],
                vec!["commit", "--quiet", "-m", "baseline"],
            ] {
                let output = std::process::Command::new("git")
                    .current_dir(source.path())
                    .args([
                        "-c",
                        "user.name=History test",
                        "-c",
                        "user.email=history@example.test",
                    ])
                    .args(arguments)
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
        if git {
            // Existing source edits belong to the initial directory baseline, never this chat.
            std::fs::write(source.path().join("preexisting"), "source work\n").unwrap();
        }
        let options = || {
            AppServerOptions::new(profile.path())
                .with_codex_home(profile.path().join("codex"))
                .without_built_in_skills()
                .with_dir_root(source.path())
        };
        let server = crate::test_shell::install(
            open_app_server(options(), crate::TEST_ADAPTERS)
                .await
                .unwrap(),
        );
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        call(
            &server,
            &mut connection,
            "execPolicy/rule/upsert",
            serde_json::json!({"commandId":"shell-policy","expectedRevision":0,"rule":{"id":"shell-policy","selector":{"type":"source","source":"built_in_tool","sourceId":"shell-command"},"effect":{"type":"allowUnsandboxed"},"justification":"test owns this temporary directory"}}),
        ).await;
        let session = call(
            &server,
            &mut connection,
            "session/create",
            serde_json::json!({"commandId":"session","title":"History","access":"workspace", "executionTarget":{"type":"local","root":source.path()}}),
        ).await;
        let session_id = session["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_string();
        let thread_id = session["session"]["threads"][0]["threadId"]
            .as_str()
            .unwrap()
            .to_string();
        let read = call(
            &server,
            &mut connection,
            "session/thread/read",
            serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
        )
        .await;
        let directory = PathBuf::from(read["directory"]["root"].as_str().unwrap());
        if git {
            assert_eq!(
                std::fs::read_to_string(directory.join("preexisting")).unwrap(),
                "source work\n"
            );
        }
        call(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":"write","sessionId":session_id,"request":{"type":"startShellTurn","threadId":thread_id,"expectedSequence":read["thread"]["sequence"],"approvalMode":"bypassPermissions","command":if cfg!(windows) { "echo changed>note" } else { "printf 'changed\\n' > note" },"workingDirectory":"."}}),
        ).await;
        // Checkpoint availability precedes command execution. Read changes only after
        // the command and its immutable Git capture have both completed.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            let snapshot = server
                .threads()
                .read_thread(&ash_protocol::ThreadId::new(&thread_id).unwrap())
                .await
                .unwrap();
            let completed = snapshot
                .turns
                .last()
                .is_some_and(|turn| turn.status == ash_protocol::TurnStatus::Completed);
            let sealed = !git
                || call(
                    &server,
                    &mut connection,
                    "turnChanges/list",
                    serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
                )
                .await["changeSets"][0]["captureState"]
                    == "sealed";
            if completed
                && sealed
                && history(&server, &mut connection, &session_id, &thread_id).await["canUndo"]
                    == true
            {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "request did not complete its history capture: {snapshot:?}"
            );
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let points = call(
            &server,
            &mut connection,
            "session/thread/checkpoints",
            serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
        )
        .await;
        assert_eq!(points["checkpoints"].as_array().unwrap().len(), 2);
        assert!(
            points["checkpoints"]
                .as_array()
                .unwrap()
                .iter()
                .all(|point| point["workspace"]["type"] == if git { "git" } else { "directory" })
        );
        let original_summary =
            conversation_changes(&server, &mut connection, &session_id, &thread_id).await;
        if git {
            assert_eq!(original_summary["worktreePath"], read["directory"]["root"]);
            assert_ne!(directory, dunce::canonicalize(source.path()).unwrap());
            let runtime = server.git_turn_changes.as_ref().unwrap();
            let owner = ash_protocol::SessionId::new(&session_id).unwrap();
            let thread = ash_protocol::ThreadId::new(&thread_id).unwrap();
            {
                let (summary, _) = runtime
                    .checkpoint_summary(&owner, &thread, None)
                    .await
                    .unwrap();
                let (file_summary, _) = runtime
                    .checkpoint_summary(&owner, &thread, Some(&summary.revision))
                    .await
                    .unwrap();
                assert!(std::sync::Arc::ptr_eq(&summary, &file_summary));
            };
        } else {
            assert!(original_summary.get("worktreePath").is_none());
        }
        assert_eq!(
            original_summary["statistics"]["files"],
            if git { 1 } else { 0 }
        );
        assert!(
            rpc(
                &server,
                &mut connection,
                "turnChanges/summary",
                serde_json::json!({"sessionId":"wrong-owner","threadId":thread_id})
            )
            .await
            .get("error")
            .is_some()
        );
        let file_params = serde_json::json!({"sessionId":session_id,"threadId":thread_id,"revision":original_summary["revision"],"repositoryId":original_summary["repositories"][0]["repositoryId"],"path":"note"});
        if git {
            let file = call(
                &server,
                &mut connection,
                "turnChanges/summaryFile",
                file_params.clone(),
            )
            .await;
            assert_eq!(file["before"], "initial\n");
            assert_eq!(file["after"].as_str().unwrap().trim(), "changed");
            let mut outside = file_params.clone();
            outside["path"] = serde_json::json!("../note");
            assert!(
                rpc(&server, &mut connection, "turnChanges/summaryFile", outside)
                    .await
                    .get("error")
                    .is_some()
            );
        }
        move_history(
            &server,
            &mut connection,
            &session_id,
            &thread_id,
            "undo",
            "undo",
        )
        .await;
        let undone_summary =
            conversation_changes(&server, &mut connection, &session_id, &thread_id).await;
        assert_eq!(
            undone_summary["statistics"],
            serde_json::json!({"files":0,"additions":0,"deletions":0})
        );
        assert_ne!(undone_summary["revision"], original_summary["revision"]);
        if git {
            assert!(
                rpc(
                    &server,
                    &mut connection,
                    "turnChanges/summaryFile",
                    file_params
                )
                .await
                .get("error")
                .is_some()
            );
        }
        assert_eq!(
            std::fs::read_to_string(directory.join("note"))
                .unwrap()
                .trim(),
            "initial"
        );
        let read = call(
            &server,
            &mut connection,
            "session/thread/read",
            serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
        )
        .await;
        assert!(read["thread"]["turns"].as_array().unwrap().is_empty());
        let changes = call(
            &server,
            &mut connection,
            "turnChanges/list",
            serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
        )
        .await;
        assert!(changes["changeSets"].as_array().unwrap().is_empty());
        server.close_connection(connection).await;
        drop(server);
        let server = crate::test_shell::install(
            open_app_server(options(), crate::TEST_ADAPTERS)
                .await
                .unwrap(),
        );
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        assert_eq!(
            history(&server, &mut connection, &session_id, &thread_id).await["canRedo"],
            true
        );
        move_history(
            &server,
            &mut connection,
            &session_id,
            &thread_id,
            "redo",
            "redo",
        )
        .await;
        assert_eq!(
            std::fs::read_to_string(directory.join("note"))
                .unwrap()
                .trim(),
            "changed"
        );
        let changed_content = std::fs::read(directory.join("note")).unwrap();
        let redone_summary =
            conversation_changes(&server, &mut connection, &session_id, &thread_id).await;
        assert_eq!(redone_summary["statistics"], original_summary["statistics"]);
        assert_ne!(redone_summary["revision"], original_summary["revision"]);
        let runtime = server.git_turn_changes.as_ref().unwrap();
        let thread = ThreadId::new(thread_id.clone()).unwrap();
        let state = history(&server, &mut connection, &session_id, &thread_id).await;
        let backup = if git {
            // A fully applied file transaction with no journal event.
            std::fs::write(directory.join("note"), "initial\n").unwrap();
            None
        } else {
            // A process can stop between removing the original and installing the target.
            let staging = directory
                .parent()
                .unwrap()
                .join(".history-files-interrupted");
            let backup = staging.join("previous");
            std::fs::create_dir_all(&backup).unwrap();
            std::fs::rename(directory.join("note"), backup.join("note")).unwrap();
            Some(backup)
        };
        let intent = RestoreIntent {
            version: 2,
            thread_id: thread.clone(),
            command_id: CommandId::new("interrupted").unwrap(),
            expected_sequence: state["sequence"].as_u64().unwrap(),
            previous: serde_json::from_value(points["checkpoints"][1]["workspace"].clone())
                .unwrap(),
            target: serde_json::from_value(points["checkpoints"][0]["workspace"].clone()).unwrap(),
            directory_backup: backup,
        };
        let intent_path = runtime.history_intent_path(&thread);
        std::fs::create_dir_all(&runtime.history_restorations).unwrap();
        std::fs::write(&intent_path, serde_json::to_vec(&intent).unwrap()).unwrap();
        runtime.recover_history_restorations().await.unwrap();
        assert_eq!(
            std::fs::read_to_string(directory.join("note"))
                .unwrap()
                .trim(),
            "changed"
        );
        assert!(!intent_path.exists());
        assert_eq!(
            history(&server, &mut connection, &session_id, &thread_id).await["sequence"],
            state["sequence"]
        );
        std::fs::write(directory.join("note"), "offline user edit").unwrap();
        std::fs::write(
            &intent_path,
            serde_json::to_vec(&RestoreIntent {
                directory_backup: None,
                ..intent
            })
            .unwrap(),
        )
        .unwrap();
        runtime.recover_history_restorations().await.unwrap();
        let blocked = rpc(
            &server,
            &mut connection,
            "session/thread/history",
            serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
        )
        .await;
        assert_eq!(blocked["error"]["data"]["kind"], "ThreadHistoryConflict");
        let rejected_request = rpc(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":"pending-files","sessionId":session_id,"request":{"type":"startShellTurn","threadId":thread_id,"expectedSequence":state["sequence"],"approvalMode":"bypassPermissions","command":"echo forbidden>note","workingDirectory":"."}}),
        ).await;
        assert_eq!(
            rejected_request["error"]["data"]["kind"],
            "ThreadHistoryConflict"
        );
        assert_eq!(
            std::fs::read_to_string(directory.join("note")).unwrap(),
            "offline user edit"
        );
        assert!(intent_path.exists());
        // A journaled operation only needs its leftover marker removed; later edits remain valid.
        let committed = RestoreIntent {
            version: 2,
            thread_id: thread,
            command_id: CommandId::new("redo").unwrap(),
            expected_sequence: state["sequence"].as_u64().unwrap() - 1,
            previous: serde_json::from_value(points["checkpoints"][0]["workspace"].clone())
                .unwrap(),
            target: serde_json::from_value(points["checkpoints"][1]["workspace"].clone()).unwrap(),
            directory_backup: None,
        };
        std::fs::write(&intent_path, serde_json::to_vec(&committed).unwrap()).unwrap();
        runtime.recover_history_restorations().await.unwrap();
        assert!(!intent_path.exists());
        assert_eq!(
            std::fs::read_to_string(directory.join("note")).unwrap(),
            "offline user edit"
        );
        std::fs::write(directory.join("note"), "user edit").unwrap();
        let state = history(&server, &mut connection, &session_id, &thread_id).await;
        let rejected = rpc(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":"conflict","sessionId":session_id,"request":{"type":"moveThreadHistory","threadId":thread_id,"expectedSequence":state["sequence"],"direction":"undo"}}),
        ).await;
        assert_eq!(
            rejected["error"]["data"]["kind"], "ThreadHistoryConflict",
            "{rejected}"
        );
        assert_eq!(
            std::fs::read_to_string(directory.join("note")).unwrap(),
            "user edit"
        );
        assert_eq!(
            history(&server, &mut connection, &session_id, &thread_id).await["sequence"],
            state["sequence"]
        );
        // Branching just the conversation must leave even unrecorded edits in place.
        let branch = call(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":"branch-before","sessionId":session_id,"request":{
                "type":"restoreMessage","threadId":thread_id,"itemId":points["checkpoints"][0]["itemId"],
                "boundary":"before","historyOnly":true,"title":"Branch"
            }}),
        ).await;
        let branch_read = call(
            &server,
            &mut connection,
            "session/thread/read",
            serde_json::json!({"sessionId":session_id,"threadId":branch["value"]["threadId"]}),
        )
        .await;
        assert_eq!(
            branch_read["directory"]["root"],
            serde_json::json!(directory)
        );
        assert_eq!(
            std::fs::read_to_string(directory.join("note")).unwrap(),
            "user edit"
        );
        if !git {
            // The immutable directory evidence outlives the original checkout.
            let runtime_lifetime = Arc::downgrade(runtime);
            server.close_connection(connection).await;
            drop(server);
            assert!(runtime_lifetime.upgrade().is_none());
            assert!(directory.starts_with(dunce::canonicalize(profile.path()).unwrap()));
            std::fs::remove_dir_all(directory.parent().unwrap()).unwrap();
            let server = crate::test_shell::install(
                open_app_server(options(), crate::TEST_ADAPTERS)
                    .await
                    .unwrap(),
            );
            let mut connection = server.connection();
            initialize(&server, &mut connection).await;
            let restored = call(
                &server,
                &mut connection,
                "session/request",
                serde_json::json!({"commandId":"restore","sessionId":session_id,"request":{"type":"restoreMessage","threadId":thread_id,"itemId":points["checkpoints"][0]["itemId"],"boundary":"before","title":"Restored"}}),
            ).await;
            let read = call(
                &server,
                &mut connection,
                "session/thread/read",
                serde_json::json!({"sessionId":session_id,"threadId":restored["value"]["threadId"]}),
            ).await;
            let restored_directory = PathBuf::from(read["directory"]["root"].as_str().unwrap());
            assert_ne!(directory, restored_directory);
            assert_eq!(
                std::fs::read_to_string(restored_directory.join("note")).unwrap(),
                "initial\n"
            );
            server.close_connection(connection).await;
        } else {
            // Continue from an earlier checkpoint. The old future must not contribute, and
            // a subsequent reversal must net to zero instead of summing both new Turns.
            std::fs::write(directory.join("note"), &changed_content).unwrap();
            move_history(
                &server,
                &mut connection,
                &session_id,
                &thread_id,
                "branch-undo",
                "undo",
            )
            .await;
            for (command_id, command, expected_files) in [
                (
                    "continue",
                    if cfg!(windows) {
                        "echo continued>note && echo branch>branch.txt"
                    } else {
                        "printf 'continued\\n' > note; printf 'branch\\n' > branch.txt"
                    },
                    2,
                ),
                (
                    "reverse",
                    if cfg!(windows) {
                        "git restore -- note && del branch.txt"
                    } else {
                        "printf 'initial\\n' > note; rm branch.txt"
                    },
                    0,
                ),
            ] {
                let state = history(&server, &mut connection, &session_id, &thread_id).await;
                call(
                    &server,
                    &mut connection,
                    "session/request",
                    serde_json::json!({"commandId":command_id,"sessionId":session_id,"request":{"type":"startShellTurn","threadId":thread_id,"expectedSequence":state["sequence"],"approvalMode":"bypassPermissions","command":command,"workingDirectory":"."}}),
                ).await;
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
                loop {
                    let read = call(
                        &server,
                        &mut connection,
                        "session/thread/read",
                        serde_json::json!({"sessionId":session_id,"threadId":thread_id}),
                    )
                    .await;
                    if read["thread"]["turns"]
                        .as_array()
                        .unwrap()
                        .last()
                        .is_some_and(|turn| turn["status"] == "completed")
                    {
                        break;
                    }
                    assert!(std::time::Instant::now() < deadline);
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                let summary =
                    conversation_changes(&server, &mut connection, &session_id, &thread_id).await;
                assert_eq!(summary["statistics"]["files"], expected_files, "{summary}");
                assert_eq!(
                    history(&server, &mut connection, &session_id, &thread_id).await["canRedo"],
                    false
                );
                if expected_files > 0 {
                    let file = call(
                        &server,
                        &mut connection,
                        "turnChanges/summaryFile",
                        serde_json::json!({"sessionId":session_id,"threadId":thread_id,"revision":summary["revision"],"repositoryId":summary["repositories"][0]["repositoryId"],"path":"note"}),
                    ).await;
                    assert_eq!(file["before"], "initial\n");
                    assert_eq!(file["after"].as_str().unwrap().trim(), "continued");
                }
            }
            let runtime = server.git_turn_changes.as_ref().unwrap();
            let typed_thread_id = ash_protocol::ThreadId::new(&thread_id).unwrap();
            runtime.dirs.file_access.bind_thread_dir(
                typed_thread_id.clone(),
                ash_file_access::Dir::open_local(source.path()).unwrap(),
            );
            assert!(
                conversation_changes(&server, &mut connection, &session_id, &thread_id)
                    .await
                    .get("worktreePath")
                    .is_none()
            );
            runtime.dirs.file_access.unbind_thread_dir(&typed_thread_id);
            assert!(
                conversation_changes(&server, &mut connection, &session_id, &thread_id)
                    .await
                    .get("worktreePath")
                    .is_none()
            );
            server.close_connection(connection).await;
        }
        assert_eq!(
            std::fs::read_to_string(source.path().join("note")).unwrap(),
            "initial\n"
        );
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn startup_resumes_published_turn_checkout_and_index_from_the_production_store() {
    published_turn_checkout_resumes(true).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retry_resumes_the_original_published_turn_checkout() {
    published_turn_checkout_resumes(false).await;
}

#[cfg(unix)]
async fn published_turn_checkout_resumes(restart: bool) {
    use git_turn_changes::TurnChangeStore;
    use git_turn_changes::TurnCommitStore;
    use std::os::unix::fs::PermissionsExt;
    let profile = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(source.path())
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "commit.gpgsign=false",
            ])
            .args(arguments)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "Recovery test"]);
    git(&["config", "user.email", "recovery@example.invalid"]);
    git(&["config", "core.autocrlf", "false"]);
    std::fs::write(source.path().join("note"), "base\n").unwrap();
    std::fs::write(source.path().join("local"), "base local\n").unwrap();
    git(&["add", "."]);
    git(&["commit", "--quiet", "-m", "base"]);
    let options = || {
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_dir_root(source.path())
    };
    let server = crate::test_shell::install(
        open_app_server(options(), crate::TEST_ADAPTERS)
            .await
            .unwrap(),
    );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({
            "commandId":"recovery-session", "title":"Recovery", "access":"workspace",
            "executionTarget":{"type":"local","root":source.path()}
        }),
    )
    .await;
    let session =
        ash_protocol::SessionId::new(created["session"]["sessionId"].as_str().unwrap()).unwrap();
    let thread = ash_protocol::ThreadId::new(
        created["session"]["threads"][0]["threadId"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let read = call(
        &server,
        &mut connection,
        "session/thread/read",
        serde_json::json!({"sessionId":session,"threadId":thread}),
    )
    .await;
    call(
        &server,
        &mut connection,
        "execPolicy/rule/upsert",
        serde_json::json!({"commandId":"recovery-shell-policy","expectedRevision":0,"rule":{"id":"recovery-shell-policy","selector":{"type":"source","source":"built_in_tool","sourceId":"shell-command"},"effect":{"type":"allowUnsandboxed"},"justification":"test owns this temporary directory"}}),
    ).await;
    call(
        &server,
        &mut connection,
        "session/request",
        serde_json::json!({
            "sessionId":session,"commandId":"recovery-turn","request":{
                "type":"startShellTurn","threadId":thread,"expectedSequence":read["thread"]["sequence"],
                "approvalMode":"bypassPermissions","command":"printf 'sealed turn\\n' > note","workingDirectory":"."
            }
        }),
    ).await;
    let runtime = server.git_turn_changes.as_ref().unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    let capture = loop {
        let records = runtime.list(&session, &thread).await.unwrap();
        if let Some(capture) = records
            .into_iter()
            .find(|capture| capture.capture_state == git_turn_changes::CaptureState::Sealed)
        {
            break capture;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "Turn capture was not sealed"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    };
    let client = ash_git::GitClient::system();
    let (capture_id, object_id, journal) = async {
        let target = client.open_repository(source.path()).await.unwrap();
        let preview = git_turn_changes::prepare_selection(
            &client,
            &target,
            "startup-commit".into(),
            &session,
            &thread,
            &[capture.clone()],
            &[git_turn_changes::TurnCommitSelection {
                change_set_id: capture.change_set_id.clone(),
                expected_revision: capture.revision,
                paths: vec!["note".into()],
            }],
            "Recover the same Turn".into(),
        )
        .await
        .unwrap();
        let git_turn_changes::TurnPublication::Prepared { commit } = &preview.publication else {
            panic!("prepared commit")
        };
        let object_id = commit.object_id().to_owned();
        runtime
            .store
            .save_preview(&preview, "startup-preview", "preview", "{}")
            .await
            .unwrap();
        runtime
            .store
            .queue_publication("startup-commit", "startup-queue", "queue", "{}")
            .await
            .unwrap();
        std::fs::write(source.path().join("local"), "staged local\n").unwrap();
        git(&["add", "local"]);
        std::fs::write(source.path().join("local"), "unstaged local\n").unwrap();
        let executable = profile.path().join("git-failure");
        let quote = |path: &std::path::Path| {
            format!("'{}'", path.display().to_string().replace('\'', "'\\''"))
        };
        std::fs::write(
            &executable,
            format!(
                r#"#!/bin/sh
set -eu
real_git={}
case " $* " in
  *" read-tree -m -u "*) "$real_git" "$@"; exit 73 ;;
esac
exec "$real_git" "$@"
"#,
                quote(&client.executable().unwrap())
            ),
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let failing =
            ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
                .unwrap();
        git_turn_changes::publish_selection(
            runtime.store.as_ref(),
            &failing,
            &target,
            "startup-commit",
        )
        .await
        .unwrap();
        assert_eq!(
            runtime
                .store
                .load_commit("startup-commit")
                .await
                .unwrap()
                .state,
            git_turn_changes::TurnCommitState::Recovering {
                paths: vec!["note".into()],
                error: None
            }
        );
        assert_eq!(git(&["rev-parse", "HEAD"]), object_id);
        assert_eq!(git(&["show", ":note"]), "base");
        let journal = target
            .common_dir()
            .join("ash/commit-transactions/startup-commit.json");
        assert!(journal.exists());
        (capture.change_set_id, object_id, journal)
    }
    .await;
    let server = if restart {
        drop(connection);
        drop(server);
        // Product startup discovers and completes the journal.
        open_app_server(options(), crate::TEST_ADAPTERS)
            .await
            .unwrap()
    } else {
        let response = call(
            &server,
            &mut connection,
            "turnChanges/commit",
            serde_json::json!({
                "sessionId":session,"threadId":thread,"commandId":"retry-checkout","commitId":"startup-commit"
            }),
        ).await;
        assert_eq!(response["changeSets"][0]["commitState"], "recovering");
        assert_eq!(response["changeSets"][0]["commitId"], "startup-commit");
        assert_eq!(
            response["changeSets"][0]["conflictPaths"],
            serde_json::json!(["note"])
        );
        server
    };
    let runtime = server.git_turn_changes.as_ref().unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let state = runtime
            .store
            .load_commit("startup-commit")
            .await
            .unwrap()
            .state;
        if state
            == (git_turn_changes::TurnCommitState::Committed {
                object_id: object_id.clone(),
            })
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "did not recover checkout: {state:?}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(git(&["rev-parse", "HEAD"]), object_id);
    assert_eq!(git(&["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(git(&["show", ":note"]), "sealed turn");
    assert_eq!(git(&["show", ":local"]), "staged local");
    assert_eq!(
        std::fs::read_to_string(source.path().join("local")).unwrap(),
        "unstaged local\n"
    );
    assert!(matches!(
        runtime.store.load(&capture_id).await.unwrap().commit_state,
        git_turn_changes::CommitState::Committed { .. }
    ));
    // The receipt is stored immediately before acknowledgement; wait for the worker to finish it.
    while journal.exists() {
        assert!(
            std::time::Instant::now() < deadline,
            "recovery left its transaction journal"
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(git(&["for-each-ref", "refs/ash/commit-transactions"]).is_empty());
}
