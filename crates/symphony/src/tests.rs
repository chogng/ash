use crate::Error;
use crate::Issue;
use crate::Observation;
use crate::Store;
use crate::Workflow;
use crate::store::WorkflowReload;
use ash_protocol::SymphonyBoardStage;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyIssueSettingChange as Change;
use ash_protocol::SymphonySubmitMode;
use ash_protocol::SymphonyTaskStatus;
use std::collections::BTreeMap;

fn workflow(root: &tempfile::TempDir, options: &str) -> Workflow {
    let path = root.path().join("WORKFLOW.md");
    std::fs::write(&path, format!("---\n{options}\n---\n{{{{ issue.identifier }}}}: {{{{ issue.title }}}} (attempt {{{{ attempt }}}})")).unwrap();
    Workflow::load(&path).unwrap()
}

fn issue(id: &str, state: &str, priority: i64) -> Issue {
    Issue {
        id: id.into(),
        identifier: id.into(),
        title: format!("Issue {id}"),
        description: String::new(),
        state: state.into(),
        url: None,
        labels: Vec::new(),
        priority: Some(priority),
        created_at: "2026-10-08".into(),
        updated_at: None,
        closed_at: None,
        due_at: None,
        milestone: None,
        creator: None,
        parent_issue_id: None,
        assignees: Vec::new(),
        branch_name: None,
        assignee_id: None,
        blocked_by: BTreeMap::new(),
        local: false,
        dispatchable: true,
    }
}

fn observation(status: SymphonyTaskStatus) -> Observation {
    Observation {
        status,
        session_id: None,
        thread_id: None,
        turn_id: None,
        error: None,
    }
}

#[test]
fn display_priority_prefers_tracker_priority_and_accepts_only_explicit_rank_labels() {
    let mut item = issue("owner/repo#1", "open", 3);
    item.labels = vec!["priority: P1".into(), "p0".into(), "P4".into()];
    assert_eq!(item.board_priority(), Some(3));
    item.priority = None;
    assert_eq!(item.board_priority(), Some(0));
    assert_eq!(item.priority, None);
    item.labels.remove(1);
    assert_eq!(item.board_priority(), Some(1));
    item.labels = vec![
        "P5".into(),
        "P10".into(),
        "feature: P0".into(),
        "p1 bug".into(),
    ];
    assert_eq!(item.board_priority(), None);
}

#[test]
fn status_clock_survives_restart_and_worker_progress_while_in_the_same_column() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("store.db");
    let store = Store::open(&path).unwrap();
    let id = store
        .submit_builtin(
            "task",
            None,
            root.path(),
            "Review",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let created = store.job(&id).unwrap().issue.created_at_ms().unwrap();
    let reserved = store.reserve(created + 1).unwrap().remove(0);
    store
        .observe(
            &reserved,
            observation(SymphonyTaskStatus::Running),
            created + 2,
        )
        .unwrap();
    store
        .observe(
            &reserved,
            observation(SymphonyTaskStatus::Running),
            created + 3,
        )
        .unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    let running = store.job(&id).unwrap();
    assert_eq!(running.status_changed_at_ms, Some(created + 1));
    assert_eq!(running.updated_at_ms, Some(created + 2));
    store
        .observe(
            &running,
            observation(SymphonyTaskStatus::Completed),
            created + 4,
        )
        .unwrap();
    assert_eq!(
        store.job(&id).unwrap().status_changed_at_ms,
        Some(created + 4)
    );
}

#[test]
fn v1_upgrade_removes_unsupported_records_and_keeps_supported_issues() {
    let root = tempfile::tempdir().unwrap();
    let configured = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo",
    );
    let github_file = root.path().join("CURRENT.md");
    std::fs::write(
        &github_file,
        "---\ntracker:\n  kind: github\n  provider:\n    repo: owner/current\n---\n",
    )
    .unwrap();
    let github = Workflow::load(&github_file).unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    store
        .configure("previous", None, configured.clone())
        .unwrap();
    let old_job = store
        .submit(
            "old",
            None,
            &configured.id,
            "Previous issue",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    store.configure("current", None, github.clone()).unwrap();
    let github_job = store
        .submit(
            "github",
            None,
            &github.id,
            "GitHub issue",
            "",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    let local_job = store
        .submit_builtin(
            "local",
            None,
            root.path(),
            "Local issue",
            "",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    drop(store);

    let connection = rusqlite::Connection::open(&db).unwrap();
    let body: String = connection
        .query_row("SELECT body FROM symphony_state WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    let mut state: serde_json::Value = serde_json::from_str(&body).unwrap();
    state["workflows"][&configured.id]["workflow"]["tracker"] = serde_json::json!({
        "Linear": {"project_slug": "previous", "token_env": "PREVIOUS_TRACKER_TOKEN"}
    });
    connection
        .execute(
            "UPDATE symphony_state SET version=1, body=?1 WHERE id=1",
            [state.to_string()],
        )
        .unwrap();
    drop(connection);

    let store = Store::open(&db).unwrap();
    assert_eq!(store.board().unwrap().workflows.len(), 2);
    assert_eq!(
        store.board_job(&local_job).unwrap().0.issue.title,
        "Local issue"
    );
    assert_eq!(
        store.board_job(&github_job).unwrap().0.issue.title,
        "GitHub issue"
    );
    assert!(matches!(store.board_job(&old_job), Err(Error::NotFound)));
    assert!(store.reserve(1).unwrap().is_empty());
    drop(store);

    let connection = rusqlite::Connection::open(&db).unwrap();
    let stored: String = connection
        .query_row("SELECT body FROM symphony_state WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    let state: serde_json::Value = serde_json::from_str(&stored).unwrap();
    assert!(state["workflows"].get(&configured.id).is_none());
    assert!(state["jobs"].get(&old_job).is_none());
    assert!(state["commands"].get("old").is_none());
    assert!(state["commands"].get("previous").is_none());
    assert!(state["commands"].get("github").is_some());
}

#[test]
fn builtin_workflow_creates_tasks_without_a_file_and_preserves_dispatch_state() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    assert!(
        store
            .submit_builtin(
                "invalid",
                None,
                root.path(),
                "",
                "",
                SymphonySubmitMode::Backlog
            )
            .is_err()
    );
    assert!(store.board().unwrap().workflows.is_empty());
    let id = store
        .submit_builtin(
            "first",
            None,
            root.path(),
            "Review",
            "Check the report",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    let builtin = store.board().unwrap().workflows.pop().unwrap();
    assert!(builtin.builtin);
    assert_eq!(
        builtin.directory,
        root.path().canonicalize().unwrap().to_string_lossy()
    );
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Todo);
    assert!(!root.path().join("WORKFLOW.md").exists());

    let custom = workflow(&root, "tracker:\n  kind: local");
    store.configure("configure", None, custom.clone()).unwrap();
    assert_ne!(builtin.id, custom.id);
    store.set_enabled("pause", &builtin.id, false).unwrap();
    drop(store);

    let store = Store::open(&db).unwrap();
    assert_eq!(
        store
            .submit_builtin(
                "first",
                None,
                root.path(),
                "Review",
                "Check the report",
                SymphonySubmitMode::Backlog
            )
            .unwrap(),
        id
    );
    store
        .submit_builtin(
            "second",
            None,
            root.path(),
            "Next",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let workflows = store.board().unwrap().workflows;
    assert_eq!(workflows.len(), 2);
    assert!(
        !workflows
            .iter()
            .find(|workflow| workflow.builtin)
            .unwrap()
            .enabled
    );
    assert!(store.reserve(1).unwrap().is_empty());
}

#[test]
fn backlog_waits_for_dispatch_and_a_finished_run_waits_for_acceptance() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "tracker:\n  kind: local");
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    let id = store
        .submit(
            "submit",
            None,
            &plan.id,
            "Review delivery",
            "",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    drop(store);

    let store = Store::open(&path).unwrap();
    assert!(store.reserve(0).unwrap().is_empty());
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Todo);
    assert!(matches!(
        store.submit(
            "submit",
            None,
            &plan.id,
            "Review delivery",
            "",
            SymphonySubmitMode::Queue
        ),
        Err(Error::Conflict)
    ));
    store.control("start", &id, SymphonyControl::Run).unwrap();
    let job = store.reserve(1).unwrap().remove(0);
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::InProgress
    );
    store
        .observe(&job, observation(SymphonyTaskStatus::Completed), 2)
        .unwrap();
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::InReview
    );
    store
        .control("accept", &id, SymphonyControl::Complete)
        .unwrap();
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Done);
}

