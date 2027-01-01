use super::catalog::definitions;
use super::*;

struct Host;
impl AppToolHost for Host {
    fn execute_async<'a>(
        &'a self,
        _: AppToolOperation,
        _: &'a AppToolContext,
        _: &'a CancellationToken,
    ) -> AppToolFuture<'a> {
        Box::pin(async move { Ok(json!({"executed":true})) })
    }
}
fn call(name: &str, arguments: Value) -> ToolCall {
    ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: ToolName::new(name).unwrap(),
        arguments,
    }
}

#[tokio::test]
async fn extension_tools_constrain_the_project_and_require_review_before_side_effects() {
    let directory = std::env::current_dir().unwrap();
    let tools = AppToolService::new(Arc::new(Host));
    let check = json!({"directory":directory});
    let run = json!({"directory":directory,"target":"agents"});
    let create = json!({"directory":directory,"template":"rust","name":"word-count"});
    for (tool, args, approval) in [
        ("ash_extension_check", check, false),
        ("ash_extension_create", create, true),
        ("ash_extension_run", run, true),
    ] {
        let request = tools
            .prepare_with_facts(
                &call(tool, args.clone()),
                &ash_core::ToolExecutionFacts::default(),
            )
            .await
            .unwrap();
        let decision = AppToolPolicy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
            .unwrap();
        assert_eq!(matches!(decision, ExecutionDecision::AskUser(_)), approval);
        let mut injected = args;
        injected["command"] = json!("unexpected");
        assert!(
            tools
                .prepare_with_facts(
                    &call(tool, injected),
                    &ash_core::ToolExecutionFacts::default()
                )
                .await
                .is_err()
        );
    }
    for name in ["../project", "a/b", "-a", "a--b", "a-", "a.b", "Ab"] {
        assert!(
            tools
                .prepare_with_facts(
                    &call(
                        "ash_extension_create",
                        json!({"directory":directory,"name":name,"template":"rust"})
                    ),
                    &ash_core::ToolExecutionFacts::default()
                )
                .await
                .is_err()
        );
    }
    assert!(
        tools
            .prepare_with_facts(
                &call("ash_extension_check", json!({"directory":"relative"})),
                &ash_core::ToolExecutionFacts::default()
            )
            .await
            .is_err()
    );
    assert!(
        tools
            .prepare_with_facts(
                &call(
                    "ash_extension_run",
                    json!({"directory":directory,"target":"shell"})
                ),
                &ash_core::ToolExecutionFacts::default()
            )
            .await
            .is_err()
    );
}

#[test]
fn list_threads_bounds_the_page_and_rejects_partial_cursors() {
    for args in [
        json!({"limit":0}),
        json!({"limit":51}),
        json!({"cursor":{"sessionId":"id"}}),
    ] {
        assert!(AppToolService::operation(&call("list_threads", args)).is_err());
    }
    assert!(
        AppToolService::operation(&call(
            "list_threads",
            json!({"archived":true,"limit":50,"cursor":null})
        ))
        .is_ok()
    );
}

#[test]
fn parser_rejects_spoofed_identity_and_ambiguous_operations() {
    assert!(
        AppToolService::operation(&call(
            "list_threads",
            json!({"tool":"create_thread","title":"hidden"})
        ))
        .is_err()
    );
    assert!(AppToolService::operation(&call("create_thread", json!({"title":""}))).is_err());
    assert!(
        AppToolService::operation(&call(
            "open_in_ash",
            json!({"target":{"type":"file","path":"/a","line":0}})
        ))
        .is_err()
    );
    assert!(AppToolService::operation(&call("list_threads", json!({"connection_id":7}))).is_err());
}

#[test]
fn comparison_tools_require_nullable_choices_and_filters_in_strict_calls() {
    let tools = definitions();
    for (name, fields) in [
        ("create_model_comparison", ["judge", "synthesizer"]),
        ("list_model_comparisons", ["workspace", "cursor"]),
    ] {
        let tool = tools
            .iter()
            .find(|tool| tool.name.as_str() == name)
            .unwrap();
        assert!(tool.strict);
        let properties = &tool.parameters["properties"];
        let required = tool.parameters["required"].as_array().unwrap();
        for field in fields {
            assert!(required.contains(&json!(field)));
            let schema = &properties[field];
            if name == "create_model_comparison" {
                let attempt = &properties["attempts"]["items"];
                assert_eq!(attempt["type"], "object");
                let effort = &attempt["properties"]["reasoning_effort"];
                assert_eq!(effort["type"], json!(["string", "null"]));
                assert!(effort["enum"].as_array().unwrap().contains(&Value::Null));
                assert_eq!(schema["anyOf"], json!([attempt, {"type":"null"}]));
            } else {
                assert_eq!(schema["type"], json!(["string", "null"]));
                assert_eq!(schema["minLength"], 1);
            }
        }
    }
}

#[test]
fn comparison_listing_accepts_the_first_page_and_a_nonempty_cursor() {
    let mut arguments = json!({
        "include_archived":false, "workspace":null, "comparison_ids":[], "cursor":null
    });
    let list = |args| AppToolService::operation(&call("list_model_comparisons", args));
    assert!(matches!(
        list(arguments.clone()).unwrap(),
        AppToolOperation::ListModelComparisons {
            workspace: None,
            cursor: None,
            ..
        }
    ));
    arguments["cursor"] = json!("comparison-20");
    assert!(list(arguments.clone()).is_ok());
    arguments["cursor"] = json!("");
    assert!(list(arguments).is_err());
}

