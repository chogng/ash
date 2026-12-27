use super::*;
use ash_protocol::AutomationSession;

fn time(value: u64) -> UnixMillis {
    UnixMillis::new(value).unwrap()
}

fn request(directory: &Path) -> AutomationWrite {
    AutomationWrite {
        command_id: "create".into(),
        id: "daily".into(),
        expected_revision: 0,
        status: AutomationStatus::Enabled,
        definition: AutomationDefinition {
            title: "Check build".into(),
            description: None,
            prompt: "Inspect the build".into(),
            directory: directory.to_string_lossy().into_owned(),
            session: AutomationSession::New,
            model: None,
            reasoning_effort: None,
            project_id: None,
            condition: None,
            schedule: AutomationSchedule::Interval {
                range: None,
                anchor: time(60_000),
                minutes: 1,
            },
        },
    }
}

#[tokio::test]
async fn task_description_is_optional_and_preserved_in_the_run_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.db");
    let store = AutomationStore::open(&path).await.unwrap();
    let mut plan = request(dir.path());
    assert!(
        serde_json::to_value(&plan.definition)
            .unwrap()
            .get("description")
            .is_none()
    );
    plan.definition.description = Some("x".repeat(1_001));
    assert!(validate_definition(&plan.definition).is_err());
    plan.definition.description = Some("Daily build report".into());
    store.write(&plan, time(0)).await.unwrap();
    assert!(store.poll(time(59_000), time(60_000)).await.unwrap());
    drop(store);
    let reopened = AutomationStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.list().await.unwrap()[0].definition,
        plan.definition
    );
    assert_eq!(
        reopened.active_runs().await.unwrap()[0].definition,
        plan.definition
    );
}

#[tokio::test]
async fn scheduled_effort_requires_a_model_and_survives_reopening_in_the_run_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.db");
    let store = AutomationStore::open(&path).await.unwrap();
    let mut plan = request(dir.path());
    plan.definition.reasoning_effort = Some(ash_protocol::ReasoningEffort::ExtraHigh);
    assert!(matches!(
        store.write(&plan, time(0)).await,
        Err(AutomationError::Invalid(_))
    ));
    plan.definition.model = Some(ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("fixture").unwrap(),
        ash_protocol::ModelId::new("review").unwrap(),
    ));
    store.write(&plan, time(0)).await.unwrap();
    assert!(store.poll(time(59_000), time(60_000)).await.unwrap());
    drop(store);
    let reopened = AutomationStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.list().await.unwrap()[0].definition,
        plan.definition
    );
    assert_eq!(
        reopened.active_runs().await.unwrap()[0].definition,
        plan.definition
    );
}

#[tokio::test]
async fn new_sessions_can_run_with_or_without_a_project() {
    let directory = tempfile::tempdir().unwrap();
    let mut definition = request(directory.path()).definition;
    definition.directory.clear();
    validate_definition(&definition).unwrap();
    definition.directory = "relative".into();
    assert!(validate_definition(&definition).is_err());
    definition.directory = directory.path().to_string_lossy().into_owned();
    definition.project_id = Some(ash_protocol::ProjectId::new("brief").unwrap());
    validate_definition(&definition).unwrap();
    definition.session = AutomationSession::Continue {
        session_id: ash_protocol::SessionId::new("session").unwrap(),
        thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
    };
    assert!(matches!(
        validate_definition(&definition),
        Err(AutomationError::Invalid(_))
    ));
    definition.session = AutomationSession::NewChat;
    definition.directory.clear();
    validate_definition(&definition).unwrap();
}

#[tokio::test]
async fn concurrent_open_adopts_legacy_automation_plans_and_receipts() {
    let directory = tempfile::tempdir().unwrap();
    for legacy in [false, true] {
        let path = directory.path().join(format!("state-{legacy}.sqlite3"));
        let request = request(directory.path());
        let expected = if legacy {
            let store = AutomationStore::open(&path).await.unwrap();
            let plan = store.write(&request, time(0)).await.unwrap();
            drop(store);
            {
                let db = ash_sqlite::Database::open(&path, ash_sqlite::SqliteDurability::Durable)
                    .await
                    .unwrap();
                sqlx::query("DELETE FROM ash_schema_migrations WHERE component = 'automation'")
                    .execute(&mut *db.lock().await)
                    .await
                    .unwrap();
            }
            Some(plan)
        } else {
            None
        };
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    ash_async_utils::block_on(async {
                        barrier.wait();
                        let store = AutomationStore::open(&path).await.unwrap();
                        assert_eq!(store.list().await.unwrap().as_slice(), expected.as_slice());
                        if let Some(plan) = &expected {
                            assert_eq!(&store.write(&request, time(50_000)).await.unwrap(), plan);
                        }
                    })
                });
            }
        });
    }
}