#[test]
fn repository_pull_is_manual_durable_and_does_not_create_a_workflow_file() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    store
        .update_issue_settings("manual", Change::AutoSync(false))
        .unwrap();
    store
        .update_issue_settings("hold", Change::AutoDispatch(false))
        .unwrap();
    for invalid in [
        "..",
        "owner/..",
        "/repo",
        "owner/repo/extra",
        "owner/repo\n",
    ] {
        assert!(
            store
                .request_repository_pull(root.path(), invalid, None, vec![])
                .is_err()
        );
    }
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_repository_pull(root.path(), "Owner/Repo", Some(&owner), vec![])
        .unwrap();
    assert!(store.needs_host().unwrap());
    drop(store);
    let store = Store::open(&db).unwrap();
    store
        .request_repository_pull(root.path(), "owner/repo", Some(&owner), vec![])
        .unwrap();
    let board = store.board().unwrap();
    assert_eq!(board.workflows.len(), 1);
    let source = &board.workflows[0];
    assert!(source.builtin && source.pull_requested && !source.auto_dispatch);
    assert_eq!(source.repository.as_deref(), Some("owner/repo"));
    let workflow = store.workflow(&source.id).unwrap();
    let issues = vec![issue("owner/repo#1", "open", 1)];
    store.ingest(&workflow, issues.clone(), 100).unwrap();
    assert!(!store.needs_host().unwrap());
    assert!(store.reserve(101).unwrap().is_empty());
    let other = ash_protocol::SymphonyProjectId::new("other").unwrap();
    assert!(matches!(
        store.request_pull(&source.id, Some(&other), None),
        Err(Error::Conflict)
    ));
    store.request_pull(&source.id, None, None).unwrap();
    store.ingest(&workflow, issues, 200).unwrap();
    let jobs = store.board().unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].1, SymphonyBoardStage::Todo);
    assert_eq!(jobs[0].0.project_id, Some(owner));
    assert_eq!(jobs[0].0.status_changed_at_ms, Some(100));
    let id = &jobs[0].0.id;
    store.control("dispatch", id, SymphonyControl::Run).unwrap();
    let job = store.reserve(201).unwrap().remove(0);
    store
        .observe(&job, observation(SymphonyTaskStatus::Completed), 202)
        .unwrap();
    assert!(store.reserve(5000).unwrap().is_empty());
    assert_eq!(store.board_job(id).unwrap().1, SymphonyBoardStage::InReview);
    store
        .ingest(&workflow, vec![issue("owner/repo#1", "closed", 1)], 6000)
        .unwrap();
    assert_eq!(store.board_job(id).unwrap().1, SymphonyBoardStage::Done);
    assert_eq!(store.job(id).unwrap().status_changed_at_ms, Some(6000));
    assert!(!root.path().join("WORKFLOW.md").exists());
}

#[test]
fn issue_ownership_survives_reopen_and_shared_workflow_directories() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("catalog.db");
    let first = ash_protocol::SymphonyProjectId::new("first").unwrap();
    let second = ash_protocol::SymphonyProjectId::new("second").unwrap();
    let tracker = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  active_states: [Todo]",
    );
    let store = Store::open(&db).unwrap();
    store
        .configure("import", Some(&first), tracker.clone())
        .unwrap();
    assert!(matches!(
        store.configure("import", Some(&second), tracker.clone()),
        Err(Error::Conflict)
    ));
    let local = store
        .submit_builtin(
            "local",
            Some(&second),
            root.path(),
            "Shared",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(matches!(
        store.submit_builtin(
            "local",
            Some(&first),
            root.path(),
            "Shared",
            "",
            SymphonySubmitMode::Queue
        ),
        Err(Error::Conflict)
    ));
    drop(store);
    let store = Store::open(&db).unwrap();
    let original = issue("A", "Todo", 1);
    store.ingest(&tracker, vec![original.clone()], 10).unwrap();
    store
        .configure("reimport", Some(&second), tracker.clone())
        .unwrap();
    store
        .ingest(&tracker, vec![original, issue("B", "Todo", 1)], 20)
        .unwrap();
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 3);
    for job in jobs {
        let expected = if job.issue.id == "A" { &first } else { &second };
        assert_eq!(job.project_id.as_ref(), Some(expected));
    }
    assert_eq!(store.job(&local).unwrap().project_id, Some(second));
}

