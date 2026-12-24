use super::*;
use crate::CreateThreadRequest;
use crate::InMemoryThreadStore;
use crate::ThreadController;
use crate::ThreadSnapshot;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::num::NonZeroUsize;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_executions_capture_their_own_trace_context() {
    use opentelemetry::Context;
    use opentelemetry::trace::{
        SpanContext, SpanId, TraceContextExt, TraceFlags, TraceId, TraceState,
    };
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads,
        NonZeroUsize::new(4).unwrap(),
        Duration::from_secs(1),
    );
    let (tx, rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("blocker").unwrap(),
            move |_| async move {
                release_rx.recv().unwrap();
            },
        )
        .await
        .unwrap();
    for id in 1..=2 {
        let context = SpanContext::new(
            TraceId::from(id as u128),
            SpanId::from(id),
            TraceFlags::SAMPLED,
            false,
            TraceState::default(),
        );
        let guard = Context::new().with_remote_span_context(context).attach();
        let tx = tx.clone();
        mailboxes
            .enqueue(
                &thread_id,
                &TurnId::new(format!("turn-{id}")).unwrap(),
                move |_| async move {
                    tx.send(Context::current().span().span_context().clone())
                        .unwrap();
                },
            )
            .await
            .unwrap();
        drop(guard);
    }
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("untraced").unwrap(),
            move |_| async move {
                tx.send(Context::current().span().span_context().clone())
                    .unwrap();
            },
        )
        .await
        .unwrap();
    release_tx.send(()).unwrap();
    for id in 1..=2 {
        let actual = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(actual.trace_id(), TraceId::from(id as u128));
        assert_eq!(actual.span_id(), SpanId::from(id));
    }
    assert!(!rx.recv_timeout(Duration::from_secs(5)).unwrap().is_valid());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_lane_evicts_projection_and_a_later_load_gets_a_new_incarnation() {
    let threads = ThreadController::with_store(Arc::new(InMemoryThreadStore::default()));
    let thread_id = ThreadId::new("thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session").unwrap(),
            thread_id: thread_id.clone(),
            title: "test".into(),
        })
        .await
        .unwrap();
    let loaded_threads = threads.loaded_threads.clone();
    let first_incarnation = loaded_threads
        .current_incarnation(&thread_id)
        .unwrap()
        .unwrap();
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads.clone(),
        NonZeroUsize::new(2).unwrap(),
        Duration::from_millis(10),
    );
    let (completed_tx, completed_rx) = mpsc::channel();

    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("turn").unwrap(),
            move |_| async move { completed_tx.send(()).unwrap() },
        )
        .await
        .unwrap();
    completed_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    wait_until(Duration::from_secs(1), || {
        loaded_threads
            .current_incarnation(&thread_id)
            .unwrap()
            .is_none()
    });

    let second_incarnation = loaded_threads
        .ensure_loaded_incarnation(&thread_id)
        .await
        .unwrap();
    assert_ne!(first_incarnation, second_incarnation);
    assert_eq!(threads.read_thread(&thread_id).await.unwrap().title, "test");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_work_from_a_stale_incarnation_is_rejected() {
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads.clone(),
        NonZeroUsize::new(2).unwrap(),
        Duration::from_secs(1),
    );
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let (stale_context_tx, stale_context_rx) = mpsc::channel();
    let stale_ran = Arc::new(AtomicBool::new(false));

    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("first").unwrap(),
            move |execution| async move {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                stale_context_tx.send(execution.check_current()).unwrap();
            },
        )
        .await
        .unwrap();
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let stale_ran_in_task = stale_ran.clone();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("stale").unwrap(),
            move |_| async move { stale_ran_in_task.store(true, Ordering::Relaxed) },
        )
        .await
        .unwrap();

    install(&loaded_threads, snapshot(&thread_id));
    release_tx.send(()).unwrap();
    assert!(
        stale_context_rx
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .is_err()
    );
    wait_until(Duration::from_secs(1), || {
        !mailboxes.has_work(&thread_id).unwrap()
    });

    assert!(!stale_ran.load(Ordering::Relaxed));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_thread_is_fifo_and_rejects_work_beyond_its_bounded_backlog() {
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads,
        NonZeroUsize::new(1).unwrap(),
        Duration::from_secs(1),
    );
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let order = Arc::new(Mutex::new(Vec::new()));
    let first_order = order.clone();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("first").unwrap(),
            move |_| async move {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                first_order.lock().unwrap().push("first");
            },
        )
        .await
        .unwrap();
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let second_order = order.clone();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("second").unwrap(),
            move |_| async move {
                second_order.lock().unwrap().push("second");
            },
        )
        .await
        .unwrap();

    assert!(matches!(
        mailboxes.enqueue(&thread_id, &TurnId::new("third").unwrap(), |_| async {}).await,
        Err(CoreError::Execution(message)) if message.contains("mailbox is full")
    ));
    release_tx.send(()).unwrap();
    wait_until(Duration::from_secs(1), || {
        !mailboxes.has_work(&thread_id).unwrap()
    });
    assert_eq!(*order.lock().unwrap(), ["first", "second"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_turn_wakeup_preserves_the_running_operation_and_its_cancellation() {
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    let turn_id = TurnId::new("turn").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads,
        NonZeroUsize::new(2).unwrap(),
        Duration::from_secs(1),
    );
    let (context_tx, context_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    mailboxes
        .enqueue(&thread_id, &turn_id, move |execution| async move {
            context_tx.send(execution).unwrap();
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        })
        .await
        .unwrap();
    let running = context_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let duplicate_ran = Arc::new(AtomicBool::new(false));
    let duplicate = duplicate_ran.clone();
    mailboxes
        .enqueue(&thread_id, &turn_id, move |execution| async move {
            if execution.check_current().is_ok() {
                duplicate.store(true, Ordering::SeqCst);
            }
        })
        .await
        .unwrap();
    let still_current = running.check_current().is_ok();
    mailboxes.cancel(&thread_id, &turn_id);
    let cancelled = running.cancellation().is_cancelled();
    let rejected_after_cancel = running.check_current().is_err();
    release_tx.send(()).unwrap();
    wait_until(Duration::from_secs(1), || {
        !mailboxes.has_work(&thread_id).unwrap()
    });
    assert!(still_current);
    assert!(cancelled);
    assert!(rejected_after_cancel);
    assert!(!duplicate_ran.load(Ordering::SeqCst));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_repeated_turn_enqueue_keeps_the_original_cancellation_handle() {
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    let turn_id = TurnId::new("running").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads,
        NonZeroUsize::new(1).unwrap(),
        Duration::from_secs(1),
    );
    let (context_tx, context_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    mailboxes
        .enqueue(&thread_id, &turn_id, move |execution| async move {
            context_tx.send(execution).unwrap();
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        })
        .await
        .unwrap();
    let running = context_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("queued").unwrap(),
            |_| async move {},
        )
        .await
        .unwrap();
    let rejected = mailboxes
        .enqueue(&thread_id, &turn_id, |_| async move {})
        .await;
    mailboxes.cancel(&thread_id, &turn_id);
    let cancelled = running.cancellation().is_cancelled();
    release_tx.send(()).unwrap();
    wait_until(Duration::from_secs(1), || {
        !mailboxes.has_work(&thread_id).unwrap()
    });
    assert!(
        matches!(rejected, Err(CoreError::Execution(message)) if message.contains("mailbox is full"))
    );
    assert!(cancelled);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_latest_queued_wakeup_for_a_turn_runs() {
    let loaded_threads = Arc::new(LoadedThreads::new(Arc::new(InMemoryThreadStore::default())));
    let thread_id = ThreadId::new("thread").unwrap();
    install(&loaded_threads, snapshot(&thread_id));
    let mailboxes = ThreadExecutionMailboxes::with_settings(
        loaded_threads,
        NonZeroUsize::new(3).unwrap(),
        Duration::from_secs(1),
    );
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    mailboxes
        .enqueue(
            &thread_id,
            &TurnId::new("blocker").unwrap(),
            move |_| async move {
                entered_tx.send(()).unwrap();
                release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            },
        )
        .await
        .unwrap();
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let order = Arc::new(Mutex::new(Vec::new()));
    for wakeup in 1..=2 {
        let recorded = order.clone();
        mailboxes
            .enqueue(
                &thread_id,
                &TurnId::new("turn").unwrap(),
                move |execution| async move {
                    if execution.check_current().is_ok() {
                        recorded.lock().unwrap().push(wakeup);
                    }
                },
            )
            .await
            .unwrap();
    }
    release_tx.send(()).unwrap();
    wait_until(Duration::from_secs(1), || {
        !mailboxes.has_work(&thread_id).unwrap()
    });
    assert_eq!(*order.lock().unwrap(), [2]);
}

fn install(loaded_threads: &LoadedThreads, snapshot: ThreadSnapshot) {
    let slot = loaded_threads.slot(&snapshot.thread_id).unwrap();
    *slot.loaded.lock().unwrap() = Some(loaded_threads.install(snapshot));
}

fn snapshot(thread_id: &ThreadId) -> ThreadSnapshot {
    ThreadSnapshot {
        recorded_at_floor: ash_history::Timestamp(0),
        access: ash_protocol::SessionAccess::Workspace,
        voice_transcripts: Vec::new(),
        execution_target: None,
        directory_configured: false,
        catalog_hidden: false,
        advisor: Default::default(),
        user_time_contexts: Default::default(),
        message_times: Default::default(),
        history_sources: Default::default(),
        reference_history: Default::default(),
        message_checkpoints: Default::default(),
        history_redo: Vec::new(),
        history_workspace: None,
        agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
        origin: Default::default(),
        session_id: SessionId::new("session").unwrap(),
        thread_id: thread_id.clone(),
        created_at_unix_ms: 0,
        parent_thread_id: None,
        forked_from_id: None,
        title: "test".into(),
        creation_title: "test".into(),
        status: ash_protocol::ThreadStatus::Active,
        archived_at_unix_ms: None,
        archive_reason: None,
        turn_execution_binding: None,
        sequence: 1,
        usage: ash_protocol::ModelUsageSummary::default(),
        reference_cost: ash_protocol::ModelReferenceCostSummary::default(),
        goal: None,
        user_goal_changes: Vec::new(),
        goal_budget_limited_turn_id: None,
        usage_baseline: None,
        context_calibrations: Vec::new(),
        turns: Vec::new(),
        items: Vec::new(),
        hook_runs: Vec::new(),
        context_checkpoints: Vec::new(),
        context_overflow_recoveries: BTreeMap::new(),
        item_sequences: BTreeMap::new(),
        event_digests: BTreeMap::new(),
        commands: Vec::new(),
        steer_deliveries: BTreeMap::new(),
        seen_interaction_ids: BTreeSet::new(),
        resolved_interactions: Vec::new(),
        started_tool_calls: BTreeSet::new(),
        tool_execution_starts: BTreeMap::new(),
        escalated_tool_calls: BTreeSet::new(),
        agent: None,
        agent_context_seed: None,
        delegations: BTreeMap::new(),
        agent_cancellations_received: BTreeSet::new(),
        agent_joins: BTreeMap::new(),
        produced_delegation_results: BTreeMap::new(),
        fork_import: None,
        recap: None,
        received_delegation_results: BTreeMap::new(),
        sent_agent_messages: BTreeMap::new(),
        received_agent_messages: BTreeMap::new(),
    }
}

fn wait_until(timeout: Duration, condition: impl Fn() -> bool) {
    let deadline = Instant::now() + timeout;
    while !condition() {
        assert!(Instant::now() < deadline, "condition was not met in time");
        thread::sleep(Duration::from_millis(1));
    }
}
