use std::sync::Arc;

use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationSource;
use ash_core::ToolService;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use core_api::CoreError;
use serde_json::json;

use super::policy;
use super::runtime::Source;
use crate::client_host::ClientHost;
use crate::tool_composition::compose_test_tools;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_and_runtime_agree_without_starting_a_provider() {
    let home = tempfile::tempdir().unwrap();
    let source = Source::Download {
        home: home.path().to_owned(),
        network_policy: Default::default(),
    }
    .bind(Arc::new(ClientHost::default()));
    let generation = compose_test_tools(vec![source]).unwrap().unwrap();
    let mut registered = generation.tools.definitions();
    registered.sort_by(|left, right| left.name.cmp(&right.name));
    let exported = crate::tests::server()
        .await
        .tool_catalog_for_export()
        .into_iter()
        .filter(|tool| tool.name.as_str().starts_with("computer_use_"))
        .collect::<Vec<_>>();
    assert_eq!(registered, exported);
    let examples = [
        ("computer_use_select_window", json!({"query": null})),
        ("computer_use_observe", json!({"screenshot": false})),
        (
            "computer_use_act",
            json!({"observation": 1, "element": 0, "action": "invoke", "value": null}),
        ),
        ("computer_use_release", json!({})),
    ];
    assert_eq!(exported.len(), examples.len());
    let cancellation = CancellationSource::new();
    for (name, arguments) in examples {
        let call = ToolCall {
            id: ToolCallId::new(name).unwrap(),
            name: ToolName::new(name).unwrap(),
            arguments,
        };
        let request = generation
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        assert_eq!(request.provenance().source_id(), name);
        assert!(matches!(
            generation
                .policy
                .decide_async(None, &request, &cancellation.token())
                .await
                .unwrap(),
            ExecutionDecision::RunUnsandboxed { .. }
        ));
    }
    assert_eq!(home.path().read_dir().unwrap().count(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn malformed_arguments_and_unregistered_operations_are_rejected() {
    let source = Source::Bundled("unused.exe".into()).bind(Arc::new(ClientHost::default()));
    let generation = compose_test_tools(vec![source]).unwrap().unwrap();
    let cancellation = CancellationSource::new();
    let mut call = ToolCall {
        id: ToolCallId::new("invalid").unwrap(),
        name: ToolName::new("computer_use_release").unwrap(),
        arguments: json!({"extra": 1}),
    };
    assert!(matches!(
        generation
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await,
        Err(CoreError::Policy(_))
    ));
    call.name = ToolName::new("computer_use_release_all").unwrap();
    let forged = policy::review(&call).unwrap();
    assert!(matches!(
        generation
            .policy
            .decide_async(None, &forged, &cancellation.token())
            .await,
        Err(CoreError::Policy(_))
    ));
}