#[test]
fn pulled_issues_wait_for_dispatch_and_auto_dispatch_preserves_explicit_pauses() {
    let root = tempfile::tempdir().unwrap();
    let manual = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  active_states: [Todo, In Progress]",
    );
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    store.configure("configure", None, manual.clone()).unwrap();
    store
        .set_enabled("pause-workflow", &manual.id, false)
        .unwrap();
    assert!(!store.work_due(100, WorkflowReload::Deferred).unwrap());
    assert!(store.work_due(100, WorkflowReload::Due).unwrap());
    store.request_pull(&manual.id, None, None).unwrap();
    assert!(store.work_due(100, WorkflowReload::Deferred).unwrap());
    assert!(store.needs_host().unwrap());
    assert!(store.board().unwrap().workflows[0].pull_requested);
    drop(store);

    let store = Store::open(&db).unwrap();
    let issues = vec![issue("MANUAL", "Todo", 1), issue("AUTO", "Todo", 2)];
    store.ingest(&manual, issues.clone(), 1000).unwrap();
    assert!(!store.board().unwrap().workflows[0].pull_requested);
    assert_eq!(store.jobs().unwrap().len(), 2);
    assert!(!store.needs_host().unwrap());
    store
        .set_enabled("start-workflow", &manual.id, true)
        .unwrap();
    assert!(store.reserve(1001).unwrap().is_empty());
    let manual_job = store
        .jobs()
        .unwrap()
        .into_iter()
        .find(|job| job.issue.id == "MANUAL")
        .unwrap();
    assert_eq!(
        store.board_job(&manual_job.id).unwrap().1,
        SymphonyBoardStage::Todo
    );
    store
        .control("dispatch-one", &manual_job.id, SymphonyControl::Run)
        .unwrap();
    assert_eq!(store.reserve(1002).unwrap()[0].id, manual_job.id);
    store
        .control("pause-one", &manual_job.id, SymphonyControl::Pause)
        .unwrap();
    let stopping = store.job(&manual_job.id).unwrap();
    store
        .observe(&stopping, observation(SymphonyTaskStatus::Paused), 1003)
        .unwrap();

    let automatic = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  active_states: [Todo, In Progress]\n  auto_dispatch: true",
    );
    store.reload(&manual, Ok(automatic.clone())).unwrap();
    store.ingest(&automatic, issues, 1004).unwrap();
    let picked = store.reserve(1005).unwrap();
    assert_eq!(picked.len(), 1);
    assert_eq!(picked[0].issue.id, "AUTO");
    assert_eq!(
        store.job(&manual_job.id).unwrap().desired,
        SymphonyControl::Pause
    );
}

#[test]
fn tracker_review_terminal_and_missing_issues_have_distinct_board_stages() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  active_states: [Todo, In Progress]\n  review_states: [Validation]",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("ONE", "Todo", 1)], 0)
        .unwrap();
    let id = store.jobs().unwrap().remove(0).id;
    store
        .ingest(&plan, vec![issue("ONE", "Validation", 1)], 1)
        .unwrap();
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::InReview
    );
    store.ingest(&plan, Vec::new(), 2).unwrap();
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::Attention
    );
    store
        .ingest(&plan, vec![issue("ONE", "Unplanned", 1)], 3)
        .unwrap();
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::Attention
    );
    store
        .ingest(&plan, vec![issue("ONE", "Done", 1)], 4)
        .unwrap();
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Done);
}

#[test]
fn concurrent_open_preserves_existing_v1_symphony_state() {
    let directory = tempfile::tempdir().unwrap();
    for legacy in [false, true] {
        let path = directory.path().join(format!("state-{legacy}.sqlite3"));
        let plan = workflow(&directory, "agent:\n  max_concurrent_agents: 1");
        let job = legacy.then(|| {
            let store = Store::open(&path).unwrap();
            store.configure("configure", None, plan.clone()).unwrap();
            let id = store
                .submit(
                    "submit",
                    None,
                    &plan.id,
                    "saved",
                    "verify",
                    SymphonySubmitMode::Queue,
                )
                .unwrap();
            drop(store);
            rusqlite::Connection::open(&path)
                .unwrap()
                .execute("UPDATE symphony_state SET version=1 WHERE id=1", [])
                .unwrap();
            id
        });
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    barrier.wait();
                    let store = Store::open(&path).unwrap();
                    let jobs = store.jobs().unwrap();
                    assert_eq!(jobs.len(), usize::from(legacy));
                    if let Some(id) = &job {
                        assert_eq!(&jobs[0].id, id);
                    }
                });
            }
        });
    }
}

#[test]
fn reservations_survive_reopen_and_controls_win_over_old_observations() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "agent:\n  max_concurrent_agents: 1");
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    let id = store
        .submit(
            "submit",
            None,
            &plan.id,
            "First",
            "Instructions",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert_eq!(
        store
            .submit(
                "submit",
                None,
                &plan.id,
                "First",
                "Instructions",
                SymphonySubmitMode::Queue
            )
            .unwrap(),
        id
    );
    assert!(matches!(
        store.submit(
            "submit",
            None,
            &plan.id,
            "Changed",
            "Instructions",
            SymphonySubmitMode::Queue
        ),
        Err(Error::Conflict)
    ));
    let reserved = store.reserve(1000).unwrap().remove(0);
    drop(store);
    let store = Store::open(&path).unwrap();
    assert!(store.reserve(2000).unwrap().is_empty());
    assert_eq!(store.job(&id).unwrap(), reserved);
    store.control("pause", &id, SymphonyControl::Pause).unwrap();
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Running), 2000)
        .unwrap();
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Stopping);
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Completed), 3000)
        .unwrap();
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Paused);
    store.control("resume", &id, SymphonyControl::Run).unwrap();
    let resumed = store.reserve(4000).unwrap().remove(0);
    assert_eq!(resumed.attempt, 2);
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Completed), 4001)
        .unwrap();
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Starting);
    store
        .observe(&resumed, observation(SymphonyTaskStatus::Completed), 5000)
        .unwrap();
    assert_eq!(
        store.job(&id).unwrap().status,
        SymphonyTaskStatus::Completed
    );
    assert!(!store.needs_host().unwrap());
}

#[test]
fn concurrency_state_limits_priority_and_blockers_are_enforced_before_io() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]\nagent:\n  max_concurrent_agents: 2\n  max_concurrent_agents_by_state:\n    Todo: 1",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    let mut blocked = issue("BLOCKED", "Todo", 0);
    blocked
        .blocked_by
        .insert("dependency".into(), "In Progress".into());
    store
        .ingest(
            &plan,
            vec![
                issue("HIGH", "Todo", 1),
                issue("LOW", "Todo", 4),
                issue("ACTIVE", "In Progress", 2),
                blocked,
            ],
            1000,
        )
        .unwrap();
    let reserved = store.reserve(1000).unwrap();
    assert_eq!(
        reserved
            .iter()
            .map(|job| job.issue.id.as_str())
            .collect::<Vec<_>>(),
        ["HIGH", "ACTIVE"]
    );
    assert!(store.reserve(1001).unwrap().is_empty());
    store
        .observe(
            &reserved[0],
            observation(SymphonyTaskStatus::Retrying),
            1002,
        )
        .unwrap();
    let next = store.reserve(1003).unwrap();
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].issue.id, "LOW");
    assert_eq!(store.job(&reserved[0].id).unwrap().retry_at, 11002);
}

