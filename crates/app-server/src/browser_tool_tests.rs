use super::*;
use crate::browser_host::BrowserHost;
use crate::resource_store::ResourceStore;
use ash_async_utils::CancellationSource;
use ash_protocol::ToolCallId;
use serde_json::json;
use std::sync::Mutex;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tools_are_complete_strict_and_require_one_time_approval() {
    let service = browser_service().await;
    let definitions = service.definitions();
    assert_eq!(definitions.len(), 22);
    assert!(definitions.iter().all(|definition| definition.strict));
    assert!(
        definitions
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );
    assert!(
        definitions
            .iter()
            .any(|definition| definition.name.as_str() == "browser_close")
    );

    let review = service
        .prepare_with_facts(
            &call("browser_open", json!({ "url": "https://example.test/" })),
            &ash_core::ToolExecutionFacts::test_turn(),
        )
        .await
        .unwrap();
    assert_eq!(review.action().kind(), &ActionKind::BrowserInteraction);
    assert_eq!(review.action().required_capabilities().iter().count(), 1);
    assert!(matches!(
        BrowserToolPolicy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_user_control_and_download_use_the_existing_target_review() {
    let service = browser_service().await;
    for (tool, arguments) in [
        (
            "browser_request_user_control",
            json!({"target_id": "browser_target_1"}),
        ),
        (
            "browser_download",
            json!({"target_id": "browser_target_1", "node_id": "5"}),
        ),
    ] {
        let tool = call(tool, arguments);
        let request = service.materialize(&tool).unwrap();
        assert_eq!(
            request.target_id(),
            Some(&BrowserTargetId("browser_target_1".into()))
        );
        let review = service
            .prepare_with_facts(&tool, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        assert_eq!(review.action().kind(), &ActionKind::BrowserInteraction);
    }
    assert!(
        service
            .materialize(&call(
                "browser_download",
                json!({"target_id": "browser_target_1", "node_id": "0"}),
            ))
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tools_reject_privileged_urls_and_ambiguous_element_ids() {
    let service = browser_service().await;
    for url in [
        "http://example.test/",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "https://user:secret@example.test/",
    ] {
        assert!(
            service
                .prepare_with_facts(
                    &call("browser_open", json!({ "url": url })),
                    &ash_core::ToolExecutionFacts::test_turn()
                )
                .await
                .is_err()
        );
    }
    for node_id in ["0", "01", "+1", "active-element"] {
        assert!(
            service
                .prepare_with_facts(
                    &call(
                        "browser_click",
                        json!({ "target_id": "browser_target_1", "node_id": node_id }),
                    ),
                    &ash_core::ToolExecutionFacts::test_turn()
                )
                .await
                .is_err()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn canvas_open_validates_identity_and_uses_the_existing_browser_review() {
    let service = browser_service().await;
    let valid = json!({"url":"https://example.test/app", "canvas":{"instance_id":"preview-1", "title":"Preview"}});
    let request = service
        .materialize(&call("browser_open", valid.clone()))
        .unwrap();
    assert!(matches!(
        request,
        BrowserToolRequest::Open {
            canvas: Some(_),
            ..
        }
    ));
    assert_eq!(
        service
            .prepare_with_facts(
                &call("browser_open", valid),
                &ash_core::ToolExecutionFacts::test_turn()
            )
            .await
            .unwrap()
            .action()
            .kind(),
        &ActionKind::BrowserInteraction
    );
    for canvas in [
        json!({"instance_id":"../other", "title":"Preview"}),
        json!({"instance_id":"preview", "title":" "}),
        json!({"instance_id":"preview", "title":"Preview", "thread_id":"other"}),
    ] {
        assert!(
            service
                .prepare_with_facts(
                    &call(
                        "browser_open",
                        json!({"url":"https://example.test/app", "canvas":canvas})
                    ),
                    &ash_core::ToolExecutionFacts::test_turn()
                )
                .await
                .is_err()
        );
    }
}

#[tokio::test]
async fn registered_canvas_tools_admit_only_type_identity_without_model_supplied_session_or_source()
{
    let service = browser_service().await;
    assert!(matches!(
        service
            .materialize(&call("canvas_list", json!({})))
            .unwrap(),
        BrowserToolRequest::CanvasList
    ));
    let valid =
        json!({"extension_id":"fixture.extension", "canvas_id":"board", "instance_id":"preview"});
    assert!(matches!(
        service
            .materialize(&call("canvas_open", valid.clone()))
            .unwrap(),
        BrowserToolRequest::CanvasOpen(_)
    ));
    for (key, value) in [
        ("session_id", "forged"),
        ("thread_id", "forged"),
        ("url", "https://forged.test"),
    ] {
        let mut arguments = valid.clone();
        arguments[key] = json!(value);
        assert!(
            service
                .materialize(&call("canvas_open", arguments))
                .is_err()
        );
    }
    for invalid in ["", "../board", "board/other", "board?token=secret"] {
        let mut arguments = valid.clone();
        arguments["canvas_id"] = json!(invalid);
        assert!(
            service
                .materialize(&call("canvas_open", arguments))
                .is_err()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn additional_browser_tools_validate_input_before_requesting_authority() {
    let service = browser_service().await;
    for (name, arguments) in [
        (
            "browser_cdp",
            json!({"target_id":"page", "method":"Runtime.evaluate", "params_json":"{}", "session_id":null}),
        ),
        ("browser_cdp_events", json!({"target_id":"page"})),
        ("browser_cdp_close", json!({"target_id":"page"})),
        ("browser_list_pages", json!({})),
        ("browser_hover", json!({"target_id":"page", "node_id":"1"})),
        (
            "browser_drag",
            json!({"target_id":"page", "source_node_id":"1", "destination_node_id":"2"}),
        ),
        (
            "browser_handle_dialog",
            json!({"target_id":"page", "accept":true, "prompt_text":"answer"}),
        ),
        (
            "browser_run_playwright",
            json!({"target_id":"page", "code":"return await page.title();"}),
        ),
    ] {
        let review = service
            .prepare_with_facts(
                &call(name, arguments),
                &ash_core::ToolExecutionFacts::test_turn(),
            )
            .await
            .unwrap();
        assert!(matches!(
            BrowserToolPolicy
                .decide_async(None, &review, &CancellationSource::new().token())
                .await,
            Ok(ExecutionDecision::AskUser(_))
        ));
    }
    for (name, arguments) in [
        (
            "browser_cdp",
            json!({"target_id":"page", "method":"Runtime.evaluate", "params_json":"[]", "session_id":null}),
        ),
        (
            "browser_cdp",
            json!({"target_id":"page", "method":"Runtime.evaluate.extra", "params_json":"{}", "session_id":null}),
        ),
        ("browser_list_pages", json!({"thread_id":"other"})),
        (
            "browser_drag",
            json!({"target_id":"page", "source_node_id":"1", "destination_node_id":"-2"}),
        ),
        (
            "browser_handle_dialog",
            json!({"target_id":"page", "accept":"true", "prompt_text":null}),
        ),
        (
            "browser_run_playwright",
            json!({"target_id":"page", "code":" "}),
        ),
        (
            "browser_run_playwright",
            json!({"target_id":"page", "code":"a".repeat(32769)}),
        ),
    ] {
        assert!(
            service
                .prepare_with_facts(
                    &call(name, arguments),
                    &ash_core::ToolExecutionFacts::test_turn()
                )
                .await
                .is_err()
        );
    }
}

fn call(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        id: ToolCallId::new(format!("{name}-call")).unwrap(),
        name: ToolName::new(name).unwrap(),
        arguments,
    }
}

async fn browser_service() -> BrowserToolService {
    let clients = Arc::new(crate::client_host::ClientHost::default());
    let host = BrowserHost::new(
        Arc::new(Mutex::new(ResourceStore::default())),
        Arc::clone(&clients),
        Arc::new(|_, _, _, _| {
            Box::pin(async { Err(core_api::BrowserError::CapabilityUnavailable) })
        }),
    );
    host.register(
        1,
        ash_app_server_protocol::protocol::common::BrowserCapability {
            version: 4,
            observe: true,
            input: true,
        },
        crate::server::notification_queue::NotificationQueue::default(),
    );
    let facts = ash_core::ToolExecutionFacts::test_turn();
    let identity = facts.execution_identity().unwrap();
    clients
        .submit_turn(
            identity.thread_id(),
            Some(1),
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
    BrowserToolService::new(Arc::new(host))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_file_upload_review_includes_each_path_without_granting_file_access() {
    let service = browser_service().await;
    let review = service.prepare_with_facts(&call("browser_cdp", json!({
        "target_id":"page", "method":"DOM.setFileInputFiles",
        "params_json":r#"{"files":["/project/allowed.txt","/private/secret.txt"],"backendNodeId":1}"#,
        "session_id":null,
    })),&ash_core::ToolExecutionFacts::test_turn()).await.unwrap();
    assert_eq!(review.action().required_capabilities().iter().count(), 3);
    assert!(matches!(
        BrowserToolPolicy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
}
