use crate::DispatchWorkspace;
use crate::Error;
use crate::Issue;
use crate::Job;
use crate::Observation;
use crate::Store;
use crate::Workflow;
use ash_protocol::SymphonyBoardStage;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyIssueSettingChange as Change;
use ash_protocol::SymphonySubmitMode;
use ash_protocol::SymphonyTaskStatus;
use ash_protocol::SymphonyTemplate;
use std::collections::BTreeMap;

impl Store {
    fn ingest(&self, workflow: &Workflow, issues: Vec<Issue>, now: u64) -> Result<(), Error> {
        self.apply_sync(
            workflow,
            crate::IssueBatch {
                issues,
                ..Default::default()
            },
            now,
        )
    }
}

fn workflow(root: &tempfile::TempDir, options: &str) -> Workflow {
    let source = format!(
        "---\n{options}\n---\n{{{{ issue.identifier }}}}: {{{{ issue.title }}}} (attempt {{{{ attempt }}}})"
    );
    Workflow::parse(&source, root.path(), SymphonyTemplate::Maintenance).unwrap()
}

fn seed(store: &Store, workflow: &Workflow) {
    store
        .mutate(|state| {
            state.issue_settings.max_concurrent_agents = workflow.max_concurrent_agents;
            super::save_workflow(state, workflow.clone())
        })
        .unwrap();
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
        .submit(
            "task",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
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
    let configured = Workflow::builtin_github(root.path(), "owner/repo").unwrap();
    let github = Workflow::builtin_github(root.path(), "owner/current").unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    seed(&store, &configured);
    let old_job = store
        .submit_task(
            "old",
            None,
            configured.clone(),
            "Previous issue",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    seed(&store, &github);
    let github_job = store
        .submit_task(
            "github",
            None,
            github.clone(),
            "GitHub issue",
            "",
            SymphonySubmitMode::Backlog,
            crate::IssueFields::default(),
        )
        .unwrap();
    let local_job = store
        .submit(
            "local",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Local issue",
            "",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    drop(store);

    let connection = fixture(&db);
    let body: String = ash_async_utils::block_on(async {
        sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
            .fetch_one(&mut *connection.lock().await)
            .await
            .unwrap()
    });
    let mut state: serde_json::Value = serde_json::from_str(&body).unwrap();
    state["workflows"][&configured.id]["workflow"]["tracker"] = serde_json::json!({
        "Linear": {"project_slug": "previous", "token_env": "PREVIOUS_TRACKER_TOKEN"}
    });
    ash_async_utils::block_on(async {
        sqlx::query("UPDATE symphony_state SET version=1, body=?1 WHERE id=1")
            .bind(state.to_string())
            .execute(&mut *connection.lock().await)
            .await
            .unwrap()
    });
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

    let connection = fixture(&db);
    let stored: String = ash_async_utils::block_on(async {
        sqlx::query_scalar("SELECT body FROM symphony_state WHERE id=1")
            .fetch_one(&mut *connection.lock().await)
            .await
            .unwrap()
    });
    let state: serde_json::Value = serde_json::from_str(&stored).unwrap();
    assert!(state["workflows"].get(&configured.id).is_none());
    assert!(state["jobs"].get(&old_job).is_none());
    assert!(state["commands"].get("old").is_none());
    assert!(state["commands"].get("github").is_some());
}

#[test]
fn builtin_workflow_creates_tasks_without_a_file_and_preserves_dispatch_state() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    assert!(
        store
            .submit(
                "invalid",
                None,
                root.path(),
                SymphonyTemplate::Maintenance,
                "",
                "",
                SymphonySubmitMode::Backlog
            )
            .is_err()
    );
    assert!(store.board().unwrap().workflows.is_empty());
    let id = store
        .submit(
            "first",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Review",
            "Check the report",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    let builtin = store.board().unwrap().workflows.pop().unwrap();
    assert_eq!(
        builtin.directory,
        root.path().canonicalize().unwrap().to_string_lossy()
    );
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Todo);
    assert!(!root.path().join("WORKFLOW.md").exists());

    std::fs::write(root.path().join("WORKFLOW.md"), "unrelated file").unwrap();
    drop(store);

    let store = Store::open(&db).unwrap();
    assert_eq!(
        store
            .submit(
                "first",
                None,
                root.path(),
                SymphonyTemplate::Maintenance,
                "Review",
                "Check the report",
                SymphonySubmitMode::Backlog
            )
            .unwrap(),
        id
    );
    store
        .submit(
            "second",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Next",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let workflows = store.board().unwrap().workflows;
    assert_eq!(workflows.len(), 1);
    assert_eq!(workflows[0].id, builtin.id);
    assert_eq!(store.reserve(1).unwrap().len(), 1);
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Paused);
}

#[test]
fn backlog_waits_for_dispatch_and_a_finished_run_waits_for_acceptance() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "tracker:\n  kind: local");
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    seed(&store, &plan);
    let id = store
        .submit_task(
            "submit",
            None,
            plan.clone(),
            "Review delivery",
            "",
            SymphonySubmitMode::Backlog,
            crate::IssueFields::default(),
        )
        .unwrap();
    drop(store);

    let store = Store::open(&path).unwrap();
    assert!(store.reserve(0).unwrap().is_empty());
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Todo);
    assert!(matches!(
        store.submit_task(
            "submit",
            None,
            plan.clone(),
            "Review delivery",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        ),
        Err(Error::Conflict)
    ));
    store.control("start", &id, SymphonyControl::Run).unwrap();
    let job = store.reserve(1).unwrap().remove(0);
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::InProgress
    );
    let mut result = observation(SymphonyTaskStatus::Completed);
    let turn = ash_protocol::TurnId::new("implementation").unwrap();
    result.turn_id = Some(turn.clone());
    store.observe(&job, result, 2).unwrap();
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::InReview
    );
    assert!(
        store
            .accept_result("old", &id, &ash_protocol::TurnId::new("plan").unwrap())
            .is_err()
    );
    let mut tracked = store.job(&id).unwrap();
    assert!(tracked.accepted_turn_id.is_none());
    assert_eq!(tracked.review_turn_id(), Some(&turn));
    tracked.issue.local = false;
    assert!(tracked.review_turn_id().is_none());
    store.accept_result("accept", &id, &turn).unwrap();
    store.accept_result("accept", &id, &turn).unwrap();
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Done);
    assert_eq!(store.job(&id).unwrap().accepted_turn_id, Some(turn.clone()));
    assert!(
        store
            .repair_result(
                "wrong",
                &id,
                &ash_protocol::TurnId::new("plan").unwrap(),
                "retest"
            )
            .is_err()
    );
    store
        .repair_result("repair", &id, &turn, "Fix and retest")
        .unwrap();
    store
        .repair_result("repair", &id, &turn, "Fix and retest")
        .unwrap();
    assert!(
        store
            .repair_result("duplicate", &id, &turn, "Fix and retest")
            .is_err()
    );
    let job = store.reserve(3).unwrap().remove(0);
    assert_eq!(job.workflow_repair_command(), Some("repair"));
    assert!(
        job.invocation
            .as_ref()
            .unwrap()
            .prompt
            .ends_with("Fix and retest")
    );
    store
        .observe(&job, observation(SymphonyTaskStatus::Retrying), 4)
        .unwrap();
    assert_eq!(store.job(&id).unwrap().status, SymphonyTaskStatus::Paused);
    store.control("reopen", &id, SymphonyControl::Run).unwrap();
    assert_eq!(store.job(&id).unwrap().workflow_repair_command(), None);
    assert!(store.job(&id).unwrap().accepted_turn_id.is_none());
    store
        .control("close", &id, SymphonyControl::Complete)
        .unwrap();
    assert!(store.job(&id).unwrap().accepted_turn_id.is_none());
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
    assert!(source.pull_requested && !source.auto_dispatch);
    assert_eq!(source.repository.as_deref(), Some("owner/repo"));
    let workflow = store.workflow(&source.id).unwrap();
    store
        .poll_error(
            &workflow.id,
            &workflow.digest,
            "symphony.pullRateLimited".into(),
            80,
        )
        .unwrap();
    let failed = &store.board().unwrap().workflows[0];
    assert!(!failed.pull_requested && failed.error.is_none());
    assert_eq!(
        failed.pull_error.as_deref(),
        Some("symphony.pullRateLimited")
    );
    store
        .request_pull(&workflow.id, Some(&owner), None)
        .unwrap();
    assert!(store.board().unwrap().workflows[0].pull_error.is_none());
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
    let store = Store::open(&db).unwrap();
    store
        .request_repository_pull(root.path(), "owner/repo", Some(&first), vec![])
        .unwrap();
    let tracker = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    assert!(matches!(
        store.request_repository_pull(root.path(), "owner/repo", Some(&second), vec![]),
        Err(Error::Conflict)
    ));
    let local = store
        .submit(
            "local",
            Some(&second),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Shared",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(matches!(
        store.submit(
            "local",
            Some(&first),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Shared",
            "",
            SymphonySubmitMode::Queue
        ),
        Err(Error::Conflict)
    ));
    drop(store);
    let store = Store::open(&db).unwrap();
    let original = issue("A", "open", 1);
    store.ingest(&tracker, vec![original.clone()], 10).unwrap();
    store
        .ingest(&tracker, vec![original, issue("B", "open", 1)], 20)
        .unwrap();
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 3);
    for job in jobs {
        let expected = if job.issue.local { &second } else { &first };
        assert_eq!(job.project_id.as_ref(), Some(expected));
    }
    assert_eq!(store.job(&local).unwrap().project_id, Some(second));
}

