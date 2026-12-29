use crate::*;
use serde_json::json;
use uuid::Uuid;

fn scope() -> LearningSpace {
    LearningSpace {
        mode: LearningMode::Code,
        project: None,
    }
}

fn settings() -> LearningPolicy {
    LearningPolicy {
        recall: true,
        organize: true,
        maintain_memory: true,
        suggest_skills: true,
        daily_calls: 12,
        idle_minutes: 30,
    }
}

fn request(space: &LearningSpace, revision: u32, action: LearningAction) -> LearningWriteParams {
    LearningWriteParams {
        space: space.clone(),
        command_id: CommandId::new(Uuid::new_v4().to_string()).unwrap(),
        expected_revision: revision,
        action,
    }
}

async fn store() -> (tempfile::TempDir, LearningStore) {
    let temp = tempfile::tempdir().unwrap();
    let db = LearningStore::open(&temp.path().join("learning.sqlite"))
        .await
        .unwrap();
    (temp, db)
}

async fn setup() -> (tempfile::TempDir, LearningStore) {
    let (temp, db) = store().await;
    db.write(&request(
        &scope(),
        0,
        LearningAction::Configure { policy: settings() },
    ))
    .await
    .unwrap();
    (temp, db)
}

async fn view(db: &LearningStore, space: &LearningSpace, id: Option<String>) -> LearningView {
    db.view(&LearningReadParams {
        space: space.clone(),
        query: String::new(),
        page: id,
        revision: None,
        offset: 0,
    })
    .await
    .unwrap()
}

fn save(id: Option<String>, body: &str) -> LearningAction {
    LearningAction::Save {
        origin: None,
        id,
        title: "Release guide".into(),
        collection: "Guides".into(),
        body: body.into(),
        links: vec![],
    }
}

fn reference(rev: u32) -> LearningReference {
    LearningReference {
        source: "knowledge".into(),
        reference: "knowledge:abc".into(),
        revision: rev.to_string(),
        loaded: true,
        cited: true,
    }
}

async fn record(db: &LearningStore, num: u32) -> bool {
    let mut skipped = reference(99);
    skipped.loaded = false;
    skipped.cited = false;
    db.record(
        &scope(),
        CompletedWork {
            policy_revision: 1,
            session: &SessionId::new("session").unwrap(),
            thread: &ThreadId::new("thread").unwrap(),
            turn: &TurnId::new(format!("turn-{num}")).unwrap(),
            previous: None,
            sequence: num.into(),
            query: "release checklist",
            references: vec![reference(1), skipped],
        },
    )
    .await
    .unwrap()
}

fn observations(job: &LearningJob) -> Vec<Observation> {
    job.items
        .iter()
        .map(|w| Observation {
            work: w.id,
            user_item: "user-item".into(),
            user: format!("Please always use Markdown for release {}", w.id),
            answer: "Done".into(),
            followup: "That guide helped.".into(),
            successful_checks: 1,
            failed_checks: 0,
        })
        .collect()
}

async fn claim(db: &LearningStore) -> LearningJob {
    db.claim(now_ms() + 31 * MINUTE).await.unwrap().unwrap()
}

async fn plan(db: &LearningStore, job: &LearningJob, output: serde_json::Value) -> LearningPlan {
    let review = db
        .review(job, observations(job), Some(vec![]), vec![])
        .await
        .unwrap();
    review.plan(job, &output.to_string()).unwrap()
}

fn draft(tasks: &[i64]) -> serde_json::Value {
    json!({"pages":[{"tasks":tasks,"title":"Release guide","body":"Check release notes and examples.","reason":"Repeated checks","collection":"Guides","confirmed":true}]})
}

#[tokio::test]
async fn defaults_ignore_work_and_command_receipts_require_exact_replays() {
    let (_temp, db) = store().await;
    assert!(!record(&db, 1).await);
    assert_eq!(view(&db, &scope(), None).await.queued, 0);
    let mut req = request(&scope(), 0, save(None, "Write release notes."));
    let receipt = db.write(&req).await.unwrap();
    assert_eq!(receipt, db.write(&req).await.unwrap());
    req.action = save(None, "Changed");
    assert!(matches!(db.write(&req).await, Err(LearningError::Conflict)));
    assert!(db.recall(&scope(), "release").await.unwrap().is_empty());
    assert_eq!(view(&db, &scope(), None).await.total, 1);
}