#[tokio::test]
async fn writes_replay_exactly_and_reject_conflicting_commands_and_revisions() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    let original = store.write(&request, time(0)).await.unwrap();
    assert_eq!(store.write(&request, time(50_000)).await.unwrap(), original);
    request.definition.title = "Changed".into();
    assert!(matches!(
        store.write(&request, time(0)).await,
        Err(AutomationError::CommandConflict)
    ));
    request.command_id = "edit".into();
    assert!(matches!(
        store.write(&request, time(0)).await,
        Err(AutomationError::Conflict)
    ));
    request.expected_revision = original.revision;
    assert_eq!(store.write(&request, time(0)).await.unwrap().revision, 2);
}

#[tokio::test]
async fn due_run_and_next_occurrence_survive_reopening_without_duplicate_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.db");
    let store = AutomationStore::open(&path).await.unwrap();
    store.write(&request(dir.path()), time(0)).await.unwrap();
    assert!(store.poll(time(59_000), time(60_000)).await.unwrap());
    let runs = store.active_runs().await.unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(
        store.list().await.unwrap()[0].next_run_at,
        Some(time(120_000))
    );
    drop(store);
    let reopened = AutomationStore::open(&path).await.unwrap();
    assert!(!reopened.poll(time(60_000), time(60_000)).await.unwrap());
    assert_eq!(reopened.active_runs().await.unwrap(), runs);
    assert_eq!(reopened.runs("daily", 100).await.unwrap().len(), 1);
}

#[tokio::test]
async fn overlapping_and_missed_repetitions_are_recorded_without_starting_more_runs() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    store.write(&request(dir.path()), time(0)).await.unwrap();
    store.poll(time(59_000), time(60_000)).await.unwrap();
    store.poll(time(119_000), time(120_000)).await.unwrap();
    assert_eq!(store.active_runs().await.unwrap().len(), 1);
    assert_eq!(
        store.runs("daily", 100).await.unwrap()[0].status,
        AutomationRunStatus::Skipped
    );
    let mut run = store.active_runs().await.unwrap().remove(0);
    run.status = AutomationRunStatus::Completed;
    run.finished_at = Some(time(120_000));
    store.observe(&run).await.unwrap();
    store.poll(time(600_000), time(600_000)).await.unwrap();
    assert!(store.active_runs().await.unwrap().is_empty());
    assert_eq!(
        store.list().await.unwrap()[0].next_run_at,
        Some(time(660_000))
    );
}

#[tokio::test]
async fn active_runs_remain_visible_after_skipped_runs_fill_the_history_page() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    store.write(&request(dir.path()), time(0)).await.unwrap();
    store.poll(time(59_000), time(60_000)).await.unwrap();
    let mut active = store.active_runs().await.unwrap().remove(0);
    for minute in 2..=52 {
        store
            .poll(time(minute * 60_000 - 1), time(minute * 60_000))
            .await
            .unwrap();
    }
    for status in [
        AutomationRunStatus::Pending,
        AutomationRunStatus::Running,
        AutomationRunStatus::NeedsInput,
        AutomationRunStatus::Stopping,
    ] {
        active.status = status;
        store.observe(&active).await.unwrap();
        let page = store.runs("daily", 50).await.unwrap();
        assert_eq!(page.len(), 51);
        assert_eq!(page.last(), Some(&active));
        assert!(
            page[..50]
                .iter()
                .all(|run| { run.status == AutomationRunStatus::Skipped && run.id != active.id })
        );
    }
    active.status = AutomationRunStatus::Stopped;
    active.finished_at = Some(time(53 * 60_000));
    store.observe(&active).await.unwrap();
    let page = store.runs("daily", 50).await.unwrap();
    assert_eq!(page.len(), 50);
    assert!(page.iter().all(|run| run.id != active.id));
    assert_eq!(store.get_run(&active.id).await.unwrap(), active);
    assert!(store.active_runs().await.unwrap().is_empty());
    assert!(matches!(
        store.get_run("missing").await,
        Err(AutomationError::NotFound)
    ));
}

