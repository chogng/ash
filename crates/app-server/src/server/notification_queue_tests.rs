use super::*;

#[tokio::test]
async fn request_notifications_wait_for_delivery_while_host_requests_keep_flowing() {
    let queue = NotificationQueue::default();
    queue
        .defer_causal_notifications(None, async {
            queue.push(serde_json::json!({"method":"config/changed", "params":{"revision":1}}));
            queue.push(serde_json::json!({"id":"host:1", "method":"browser/open", "params":{}}));
            assert_eq!(
                queue.drain(),
                vec![serde_json::json!({"id":"host:1", "method":"browser/open", "params":{}})]
            );
        })
        .await;
    assert_eq!(
        queue.drain(),
        vec![serde_json::json!({"method":"config/changed", "params":{"revision":1}})]
    );
}

#[tokio::test]
async fn starting_a_turn_holds_only_its_session_events_from_background_producers() {
    let queue = NotificationQueue::default();
    queue
        .defer_causal_notifications(Some("session-1"), async {
            let producer = queue.clone();
            std::thread::spawn(move || {
                for session in ["session-1", "session-2"] {
                    producer.push(serde_json::json!({
                        "method": "session/thread/update",
                        "params": {"sessionId": session, "update": {"type": "committed"}}
                    }));
                }
                producer.push(serde_json::json!({"method":"fs/changed", "params":{}}));
            })
            .join()
            .unwrap();
            let independent = queue.drain();
            assert_eq!(independent.len(), 2);
            assert_eq!(independent[0]["params"]["sessionId"], "session-2");
            assert_eq!(independent[1]["method"], "fs/changed");
        })
        .await;
    let causal = queue.drain();
    assert_eq!(causal.len(), 1);
    assert_eq!(causal[0]["params"]["sessionId"], "session-1");
}

#[test]
fn transient_backlog_is_bounded_without_losing_control_messages() {
    let queue = NotificationQueue::default();
    for sequence in 1..=MAX_NOTIFICATION_QUEUE_LEN {
        queue.push(serde_json::json!({
            "jsonrpc":"2.0",
            "method":"session/thread/update",
            "params":{
                "streamCursor":{"streamInstanceId":"stream-1","sequence":sequence},
                "update":{"type":"itemDelta"}
            }
        }));
    }
    queue.push(serde_json::json!({
        "jsonrpc":"2.0",
        "method":"config/changed",
        "params":{"revision":1,"generation":1}
    }));

    let values = queue.drain();
    assert!(values.len() <= MAX_NOTIFICATION_QUEUE_LEN);
    assert_eq!(values.len(), 1);
    assert_eq!(values[0]["method"], "config/changed");
}