#[tokio::test]
async fn user_changes_are_protected_and_links_are_explicit_and_revocable() {
    let (_temp, db) = setup().await;
    let id = db
        .write(&request(&scope(), 0, save(None, "Write release notes.")))
        .await
        .unwrap()
        .page
        .unwrap();
    let chat = LearningSpace {
        mode: LearningMode::Chat,
        project: Some(ProjectId::new("p").unwrap()),
    };
    db.write(&request(
        &chat,
        0,
        LearningAction::Configure { policy: settings() },
    ))
    .await
    .unwrap();
    assert!(db.recall(&chat, "release").await.unwrap().is_empty());
    db.write(&request(
        &scope(),
        1,
        LearningAction::Connect {
            id: id.clone(),
            destination: chat.clone(),
            connected: true,
        },
    ))
    .await
    .unwrap();
    assert_eq!(db.recall(&chat, "release").await.unwrap()[0].space, scope());
    let destination = view(&db, &chat, None).await;
    assert_eq!(destination.total, 0);
    assert_eq!(destination.connected.len(), 1);
    assert_eq!(destination.connected[0].page, id);
    db.write(&request(
        &scope(),
        1,
        LearningAction::Connect {
            id: id.clone(),
            destination: chat.clone(),
            connected: false,
        },
    ))
    .await
    .unwrap();
    assert!(db.recall(&chat, "release").await.unwrap().is_empty());
    assert!(view(&db, &chat, None).await.connected.is_empty());
    db.write(&request(
        &scope(),
        1,
        LearningAction::Connect {
            id: id.clone(),
            destination: chat.clone(),
            connected: true,
        },
    ))
    .await
    .unwrap();
    assert!(record(&db, 1).await);
    let job = claim(&db).await;
    let change = plan(&db, &job, draft(&[job.items[0].id])).await;
    db.finish(&job, &change, 0).await.unwrap();
    let old = view(&db, &scope(), Some(id.clone())).await.page.unwrap();
    assert_eq!(old.content.body, "Write release notes.");
    assert!(old.suggestion.is_some());
    assert!(
        db.write(&request(
            &scope(),
            1,
            LearningAction::Accept {
                id: id.clone(),
                pending: false
            }
        ))
        .await
        .is_err()
    );
    db.write(&request(
        &scope(),
        1,
        LearningAction::Accept {
            id: id.clone(),
            pending: true,
        },
    ))
    .await
    .unwrap();
    assert!(
        db.write(&request(&scope(), 1, save(Some(id.clone()), "stale")))
            .await
            .is_err()
    );
    db.write(&request(
        &scope(),
        2,
        LearningAction::Restore {
            id: id.clone(),
            revision: 1,
        },
    ))
    .await
    .unwrap();
    let restored = view(&db, &scope(), Some(id.clone())).await.page.unwrap();
    assert_eq!(restored.content, old.content);
    assert_eq!(restored.history.len(), 3);
    db.write(&request(&scope(), 3, LearningAction::Archive { id }))
        .await
        .unwrap();
    assert!(db.recall(&chat, "release").await.unwrap().is_empty());
    assert!(view(&db, &chat, None).await.connected.is_empty());
}

#[tokio::test]
async fn lease_survives_restart_and_cancellation_invalidates_writes() {
    let (temp, db) = setup().await;
    assert!(record(&db, 1).await);
    assert!(!record(&db, 1).await);
    assert!(db.claim(now_ms()).await.unwrap().is_none());
    let job = claim(&db).await;
    drop(db);
    let db = LearningStore::open(&temp.path().join("learning.sqlite"))
        .await
        .unwrap();
    assert!(db.claim(now_ms() + 32 * MINUTE).await.unwrap().is_none());
    let next = db.claim(now_ms() + 45 * MINUTE).await.unwrap().unwrap();
    assert!(!db.valid(&job).await.unwrap());
    db.write(&request(&scope(), 1, LearningAction::Cancel))
        .await
        .unwrap();
    assert!(!db.valid(&next).await.unwrap());
    assert!(db.finish(&next, &LearningPlan::default(), 0).await.is_err());
    assert!(db.claim(now_ms() + DAY).await.unwrap().is_none());
    db.write(&request(&scope(), 1, LearningAction::Organize))
        .await
        .unwrap();
    let mut manual = db.claim(now_ms()).await.unwrap().unwrap();
    assert!(manual.manual);
    for _ in 0..12 {
        assert!(db.reserve_call(&mut manual).await.unwrap());
    }
    assert!(!db.reserve_call(&mut manual).await.unwrap());
    db.interrupt(&manual, Interruption::Budget).await.unwrap();
    let state = view(&db, &scope(), None).await;
    assert_eq!(state.queued, 1);
    assert_eq!(state.calls_today, 12);
    assert_eq!(state.activity[0].outcome, LearningOutcome::BudgetReached);
}

#[tokio::test]
async fn deleted_content_and_unverified_sources_never_reappear() {
    let (_temp, db) = setup().await;
    let id = db
        .write(&request(&scope(), 0, save(None, "private")))
        .await
        .unwrap()
        .page
        .unwrap();
    record(&db, 1).await;
    let first = claim(&db).await;
    let change = plan(&db, &first, draft(&[1])).await;
    db.write(&request(&scope(), 1, LearningAction::Remove { id }))
        .await
        .unwrap();
    assert!(db.finish(&first, &change, 0).await.is_err());
    let retry = claim(&db).await;
    let mut output = draft(&[1]);
    output["pages"]
        .as_array_mut()
        .unwrap()
        .push(json!({"tasks":[777],"title":"Unverified","collection":"","body":"x","reason":"x","confirmed":true}));
    let change = plan(&db, &retry, output).await;
    assert_eq!(db.finish(&retry, &change, 0).await.unwrap().pages, 0);
    assert_eq!(view(&db, &scope(), None).await.total, 0);
}