#[tokio::test]
async fn scheduled_message_delivery_fences_a_stale_send_now() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    request.definition.schedule = AutomationSchedule::Once { at: time(60_000) };
    request.definition.session = AutomationSession::Continue {
        session_id: ash_protocol::SessionId::new("session").unwrap(),
        thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
    };
    let pending = store.write(&request, time(0)).await.unwrap();
    store.poll(time(0), time(60_000)).await.unwrap();
    request.command_id = "pause-before-send".into();
    request.expected_revision = pending.revision;
    request.status = AutomationStatus::Paused;
    assert!(matches!(
        store.write(&request, time(60_001)).await,
        Err(AutomationError::Conflict)
    ));
    assert_eq!(store.runs("daily", 100).await.unwrap().len(), 1);
    assert_eq!(store.list().await.unwrap()[0].next_run_at, None);
}

#[tokio::test]
async fn overdue_once_runs_after_restart_and_does_not_repeat() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    request.definition.schedule = AutomationSchedule::Once { at: time(60_000) };
    store.write(&request, time(0)).await.unwrap();
    store.poll(time(600_000), time(600_000)).await.unwrap();
    assert_eq!(store.active_runs().await.unwrap().len(), 1);
    assert_eq!(store.list().await.unwrap()[0].next_run_at, None);
    store.poll(time(600_000), time(700_000)).await.unwrap();
    assert_eq!(store.runs("daily", 100).await.unwrap().len(), 1);
}

#[tokio::test]
async fn manual_run_replays_and_keeps_the_schedule_while_stop_survives_observation_races() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let plan = store.write(&request(dir.path()), time(0)).await.unwrap();
    let run = store
        .run_now(&plan.id, "manual", time(1_000))
        .await
        .unwrap();
    assert_eq!(
        store
            .run_now(&plan.id, "manual", time(2_000))
            .await
            .unwrap(),
        run
    );
    assert!(matches!(
        store.run_now(&plan.id, "another", time(2_000)).await,
        Err(AutomationError::Busy)
    ));
    assert_eq!(store.list().await.unwrap()[0], plan);
    store.stop_run(&run.id).await.unwrap();
    let mut observed = run;
    observed.status = AutomationRunStatus::Running;
    store.observe(&observed).await.unwrap();
    assert_eq!(
        store.active_runs().await.unwrap()[0].status,
        AutomationRunStatus::Stopping
    );
    observed.status = AutomationRunStatus::Stopped;
    observed.finished_at = Some(time(3_000));
    store.observe(&observed).await.unwrap();
    assert!(store.active_runs().await.unwrap().is_empty());
}

#[tokio::test]
async fn paused_plans_do_not_fire_and_deleted_identities_cannot_be_reused() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    request.status = AutomationStatus::Paused;
    store.write(&request, time(0)).await.unwrap();
    store.poll(time(59_000), time(60_000)).await.unwrap();
    assert!(!store.needs_host().await.unwrap());
    store.delete(&request.id, 1).await.unwrap();
    store.delete(&request.id, 1).await.unwrap();
    request.command_id = "recreate".into();
    assert!(matches!(
        store.write(&request, time(0)).await,
        Err(AutomationError::Conflict)
    ));
}

#[tokio::test]
async fn persisted_rules_are_validated_before_they_can_be_dispatched() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let plan = store.write(&request(dir.path()), time(0)).await.unwrap();
    let mut record = serde_json::to_value(plan).unwrap();
    record["definition"]["schedule"]["minutes"] = serde_json::json!(0);
    {
        sqlx::query("UPDATE automation_plans SET record = ?1")
            .bind(record.to_string())
            .execute(&mut *store.connection.lock().await)
            .await
            .unwrap();
    }
    assert!(matches!(
        store.list().await,
        Err(AutomationError::Invalid(_))
    ));
    assert!(matches!(
        store.poll(time(0), time(60_000)).await,
        Err(AutomationError::Invalid(_))
    ));
    assert!(store.active_runs().await.unwrap().is_empty());
}