#[test]
fn failed_poll_does_not_retire_jobs_but_full_snapshot_reconciles_removals() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  auto_dispatch: true\n  provider:\n    repo: owner/repo",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("1", "open", 1)], 1000)
        .unwrap();
    let reserved = store.reserve(1000).unwrap().remove(0);
    store
        .poll_error(&plan.id, &plan.digest, "offline".into(), 2000)
        .unwrap();
    assert_eq!(
        store.job(&reserved.id).unwrap().desired,
        SymphonyControl::Run
    );
    store.ingest(&plan, Vec::new(), 3000).unwrap();
    assert_eq!(
        store.job(&reserved.id).unwrap().desired,
        SymphonyControl::Complete
    );
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Paused), 4000)
        .unwrap();
    assert_eq!(
        store.job(&reserved.id).unwrap().status,
        SymphonyTaskStatus::Completed
    );
}

#[test]
fn bad_reload_blocks_new_dispatch_without_changing_an_accepted_attempt() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "agent:\n  max_concurrent_agents: 1");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .submit(
            "first",
            None,
            &plan.id,
            "First",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let first = store.reserve(1000).unwrap().remove(0);
    store
        .submit(
            "second",
            None,
            &plan.id,
            "Second",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    store
        .reload(&plan, Err(Error::Invalid("bad YAML".into())))
        .unwrap();
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 2000)
        .unwrap();
    assert!(store.reserve(2000).unwrap().is_empty());
    assert!(
        store.board().unwrap().workflows[0]
            .error
            .as_ref()
            .unwrap()
            .contains("bad YAML")
    );
    let revised = workflow(&root, "agent:\n  max_concurrent_agents: 2");
    store.reload(&plan, Ok(revised)).unwrap();
    assert_eq!(store.reserve(3000).unwrap().len(), 1);
    assert!(first.invocation.unwrap().prompt.contains("attempt "));
}

#[test]
fn invalid_template_in_one_workflow_does_not_starve_another() {
    let root = tempfile::tempdir().unwrap();
    let mut bad = workflow(&root, "");
    bad.prompt = "{{ issue.unknown }}".into();
    let other = tempfile::tempdir().unwrap();
    let good = workflow(&other, "");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("bad", None, bad.clone()).unwrap();
    store.configure("good", None, good.clone()).unwrap();
    store
        .submit(
            "bad-job",
            None,
            &bad.id,
            "Bad",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    store
        .submit(
            "good-job",
            None,
            &good.id,
            "Good",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert_eq!(store.reserve(1000).unwrap()[0].workflow_id, good.id);
    assert!(
        store
            .jobs()
            .unwrap()
            .iter()
            .find(|item| item.workflow_id == bad.id)
            .unwrap()
            .error
            .is_some()
    );
}

#[test]
fn continuation_batches_keep_the_thread_and_failure_backoff_resets_after_success() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]\nagent:\n  max_turns: 2",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("1", "In Progress", 1)], 0)
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 1)
        .unwrap();
    let second = store.reserve(1001).unwrap().remove(0);
    assert_eq!((second.attempt, second.turn_number), (1, 2));
    store
        .observe(&first, observation(SymphonyTaskStatus::Retrying), 1002)
        .unwrap();
    assert_eq!(store.job(&first.id).unwrap().turn_number, 2);
    store
        .observe(&second, observation(SymphonyTaskStatus::Completed), 1002)
        .unwrap();
    let next = store.reserve(2002).unwrap().remove(0);
    assert_eq!((next.attempt, next.turn_number), (2, 1));
    store
        .observe(&next, observation(SymphonyTaskStatus::Retrying), 2003)
        .unwrap();
    assert_eq!(store.job(&first.id).unwrap().retry_at, 22003);
}