#[test]
fn pulled_issues_wait_for_dispatch_and_auto_dispatch_preserves_explicit_pauses() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .update_issue_settings("manual", Change::AutoDispatch(false))
        .unwrap();
    store
        .request_repository_pull(root.path(), "owner/repo", Some(&owner), vec![])
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    store
        .configure_automation("pause-workflow", &owner, &id, false, None)
        .unwrap();
    let manual = store.workflow(&id).unwrap();
    assert!(store.work_due(100).unwrap());
    assert!(store.needs_host().unwrap());
    assert!(store.board().unwrap().workflows[0].pull_requested);
    drop(store);

    let store = Store::open(&db).unwrap();
    let issues = vec![issue("MANUAL", "open", 1), issue("AUTO", "open", 2)];
    store.ingest(&manual, issues.clone(), 1000).unwrap();
    assert!(!store.board().unwrap().workflows[0].pull_requested);
    assert_eq!(store.jobs().unwrap().len(), 2);
    assert!(!store.needs_host().unwrap());
    store
        .configure_automation("start-workflow", &owner, &id, true, None)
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

    store
        .update_issue_settings("auto", Change::AutoDispatch(true))
        .unwrap();
    let automatic = store.workflow(&id).unwrap();
    assert!(
        store.scheduler_snapshot().unwrap().plans[&id]
            .checkpoint
            .is_none()
    );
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
    seed(&store, &plan);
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
    store
        .apply_sync(
            &plan,
            crate::IssueBatch {
                missing: ["ONE".into()].into(),
                ..Default::default()
            },
            2,
        )
        .unwrap();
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
            seed(&store, &plan);
            let id = store
                .submit_task(
                    "submit",
                    None,
                    plan.clone(),
                    "saved",
                    "verify",
                    SymphonySubmitMode::Queue,
                    crate::IssueFields::default(),
                )
                .unwrap();
            drop(store);
            ash_async_utils::block_on(async {
                sqlx::query("UPDATE symphony_state SET version=1 WHERE id=1")
                    .execute(&mut *fixture(&path).lock().await)
                    .await
                    .unwrap()
            });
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
    seed(&store, &plan);
    let id = store
        .submit_task(
            "submit",
            None,
            plan.clone(),
            "First",
            "Instructions",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    assert_eq!(
        store
            .submit_task(
                "submit",
                None,
                plan.clone(),
                "First",
                "Instructions",
                SymphonySubmitMode::Queue,
                crate::IssueFields::default(),
            )
            .unwrap(),
        id
    );
    assert!(matches!(
        store.submit_task(
            "submit",
            None,
            plan.clone(),
            "Changed",
            "Instructions",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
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
    seed(&store, &plan);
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
fn failed_and_empty_polls_preserve_jobs_until_confirmed_missing() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  auto_dispatch: true\n  provider:\n    repo: owner/repo",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &plan);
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
    store.ingest(&plan, Vec::new(), 2500).unwrap();
    assert_eq!(
        store.job(&reserved.id).unwrap().desired,
        SymphonyControl::Run
    );
    store
        .apply_sync(
            &plan,
            crate::IssueBatch {
                missing: ["1".into()].into(),
                ..Default::default()
            },
            3000,
        )
        .unwrap();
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
fn reopening_refreshes_managed_instructions_only_for_future_attempts() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    store
        .update_issue_settings("limit", Change::MaxConcurrentAgents(1))
        .unwrap();
    for title in ["First", "Second"] {
        store
            .submit(
                title,
                None,
                root.path(),
                SymphonyTemplate::Maintenance,
                title,
                "",
                SymphonySubmitMode::Queue,
            )
            .unwrap();
    }
    store
        .mutate(|state| {
            state.workflows.values_mut().next().unwrap().workflow.prompt =
                "Previous template".into();
            Ok(())
        })
        .unwrap();
    let first = store.reserve(1000).unwrap().remove(0);
    assert_eq!(
        first.invocation.as_ref().unwrap().prompt,
        "Previous template"
    );
    drop(store);
    std::fs::write(root.path().join("WORKFLOW.md"), "External instructions").unwrap();
    let store = Store::open(&db).unwrap();
    assert_eq!(store.job(&first.id).unwrap(), first);
    assert!(store.reserve(1500).unwrap().is_empty());
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 2000)
        .unwrap();
    let next = store.reserve(3000).unwrap().remove(0);
    assert!(next.invocation.unwrap().prompt.starts_with("Maintain ASH-"));
}

#[test]
fn invalid_template_in_one_workflow_does_not_starve_another() {
    let root = tempfile::tempdir().unwrap();
    let mut bad = workflow(&root, "");
    bad.prompt = "{{ issue.unknown }}".into();
    let other = tempfile::tempdir().unwrap();
    let good = workflow(&other, "");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &bad);
    seed(&store, &good);
    store
        .submit_task(
            "bad-job",
            None,
            bad.clone(),
            "Bad",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    store
        .submit_task(
            "good-job",
            None,
            good.clone(),
            "Good",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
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
fn stale_observations_cannot_restart_an_issue_waiting_for_review() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]\nagent:\n  max_turns: 2",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &plan);
    store
        .ingest(&plan, vec![issue("1", "In Progress", 1)], 0)
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Pending), 1)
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
    assert!(store.reserve(u64::MAX).unwrap().is_empty());
    assert_eq!(
        store.board_job(&first.id).unwrap().1,
        SymphonyBoardStage::InReview
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_cancels_and_joins_tracker_and_execution_io() {
    struct Waiting {
        started: std::sync::mpsc::Sender<&'static str>,
    }
    #[async_trait::async_trait]
    impl crate::Executor for Waiting {
        async fn review(
            &self,
            _: &Job,
            _: &Workflow,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<crate::Review, String> {
            Ok(crate::Review::Detached)
        }
        async fn poll(
            &self,
            _: &Workflow,
            _: &crate::SyncInput,
            cancellation: &ash_async_utils::CancellationToken,
        ) -> Result<crate::IssueBatch, crate::SyncError> {
            self.started.send("poll").unwrap();
            while !cancellation.is_cancelled() {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            Err("cancelled".into())
        }
        async fn advance(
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
        async fn cleanup(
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
    seed(&store, &plan);
    store
        .submit_task(
            "submit",
            None,
            plan.clone(),
            "Shutdown",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    let (started, events) = std::sync::mpsc::channel();
    let runtime = crate::Runtime::start(
        &tokio::runtime::Handle::current(),
        store,
        std::sync::Arc::new(Waiting { started }),
    )
    .unwrap();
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
    runtime.shutdown().await;
    assert!(before.elapsed() < std::time::Duration::from_secs(1));
}

#[test]
fn progress_timeout_resets_on_core_events_and_excludes_interactive_waits() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(&root, "codex:\n  stall_timeout_ms: 1000");
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &plan);
    store
        .submit_task(
            "submit",
            None,
            plan.clone(),
            "Progress",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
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
    seed(&store, &plan);
    store
        .submit_task(
            "submit",
            None,
            plan.clone(),
            "a:b",
            "c",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    assert!(matches!(
        store.submit_task(
            "submit",
            None,
            plan.clone(),
            "a",
            "b:c",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        ),
        Err(Error::Conflict)
    ));
}

#[test]
fn github_workflow_renders_first_and_follow_up_attempts() {
    let root = tempfile::tempdir().unwrap();
    let source = r#"---
tracker:
  kind: github
  provider:
    repo: owner/repo
workspace:
  root: ~/code/symphony-workspaces
hooks:
  before_remove: echo workspace.before_remove
codex:
  command: codex app-server -c model=gpt-5.5
---
Review {{ issue.identifier }}
{% if attempt %}Follow-up attempt #{{ attempt }}{% endif %}"#;
    let plan = Workflow::parse(source, root.path(), SymphonyTemplate::Maintenance).unwrap();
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
    seed(&store, &plan);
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
fn continuation_uses_guidance_and_failure_restarts_with_retry_context() {
    let root = tempfile::tempdir().unwrap();
    let mut plan = Workflow::builtin_github(root.path(), "owner/repo").unwrap();
    plan.auto_dispatch = true;
    plan.max_turns = 2;
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &plan);
    store
        .ingest(&plan, vec![issue("ONE", "open", 1)], 0)
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Pending), 1)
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
        .observe(&second, observation(SymphonyTaskStatus::Retrying), 2)
        .unwrap();
    assert!(store.reserve(10001).unwrap().is_empty());
    let next = store.reserve(10002).unwrap().remove(0);
    assert!(
        next.invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("attempt 1")
    );
    store
        .observe(&next, observation(SymphonyTaskStatus::Retrying), 10003)
        .unwrap();
    assert_eq!(store.job(&next.id).unwrap().retry_at, 30003);
}

#[test]
fn id_refresh_stops_a_terminal_issue_without_retiring_other_claims() {
    let root = tempfile::tempdir().unwrap();
    let plan = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo\n  auto_dispatch: true\n  active_states: [Todo, In Progress]",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &plan);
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
    seed(&store, &plan);
    let retry_id = store
        .submit_task(
            "first",
            None,
            plan.clone(),
            "First",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    let first = store.reserve(0).unwrap().remove(0);
    store
        .observe(&first, observation(SymphonyTaskStatus::Retrying), 1)
        .unwrap();
    store
        .submit_task(
            "second",
            None,
            plan.clone(),
            "Second",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
        )
        .unwrap();
    let second = store.reserve(2).unwrap().remove(0);
    let pending_id = store
        .submit_task(
            "third",
            None,
            plan.clone(),
            "Third",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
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
    seed(&store, &plan);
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
    seed(&store, &plan);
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
        .observe(&first, observation(SymphonyTaskStatus::Pending), 1)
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
fn local_commit_wakes_idle_scheduler_even_before_wait_is_polled() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("state.db")).unwrap();
    let changed = store.changed.listen();
    assert!(!store.work_due(10).unwrap());
    store
        .submit(
            "local",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Run",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let result = ash_async_utils::block_on(ash_async_utils::wait_until(
        changed,
        std::time::Instant::now() + std::time::Duration::from_secs(1),
        &ash_async_utils::CancellationSource::new().token(),
    ))
    .unwrap();
    assert_eq!(result, ash_async_utils::WaitOutcome::Ready(()));
}

#[test]
fn idle_schedule_tracks_local_and_external_commits_and_retry_deadlines() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let writer = Store::open(&path).unwrap();
    assert_eq!(
        store.idle_wait(10).unwrap(),
        std::time::Duration::from_secs(2)
    );
    assert!(!store.needs_host().unwrap());
    writer
        .submit(
            "external",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Run",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(store.needs_host().unwrap());
    assert!(store.work_due(10).unwrap());
    let job = store.reserve(10).unwrap().pop().unwrap();
    store
        .observe(&job, observation(SymphonyTaskStatus::Retrying), 20)
        .unwrap();
    let retry_at = store.job(&job.id).unwrap().retry_at;
    assert!(retry_at > 20);
    assert_eq!(
        store.idle_wait(retry_at - 1).unwrap(),
        std::time::Duration::from_millis(1)
    );
    assert!(store.work_due(retry_at).unwrap());
}

#[test]
fn scheduler_ignores_poll_timestamps_but_observes_controls_and_errors() {
    let root = tempfile::tempdir().unwrap();
    let workflow = workflow(
        &root,
        "tracker:\n  kind: github\n  provider:\n    repo: owner/repo",
    );
    let store = Store::open(&root.path().join("state.db")).unwrap();
    seed(&store, &workflow);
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
    assert_eq!(
        store.board().unwrap().workflows[0].error.as_deref(),
        Some("tracker unavailable")
    );
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_pull(&workflow.id, Some(&owner), None)
        .unwrap();
    assert!(store.board().unwrap().workflows[0].error.is_none());
    store
        .ingest(&store.workflow(&workflow.id).unwrap(), vec![], 300)
        .unwrap();
    store
        .configure_automation("pause", &owner, &workflow.id, false, None)
        .unwrap();
    let paused = store.scheduler_snapshot().unwrap();
    assert!(paused.changed_since(&failed));
    assert!(!paused.poll_due(&paused.plans[&workflow.id], u64::MAX));
    store.request_pull(&workflow.id, None, None).unwrap();
    let requested = store.scheduler_snapshot().unwrap();
    assert!(requested.changed_since(&paused));
    assert!(requested.poll_due(&requested.plans[&workflow.id], 201));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scheduler_pulls_and_dispatches_a_matching_issue_without_a_client() {
    use ash_async_utils::CancellationToken;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    struct Repository(mpsc::Sender<crate::Job>);
    #[async_trait::async_trait]
    impl crate::Executor for Repository {
        async fn review(
            &self,
            _: &Job,
            _: &Workflow,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<crate::Review, String> {
            Ok(feedback(1))
        }
        async fn poll(
            &self,
            source: &Workflow,
            _: &crate::SyncInput,
            _: &CancellationToken,
        ) -> Result<crate::IssueBatch, crate::SyncError> {
            assert_eq!(source.required_labels, ["ready"]);
            let mut ready = issue("owner/repo#1", "open", 1);
            ready.labels.push("ready".into());
            Ok(crate::IssueBatch {
                issues: vec![ready, issue("owner/repo#2", "open", 1)],
                ..Default::default()
            })
        }
        async fn advance(
            &self,
            job: &crate::Job,
            _: &CancellationToken,
        ) -> Result<Observation, String> {
            self.0.send(job.clone()).unwrap();
            Ok(Observation {
                session_id: Some(ash_protocol::SessionId::new("session").unwrap()),
                thread_id: Some(ash_protocol::ThreadId::new("thread").unwrap()),
                ..observation(SymphonyTaskStatus::Completed)
            })
        }
        async fn cleanup(&self, _: &crate::Job, _: &CancellationToken) -> Result<(), String> {
            panic!("active issues keep their working directory")
        }
        fn changed(&self) {}
        fn report_error(&self, error: &str) {
            panic!("{error}")
        }
    }

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("schedule.db");
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    let initial = Store::open(&path).unwrap();
    initial
        .request_repository_pull(
            root.path(),
            "owner/repo",
            Some(&owner),
            vec!["ready".into()],
        )
        .unwrap();
    // Finish the initial pull so only a scheduled poll can discover the issue.
    let source = initial.board().unwrap().workflows.remove(0);
    let workflow = initial.workflow(&source.id).unwrap();
    initial.ingest(&workflow, vec![], 100).unwrap();
    assert!(!initial.work_due(101).unwrap());
    drop(initial);

    let store = Arc::new(Store::open(&path).unwrap());
    let (sender, receiver) = mpsc::channel();
    let runtime = crate::Runtime::start(
        &tokio::runtime::Handle::current(),
        store.clone(),
        Arc::new(Repository(sender)),
    )
    .unwrap();
    let job = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    let repair = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    runtime.shutdown().await;
    assert_eq!(repair.id, job.id);
    assert_eq!(repair.attempt, job.attempt + 1);
    assert_eq!(repair.rework_key(), Some("revision-1"));
    assert_eq!(repair.thread_id.unwrap().as_str(), "thread");
    assert_eq!(job.project_id.as_ref(), Some(&owner));
    assert_eq!(job.issue.id, "owner/repo#1");
    assert!(
        job.invocation
            .unwrap()
            .prompt
            .starts_with("Maintain owner/repo#1")
    );
    assert_eq!(store.jobs().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_reconciles_an_uncertain_delivery_with_the_same_attempt_after_restart() {
    use ash_async_utils::CancellationToken;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    struct Uncertain {
        dispatched: mpsc::Sender<crate::Job>,
        changed: mpsc::Sender<()>,
    }
    #[async_trait::async_trait]
    impl crate::Executor for Uncertain {
        async fn review(
            &self,
            _: &Job,
            _: &Workflow,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<crate::Review, String> {
            Ok(crate::Review::Detached)
        }
        async fn poll(
            &self,
            _: &Workflow,
            _: &crate::SyncInput,
            _: &CancellationToken,
        ) -> Result<crate::IssueBatch, crate::SyncError> {
            panic!("local jobs do not poll a tracker")
        }
        async fn advance(
            &self,
            job: &crate::Job,
            _: &CancellationToken,
        ) -> Result<Observation, String> {
            self.dispatched.send(job.clone()).unwrap();
            Err("delivery uncertain".into())
        }
        async fn cleanup(&self, _: &crate::Job, _: &CancellationToken) -> Result<(), String> {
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
        .submit(
            "submit",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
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
    let runtime = crate::Runtime::start(
        &tokio::runtime::Handle::current(),
        store.clone(),
        executor.clone(),
    )
    .unwrap();
    let timeout = Duration::from_secs(3);
    let first = attempts.recv_timeout(timeout).unwrap();
    notifications.recv_timeout(timeout).unwrap(); // Reservation.
    notifications.recv_timeout(timeout).unwrap(); // Persisted delivery error.
    assert_eq!(
        store.job(&id).unwrap().error.as_deref(),
        Some("delivery uncertain")
    );
    runtime.shutdown().await;
    assert!(attempts.try_recv().is_err());

    let runtime =
        crate::Runtime::start(&tokio::runtime::Handle::current(), store, executor).unwrap();
    let replay = attempts.recv_timeout(timeout).unwrap();
    runtime.shutdown().await;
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
        .submit(
            "new",
            None,
            root.path(),
            SymphonyTemplate::Development,
            "Export",
            "Support CSV",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let planning = store.reserve(1).unwrap().remove(0);
    assert!(planning.planning());
    let prompt = &planning.invocation.as_ref().unwrap().prompt;
    assert!(prompt.starts_with("Develop ASH-"));
    assert!(prompt.contains("Break the work into ordered tasks"));
    assert!(!prompt.contains("Implement the approved plan"));
    assert!(!prompt.contains("other than the implementer"));
    assert!(!prompt.contains("merge"));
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
    let prompt = &implementation.invocation.as_ref().unwrap().prompt;
    assert!(prompt.contains("Implement the approved plan"));
    assert!(prompt.contains("other than the implementer"));
    assert!(prompt.contains("explicit human confirmation"));
    assert!(!prompt.contains("Break the work"));
    assert!(!prompt.contains("reproduce the problem"));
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
    let mut source = Workflow::builtin_local(root.path(), SymphonyTemplate::Development)
        .unwrap()
        .with_repository("owner/repo")
        .unwrap();
    source.auto_dispatch = true;
    seed(&store, &source);
    let local = store
        .submit_task(
            "local",
            None,
            source.clone(),
            "Local request",
            "",
            SymphonySubmitMode::Queue,
            crate::IssueFields::default(),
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
        interval_minutes: Some(10),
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
    assert!(!store.work_due(600099).unwrap());
    assert!(store.work_due(600100).unwrap());
    assert!(store.reserve(300100).unwrap().is_empty());
    settings.auto_dispatch = true;
    settings.interval_minutes = None;
    store
        .configure_automation("dispatch", &owner, &id, true, Some(&settings))
        .unwrap();
    assert!(!store.needs_host().unwrap());
    let workflow = store.workflow(&id).unwrap();
    store.ingest(&workflow, items.clone(), 600101).unwrap();
    store.ingest(&workflow, items, 600102).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 2);
    assert_eq!(store.reserve(600103).unwrap().len(), 1);
    assert!(store.reserve(600104).unwrap().is_empty());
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
    assert_eq!(before.required_labels, ["documentation"]);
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
    assert_eq!(
        store.workflow(id).unwrap().required_labels,
        [localized_label]
    );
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
fn repository_tasks_follow_the_same_workspace_setting_as_local_issues() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("state.db")).unwrap();
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_repository_pull(root.path(), "owner/repo", Some(&owner), vec![])
        .unwrap();
    let source = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    store
        .ingest(&source, vec![issue("one", "open", 1)], 1)
        .unwrap();
    let first = store.reserve(2).unwrap().remove(0).invocation.unwrap();
    assert_eq!(first.workspace(), DispatchWorkspace::Worktree);
    store
        .update_issue_settings("shared", Change::UseIssueWorktrees(false))
        .unwrap();
    store
        .ingest(
            &source,
            vec![issue("one", "open", 1), issue("two", "open", 2)],
            3,
        )
        .unwrap();
    let next = store.reserve(4).unwrap().remove(0).invocation.unwrap();
    assert_eq!(
        next.workspace(),
        DispatchWorkspace::Project(root.path().canonicalize().unwrap().as_path())
    );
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
            .submit(
                child,
                None,
                &folder,
                SymphonyTemplate::Maintenance,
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
    assert_eq!(original.workspace(), DispatchWorkspace::Worktree);
    assert!(original.prompt.starts_with("Maintain ASH-"));
    assert!(original.prompt.contains("reproduce the problem"));
    assert!(!original.prompt.contains("approved plan"));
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
    store
        .update_issue_settings("worktrees", Change::UseIssueWorktrees(false))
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
    assert_eq!(
        next.workspace(),
        DispatchWorkspace::Project(std::path::Path::new(&next.workflow.directory))
    );
    assert_eq!(next.issue_settings.team_id, None);
}

#[test]
fn local_work_only_continues_an_active_plan_step_and_stops_at_the_batch_limit() {
    use ash_protocol::PlanStepStatus::*;
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("state.db")).unwrap();
    let id = store
        .submit(
            "new",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Repair",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let plan = |status| ash_protocol::PlanUpdate {
        explanation: None,
        steps: vec![ash_protocol::PlanStep {
            step: "Check all formats".into(),
            status,
        }],
    };
    for turn in 1..=3 {
        let job = store.reserve(10).unwrap().remove(0);
        assert_eq!(job.turn_number, turn);
        assert_eq!(job.after_turn(None), SymphonyTaskStatus::Completed);
        assert_eq!(
            job.after_turn(Some(&plan(Completed))),
            SymphonyTaskStatus::Completed
        );
        assert_eq!(
            job.after_turn(Some(&plan(Pending))),
            SymphonyTaskStatus::Paused
        );
        let status = job.after_turn(Some(&plan(InProgress)));
        if turn < 3 {
            assert_eq!(status, SymphonyTaskStatus::Pending);
        } else {
            assert_eq!(status, SymphonyTaskStatus::Paused);
        }
        store.observe(&job, observation(status), 10).unwrap();
    }
    assert_eq!(
        store.board_job(&id).unwrap().1,
        SymphonyBoardStage::Attention
    );
    assert!(store.reserve(u64::MAX).unwrap().is_empty());
    assert!(!store.needs_host().unwrap());
}

fn review_job(store: &Store, directory: &std::path::Path) -> Job {
    let id = store
        .submit(
            "new",
            None,
            directory,
            SymphonyTemplate::Maintenance,
            "Repair",
            "Check exports",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let first = store.reserve(1).unwrap().remove(0);
    store
        .prepared(
            &first,
            ash_protocol::SessionId::new("session").unwrap(),
            ash_protocol::ThreadId::new("thread").unwrap(),
        )
        .unwrap();
    store
        .observe(&first, observation(SymphonyTaskStatus::Completed), 2)
        .unwrap();
    store.job(&id).unwrap()
}

fn feedback(index: u32) -> crate::Review {
    crate::Review::Changes {
        key: format!("revision-{index}"),
        context: format!("CI failed on {index} {{{{ issue.title }}}}"),
    }
}

#[test]
fn review_feedback_is_durable_bounded_and_reuses_the_original_session() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let mut job = review_job(&store, root.path());
    store
        .observe_review(&job, crate::Review::Waiting, 10)
        .unwrap();
    assert!(!store.work_due(1800009).unwrap());
    assert!(store.work_due(1800010).unwrap());
    let mut now = 1800010;
    for index in 1..=3 {
        job = store.job(&job.id).unwrap();
        store.observe_review(&job, feedback(index), now).unwrap();
        store.observe_review(&job, feedback(index), now).unwrap();
        let reopened = Store::open(&path).unwrap();
        let mut jobs = reopened.reserve(now).unwrap();
        assert_eq!(jobs.len(), 1);
        let repair = jobs.remove(0);
        assert_eq!(repair.session_id, job.session_id);
        assert_eq!(repair.thread_id, job.thread_id);
        assert_eq!(repair.turn_number, 1);
        assert!(reopened.rework_enabled(&repair).unwrap());
        assert!(
            repair
                .invocation
                .as_ref()
                .unwrap()
                .prompt
                .contains(&format!("CI failed on {index} {{{{ issue.title }}}}"))
        );
        reopened
            .observe(&repair, observation(SymphonyTaskStatus::Completed), now + 1)
            .unwrap();
        job = reopened.job(&repair.id).unwrap();
        assert!(job.rework_key().is_none());
        reopened
            .observe_review(&job, feedback(index), now + 2)
            .unwrap();
        assert!(reopened.reserve(u64::MAX).unwrap().is_empty());
        now += 1800002;
    }
    job = store.job(&job.id).unwrap();
    store.observe_review(&job, feedback(4), now).unwrap();
    assert_eq!(
        store.board_job(&job.id).unwrap().1,
        SymphonyBoardStage::Attention
    );
    assert!(!store.needs_host().unwrap());
}

#[test]
fn rework_settings_apply_to_existing_issues_and_survive_restart() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let job = review_job(&store, root.path());
    store
        .update_issue_settings("disable", Change::MaxReworkRounds(0))
        .unwrap();
    store.observe_review(&job, feedback(1), 10).unwrap();
    assert!(!store.needs_host().unwrap());
    assert_eq!(
        store.job(&job.id).unwrap().status,
        SymphonyTaskStatus::Completed
    );

    store
        .update_issue_settings("enable", Change::MaxReworkRounds(1))
        .unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    assert!(store.work_due(11).unwrap());
    store.observe_review(&job, feedback(1), 11).unwrap();
    let repair = store.reserve(11).unwrap().remove(0);
    assert!(store.rework_enabled(&repair).unwrap());
    store
        .observe(&repair, observation(SymphonyTaskStatus::Completed), 12)
        .unwrap();
    let completed = store.job(&job.id).unwrap();
    store.observe_review(&completed, feedback(2), 13).unwrap();
    let paused = store.job(&job.id).unwrap();
    assert_eq!(paused.status, SymphonyTaskStatus::Paused);
    assert_eq!(paused.error.as_deref(), Some("symphony.reworkLimit"));
    assert!(!store.needs_host().unwrap());
}

#[test]
fn detached_links_and_operators_win_over_outstanding_review_checks() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("state.db")).unwrap();
    let job = review_job(&store, root.path());
    store
        .observe_review(&job, crate::Review::Detached, 10)
        .unwrap();
    assert!(!store.needs_host().unwrap());
    store
        .refresh_review(job.session_id.as_ref().unwrap())
        .unwrap();
    assert!(store.work_due(11).unwrap());
    store
        .update_issue_settings("off", Change::AutoDispatch(false))
        .unwrap();
    store.observe_review(&job, feedback(1), 11).unwrap();
    assert!(!store.needs_host().unwrap());
    store
        .update_issue_settings("on", Change::AutoDispatch(true))
        .unwrap();
    store
        .control("pause", &job.id, SymphonyControl::Pause)
        .unwrap();
    store.observe_review(&job, feedback(2), 12).unwrap();
    assert!(store.reserve(u64::MAX).unwrap().is_empty());
    assert_eq!(
        store.job(&job.id).unwrap().status,
        SymphonyTaskStatus::Paused
    );
}

#[tokio::test]
async fn published_backlog_survives_filtered_sync_and_keeps_the_selected_template() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    let request = || crate::GitHubSubmission {
        labels: &[],
        command: "publish",
        project: &project,
        directory: root.path(),
        repository: "owner/repo",
        template: SymphonyTemplate::Development,
        title: "Export",
        description: "Include totals",
        mode: SymphonySubmitMode::Backlog,
    };
    let published = issue("owner/repo#7", "open", 1);
    let id = store
        .publish::<()>(request(), async || Ok(published.clone()))
        .await
        .unwrap();
    let original = store
        .workflow(&store.job(&id).unwrap().workflow_id)
        .unwrap();
    assert!(original.published_only);
    assert!(store.job(&id).unwrap().published_backlog());
    let unrelated = issue("owner/repo#8", "open", 1);
    store
        .ingest(&original, vec![published.clone(), unrelated.clone()], 1)
        .unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(
        store
            .publish::<()>(request(), async || panic!("duplicate POST"))
            .await
            .unwrap(),
        id
    );
    store
        .request_pull(&original.id, Some(&project), Some(vec!["import".into()]))
        .unwrap();
    let workflow = store.workflow(&original.id).unwrap();
    assert!(!workflow.published_only);
    store
        .ingest(&workflow, vec![published, unrelated], 2)
        .unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    assert!(store.reserve(3).unwrap().is_empty());
    assert!(store.job(&id).unwrap().published_backlog());
    store
        .control("dispatch", &id, SymphonyControl::Run)
        .unwrap();
    let job = store.reserve(4).unwrap().remove(0);
    assert_eq!(job.id, id);
    assert!(job.planning());
    assert!(
        job.invocation
            .as_ref()
            .unwrap()
            .prompt
            .contains("Develop owner/repo#7")
    );
}

#[tokio::test]
async fn ambiguous_publication_never_reposts_or_falls_back_to_a_local_issue() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    let request = || crate::GitHubSubmission {
        labels: &[],
        command: "uncertain",
        project: &project,
        directory: root.path(),
        repository: "owner/repo",
        template: SymphonyTemplate::Maintenance,
        title: "Export",
        description: "",
        mode: SymphonySubmitMode::Queue,
    };
    let store = Store::open(&path).unwrap();
    assert!(matches!(
        store
            .publish::<()>(request(), async || Err(crate::PublishError::Uncertain))
            .await,
        Err(crate::PublishError::Uncertain)
    ));
    drop(store);
    let store = Store::open(&path).unwrap();
    assert!(matches!(
        store
            .publish::<()>(request(), async || panic!("duplicate POST"))
            .await,
        Err(crate::PublishError::Uncertain)
    ));
    assert!(store.jobs().unwrap().is_empty());
    assert!(store.board().unwrap().workflows.is_empty());
}

#[test]
fn project_scope_retains_jobs_and_stops_new_dispatch_across_restart() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let id = ash_protocol::SymphonyProjectId::new("first").unwrap();
    assert!(store.project_scope().unwrap().is_empty());
    let job = store
        .submit(
            "new",
            Some(&id),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Task",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    assert!(store.project_scope().unwrap().contains("first"));
    assert!(store.set_project_included("remove", &id, false).unwrap());
    drop(store);
    let store = Store::open(&path).unwrap();
    assert!(store.project_scope().unwrap().is_empty());
    assert!(store.reserve(1).unwrap().is_empty());
    assert!(store.job(&job).is_ok());
    assert!(store.set_project_included("add", &id, true).unwrap());
    assert!(!store.set_project_included("remove", &id, false).unwrap());
    assert_eq!(store.reserve(2).unwrap()[0].id, job);
}

#[test]
fn deleting_a_project_stops_only_its_jobs_and_fences_late_work_across_restart() {
    use crate::project_catalog::Catalog;
    use crate::project_catalog::Command;
    use crate::project_catalog::ProjectDetails;
    use ash_protocol::CommandId;
    use ash_protocol::SymphonyProjectId;

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let catalog = Catalog(std::sync::Arc::new(ash_projects::ProjectCoordinator::new(
        std::sync::Arc::new(
            ash_async_utils::block_on(ash_projects::SqliteProjectStore::open(&path))
                .unwrap()
                .with_delete_hook(crate::retire_shared_project),
        ),
    )));
    let first = SymphonyProjectId::new("first").unwrap();
    let second = SymphonyProjectId::new("second").unwrap();
    catalog
        .apply(
            &first,
            &CommandId::new("create").unwrap(),
            0,
            Command::Create(ProjectDetails {
                name: "First".into(),
                description: String::new(),
                issue_team_id: None,
                source_folders: vec![root.path().into()],
                repository_urls: vec!["https://github.com/team/repo".into()],
            }),
        )
        .unwrap();
    let local = |command, owner, mode| {
        store
            .submit(
                command,
                Some(owner),
                root.path(),
                SymphonyTemplate::Maintenance,
                "Task",
                "",
                mode,
            )
            .unwrap()
    };
    let running = local("run", &first, SymphonySubmitMode::Queue);
    let backlog = local("hold", &first, SymphonySubmitMode::Backlog);
    let other = local("other", &second, SymphonySubmitMode::Backlog);
    let reserved = store.reserve(1).unwrap().remove(0);
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Running), 2)
        .unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", Some(&first), vec![])
        .unwrap();
    let source = store
        .board()
        .unwrap()
        .workflows
        .into_iter()
        .find(|source| source.repository.is_some())
        .unwrap();
    let workflow = store.workflow(&source.id).unwrap();
    let remote = issue("team/repo#1", "open", 1);
    store.ingest(&workflow, vec![remote.clone()], 3).unwrap();
    let stale_job = store
        .jobs()
        .unwrap()
        .into_iter()
        .find(|job| !job.issue.local)
        .unwrap();
    let delete = CommandId::new("delete").unwrap();
    assert!(catalog.apply(&first, &delete, 0, Command::Delete).is_err());
    assert_eq!(store.board().unwrap().jobs.len(), 4);
    catalog.apply(&first, &delete, 1, Command::Delete).unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    let board = store.board().unwrap();
    assert_eq!(board.jobs.len(), 1);
    assert_eq!(board.jobs[0].0.id, other);
    assert!(store.job(&backlog).is_err());
    assert!(store.board_job(&running).is_err());
    assert!(
        store
            .control("resume", &running, SymphonyControl::Run)
            .is_err()
    );
    assert!(
        store
            .request_repository_pull(root.path(), "team/repo", Some(&first), vec![])
            .is_err()
    );
    assert!(
        store
            .submit(
                "late",
                Some(&first),
                root.path(),
                SymphonyTemplate::Maintenance,
                "Late",
                "",
                SymphonySubmitMode::Queue
            )
            .is_err()
    );
    let stopping = store.job(&running).unwrap();
    assert_eq!(stopping.status, SymphonyTaskStatus::Stopping);
    assert_eq!(stopping.desired, SymphonyControl::Pause);
    assert!(store.needs_host().unwrap());
    store
        .observe(&reserved, observation(SymphonyTaskStatus::Retrying), 4)
        .unwrap();
    assert!(store.job(&running).is_err());
    assert!(!store.needs_host().unwrap());
    store
        .request_repository_pull(root.path(), "team/repo", Some(&second), vec![])
        .unwrap();
    store.ingest(&workflow, vec![remote.clone()], 5).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    store
        .ingest(&store.workflow(&source.id).unwrap(), vec![remote], 6)
        .unwrap();
    let imported = store.reserve(7).unwrap().remove(0);
    assert_eq!(imported.project_id, Some(second));
    assert_ne!(imported.id, stale_job.id);
}

#[tokio::test]
async fn publishing_local_preserves_running_job_and_next_pull_updates_it_in_place() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("delivery").unwrap();
    let id = store
        .submit(
            "local",
            Some(&project),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Report",
            "Show totals",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let original = store.reserve(1).unwrap().remove(0);
    let mut remote = issue("team/repo#8", "open", 1);
    remote.title = "Report".into();
    remote.description = "Show totals".into();
    let published = store
        .publish_local::<()>(&project, &id, "team/repo", async |title, body| {
            assert_eq!((title, body), ("Report", "Show totals"));
            store
                .observe(
                    &original,
                    Observation {
                        session_id: Some(ash_protocol::SessionId::new("session").unwrap()),
                        thread_id: Some(ash_protocol::ThreadId::new("thread").unwrap()),
                        turn_id: Some(ash_protocol::TurnId::new("turn").unwrap()),
                        ..observation(SymphonyTaskStatus::Running)
                    },
                    2,
                )
                .unwrap();
            Ok(remote.clone())
        })
        .await
        .unwrap();
    assert_eq!(published, id);
    let job = store.job(&id).unwrap();
    assert_eq!(job.status, SymphonyTaskStatus::Running);
    assert_eq!(job.session_id.unwrap().as_str(), "session");
    assert_eq!(job.thread_id.unwrap().as_str(), "thread");
    assert_eq!(job.turn_id.unwrap().as_str(), "turn");
    assert_eq!(job.invocation, original.invocation);
    assert_eq!(
        store
            .revalidate(&original, Some(original.issue.clone()))
            .unwrap()
            .issue,
        remote
    );
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(
        store
            .publish_local::<()>(&project, &id, "team/repo", async |_, _| panic!("duplicate"))
            .await
            .unwrap(),
        id
    );
    assert!(
        store
            .publish_local::<()>(&project, &id, "team/other", async |_, _| panic!(
                "wrong repo"
            ))
            .await
            .is_err()
    );
    let workflow = store.workflow(&job.workflow_id).unwrap();
    remote.title = "Edited remotely".into();
    store.ingest(&workflow, vec![remote.clone()], 3).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    assert_eq!(store.job(&id).unwrap().issue, remote);
}

#[tokio::test]
async fn local_publication_checks_ownership_preserves_approval_and_blocks_uncertain_retries() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("delivery").unwrap();
    let other = ash_protocol::SymphonyProjectId::new("other").unwrap();
    let id = store
        .submit(
            "local",
            Some(&project),
            root.path(),
            SymphonyTemplate::Development,
            "Issue team/repo#9",
            "",
            SymphonySubmitMode::Queue,
        )
        .unwrap();
    let planning = store.reserve(1).unwrap().remove(0);
    let turn = ash_protocol::TurnId::new("planning").unwrap();
    store
        .observe(
            &planning,
            Observation {
                turn_id: Some(turn.clone()),
                ..observation(SymphonyTaskStatus::Completed)
            },
            2,
        )
        .unwrap();
    let before = store.job(&id).unwrap();
    assert!(
        store
            .publish_local::<()>(&other, &id, "team/repo", async |_, _| panic!("foreign job"))
            .await
            .is_err()
    );
    assert!(matches!(
        store
            .publish_local(&project, &id, "team/repo", async |_, _| Err(
                crate::PublishError::Rejected(403)
            ))
            .await,
        Err(crate::PublishError::Rejected(403))
    ));
    assert_eq!(store.job(&id).unwrap(), before);
    store
        .publish_local::<()>(&project, &id, "team/repo", async |_, _| {
            Ok(issue("team/repo#9", "open", 1))
        })
        .await
        .unwrap();
    store.approve_plan("approve", &id, &turn).unwrap();
    assert!(!store.reserve(3).unwrap().remove(0).planning());
    let uncertain = store
        .submit(
            "next",
            Some(&project),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Check",
            "",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    assert!(matches!(
        store
            .publish_local::<()>(&project, &uncertain, "team/repo", async |_, _| Err(
                crate::PublishError::Uncertain
            ))
            .await,
        Err(crate::PublishError::Uncertain)
    ));
    drop(store);
    let store = Store::open(&path).unwrap();
    assert!(matches!(
        store
            .publish_local::<()>(&project, &uncertain, "team/repo", async |_, _| panic!(
                "duplicate"
            ))
            .await,
        Err(crate::PublishError::Uncertain)
    ));
    assert!(store.job(&uncertain).unwrap().issue.local);
}

#[tokio::test]
async fn publishing_completed_work_does_not_requeue_it_or_duplicate_it_in_another_folder() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("delivery").unwrap();
    let repo = "team/repo";
    let other = root.path().join("other");
    std::fs::create_dir(&other).unwrap();
    store
        .request_repository_pull(&other, repo, Some(&project), vec![])
        .unwrap();
    let other = store
        .workflow(&Workflow::builtin_github(&other, repo).unwrap().id)
        .unwrap();
    let id = store
        .submit(
            "local",
            Some(&project),
            root.path(),
            SymphonyTemplate::Maintenance,
            "Report",
            "Show totals",
            SymphonySubmitMode::Backlog,
        )
        .unwrap();
    store
        .control("complete", &id, SymphonyControl::Complete)
        .unwrap();
    let open = issue("team/repo#8", "open", 1);
    store
        .publish_local::<()>(&project, &id, repo, async |_, _| {
            store.ingest(&other, vec![open.clone()], 1).unwrap();
            Ok(open.clone())
        })
        .await
        .unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    let source = store
        .workflow(&store.job(&id).unwrap().workflow_id)
        .unwrap();
    store.ingest(&other, vec![open.clone()], 2).unwrap();
    store.ingest(&source, vec![open.clone()], 3).unwrap();
    assert_eq!(store.jobs().unwrap().len(), 1);
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Done);
    assert!(store.reserve(4).unwrap().is_empty());
    store
        .ingest(&source, vec![issue("team/repo#8", "closed", 1)], 5)
        .unwrap();
    store.ingest(&source, vec![open], 6).unwrap();
    assert_eq!(store.board_job(&id).unwrap().1, SymphonyBoardStage::Todo);
}

#[test]
fn single_issue_edits_win_over_older_polls_and_worker_reads_without_retiring_other_jobs() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("scheduler.db")).unwrap();
    let workflow = Workflow::builtin_github(root.path(), "owner/repo").unwrap();
    seed(&store, &workflow);
    let issues = vec![
        issue("owner/repo#1", "open", 1),
        issue("owner/repo#2", "open", 2),
    ];
    store.ingest(&workflow, issues.clone(), 1).unwrap();
    let jobs = store.jobs().unwrap();
    let original = &jobs[0];
    let mut updated = original.issue.clone();
    updated.title = "Edited".into();
    updated.state = "closed".into();
    assert!(store.sync_issue(original, updated.clone()).unwrap());
    store.ingest(&workflow, issues.clone(), 2).unwrap();
    let current = store
        .revalidate(original, Some(original.issue.clone()))
        .unwrap();
    assert_eq!(current.issue, updated);
    assert_eq!(
        store.board_job(&original.id).unwrap().1,
        SymphonyBoardStage::Done
    );
    assert_eq!(store.job(&jobs[1].id).unwrap(), jobs[1]);
    let next = store.workflow(&workflow.id).unwrap();
    store.ingest(&next, issues, 3).unwrap();
    assert_eq!(
        store.board_job(&original.id).unwrap().1,
        SymphonyBoardStage::Todo
    );
}

#[test]
fn reopening_before_a_running_issue_stops_waits_for_core_and_respects_manual_dispatch() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("scheduler.db")).unwrap();
    let mut workflow = Workflow::builtin_github(root.path(), "owner/repo").unwrap();
    workflow.auto_dispatch = false;
    seed(&store, &workflow);
    let open = issue("owner/repo#7", "open", 1);
    store.ingest(&workflow, vec![open.clone()], 1).unwrap();
    let id = store.jobs().unwrap()[0].id.clone();
    store.control("start", &id, SymphonyControl::Run).unwrap();
    let running = store.reserve(2).unwrap().remove(0);
    store
        .sync_issue(&running, issue("owner/repo#7", "closed", 1))
        .unwrap();
    let stopping = store.job(&id).unwrap();
    assert_eq!(stopping.status, SymphonyTaskStatus::Stopping);
    store.sync_issue(&stopping, open).unwrap();
    assert!(store.reserve(3).unwrap().is_empty());
    store
        .observe(&running, observation(SymphonyTaskStatus::Completed), 4)
        .unwrap();
    let reopened = store.job(&id).unwrap();
    assert!(!reopened.cleanup_pending);
    assert!(!reopened.tracker_retired);
    assert_eq!(reopened.status, SymphonyTaskStatus::Paused);
    assert!(store.reserve(5).unwrap().is_empty());
}

#[test]
fn local_issue_fields_survive_reopen_and_are_part_of_the_command() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler.db");
    let submit = |store: &Store, priority| {
        store.submit_with_fields(
            "with-fields",
            None,
            root.path(),
            SymphonyTemplate::Maintenance,
            "Review",
            "",
            SymphonySubmitMode::Backlog,
            crate::IssueFields {
                labels: vec!["release, blockers".into()],
                priority: Some(priority),
            },
        )
    };
    let id = submit(&Store::open(&path).unwrap(), 0).unwrap();
    let store = Store::open(&path).unwrap();
    let issue = store.job(&id).unwrap().issue;
    assert_eq!(issue.labels, ["release, blockers"]);
    assert_eq!(issue.priority, Some(0));
    assert_eq!(submit(&store, 0).unwrap(), id);
    assert!(submit(&store, 1).is_err());
}

