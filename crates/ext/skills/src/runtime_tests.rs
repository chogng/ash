use crate::BuiltInSkillSource;
use crate::SkillCatalogReload;
use crate::SkillConfigSnapshotProvider;
use crate::SkillRuntime;
use crate::runtime::NoSkillRuntimeEvents;
use crate::watcher::event_affects_catalog;
use ash_config::SkillEnablement;
use ash_config::SkillsConfig;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::PromptFragmentRetention;
use ash_extension_api::SkillActivationContext;
use ash_extension_api::TurnInputContext;
use ash_protocol::SkillActivationReason;
use ash_protocol::SkillId;
use ash_protocol::SkillName;
use ash_protocol::SkillRef;
use ash_protocol::SkillSourceId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use ash_protocol::UserInput;
use ash_tools::EnvironmentId;
use ash_tools::ToolBinding;
use ash_tools::ToolBindingId;
use ash_tools::ToolExecutionContext;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolOperationId;
use ash_tools::ToolPayload;
use ash_tools::ToolRegistryGeneration;
use ash_tools::ToolRuntimeAuthority;
use ash_tools::ToolRuntimeKey;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

pub(crate) struct TestConfig {
    skills: Mutex<SkillsConfig>,
}

impl TestConfig {
    pub(crate) fn new() -> Self {
        Self {
            skills: Mutex::new(SkillsConfig::default()),
        }
    }

    fn set_enablement(&self, skill_id: &SkillId, enablement: SkillEnablement) {
        self.skills
            .lock()
            .unwrap()
            .enablement
            .entry(skill_id.source.clone())
            .or_default()
            .insert(skill_id.name.clone(), enablement);
    }
}

impl SkillConfigSnapshotProvider for TestConfig {
    fn snapshot(&self) -> Result<SkillsConfig, String> {
        Ok(self.skills.lock().unwrap().clone())
    }
}