#[test]
fn shutdown_cancels_and_joins_tracker_and_execution_io() {
    struct Waiting {
        started: std::sync::mpsc::Sender<&'static str>,
    }
    impl crate::Executor for Waiting {
        fn poll(
            &self,
            _: &Workflow,
            cancellation: &ash_async_utils::CancellationToken,
        ) -> Result<Vec<Issue>, String> {
            self.started.send("poll").unwrap();
            while !cancellation.is_cancelled() {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            Err("cancelled".into())
        }
        fn advance(
            &self,
            _: &crate::Job,
            cancellation: &ash_async_utils::CancellationToken,
        ) -> Result<Observation, String> {
            self.started.send("execution").unwrap();
            while !cancellation.is_cancelled() {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            Err("cancelled".into())
        }
        fn cleanup(
            &self,
            _: &crate::Job,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<(), String> {
            Ok(())
        }
        fn changed(&self) {}
        fn report_error(&self, error: &str) {
            panic!("{error}");
        }
    }
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  active_states: [Todo, In Progress]",
    );
    let store = std::sync::Arc::new(Store::open(&root.path().join("state.db")).unwrap());
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .submit(
            "submit",
            None,
            &plan.id,
            "Shutdown",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let (started, events) = std::sync::mpsc::channel();
    let runtime = crate::Runtime::start(store, std::sync::Arc::new(Waiting { started })).unwrap();
    let mut observed = vec![
        events
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap(),
        events
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap(),
    ];
    observed.sort();
    assert_eq!(observed, ["execution", "poll"]);
    let before = std::time::Instant::now();
    drop(runtime);
    assert!(before.elapsed() < std::time::Duration::from_secs(1));
}

#[test]
fn progress_timeout_resets_on_core_events_and_excludes_interactive_waits() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "codex:\n  stall_timeout_ms: 1000");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .submit(
            "submit",
            None,
            &plan.id,
            "Progress",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let job = store.reserve(100).unwrap().remove(0);
    assert!(!store.stalled(&job, 1, false, 100).unwrap());
    assert!(!store.stalled(&job, 2, false, 1100).unwrap());
    assert!(!store.stalled(&job, 2, true, 10000).unwrap());
    assert!(!store.stalled(&job, 2, false, 10999).unwrap());
    assert!(!store.stalled(&job, 2, false, 11000).unwrap());
    assert!(store.stalled(&job, 2, false, 11001).unwrap());
    assert!(store.job(&job.id).unwrap().timing_out);
}

#[test]
fn idempotency_fingerprints_distinguish_delimiters_inside_user_text() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .submit(
            "submit",
            None,
            &plan.id,
            "a:b",
            "c",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(matches!(
        store.submit(
            "submit",
            None,
            &plan.id,
            "a",
            "b:c",
            SymphonySubmitMode::Queue
        ),
        Err(Error::Conflict)
    ));
}

#[test]
fn github_workflow_renders_first_and_follow_up_attempts() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("WORKFLOW.md");
    std::fs::write(&path, "---\ntracker:\n  kind: github\n  provider:\n    repo: owner/repo\nworkspace:\n  root: ~/code/symphony-workspaces\nhooks:\n  before_remove: echo workspace.before_remove\ncodex:\n  command: codex app-server -c model=gpt-5.5\n---\nReview {{ issue.identifier }}\n{% if attempt %}Follow-up attempt #{{ attempt }}{% endif %}").unwrap();
    let plan = Workflow::load(&path).unwrap();
    assert!(
        plan.hooks
            .before_remove
            .as_deref()
            .unwrap()
            .contains("workspace.before_remove")
    );
    assert!(
        plan.workspace_root
            .as_deref()
            .unwrap()
            .ends_with("code/symphony-workspaces")
    );
    assert!(plan.codex.command.contains("gpt-5.5"));
    let first = plan
        .render(&issue("owner/repo#1", "open", 1), None)
        .unwrap();
    assert_eq!(first.trim(), "Review owner/repo#1");
    let retry = plan
        .render(&issue("owner/repo#1", "open", 1), Some(1))
        .unwrap();
    assert!(retry.contains("Follow-up attempt #1"));
}

#[test]
fn liquid_registers_keep_tag_state_and_reset_between_workflow_invocations() {
    let root = tempfile::tempdir().unwrap();
    let mut plan = workflow(&root, "");
    let mut item = issue("owner/repo#1", "Todo", 1);
    item.labels = vec!["one".into(), "one".into(), "two".into()];
    // cycle, increment and ifchanged use different typed runtime registers.
    // They must coexist during one render, without leaking state into a retry.
    plan.prompt = "{% for label in issue.labels %}{% cycle 'a', 'b' %}:{% increment step %}:{% ifchanged %}{{ label }}{% endifchanged %};{% endfor %}".into();

    for attempt in [None, Some(1), Some(2)] {
        assert_eq!(
            plan.render(&item, attempt).unwrap(),
            "a:0:one;b:1:;a:2:two;"
        );
    }
}

#[test]
fn liquid_filters_and_strict_errors_match_the_workflow_contract() {
    let root = tempfile::tempdir().unwrap();
    let mut plan = workflow(&root, "");
    let mut item = issue("owner/repo#1", "Todo", 1);
    item.labels = vec!["one".into(), "two".into()];
    plan.prompt =
        "{{ issue.labels | join: ', ' }}{% if attempt %} retry {{ attempt | plus: 1 }}{% endif %}"
            .into();
    assert_eq!(plan.render(&item, None).unwrap(), "one, two");
    assert_eq!(plan.render(&item, Some(1)).unwrap(), "one, two retry 2");
    plan.prompt = "{{ issue.missing }}".into();
    assert!(plan.render(&item, None).is_err());
    plan.prompt = "{{ issue.title | unsupported_filter }}".into();
    assert!(plan.render(&item, None).is_err());
}

#[test]
fn dispatch_normalizes_states_and_priorities_and_rejects_terminal_or_unroutable_issues() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, Done]\nagent:\n  max_concurrent_agents: 3\n  max_concurrent_agents_by_state:\n    ' TODO ': 1",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    let mut unknown_priority = issue("ZERO", "Todo", 0);
    unknown_priority.created_at = String::new();
    let mut unroutable = issue("UNROUTABLE", "Todo", 1);
    unroutable.dispatchable = false;
    store
        .ingest(
            &plan,
            vec![
                unknown_priority,
                issue("HIGH", " Todo ", 1),
                issue("DONE", "Done", 1),
                unroutable,
            ],
            0,
        )
        .unwrap();
    let reserved = store.reserve(0).unwrap();
    assert_eq!(reserved.len(), 1);
    assert_eq!(reserved[0].issue.id, "HIGH");
    assert_eq!(store.jobs().unwrap().len(), 2);
}

#[test]
fn continuation_uses_guidance_and_failure_after_clean_exit_uses_twenty_second_backoff() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]\nagent:\n  max_turns: 2",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("ONE", "In Progress", 1)], 0)
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 1)
        .unwrap();
    let second = store.reserve(1).unwrap().remove(0);
    assert!(
        second
            .invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("continuation turn #2 of 2")
    );
    assert!(
        !second
            .invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("Issue ONE")
    );
    store
        .observe(&second, observation(SymphonyTaskStatus::Completed), 2)
        .unwrap();
    assert!(store.reserve(1001).unwrap().is_empty());
    let next = store.reserve(1002).unwrap().remove(0);
    assert!(
        next.invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("attempt 1")
    );
    store
        .observe(&next, observation(SymphonyTaskStatus::Retrying), 1003)
        .unwrap();
    assert_eq!(store.job(&next.id).unwrap().retry_at, 21003);
}

#[test]
fn id_refresh_stops_a_terminal_issue_without_retiring_other_claims() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(
            &plan,
            vec![issue("ONE", "Todo", 1), issue("TWO", "Todo", 2)],
            0,
        )
        .unwrap();
    let jobs = store.reserve(0).unwrap();
    let refreshed = store
        .revalidate(&jobs[0], Some(issue("ONE", "Done", 1)))
        .unwrap();
    assert_eq!(refreshed.desired, SymphonyControl::Complete);
    assert!(refreshed.cleanup_pending);
    assert_eq!(
        store.job(&jobs[1].id).unwrap().desired,
        SymphonyControl::Run
    );
}

#[test]
fn a_retry_without_a_slot_increments_backoff_but_new_pending_work_does_not() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "agent:\n  max_concurrent_agents: 1");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    let retry_id = store
        .submit(
            "first",
            None,
            &plan.id,
            "First",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Retrying), 1)
        .unwrap();
    store
        .submit(
            "second",
            None,
            &plan.id,
            "Second",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let second = store.reserve(2).unwrap().remove(0);
    let pending_id = store
        .submit(
            "third",
            None,
            &plan.id,
            "Third",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(store.reserve(10001).unwrap().is_empty());
    let retry = store.job(&retry_id).unwrap();
    assert_eq!(retry.retry_attempt, 2);
    assert_eq!(retry.retry_at, 30001);
    assert_eq!(
        retry.error.as_deref(),
        Some("no available orchestrator slots")
    );
    assert_eq!(store.job(&pending_id).unwrap().retry_attempt, 0);
    store
        .observe(&second, observation(SymphonyTaskStatus::Completed), 10002)
        .unwrap();
    let next = store.reserve(10003).unwrap().remove(0);
    assert_eq!(next.id, pending_id);
}

#[test]
fn blockers_discovered_before_dispatch_release_the_claim_without_removing_the_workspace() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("ONE", "Todo", 1)], 0)
        .unwrap();
    let job = store.reserve(0).unwrap().remove(0);
    let mut blocked = issue("ONE", "Todo", 1);
    blocked
        .blocked_by
        .insert("dependency".into(), "Todo".into());
    let stopped = store.revalidate(&job, Some(blocked)).unwrap();
    assert_eq!(stopped.desired, SymphonyControl::Complete);
    assert!(!stopped.cleanup_pending);
}

