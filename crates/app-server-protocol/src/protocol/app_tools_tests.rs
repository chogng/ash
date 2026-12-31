use super::*;
use serde_json::json;

#[test]
fn application_host_roundtrip_preserves_explicit_identity_and_operation() {
    let wire = json!({"sessionId":"session-1","threadId":"thread-1","turnId":"turn-1","operation":{"type":"moveSession","sessionId":"session-2","sectionId":null}});
    let decoded: AppHostRequestParams = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), wire);
    assert!(
        serde_json::from_value::<AppHostOperation>(
            json!({"type":"confetti","targetWindow":"focused"})
        )
        .is_err()
    );
    assert!(
        serde_json::from_value::<AppToolsCapability>(json!({"version":1,"agents":true})).is_err()
    );
}

#[test]
fn worksheet_reads_preserve_page_coordinates_and_legacy_calls() {
    for wire in [
        json!({"type":"readBoundArtifact"}),
        json!({"type":"readBoundArtifact","objectId":"scene"}),
        json!({"type":"readBoundArtifact","sheet":{"range":"B2:D20","offset":3,"limit":5,
            "columnOffset":1,"textOffset":2,"revision":"a".repeat(64)}}),
    ] {
        let operation: AppHostOperation = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(operation).unwrap(), wire);
    }
    for sheet in [json!({"offset":-1}), json!({"binding":"another"})] {
        assert!(
            serde_json::from_value::<AppHostOperation>(
                json!({"type":"readBoundArtifact","sheet":sheet})
            )
            .is_err()
        );
    }
}

#[test]
fn task_host_operations_preserve_run_and_recipe_identities() {
    for wire in [
        json!({"type":"tasksList","directory":"/repo"}),
        json!({"type":"tasksDescribe","directory":"/repo","taskId":"check","revision":"a".repeat(64)}),
        json!({"type":"tasksRun","directory":"/repo","taskId":"check","revision":"a".repeat(64)}),
        json!({"type":"tasksStatus","directory":"/repo","runId":"run-1"}),
        json!({"type":"tasksOutput","directory":"/repo","runId":"run-1","cursor":12,"maxCharacters":4096}),
        json!({"type":"tasksCancel","directory":"/repo","runId":"run-1"}),
    ] {
        let operation: AppHostOperation = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(operation).unwrap(), wire);
    }
    assert!(serde_json::from_value::<AppHostOperation>(json!({"type":"tasksOutput","directory":"/repo","runId":"run-1","cursor":-1,"maxCharacters":4096})).is_err());
}

#[test]
fn model_comparison_host_operation_keeps_selections_separate_from_caller_identity() {
    let first = json!({"sourceId":"directory","agent":"Review","model":{"provider":"one","model":"same"},"reasoningEffort":"high"});
    let second = json!({"sourceId":"directory","agent":"Review","model":{"provider":"two","model":"same"},"reasoningEffort":null});
    let wire = json!({"sessionId":"session-1","threadId":"thread-1","turnId":"turn-1","operation":{
        "type":"createModelComparison","workspaceMode":"folderless","prompt":"Review the patch",
        "attempts":[first,second],"judge":null,"synthesizer":null
    }});
    let request: AppHostRequestParams = serde_json::from_value(wire.clone()).unwrap();
    assert_eq!(serde_json::to_value(request).unwrap(), wire);
    let mut invalid = wire;
    invalid["operation"]["attempts"][0]["approvalMode"] = json!("bypassPermissions");
    assert!(serde_json::from_value::<AppHostRequestParams>(invalid).is_err());
}