#[tokio::test]
async fn credit_is_topic_and_revision_specific_and_does_not_count_omitted_context() {
    let (_temp, db) = setup().await;
    for n in 1..=2 {
        record(&db, n).await;
        let job = claim(&db).await;
        let output = json!({"assessments":[
            {"task":n,"index":0,"applied":true,"verdict":"helpful","quote":"That guide helped."},
            {"task":n,"index":1,"applied":true,"verdict":"harmful","quote":"That guide helped."}]});
        let change = plan(&db, &job, output).await;
        db.finish(&job, &change, 0).await.unwrap();
        let scores = db
            .adjustments(&scope(), "release", &[reference(1), reference(2)])
            .await
            .unwrap();
        assert_eq!(scores, if n == 1 { vec![0, 0] } else { vec![2, 0] });
    }
    assert_eq!(
        db.adjustments(&scope(), "cats", &[reference(1)])
            .await
            .unwrap(),
        vec![0]
    );
    let metrics = view(&db, &scope(), None).await.metrics;
    assert_eq!(
        (
            metrics.retrieved,
            metrics.exposures,
            metrics.helpful,
            metrics.harmful
        ),
        (4, 2, 2, 0)
    );
    db.feedback(
        &scope(),
        &LearningFeedbackParams {
            command_id: CommandId::new("vote-1").unwrap(),
            session: SessionId::new("session").unwrap(),
            item: "answer".into(),
            thread: ThreadId::new("thread").unwrap(),
            turn: TurnId::new("turn-1").unwrap(),
            vote: LearningVote::Down,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        db.adjustments(&scope(), "release", &[reference(1)])
            .await
            .unwrap(),
        vec![0]
    );
    let updated = view(&db, &scope(), None).await;
    assert_eq!(
        (
            updated.metrics.down,
            updated.metrics.helpful,
            updated.queued
        ),
        (1, 1, 1)
    );
}

#[tokio::test]
async fn memories_require_exact_user_quotes_and_an_authorized_snapshot() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let job = claim(&db).await;
    let output = json!({"memories":[{"title":"Format","body":"Use Markdown","quote":"always use Markdown","task":1},
        {"title":"Imagined","body":"Never write prose","quote":"never write prose","task":1}]})
    .to_string();
    for memories in [
        None,
        Some(vec![MemorySnapshot {
            identity: "format".into(),
            impact: LearningImpact::default(),
            title: "Format".into(),
            body: "Use plain text".into(),
            revision: 4,
            user_owned: true,
            partial: false,
        }]),
        Some(vec![MemorySnapshot {
            identity: "format".into(),
            impact: LearningImpact::default(),
            title: "Format".into(),
            body: "Use plain text".into(),
            revision: 4,
            user_owned: false,
            partial: true,
        }]),
    ] {
        let review = db
            .review(&job, observations(&job), memories, vec![])
            .await
            .unwrap();
        assert!(review.plan(&job, &output).unwrap().memories.is_empty());
    }
    let review = db
        .review(&job, observations(&job), Some(vec![]), vec![])
        .await
        .unwrap();
    let plan = review.plan(&job, &output).unwrap();
    assert_eq!(plan.memories.len(), 1);
    assert_eq!(plan.memories[0].revision, 0);
    assert!(review.plan(&job, "{\"action\":\"delete\"}").is_err());
}

fn method(tasks: &[i64]) -> serde_json::Value {
    json!({"skills":[{"title":"release-review","body":"Check the changes, verify the notes and report omissions.",
    "description":"Review release notes and highlight omissions. Skip story writing.",
    "tasks":tasks,"reason":"A repeated validated procedure","cases":[
        {"request":"Check the draft announcement","should_trigger":true,"criterion":"Review changes"},
        {"request":"Write a short story","should_trigger":false,"criterion":"Do not add release checks"},
        {"request":"Review new release text","should_trigger":true,"criterion":"Report omissions"}
    ]}]})
}

fn simulate(experiment: &SkillExperiment, misfire: bool) -> LearningEvaluation {
    let mut answers = Vec::new();
    for input in experiment.trial_inputs() {
        let trial: serde_json::Value = serde_json::from_str(&input).unwrap();
        assert!(!input.contains("should_trigger"));
        assert!(!input.contains("criterion"));
        let candidate = !trial["method"].is_null();
        let response = (0..3)
            .map(|i| json!({"trigger":candidate && (i!=1 || misfire),"answer":if candidate{"correct"}else{"partial"}}))
            .collect::<Vec<_>>();
        answers.push(
            experiment
                .parse_trial(&serde_json::to_string(&response).unwrap())
                .unwrap(),
        );
    }
    let blinded: serde_json::Value =
        serde_json::from_str(&experiment.grading_input(&answers).unwrap()).unwrap();
    let grades = blinded
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            let passed = case["answers"]
                .as_array()
                .unwrap()
                .iter()
                .map(|text| text == "correct")
                .collect::<Vec<_>>();
            json!({"passed":passed,"reason":"Checked against the supplied criterion"})
        })
        .collect::<Vec<_>>();
    experiment
        .grade(
            "test".into(),
            &answers,
            &serde_json::to_string(&grades).unwrap(),
        )
        .unwrap()
}