#[tokio::test]
async fn creating_a_model_comparison_requires_approval_for_the_validated_scenario() {
    let selection = json!({
        "source_id":"directory","agent":"Review","model":{"provider":"fixture","model":"model-1"},
        "reasoning_effort":null
    });
    let mut arguments = json!({
        "workspace_mode":"worktree","prompt":"Review the patch","attempts":[selection,selection],
        "judge":null,"synthesizer":null
    });
    let tools = AppToolService::new(Arc::new(Host));
    let request = tools
        .prepare_with_facts(
            &call("create_model_comparison", arguments.clone()),
            &ash_core::ToolExecutionFacts::default(),
        )
        .await
        .unwrap();
    assert!(request.action().summary().contains("Review the patch"));
    assert!(matches!(
        AppToolPolicy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    let create = |args| AppToolService::operation(&call("create_model_comparison", args));
    arguments["synthesizer"] = selection.clone();
    assert!(create(arguments.clone()).is_err());
    arguments["judge"] = selection;
    assert!(create(arguments.clone()).is_ok());
    arguments["synthesizer"] = Value::Null;
    assert!(create(arguments.clone()).is_ok());
    arguments["attempts"][0]["approval_mode"] = json!("bypassPermissions");
    assert!(
        tools
            .prepare_with_facts(
                &call("create_model_comparison", arguments),
                &ash_core::ToolExecutionFacts::default()
            )
            .await
            .is_err()
    );
}
#[test]
fn section_reordering_keeps_uniqueness_at_the_boundary_without_an_unsupported_strict_keyword() {
    assert!(
        AppToolService::operation(&call(
            "reorder_section",
            json!({"section_id":"section-1","session_ids":["session-1","session-1"]})
        ))
        .is_err()
    );
    assert!(
        AppToolService::operation(&call(
            "reorder_section",
            json!({"section_id":"section-1","session_ids":["session-1","session-2"]})
        ))
        .is_ok()
    );
    for definition in definitions() {
        assert!(
            !definition
                .parameters
                .to_string()
                .contains("\"uniqueItems\"")
        );
    }
}

#[tokio::test]
async fn automation_scope_can_select_reads_without_mutations() {
    let tools = AppToolService::new(Arc::new(Host));
    let reads = ["automation_list", "automation_view", "automation_runs"];
    let writes = [
        "automation_save",
        "automation_delete",
        "automation_run",
        "automation_stop",
    ];
    let scope = ash_protocol::ToolScope {
        tools: reads
            .iter()
            .map(|name| ToolName::new(*name).unwrap())
            .collect(),
        ..Default::default()
    };
    let selected = tools.resolve_tool_scope(&scope).unwrap();
    let full = tools
        .resolve_tool_scope(&ash_protocol::ToolScope {
            sets: vec!["app.automations".into()],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(selected.len(), reads.len());
    assert_eq!(full.len(), reads.len() + writes.len());
    for name in reads.into_iter().chain(writes) {
        let tool = ToolName::new(name).unwrap();
        assert!(full.contains(&tool));
        assert_eq!(selected.contains(&tool), reads.contains(&name));
    }
    let view = tools
        .prepare_with_facts(
            &call("automation_view", json!({"id":"plan"})),
            &ash_core::ToolExecutionFacts::default(),
        )
        .await
        .unwrap();
    let run = tools
        .prepare_with_facts(
            &call("automation_run", json!({"id":"plan"})),
            &ash_core::ToolExecutionFacts::default(),
        )
        .await
        .unwrap();
    assert_ne!(
        view.action().required_capabilities(),
        run.action().required_capabilities()
    );
    let swapped = ActionReviewRequest::new(
        view.action().clone(),
        run.provenance().clone(),
        view.sandbox().clone(),
        ActionPolicyRevision::new(POLICY_REVISION),
    );
    assert!(
        AppToolPolicy
            .decide_async(
                None,
                &swapped,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .is_err()
    );
    for (name, args) in [
        ("automation_update", json!({"mode":"run","id":"plan"})),
        ("automation_list", json!({"mode":"delete","id":"plan"})),
        ("automation_view", json!({"id":"plan","mode":"run"})),
        ("automation_runs", json!({"id":"plan","run_id":null})),
        (
            "automation_delete",
            json!({"id":"plan","expected_revision":0}),
        ),
        ("automation_stop", json!({"id":"plan"})),
    ] {
        assert!(
            tools
                .prepare_with_facts(&call(name, args), &ash_core::ToolExecutionFacts::default())
                .await
                .is_err(),
            "{name}"
        );
    }
}

#[test]
fn automation_save_only_advertises_model_callable_conditions() {
    let mut args = json!({"id":"automation-1","expected_revision":0,"status":"paused","definition":{"title":"Review","prompt":"Review changes","directory":"/repo","session":{"type":"new"},"schedule":{"type":"interval","anchor":0,"minutes":60}}});
    assert!(matches!(
        AppToolService::operation(&call("automation_save", args.clone())).unwrap(),
        AppToolOperation::AutomationSave { .. }
    ));
    args["definition"]["session"] = json!({"type":"newChat"});
    args["definition"]["directory"] = json!("");
    assert!(matches!(
        AppToolService::operation(&call("automation_save", args)).unwrap(),
        AppToolOperation::AutomationSave { definition, .. }
            if definition.session == ash_protocol::AutomationSession::NewChat
    ));
    let definition = definitions()
        .into_iter()
        .find(|definition| definition.name.as_str() == "automation_save")
        .unwrap();
    let properties = &definition.parameters["properties"]["definition"]["properties"];
    assert!(properties["session"]["anyOf"].is_array());
    for target in ["newChat", "new", "continue"] {
        assert!(
            properties["session"]["anyOf"]
                .as_array()
                .unwrap()
                .iter()
                .any(|variant| variant["properties"]["type"]["enum"][0] == target)
        );
    }
    let condition = properties["condition"].to_string();
    assert!(condition.contains("gitHubChecks"));
    assert!(
        !condition.contains("agentMerge")
            && !condition.contains("artifactId")
            && !condition.contains("gitHubPullRequestCreation")
    );
    assert!(!definition.parameters.to_string().contains("$ref"));
}

#[tokio::test]
async fn managed_policy_does_not_accept_foreign_authority() {
    let tools = AppToolService::new(Arc::new(Host));
    let request = tools
        .prepare_with_facts(
            &call("list_threads", json!({})),
            &ash_core::ToolExecutionFacts::default(),
        )
        .await
        .unwrap();
    assert!(matches!(
        AppToolPolicy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ExecutionDecision::RunUnsandboxed { .. }
    ));
    let foreign = ActionReviewRequest::new(
        request.action().clone(),
        ActionProvenance::new(ActionSource::BuiltInTool, "shell"),
        request.sandbox().clone(),
        ActionPolicyRevision::new(POLICY_REVISION),
    );
    assert!(
        AppToolPolicy
            .decide_async(
                None,
                &foreign,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn cloud_test_is_desktop_only_and_reviews_the_command_without_a_model_path() {
    let mut host = ash_app_server_protocol::protocol::app_tools::AppToolsCapability {
        version: 1,
        agents: true,
        desktop: true,
        cloud_tests: None,
    };
    assert!(!supports_window("cloud_test", Some(&host)));
    host.cloud_tests = Some(true);
    assert!(supports_window("cloud_test", Some(&host)));
    host.desktop = false;
    assert!(!supports_window("cloud_test_result", Some(&host)));
    let args = json!({"os":"windows","device":null,"command":["cargo","test"]});
    let request = AppToolService::new(Arc::new(Host))
        .operation_review(&call("cloud_test", args.clone()))
        .unwrap();
    assert!(request.action().summary().contains("cargo"));
    assert!(
        request
            .action()
            .summary()
            .contains("new files that Git does not ignore")
    );
    assert!(matches!(
        AppToolPolicy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    for (field, value) in [
        ("repo", json!("/tmp")),
        ("ticket", json!("x")),
        ("includeUntracked", json!(false)),
        ("command", json!([])),
        ("os", json!("unknown")),
    ] {
        let mut bad = args.clone();
        bad[field] = value;
        assert!(AppToolService::operation(&call("cloud_test", bad)).is_err());
    }
    assert!(
        AppToolService::operation(&call("cloud_test_result", json!({"job_id":"abc"}))).is_err()
    );
}

#[tokio::test]
async fn task_tools_validate_identity_revision_and_bounded_output() {
    let definitions = definitions();
    for name in [
        "tasks_list",
        "tasks_run",
        "tasks_status",
        "tasks_output",
        "tasks_cancel",
    ] {
        assert!(
            definitions
                .iter()
                .any(|definition| definition.name.as_str() == name)
        );
    }
    assert!(
        !definitions
            .iter()
            .any(|definition| definition.name.as_str() == "tasks_describe")
    );
    let arguments = json!({"directory":"/repo","task_id":"check","revision":"a".repeat(64)});
    assert!(AppToolService::operation(&call("tasks_run", arguments.clone())).is_ok());
    assert!(
        AppToolService::new(Arc::new(Host))
            .prepare_with_facts(
                &call("tasks_run", arguments),
                &ash_core::ToolExecutionFacts::default()
            )
            .await
            .is_err()
    );
    for (cursor, maximum) in [(0, 0), (0, 65537), (9007199254740992u64, 1)] {
        assert!(
            AppToolService::operation(&call(
                "tasks_output",
                json!({"directory":"/repo","run_id":"run","cursor":cursor,"max_characters":maximum})
            ))
            .is_err()
        );
    }
    assert!(
        AppToolService::operation(&call(
            "tasks_run",
            json!({"directory":"/repo","task_id":"check","revision":"stale"})
        ))
        .is_err()
    );
}

#[tokio::test]
async fn configured_task_execution_requires_reviewed_authority() {
    let request = ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"exact task recipe"),
            ActionKind::SystemOperation,
            "Run check in /repo",
            capabilities("tasks_run"),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "tasks_run"),
        SandboxCompatibility::NotApplicable {
            reason: "development terminal".into(),
        },
        ActionPolicyRevision::new(POLICY_REVISION),
    );
    assert!(matches!(
        AppToolPolicy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    assert_eq!(
        request
            .action()
            .required_capabilities()
            .iter()
            .next()
            .unwrap()
            .kind(),
        &CapabilityKind::ProcessSpawn
    );
}

#[test]
fn application_tools_declare_capability_categories_and_workflow_sets() {
    let tools = AppToolService::new(Arc::new(Host));
    for definition in tools.definitions() {
        assert!(
            tools.tool_category(&definition.name).is_some(),
            "{} has no category",
            definition.name
        );
        assert!(
            tools.tool_set(&definition.name).is_some(),
            "{} has no reusable set",
            definition.name
        );
    }
    let name = ToolName::new("read_thread").unwrap();
    assert_eq!(
        tools.tool_category(&name),
        Some(ash_protocol::ToolCategory::Sessions)
    );
    assert_eq!(tools.tool_set(&name), Some("app.sessions"));
    let scope = ash_protocol::ToolScope {
        sets: vec!["app.sessions".into()],
        ..Default::default()
    };
    assert!(tools.resolve_tool_scope(&scope).unwrap().contains(&name));
    assert!(
        !tools
            .resolve_tool_scope(&scope)
            .unwrap()
            .contains(&ToolName::new("list_projects").unwrap())
    );
}

#[test]
fn artifact_instructions_follow_host_state_and_preserve_page_data() {
    for (kind, expected) in [
        ("docs", "Do not use Markdown"),
        ("sheet", "rectangular blocks"),
        ("data", "Source rows are read-only"),
        ("slides", "object IDs"),
        ("motion", "object IDs"),
        ("whiteboard", "object IDs"),
        ("design", "object IDs"),
    ] {
        let mut result = json!({"kind": kind, "revision": "v1", "format": "snapshot"});
        artifacts::add_instructions(&mut result).unwrap();
        assert!(result["instructions"].as_str().unwrap().contains(expected));
    }
    let mut protected =
        json!({"kind":"sheet","format":"sheet-rows-json","revision":"v2","readOnly":true});
    artifacts::add_instructions(&mut protected).unwrap();
    assert!(
        protected["instructions"]
            .as_str()
            .unwrap()
            .contains("protected")
    );
    assert!(protected.get("readOnly").is_none());

    let mut page = json!({"kind":"data","format":"data-dashboard-json","revision":"v3","rows":[["text"]],"nextOffset":1});
    let original = page.clone();
    artifacts::add_instructions(&mut page).unwrap();
    page.as_object_mut().unwrap().remove("instructions");
    assert_eq!(page, original);
}

#[test]
fn artifact_creation_instructions_distinguish_revisable_blank_and_oversized_drafts() {
    for (state, expected) in [
        (json!({"saved":true,"revision":"v1"}), "Paragraphs"),
        (json!({"saved":true}), "Open and read"),
        (json!({"saved":false}), "Edit this draft"),
        (json!({"saved":true,"tooLarge":true}), "size limit"),
    ] {
        let mut result = json!({"kind":"docs","title":"Report","artifactId":"created"});
        result
            .as_object_mut()
            .unwrap()
            .extend(state.as_object().unwrap().clone());
        artifacts::add_instructions(&mut result).unwrap();
        assert!(result["instructions"].as_str().unwrap().contains(expected));
        assert!(result.get("tooLarge").is_none());
    }
}

#[test]
fn artifact_creation_requires_matching_content_or_explicit_blank() {
    for (kind, content) in [
        ("data", json!({"type":"data","rows":[["Cost"],["12"]]})),
        ("sheet", json!({"type":"sheet","rows":[["Cost"],["12"]]})),
        ("docs", json!({"type":"document","text":"# Notes"})),
        ("motion", json!({"type":"blank"})),
    ] {
        assert!(
            AppToolService::operation(&call(
                "create_artifact",
                json!({"kind":kind,"title":"Notes","content":content})
            ))
            .is_ok()
        );
    }
    for content in [
        json!({"type":"data","rows":[["12"]]}),
        json!({"type":"table","rows":[["12"]]}),
        json!({"type":"document","text":"# Notes"}),
        json!({"type":"sheet","rows":[[" "]]}),
        json!({"type":"sheet","rows":[["a"],["b","c"]]}),
        json!({"type":"blank","path":"/tmp/other"}),
    ] {
        assert!(
            AppToolService::operation(&call(
                "create_artifact",
                json!({"kind":"sheet","title":"Notes","content":content})
            ))
            .is_err()
        );
    }
}

#[test]
fn canvas_export_is_a_new_project_file_at_an_observed_revision() {
    let service = AppToolService::new(Arc::new(Host));
    let operation = |args| call("export_bound_canvas", args);
    let revision = "a".repeat(64);
    for filename in ["slide.png", "deck.ash"] {
        let request = service
            .operation_review(&operation(json!({
                "filename": filename, "revision": revision, "frame": null, "scale": null,
            })))
            .unwrap();
        let mut capabilities = request.action().required_capabilities().iter();
        assert_eq!(
            capabilities.next().unwrap().kind(),
            &CapabilityKind::FileWrite
        );
        assert!(capabilities.next().is_none());
        assert!(request.action().summary().contains(filename));
    }
    let png = json!({"filename":"frame.png","revision":revision,"frame":"slide","scale":1.5});
    assert!(AppToolService::operation(&operation(png.clone())).is_ok());
    for patch in [
        json!({"filename":"deck.ash"}),
        json!({"filename":"frame.svg"}),
        json!({"filename":".hidden.png"}),
        json!({"filename":"other/frame.png"}),
        json!({"filename":"other\\frame.png"}),
        json!({"filename":"drive:frame.png"}),
        json!({"filename":"line\nbreak.png"}),
        json!({"revision":"stale"}),
        json!({"scale":5.0}),
        json!({"overwrite":true}),
        json!({"directory":"/"}),
    ] {
        let mut args = png.clone();
        args.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(
            AppToolService::operation(&operation(args.clone())).is_err(),
            "{args}"
        );
    }
}

#[test]
fn design_prototype_edits_are_typed_in_both_canvas_tools() {
    let edits = json!([
        {"type":"artboard","id":"home","name":"Home","flow":"Browse"},
        {"type":"interaction","id":"buy","rule":"open","trigger":"click","action":"overlay","destination":"cart","transition":"dissolve","duration":180},
        {"type":"interaction","id":"cancel","rule":"dismiss","trigger":"key","key":"Enter","action":"close","destination":null}
    ]);
    let create = json!({"kind":"design","title":"Shop","content":{"type":"canvas","edits":edits}});
    assert!(AppToolService::operation(&call("create_artifact", create)).is_ok());
    let mut edit = json!({"revision":"a".repeat(64),"edits":edits});
    edit["edits"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"removeInteraction","id":"buy","rule":"open"}));
    assert!(AppToolService::operation(&call("edit_bound_canvas", edit.clone())).is_ok());
    for (key, value) in [
        ("action", "script"),
        ("trigger", "load"),
        ("url", "https://example.com"),
    ] {
        let mut invalid = edit.clone();
        invalid["edits"][1][key] = json!(value);
        assert!(AppToolService::operation(&call("edit_bound_canvas", invalid)).is_err());
    }
    let tools = AppToolService::new(Arc::new(Host));
    for name in ["edit_bound_canvas", "create_artifact"] {
        let definition = tools
            .definitions()
            .into_iter()
            .find(|tool| tool.name.as_str() == name)
            .unwrap();
        let parameters = definition.parameters.to_string();
        assert!(
            definition.strict
                && parameters.contains("removeInteraction")
                && parameters.contains("artboard")
        );
    }
}

#[test]
fn artifact_edit_tools_require_a_revision_and_structured_operations() {
    let revision = "a".repeat(64);
    let canvas = json!({
        "revision": revision, "edits": [{
            "type": "add", "id": "object-id", "parent": null,
            "shape": {"kind": "rectangle", "bounds": {"x": 1, "y": 2, "width": 20, "height": 30}, "fill": "#336699"}
        }]
    });
    assert!(AppToolService::operation(&call("edit_bound_canvas", canvas.clone())).is_ok());
    let mut invalid_shape = canvas;
    invalid_shape["edits"][0]["shape"]["kind"] = json!("shape");
    assert!(AppToolService::operation(&call("edit_bound_canvas", invalid_shape)).is_err());
    for arguments in [
        json!({"revision":revision,"edits":[{"type":"provider","name":"highlight","input":"{}"}]}),
        json!({"revision": revision, "content": "full Markdown body"}),
        json!({"revision": revision, "edits": []}),
        json!({"revision": "wrong", "edits": [{"type":"append","text":"text"}]}),
        json!({"revision": revision, "artifactId": "other", "edits": [{"type":"append","text":"text"}]}),
    ] {
        assert!(AppToolService::operation(&call("edit_bound_document", arguments)).is_err());
    }

    let name = ToolName::new("edit_bound_canvas").unwrap();
    let tools = AppToolService::new(Arc::new(Host));
    assert_eq!(tools.tool_set(&name), Some("app.artifacts"));
    let definition = tools
        .definitions()
        .into_iter()
        .find(|definition| definition.name == name)
        .unwrap();
    assert!(definition.strict);
    assert!(definition.parameters["properties"]["edits"]["items"]["anyOf"].is_array());
}

#[test]
fn app_tool_catalog_exports_every_registered_definition_once() {
    let service = AppToolService::new(Arc::new(Host));
    let registered: std::collections::BTreeMap<_, _> = service
        .definitions()
        .into_iter()
        .map(|definition| (definition.name.to_string(), definition))
        .collect();

    let yaml = serde_saphyr::to_string(&app_tool_catalog(None).unwrap()).unwrap();
    let exported: Value = serde_saphyr::from_str(&yaml).unwrap();
    let mut seen = HashSet::new();
    for group in exported["domains"].as_object().unwrap().values() {
        for definition in group["tools"].as_array().unwrap() {
            let name = definition["name"].as_str().unwrap();
            assert!(seen.insert(name), "duplicated export for {name}");
            let registered = &registered[name];
            assert_eq!(*definition, json!(registered));
            assert_eq!(
                group["tool_set"].as_str(),
                service.tool_set(&registered.name)
            );
        }
    }
    assert_eq!(seen.len(), registered.len());
    assert_eq!(
        serde_json::to_value(app_tool_catalog(Some("artifacts")).unwrap()).unwrap(),
        exported["domains"]["artifacts"]
    );
    assert!(app_tool_catalog(Some("missing")).is_none());
}

#[test]
fn data_and_sheet_tools_have_separate_schemas_and_never_take_file_paths() {
    let revision = "d".repeat(64);
    let edit = json!({"revision":revision,"edits":[
        {"type":"setFilters","filters":[{"type":"in","column":1,"values":["North"]}]},
        {"type":"setDashboard","queries":[{"id":"q","sourceId":"source","filters":[],"field":2,"aggregate":"distinct","group":1,"grain":"month","comparison":"previous","limit":5}],
         "widgets":[{"id":"w","type":"bar","queryId":"q","title":null}]}
    ]});
    assert!(AppToolService::operation(&call("read_bound_data", json!({"offset":0}))).is_ok());
    assert!(AppToolService::operation(&call("edit_bound_data", edit.clone())).is_ok());
    assert!(AppToolService::operation(&call("edit_bound_sheet", edit)).is_err());
    assert!(AppToolService::operation(&call("edit_bound_sheet", json!({"revision":revision,"edits":[{"type":"cells","row":1,"column":1,"rows":[["=B1"]]}]}))).is_ok());
    for edit in [
        json!({"type":"cells","row":1,"column":1,"rows":[["x"]]}),
        json!({"type":"deleteRows","row":1,"count":1}),
        json!({"type":"deleteColumns","column":1,"count":1}),
        json!({"type":"refresh","path":"/other"}),
        json!({"type":"setDashboard","queries":[],"widgets":[{"id":"card","type":"unknown","queryId":"query"}]}),
        json!({"type":"setVisuals","visuals":[{"type":"unknown","group":1,"field":2,"aggregate":"sum"}]}),
    ] {
        assert!(
            AppToolService::operation(&call(
                "edit_bound_data",
                json!({"revision":revision,"edits":[edit]})
            ))
            .is_err()
        );
    }
}

#[test]
fn design_system_tools_freeze_selection_and_restrict_authoring_to_design_chat() {
    use ash_protocol::ArtifactIntent;
    use ash_protocol::ArtifactOrigin;
    let grant = "ac844ba1-afd4-4178-b8bc-06b64ed47758";
    let create = |kind| ArtifactIntent::Create {
        kind,
        asset_grant: None,
        design_system_grant: Some(grant.into()),
    };
    for kind in [ArtifactKind::Design, ArtifactKind::Slides] {
        let intent = create(kind);
        assert!(intent.is_valid());
        assert!(artifact_tools(&intent).contains(&"list_design_systems"));
        assert_eq!(
            artifact_tools(&intent).contains(&"draft_design_system"),
            kind == ArtifactKind::Design
        );
        let ash_protocol::UserInput::Context { content, .. } = artifact_context(&intent) else {
            panic!()
        };
        assert!(content.contains("list_design_systems"));
        assert!(content.contains("bindDesign"));
        assert!(!content.contains(grant));
    }
    assert!(!create(ArtifactKind::Docs).is_valid());
    let invalid = ArtifactIntent::Create {
        kind: ArtifactKind::Design,
        asset_grant: None,
        design_system_grant: Some("-".repeat(36)),
    };
    assert!(!invalid.is_valid());
    assert!(!artifact_tools(&invalid).contains(&"list_design_systems"));
    let code = ArtifactIntent::Bound {
        kind: ArtifactKind::Design,
        origin: ArtifactOrigin::Code,
        binding_id: "tab-b".into(),
        asset_grant: None,
    };
    assert!(!artifact_tools(&code).contains(&"draft_design_system"));
    assert!(!artifact_tools(&code).contains(&"list_design_systems"));
}

#[test]
fn design_system_drafts_validate_the_manifest_without_accepting_a_host_identity() {
    let draft = |args| AppToolService::operation(&call("draft_design_system", args));
    let input = json!({"name":"Amber","tokens_json":r##"{"version":1,"color":{"tokens":[{"name":"ink","value":"#121212"}]}}"##,
        "guidance":"Dark ink on paper","sources":["src/theme.css"]});
    assert!(draft(input.clone()).is_ok());
    for (key, value) in [
        ("tokens_json", json!("bad")),
        ("tokens_json", json!(r#"{"version":2}"#)),
        ("sources", json!(["invalid\nsource"])),
        ("guidance", json!("x".repeat(16_385))),
        ("binding_id", json!("forged")),
        ("name", json!("  ")),
    ] {
        let mut invalid = input.clone();
        invalid[key] = value;
        assert!(draft(invalid).is_err());
    }
    assert!(AppToolService::operation(&call("list_design_systems", json!({"offset":0}))).is_ok());
    assert!(
        AppToolService::operation(&call(
            "list_design_systems",
            json!({"offset":0,"grant":"forged"})
        ))
        .is_err()
    );
    let mut canvas = json!({"revision":"1".repeat(64),"edits":[{"type":"bindDesign","id":"title","system":"amber","color":"ink","style":"display","mode":null,"measurement":{"property":"width","token":"column"}}]});
    assert!(AppToolService::operation(&call("edit_bound_canvas", canvas.clone())).is_ok());
    canvas["edits"][0]["measurement"]["property"] = json!("fill");
    assert!(AppToolService::operation(&call("edit_bound_canvas", canvas)).is_err());
}

#[test]
fn artifact_asset_search_is_scoped_to_authorized_chat_turns() {
    use ash_protocol::{ArtifactIntent, ArtifactKind, ArtifactOrigin};
    let grant = "ac844ba1-afd4-4178-b8bc-06b64ed47758";
    let check = |intent: ArtifactIntent, enabled: bool, canvas: bool| {
        assert_eq!(
            super::artifact_tools(&intent).contains(&"search_artifact_assets"),
            enabled
        );
        let ash_protocol::UserInput::Context { content, .. } = super::artifact_context(&intent)
        else {
            panic!()
        };
        assert_eq!(content.contains("search_artifact_assets"), enabled);
        assert_eq!(content.contains("libraryImage"), enabled && canvas);
        assert!(!content.contains(grant));
    };
    for kind in [
        ArtifactKind::Docs,
        ArtifactKind::Sheet,
        ArtifactKind::Data,
        ArtifactKind::Slides,
        ArtifactKind::Design,
        ArtifactKind::Whiteboard,
        ArtifactKind::Motion,
    ] {
        let canvas = matches!(
            kind,
            ArtifactKind::Slides
                | ArtifactKind::Design
                | ArtifactKind::Whiteboard
                | ArtifactKind::Motion
        );
        let create = |asset_grant| ArtifactIntent::Create {
            kind,
            asset_grant,
            design_system_grant: None,
        };
        let bound = |origin, asset_grant| ArtifactIntent::Bound {
            kind,
            binding_id: "tab".into(),
            origin,
            asset_grant,
        };
        check(create(None), false, canvas);
        check(bound(ArtifactOrigin::Chat, None), false, canvas);
        for intent in [
            create(Some(grant.into())),
            bound(ArtifactOrigin::Chat, Some(grant.into())),
        ] {
            assert!(intent.is_valid());
            check(intent, true, canvas);
        }
        for intent in [
            create(Some("invalid".into())),
            bound(ArtifactOrigin::Code, Some(grant.into())),
        ] {
            assert!(!intent.is_valid());
            check(intent, false, canvas);
        }
    }
    check(
        ArtifactIntent::External {
            binding_id: "external".into(),
        },
        false,
        false,
    );
}

#[test]
fn artifact_asset_search_validates_inputs_and_preserves_image_parts() {
    use ash_protocol::{ContentPart, ToolExecutionOutput};
    let search = |args| AppToolService::operation(&call("search_artifact_assets", args));
    assert!(search(json!({"query":"lighthouse","offset":0})).is_ok());
    assert!(search(json!({"query":"a".repeat(257),"offset":0})).is_err());
    assert!(search(json!({"query":"","offset":0,"assetGrant":"untrusted"})).is_err());
    let url = "data:image/jpeg;base64,AQID";
    let result = super::artifacts::artifact_asset_output(json!({
        "items":[{"id":"one","text":"Coast"},{"id":"two","preview":url}],"nextOffset":2
    }))
    .unwrap();
    let ToolExecutionOutput::SuccessContent(parts) = result else {
        panic!()
    };
    assert!(
        matches!(parts.as_slice(), [ContentPart::Text(page), ContentPart::Text(text),
        ContentPart::Text(image), ContentPart::ImageUrl { url: preview, .. }]
        if page.contains("nextOffset") && text.contains("Coast") && image.contains("two") && !image.contains(url) && preview == url)
    );
    assert!(
        super::artifacts::artifact_asset_output(
            json!({"items":[{"preview":"https://example.com"}]})
        )
        .is_err()
    );
    let args = json!({"revision":"a".repeat(64),"edits":[{
        "type":"add","id":"photo","parent":"slide","shape":{"kind":"libraryImage",
        "asset":"two","bounds":{"x":0,"y":0,"width":20,"height":30}}
    }]});
    assert!(AppToolService::operation(&call("edit_bound_canvas", args)).is_ok());
}

#[test]
fn slides_can_target_the_later_exit_without_replacing_primary_motion() {
    let edit = |exit| {
        AppToolService::operation(&call(
            "edit_bound_canvas",
            json!({"revision": "a".repeat(64), "edits": [exit]}),
        ))
    };
    let exit = json!({
        "type":"slideExit","action":"update", "id":"title", "effect":"right", "duration":600,
        "delay":0, "easing":"ease-in-out", "step":3, "after":false
    });
    let AppToolOperation::EditBoundCanvas { edits, .. } = edit(exit.clone()).unwrap() else {
        panic!()
    };
    assert_eq!(serde_json::to_value(&edits[0]).unwrap(), exit);
    assert!(
        edit(json!({"type":"slideExit","action":"update","id":"title","easing":"default"})).is_ok()
    );
    assert!(edit(json!({"type":"slideExit","action":"add","id":"title","effect":"fade"})).is_ok());
    assert!(edit(json!({"type":"slideExit","action":"remove","id":"title"})).is_ok());
    for invalid in [
        json!({"type":"slideExit","id":"title","effect":"fade"}),
        json!({"type":"slideExit","action":"remove"}),
        json!({"type":"slideExit","action":"replace","id":"title","effect":"fade"}),
        json!({"type":"slideExit","action":"update","id":"title","effect":"move"}),
        json!({"type":"slideExit","action":"update","id":"title","effect":"scroll"}),
        json!({"type":"slideExit","action":"update","id":"title","delay":-1}),
        json!({"type":"slideExit","action":"update","id":"title","repeat":true}),
        json!({"type":"slideExit","action":"update","id":"title","keyframes":[]}),
    ] {
        assert!(edit(invalid).is_err());
    }
}

#[test]
fn worksheet_reads_accept_ranges_and_validate_continuations() {
    let read = |args| AppToolService::operation(&call("read_bound_artifact", args));
    assert!(read(json!({"sheet":null,"object_id":null})).is_ok());
    let page = json!({"range":"B2:C10","offset":1,"limit":3,"revision":"a".repeat(64),
        "columnOffset":0,"textOffset":0});
    let AppToolOperation::ReadBoundArtifact {
        sheet: Some(sheet), ..
    } = read(json!({"sheet":page})).unwrap()
    else {
        panic!("expected sheet read")
    };
    assert_eq!(serde_json::to_value(sheet).unwrap(), page);
    assert!(read(json!({"object_id":"layer","sheet":page})).is_err());
    for invalid in [
        json!({"range":""}),
        json!({"offset":-1}),
        json!({"limit":0}),
        json!({"limit":1001}),
        json!({"revision":"invalid"}),
        json!({"binding":"other"}),
    ] {
        assert!(read(json!({"sheet":invalid})).is_err());
    }
}

#[test]
fn motion_scenes_use_the_existing_revision_checked_canvas_operation() {
    let read = |args| AppToolService::operation(&call("read_bound_artifact", args));
    assert!(read(json!({})).is_ok());
    assert!(read(json!({"object_id":null})).is_ok());
    assert!(read(json!({"object_id":"layer"})).is_ok());
    assert!(read(json!({"object_id":"x".repeat(129)})).is_err());
    assert!(read(json!({"object_id":"layer","binding":"another"})).is_err());
    let edit = |scene| {
        AppToolService::operation(&call(
            "edit_bound_canvas",
            json!({"revision": "a".repeat(64), "edits": [scene]}),
        ))
    };
    assert!(edit(json!({"type":"scene","id":"intro","name":"Opening","duration":3500,"caption":"City","position":2})).is_ok());
    assert!(edit(json!({"type":"scene","id":"intro","position":1})).is_ok());
    assert!(edit(json!({"type":"scene","id":"intro","duration":-1})).is_err());
    assert!(edit(json!({"type":"scene","id":"intro","binding":"elsewhere"})).is_err());
}

#[test]
fn artifact_guidance_uses_the_submitted_kind_and_keeps_the_target_private() {
    use ash_protocol::ArtifactIntent;
    use ash_protocol::ArtifactKind;
    use ash_protocol::ArtifactOrigin;
    let guidance = |intent| {
        let ash_protocol::UserInput::Context { name, content, .. } =
            super::artifact_context(&intent)
        else {
            panic!("expected an instruction");
        };
        assert!(!content.contains("opaque-id"));
        (name, content)
    };
    let (name, content) = guidance(ArtifactIntent::Create {
        design_system_grant: None,
        asset_grant: None,
        kind: ArtifactKind::Data,
    });
    assert_eq!(name, "ash.artifactRequest.data");
    assert!(content.contains("Never infer a subject"));
    assert!(content.contains("ask a brief question without calling tools"));
    assert!(content.contains("read_bound_data"));
    assert!(!content.contains("interaction"));
    let (_, design) = guidance(ArtifactIntent::Create {
        design_system_grant: None,
        asset_grant: None,
        kind: ArtifactKind::Design,
    });
    assert!(design.contains("playable") && design.contains("rule UUID"));
    let (name, content) = guidance(ArtifactIntent::Create {
        design_system_grant: None,
        asset_grant: None,
        kind: ArtifactKind::Motion,
    });
    assert_eq!(name, "ash.artifactRequest.motion");
    assert!(content.contains("scene edit"));
    assert!(content.contains("local coordinates"));
    let (name, content) = guidance(ArtifactIntent::Bound {
        asset_grant: None,
        kind: ArtifactKind::Motion,
        binding_id: "opaque-id".into(),
        origin: ArtifactOrigin::Chat,
    });
    assert_eq!(name, "ash.boundArtifact");
    assert!(content.contains("object_id"));
    assert!(content.contains("existing scenes"));
    assert!(!content.contains("Create a finite film"));
    let (name, content) = guidance(ArtifactIntent::Bound {
        asset_grant: None,
        kind: ArtifactKind::Design,
        binding_id: "opaque-id".into(),
        origin: ArtifactOrigin::Code,
    });
    assert_eq!(name, "ash.boundArtifact");
    assert!(content.contains("design"));
    assert!(content.contains("interaction"));
    assert!(!content.contains("scene edit"));
    assert!(!content.contains("shell-command"));
    for kind in [
        ArtifactKind::Docs,
        ArtifactKind::Sheet,
        ArtifactKind::Slides,
    ] {
        let (_, bound) = guidance(ArtifactIntent::Bound {
            asset_grant: None,
            kind,
            binding_id: "opaque-id".into(),
            origin: ArtifactOrigin::Chat,
        });
        assert!(bound.contains("Ash working copy is the edit target"));
        assert!(bound.contains("as source material"));
        assert!(!bound.contains("opaque-id"));
    }
    let (_, creation) = guidance(ArtifactIntent::Create {
        design_system_grant: None,
        asset_grant: None,
        kind: ArtifactKind::Slides,
    });
    assert!(creation.contains("Ash working copy is the edit target"));
    let (_, content) = guidance(ArtifactIntent::External {
        binding_id: "opaque-id".into(),
    });
    assert!(!content.contains("create_artifact"));
    assert!(!content.contains("Ash working copy"));
    assert!(content.contains("confirmed external document"));
}

#[test]
fn background_tasks_accept_only_a_bounded_objective() {
    let start = |args| AppToolService::operation(&call("start_background_task", args));
    assert!(matches!(
        start(json!({"objective":"Verify the release build"})),
        Ok(AppToolOperation::StartBackgroundTask { .. })
    ));
    for field in [
        "project_id",
        "root",
        "approval_mode",
        "session_id",
        "route",
        "model",
    ] {
        assert!(start(json!({"objective":"Run", (field):"override"})).is_err());
    }
    assert!(start(json!({"objective":"  "})).is_err());
    assert!(start(json!({"objective":"a".repeat(4001)})).is_err());
}

#[test]
fn workflow_proposals_cannot_select_an_execution_target_or_auto_confirm() {
    let proposal = |args| AppToolService::operation(&call("propose_workflow_task", args));
    assert!(matches!(
        proposal(json!({"route":"team", "objective":"Review and test"})),
        Ok(AppToolOperation::ProposeWorkflowTask {
            route: ash_protocol::WorkflowRoute::Team,
            ..
        })
    ));
    for args in [
        json!({"route":"issue", "objective":"Publish", "repository":"a/b"}),
        json!({"route":"session", "objective":"Run", "root":"/"}),
        json!({"route":"append", "objective":"Continue", "session_id":"unauthorized"}),
        json!({"route":"team", "objective":"Start", "confirmed":true}),
        json!({"route":"session", "objective":"  "}),
        json!({"route":"automation","objective":"Schedule"}),
    ] {
        assert!(proposal(args).is_err());
    }
}
