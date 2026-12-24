use super::snapshot_tool_profile;
use super::validate_tool_profile_definitions;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use serde_json::json;

fn definition(name: &str, description: &str) -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(name).unwrap(),
        description: description.into(),
        parameters: json!({
            "type": "object",
            "properties": {},
            "required": [],
            "additionalProperties": false
        }),
        strict: true,
    }
}

#[test]
fn profile_digest_is_stable_and_order_sensitive() {
    let definitions = vec![definition("read_file", "Read"), definition("edit", "Edit")];
    let first = snapshot_tool_profile(&definitions).unwrap();
    let second = snapshot_tool_profile(&definitions).unwrap();
    assert_eq!(first, second);
    assert_eq!(
        first.definition_digest,
        "sha256:25cfb1c83f13d99c467071270a386191fbe6697f16a76a1f7f0d631a2340ed77"
    );
    assert!(validate_tool_profile_definitions(&first, &definitions, &crate::NoTools).is_ok());

    let reversed = definitions.into_iter().rev().collect::<Vec<_>>();
    assert!(validate_tool_profile_definitions(&first, &reversed, &crate::NoTools).is_err());
}

#[test]
fn selected_catalog_rejects_excluded_calls_before_the_frozen_binder() {
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    let called = Arc::new(AtomicBool::new(false));
    let observed = called.clone();
    let catalog = crate::model_tool_catalog::ModelToolCatalogSnapshot::new(vec![
        definition("read_file", "Read"),
        definition("write_file", "Write"),
    ])
    .with_binder(move |_, _| {
        observed.store(true, Ordering::SeqCst);
        Ok(None)
    })
    .restrict_to_names(&[ToolName::new("read_file").unwrap()]);
    assert_eq!(
        catalog
            .definitions()
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        ["read_file"]
    );
    let mut call = ash_protocol::ToolCall {
        id: ash_protocol::ToolCallId::new("call").unwrap(),
        name: ToolName::new("write_file").unwrap(),
        arguments: json!({}),
    };
    assert!(matches!(
        catalog.bind_call(&call, ash_protocol::ToolCallCaller::Direct),
        Some(Err(crate::CoreError::Policy(_)))
    ));
    assert!(!called.load(Ordering::SeqCst));
    call.name = ToolName::new("read_file").unwrap();
    assert!(matches!(
        catalog.bind_call(&call, ash_protocol::ToolCallCaller::Direct),
        Some(Ok(None))
    ));
    assert!(called.load(Ordering::SeqCst));
}

#[tokio::test]
async fn session_visibility_filters_only_the_selected_invocation() {
    let mut original = crate::ModelToolCatalogSnapshot::new(vec![
        definition("read_file", "Read file"),
        definition("read_document", "Read document"),
    ]);
    original.bind_session_visibility("read_document", |id| id.as_str() == "bound");
    let other = original
        .clone()
        .for_session(&ash_protocol::SessionId::new("other").unwrap())
        .await
        .unwrap();
    assert_eq!(other.definitions(), &original.definitions()[..1]);
    let bound = original
        .clone()
        .for_session(&ash_protocol::SessionId::new("bound").unwrap())
        .await
        .unwrap();
    assert_eq!(bound.definitions(), original.definitions());
}

#[tokio::test]
async fn session_parameters_only_narrow_the_visible_invocation() {
    let mut original = crate::ModelToolCatalogSnapshot::new(vec![
        definition("environment", "Execute"),
        definition("excluded", "Excluded"),
    ]);
    let session = ash_protocol::SessionId::new("session").unwrap();
    original.bind_session_parameters("environment", |session, parameters| {
        Box::pin(async move {
            assert_eq!(session.as_str(), "session");
            parameters["properties"]["environment"] = json!({"enum": ["env123"]});
            Ok(())
        })
    });
    original.bind_session_parameters("excluded", |_, _| panic!("excluded tool"));
    let catalog = original
        .clone()
        .restrict_to_names(&[ToolName::new("environment").unwrap()])
        .for_session(&session)
        .await
        .unwrap();
    assert_eq!(
        catalog.definitions()[0].parameters["properties"]["environment"]["enum"],
        json!(["env123"])
    );
    assert_eq!(
        original.definitions()[0].parameters["properties"],
        json!({})
    );
}

#[test]
fn derived_catalog_keeps_the_inflight_schema_scope_and_binder() {
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;
    let calls = Arc::new(AtomicUsize::new(0));
    let observed = calls.clone();
    let original = crate::ModelToolCatalogSnapshot::new(vec![
        definition("read_file", "Read"),
        definition("write_file", "Write"),
    ])
    .with_binder(move |_, _| {
        observed.fetch_add(1, Ordering::SeqCst);
        Ok(None)
    });
    let expected = original.definitions().to_vec();
    let restricted = original
        .clone()
        .restrict_to_names(&[ToolName::new("read_file").unwrap()]);
    assert_eq!(original.definitions(), expected);
    assert_eq!(restricted.definitions(), &expected[..1]);
    let call = ash_protocol::ToolCall {
        id: ash_protocol::ToolCallId::new("write").unwrap(),
        name: ToolName::new("write_file").unwrap(),
        arguments: json!({}),
    };
    assert!(matches!(
        restricted.bind_call(&call, ash_protocol::ToolCallCaller::Direct),
        Some(Err(crate::CoreError::Policy(_)))
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert!(matches!(
        original.bind_call(&call, ash_protocol::ToolCallCaller::Direct),
        Some(Ok(None))
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    #[cfg(feature = "code-mode")]
    {
        let expanded = original
            .clone()
            .with_additional_definitions(vec![definition("exec", "Execute")]);
        assert_eq!(expanded.definitions().len(), 3);
        assert_eq!(original.definitions(), expected);
    }
}