#[test]
fn continuation_keeps_its_worker_slot_when_a_higher_priority_issue_arrives() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]\nagent:\n  max_concurrent_agents: 1\n  max_turns: 2",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store.configure("configure", None, plan.clone()).unwrap();
    store
        .ingest(&plan, vec![issue("RUNNING", "In Progress", 4)], 0)
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .prepared(
            &first,
            ash_protocol::SessionId::new("session").unwrap(),
            ash_protocol::ThreadId::new("thread").unwrap(),
        )
        .unwrap();
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 1)
        .unwrap();
    store
        .ingest(
            &plan,
            vec![issue("RUNNING", "In Progress", 4), issue("NEW", "Todo", 1)],
            2,
        )
        .unwrap();
    let next = store.reserve(2).unwrap();
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].id, first.id);
    assert_eq!(next[0].turn_number, 2);
}

#[test]
fn idle_schedule_tracks_local_and_external_commits_and_retry_deadlines() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let writer = Store::open(&path).unwrap();
    assert!(!store.work_due(10, WorkflowReload::Due).unwrap());
    assert!(!store.needs_host().unwrap());
    writer
        .submit_builtin(
            "external",
            None,
            root.path(),
            "Run",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(store.needs_host().unwrap());
    assert!(store.work_due(10, WorkflowReload::Deferred).unwrap());
    let job = store.reserve(10).unwrap().pop().unwrap();
    store
        .observe(&job, observation(SymphonyTaskStatus::Retrying), 20)
        .unwrap();
    let retry_at = store.job(&job.id).unwrap().retry_at;
    assert!(retry_at > 20);
    assert!(!store.work_due(retry_at - 1, WorkflowReload::Due).unwrap());
    assert!(store.work_due(retry_at, WorkflowReload::Deferred).unwrap());
}

#[test]
fn scheduler_ignores_poll_timestamps_but_observes_controls_and_errors() {
    let root = tempfile::tempdir().unwrap();
    let workflow = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    store
        .configure("configure", None, workflow.clone())
        .unwrap();
    let initial = store.scheduler_snapshot().unwrap();
    store.ingest(&workflow, vec![], 100).unwrap();
    let polled = store.scheduler_snapshot().unwrap();
    assert!(!polled.changed_since(&initial));
    let plan = &polled.plans[&workflow.id];
    assert!(!polled.poll_due(plan, 99 + workflow.poll_interval_ms));
    assert!(polled.poll_due(plan, 100 + workflow.poll_interval_ms));
    store
        .poll_error(
            &workflow.id,
            &workflow.digest,
            "tracker unavailable".into(),
            200,
        )
        .unwrap();
    let failed = store.scheduler_snapshot().unwrap();
    assert!(failed.changed_since(&polled));
    store.set_enabled("pause", &workflow.id, false).unwrap();
    let paused = store.scheduler_snapshot().unwrap();
    assert!(paused.changed_since(&failed));
    assert!(!paused.poll_due(&paused.plans[&workflow.id], u64::MAX));
    store.request_pull(&workflow.id, None, None).unwrap();
    let requested = store.scheduler_snapshot().unwrap();
    assert!(requested.changed_since(&paused));
    assert!(requested.poll_due(&requested.plans[&workflow.id], 201));
}

#[test]
fn runtime_reconciles_an_uncertain_delivery_with_the_same_attempt_after_restart() {
    use ash_async_utils::CancellationToken;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    struct Uncertain {
        dispatched: mpsc::Sender<crate::Job>,
        changed: mpsc::Sender<()>,
    }
    impl crate::Executor for Uncertain {
        fn poll(&self, _: &Workflow, _: &CancellationToken) -> Result<Vec<Issue>, String> {
            panic!("local jobs do not poll a tracker")
        }
        fn advance(&self, job: &crate::Job, _: &CancellationToken) -> Result<Observation, String> {
            self.dispatched.send(job.clone()).unwrap();
            Err("delivery uncertain".into())
        }
        fn cleanup(&self, _: &crate::Job, _: &CancellationToken) -> Result<(), String> {
            panic!("uncertain attempts still own their workspace")
        }
        fn changed(&self) {
            self.changed.send(()).unwrap();
        }
        fn report_error(&self, error: &str) {
            panic!("{error}");
        }
    }

    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open(&root.path().join("state.db")).unwrap());
    let id = store
        .submit_builtin(
            "submit",
            None,
            root.path(),
            "Replay",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let (dispatched, attempts) = mpsc::channel();
    let (changed, notifications) = mpsc::channel();
    let executor = Arc::new(Uncertain {
        dispatched,
        changed,
    });
    let runtime = crate::Runtime::start(store.clone(), executor.clone()).unwrap();
    let timeout = Duration::from_secs(3);
    let first = attempts.recv_timeout(timeout).unwrap();
    notifications.recv_timeout(timeout).unwrap(); // Reservation.
    notifications.recv_timeout(timeout).unwrap(); // Persisted delivery error.
    assert_eq!(
        store.job(&id).unwrap().error.as_deref(),
        Some("delivery uncertain")
    );
    drop(runtime);
    assert!(attempts.try_recv().is_err());

    let runtime = crate::Runtime::start(store, executor).unwrap();
    let replay = attempts.recv_timeout(timeout).unwrap();
    drop(runtime);
    assert_eq!(replay.id, id);
    assert_eq!(replay.attempt, first.attempt);
    assert_eq!(replay.turn_number, first.turn_number);
    assert_eq!(replay.invocation, first.invocation);
}