#[test]
fn catalog_refreshes_and_preserves_monotonic_runtime_generation() {
    let root = test_directory("built-in-refresh");
    write_skill(&root, "skill-creator", "Create skills");
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );

    let initial = runtime.list(SkillCatalogReload::Cached).unwrap();
    assert_eq!(initial.generation, 1);
    write_skill(&root, "skill-creator", "Create and improve skills");
    let refreshed = runtime.list(SkillCatalogReload::Refresh).unwrap();
    assert_eq!(refreshed.generation, 2);
    assert_eq!(
        refreshed.entries[0].catalog_entry.metadata().description(),
        "Create and improve skills"
    );
    assert_eq!(
        runtime
            .list(SkillCatalogReload::Refresh)
            .unwrap()
            .generation,
        2
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn missing_built_in_root_is_visible_as_a_diagnostic() {
    let runtime = runtime(BuiltInSkillSource::Missing, Arc::new(TestConfig::new()));

    let snapshot = runtime.list(SkillCatalogReload::Cached).unwrap();

    assert!(snapshot.entries.is_empty());
    assert_eq!(snapshot.diagnostics.len(), 1);
    assert_eq!(
        snapshot.diagnostics[0].source,
        "builtin:skill-source:ash-release"
    );
}

#[test]
fn enablement_overlay_changes_projection_without_changing_content() {
    let root = test_directory("enablement");
    write_skill(&root, "skill-creator", "Create skills");
    let config = Arc::new(TestConfig::new());
    let runtime = runtime(BuiltInSkillSource::Root(root.clone()), config.clone());
    let skill_id = built_in_skill_id("skill-creator");

    config.set_enablement(&skill_id, SkillEnablement::Disabled);
    let disabled = runtime.list(SkillCatalogReload::Cached).unwrap();

    assert_eq!(disabled.generation, 2);
    assert_eq!(disabled.entries[0].enablement, SkillEnablement::Disabled);
    let selected = SkillRef::pinned(
        skill_id,
        disabled.entries[0].catalog_entry.content_digest().clone(),
    );
    let path = ash_skills::SkillResourcePath::new("SKILL.md").unwrap();
    let inspected = runtime
        .read_resource_for_management(None, &selected, &path)
        .unwrap();
    assert_eq!(
        inspected.bytes(),
        fs::read(root.join("skill-creator/SKILL.md")).unwrap()
    );
    assert!(
        runtime
            .read_resource(&selected, &path)
            .unwrap_err()
            .contains("disabled")
    );
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn extension_owns_explicit_activation_and_model_fragment_contribution() {
    let root = test_directory("extension-flow");
    write_skill(&root, "skill-creator", "Create skills");
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let selected = SkillRef::follow_latest(built_in_skill_id("skill-creator"));
    let input = vec![
        UserInput::Skill {
            skill: selected.clone(),
        },
        UserInput::Text {
            text: "create one".into(),
        },
    ];
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime.clone());
    let registry = builder.build();

    let initial = registry
        .contribute_turn_input(TurnInputContext::for_environment())
        .await
        .unwrap();
    assert_eq!(initial.len(), 1);
    assert!(initial[0].body().contains("<available-skills"));
    assert!(!initial[0].body().contains("Instructions."));

    let activations = registry
        .contribute_skill_activations(SkillActivationContext::new(&input))
        .await
        .unwrap();
    assert_eq!(activations.len(), 1);
    assert_eq!(activations[0].reason, SkillActivationReason::Explicit);
    let fragments = registry
        .contribute_turn_input(TurnInputContext::new(
            &ThreadId::new("thread").unwrap(),
            &TurnId::new("turn").unwrap(),
            &activations,
        ))
        .await
        .unwrap();
    assert_eq!(fragments.len(), 2);
    assert_eq!(
        fragments[0].retention(),
        PromptFragmentRetention::BestEffort
    );
    assert!(fragments[0].body().contains("<available-skills"));
    assert!(!fragments[0].body().contains("Instructions."));
    assert_eq!(fragments[1].retention(), PromptFragmentRetention::Required);
    assert!(fragments[1].body().contains("Instructions."));
    assert!(fragments[1].body().contains("<skill-instructions"));

    write_skill(&root, "skill-creator", "Changed description and body");
    assert!(
        registry
            .contribute_turn_input(TurnInputContext::new(
                &ThreadId::new("thread").unwrap(),
                &TurnId::new("turn").unwrap(),
                &activations,
            ))
            .await
            .is_err()
    );
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn automatic_and_explicit_use_the_same_injection_path_with_distinct_retention() {
    let root = test_directory("activation-retention");
    write_skill(&root, "skill-creator", "Create skills");
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let explicit = runtime
        .activate_explicit(&SkillRef::follow_latest(built_in_skill_id("skill-creator")))
        .unwrap();
    let mut automatic = explicit.activation().clone();
    automatic.reason = SkillActivationReason::Automatic;
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let registry = builder.build();

    let explicit_fragment = registry
        .contribute_turn_input(TurnInputContext::new(
            &ThreadId::new("thread").unwrap(),
            &TurnId::new("turn").unwrap(),
            std::slice::from_ref(explicit.activation()),
        ))
        .await
        .unwrap();
    let automatic_fragment = registry
        .contribute_turn_input(TurnInputContext::new(
            &ThreadId::new("thread").unwrap(),
            &TurnId::new("turn").unwrap(),
            &[automatic],
        ))
        .await
        .unwrap();

    assert_eq!(
        explicit_fragment[1].retention(),
        PromptFragmentRetention::Required
    );
    assert_eq!(
        automatic_fragment[1].retention(),
        PromptFragmentRetention::BestEffort
    );
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn catalog_prompt_is_metadata_only_bounded_and_filters_disabled_skills() {
    let root = test_directory("catalog-prompt");
    write_skill(&root, "enabled", &"a".repeat(700));
    write_skill(&root, "disabled", "Do not expose this entry");
    for index in 0..40 {
        write_skill(&root, &format!("skill-{index:02}"), &"b".repeat(700));
    }
    let config = Arc::new(TestConfig::new());
    config.set_enablement(&built_in_skill_id("disabled"), SkillEnablement::Disabled);
    let runtime = runtime(BuiltInSkillSource::Root(root.clone()), config);
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let fragments = builder
        .build()
        .contribute_turn_input(TurnInputContext::new(
            &ThreadId::new("thread").unwrap(),
            &TurnId::new("turn").unwrap(),
            &[],
        ))
        .await
        .unwrap();

    assert_eq!(fragments.len(), 1);
    assert_eq!(fragments[0].source().item_count(), Some(41));
    assert!(fragments[0].body().len() <= crate::catalog_prompt::MAX_SKILL_CATALOG_PROMPT_BYTES);
    assert!(fragments[0].body().contains("name=\"enabled\""));
    assert!(!fragments[0].body().contains("name=\"disabled\""));
    assert!(fragments[0].body().contains("<omitted count="));
    assert!(!fragments[0].body().contains("Instructions."));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn skills_read_tool_loads_exact_enabled_skill_body_for_the_model() {
    let root = test_directory("skills-read");
    write_skill(&root, "review", "Review code");
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let registry = builder.build();
    let executor = registry.contribute_read_only_tools().unwrap().remove(0);
    let definition = executor.definition();
    let protocol = ash_tools::to_protocol_tool_definition(&definition).unwrap();
    let target = &protocol.parameters["properties"]["target"];
    assert!(target.get("oneOf").is_none());
    let variants = target["anyOf"].as_array().unwrap();
    assert_eq!(variants.len(), 2);
    assert_eq!(
        variants[0]["properties"]["type"]["enum"],
        serde_json::json!(["instructions"])
    );
    assert_eq!(
        variants[1]["properties"]["type"]["enum"],
        serde_json::json!(["resource"])
    );
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("skills-read-binding").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("extension:skills-read").unwrap(),
    );
    let invocation = ash_tools::ToolInvocation::new(
        ToolOperationId::new("skills-read-operation").unwrap(),
        ash_protocol::ToolCallId::new("call").unwrap(),
        TurnId::new("turn").unwrap(),
        binding,
        ToolPayload::FunctionArguments(serde_json::json!({
            "source": "builtin:skill-source:ash-release",
            "name": "review",
            "target": {"type": "instructions"}
        })),
        ToolExecutionContext::new(
            EnvironmentId::new("agent-extension").unwrap(),
            ash_async_utils::CancellationSource::new().token(),
            ToolRuntimeAuthority::Unrestricted,
        ),
    );

    let outcome = executor.execute(invocation).await;

    let ToolExecutionOutcome::Returned(output) = outcome else {
        panic!("skills-read did not return a model-visible output");
    };
    assert_eq!(output.status(), ash_tools::ToolOutputStatus::Success);
    let ash_tools::ToolContent::Text(text) = &output.content()[0] else {
        panic!("skills-read did not return text");
    };
    assert!(text.contains("Instructions."));
    assert!(text.contains("content_digest"));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn skills_read_tool_rejects_disabled_or_unknown_catalog_identity() {
    let root = test_directory("skills-read-policy");
    write_skill(&root, "disabled", "Disabled Skill");
    let config = Arc::new(TestConfig::new());
    config.set_enablement(&built_in_skill_id("disabled"), SkillEnablement::Disabled);
    let runtime = runtime(BuiltInSkillSource::Root(root.clone()), config);
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let executor = builder
        .build()
        .contribute_read_only_tools()
        .unwrap()
        .remove(0);

    for name in ["disabled", "unknown"] {
        let outcome = execute_skill_read(executor.as_ref(), name).await;
        let ToolExecutionOutcome::Returned(output) = outcome else {
            panic!("skills-read did not return a bounded error");
        };
        assert_eq!(output.status(), ash_tools::ToolOutputStatus::Error);
        let ash_tools::ToolContent::Text(text) = &output.content()[0] else {
            panic!("skills-read error was not text");
        };
        assert!(!text.contains(root.to_string_lossy().as_ref()));
    }
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn skills_read_tool_uses_pinned_identity_for_text_package_resources() {
    let root = test_directory("skills-read-resource");
    write_skill(&root, "review", "Review code");
    fs::create_dir_all(root.join("review/references/guides")).unwrap();
    fs::write(
        root.join("review/references/guides/checks.md"),
        "Check race conditions.\n",
    )
    .unwrap();
    let skill_body = fs::read(root.join("review/SKILL.md")).unwrap();
    let skill_digest = ash_protocol::ContentDigest::sha256(&skill_body);
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let executor = builder
        .build()
        .contribute_read_only_tools()
        .unwrap()
        .remove(0);
    let definition = executor.definition();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("skills-read-resource-binding").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("extension:skills-read-resource").unwrap(),
    );
    let invocation = ash_tools::ToolInvocation::new(
        ToolOperationId::new("skills-read-resource-operation").unwrap(),
        ash_protocol::ToolCallId::new("reference-call").unwrap(),
        TurnId::new("turn").unwrap(),
        binding,
        ToolPayload::FunctionArguments(serde_json::json!({
            "source": "builtin:skill-source:ash-release",
            "name": "review",
            "target": {
                "type": "resource",
                "skill_content_digest": skill_digest.as_str(),
                "path": "references/guides/checks.md"
            }
        })),
        ToolExecutionContext::new(
            EnvironmentId::new("agent-extension").unwrap(),
            ash_async_utils::CancellationSource::new().token(),
            ToolRuntimeAuthority::Unrestricted,
        ),
    );

    let outcome = executor.execute(invocation).await;

    let ToolExecutionOutcome::Returned(output) = outcome else {
        panic!("skills-read resource did not return a model-visible output");
    };
    assert_eq!(output.status(), ash_tools::ToolOutputStatus::Success);
    let ash_tools::ToolContent::Text(text) = &output.content()[0] else {
        panic!("skills-read resource did not return text");
    };
    assert!(text.contains("Check race conditions."));
    assert!(text.contains("references/guides/checks.md"));
    assert!(text.contains("resource_content_digest"));
    assert!(!text.contains(root.to_string_lossy().as_ref()));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn skills_read_tool_rejects_binary_resources_without_exposing_bytes_as_text() {
    let root = test_directory("skills-read-binary-resource");
    write_skill(&root, "review", "Review code");
    fs::create_dir_all(root.join("review/assets")).unwrap();
    fs::write(root.join("review/assets/template.bin"), [0, 159, 146, 150]).unwrap();
    let skill_body = fs::read(root.join("review/SKILL.md")).unwrap();
    let skill_digest = ash_protocol::ContentDigest::sha256(&skill_body);
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let executor = builder
        .build()
        .contribute_read_only_tools()
        .unwrap()
        .remove(0);
    let definition = executor.definition();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("skills-read-binary-binding").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("extension:skills-read-binary").unwrap(),
    );
    let invocation = ash_tools::ToolInvocation::new(
        ToolOperationId::new("skills-read-binary-operation").unwrap(),
        ash_protocol::ToolCallId::new("binary-call").unwrap(),
        TurnId::new("turn").unwrap(),
        binding,
        ToolPayload::FunctionArguments(serde_json::json!({
            "source": "builtin:skill-source:ash-release",
            "name": "review",
            "target": {
                "type": "resource",
                "skill_content_digest": skill_digest.as_str(),
                "path": "assets/template.bin"
            }
        })),
        ToolExecutionContext::new(
            EnvironmentId::new("agent-extension").unwrap(),
            ash_async_utils::CancellationSource::new().token(),
            ToolRuntimeAuthority::Unrestricted,
        ),
    );

    let outcome = executor.execute(invocation).await;

    let ToolExecutionOutcome::Returned(output) = outcome else {
        panic!("skills-read binary resource did not return a model-visible output");
    };
    assert_eq!(output.status(), ash_tools::ToolOutputStatus::Error);
    let ash_tools::ToolContent::Text(text) = &output.content()[0] else {
        panic!("skills-read binary resource error was not text");
    };
    assert!(text.contains("binary"));
    assert!(text.contains("assets/template.bin"));
    assert!(!text.contains(root.to_string_lossy().as_ref()));
    let _ = fs::remove_dir_all(root);
}

#[tokio::test]
async fn skills_read_tool_keeps_skill_md_on_the_instruction_target() {
    let root = test_directory("skills-read-instructions-target");
    write_skill(&root, "review", "Review code");
    let skill_body = fs::read(root.join("review/SKILL.md")).unwrap();
    let skill_digest = ash_protocol::ContentDigest::sha256(&skill_body);
    let runtime = runtime(
        BuiltInSkillSource::Root(root.clone()),
        Arc::new(TestConfig::new()),
    );
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime);
    let executor = builder
        .build()
        .contribute_read_only_tools()
        .unwrap()
        .remove(0);
    let definition = executor.definition();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("skills-read-instructions-target-binding").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("extension:skills-read-instructions-target").unwrap(),
    );
    let invocation = ash_tools::ToolInvocation::new(
        ToolOperationId::new("skills-read-instructions-target-operation").unwrap(),
        ash_protocol::ToolCallId::new("instructions-target-call").unwrap(),
        TurnId::new("turn").unwrap(),
        binding,
        ToolPayload::FunctionArguments(serde_json::json!({
            "source": "builtin:skill-source:ash-release",
            "name": "review",
            "target": {
                "type": "resource",
                "skill_content_digest": skill_digest.as_str(),
                "path": "SKILL.md"
            }
        })),
        ToolExecutionContext::new(
            EnvironmentId::new("agent-extension").unwrap(),
            ash_async_utils::CancellationSource::new().token(),
            ToolRuntimeAuthority::Unrestricted,
        ),
    );

    let outcome = executor.execute(invocation).await;

    let ToolExecutionOutcome::NotStarted(error) = outcome else {
        panic!("SKILL.md resource target should be rejected before execution");
    };
    assert!(error.message().contains("instructions target"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn dir_source_and_watcher_filter_are_runtime_owned() {
    let dir = test_directory("dir-source");
    let root = dir.join(".ash/skills");
    write_skill(&root, "dir-review", "Reviews Directory code");
    let runtime = runtime(BuiltInSkillSource::Omitted, Arc::new(TestConfig::new()));

    let snapshot = runtime.bind_dir_root(dir.clone()).unwrap();

    assert_eq!(snapshot.entries.len(), 1);
    assert!(!event_affects_catalog(
        &runtime,
        &ash_file_watcher::FileWatcherEvent::PathsChanged {
            paths: vec![dir.join(".ash/streams/thread/runtime.rollout")],
        },
    ));
    assert!(event_affects_catalog(
        &runtime,
        &ash_file_watcher::FileWatcherEvent::PathsChanged {
            paths: vec![dir.join(".ash/skills/dir-review/SKILL.md")],
        },
    ));
    let _ = fs::remove_dir_all(dir);
}

#[tokio::test]
async fn session_loads_skills_from_its_checkout() {
    struct Checkout(PathBuf);

    impl crate::SessionSkillSourceProvider for Checkout {
        fn snapshot(
            &self,
            _: &ash_protocol::SessionId,
        ) -> Result<crate::DynamicSkillSourceSnapshot, String> {
            Ok(crate::DynamicSkillSourceSnapshot {
                generation: 1,
                roots: Vec::new(),
            })
        }

        fn workspace_directory(&self, _: &ash_protocol::SessionId) -> Option<PathBuf> {
            Some(self.0.clone())
        }
    }

    let source = test_directory("skill-workspace");
    let checkout = test_directory("skill-checkout");
    write_skill(&source.join(".ash/skills"), "source-only", "Source skill");
    write_skill(
        &checkout.join(".ash/skills"),
        "checkout-only",
        "Checkout skill",
    );
    let runtime = runtime(BuiltInSkillSource::Omitted, Arc::new(TestConfig::new()));
    runtime.bind_dir_root(source.clone()).unwrap();
    runtime
        .bind_session_sources(Arc::new(Checkout(checkout.clone())))
        .unwrap();
    let session = ash_protocol::SessionId::new("checkout-session").unwrap();
    for snapshot in [
        runtime.list_for_session(&session).unwrap(),
        runtime.list_context_for_session(&session).await.unwrap(),
    ] {
        assert_eq!(snapshot.entries.len(), 1);
        assert_eq!(
            snapshot.entries[0].catalog_entry.id().name.as_str(),
            "checkout-only"
        );
    }
    let _ = fs::remove_dir_all(source);
    let _ = fs::remove_dir_all(checkout);
}

#[test]
fn directory_skill_watch_scope_stays_on_the_catalog_when_missing_or_present() {
    let dir = test_directory("watch-scope");
    let root = dir.join(".ash/skills");
    let runtime = runtime(BuiltInSkillSource::Omitted, Arc::new(TestConfig::new()));
    runtime.bind_dir_root(dir.clone()).unwrap();

    assert_eq!(runtime.watched_paths(), vec![root.clone()]);
    fs::create_dir(dir.join(".ash")).unwrap();
    assert_eq!(runtime.watched_paths(), vec![root.clone()]);
    write_skill(&root, "review", "Review code");
    runtime.list(SkillCatalogReload::Refresh).unwrap();
    assert_eq!(runtime.watched_paths(), vec![root.clone()]);
    fs::remove_dir_all(&root).unwrap();
    runtime.list(SkillCatalogReload::Refresh).unwrap();
    assert_eq!(runtime.watched_paths(), vec![root]);

    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_directory_skill_watcher_discovers_creation_edits_and_recreation() {
    struct Events(std::sync::mpsc::Sender<u64>);
    impl crate::SkillRuntimeEventSink for Events {
        fn skills_changed(&self, generation: u64) {
            self.0.send(generation).unwrap();
        }
    }

    let dir = test_directory("live-directory-watch");
    let built_in = dir.join("bundled-skills");
    fs::create_dir(&built_in).unwrap();
    let (events, changes) = std::sync::mpsc::channel();
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Root(built_in),
        Arc::new(TestConfig::new()),
        Arc::new(Events(events)),
    )
    .unwrap();
    runtime.bind_dir_root(dir.clone()).unwrap();
    let watcher = runtime
        .start_watching(&tokio::runtime::Handle::current())
        .unwrap();
    let root = dir.join(".ash/skills");
    let mut generation = runtime.list(SkillCatalogReload::Cached).unwrap().generation;

    for description in ["Created", "Updated"] {
        write_skill(&root, "review", description);
        let next = changes
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert!(next > generation);
        generation = next;
        let snapshot = runtime.list(SkillCatalogReload::Cached).unwrap();
        assert_eq!(snapshot.generation, generation);
        assert_eq!(snapshot.entries.len(), 1);
        assert_eq!(
            snapshot.entries[0].catalog_entry.metadata().description(),
            description
        );
    }
    fs::remove_dir_all(&root).unwrap();
    assert!(
        changes
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap()
            > generation
    );
    assert!(
        runtime
            .list(SkillCatalogReload::Cached)
            .unwrap()
            .entries
            .is_empty()
    );
    write_skill(&root, "review", "Recreated");
    changes
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    assert_eq!(
        runtime
            .list(SkillCatalogReload::Cached)
            .unwrap()
            .entries
            .len(),
        1
    );

    let (released, completion) = std::sync::mpsc::channel();
    let shutdown = std::thread::spawn(move || {
        drop(watcher);
        released.send(()).unwrap();
    });
    completion
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    shutdown.join().unwrap();
    fs::remove_dir_all(dir).unwrap();
}

fn runtime(source: BuiltInSkillSource, config: Arc<TestConfig>) -> Arc<SkillRuntime> {
    SkillRuntime::new(source, config, Arc::new(NoSkillRuntimeEvents)).unwrap()
}

fn built_in_skill_id(name: &str) -> SkillId {
    SkillId::new(
        SkillSourceId::new("builtin:skill-source:ash-release").unwrap(),
        SkillName::new(name).unwrap(),
    )
}

pub(crate) fn test_directory(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "ash-skills-extension-{label}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&root).unwrap();
    root
}

pub(crate) fn write_skill(root: &Path, name: &str, description: &str) {
    let directory = root.join(name);
    fs::create_dir_all(&directory).unwrap();
    fs::write(
        directory.join("SKILL.md"),
        format!("---\nname: {name}\ndescription: {description}\n---\n\nInstructions.\n"),
    )
    .unwrap();
}

async fn execute_skill_read(
    executor: &dyn ash_tools::ToolExecutor,
    name: &str,
) -> ToolExecutionOutcome {
    let definition = executor.definition();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("skills-read-policy-binding").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("extension:skills-read-policy").unwrap(),
    );
    let invocation = ash_tools::ToolInvocation::new(
        ToolOperationId::new(format!("skills-read-{name}")).unwrap(),
        ash_protocol::ToolCallId::new(format!("call-{name}")).unwrap(),
        TurnId::new("turn").unwrap(),
        binding,
        ToolPayload::FunctionArguments(serde_json::json!({
            "source": "builtin:skill-source:ash-release",
            "name": name,
            "target": {"type": "instructions"}
        })),
        ToolExecutionContext::new(
            EnvironmentId::new("agent-extension").unwrap(),
            ash_async_utils::CancellationSource::new().token(),
            ToolRuntimeAuthority::Unrestricted,
        ),
    );
    executor.execute(invocation).await
}

#[test]
fn production_skill_metrics_follow_real_activation_failures_and_catalog_refreshes() {
    let root = test_directory("metrics");
    write_skill(&root, "skill-creator", "private description");
    let config = Arc::new(TestConfig::new());
    let runtime = runtime(BuiltInSkillSource::Root(root.clone()), config.clone());
    let metrics = diagnostics::Metrics::default();
    runtime.bind_metrics(metrics.clone());
    let selected = SkillRef::follow_latest(built_in_skill_id("skill-creator"));
    runtime.activate_explicit(&selected).unwrap();
    runtime.activate_model_selected(&selected).unwrap();
    config.set_enablement(&selected.id, SkillEnablement::Disabled);
    assert!(runtime.activate_explicit(&selected).is_err());
    runtime.list(SkillCatalogReload::Refresh).unwrap();
    let snapshot = metrics.snapshot();
    assert_eq!(
        snapshot
            .iter()
            .filter(|s| s.name == "ash.skill.activation")
            .map(|s| s.count)
            .sum::<u64>(),
        3
    );
    assert!(snapshot.iter().any(|s| s.name == "ash.skill.activation"
        && s.tags["invoke_type"] == "automatic"
        && s.tags["status"] == "ok"));
    assert!(snapshot.iter().any(|s| s.name == "ash.skill.activation.error" && s.tags["error_type"] == "activation"));
    let json = serde_json::to_string(&snapshot).unwrap();
    assert!(!json.contains("private"));
    assert!(!json.contains(root.to_str().unwrap()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn explicit_refresh_is_retryable_and_serializes_source_capture_with_publication() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;
    use std::sync::mpsc;
    use std::time::Duration;
    struct Config {
        calls: AtomicUsize,
        entered: mpsc::SyncSender<()>,
        release: Mutex<mpsc::Receiver<()>>,
        fail: std::sync::atomic::AtomicBool,
    }
    impl SkillConfigSnapshotProvider for Config {
        fn snapshot(&self) -> Result<SkillsConfig, String> {
            if self.fail.swap(false, Ordering::SeqCst) {
                return Err("transient discovery failure".into());
            }
            let call = self.calls.fetch_add(1, Ordering::SeqCst);
            if call == 1 {
                self.entered.send(()).unwrap();
                self.release.lock().unwrap().recv().unwrap();
            }
            let mut config = SkillsConfig::default();
            if call >= 2 {
                let id = built_in_skill_id("refresh-test");
                config
                    .enablement
                    .entry(id.source)
                    .or_default()
                    .insert(id.name, SkillEnablement::Disabled);
            }
            Ok(config)
        }
    }
    let root = test_directory("serialized-refresh");
    write_skill(&root, "refresh-test", "Refresh test");
    let (entered_tx, entered) = mpsc::sync_channel(1);
    let (release, release_rx) = mpsc::sync_channel(1);
    let config = Arc::new(Config {
        calls: AtomicUsize::new(0),
        entered: entered_tx,
        release: Mutex::new(release_rx),
        fail: false.into(),
    });
    let runtime = SkillRuntime::new(
        BuiltInSkillSource::Root(root.clone()),
        config.clone(),
        Arc::new(NoSkillRuntimeEvents),
    )
    .unwrap();
    let first = {
        let runtime = runtime.clone();
        std::thread::spawn(move || runtime.list(SkillCatalogReload::Refresh).unwrap())
    };
    entered.recv_timeout(Duration::from_secs(5)).unwrap();
    let (started_tx, started) = mpsc::sync_channel(1);
    let (done_tx, done) = mpsc::sync_channel(1);
    let second = {
        let runtime = runtime.clone();
        std::thread::spawn(move || {
            started_tx.send(()).unwrap();
            let snapshot = runtime.list(SkillCatalogReload::Refresh).unwrap();
            done_tx.send(()).unwrap();
            snapshot
        })
    };
    started.recv_timeout(Duration::from_secs(5)).unwrap();
    let waited = done.recv_timeout(Duration::from_millis(200)).is_err();
    release.send(()).unwrap();
    let first = first.join().unwrap();
    let second = second.join().unwrap();
    assert!(
        waited,
        "a refresh must not publish around a pending source capture"
    );
    assert!(second.generation > first.generation);
    assert_eq!(second.entries[0].enablement, SkillEnablement::Disabled);
    config.fail.store(true, Ordering::SeqCst);
    assert!(runtime.list(SkillCatalogReload::Refresh).is_err());
    let retry = runtime.list(SkillCatalogReload::Refresh).unwrap();
    assert_eq!(retry, second);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn approved_learning_skills_follow_session_authority_and_pin_the_reviewed_text() {
    struct ApprovedMethods(Mutex<Option<String>>);
    #[async_trait::async_trait]
    impl crate::SessionSkillSourceProvider for ApprovedMethods {
        fn snapshot(
            &self,
            _: &ash_protocol::SessionId,
        ) -> Result<crate::DynamicSkillSourceSnapshot, String> {
            Ok(crate::DynamicSkillSourceSnapshot {
                generation: 1,
                roots: vec![],
            })
        }
        async fn managed(
            &self,
            session: &ash_protocol::SessionId,
        ) -> Result<Vec<ash_skills::ManagedSkill>, String> {
            if session.as_str() != "authorized" {
                return Ok(vec![]);
            }
            let body = self.0.lock().unwrap().clone();
            Ok(body
                .into_iter()
                .map(|body| {
                    ash_skills::ManagedSkill::new(
                        "reviewed",
                        "release-review".into(),
                        "Check release text.".into(),
                        body,
                    )
                    .unwrap()
                })
                .collect())
        }
    }

    let runtime = runtime(BuiltInSkillSource::Omitted, Arc::new(TestConfig::new()));
    let methods = Arc::new(ApprovedMethods(Mutex::new(Some(
        "Compare the release against examples.".into(),
    ))));
    runtime.bind_session_sources(methods.clone()).unwrap();
    let authorized = ash_protocol::SessionId::new("authorized").unwrap();
    let other = ash_protocol::SessionId::new("other").unwrap();
    let thread = ThreadId::new("approved").unwrap();
    let turn = TurnId::new("new").unwrap();
    let mut builder = ExtensionRegistryBuilder::new();
    crate::install(&mut builder, runtime.clone());
    let registry = builder.build();
    let metadata = registry
        .contribute_turn_input(TurnInputContext::for_session(
            &authorized,
            &thread,
            &turn,
            &[],
        ))
        .await
        .unwrap();
    assert_eq!(metadata.len(), 1);
    assert!(
        metadata[0]
            .body()
            .contains("learning:skill-source:reviewed")
    );
    assert!(!metadata[0].body().contains("Compare the release"));
    assert!(
        registry
            .contribute_turn_input(TurnInputContext::for_session(&other, &thread, &turn, &[]))
            .await
            .unwrap()
            .is_empty()
    );
    let catalog = runtime.list_context_for_session(&authorized).await.unwrap();
    let selected = SkillRef::follow_latest(catalog.entries[0].catalog_entry.id().clone());
    let request = [UserInput::Skill {
        skill: selected.clone(),
    }];
    let frozen = registry
        .contribute_skill_activations(SkillActivationContext::for_session(&authorized, &request))
        .await
        .unwrap();
    let fragments = registry
        .contribute_turn_input(TurnInputContext::for_session(
            &authorized,
            &thread,
            &turn,
            &frozen,
        ))
        .await
        .unwrap();
    assert!(
        fragments
            .iter()
            .any(|fragment| fragment.body().contains("Compare the release"))
    );
    assert!(
        runtime
            .activate_managed(&other, &selected, SkillActivationReason::Automatic)
            .await
            .is_err()
    );
    *methods.0.lock().unwrap() = Some("Updated after approval.".into());
    assert!(
        registry
            .contribute_turn_input(TurnInputContext::for_session(
                &authorized,
                &thread,
                &turn,
                &frozen
            ))
            .await
            .is_err()
    );
    *methods.0.lock().unwrap() = None;
    assert!(
        runtime
            .activate_managed(&authorized, &selected, SkillActivationReason::Automatic)
            .await
            .is_err()
    );
}
