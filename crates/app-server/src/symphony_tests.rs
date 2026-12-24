use super::call;
use super::server;
use ash_async_utils::CancellationSource;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyTaskStatus;
use ash_symphony::Store;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_issue_settings_are_shared_and_validate_changes_before_project_creation() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(
        Store::open(
            ash_state::StateRuntime::open(profile.path())
                .unwrap()
                .database_path(),
        )
        .unwrap(),
    );

    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(store);
    let mut first = server.product_host_connection();
    let mut second = server.product_host_connection();
    let mut limited = server.connection();
    for connection in [&mut first, &mut second, &mut limited] {
        super::initialize_directory_test_connection(&server, connection).await;
    }
    let update = |id, field, value| {
        json!({
            "jsonrpc":"2.0", "id":id, "method":"symphony/issueSettings/update",
            "params":{"commandId":format!("update-{id}"), "change":{"type":field,"value":value}}
        })
    };
    assert!(
        call(&server, &mut limited, update(2, "autoSync", json!(false)))
            .await
            .get("error")
            .is_some()
    );
    assert!(
        call(&server, &mut first, update(3, "teamId", json!("missing")))
            .await
            .get("error")
            .is_some()
    );
    assert!(
        call(
            &server,
            &mut first,
            update(4, "maxConcurrentAgents", json!(0))
        )
        .await
        .get("error")
        .is_some()
    );
    let interval = call(&server, &mut first, update(5, "intervalMinutes", json!(15))).await;
    assert!(interval.get("error").is_none(), "{interval}");
    let paused = call(
        &server,
        &mut second,
        update(6, "autoDispatch", json!(false)),
    )
    .await;
    assert!(paused.get("error").is_none(), "{paused}");
    let changed = call(
        &server,
        &mut second,
        update(8, "useIssueWorktrees", json!(false)),
    )
    .await;
    assert!(changed.get("error").is_none(), "{changed}");
    let saved = call(
        &server,
        &mut second,
        update(9, "maxReworkRounds", json!(10)),
    )
    .await;
    assert!(saved.get("error").is_none(), "{saved}");
    assert!(
        call(
            &server,
            &mut first,
            update(10, "maxReworkRounds", json!(11))
        )
        .await
        .get("error")
        .is_some()
    );
    let read = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":7,"method":"symphony/read","params":{}}),
    )
    .await;
    let settings = &read["result"]["issueSettings"];
    assert_eq!(settings["autoSync"], true);
    assert_eq!(settings["autoFetchLabels"], true);
    assert_eq!(settings["intervalMinutes"], 15);
    assert_eq!(settings["autoDispatch"], false);
    assert_eq!(settings["maxConcurrentAgents"], 3);
    assert_eq!(settings["maxReworkRounds"], 10);
    assert_eq!(settings["useIssueWorktrees"], false);
    assert_eq!(settings["teamId"], "team:builtin:software-development");
    assert_eq!(read["result"]["workflows"], json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_pull_accepts_one_source_and_shares_the_builtin_tracker() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open(&root.path().join("state.db")).unwrap());
    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(Arc::clone(&store));
    let mut first = server.connection();
    let mut second = server.connection();
    super::initialize_directory_test_connection(&server, &mut first).await;
    super::initialize_directory_test_connection(&server, &mut second).await;
    let pulled = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":2,"method":"symphony/pull","params":{"directory":root.path(),"repository":"owner/repo","requiredLabels":["enhancement"]}}),
    ).await;
    assert!(pulled.get("error").is_none(), "{pulled}");
    let read = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":2,"method":"symphony/read","params":{}}),
    )
    .await;
    let source = &read["result"]["workflows"][0];
    assert_eq!(source["repository"], "owner/repo");
    assert_eq!(source["tracker"], "github");
    assert_eq!(source["requiredLabels"], json!(["enhancement"]));
    let again = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":3,"method":"symphony/pull","params":{"workflowId":source["id"]}}),
    ).await;
    assert!(again.get("error").is_none(), "{again}");
    let ambiguous = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":3,"method":"symphony/pull","params":{"workflowId":source["id"],"directory":root.path(),"repository":"owner/repo","requiredLabels":["enhancement"]}}),
    ).await;
    assert!(ambiguous.get("error").is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_rpc_is_profile_shared_and_retry_uses_one_conversation_and_turn() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("WORKFLOW.md"), "External instructions").unwrap();
    let store = Arc::new(Store::open(&root.path().join("state.db")).unwrap());
    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(Arc::clone(&store));
    let mut first = server.connection();
    let mut second = server.connection();
    super::initialize_directory_test_connection(&server, &mut first).await;
    super::initialize_directory_test_connection(&server, &mut second).await;
    let external = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":2,"method":"symphony/submit","params":{"commandId":"external","workflowId":"external","title":"Hello","prompt":"Say hello"}}),
    ).await;
    assert!(external.get("error").is_some());
    let submitted = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":3,"method":"symphony/submit","params":{"commandId":"submit","directory":root.path(),"title":"Hello","prompt":"Say hello","priority":0,"labels":["release, blockers"]}}),
    ).await;
    assert!(submitted.get("error").is_none(), "{submitted}");
    assert_eq!(submitted["result"]["priority"], 0);
    assert_eq!(submitted["result"]["labels"], json!(["release, blockers"]));
    let created = submitted["result"]["createdAtMs"].as_u64().unwrap();
    assert!(created > 0);
    assert_eq!(submitted["result"]["statusChangedAtMs"], created);
    assert_eq!(submitted["result"]["updatedAtMs"], created);
    assert!(submitted["result"].get("completedAtMs").is_none());
    let read = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":2,"method":"symphony/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["conversations"][0], submitted["result"]);
    let updated = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":10,"method":"config/update","params":{"commandId":"symphony-defaults","expectedRevision":0,"execution":{"approvalMode":"auto","commandFileAccess":"readOnly","commandNetworkAccess":"denied"}}}),
    ).await;
    assert_eq!(updated["result"]["revision"], 1);
    let job = store.reserve(ash_symphony::now()).unwrap().remove(0);
    let token = CancellationSource::new().token();
    let first = server.advance_symphony(&job, &token).await.unwrap();
    let retry = server.advance_symphony(&job, &token).await.unwrap();
    assert_eq!(first.thread_id, retry.thread_id);
    assert_eq!(first.turn_id, retry.turn_id);
    assert!(first.turn_id.is_some());
    let snapshot = server
        .threads()
        .read_thread(first.thread_id.as_ref().unwrap())
        .await
        .unwrap();
    assert_eq!(
        snapshot.turns.last().unwrap().approval_mode,
        ash_protocol::ApprovalMode::Auto
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut observed = retry;
    while observed.status != SymphonyTaskStatus::Completed && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
        observed = server.advance_symphony(&job, &token).await.unwrap();
    }
    assert_eq!(
        observed.status,
        SymphonyTaskStatus::Completed,
        "{observed:?}"
    );
    let thread_id = observed.thread_id.clone();
    store.observe(&job, observed, ash_symphony::now()).unwrap();
    let messages = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":3,"method":"symphony/messages","params":{"id":job.id}}),
    )
    .await;
    assert_eq!(messages["result"]["conversation"]["status"], "completed");
    assert!(
        messages["result"]["conversation"]
            .get("completedAtMs")
            .is_none()
    );
    assert_eq!(messages["result"]["messages"][0]["role"], "user");
    let prompt = messages["result"]["messages"][0]["text"].as_str().unwrap();
    assert!(prompt.contains("Say hello"));
    assert!(!prompt.contains("External instructions"));
    let board = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":11,"method":"symphony/read","params":{}}),
    )
    .await;
    assert_eq!(
        board["result"]["conversations"][0],
        messages["result"]["conversation"]
    );
    let previous_duration = messages["result"]["conversation"]["durationMs"]
        .as_u64()
        .unwrap();
    store
        .control("accept", &job.id, SymphonyControl::Complete)
        .unwrap();
    let accepted = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":12,"method":"symphony/read","params":{}}),
    )
    .await;
    let done = &accepted["result"]["conversations"][0];
    assert_eq!(done["stage"], "done");
    assert_eq!(done["completedAtMs"], done["statusChangedAtMs"]);
    assert!(done["completedAtMs"].as_u64().unwrap() >= created);
    store
        .control("resume", &job.id, SymphonyControl::Run)
        .unwrap();
    let resumed = store.reserve(ash_symphony::now()).unwrap().remove(0);
    let observed = server.advance_symphony(&resumed, &token).await.unwrap();
    assert_eq!(observed.thread_id, thread_id);
    assert_ne!(observed.turn_id, first.turn_id);
    store
        .observe(&resumed, observed, ash_symphony::now())
        .unwrap();
    let read = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":4,"method":"symphony/read","params":{}}),
    )
    .await;
    assert!(
        read["result"]["conversations"][0]
            .get("completedAtMs")
            .is_none()
    );
    assert!(
        read["result"]["conversations"][0]["durationMs"]
            .as_u64()
            .unwrap()
            >= previous_duration
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn paused_reservation_never_starts_a_thread() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open(&root.path().join("state.db")).unwrap());
    let id = store
        .submit(
            "submit",
            None,
            root.path(),
            ash_protocol::SymphonyTemplate::Maintenance,
            "Never start",
            "",
            ash_protocol::SymphonySubmitMode::Queue,
        )
        .unwrap();
    let original = store.reserve(0).unwrap().remove(0);
    store.control("pause", &id, SymphonyControl::Pause).unwrap();
    let server = server().await.with_symphony_store(Arc::clone(&store));
    let observed = server
        .advance_symphony(&original, &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(observed.status, SymphonyTaskStatus::Paused);
    assert!(observed.thread_id.is_none());
    store.observe(&original, observed, 0).unwrap();
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Paused);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_binds_the_project_or_distinct_worktrees_on_first_dispatch() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    super::run_git(root.path(), &["init", "-q"]);
    super::run_git(
        root.path(),
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "--no-gpg-sign",
            "-m",
            "initial",
        ],
    );
    let store = Arc::new(
        Store::open(
            ash_state::StateRuntime::open(profile.path())
                .unwrap()
                .database_path(),
        )
        .unwrap(),
    );
    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(Arc::clone(&store));
    let manager =
        worktree::WorktreeManager::new(worktree::WorktreeSettings::defaults(profile.path()));

    let token = CancellationSource::new().token();
    let dispatch = async |command: &str| {
        let id = store
            .submit(
                command,
                None,
                root.path(),
                ash_protocol::SymphonyTemplate::Maintenance,
                command,
                "Check",
                ash_protocol::SymphonySubmitMode::Queue,
            )
            .unwrap();
        let job = store
            .reserve(ash_symphony::now())
            .unwrap()
            .into_iter()
            .find(|job| job.id == id)
            .unwrap();
        let observation = server.advance_symphony(&job, &token).await.unwrap();
        assert!(observation.turn_id.is_some(), "{observation:?}");
        let owner = worktree::ManagedDirOwner::Thread {
            thread_id: observation.thread_id.unwrap().to_string(),
        };
        let binding = manager.recover_owner(&owner).await.unwrap();
        (job, binding)
    };
    let (_, first) = dispatch("first").await;
    let (_, second) = dispatch("second").await;
    assert_eq!(first.kind(), worktree::ManagedDirKind::Git);
    assert_eq!(second.kind(), worktree::ManagedDirKind::Git);
    assert_ne!(first.dir(), second.dir());
    std::fs::write(first.dir().join("edit"), "isolated").unwrap();
    assert!(!second.dir().join("edit").exists());
    assert!(!root.path().join("edit").exists());

    store
        .update_issue_settings(
            "off",
            ash_protocol::SymphonyIssueSettingChange::UseIssueWorktrees(false),
        )
        .unwrap();
    let (job, shared) = dispatch("shared").await;
    assert_eq!(shared.kind(), worktree::ManagedDirKind::Source);
    assert_eq!(
        shared.dir(),
        ash_file_access::Dir::open_local(root.path())
            .unwrap()
            .canonical_path()
    );
    store
        .update_issue_settings(
            "on",
            ash_protocol::SymphonyIssueSettingChange::UseIssueWorktrees(true),
        )
        .unwrap();
    let replay = server.advance_symphony(&job, &token).await.unwrap();
    let owner = worktree::ManagedDirOwner::Thread {
        thread_id: replay.thread_id.unwrap().to_string(),
    };
    assert_eq!(manager.recover_owner(&owner).await.unwrap(), shared);
    assert_eq!(manager.list(root.path()).await.unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_dispatch_uses_one_team_run_and_keeps_the_original_members_on_retry() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(
        Store::open(
            ash_state::StateRuntime::open(profile.path())
                .unwrap()
                .database_path(),
        )
        .unwrap(),
    );

    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(Arc::clone(&store));
    let mut connection = server.product_host_connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let mut id = 1;
    let mut request = async |method: &str, params: serde_json::Value| {
        id += 1;
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("error").is_none(), "{method}: {response}");
        response["result"].clone()
    };
    request(
        "team/command",
        json!({
            "commandId":"create-development", "teamId":"dev", "expectedRevision":0,
            "command": {"type":"create","name":"Development","description":"","coordinatorId":"lead","members":[
                {"agentId":"lead","name":"Manager","responsibility":"Coordinate","role":{"type":"default"}},
                {"agentId":"test","name":"Test engineer","responsibility":"Run checks","role":{"type":"default"}}
            ]}
        }),
    ).await;
    request(
        "symphony/project/create",
        json!({
            "commandId":"create-project","projectId":"delivery","name":"Delivery","issueTeamId":"dev"
        }),
    ).await;
    let submitted = request(
        "symphony/submit",
        json!({
            "commandId":"issue","projectId":"delivery","directory":root.path(),"title":"Check export","prompt":"Inspect the exported file."
        }),
    ).await;
    assert_eq!(submitted["projectId"], "delivery");
    let job = store.reserve(ash_symphony::now()).unwrap().remove(0);
    let token = CancellationSource::new().token();
    let first = server.advance_symphony(&job, &token).await.unwrap();
    let thread = server
        .threads()
        .read_thread(first.thread_id.as_ref().unwrap())
        .await
        .unwrap();
    assert_eq!(thread.agent_id.as_str(), "lead");
    let runs = request("team/run/list", json!({"teamId":"dev"})).await;
    let run = &runs["runs"][0];
    assert_eq!(run["sessionId"], thread.session_id.as_str());
    assert_eq!(run["coordinatorThreadId"], thread.thread_id.as_str());
    assert!(thread.items.iter().any(
        |item| matches!(item, ash_protocol::ThreadItem::UserMessage { text, .. }
        if text.contains("Inspect the exported file.") && text.contains("member_id: test")
        && text.contains(run["runId"].as_str().unwrap()))
    ));
    request(
        "team/command",
        json!({
            "commandId":"change-lead","teamId":"dev","expectedRevision":1,
            "command":{"type":"setCoordinator","agentId":"test"}
        }),
    )
    .await;
    let mut replay = server.advance_symphony(&job, &token).await.unwrap();
    assert_eq!(first.turn_id, replay.turn_id);
    assert_eq!(first.thread_id, replay.thread_id);
    let deadline = Instant::now() + Duration::from_secs(5);
    while replay.status != SymphonyTaskStatus::Completed && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
        replay = server.advance_symphony(&job, &token).await.unwrap();
    }
    assert_eq!(replay.status, SymphonyTaskStatus::Completed, "{replay:?}");
    // Simulate a recoverable worker failure after the first Turn finished.
    let now = ash_symphony::now();
    replay.status = SymphonyTaskStatus::Retrying;
    store.observe(&job, replay, now).unwrap();
    let retried = store.reserve(now + 600_000).unwrap().remove(0);
    let retry = server.advance_symphony(&retried, &token).await.unwrap();
    assert_eq!(first.thread_id, retry.thread_id);
    assert!(retry.turn_id.is_some(), "{retry:?}");
    assert_ne!(first.turn_id, retry.turn_id);
    let thread = server
        .threads()
        .read_thread(&thread.thread_id)
        .await
        .unwrap();
    assert_eq!(
        thread
            .items
            .iter()
            .filter(
                |item| matches!(item, ash_protocol::ThreadItem::UserMessage { text, .. }
        if text.contains("team lead, Manager") && text.contains("member_id: test"))
            )
            .count(),
        2
    );
    assert_eq!(
        request("team/run/list", json!({"teamId":"dev"})).await,
        runs
    );
    request(
        "team/command",
        json!({
            "commandId":"archive","teamId":"dev","expectedRevision":2,"command":{"type":"archive"}
        }),
    )
    .await;
    request(
        "symphony/submit",
        json!({
            "commandId":"next","projectId":"delivery","directory":root.path(),"title":"Another issue","prompt":"Inspect again."
        }),
    ).await;
    store
        .observe(
            &retried,
            ash_symphony::Observation {
                status: SymphonyTaskStatus::Completed,
                ..retry
            },
            ash_symphony::now(),
        )
        .unwrap();
    let next = store.reserve(ash_symphony::now()).unwrap().remove(0);
    let blocked = server.advance_symphony(&next, &token).await.unwrap();
    assert_eq!(blocked.status, SymphonyTaskStatus::Retrying);
    assert!(blocked.session_id.is_none());
    assert!(blocked.error.unwrap().contains("archived"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_plans_read_only_and_requires_approval_before_implementation_in_same_thread() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open(&profile.path().join("state.db")).unwrap());
    let server = super::directory_test_server(profile.path(), root.path())
        .await
        .with_symphony_store(Arc::clone(&store));
    let mut connection = server.connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let submitted = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":2,"method":"symphony/submit","params":{
            "commandId":"develop","template":"development","directory":root.path(),"title":"Export","prompt":"Support CSV."
        }}),
    ).await;
    assert!(submitted.get("error").is_none(), "{submitted}");
    let token = CancellationSource::new().token();
    let job = store.reserve(1).unwrap().remove(0);
    let mut observed = server.advance_symphony(&job, &token).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while observed.status != SymphonyTaskStatus::Completed && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
        observed = server.advance_symphony(&job, &token).await.unwrap();
    }
    assert_eq!(
        observed.status,
        SymphonyTaskStatus::Completed,
        "{observed:?}"
    );
    let thread = observed.thread_id.clone().unwrap();
    let plan = observed.turn_id.clone().unwrap();
    assert_eq!(
        server.threads().read_thread(&thread).await.unwrap().turns[0].execution_approach(),
        ash_protocol::TaskExecution::Plan
    );
    store.observe(&job, observed, 2).unwrap();
    assert!(store.reserve(3).unwrap().is_empty());
    let feed = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,"method":"symphony/messages","params":{"id":job.id}}),
    )
    .await;
    assert_eq!(
        feed["result"]["conversation"]["pendingPlanTurnId"],
        plan.as_str()
    );
    let approved = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"symphony/control","params":{
            "commandId":"approve","id":job.id,"control":"run","planTurnId":plan
        }}),
    )
    .await;
    assert!(approved.get("error").is_none(), "{approved}");
    let implementation = store.reserve(4).unwrap().remove(0);
    let second = server
        .advance_symphony(&implementation, &token)
        .await
        .unwrap();
    assert_eq!(second.thread_id.as_ref(), Some(&thread));
    let snapshot = server.threads().read_thread(&thread).await.unwrap();
    assert_eq!(snapshot.turns.len(), 2);
    assert_eq!(
        snapshot.turns[1].execution_approach(),
        ash_protocol::TaskExecution::Agent
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_project_delete_interrupts_an_accepted_turn_before_forgetting_it() {
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let model = Arc::new(super::AppServerSteeringModel::default());
    let store = Arc::new(
        Store::open(
            ash_state::StateRuntime::open(profile.path())
                .unwrap()
                .database_path(),
        )
        .unwrap(),
    );

    let server =
        super::directory_test_server_with_model(profile.path(), root.path(), model.clone())
            .await
            .with_symphony_store(store.clone());
    // Keep the test on a single Core turn with no team or worktree provisioning.
    store
        .update_issue_settings(
            "individual",
            ash_protocol::SymphonyIssueSettingChange::TeamId(None),
        )
        .unwrap();
    store
        .update_issue_settings(
            "direct",
            ash_protocol::SymphonyIssueSettingChange::UseIssueWorktrees(false),
        )
        .unwrap();
    let _release = super::ReleaseSteeringModel(model.clone());
    let mut connection = server.product_host_connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let mut rpc = async |id, method: &str, params| {
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("error").is_none(), "{method}: {response}");
    };
    rpc(
        2,
        "symphony/project/create",
        json!({"commandId":"create","projectId":"first","name":"First"}),
    )
    .await;
    rpc(
        3,
        "symphony/submit",
        json!({"commandId":"run","projectId":"first","directory":root.path(),"title":"Work","prompt":"Wait"}),
    ).await;
    let token = CancellationSource::new().token();
    let job = store.reserve(ash_symphony::now()).unwrap().remove(0);
    let running = server.advance_symphony(&job, &token).await.unwrap();
    assert!(running.turn_id.is_some(), "{running:?}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while model.requests().is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(model.requests().len(), 1);
    let thread = running.thread_id.clone().unwrap();
    store.observe(&job, running, ash_symphony::now()).unwrap();
    rpc(
        4,
        "symphony/project/delete",
        json!({"commandId":"delete","projectId":"first","expectedRevision":1}),
    )
    .await;
    assert!(store.board().unwrap().jobs.is_empty());
    let stopping = server.advance_symphony(&job, &token).await.unwrap();
    assert_eq!(stopping.status, SymphonyTaskStatus::Stopping);
    store.observe(&job, stopping, ash_symphony::now()).unwrap();
    model.release_first_call();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !store.jobs().unwrap().is_empty() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
        let observed = server.advance_symphony(&job, &token).await.unwrap();
        store.observe(&job, observed, ash_symphony::now()).unwrap();
    }
    assert!(store.jobs().unwrap().is_empty());
    assert_eq!(
        server
            .threads()
            .read_thread(&thread)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        ash_protocol::TurnStatus::Interrupted
    );
    assert_eq!(model.requests().len(), 1);
}