#[test]
fn plan_gate_survives_restart_and_only_approves_the_latest_turn_once() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    let id = store
        .submit_template(
            "new",
            None,
            root.path(),
            ash_protocol::SymphonyTemplate::Development,
            "Export",
            "Support CSV",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let planning = store.reserve(1).unwrap().remove(0);
    assert!(planning.planning());
    assert!(
        planning
            .invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("Break the work")
    );
    let finish_plan = |turn: &str| Observation {
        turn_id: Some(ash_protocol::TurnId::new(turn).unwrap()),
        ..observation(SymphonyTaskStatus::Completed)
    };
    store.observe(&planning, finish_plan("first"), 2).unwrap();
    drop(store);

    let store = Store::open(&db).unwrap();
    assert!(!store.needs_host().unwrap());
    assert!(store.reserve(3).unwrap().is_empty());
    let (job, stage) = store.board_job(&id).unwrap();
    assert_eq!(stage, SymphonyBoardStage::InReview);
    let first = job.pending_plan_turn_id().unwrap();
    assert!(matches!(
        store.control("skip", &id, SymphonyControl::Complete),
        Err(Error::Conflict)
    ));
    store.control("revise", &id, SymphonyControl::Run).unwrap();
    let revised = store.reserve(4).unwrap().remove(0);
    assert!(revised.planning());
    store.observe(&revised, finish_plan("second"), 5).unwrap();
    assert!(matches!(
        store.approve_plan("old", &id, first),
        Err(Error::Conflict)
    ));
    let second = ash_protocol::TurnId::new("second").unwrap();
    store.approve_plan("approve", &id, &second).unwrap();
    let implementation = store.reserve(6).unwrap().remove(0);
    assert!(!implementation.planning());
    assert!(
        implementation
            .invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("Implement the approved plan")
    );
    store.approve_plan("approve", &id, &second).unwrap();
    assert!(store.reserve(7).unwrap().is_empty());
    store
        .observe(
            &implementation,
            observation(SymphonyTaskStatus::Completed),
            8,
        )
        .unwrap();
    let (job, stage) = store.board_job(&id).unwrap();
    assert!(job.pending_plan_turn_id().is_none());
    assert_eq!(stage, SymphonyBoardStage::InReview);
    store
        .control("accept", &id, SymphonyControl::Complete)
        .unwrap();
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Done);
}

#[test]
fn one_workflow_can_plan_local_and_tracker_tasks_and_reject_changed_scope() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    let source = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\nagent:\n  plan_first: true\n  run_once: true",
    );
    store.configure("import", None, source.clone()).unwrap();
    let local = store
        .submit(
            "local",
            None,
            &source.id,
            "Local request",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let mut remote = issue("owner/repo#8", "open", 1);
    store.ingest(&source, vec![remote.clone()], 1).unwrap();
    let jobs = store.reserve(2).unwrap();
    assert_eq!(jobs.len(), 2);
    assert!(
        jobs.iter()
            .all(|job| job.planning() && job.workflow_id == source.id)
    );
    let tracked = jobs.iter().find(|job| job.id != local).unwrap();
    let turn = ash_protocol::TurnId::new("planning").unwrap();
    store
        .observe(
            tracked,
            Observation {
                turn_id: Some(turn.clone()),
                ..observation(SymphonyTaskStatus::Completed)
            },
            3,
        )
        .unwrap();
    remote.description = "New scope".into();
    store.ingest(&source, vec![remote], 4).unwrap();
    assert!(matches!(
        store.approve_plan("stale", &tracked.id, &turn),
        Err(Error::Conflict)
    ));
    assert!(store.reserve(5).unwrap().is_empty());
}

#[test]
fn inline_polling_is_independent_from_dispatch_and_drops_stale_responses() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let owner = ash_protocol::SymphonyProjectId::new("one").unwrap();
    let store = Store::open(&db).unwrap();
    store
        .request_repository_pull(
            root.path(),
            "owner/repo",
            Some(&owner),
            vec!["ready".into()],
        )
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    let manual = store.workflow(&id).unwrap();
    let mut settings = ash_protocol::SymphonyAutomation {
        interval_minutes: Some(5),
        max_concurrent_agents: 1,
        auto_dispatch: false,
    };
    let other = ash_protocol::SymphonyProjectId::new("two").unwrap();
    assert!(matches!(
        store.configure_automation("wrong", &other, &id, true, Some(&settings)),
        Err(Error::Conflict)
    ));
    store
        .configure_automation("sync", &owner, &id, true, Some(&settings))
        .unwrap();
    store
        .ingest(&manual, vec![issue("stale", "open", 1)], 10)
        .unwrap();
    assert!(store.jobs().unwrap().is_empty());
    let mut items = vec![
        issue("a", "open", 1),
        issue("b", "open", 1),
        issue("skip", "open", 1),
    ];
    items[0].labels.push("ready".into());
    items[1].labels.push("ready".into());
    store
        .ingest(&store.workflow(&id).unwrap(), items.clone(), 100)
        .unwrap();
    drop(store);
    let store = Store::open(&db).unwrap();
    assert_eq!(
        store.board().unwrap().workflows[0].automation.as_ref(),
        Some(&settings)
    );
    assert!(store.needs_host().unwrap());
    assert!(!store.work_due(300099, WorkflowReload::Deferred).unwrap());
    assert!(store.work_due(300100, WorkflowReload::Deferred).unwrap());
    assert!(store.reserve(300100).unwrap().is_empty());
    settings.auto_dispatch = true;
    settings.interval_minutes = None;
    store
        .configure_automation("dispatch", &owner, &id, true, Some(&settings))
        .unwrap();
    assert!(!store.needs_host().unwrap());
    let workflow = store.workflow(&id).unwrap();
    store.ingest(&workflow, items.clone(), 300101).unwrap();
    store.ingest(&workflow, items, 300102).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 2);
    assert_eq!(store.reserve(300103).unwrap().len(), 1);
    assert!(store.reserve(300104).unwrap().is_empty());
    settings.interval_minutes = Some(0);
    assert!(matches!(
        store.configure_automation("bad", &owner, &id, true, Some(&settings)),
        Err(Error::Invalid(_))
    ));
}

#[test]
fn issue_defaults_apply_before_first_sync_and_keep_explicit_overrides() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("settings.db");
    let store = Store::open(&db).unwrap();
    let other = Store::open(&db).unwrap();
    let owner = ash_protocol::SymphonyProjectId::new("one").unwrap();
    store
        .update_issue_settings("off", Change::AutoSync(false))
        .unwrap();
    other
        .update_issue_settings("minutes", Change::IntervalMinutes(15))
        .unwrap();
    store
        .update_issue_settings("fetch", Change::AutoFetchLabels(false))
        .unwrap();
    store
        .request_repository_pull(
            root.path(),
            "owner/issues",
            Some(&owner),
            vec![
                " priority: high ".into(),
                "bug".into(),
                "PRIORITY: HIGH".into(),
            ],
        )
        .unwrap();
    let board = other.board().unwrap();
    let id = &board.workflows[0].id;
    assert_eq!(board.issue_settings.interval_minutes, 15);
    assert!(!board.issue_settings.auto_fetch_labels);
    assert_eq!(
        board.workflows[0].required_labels,
        ["priority: high", "bug"]
    );
    assert_eq!(
        board.workflows[0]
            .automation
            .as_ref()
            .unwrap()
            .interval_minutes,
        None
    );
    other
        .update_issue_settings("on", Change::AutoSync(true))
        .unwrap();
    store
        .update_issue_settings("off", Change::AutoSync(false))
        .unwrap();
    assert!(matches!(
        store.update_issue_settings("off", Change::AutoSync(true)),
        Err(Error::Conflict)
    ));
    let workflow = store.workflow(id).unwrap();
    assert_eq!(workflow.poll_interval_ms, 900_000);
    let mut all = issue("a", "open", 1);
    all.labels = vec!["Priority: high".into(), "bug".into()];
    let mut partial = issue("b", "open", 2);
    partial.labels = vec!["bug".into()];
    store
        .ingest(&workflow, vec![all.clone(), partial], 1)
        .unwrap();
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].status, SymphonyTaskStatus::Pending);
    store
        .control("pause", &jobs[0].id, SymphonyControl::Pause)
        .unwrap();
    let mut custom = workflow.automation().unwrap();
    custom.interval_minutes = Some(30);
    store
        .configure_automation("custom", &owner, id, true, Some(&custom))
        .unwrap();
    other
        .update_issue_settings("another", Change::IntervalMinutes(60))
        .unwrap();
    assert_eq!(store.workflow(id).unwrap().poll_interval_ms, 1_800_000);
    store
        .configure_automation("inherit", &owner, id, true, None)
        .unwrap();
    let inherited = store.workflow(id).unwrap();
    assert_eq!(inherited.poll_interval_ms, 3_600_000);
    store.ingest(&inherited, vec![all], 2).unwrap();
    assert!(store.reserve(3).unwrap().is_empty());
}

