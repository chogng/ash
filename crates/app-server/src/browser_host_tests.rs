use super::*;
use crate::resource_store::ResourceStore;
use crate::server::notification_queue::NotificationQueue;
use ash_app_server_protocol::protocol::common::BrowserCapability as ClientBrowserCapability;
use ash_async_utils::CancellationSource;
use core_api::BrowserCapability;
use core_api::BrowserObserveRequest;
use core_api::CreateBrowserTargetRequest;
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::Mutex;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn canvas_registry_requests_use_the_bound_connection_and_exact_session_thread() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 4,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    for definitions in [
        json!(null),
        json!([]),
        json!([{"id":{"extensionId":"fixture","canvasId":"board"},"displayName":"Board","description":"","requiresInput":false}]),
    ] {
        let worker_host = Arc::clone(&host);
        let worker = tokio::spawn(async move {
            worker_host
                .list_canvases(
                    &ash_protocol::SessionId::new("source-session").unwrap(),
                    &CancellationSource::new().token(),
                )
                .await
        });
        let request = next_request(&outbound).await;
        assert_eq!(request["method"], "browser/canvases/list");
        assert_eq!(
            request["params"],
            json!({"sessionId":"source-session","threadId":"browser-thread"})
        );
        host.clients
            .handle_response(
                7,
                json!({"jsonrpc":"2.0","id":request["id"],"result":{"canvases":definitions}}),
            )
            .unwrap();
        let result = worker.await.unwrap().unwrap();
        assert_eq!(
            result.as_ref().map(Vec::len),
            definitions.as_array().map(Vec::len)
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn canvas_creation_carries_its_session_and_only_reuses_the_exact_target_owner() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 4,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    for _ in 0..2 {
        let worker_host = Arc::clone(&host);
        let worker = tokio::spawn(async move {
            worker_host
                .create_target(
                    CreateBrowserTargetRequest {
                        url: "https://example.test/canvas".into(),
                        canvas: Some(core_api::BrowserCanvasPresentation {
                            session_id: ash_protocol::SessionId::new("source-session").unwrap(),
                            instance_id: "preview".into(),
                            title: "Preview".into(),
                            definition: None,
                        }),
                    },
                    &CancellationSource::new().token(),
                )
                .await
        });
        let request = next_request(&outbound).await;
        assert_eq!(request["params"]["threadId"], "browser-thread");
        assert_eq!(request["params"]["canvas"]["sessionId"], "source-session");
        host.clients
            .handle_response(
                7,
                json!({"jsonrpc":"2.0", "id":request["id"], "result":{"targetId":"canvas-page"}}),
            )
            .unwrap();
        assert_eq!(worker.await.unwrap().unwrap().target_id.0, "canvas-page");
    }
    assert_eq!(host.state.lock().unwrap().target_owners.len(), 1);
    let mut other = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    other.state = Arc::clone(&host.state);
    other.clients = Arc::clone(&host.clients);
    other.owner = Some(7);
    other.thread_id = Some(ash_protocol::ThreadId::new("other-thread").unwrap());
    let worker = tokio::spawn(async move {
        other
            .create_target(
                CreateBrowserTargetRequest {
                    url: "https://example.test/canvas".into(),
                    canvas: Some(core_api::BrowserCanvasPresentation {
                        session_id: ash_protocol::SessionId::new("other-session").unwrap(),
                        instance_id: "preview".into(),
                        title: "Preview".into(),
                        definition: None,
                    }),
                },
                &CancellationSource::new().token(),
            )
            .await
    });
    let request = next_request(&outbound).await;
    host.clients
        .handle_response(
            7,
            json!({"jsonrpc":"2.0", "id":request["id"], "result":{"targetId":"canvas-page"}}),
        )
        .unwrap();
    assert!(worker.await.unwrap().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_cdp_requires_a_grant_and_registers_and_releases_created_pages() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 4,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let anchor = BrowserTargetId("browser_target_anchor".into());
    host.state.lock().unwrap().target_owners.insert(
        anchor.0.clone(),
        BrowserTargetOwner {
            connection_id: 7,
            thread_id: host.thread_id().unwrap().clone(),
        },
    );
    let action = BrowserAction::Cdp {
        target_id: anchor.clone(),
        operation: BrowserCdpOperation::ReadEvents,
    };
    assert!(matches!(
        host.perform(action.clone(), &CancellationSource::new().token())
            .await,
        Err(BrowserError::CapabilityUnavailable)
    ));
    assert!(outbound.listener().drain().is_empty());
    let settings = ash_app_server_protocol::protocol::browser::BrowserConfigureParams {
        enabled: true,
        cdp_enabled: true,
    };
    assert!(host.configure(8, &settings).is_err());
    host.configure(7, &settings).unwrap();
    let action = BrowserAction::Cdp {
        target_id: anchor.clone(),
        operation: BrowserCdpOperation::Command {
            method: "Target.createTarget".into(),
            params: serde_json::Map::new(),
            session_id: None,
        },
    };
    let task_host = Arc::clone(&host);
    let task = tokio::spawn(async move {
        task_host
            .perform(action, &CancellationSource::new().token())
            .await
    });
    let request = next_request(&outbound).await;
    assert_eq!(
        request["params"]["action"]["operation"]["method"],
        "Target.createTarget"
    );
    host.clients
        .handle_response(
            7,
            json!({ "jsonrpc":"2.0", "id":request["id"], "result": {
                "targetId":anchor.0, "createdTargetId":"browser_target_created", "output":"{}"
            }}),
        )
        .unwrap();
    task.await.unwrap().unwrap();
    assert_eq!(
        host.target_owner(
            &BrowserTargetId("browser_target_created".into()),
            BrowserHostOperation::Input
        )
        .unwrap(),
        7
    );
    let close_host = Arc::clone(&host);
    let close_target = anchor.clone();
    let close = tokio::spawn(async move {
        close_host
            .perform(
                BrowserAction::Cdp {
                    target_id: close_target,
                    operation: BrowserCdpOperation::Close,
                },
                &CancellationSource::new().token(),
            )
            .await
    });
    let request = next_request(&outbound).await;
    host.clients
        .handle_response(
            7,
            json!({ "jsonrpc":"2.0", "id":request["id"], "result": {
                "targetId":anchor.0, "closedTargetIds":["browser_target_created"], "output":"{}"
            }}),
        )
        .unwrap();
    close.await.unwrap().unwrap();
    assert!(
        host.target_owner(
            &BrowserTargetId("browser_target_created".into()),
            BrowserHostOperation::Input
        )
        .is_err()
    );
    host.configure(
        7,
        &ash_app_server_protocol::protocol::browser::BrowserConfigureParams {
            enabled: false,
            cdp_enabled: false,
        },
    )
    .unwrap();
    assert!(!host.owner_availability().1);
    assert!(
        host.target_owner(&anchor, BrowserHostOperation::Input)
            .is_err()
    );
    assert!(matches!(
        host.create_target(
            CreateBrowserTargetRequest {
                canvas: None,
                url: "about:blank".into()
            },
            &CancellationSource::new().token()
        )
        .await,
        Err(BrowserError::CapabilityUnavailable)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_errors_release_registration_without_sending_cancellation() {
    for response in [
        json!({"error": {"code": -32603, "message": "browser failed", "data": null}}),
        json!({"result": {"targetId": 42}}),
    ] {
        let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
        host.owner = Some(7);
        let host = Arc::new(host);
        let outbound = NotificationQueue::default();
        host.register(
            7,
            ClientBrowserCapability {
                version: 3,
                observe: true,
                input: true,
            },
            outbound.clone(),
        );
        let worker_host = Arc::clone(&host);
        let worker = tokio::spawn(async move {
            worker_host
                .create_target(
                    CreateBrowserTargetRequest {
                        canvas: None,
                        url: "about:blank".into(),
                    },
                    &CancellationSource::new().token(),
                )
                .await
        });
        let request = next_request(&outbound).await;
        let mut response = response;
        response["jsonrpc"] = json!("2.0");
        response["id"] = request["id"].clone();
        host.clients.handle_response(7, response).unwrap();
        assert!(worker.await.unwrap().is_err());
        assert!(outbound.listener().drain().is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_requests_bind_targets_and_resources_to_the_exact_connection() {
    let resources = Arc::new(Mutex::new(ResourceStore::default()));
    let mut host = browser_host(Arc::clone(&resources));
    host.owner = Some(7);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );

    let create_host = Arc::clone(&host);
    let create = tokio::spawn(async move {
        create_host
            .create_target(
                CreateBrowserTargetRequest {
                    canvas: None,
                    url: "https://example.test/".into(),
                },
                &CancellationSource::new().token(),
            )
            .await
    });
    let request = next_request(&outbound).await;
    assert_eq!(request["method"], "browser/create");
    assert_eq!(request["params"]["threadId"], "browser-thread");
    assert_eq!(request["params"]["url"], "https://example.test/");
    let request_id = request["id"].as_str().unwrap();
    assert!(
        host.clients
            .handle_response(
                8,
                json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": { "targetId": "browser_target_stolen" },
                }),
            )
            .is_err()
    );
    assert!(
        host.clients
            .handle_response(
                7,
                json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": { "targetId": "browser_target_test" },
                }),
            )
            .unwrap()
    );
    assert!(
        host.clients
            .handle_response(
                7,
                json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": { "targetId": "browser_target_duplicate" },
                }),
            )
            .is_err()
    );
    let target = create.await.unwrap().unwrap().target_id;
    assert!(outbound.listener().drain().is_empty());

    let mut other_thread = browser_host(Arc::clone(&resources));
    other_thread.state = Arc::clone(&host.state);
    other_thread.clients = Arc::clone(&host.clients);
    other_thread.owner = Some(7);
    other_thread.thread_id = Some(ash_protocol::ThreadId::new("other-thread").unwrap());
    assert!(matches!(
        other_thread
            .observe(
                BrowserObserveRequest {
                    target_id: target.clone(),
                    include_accessibility_tree: true,
                    include_dom_snapshot: false,
                    include_screenshot: false,
                },
                &CancellationSource::new().token(),
            )
            .await,
        Err(BrowserError::CapabilityUnavailable)
    ));
    assert!(outbound.listener().drain().is_empty());

    let observe_host = Arc::clone(&host);
    let observe_target = target.clone();
    let observe = tokio::spawn(async move {
        observe_host
            .observe(
                BrowserObserveRequest {
                    target_id: observe_target,
                    include_accessibility_tree: true,
                    include_dom_snapshot: false,
                    include_screenshot: true,
                },
                &CancellationSource::new().token(),
            )
            .await
    });
    let request = next_request(&outbound).await;
    assert_eq!(request["method"], "browser/observe");
    let request_id = request["id"].as_str().unwrap();
    host.clients
        .handle_response(
            7,
            json!({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {
                    "targetId": target.0,
                    "url": "https://example.test/",
                    "title": "Example",
                    "loading": false,
                    "accessibilityTree": "{}",
                    "screenshot": {
                        "mimeType": "image/png",
                        "dataBase64": "iVBORw0KGgo=",
                        "decodedLength": 8
                    }
                },
            }),
        )
        .unwrap();
    let observation = observe.await.unwrap().unwrap();
    let screenshot = observation.screenshot.unwrap();
    assert_eq!(screenshot.mime_type, "image/png");
    assert_eq!(screenshot.size, 8);
    assert!(
        resources
            .lock()
            .unwrap()
            .metadata(7, &screenshot.resource_id)
            .is_ok()
    );
    assert!(
        resources
            .lock()
            .unwrap()
            .metadata(8, &screenshot.resource_id)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_fails_pending_requests_and_forgets_target_ownership() {
    let resources = Arc::new(Mutex::new(ResourceStore::default()));
    let mut host = browser_host(resources);
    host.owner = Some(3);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        3,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let request_host = Arc::clone(&host);
    let request = tokio::spawn(async move {
        request_host
            .create_target(
                CreateBrowserTargetRequest {
                    canvas: None,
                    url: "about:blank".into(),
                },
                &CancellationSource::new().token(),
            )
            .await
    });
    let _ = next_request(&outbound).await;
    host.unregister(3);
    assert_eq!(
        request.await.unwrap(),
        Err(BrowserError::CapabilityUnavailable)
    );
    assert!(outbound.listener().drain().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_retires_the_request_and_accepts_its_late_terminal_response() {
    let resources = Arc::new(Mutex::new(ResourceStore::default()));
    let mut host = browser_host(resources);
    host.owner = Some(11);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        11,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let source = CancellationSource::new();
    let token = source.token();
    let request_host = Arc::clone(&host);
    let request = tokio::spawn(async move {
        request_host
            .create_target(
                CreateBrowserTargetRequest {
                    canvas: None,
                    url: "about:blank".into(),
                },
                &token,
            )
            .await
    });
    let outbound_request = next_request(&outbound).await;
    let request_id = outbound_request["id"].as_str().unwrap().to_owned();

    source.cancel();
    assert!(matches!(
        request.await.unwrap(),
        Err(BrowserError::Cancelled(_))
    ));
    let cancellation = next_request(&outbound).await;
    assert_eq!(cancellation["method"], "$/cancelRequest");
    assert_eq!(cancellation["params"]["id"], request_id);
    assert!(
        host.clients
            .handle_response(
                11,
                json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": { "code": -32800, "message": "Request cancelled", "data": null },
                }),
            )
            .unwrap()
    );
}

async fn next_request(outbound: &NotificationQueue) -> Value {
    let listener = outbound.listener();
    assert!(listener.wait().await);
    listener.drain().into_iter().next().unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_page_list_filters_other_threads_and_retires_closed_targets() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    {
        let mut state = host.state.lock().unwrap();
        let own = BrowserTargetOwner {
            connection_id: 7,
            thread_id: host.thread_id().unwrap().clone(),
        };
        state.target_owners.insert("own-page".into(), own.clone());
        state.target_owners.insert("closed-page".into(), own);
        state.target_owners.insert(
            "private-page".into(),
            BrowserTargetOwner {
                connection_id: 7,
                thread_id: ash_protocol::ThreadId::new("other-thread").unwrap(),
            },
        );
    }
    let host = Arc::new(host);
    let worker_host = Arc::clone(&host);
    let worker = tokio::spawn(async move {
        worker_host
            .list_targets(&CancellationSource::new().token())
            .await
    });
    let request = next_request(&outbound).await;
    assert_eq!(request["method"], "browser/list");
    assert_eq!(request["params"]["threadId"], "browser-thread");
    host.clients.handle_response(7, json!({"jsonrpc":"2.0", "id":request["id"], "result":{"pages":[
        {"targetId":"own-page", "url":"https://example.test/", "title":"Own page", "loading":false},
        {"targetId":"private-page", "url":"https://private.test/", "title":"Private page", "loading":false}
    ]}})).unwrap();
    let pages = worker.await.unwrap().unwrap();
    assert_eq!(
        pages
            .iter()
            .map(|page| page.target_id.0.as_str())
            .collect::<Vec<_>>(),
        ["own-page"]
    );
    let state = host.state.lock().unwrap();
    assert!(!state.target_owners.contains_key("closed-page"));
    assert!(state.target_owners.contains_key("private-page"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn task_binding_never_borrows_another_window_or_a_replayed_command() {
    let host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    for owner in [1, 2] {
        host.register(
            owner,
            ClientBrowserCapability {
                version: 3,
                observe: true,
                input: true,
            },
            NotificationQueue::default(),
        );
    }
    let thread = ash_protocol::ThreadId::new("browser-thread").unwrap();
    let turn = ash_protocol::TurnId::new("browser-turn").unwrap();
    let receipt = || {
        Ok(core_api::TurnReceipt {
            turn_id: turn.clone(),
            sequence: 1,
        })
    };
    host.clients
        .submit_turn(
            &thread,
            Some(2),
            crate::client_host::TextDocumentMode::Client,
            receipt,
        )
        .await
        .unwrap();
    assert_eq!(host.for_turn(&thread, &turn).unwrap().create_owner(), Ok(2));
    host.clients
        .submit_turn(
            &thread,
            Some(1),
            crate::client_host::TextDocumentMode::Client,
            receipt,
        )
        .await
        .unwrap();
    assert_eq!(host.for_turn(&thread, &turn).unwrap().create_owner(), Ok(2));
    assert_eq!(
        host.create_owner(),
        Err(BrowserError::CapabilityUnavailable)
    );
    let other_turn = ash_protocol::TurnId::new("web-turn").unwrap();
    host.clients
        .submit_turn(
            &thread,
            None,
            crate::client_host::TextDocumentMode::Client,
            || {
                Ok(core_api::TurnReceipt {
                    turn_id: other_turn.clone(),
                    sequence: 2,
                })
            },
        )
        .await
        .unwrap();
    assert!(matches!(
        host.for_turn(&thread, &other_turn),
        Err(BrowserError::CapabilityUnavailable)
    ));
    host.state.lock().unwrap().target_owners.insert(
        "other-window".into(),
        BrowserTargetOwner {
            connection_id: 1,
            thread_id: thread.clone(),
        },
    );
    assert_eq!(
        host.for_turn(&thread, &turn).unwrap().target_owner(
            &BrowserTargetId("other-window".into()),
            BrowserHostOperation::Observe
        ),
        Err(BrowserError::CapabilityUnavailable)
    );
    host.unregister(2);
    assert!(matches!(
        host.for_turn(&thread, &turn),
        Err(BrowserError::CapabilityUnavailable)
    ));
}

fn browser_host(resources: Arc<Mutex<ResourceStore>>) -> BrowserHost {
    let mut host = BrowserHost::new(
        resources,
        Arc::new(crate::client_host::ClientHost::default()),
        Arc::new(|_, _, _, _| {
            Box::pin(async { Err(core_api::BrowserError::CapabilityUnavailable) })
        }),
    );
    host.thread_id = Some(ash_protocol::ThreadId::new("browser-thread").unwrap());
    host
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_page_sharing_requires_host_acknowledgement_and_the_exact_thread_and_connection() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let host = Arc::new(host);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let target = BrowserTargetId("user-page".into());
    assert_eq!(
        host.target_owner(&target, BrowserHostOperation::Observe),
        Err(BrowserError::TargetUnavailable(target.clone()))
    );
    for thread_ids in [vec!["browser-thread".into()], Vec::new()] {
        let worker_host = Arc::clone(&host);
        let worker = tokio::spawn(async move {
            worker_host
                .set_sharing(
                    7,
                    &BrowserSharingSetParams {
                        target_id: "user-page".into(),
                        thread_ids,
                    },
                    &CancellationSource::new().token(),
                )
                .await
        });
        let request = next_request(&outbound).await;
        assert_eq!(request["method"], "browser/sharing/set");
        host.clients
            .handle_response(
                7,
                json!({ "jsonrpc": "2.0", "id": request["id"], "result": null }),
            )
            .unwrap();
        worker.await.unwrap().unwrap();
        if request["params"]["threadIds"]
            .as_array()
            .unwrap()
            .is_empty()
        {
            assert_eq!(
                host.target_owner(&target, BrowserHostOperation::Observe),
                Err(BrowserError::TargetUnavailable(target.clone()))
            );
        } else {
            assert_eq!(
                host.target_owner(&target, BrowserHostOperation::Observe)
                    .unwrap(),
                7
            );
            for operation in [BrowserHostOperation::Input, BrowserHostOperation::Lifecycle] {
                assert_eq!(
                    host.target_owner(&target, operation),
                    Err(BrowserError::TargetUnavailable(target.clone()))
                );
            }
            let mut other = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
            other.state = Arc::clone(&host.state);
            other.owner = Some(7);
            other.thread_id = Some(ash_protocol::ThreadId::new("another-thread").unwrap());
            assert_eq!(
                other.target_owner(&target, BrowserHostOperation::Observe),
                Err(BrowserError::TargetUnavailable(target.clone()))
            );
            other.thread_id = host.thread_id.clone();
            other.owner = Some(8);
            assert_eq!(
                other.target_owner(&target, BrowserHostOperation::Observe),
                Err(BrowserError::CapabilityUnavailable)
            );
        }
    }
    host.unregister(7);
    assert!(host.state.lock().unwrap().shared_targets.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_network_requests_use_exact_tool_authority_and_fail_closed_after_release() {
    use ash_core::ToolService;
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let interactions = Arc::new(BrowserNetworkInteractions::default());
    let facts = ash_core::ToolExecutionFacts::test_turn();
    let identity = facts.execution_identity().unwrap();
    host.clients
        .submit_turn(
            identity.thread_id(),
            Some(7),
            crate::client_host::TextDocumentMode::Client,
            || {
                Ok(core_api::TurnReceipt {
                    turn_id: identity.turn_id().clone(),
                    sequence: 1,
                })
            },
        )
        .await
        .unwrap();
    let review = crate::browser_tool::BrowserToolService::new(Arc::new(
        host.for_turn(identity.thread_id(), identity.turn_id())
            .unwrap(),
    ))
    .prepare_with_facts(
        &ash_protocol::ToolCall {
            id: ash_protocol::ToolCallId::new("open-call").unwrap(),
            name: ash_protocol::ToolName::new("browser_open").unwrap(),
            arguments: json!({"url":"https://allowed.test/"}),
        },
        &facts,
    )
    .await
    .unwrap();
    let source = CancellationSource::new();
    let lease = Arc::new(
        host.with_network_policy(
            crate::network_policy::ExecutionNetworkPolicy::new(review, interactions.clone()),
            &source.token(),
        )
        .unwrap(),
    );
    let worker = {
        let lease = Arc::clone(&lease);
        tokio::spawn(async move {
            lease
                .host
                .create_target(
                    CreateBrowserTargetRequest {
                        canvas: None,
                        url: "https://allowed.test/".into(),
                    },
                    &CancellationSource::new().token(),
                )
                .await
        })
    };
    let create = next_request(&outbound).await;
    let params = ash_app_server_protocol::protocol::browser::BrowserNetworkAuthorizeParams {
        network_token: create["params"]["networkToken"].as_str().unwrap().into(),
        url: "https://allowed.test/script".into(),
        method: "GET".into(),
        subresource: None,
    };
    assert!(!lease.host.authorize_network(8, &params).await);
    // A host with only interactive approval must not be asked about a passive load.
    let mut passive = params.clone();
    passive.subresource = Some(true);
    assert!(!lease.host.authorize_network(7, &passive).await);
    assert!(interactions.reviews.lock().unwrap().is_empty());
    assert!(lease.host.authorize_network(7, &params).await);
    assert!(
        !lease
            .host
            .authorize_network(
                7,
                &ash_app_server_protocol::protocol::browser::BrowserNetworkAuthorizeParams {
                    url: "https://blocked.test/redirect".into(),
                    ..params.clone()
                }
            )
            .await
    );
    assert!(
        !lease
            .host
            .authorize_network(
                7,
                &ash_app_server_protocol::protocol::browser::BrowserNetworkAuthorizeParams {
                    url: "wss://allowed.test/socket".into(),
                    ..params.clone()
                }
            )
            .await
    );
    lease
        .host
        .clients
        .handle_response(
            7,
            json!({"jsonrpc":"2.0","id":create["id"],"result":{"targetId":"network-page"}}),
        )
        .unwrap();
    worker.await.unwrap().unwrap();
    assert_eq!(interactions.reviews.lock().unwrap().len(), 2);
    source.cancel();
    assert!(!lease.host.authorize_network(7, &params).await);
    let state = Arc::clone(&lease.host.state);
    drop(lease);
    assert!(state.lock().unwrap().network_grants.is_empty());
}

#[derive(Default)]
struct BrowserNetworkInteractions {
    reviews: Mutex<Vec<ash_action_policy::ActionReviewRequest>>,
}
impl ash_core::ToolInteractionService for BrowserNetworkInteractions {
    fn approve_network_async<'a>(
        &'a self,
        request: &'a ash_action_policy::ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> ash_core::ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        Box::pin(async move {
            use core_api::ActionPolicyService;
            assert!(matches!(
                crate::browser_tool::BrowserToolPolicy
                    .decide_async(None, request, &CancellationSource::new().token())
                    .await,
                Ok(ash_action_policy::ExecutionDecision::AskUser(_))
            ));
            let allowed = request
                .action()
                .required_capabilities()
                .iter()
                .any(|capability| capability.scope().contains("allowed.test:443"));
            self.reviews.lock().unwrap().push(request.clone());
            Ok(if allowed {
                ash_protocol::ActionApprovalDecision::ApproveOnce
            } else {
                ash_protocol::ActionApprovalDecision::Decline
            })
        })
    }
    fn request_user_input_async<'a>(
        &'a self,
        _: ash_protocol::RequestUserInput,
    ) -> ash_core::ToolInteractionFuture<'a, ash_core::ToolUserInputOutcome> {
        Box::pin(async move { Err(core_api::CoreError::Policy("unexpected user input".into())) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn legacy_browser_host_cannot_enable_advanced_cdp_even_when_the_client_opts_in() {
    let mut host = browser_host(Arc::new(Mutex::new(ResourceStore::default())));
    host.owner = Some(7);
    let outbound = NotificationQueue::default();
    host.register(
        7,
        ClientBrowserCapability {
            version: 3,
            observe: true,
            input: true,
        },
        outbound.clone(),
    );
    let anchor = BrowserTargetId("browser_target_anchor".into());
    host.state.lock().unwrap().target_owners.insert(
        anchor.0.clone(),
        BrowserTargetOwner {
            connection_id: 7,
            thread_id: host.thread_id().unwrap().clone(),
        },
    );
    let settings = ash_app_server_protocol::protocol::browser::BrowserConfigureParams {
        enabled: true,
        cdp_enabled: true,
    };
    assert!(host.configure(8, &settings).is_err());
    for cdp_enabled in [false, true, false, true] {
        host.configure(
            7,
            &ash_app_server_protocol::protocol::browser::BrowserConfigureParams {
                enabled: true,
                cdp_enabled,
            },
        )
        .unwrap();
        for operation in [
            BrowserCdpOperation::Command {
                method: "DOM.setFileInputFiles".into(),
                params: json!({"files":["/unapproved/secret.txt"], "backendNodeId":1})
                    .as_object()
                    .unwrap()
                    .clone(),
                session_id: None,
            },
            BrowserCdpOperation::Command {
                method: "Runtime.evaluate".into(),
                params: serde_json::Map::new(),
                session_id: Some("cached-child-session".into()),
            },
            BrowserCdpOperation::ReadEvents,
            BrowserCdpOperation::Close,
        ] {
            assert!(matches!(
                host.perform(
                    BrowserAction::Cdp {
                        target_id: anchor.clone(),
                        operation,
                    },
                    &CancellationSource::new().token(),
                )
                .await,
                Err(BrowserError::CapabilityUnavailable)
            ));
        }
        assert!(outbound.listener().drain().is_empty());
        // Ordinary browser authority remains usable with advanced CDP disabled.
        assert!(host.owner_availability().1);
        assert_eq!(
            host.target_owner(&anchor, BrowserHostOperation::Input)
                .unwrap(),
            7
        );
    }
}