#[tokio::test]
async fn skill_requires_repeated_success_blind_gain_and_explicit_approval() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    record(&db, 2).await;
    let job = claim(&db).await;
    assert!(plan(&db, &job, method(&[1])).await.experiment.is_none());
    assert!(plan(&db, &job, method(&[1, 1])).await.experiment.is_none());
    let mut candidate = plan(&db, &job, method(&[1, 2])).await;
    let experiment = candidate.experiment.as_ref().unwrap();
    let failed = simulate(experiment, true);
    assert!(!failed.passed);
    let evaluation = simulate(experiment, false);
    assert!(evaluation.passed);
    assert!(
        evaluation
            .checks
            .iter()
            .all(|c| c.previous.is_none() && c.previous_triggered.is_none())
    );
    candidate.evaluation(evaluation);
    db.finish(&job, &candidate, 0).await.unwrap();
    let state = view(&db, &scope(), None).await;
    let suggested = &state.pages[0];
    assert_eq!(suggested.status, LearningStatus::Suggested);
    assert!(db.enabled_skills(&scope()).await.unwrap().is_empty());
    let id = suggested.id.clone();
    db.write(&request(
        &scope(),
        1,
        LearningAction::Accept {
            id: id.clone(),
            pending: false,
        },
    ))
    .await
    .unwrap();
    assert_eq!(db.enabled_skills(&scope()).await.unwrap().len(), 1);
    record(&db, 3).await;
    let upgrade_job = claim(&db).await;
    let mut output = method(&[2, 3]);
    output["skills"][0]["target"] = json!(id);
    output["skills"][0]["body"] = json!("New method");
    let mut upgrade = plan(&db, &upgrade_job, output).await;
    let experiment = upgrade.experiment.as_ref().unwrap();
    assert_eq!(experiment.trial_inputs().len(), 3);
    let no_gain = simulate(experiment, false);
    assert!(!no_gain.passed);
    assert!(
        no_gain
            .checks
            .iter()
            .all(|c| c.previous.is_some() && c.previous_triggered.is_some())
    );
    upgrade.evaluation(no_gain);
    db.finish(&upgrade_job, &upgrade, 0).await.unwrap();
    assert!(
        db.write(&request(
            &scope(),
            2,
            LearningAction::Accept {
                id: id.clone(),
                pending: true
            }
        ))
        .await
        .is_err()
    );
    assert_eq!(db.enabled_skills(&scope()).await.unwrap()[0].0.revision, 2);
    db.write(&request(
        &scope(),
        2,
        LearningAction::Dismiss { id: id.clone() },
    ))
    .await
    .unwrap();
    db.write(&request(
        &scope(),
        3,
        LearningAction::Archive { id: id.clone() },
    ))
    .await
    .unwrap();
    assert!(db.enabled_skills(&scope()).await.unwrap().is_empty());
    db.write(&request(
        &scope(),
        4,
        LearningAction::Restore { id, revision: 2 },
    ))
    .await
    .unwrap();
    assert_eq!(db.enabled_skills(&scope()).await.unwrap()[0].0.revision, 5);
}

#[tokio::test]
async fn tentative_pages_require_review_and_disabling_discards_pending_work() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let job = claim(&db).await;
    let proposal = plan(&db, &job, draft(&[1])).await;
    db.finish(&job, &proposal, 0).await.unwrap();
    assert_eq!(
        view(&db, &scope(), None).await.pages[0].status,
        LearningStatus::Exploring
    );
    assert!(db.recall(&scope(), "release").await.unwrap().is_empty());
    record(&db, 2).await;
    let second = claim(&db).await;
    let settings = LearningPolicy {
        organize: false,
        maintain_memory: false,
        suggest_skills: false,
        ..settings()
    };
    db.write(&request(
        &scope(),
        1,
        LearningAction::Configure { policy: settings },
    ))
    .await
    .unwrap();
    assert!(!db.valid(&second).await.unwrap());
    assert_eq!(view(&db, &scope(), None).await.queued, 0);
    db.forget_session(&SessionId::new("session").unwrap())
        .await
        .unwrap();
    assert_eq!(
        view(&db, &scope(), None).await.metrics,
        LearningMetrics::default()
    );
}

#[tokio::test]
async fn adjacent_correction_reopens_prior_evidence_only_once() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let first = claim(&db).await;
    db.finish(&first, &plan(&db, &first, json!({})).await, 0)
        .await
        .unwrap();
    let session = SessionId::new("session").unwrap();
    let thread = ThreadId::new("thread").unwrap();
    let turn = TurnId::new("turn-2").unwrap();
    let previous = TurnId::new("turn-1").unwrap();
    let followup = || CompletedWork {
        policy_revision: 1,
        session: &session,
        thread: &thread,
        turn: &turn,
        previous: Some(&previous),
        sequence: 2,
        query: "That checklist is outdated.",
        references: vec![],
    };
    assert!(db.record(&scope(), followup()).await.unwrap());
    assert!(!db.record(&scope(), followup()).await.unwrap());
    let job = claim(&db).await;
    assert_eq!(job.items.iter().filter(|i| i.pending).count(), 2);
    assert_eq!(job.items[0].followup, Some(turn.clone()));
    let mut tasks = observations(&job);
    tasks[0].followup = "That checklist is outdated.".into();
    let review = db.review(&job, tasks, None, vec![]).await.unwrap();
    let proposal = review
        .plan(
            &job,
            &json!({"assessments":[{"task":1,"index":0,"applied":true,"verdict":"harmful","quote":"checklist is outdated"}]}).to_string(),
        )
        .unwrap();
    db.finish(&job, &proposal, 0).await.unwrap();
    let state = view(&db, &scope(), None).await;
    assert_eq!(
        (
            state.metrics.corrections,
            state.metrics.harmful,
            state.queued
        ),
        (1, 1, 0)
    );
    assert!(!db.record(&scope(), followup()).await.unwrap());
    assert_eq!(view(&db, &scope(), None).await.queued, 0);
}