#[test]
fn repository_label_changes_are_isolated_and_invalidate_earlier_polls() {
    let root = tempfile::tempdir().unwrap();
    let mut file = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/one",
    );
    file.required_labels = vec!["documentation".into()];
    assert!(file.pull_labels().is_empty());
    let db = root.path().join("issues.db");
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    let store = Store::open(&db).unwrap();
    assert!(store.board().unwrap().issue_settings.auto_fetch_labels);
    for (repo, label) in [("one", "documentation"), ("two", "feature")] {
        store
            .request_repository_pull(
                root.path(),
                &format!("owner/{repo}"),
                Some(&owner),
                vec![label.into()],
            )
            .unwrap();
    }
    let board = store.board().unwrap();
    let source = |repo: &str| {
        board
            .workflows
            .iter()
            .find(|w| w.repository.as_deref() == Some(repo))
            .unwrap()
    };
    let id = &source("owner/one").id;
    let before = store.workflow(id).unwrap();
    assert_eq!(before.pull_labels(), ["documentation"]);
    for labels in [
        vec![" ".into()],
        vec!["invalid".into(); 33],
        vec!["中".repeat(51)],
    ] {
        assert!(matches!(
            store.request_pull(id, Some(&owner), Some(labels)),
            Err(Error::Invalid(_))
        ));
    }
    assert_eq!(store.workflow(id).unwrap(), before);
    let localized_label = "中".repeat(50);
    store
        .request_pull(id, Some(&owner), Some(vec![localized_label.clone()]))
        .unwrap();
    assert_eq!(store.workflow(id).unwrap().pull_labels(), [localized_label]);
    store
        .request_pull(id, Some(&owner), Some(vec!["backend".into()]))
        .unwrap();
    let mut old = issue("old", "open", 1);
    old.labels.push("documentation".into());
    store.ingest(&before, vec![old], 10).unwrap();
    assert!(store.jobs().unwrap().is_empty());
    drop(store);
    let store = Store::open(&db).unwrap();
    assert_eq!(store.workflow(id).unwrap().required_labels, ["backend"]);
    assert_eq!(
        store
            .workflow(&source("owner/two").id)
            .unwrap()
            .required_labels,
        ["feature"]
    );
    store.request_pull(id, Some(&owner), Some(vec![])).unwrap();
    let all = store.workflow(id).unwrap();
    store
        .ingest(&all, vec![issue("new", "open", 2)], 11)
        .unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
}

#[test]
fn a_one_off_pull_inherits_issue_settings_when_connected_to_a_project() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("issues.db")).unwrap();
    store
        .request_repository_pull(root.path(), "owner/repo", None, vec![])
        .unwrap();
    let source = store.board().unwrap().workflows.remove(0);
    assert!(!source.auto_dispatch);
    let manual = store.workflow(&source.id).unwrap();
    assert!(!manual.periodic);
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_pull(&source.id, Some(&project), Some(vec!["docs".into()]))
        .unwrap();
    let connected = store.workflow(&source.id).unwrap();
    assert!(connected.periodic && connected.auto_dispatch);
    assert_eq!(connected.required_labels, ["docs"]);
    store
        .ingest(&manual, vec![issue("stale", "open", 1)], 10)
        .unwrap();
    assert!(store.jobs().unwrap().is_empty());
}

#[test]
fn local_issues_share_a_limit_and_freeze_the_team_and_review_instructions() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("settings.db");
    let store = Store::open(&db).unwrap();
    for (command, change) in [
        ("interval", Change::IntervalMinutes(0)),
        ("limit", Change::MaxConcurrentAgents(33)),
    ] {
        assert!(matches!(
            store.update_issue_settings(command, change),
            Err(Error::Invalid(_))
        ));
    }
    for child in ["one", "two"] {
        let folder = root.path().join(child);
        std::fs::create_dir(&folder).unwrap();
        store
            .submit_builtin(
                child,
                None,
                &folder,
                "Fix",
                "Check",
                SymphonySubmitMode::Queue,
            )
            .unwrap();
    }
    store
        .update_issue_settings("limit", Change::MaxConcurrentAgents(1))
        .unwrap();
    let jobs = store.reserve(1).unwrap();
    assert_eq!(jobs.len(), 1);
    let first = &jobs[0];
    let original = first.invocation.as_ref().unwrap();
    assert!(original.prompt.contains("other than the implementer"));
    assert!(
        original
            .prompt
            .contains("Missing, pending or failed tests block merging")
    );
    assert!(original.prompt.contains("explicit human confirmation"));
    store
        .update_issue_settings("review", Change::IndependentReview(false))
        .unwrap();
    store
        .update_issue_settings("merge", Change::MergeAfterTests(false))
        .unwrap();
    store
        .update_issue_settings("agent", Change::TeamId(None))
        .unwrap();
    let reopened = Store::open(&db).unwrap();
    assert_eq!(
        reopened.job(&first.id).unwrap().invocation.as_ref(),
        Some(original)
    );
    assert!(reopened.reserve(2).unwrap().is_empty());
    reopened
        .observe(first, observation(SymphonyTaskStatus::Completed), 3)
        .unwrap();
    let next = reopened.reserve(4).unwrap().remove(0).invocation.unwrap();
    assert!(!next.prompt.contains("other than the implementer"));
    assert!(next.prompt.contains("Leave merging to the user"));
    assert_eq!(next.issue_settings.unwrap().team_id, None);
}