#[test]
fn local_p0_dispatches_before_p1() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("scheduler.db")).unwrap();
    for priority in [1, 0] {
        store
            .submit_with_fields(
                &format!("priority-{priority}"),
                None,
                root.path(),
                SymphonyTemplate::Maintenance,
                "Review",
                "",
                SymphonySubmitMode::Queue,
                crate::IssueFields {
                    labels: vec![],
                    priority: Some(priority),
                },
            )
            .unwrap();
    }
    assert_eq!(store.reserve(1).unwrap()[0].issue.priority, Some(0));
}

#[test]
fn sync_checkpoint_is_atomic_with_jobs_and_survives_errors_restarts_and_duplicates() {
    let root = tempfile::tempdir().unwrap();
    let db = root.path().join("state.db");
    let store = Store::open(&db).unwrap();
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", Some(&owner), vec!["bug".into()])
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    let source = store.workflow(&id).unwrap();
    let mut first = issue("team/repo#1", "open", 1);
    first.labels.push("bug".into());
    first.updated_at = Some("2026-01-01T00:01:00Z".into());
    let mut second = issue("team/repo#2", "open", 2);
    second.labels.push("bug".into());
    let checkpoint = crate::SyncCheckpoint {
        account_id: Some("42".into()),
        since_ms: 123,
        last_full_ms: 456,
        etag: Some("cached".into()),
    };
    store
        .apply_sync(
            &source,
            crate::IssueBatch {
                issues: vec![first.clone(), second.clone()],
                checkpoint: checkpoint.clone(),
                ..Default::default()
            },
            500,
        )
        .unwrap();
    let reserved = store.reserve(501).unwrap();
    assert_eq!(reserved.len(), 2);
    let mut broken = second.clone();
    broken.title.clear();
    assert!(
        store
            .apply_sync(
                &source,
                crate::IssueBatch {
                    issues: vec![issue("team/repo#1", "closed", 1), broken],
                    missing: [second.id.clone()].into(),
                    ..Default::default()
                },
                502
            )
            .is_err()
    );
    store
        .poll_error(&id, &source.digest, "offline".into(), 503)
        .unwrap();
    drop(store);

    let store = Store::open(&db).unwrap();
    let snapshot = store.scheduler_snapshot().unwrap();
    let input = snapshot.sync_input(&snapshot.plans[&id]);
    assert_eq!(input.checkpoint, Some(checkpoint.clone()));
    assert_eq!(input.tracked, [first.id.clone(), second.id.clone()].into());
    let source = store.workflow(&id).unwrap();
    let mut stale = first.clone();
    stale.state = "closed".into();
    stale.updated_at = Some("2026-01-01T00:00:59Z".into());
    store.ingest(&source, vec![stale], 504).unwrap();
    for job in &reserved {
        assert_eq!(&store.job(&job.id).unwrap(), job);
    }
    // A changed issue may leave the label filter. The absent one is still running.
    second.labels.clear();
    for now in [505, 506] {
        store
            .apply_sync(
                &source,
                crate::IssueBatch {
                    issues: vec![second.clone()],
                    checkpoint: checkpoint.clone(),
                    ..Default::default()
                },
                now,
            )
            .unwrap();
    }
    let jobs = store.jobs().unwrap();
    assert_eq!(jobs.len(), 2);
    for job in jobs {
        if job.issue.id == second.id {
            assert_eq!(job.status, SymphonyTaskStatus::Stopping);
            assert!(!job.tracker_missing);
        } else {
            assert_eq!(job.desired, SymphonyControl::Run);
            assert_eq!(job.issue, first);
        }
    }
    store
        .request_pull(&id, Some(&owner), Some(vec!["bug".into()]))
        .unwrap();
    assert_eq!(
        store.scheduler_snapshot().unwrap().plans[&id].checkpoint,
        Some(checkpoint)
    );
    store.request_pull(&id, Some(&owner), Some(vec![])).unwrap();
    store.ingest(&source, vec![second], 507).unwrap();
    let plan = store
        .scheduler_snapshot()
        .unwrap()
        .plans
        .remove(&id)
        .unwrap();
    assert!(plan.checkpoint.is_none() && plan.pull_requested);
}

