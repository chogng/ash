use super::*;
use crate::server::notification_queue::NotificationQueue;
use serde_json::json;
use std::sync::Arc;

fn reference(bytes: &[u8]) -> HostResourceRef {
    HostResourceRef {
        handle: "snapshot-handle".into(),
        byte_length: bytes.len(),
        sha256: format!("sha256:{:x}", Sha256::digest(bytes)),
    }
}

fn chunk(
    resource: &HostResourceRef,
    bytes: &[u8],
    offset: usize,
    maximum: usize,
) -> HostResourceReadResult {
    let end = bytes.len().min(offset + maximum);
    let bytes = &bytes[offset..end];
    HostResourceReadResult {
        handle: resource.handle.clone(),
        offset,
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        decoded_length: bytes.len(),
        eof: end == resource.byte_length,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn context_materialization_verifies_every_chunk_before_returning_utf8() {
    let content = "中文😀 snapshot\n".repeat(20_000);
    let bytes = content.as_bytes();
    let resource = reference(bytes);
    let mut offsets = Vec::new();
    let materialized = materialize(&resource, |offset, maximum| {
        offsets.push(offset);
        std::future::ready(Ok(chunk(&resource, bytes, offset, maximum)))
    })
    .await
    .unwrap();
    assert_eq!(materialized, content);
    assert_eq!(offsets, vec![0, MAX_CHUNK_BYTES]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn corrupt_or_inconsistent_snapshots_never_become_context() {
    let bytes = "中文😀".as_bytes();
    for fault in [
        "handle", "offset", "length", "eof", "digest", "base64", "empty",
    ] {
        let mut resource = reference(bytes);
        if fault == "digest" {
            resource.sha256 = format!("sha256:{}", "0".repeat(64));
        }
        let result = materialize(&resource, |offset, maximum| {
            let mut reply = chunk(&resource, bytes, offset, maximum);
            match fault {
                "handle" => reply.handle = "other-connection".into(),
                "offset" => reply.offset += 1,
                "length" => reply.decoded_length += 1,
                "eof" => reply.eof = false,
                "base64" => reply.data_base64 = "!".into(),
                "empty" => {
                    reply.data_base64.clear();
                    reply.decoded_length = 0;
                }
                "digest" => {}
                _ => unreachable!(),
            }
            std::future::ready(Ok(reply))
        })
        .await;
        assert!(result.is_err(), "{fault}");
    }
    let bytes = [0xff, 0xfe];
    let resource = reference(&bytes);
    assert!(
        materialize(&resource, |offset, maximum| std::future::ready(Ok(chunk(
            &resource, &bytes, offset, maximum
        ))))
        .await
        .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_callbacks_are_connection_bound_and_release_after_a_digest_failure() {
    let host = Arc::new(ClientHost::default());
    let owner = NotificationQueue::default();
    let other = NotificationQueue::default();
    host.register(7, false, owner.clone());
    host.register(8, false, other.clone());
    let bytes = b"captured before editing";
    let mut resource = reference(bytes);
    resource.sha256 = format!("sha256:{}", "0".repeat(64));
    let worker = {
        let host = Arc::clone(&host);
        let resource = resource.clone();
        tokio::spawn(async move { read_context(&host, 7, &resource).await })
    };
    let listener = owner.listener();
    assert!(listener.wait().await);
    let request = listener.drain().pop().unwrap();
    assert_eq!(request["method"], "hostResource/read");
    let reply = json!({"jsonrpc":"2.0","id":request["id"],"result":chunk(&resource, bytes, 0, MAX_CHUNK_BYTES)});
    assert!(host.handle_response(8, reply.clone()).is_err());
    host.handle_response(7, reply).unwrap();
    assert!(listener.wait().await);
    let release = listener.drain().pop().unwrap();
    assert_eq!(release["method"], "hostResource/release");
    host.handle_response(7, json!({"jsonrpc":"2.0","id":release["id"],"result":null}))
        .unwrap();
    assert!(worker.await.unwrap().is_err());
    assert!(other.listener().drain().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_originating_connection_cancels_materialization_without_rerouting() {
    let host = Arc::new(ClientHost::default());
    let owner = NotificationQueue::default();
    let other = NotificationQueue::default();
    host.register(7, false, owner.clone());
    host.register(8, false, other.clone());
    let worker = {
        let host = Arc::clone(&host);
        tokio::spawn(async move { read_context(&host, 7, &reference(b"snapshot")).await })
    };
    assert!(owner.listener().wait().await);
    host.unregister(7);
    assert!(worker.await.unwrap().is_err());
    assert!(other.listener().drain().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn successful_context_still_requires_release_before_admission() {
    let host = Arc::new(ClientHost::default());
    let outbound = NotificationQueue::default();
    host.register(7, false, outbound.clone());
    let bytes = b"immutable snapshot";
    let resource = reference(bytes);
    let worker = {
        let host = Arc::clone(&host);
        let resource = resource.clone();
        tokio::spawn(async move { read_context(&host, 7, &resource).await })
    };
    let listener = outbound.listener();
    assert!(listener.wait().await);
    let request = listener.drain().pop().unwrap();
    host.handle_response(7, json!({"jsonrpc":"2.0","id":request["id"],"result":chunk(&resource, bytes, 0, MAX_CHUNK_BYTES)})).unwrap();
    assert!(listener.wait().await);
    let release = listener.drain().pop().unwrap();
    assert_eq!(release["method"], "hostResource/release");
    host.handle_response(7, json!({"jsonrpc":"2.0","id":release["id"],"error":{"code":-32603,"message":"release failed","data":null}})).unwrap();
    assert!(matches!(
        worker.await.unwrap(),
        Err(ClientHostError::Failed(_))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn whole_snapshot_deadline_cancels_a_stalled_read_without_a_second_release_timeout() {
    let host = Arc::new(ClientHost::default());
    let outbound = NotificationQueue::default();
    host.register(7, false, outbound.clone());
    let resource = reference(b"immutable snapshot");
    let started = Instant::now();
    let worker = {
        let host = Arc::clone(&host);
        tokio::spawn(async move {
            read_context_with_timeout(&host, 7, &resource, Duration::from_millis(40)).await
        })
    };
    let listener = outbound.listener();
    assert!(listener.wait().await);
    let request = listener.drain().pop().unwrap();
    assert_eq!(request["method"], "hostResource/read");
    assert!(matches!(
        worker.await.unwrap(),
        Err(ClientHostError::TimedOut)
    ));
    assert!(started.elapsed() < Duration::from_secs(1));
    let cancellation = listener.drain();
    assert_eq!(cancellation.len(), 1);
    assert_eq!(cancellation[0]["method"], "$/cancelRequest");
    assert_eq!(cancellation[0]["params"]["id"], request["id"]);
    // A late response belongs to the retired request and cannot revive admission.
    assert!(
        host.handle_response(7, json!({"jsonrpc":"2.0","id":request["id"],"result":null}))
            .is_ok()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_admission_materializes_context_once_and_rejects_corruption() {
    use crate::tests::call;
    use crate::tests::initialize;
    use crate::tests::server;
    for (operation, corrupt) in [
        ("startTurn", false),
        ("startTurn", true),
        ("rewriteThread", false),
        ("rewriteThread", true),
    ] {
        let server = Arc::new(server().await);
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let session = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":2,"method":"session/create","params":{"commandId":"session","title":"snapshots","access":"workspace", "executionTarget":null}}),
        ).await;
        let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
        let created = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":3,"method":"session/request","params":{"commandId":"thread","sessionId":session_id,"request":{"type":"createThread","title":"snapshots"}}}),
        ).await;
        let thread_id = created["result"]["value"]["threadId"]
            .as_str()
            .unwrap()
            .to_owned();
        let source_id = ash_protocol::ThreadId::new(thread_id.clone()).unwrap();
        let original = if operation == "rewriteThread" {
            let original = call(
                &server,
                &mut connection,
                json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"original","sessionId":session_id,"request":{"type":"startTurn","threadId":thread_id,"expectedSequence":1,"input":[{"type":"text","text":"original request"}]}}}),
            ).await;
            let deadline = Instant::now() + Duration::from_secs(2);
            while server
                .threads()
                .read_thread(&source_id)
                .await
                .unwrap()
                .turns[0]
                .status
                != ash_protocol::TurnStatus::Completed
            {
                assert!(Instant::now() < deadline, "original request did not finish");
                std::thread::yield_now();
            }
            Some(original["result"]["value"]["turnId"].clone())
        } else {
            None
        };
        let content = "selection-time captured 中文😀";
        let resource = reference(content.as_bytes());
        let input = json!([
            {"type":"hostResource","name":"selected.ts","resource":resource},
            {"type":"text","text":"replacement request"}
        ]);
        let request = match original.as_ref() {
            Some(turn_id) => {
                json!({"type":"rewriteThread","parentThreadId":thread_id,"beforeTurnId":turn_id,"title":"rewritten","input":input})
            }
            None => {
                json!({"type":"startTurn","threadId":thread_id,"expectedSequence":1,"input":input})
            }
        };
        let request = json!({"jsonrpc":"2.0","id":5,"method":"session/request","params":{"commandId":"submit","sessionId":session_id,"request":request}});
        let (sender, receiver) = std::sync::mpsc::channel();
        let worker = {
            let server = Arc::clone(&server);
            let mut connection = connection.clone();
            tokio::spawn(async move {
                sender
                    .send(call(&server, &mut connection, request).await)
                    .unwrap()
            })
        };
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut reads = 0;
        let mut releases = 0;
        let response = loop {
            for notification in server.drain_notifications(&mut connection) {
                let notification: serde_json::Value = serde_json::from_str(&notification).unwrap();
                let result = match notification["method"].as_str() {
                    Some("hostResource/read") => {
                        reads += 1;
                        let mut result = chunk(&resource, content.as_bytes(), 0, MAX_CHUNK_BYTES);
                        if corrupt {
                            result.data_base64 = base64::engine::general_purpose::STANDARD
                                .encode(b"modified after capture");
                        }
                        serde_json::to_value(result).unwrap()
                    }
                    Some("hostResource/release") => {
                        releases += 1;
                        serde_json::Value::Null
                    }
                    _ => continue,
                };
                server
                    .client_host
                    .handle_response(
                        connection.connection_id,
                        json!({"jsonrpc":"2.0","id":notification["id"],"result":result}),
                    )
                    .unwrap();
            }
            if let Ok(response) = receiver.try_recv() {
                break response;
            }
            assert!(
                Instant::now() < deadline,
                "snapshot admission did not finish"
            );
            std::thread::yield_now();
        };
        worker.await.unwrap();
        assert_eq!(reads, 1, "{operation}");
        assert_eq!(releases, 1, "{operation}");
        if corrupt {
            assert_eq!(response["error"]["message"], "InvalidParams");
            assert_eq!(
                server
                    .threads()
                    .read_thread(&source_id)
                    .await
                    .unwrap()
                    .turns
                    .len(),
                usize::from(original.is_some()),
                "invalid snapshots must never admit a Turn"
            );
        } else {
            let admitted_id = if original.is_some() {
                assert_eq!(response["result"]["type"], "rewrite");
                let rewritten_id = ash_protocol::ThreadId::new(
                    response["result"]["value"]["threadId"].as_str().unwrap(),
                )
                .unwrap();
                assert_ne!(rewritten_id, source_id);
                assert_eq!(
                    server
                        .threads()
                        .read_thread(&source_id)
                        .await
                        .unwrap()
                        .turns
                        .len(),
                    1
                );
                rewritten_id
            } else {
                assert_eq!(response["result"]["type"], "turn");
                source_id
            };
            let snapshot = server.threads().read_thread(&admitted_id).await.unwrap();
            assert!(snapshot.items.iter().any(|item| matches!(item,
                ash_protocol::ThreadItem::UserContext { name, content: captured, .. }
                    if name == "selected.ts" && captured == content)));
            let persisted = serde_json::to_string(&snapshot.items).unwrap();
            assert!(
                !persisted.contains(&resource.handle),
                "connection handles must not enter durable thread state"
            );
        }
        server.close_connection(connection).await;
    }
}