#[tokio::test]
async fn skill_budget_defers_only_comparison_evidence_across_restart() {
    let (temp, db) = setup().await;
    record(&db, 1).await;
    record(&db, 2).await;
    let job = claim(&db).await;
    let mut output = method(&[1, 2]);
    output["pages"] = draft(&[1, 2])["pages"].clone();
    output["assessments"] = json!([{"task":1,"index":0,"applied":true,"verdict":"helpful","quote":"That guide helped."}]);
    let mut candidate = plan(&db, &job, output.clone()).await;
    assert_eq!(candidate.experiment.as_ref().unwrap().calls_required(), 3);
    candidate.defer_experiment(Interruption::Budget);
    let activity = db.finish(&job, &candidate, 0).await.unwrap();
    assert_eq!(
        (activity.outcome, activity.pages, activity.skills),
        (LearningOutcome::BudgetReached, 1, 0)
    );
    assert_eq!(view(&db, &scope(), None).await.queued, 2);
    drop(db);
    let db = LearningStore::open(&temp.path().join("learning.sqlite"))
        .await
        .unwrap();
    assert!(db.claim(now_ms()).await.unwrap().is_none());
    let next = db.claim(now_ms() + DAY).await.unwrap().unwrap();
    assert!(next.skill_only);
    assert!(!next.policy.organize && !next.policy.maintain_memory);
    let mut proposal = plan(&db, &next, output).await;
    proposal.evaluation(simulate(proposal.experiment.as_ref().unwrap(), false));
    let activity = db.finish(&next, &proposal, 0).await.unwrap();
    assert_eq!((activity.pages, activity.skills), (0, 1));
    let state = view(&db, &scope(), None).await;
    assert_eq!(
        (state.metrics.helpful, state.total, state.queued),
        (1, 2, 0)
    );
}

#[tokio::test]
async fn text_copies_keep_provenance_without_creating_a_live_binding() {
    let (_temp, db) = store().await;
    let origin = LearningOrigin {
        kind: LearningOriginKind::Asset,
        id: "source-item".into(),
        title: "Release notes".into(),
    };
    let mut copy = save(None, "Snapshot");
    let LearningAction::Save {
        origin: metadata, ..
    } = &mut copy
    else {
        unreachable!()
    };
    *metadata = Some(origin.clone());
    let id = db
        .write(&request(&scope(), 0, copy))
        .await
        .unwrap()
        .page
        .unwrap();
    db.write(&request(&scope(), 1, save(Some(id.clone()), "Edited copy")))
        .await
        .unwrap();
    let current = view(&db, &scope(), Some(id)).await.page.unwrap();
    assert_eq!(current.content.origin, Some(origin));
    assert_eq!(current.content.body, "Edited copy");
    let mut invalid = save(None, "Invalid");
    let LearningAction::Save {
        origin: metadata, ..
    } = &mut invalid
    else {
        unreachable!()
    };
    *metadata = Some(LearningOrigin {
        kind: LearningOriginKind::ProjectText,
        id: "id".into(),
        title: "Cross-project".into(),
    });
    assert!(matches!(
        db.write(&request(&scope(), 0, invalid)).await,
        Err(LearningError::Invalid)
    ));
}

#[test]
fn credential_markers_do_not_discard_regular_task_identifiers() {
    assert_eq!(excerpt("task-12345", 20), "task-12345");
    assert_eq!(excerpt("example sk-supersecretplaceholder", 10), "");
    assert_eq!(excerpt("prefix password=abcdef", 3), "");
}

#[tokio::test]
async fn corroboration_promotes_an_unchanged_draft_but_not_a_repeated_prompt() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let first = claim(&db).await;
    db.finish(&first, &plan(&db, &first, draft(&[1])).await, 0)
        .await
        .unwrap();
    let id = view(&db, &scope(), None).await.pages[0].id.clone();
    record(&db, 2).await;
    let second = claim(&db).await;
    let mut inputs = observations(&second);
    inputs[0].user = inputs[1].user.clone();
    let review = db.review(&second, inputs, None, vec![]).await.unwrap();
    let same = review.plan(&second, &draft(&[1, 2]).to_string()).unwrap();
    db.finish(&second, &same, 0).await.unwrap();
    let current = view(&db, &scope(), Some(id.clone())).await.page.unwrap();
    assert_eq!(current.summary.revision, 1);
    assert_eq!(current.summary.status, LearningStatus::Exploring);

    record(&db, 3).await;
    let third = claim(&db).await;
    db.finish(&third, &plan(&db, &third, draft(&[1, 3])).await, 0)
        .await
        .unwrap();
    let current = view(&db, &scope(), Some(id)).await.page.unwrap();
    assert_eq!(current.summary.revision, 2);
    assert_eq!(current.summary.status, LearningStatus::Current);
    assert_eq!(current.content.sources.len(), 2);
    assert_eq!(db.recall(&scope(), "release").await.unwrap().len(), 1);
}