fn follow_up(directory: &Path) -> AutomationWrite {
    let mut request = request(directory);
    request.definition.session = AutomationSession::Continue {
        session_id: ash_protocol::SessionId::new("session").unwrap(),
        thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
    };
    request.definition.condition = Some(ash_protocol::AutomationCondition::GitHubChecks {
        host: "github.com".into(),
        owner: "team".into(),
        repository: "repo".into(),
        number: 7,
        account_id: "account".into(),
        credential_revision: "1".into(),
        artifact_id: None,
        agent_merge: None,
    });
    request
}

#[tokio::test]
async fn provider_events_survive_restart_and_deduplicate_across_plans_and_revisions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("automation.db");
    let event = ash_protocol::AutomationEvent {
        key: "pr-head-a".into(),
        context: "diagnostics".into(),
    };
    let store = AutomationStore::open(&path).await.unwrap();
    let mut request = follow_up(directory.path());
    let plan = store.write(&request, time(0)).await.unwrap();
    let run = store.run_now(&plan.id, "first", time(1)).await.unwrap();
    assert!(store.claim_event(&run.id, event.clone()).await.unwrap());
    drop(store);
    let store = AutomationStore::open(&path).await.unwrap();
    assert_eq!(
        store.get_run(&run.id).await.unwrap().event,
        Some(event.clone())
    );
    assert!(store.claim_event(&run.id, event.clone()).await.unwrap());
    let mut settled = store.get_run(&run.id).await.unwrap();
    settled.status = AutomationRunStatus::Completed;
    settled.finished_at = Some(time(2));
    store.observe(&settled).await.unwrap();
    request.command_id = "second-plan".into();
    request.id = "other-window".into();
    store.write(&request, time(3)).await.unwrap();
    let duplicate = store.run_now(&request.id, "second", time(3)).await.unwrap();
    assert!(
        !store
            .claim_event(&duplicate.id, event.clone())
            .await
            .unwrap()
    );
    request.id = plan.id.clone();
    request.command_id = "edit-plan".into();
    request.expected_revision = plan.revision;
    store.write(&request, time(3)).await.unwrap();
    let edited = store.run_now(&plan.id, "edited", time(4)).await.unwrap();
    assert!(!store.claim_event(&edited.id, event).await.unwrap());
    assert!(
        store
            .claim_event(
                &edited.id,
                ash_protocol::AutomationEvent {
                    key: "pr-head-b".into(),
                    context: "new diagnostics".into(),
                }
            )
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn stopping_or_pausing_fences_dispatch_even_after_an_event_was_reserved() {
    for pause in [false, true] {
        let directory = tempfile::tempdir().unwrap();
        let store = AutomationStore::open(&directory.path().join("automation.db"))
            .await
            .unwrap();
        let mut request = follow_up(directory.path());
        let plan = store.write(&request, time(0)).await.unwrap();
        let run = store.run_now(&plan.id, "run", time(1)).await.unwrap();
        assert!(
            store
                .claim_event(
                    &run.id,
                    ash_protocol::AutomationEvent {
                        key: "pr-head".into(),
                        context: "diagnostics".into(),
                    }
                )
                .await
                .unwrap()
        );
        if pause {
            request.expected_revision = plan.revision;
            request.command_id = "pause".into();
            request.status = AutomationStatus::Paused;
            store.write(&request, time(2)).await.unwrap();
        } else {
            store.stop_run(&run.id).await.unwrap();
        }
        assert_eq!(
            store.get_run(&run.id).await.unwrap().status,
            AutomationRunStatus::Stopping
        );
        assert_eq!(
            store
                .dispatch_if_current(&run.id, async || panic!("revoked dispatch"))
                .await
                .unwrap(),
            None::<()>
        );
        assert!(
            !store
                .claim_event(
                    &run.id,
                    ash_protocol::AutomationEvent {
                        key: "another-head".into(),
                        context: "late observation".into(),
                    }
                )
                .await
                .unwrap()
        );
    }
}

#[tokio::test]
async fn older_clients_cannot_turn_a_conditional_plan_into_an_unconditional_schedule() {
    let directory = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&directory.path().join("automation.db"))
        .await
        .unwrap();
    let mut request = follow_up(directory.path());
    let plan = store.write(&request, time(0)).await.unwrap();
    request.command_id = "old-client-edit".into();
    request.expected_revision = plan.revision;
    request.definition.condition = None;
    assert!(matches!(
        store.write(&request, time(1)).await,
        Err(AutomationError::Invalid(_))
    ));
    assert_eq!(store.list().await.unwrap(), [plan]);
}