#[test]
fn profile_quota_cooldown_survives_reopen_and_a_concurrent_success() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    for repo in ["team/one", "team/two"] {
        store
            .request_repository_pull(root.path(), repo, Some(&project), vec![])
            .unwrap();
    }
    let plans = store.board().unwrap().workflows;
    let first = store.workflow(&plans[0].id).unwrap();
    let second = store.workflow(&plans[1].id).unwrap();
    let now = crate::now();
    let reset = now + 3_600_000;
    store
        .poll_error(
            &first.id,
            &first.digest,
            crate::SyncError {
                message: "symphony.pullRateLimited".into(),
                retry_at_ms: reset,
            },
            now,
        )
        .unwrap();
    store.ingest(&second, vec![], now + 1).unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    store.request_pull(&first.id, Some(&project), None).unwrap();
    let snapshot = store.scheduler_snapshot().unwrap();
    for plan in snapshot.plans.values() {
        assert!(!snapshot.poll_due(plan, reset - 1));
        assert!(snapshot.poll_due(plan, reset));
    }
    assert!(snapshot.plans[&first.id].checkpoint.is_none());
    assert!(snapshot.plans[&second.id].checkpoint.is_some());
}

#[test]
fn obsolete_intervals_are_removed_and_sources_follow_future_profile_changes() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", Some(&project), vec![])
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    store
        .mutate(|state| {
            state.issue_settings.interval_minutes = 5;
            let plan = state.workflows.get_mut(&id).unwrap();
            plan.custom_automation = true;
            plan.workflow.poll_interval_ms = 300_000;
            Ok(())
        })
        .unwrap();
    drop(store);
    ash_async_utils::block_on(async {
        sqlx::query("UPDATE symphony_state SET version=2 WHERE id=1")
            .execute(&mut *fixture(&path).lock().await)
            .await
            .unwrap()
    });
    let store = Store::open(&path).unwrap();
    let board = store.board().unwrap();
    assert_eq!(board.issue_settings.interval_minutes, 30);
    assert!(!board.workflows[0].custom_automation);
    store
        .update_issue_settings("profile", Change::IntervalMinutes(60))
        .unwrap();
    let mut options = store.workflow(&id).unwrap().automation().unwrap();
    assert_eq!(options.interval_minutes, Some(60));
    assert!(
        store
            .update_issue_settings("short", Change::IntervalMinutes(5))
            .is_err()
    );
    options.interval_minutes = Some(5);
    assert!(
        store
            .configure_automation("fast", &project, &id, true, Some(&options))
            .is_err()
    );
    options.interval_minutes = None;
    store
        .configure_automation("manual", &project, &id, true, Some(&options))
        .unwrap();
    store
        .update_issue_settings("valid", Change::IntervalMinutes(15))
        .unwrap();
    drop(store);
    let store = Store::open(&path).unwrap();
    assert_eq!(store.board().unwrap().issue_settings.interval_minutes, 15);
    let workflow = store.workflow(&id).unwrap();
    assert!(!workflow.periodic);
    assert_eq!(workflow.poll_interval_ms, 1_800_000);
}