#[tokio::test]
async fn one_response_rating_cannot_credit_multiple_references() {
    let (_temp, db) = setup().await;
    let id = db
        .write(&request(
            &scope(),
            0,
            save(None, "Review before releasing."),
        ))
        .await
        .unwrap()
        .page
        .unwrap();
    for num in 1..=2 {
        let guide = LearningReference {
            reference: format!("knowledge:{id}"),
            ..reference(1)
        };
        db.record(
            &scope(),
            CompletedWork {
                policy_revision: 1,
                session: &SessionId::new("session").unwrap(),
                thread: &ThreadId::new("thread").unwrap(),
                turn: &TurnId::new(format!("turn-{num}")).unwrap(),
                previous: None,
                sequence: num,
                query: "release",
                references: vec![guide, reference(2)],
            },
        )
        .await
        .unwrap();
        let mut job = claim(&db).await;
        job.items[0].vote = 1;
        let mut inputs = observations(&job);
        let quote = if num == 1 {
            "Really helpful!"
        } else {
            "The Release guide helped"
        };
        inputs[0].followup = quote.to_owned();
        let review = db.review(&job, inputs, None, vec![]).await.unwrap();
        let assessments = (0..=1)
            .map(|index| {
                json!({
                    "task":num,"index":index,"applied":true,"verdict":"helpful","quote":quote
                })
            })
            .collect::<Vec<_>>();
        let plan = review
            .plan(&job, &json!({"assessments":assessments}).to_string())
            .unwrap();
        db.finish(&job, &plan, 0).await.unwrap();
    }
    let metrics = view(&db, &scope(), None).await.metrics;
    assert_eq!(
        (metrics.applied, metrics.helpful, metrics.unknown),
        (4, 1, 3)
    );
    let previous = view(&db, &scope(), Some(id.clone())).await.page.unwrap();
    assert_eq!((previous.impact.exposures, previous.impact.helpful), (2, 1));
    record(&db, 3).await;
    let third = claim(&db).await;
    let review = db
        .review(&third, observations(&third), None, vec![])
        .await
        .unwrap();
    let prompt: serde_json::Value = serde_json::from_str(&review.input(&third)).unwrap();
    assert_eq!(prompt["existing"][0]["impact"]["helpful"], 1);
    db.feedback(
        &scope(),
        &LearningFeedbackParams {
            command_id: CommandId::new("correct-vote").unwrap(),
            session: SessionId::new("session").unwrap(),
            thread: ThreadId::new("thread").unwrap(),
            turn: TurnId::new("turn-2").unwrap(),
            item: "answer".into(),
            vote: LearningVote::Down,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        view(&db, &scope(), Some(id.clone()))
            .await
            .page
            .unwrap()
            .impact
            .helpful,
        0
    );
    db.write(&request(
        &scope(),
        1,
        save(Some(id.clone()), "Review corrections."),
    ))
    .await
    .unwrap();
    assert_eq!(
        view(&db, &scope(), Some(id.clone()))
            .await
            .page
            .unwrap()
            .impact,
        LearningImpact::default()
    );
    let history = db
        .view(&LearningReadParams {
            space: scope(),
            page: Some(id),
            query: String::new(),
            revision: Some(1),
            offset: 0,
        })
        .await
        .unwrap()
        .page
        .unwrap();
    assert_eq!(history.impact.exposures, 2);
}

#[tokio::test]
async fn reset_clears_outcomes_and_pending_work_but_preserves_pages_and_spending() {
    let (_temp, db) = setup().await;
    db.write(&request(&scope(), 0, save(None, "Saved by the user")))
        .await
        .unwrap();
    for num in 1..=2 {
        record(&db, num).await;
        let job = claim(&db).await;
        let assessment = json!({"assessments":[{"task":num,"index":0,"applied":true,"verdict":"helpful","quote":"That guide helped."}]});
        db.finish(&job, &plan(&db, &job, assessment).await, 0)
            .await
            .unwrap();
    }
    assert_eq!(
        db.adjustments(&scope(), "release", &[reference(1)])
            .await
            .unwrap(),
        vec![2]
    );
    record(&db, 3).await;
    let mut job = claim(&db).await;
    assert!(db.reserve_call(&mut job).await.unwrap());
    let command = request(&scope(), 1, LearningAction::ClearHistory);
    let receipt = db.write(&command).await.unwrap();
    assert_eq!(receipt.revision, 2);
    assert_eq!(db.write(&command).await.unwrap(), receipt);
    assert!(!db.valid(&job).await.unwrap());
    let reset = view(&db, &scope(), None).await;
    assert_eq!((reset.total, reset.calls_today, reset.queued), (1, 1, 0));
    assert!(reset.activity.is_empty());
    assert_eq!(reset.metrics, LearningMetrics::default());
    assert_eq!(
        db.adjustments(&scope(), "release", &[reference(1)])
            .await
            .unwrap(),
        vec![0]
    );
    assert_eq!(reset.policy, settings());
    assert!(
        !record(&db, 4).await,
        "A turn from before reset must stay excluded"
    );
}

#[tokio::test]
async fn skill_update_replays_held_out_checks_and_a_paused_method_is_unavailable() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    record(&db, 2).await;
    let job = claim(&db).await;
    let mut installed = vec!["other: installed".to_owned(); 110];
    installed.push("release-review: the user's own method".to_owned());
    let review = db
        .review(&job, observations(&job), None, installed)
        .await
        .unwrap();
    assert!(
        review
            .plan(&job, &method(&[1, 2]).to_string())
            .unwrap()
            .experiment
            .is_none()
    );
    let mut candidate = plan(&db, &job, method(&[1, 2])).await;
    candidate.evaluation(simulate(candidate.experiment.as_ref().unwrap(), false));
    db.finish(&job, &candidate, 0).await.unwrap();
    let id = view(&db, &scope(), None).await.pages[0].id.clone();
    db.write(&request(
        &scope(),
        1,
        LearningAction::Accept {
            id: id.clone(),
            pending: false,
        },
    ))
    .await
    .unwrap();
    db.write(&request(
        &scope(),
        2,
        LearningAction::Rate {
            id: id.clone(),
            vote: LearningVote::Down,
        },
    ))
    .await
    .unwrap();
    assert!(db.enabled_skills(&scope()).await.unwrap().is_empty());
    record(&db, 3).await;
    let job = claim(&db).await;
    let mut update = method(&[2, 3]);
    update["skills"][0]["target"] = json!(id);
    update["skills"][0]["body"] = json!("Add a release date check.");
    update["skills"][0]["cases"][0]["request"] = json!("Verify the release date");
    update["skills"][0]["cases"][1]["request"] = json!("Read a poem");
    let experiment = plan(&db, &job, update).await.experiment.unwrap();
    let trial: serde_json::Value = serde_json::from_str(&experiment.trial_inputs()[0]).unwrap();
    assert_eq!(trial["requests"].as_array().unwrap().len(), 5);
    assert_eq!(trial["requests"][3], "Check the draft announcement");
    assert_eq!(trial["requests"][4], "Write a short story");
}