#[tokio::test]
async fn manual_plans_only_run_on_request() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    request.definition.schedule = AutomationSchedule::Manual;
    let plan = store.write(&request, time(0)).await.unwrap();
    assert_eq!(plan.next_run_at, None);
    assert!(!store.poll(time(0), time(100_000)).await.unwrap());
    store
        .run_now(&plan.id, "manual", time(100_001))
        .await
        .unwrap();
    assert_eq!(store.active_runs().await.unwrap().len(), 1);
}

#[tokio::test]
async fn late_poll_skips_a_trigger_outside_its_range() {
    let dir = tempfile::tempdir().unwrap();
    let store = AutomationStore::open(&dir.path().join("state.db"))
        .await
        .unwrap();
    let mut request = request(dir.path());
    request.definition.schedule = AutomationSchedule::Interval {
        anchor: time(86_399_000),
        minutes: 1,
        range: Some(ash_protocol::AutomationDateRange {
            timezone: "UTC".into(),
            starts_on: None,
            ends_on: Some("1970-01-01".into()),
        }),
    };
    let plan = store.write(&request, time(0)).await.unwrap();
    assert!(
        store
            .poll(time(86_398_000), time(86_400_000))
            .await
            .unwrap()
    );
    assert_eq!(
        store.runs(&plan.id, 1).await.unwrap()[0].status,
        AutomationRunStatus::Skipped
    );
    assert_eq!(store.list().await.unwrap()[0].next_run_at, None);
}

#[tokio::test]
async fn workflow_admission_serializes_stop_pause_and_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.db");
    let store = AutomationStore::open(&path).await.unwrap();
    let mut plan = request(dir.path());
    plan.definition.directory.clear();
    plan.definition.session = AutomationSession::Workflow {
        workflow_id: ash_protocol::WorkflowId::new("release").unwrap(),
        destination: None,
    };
    assert!(!AutomationScope::CodeOnly.allows(&plan.definition.session));
    assert!(!AutomationScope::Profile.allows(&plan.definition.session));
    let mut bad = plan.clone();
    bad.definition.directory = dir.path().display().to_string();
    assert!(validate_definition(&bad.definition).is_err());
    bad.definition.directory.clear();
    bad.definition.session = serde_json::from_value(serde_json::json!({
        "type":"workflow", "workflowId":"release",
        "destination":{"type":"append","sessionId":"another","threadId":"another"}
    }))
    .unwrap();
    assert!(validate_definition(&bad.definition).is_err());
    store.write(&plan, time(1)).await.unwrap();
    assert!(
        store
            .run_now_scoped("daily", "legacy", time(2), AutomationScope::Profile)
            .await
            .is_err()
    );
    let run = store
        .run_now_scoped("daily", "first", time(3), AutomationScope::WithWorkflows)
        .await
        .unwrap();
    store.stop_run(&run.id).await.unwrap();
    assert_eq!(
        store.admit_workflow(&run.id, time(4)).await.unwrap().status,
        AutomationRunStatus::Stopped
    );
    store.poll(time(59_999), time(60_000)).await.unwrap();
    let due = store.active_runs().await.unwrap().pop().unwrap();
    plan.status = AutomationStatus::Paused;
    plan.command_id = "pause".into();
    plan.expected_revision = 1;
    store.write(&plan, time(60_001)).await.unwrap();
    assert_eq!(
        store
            .admit_workflow(&due.id, time(60_002))
            .await
            .unwrap()
            .status,
        AutomationRunStatus::Skipped
    );
    let run = store
        .run_now_scoped(
            "daily",
            "second",
            time(60_003),
            AutomationScope::WithWorkflows,
        )
        .await
        .unwrap();
    let accepted = store.admit_workflow(&run.id, time(60_004)).await.unwrap();
    assert_eq!(accepted.status, AutomationRunStatus::Running);
    assert_eq!(store.stop_run(&run.id).await.unwrap(), accepted);
    drop(store);
    let store = AutomationStore::open(&path).await.unwrap();
    assert_eq!(
        store.admit_workflow(&run.id, time(65_000)).await.unwrap(),
        accepted
    );
}