#[test]
fn oversized_pulls_back_off_for_a_day_and_allow_a_narrower_manual_pull() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(&root.path().join("state.db")).unwrap();
    let owner = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", Some(&owner), vec![])
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    let workflow = store.workflow(&id).unwrap();
    store
        .poll_error(&id, &workflow.digest, "symphony.pullIssueLimit".into(), 100)
        .unwrap();
    let snapshot = store.scheduler_snapshot().unwrap();
    assert!(!snapshot.poll_due(&snapshot.plans[&id], 100 + 1_800_000));
    assert!(snapshot.poll_due(&snapshot.plans[&id], 100 + 86_400_000));
    store
        .request_pull(&id, Some(&owner), Some(vec!["bug".into()]))
        .unwrap();
    let snapshot = store.scheduler_snapshot().unwrap();
    assert!(snapshot.poll_due(&snapshot.plans[&id], 101));
}

#[test]
fn discarding_an_interval_preserves_dispatch_slots_and_the_sync_checkpoint() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.db");
    let store = Store::open(&path).unwrap();
    let project = ash_protocol::SymphonyProjectId::new("project").unwrap();
    store
        .update_issue_settings("valid", Change::IntervalMinutes(60))
        .unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", Some(&project), vec![])
        .unwrap();
    let id = store.board().unwrap().workflows[0].id.clone();
    let workflow = store.workflow(&id).unwrap();
    store
        .apply_sync(
            &workflow,
            crate::IssueBatch {
                issues: vec![issue("team/repo#1", "open", 1)],
                checkpoint: crate::SyncCheckpoint {
                    since_ms: 1234,
                    ..Default::default()
                },
                ..Default::default()
            },
            100,
        )
        .unwrap();
    let jobs = store.jobs().unwrap();
    store
        .mutate(|state| {
            let plan = state.workflows.get_mut(&id).unwrap();
            plan.custom_automation = true;
            plan.workflow.auto_dispatch = false;
            plan.workflow.max_concurrent_agents = 1;
            plan.workflow.poll_interval_ms = 300_000;
            Ok(())
        })
        .unwrap();
    drop(store);
    ash_async_utils::block_on(async {
        sqlx::query("UPDATE symphony_state SET version=2 WHERE id=1")
            .execute(&mut *fixture(&path).lock().await)
            .await
            .unwrap()
    });
    for _ in 0..2 {
        let store = Store::open(&path).unwrap();
        let snapshot = store.scheduler_snapshot().unwrap();
        let plan = &snapshot.plans[&id];
        assert!(plan.custom_automation);
        assert_eq!(
            plan.workflow.automation().unwrap(),
            ash_protocol::SymphonyAutomation {
                interval_minutes: Some(60),
                auto_dispatch: false,
                max_concurrent_agents: 1,
            }
        );
        assert_eq!(plan.checkpoint.as_ref().unwrap().since_ms, 1234);
        assert_eq!(store.jobs().unwrap(), jobs);
    }
}
fn fixture(path: &std::path::Path) -> ash_sqlite::Database {
    ash_async_utils::block_on(ash_sqlite::Database::open(
        path,
        ash_sqlite::SqliteDurability::Durable,
    ))
    .unwrap()
}