#[tokio::test]
async fn historical_examples_need_a_matching_topic_and_weekly_review_stays_on_schedule() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let first = claim(&db).await;
    db.finish(&first, &plan(&db, &first, json!({})).await, 0)
        .await
        .unwrap();
    let now = now_ms();
    sqlx::query("UPDATE learning_spaces SET last_maintenance=? WHERE space=?")
        .bind(now - 6 * DAY)
        .bind(scope().key())
        .execute(&mut *db.database.lock().await)
        .await
        .unwrap();
    db.record(
        &scope(),
        CompletedWork {
            session: &SessionId::new("different").unwrap(),
            thread: &ThreadId::new("photos").unwrap(),
            turn: &TurnId::new("crop").unwrap(),
            policy_revision: 1,
            previous: None,
            sequence: 1,
            query: "panorama cropping",
            references: vec![],
        },
    )
    .await
    .unwrap();
    let unrelated = claim(&db).await;
    assert!(!unrelated.maintenance);
    assert_eq!(unrelated.items.len(), 1);
    assert_eq!(unrelated.items[0].turn.as_str(), "crop");
    db.finish(&unrelated, &plan(&db, &unrelated, json!({})).await, 0)
        .await
        .unwrap();
    db.write(&request(&scope(), 0, save(None, "A recent change")))
        .await
        .unwrap();
    assert!(db.claim(now + DAY - MINUTE).await.unwrap().is_none());
    let weekly = db.claim(now + DAY + MINUTE).await.unwrap().unwrap();
    assert!(weekly.maintenance);
    assert!(weekly.items.iter().all(|item| !item.pending));
}

#[tokio::test]
async fn exact_revision_outcomes_survive_reopen_and_distinguish_memory_scopes() {
    let (temp, db) = setup().await;
    let citation = memories::MemoryCitation {
        memory_id: memories::MemoryId::new("format").unwrap(),
        namespace: memories::MemoryNamespace::Code,
        scope: memories::MemoryScope::Profile,
        revision: 2,
        start_byte: 0,
        end_byte: 4,
    };
    let memory = |citation: memories::MemoryCitation| LearningReference {
        source: "memories".into(),
        reference: citation.reference().unwrap(),
        revision: citation.revision.to_string(),
        loaded: true,
        cited: true,
    };
    let original = memory(citation.clone());
    let range = memory(memories::MemoryCitation {
        start_byte: 4,
        end_byte: 9,
        ..citation.clone()
    });
    let other = memory(memories::MemoryCitation {
        scope: memories::MemoryScope::Project {
            project_id: ProjectId::new("other").unwrap(),
        },
        ..citation
    });
    assert_eq!(original.key(), range.key());
    assert_ne!(original.key(), other.key());
    db.record(
        &scope(),
        CompletedWork {
            session: &SessionId::new("session").unwrap(),
            thread: &ThreadId::new("thread").unwrap(),
            turn: &TurnId::new("turn").unwrap(),
            policy_revision: 1,
            previous: None,
            sequence: 1,
            query: "release format",
            references: vec![original.clone(), range],
        },
    )
    .await
    .unwrap();
    let job = claim(&db).await;
    let change = plan(
        &db,
        &job,
        json!({"assessments":[
            {"task":1,"index":0,"applied":true,"verdict":"helpful","quote":"That guide helped."}
        ]}),
    )
    .await;
    db.finish(&job, &change, 0).await.unwrap();
    // Simulate a profile created before the derived index was available.
    sqlx::query("DELETE FROM learning_reference_index")
        .execute(&mut *db.database.lock().await)
        .await
        .unwrap();
    drop(db);
    let db = LearningStore::open(&temp.path().join("learning.sqlite"))
        .await
        .unwrap();
    let mut conn = db.database.lock().await;
    let impact = crate::impact::read(&mut conn, &scope().key(), &original.key())
        .await
        .unwrap();
    assert_eq!((impact.exposures, impact.helpful), (1, 1));
    assert_eq!(
        crate::impact::read(&mut conn, &scope().key(), &other.key())
            .await
            .unwrap(),
        LearningImpact::default()
    );
}