#[test]
fn assembled_transcript_stream_updates_are_droppable() {
    let queue = NotificationQueue::default();
    for sequence in 1..=MAX_NOTIFICATION_QUEUE_LEN {
        queue.push(serde_json::json!({
            "jsonrpc":"2.0",
            "method": if sequence == 1 { "session/thread/transcript/update" } else { "session/thread/transcript/textAppend" },
            "params":{
                "sessionId":"session-1",
                "threadId":"thread-1",
                "durableSequence":0,
                "revision":sequence,
                "streamCursor":{"streamInstanceId":"stream-1","sequence":sequence},
                "changes":[{"type":"upsert"}]
            }
        }));
    }
    queue.push(serde_json::json!({
        "jsonrpc":"2.0",
        "method":"config/changed",
        "params":{"revision":1,"generation":1}
    }));

    let values = queue.drain();
    assert_eq!(values.len(), 2);
    assert_eq!(values[0]["method"], "session/thread/transcript/update");
    assert_eq!(
        values[0]["params"]["revision"],
        MAX_NOTIFICATION_QUEUE_LEN as u64
    );
    assert_eq!(values[0]["params"]["changes"][0]["type"], "clearTransient");
    assert_eq!(values[1]["method"], "config/changed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn control_overflow_closes_instead_of_dropping_existing_messages() {
    let queue = NotificationQueue::default();
    for sequence in 0..MAX_NOTIFICATION_QUEUE_LEN {
        queue.push(serde_json::json!({
            "jsonrpc":"2.0",
            "method":"config/changed",
            "params":{"revision":sequence,"generation":sequence}
        }));
    }
    queue.push(serde_json::json!({
        "jsonrpc":"2.0",
        "method":"skills/changed",
        "params":{"generation":1}
    }));

    assert_eq!(queue.len(), MAX_NOTIFICATION_QUEUE_LEN);
    assert!(queue.listener().wait().await);
    assert_eq!(queue.drain().len(), MAX_NOTIFICATION_QUEUE_LEN);
    assert!(!queue.listener().wait().await);
}

fn queue_with_bytes(limit: usize) -> NotificationQueue {
    NotificationQueue {
        inner: Arc::new(NotificationQueueInner {
            state: Mutex::new(NotificationQueueState::new(MessageBudget::new(limit))),
            changed: Notify::new(),
        }),
    }
}

#[test]
fn subscription_buffers_share_capacity_and_move_message_leases_on_commit() {
    let value =
        serde_json::json!({"method":"session/thread/update","params":{"durableSequence":1}});
    let size = serialized_value_bytes(&value);
    let queue = queue_with_bytes(size * 2);
    let budget = queue.inner.state.lock().unwrap().budget.clone();
    let buffer = queue.buffer();
    buffer.push(value.clone());
    assert!(budget.try_reserve(size * 2).is_none());
    buffer.forward_to(&queue, |_| true);
    assert!(budget.try_reserve(size).is_some());
    assert!(budget.try_reserve(size * 2).is_none());
    assert_eq!(queue.drain(), vec![value.clone()]);
    assert!(budget.try_reserve(size * 2).is_some());
    let rolled_back = queue.buffer();
    rolled_back.push(value.clone());
    drop(rolled_back);
    assert!(budget.try_reserve(size * 2).is_some());
    let filtered = queue.buffer();
    filtered.push(value);
    filtered.forward_to(&queue, |_| false);
    assert!(budget.try_reserve(size * 2).is_some());
    assert!(queue.drain().is_empty());
}

#[test]
fn byte_overflow_prunes_transcript_updates_and_preserves_the_reset_and_durable_event() {
    let transient = serde_json::json!({"method":"session/thread/transcript/update","params":{"sessionId":"session-1","threadId":"thread-1","durableSequence":7,"revision":9,"streamCursor":{"sequence":1},"changes":[{"type":"upsert","text":"x".repeat(1024)}]}});
    let queue = queue_with_bytes(serialized_value_bytes(&transient));
    queue.push(transient);
    let durable = serde_json::json!({"method":"config/changed","params":{"revision":1}});
    queue.push(durable.clone());
    let values = queue.drain();
    assert_eq!(values.len(), 2);
    assert_eq!(values[0]["params"]["changes"][0]["type"], "clearTransient");
    assert_eq!(values[0]["params"]["durableSequence"], 7);
    assert_eq!(values[0]["params"]["revision"], 9);
    assert_eq!(values[1], durable);
    assert!(!queue.inner.state.lock().unwrap().closed);
}

#[tokio::test]
async fn causal_and_background_session_notifications_share_bytes_and_moves_do_not_charge_twice() {
    let value = serde_json::json!({"method":"session/thread/update","params":{"sessionId":"session-1","update":{"type":"committed"}}});
    let size = serialized_value_bytes(&value);
    let queue = queue_with_bytes(size * 2);
    queue
        .defer_causal_notifications(Some("session-1"), async {
            queue.push(value.clone());
            let producer = queue.clone();
            let background = value.clone();
            std::thread::spawn(move || producer.push(background))
                .join()
                .unwrap();
            assert!(queue.drain().is_empty());
            assert!(
                queue
                    .inner
                    .state
                    .lock()
                    .unwrap()
                    .budget
                    .try_reserve(1)
                    .is_none()
            );
        })
        .await;
    assert_eq!(queue.drain(), [value.clone(), value.clone()]);
    assert!(!queue.inner.state.lock().unwrap().closed);
    queue.push(value);
    assert_eq!(queue.drain().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn durable_byte_overflow_closes_and_keeps_the_already_accepted_event() {
    let value = serde_json::json!({"method":"config/changed","params":{"revision":1}});
    let queue = queue_with_bytes(serialized_value_bytes(&value));
    queue.push(value.clone());
    queue.push(value.clone());
    assert!(queue.inner.state.lock().unwrap().closed);
    assert_eq!(queue.drain(), [value]);
    assert!(!queue.listener().wait().await);
}

#[tokio::test]
async fn thread_broadcasts_share_encoding_but_not_queue_leases() {
    let value = serde_json::json!({
        "method": "session/thread/transcript/textAppend",
        "params": { "sessionId": "s", "threadId": "t", "revision": 7, "text": "中🙂\n\"" }
    });
    let message = ThreadNotification::new(value.clone());
    let size = serialized_value_bytes(&value);
    let first = queue_with_bytes(size);
    let second = queue_with_bytes(size);
    let budget = first.inner.state.lock().unwrap().budget.clone();
    first
        .defer_causal_notifications(Some("s"), async {
            first.push_thread(&message);
            second.push_thread(&message);
            assert_eq!(Arc::strong_count(&message), 3);
            assert!(first.drain_payloads().is_empty());
            assert_eq!(
                second.drain_payloads().pop().unwrap().into_json(),
                value.to_string()
            );
            assert!(budget.try_reserve(size).is_none());
        })
        .await;
    drop(message);
    assert_eq!(
        first.drain_payloads().pop().unwrap().into_json(),
        value.to_string()
    );
    assert!(budget.try_reserve(size).is_some());
}

#[tokio::test]
async fn suspended_requests_do_not_defer_other_tasks_notifications() {
    let queue = NotificationQueue::default();
    let (ready, started) = tokio::sync::oneshot::channel();
    let (release, resume) = tokio::sync::oneshot::channel();
    let first = queue.defer_causal_notifications(None, async {
        queue.push(serde_json::json!({"method":"config/changed","params":{"revision":1}}));
        ready.send(()).unwrap();
        resume.await.unwrap();
    });
    let second = async {
        started.await.unwrap();
        queue.push(serde_json::json!({"method":"fs/changed","params":{}}));
        assert_eq!(
            queue.drain(),
            vec![serde_json::json!({"method":"fs/changed","params":{}})]
        );
        release.send(()).unwrap();
    };
    tokio::join!(first, second);
    assert_eq!(
        queue.drain(),
        vec![serde_json::json!({"method":"config/changed","params":{"revision":1}})]
    );
}