#[tokio::test]
async fn long_pages_return_matching_passages_and_cannot_be_overwritten_from_a_fragment() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    record(&db, 2).await;
    let first = claim(&db).await;
    let mut output = draft(&[1, 2]);
    let original = format!("{}\nFinal release marker: changelog.", "🎨".repeat(1537));
    output["pages"][0]["body"] = json!(original);
    db.finish(&first, &plan(&db, &first, output).await, 0)
        .await
        .unwrap();
    let hits = db.recall(&scope(), "changelog").await.unwrap();
    assert_eq!(hits.len(), 1);
    assert!(hits[0].body.ends_with("changelog."));
    assert!(hits[0].body.len() <= 3072);
    assert!(original.contains(&hits[0].body));

    record(&db, 3).await;
    let job = claim(&db).await;
    let review = db
        .review(&job, observations(&job), None, vec![])
        .await
        .unwrap();
    let prompt: serde_json::Value = serde_json::from_str(&review.input(&job)).unwrap();
    assert_eq!(prompt["existing"][0]["partial"], true);
    assert_eq!(prompt["existing"][0]["protected"], true);
    assert!(
        prompt["existing"][0]["body"]
            .as_str()
            .unwrap()
            .ends_with("changelog.")
    );
    let replacement = review.plan(&job, &draft(&[1, 3]).to_string()).unwrap();
    db.finish(&job, &replacement, 0).await.unwrap();
    let current = view(&db, &scope(), Some(hits[0].summary.id.clone()))
        .await
        .page
        .unwrap();
    assert_eq!(current.summary.revision, 1);
    assert_eq!(current.content.body, original);
    assert!(current.suggestion.is_some());
}

#[tokio::test]
async fn a_confirmed_merge_preserves_sources_and_the_archived_version_can_be_restored() {
    let (_temp, db) = setup().await;
    for n in 1..=3 {
        record(&db, n).await;
    }
    let first = claim(&db).await;
    let mut initial = draft(&[1, 2]);
    let mut second = draft(&[2, 3])["pages"][0].clone();
    second["title"] = json!("Release examples");
    second["body"] = json!("Show one working example.");
    initial["pages"].as_array_mut().unwrap().push(second);
    db.finish(&first, &plan(&db, &first, initial).await, 0)
        .await
        .unwrap();
    let initial = view(&db, &scope(), None).await;
    let id = |title: &str| {
        initial
            .pages
            .iter()
            .find(|s| s.title == title)
            .unwrap()
            .id
            .clone()
    };
    let guide = id("Release guide");
    let examples = id("Release examples");
    record(&db, 4).await;
    let job = claim(&db).await;
    let mut merge = draft(&[1, 4]);
    merge["pages"][0]["merge"] = json!([examples]);
    merge["pages"][0]["body"] = json!("Check release notes and show one working example.");
    db.finish(&job, &plan(&db, &job, merge).await, 0)
        .await
        .unwrap();
    let primary = view(&db, &scope(), Some(guide.clone())).await.page.unwrap();
    assert_eq!(primary.content.sources.len(), 4);
    let archived = view(&db, &scope(), Some(examples.clone()))
        .await
        .page
        .unwrap();
    assert_eq!(archived.summary.status, LearningStatus::Archived);
    assert_eq!(archived.content.links, vec![guide]);
    assert_eq!(db.recall(&scope(), "release").await.unwrap().len(), 1);
    db.write(&request(
        &scope(),
        2,
        LearningAction::Restore {
            id: examples.clone(),
            revision: 1,
        },
    ))
    .await
    .unwrap();
    let restored = view(&db, &scope(), Some(examples)).await.page.unwrap();
    assert_eq!(restored.content.body, "Show one working example.");
    assert_eq!(restored.summary.owner, LearningOwner::User);
    assert_eq!(restored.summary.status, LearningStatus::Current);
    assert!(restored.content.links.is_empty());
}

#[tokio::test]
async fn transient_failure_backoff_stops_until_new_work_and_ignores_stale_releases() {
    let (_temp, db) = setup().await;
    record(&db, 1).await;
    let mut job = claim(&db).await;
    for minutes in [5, 25, 125] {
        let before = now_ms();
        db.interrupt(&job, Interruption::Failed).await.unwrap();
        assert!(
            db.claim(before + minutes * MINUTE - 1)
                .await
                .unwrap()
                .is_none()
        );
        let next = db
            .claim(now_ms() + minutes * MINUTE + 1)
            .await
            .unwrap()
            .unwrap();
        db.interrupt(&job, Interruption::Unavailable).await.unwrap();
        assert!(db.valid(&next).await.unwrap());
        job = next;
    }
    db.interrupt(&job, Interruption::Failed).await.unwrap();
    assert!(db.claim(now_ms() + DAY).await.unwrap().is_none());
    let latest = view(&db, &scope(), None).await;
    assert_eq!(latest.activity[0].outcome, LearningOutcome::Failed);
    assert_eq!(latest.queued, 1);
    record(&db, 2).await;
    assert_eq!(claim(&db).await.items.len(), 2);
}

#[tokio::test]
async fn a_credential_marker_outside_the_match_excludes_the_whole_page_from_automatic_use() {
    let (_temp, db) = setup().await;
    let original = format!("Release checklist {} password=fixture", "x".repeat(4000));
    let id = db
        .write(&request(&scope(), 0, save(None, &original)))
        .await
        .unwrap()
        .page;
    assert!(db.recall(&scope(), "release").await.unwrap().is_empty());
    assert_eq!(
        view(&db, &scope(), id).await.page.unwrap().content.body,
        original
    );
}
