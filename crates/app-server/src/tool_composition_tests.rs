use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_action_policy::ToolCallScope;
use ash_app_server_protocol::protocol::agent::ToolAuthorityDto;
use ash_app_server_protocol::protocol::agent::ToolSourceDto;
use ash_async_utils::CancellationToken;
use ash_config::ToolSearchModeConfig;
use ash_core::ProcessExecutionOutput;
use ash_core::ProcessExitStatus;
use ash_core::SandboxDenialOutput;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ToolActivity;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolOutputStream;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::SemanticModelError;
use ash_tools::ToolExposure;
use core_api::ActionPolicyService;
use core_api::CoreError;

use super::ReloadableTools;
use super::ToolGeneration;
use super::ToolSearchOptions;
use super::ToolSource;
use super::compose_test_tools;
use super::compose_test_tools_at_generation;
use super::compose_tool_generation;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn registered_canvas_actions_use_the_browser_host_policy_without_a_browser_name_prefix() {
    let policy = super::ToolPolicyRouter {
        environment: None,
        dynamic: None,
        extension: None,
        host: [(
            crate::browser_tool::BROWSER_POLICY_REVISION.into(),
            Arc::new(crate::browser_tool::BrowserToolPolicy) as Arc<dyn ActionPolicyService>,
        )]
        .into(),
        application: None,
        local: None,
        mcp: None,
        search_enabled: false,
    };
    let request = ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"canvas_open"),
            ActionKind::BrowserInteraction,
            "open registered Canvas",
            CapabilitySet::new(vec![Capability::new(
                CapabilityKind::UserInterface,
                "conversation-canvas",
            )]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "canvas_open"),
        SandboxCompatibility::NotApplicable {
            reason: "browser host".into(),
        },
        ActionPolicyRevision::new(crate::browser_tool::BROWSER_POLICY_REVISION),
    );
    assert!(matches!(
        policy
            .decide_async(
                None,
                &request,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
}

#[derive(Debug, Eq, PartialEq)]
enum Finished {
    Call(ToolCallScope),
    Turn(ash_protocol::ThreadId, ash_protocol::TurnId),
}

struct FakeTools {
    finished: Option<std::sync::mpsc::Sender<Finished>>,
    category: Option<ash_protocol::ToolCategory>,
    tool_set: Option<&'static str>,
    definitions: Vec<ToolDefinition>,
    app_only: Vec<ToolDefinition>,
    activity: Option<ToolActivity>,
    source: ActionSource,
    source_id: &'static str,
}

impl FakeTools {
    fn new(name: &str, source: ActionSource, source_id: &'static str) -> Self {
        Self {
            finished: None,
            category: None,
            tool_set: None,
            definitions: vec![ToolDefinition {
                name: ToolName::new(name).unwrap(),
                description: name.into(),
                parameters: serde_json::json!({"type": "object"}),
                strict: false,
            }],
            activity: None,
            app_only: Vec::new(),
            source,
            source_id,
        }
    }

    fn catalog(prefix: &str, count: usize, source: ActionSource, source_id: &'static str) -> Self {
        Self {
            finished: None,
            category: None,
            tool_set: None,
            definitions: (0..count)
                .map(|index| ToolDefinition {
                    name: ToolName::new(format!("{prefix}_{index}")).unwrap(),
                    description: format!("External capability number {index}"),
                    parameters: serde_json::json!({
                        "type": "object",
                        "properties": {}
                    }),
                    strict: false,
                })
                .collect(),
            activity: None,
            app_only: Vec::new(),
            source,
            source_id,
        }
    }

    fn recording(mut self, finished: &std::sync::mpsc::Sender<Finished>) -> Self {
        self.finished = Some(finished.clone());
        self
    }

    fn with_activity(mut self, activity: ToolActivity) -> Self {
        self.activity = Some(activity);
        self
    }
}

impl ToolService for FakeTools {
    fn finish_call(&self, scope: &ToolCallScope) {
        if let Some(finished) = &self.finished {
            finished.send(Finished::Call(scope.clone())).unwrap();
        }
    }

    fn finish_turn(&self, thread: &ash_protocol::ThreadId, turn: &ash_protocol::TurnId) {
        if let Some(finished) = &self.finished {
            finished
                .send(Finished::Turn(thread.clone(), turn.clone()))
                .unwrap();
        }
    }

    fn tool_category(&self, _: &ToolName) -> Option<ash_protocol::ToolCategory> {
        self.category
    }
    fn tool_set(&self, _: &ToolName) -> Option<&'static str> {
        self.tool_set
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        self.definitions.clone()
    }

    fn app_tool_definitions(&self) -> Vec<ToolDefinition> {
        if self.source == ActionSource::McpServer {
            self.definitions
                .iter()
                .chain(&self.app_only)
                .cloned()
                .collect()
        } else {
            Vec::new()
        }
    }

    fn resolve_app_tool_call(
        &self,
        _: &ToolCall,
        _: &ash_protocol::ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ash_protocol::ToolCallId,
    ) -> Result<(ToolCall, ash_protocol::ToolCallBinding), CoreError> {
        let definition = self
            .app_tool_definitions()
            .into_iter()
            .find(|definition| definition.name.as_str() == name)
            .ok_or_else(|| CoreError::Policy("App target is unavailable".into()))?;
        let call = ToolCall {
            id,
            name: definition.name,
            arguments,
        };
        let mut bindable = FakeTools::new(call.name.as_str(), self.source.clone(), self.source_id);
        bindable.definitions = self.app_tool_definitions();
        let binding = bindable
            .bind_call(&call, ash_protocol::ToolCallCaller::Direct)?
            .unwrap();
        Ok((call, binding))
    }

    fn activity(&self, _call: &ToolCall) -> Option<ToolActivity> {
        self.activity.clone()
    }

    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(self.source_id),
                    ActionKind::ExternalServiceMutation,
                    self.source_id,
                    CapabilitySet::new([Capability::new(
                        CapabilityKind::ExternalMutation,
                        self.source_id,
                    )]),
                ),
                ActionProvenance::new(self.source.clone(), self.source_id),
                SandboxCompatibility::NotApplicable {
                    reason: "test".into(),
                },
                ActionPolicyRevision::new("test"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move { Ok(ToolExecutionOutput::Success(self.source_id.into())) })
    }
}

#[test]
fn ash_apps_membership_cannot_be_declared_by_a_configured_mcp_service() {
    for id in [
        "core.github",
        "core.github.issues",
        "ash_apps.plugin.github",
    ] {
        let mut service = FakeTools::new("github_issue_read", ActionSource::McpServer, "github");
        service.tool_set = Some(id);
        let source = ToolSource::mcp(Arc::new(service), Arc::new(AskPolicy)).unwrap();
        let composed = compose_test_tools(vec![source]).unwrap().unwrap();
        assert_eq!(composed.tools.definitions().len(), 1);
        assert!(composed.tools.tool_sets().is_empty());
    }
}

#[test]
fn small_mcp_catalog_is_exposed_directly() {
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "read_file",
                ActionSource::BuiltInTool,
                "local",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
        ToolSource::mcp(
            Arc::new(FakeTools::new(
                "external_status",
                ActionSource::McpServer,
                "user:mcp:test",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();

    let all_definitions = combined.tools.definitions();
    assert_eq!(
        all_definitions
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["read_file", "external_status"]
    );

    let visible = combined
        .tools
        .model_definitions(&std::collections::BTreeSet::new())
        .unwrap();

    assert_eq!(
        visible
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["external_status", "read_file"]
    );
    assert_eq!(
        visible,
        [all_definitions[1].clone(), all_definitions[0].clone()]
    );
}

#[test]
fn binding_carries_declared_activity_for_an_opaque_tool_name() {
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(
                FakeTools::new("opaque_tool", ActionSource::BuiltInTool, "activity").with_activity(
                    ToolActivity::Read {
                        target: "history".into(),
                    },
                ),
            ),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("activity-call").unwrap(),
        name: ToolName::new("opaque_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = combined
        .tools
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    assert_eq!(
        binding.activity,
        Some(ToolActivity::Read {
            target: "history".into(),
        })
    );
    let mut legacy_binding = binding;
    legacy_binding.activity = None;
    combined
        .tools
        .validate_call_binding(&call, Some(&legacy_binding))
        .unwrap();
}

#[test]
fn one_tool_can_override_its_source_default_exposure() {
    let external = ToolName::new("external_status").unwrap();
    let mcp = ToolSource::mcp(
        Arc::new(FakeTools::new(
            external.as_str(),
            ActionSource::McpServer,
            "user:mcp:test",
        )),
        Arc::new(AskPolicy),
    )
    .unwrap()
    .with_tool_exposure(&external, ToolExposure::Direct)
    .unwrap();
    let combined = compose_test_tools(vec![mcp]).unwrap().unwrap();

    let visible = combined
        .tools
        .model_definitions(&std::collections::BTreeSet::new())
        .unwrap();

    assert_eq!(
        visible
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["external_status"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn large_mcp_catalog_uses_a_fixed_search_and_call_surface() {
    let mut local = FakeTools::new("read_file", ActionSource::BuiltInTool, "local");
    local
        .definitions
        .extend(FakeTools::new("agent_lookup", ActionSource::BuiltInTool, "local").definitions);
    let combined = compose_test_tools_at_generation(
        vec![
            ToolSource::local(Arc::new(local), Arc::new(AskPolicy))
                .unwrap()
                .with_tool_exposure(
                    &ToolName::new("agent_lookup").unwrap(),
                    ToolExposure::Deferred,
                )
                .unwrap(),
            ToolSource::mcp(
                Arc::new(FakeTools::catalog(
                    "external",
                    20,
                    ActionSource::McpServer,
                    "user:mcp:test",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ],
        ash_tools::ToolRegistryGeneration::new(7),
    )
    .unwrap()
    .unwrap();

    let initial = combined
        .tools
        .model_definitions(&std::collections::BTreeSet::new())
        .unwrap();
    assert_eq!(
        initial
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["call_mcp_tool", "read_file", "search_tools", "tool_search"]
    );

    let search_call = ToolCall {
        id: ash_protocol::ToolCallId::new("search-call").unwrap(),
        name: ToolName::new("search_tools").unwrap(),
        arguments: serde_json::json!({
            "query": "external capability number 17"
        }),
    };
    let review = combined
        .tools
        .prepare_with_facts(&search_call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = combined
        .policy
        .decide_async(
            None,
            &review,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap()
    else {
        panic!("tool search must receive the internal read-only grant");
    };
    let ToolExecutionOutput::Success(output) = combined
        .tools
        .execute_async(
            &search_call,
            &ToolAuthorization::UnsandboxedGrant { grant_id },
            &ash_async_utils::CancellationSource::new().token(),
            &ash_core::ToolExecutionFacts::test_turn(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await
        .unwrap()
    else {
        panic!("tool search must return a successful result");
    };
    let next = combined
        .tools
        .model_definitions(&std::collections::BTreeSet::new())
        .unwrap();
    assert_eq!(
        next.iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["call_mcp_tool", "read_file", "search_tools", "tool_search"]
    );
    let output = serde_json::from_str::<serde_json::Value>(&output).unwrap();
    assert_eq!(output["tools"].as_array().unwrap().len(), 5);
    assert_eq!(output["tools"][0]["name"], "external_17");
    assert!(
        output["tools"]
            .as_array()
            .unwrap()
            .iter()
            .all(|tool| tool["name"] != "agent_lookup")
    );
    assert_eq!(
        execute_search(&combined, "^agent_lookup$", "regex").await,
        ["agent_lookup"]
    );
    assert_eq!(
        execute_search(&combined, "^external_17$", "regex").await,
        ["external_17"]
    );
}

enum TestEmbeddingBehavior {
    RankExternalSeventeen,
    Fail,
    FailAfterProbe,
}

struct TestEmbedding {
    behavior: TestEmbeddingBehavior,
    calls: Arc<AtomicUsize>,
}

#[async_trait::async_trait]
impl EmbeddingInvoker for TestEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        if matches!(self.behavior, TestEmbeddingBehavior::Fail)
            || matches!(self.behavior, TestEmbeddingBehavior::FailAfterProbe) && call > 0
        {
            return Err(SemanticModelError::Unavailable(
                "test embedding unavailable".into(),
            ));
        }
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|input| {
                    let values =
                        if input.contains("arrange appointment") || input.contains("external_17") {
                            vec![1.0, 0.0]
                        } else {
                            vec![0.0, 1.0]
                        };
                    EmbeddingVector::new(values)
                })
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

fn external_catalog() -> Vec<ToolSource> {
    let mut port = ToolSource::from_service(
        super::ToolSourceKind::Dynamic,
        ToolExposure::Direct,
        Arc::new(FakeTools::catalog(
            "external",
            21,
            ActionSource::DynamicTool,
            "test:dynamic",
        )),
        Arc::new(AskPolicy),
    )
    .unwrap();
    for index in 0..21 {
        port = port
            .with_tool_exposure(
                &ToolName::new(format!("external_{index}")).unwrap(),
                ToolExposure::Deferred,
            )
            .unwrap();
    }
    vec![port]
}

async fn try_execute_search(
    combined: &ToolGeneration,
    query: &str,
    strategy: &str,
) -> Result<Vec<String>, CoreError> {
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new(format!("search-{strategy}")).unwrap(),
        name: ToolName::new("tool_search").unwrap(),
        arguments: serde_json::json!({
            "query": query,
            "limit": 1,
            "strategy": strategy
        }),
    };
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = combined
        .policy
        .decide_async(
            None,
            &review,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap()
    else {
        panic!("tool search must receive a grant");
    };
    let output = combined
        .tools
        .execute_async(
            &call,
            &ToolAuthorization::UnsandboxedGrant { grant_id },
            &ash_async_utils::CancellationSource::new().token(),
            &ash_core::ToolExecutionFacts::test_turn(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await?;
    let ToolExecutionOutput::Success(output) = output else {
        return Err(CoreError::Execution(
            "tool search returned failure output".into(),
        ));
    };
    Ok(
        serde_json::from_str::<serde_json::Value>(&output).unwrap()["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect(),
    )
}

async fn execute_search(combined: &ToolGeneration, query: &str, strategy: &str) -> Vec<String> {
    try_execute_search(combined, query, strategy).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lexical_mode_never_invokes_an_available_embedding_model() {
    let calls = Arc::new(AtomicUsize::new(0));
    let embedding = Arc::new(TestEmbedding {
        behavior: TestEmbeddingBehavior::RankExternalSeventeen,
        calls: Arc::clone(&calls),
    });
    let options = ToolSearchOptions::new().with_embedding(embedding).unwrap();
    let combined = compose_tool_generation(
        external_catalog(),
        ash_tools::ToolRegistryGeneration::new(1),
        options,
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        execute_search(&combined, "external capability number 17", "bm25").await,
        vec!["external_17"]
    );
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hybrid_mode_adds_embedding_recall_to_the_lexical_ranking() {
    let calls = Arc::new(AtomicUsize::new(0));
    let embedding = Arc::new(TestEmbedding {
        behavior: TestEmbeddingBehavior::RankExternalSeventeen,
        calls: Arc::clone(&calls),
    });
    let options = ToolSearchOptions::new()
        .with_embedding(embedding)
        .unwrap()
        .with_mode(ToolSearchModeConfig::HybridEmbedding)
        .await
        .unwrap();
    let combined = compose_tool_generation(
        external_catalog(),
        ash_tools::ToolRegistryGeneration::new(1),
        options,
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        execute_search(&combined, "arrange appointment", "bm25").await,
        vec!["external_17"]
    );
    assert!(calls.load(Ordering::SeqCst) >= 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hybrid_mode_gate_rejects_a_missing_or_unavailable_embedding_adapter() {
    let missing = ToolSearchOptions::new()
        .with_mode(ToolSearchModeConfig::HybridEmbedding)
        .await
        .err()
        .unwrap();
    assert!(
        missing
            .to_string()
            .contains("requires an installed embedding")
    );

    let calls = Arc::new(AtomicUsize::new(0));
    let embedding = Arc::new(TestEmbedding {
        behavior: TestEmbeddingBehavior::Fail,
        calls: Arc::clone(&calls),
    });
    let error = ToolSearchOptions::new()
        .with_embedding(embedding)
        .unwrap()
        .with_mode(ToolSearchModeConfig::HybridEmbedding)
        .await
        .err()
        .unwrap();

    assert!(error.to_string().contains("readiness probe failed"));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hybrid_search_cancels_query_and_document_requests_with_the_turn() {
    struct CancellingEmbedding {
        source: std::sync::OnceLock<ash_async_utils::CancellationSource>,
        cancel_documents: bool,
    }

    #[async_trait::async_trait]
    impl EmbeddingInvoker for CancellingEmbedding {
        async fn embed(
            &self,
            request: &EmbeddingRequest,
            cancellation: &ash_async_utils::CancellationToken,
        ) -> Result<EmbeddingResponse, SemanticModelError> {
            if (request.inputs().len() > 1) == self.cancel_documents
                && let Some(source) = self.source.get()
            {
                source.cancel();
            }
            cancellation
                .check()
                .map_err(|signal| SemanticModelError::Cancelled(signal.reason().to_string()))?;

            EmbeddingResponse::new(vec![
                EmbeddingVector::new(vec![1.0])?;
                request.inputs().len()
            ])
        }
    }

    for cancel_documents in [false, true] {
        let embedding = Arc::new(CancellingEmbedding {
            source: std::sync::OnceLock::new(),
            cancel_documents,
        });
        let options = ToolSearchOptions::new()
            .with_embedding(embedding.clone())
            .unwrap()
            .with_mode(ToolSearchModeConfig::HybridEmbedding)
            .await
            .unwrap();
        // The configuration probe is independent of the turn being cancelled.
        let source = embedding
            .source
            .get_or_init(ash_async_utils::CancellationSource::new);
        let combined = compose_tool_generation(
            external_catalog(),
            ash_tools::ToolRegistryGeneration::new(1),
            options,
        )
        .unwrap()
        .unwrap();
        let call = ToolCall {
            id: ash_protocol::ToolCallId::new("cancel-search").unwrap(),
            name: ToolName::new("tool_search").unwrap(),
            arguments: serde_json::json!({"query":"external_17","limit":1,"strategy":"bm25"}),
        };
        let cancellation = source.token();
        let request = combined
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        let ExecutionDecision::RunUnsandboxed { grant_id } = combined
            .policy
            .decide_async(None, &request, &cancellation)
            .await
            .unwrap()
        else {
            panic!("search requires the registry grant");
        };
        assert!(matches!(
            combined
                .tools
                .execute_async(
                    &call,
                    &ToolAuthorization::UnsandboxedGrant { grant_id },
                    &cancellation,
                    &ash_core::ToolExecutionFacts::test_turn(),
                    std::sync::Arc::new(ash_core::test_support::TestToolPort),
                    &mut ash_core::test_support::TestToolPort
                )
                .await,
            Err(CoreError::Cancelled(_))
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn enabled_hybrid_mode_reports_runtime_embedding_failure_without_fallback() {
    let calls = Arc::new(AtomicUsize::new(0));
    let embedding = Arc::new(TestEmbedding {
        behavior: TestEmbeddingBehavior::FailAfterProbe,
        calls: Arc::clone(&calls),
    });
    let options = ToolSearchOptions::new()
        .with_embedding(embedding)
        .unwrap()
        .with_mode(ToolSearchModeConfig::HybridEmbedding)
        .await
        .unwrap();
    let combined = compose_tool_generation(
        external_catalog(),
        ash_tools::ToolRegistryGeneration::new(1),
        options,
    )
    .unwrap()
    .unwrap();

    let error = try_execute_search(&combined, "external capability number 17", "bm25")
        .await
        .unwrap_err();
    assert!(
        error
            .to_string()
            .contains("hybrid embedding tool search is unavailable")
    );
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unavailable_persisted_hybrid_mode_does_not_silently_fallback_to_bm25() {
    let combined = compose_tool_generation(
        external_catalog(),
        ash_tools::ToolRegistryGeneration::new(1),
        ToolSearchOptions::unavailable("configured embedding model is offline"),
    )
    .unwrap()
    .unwrap();

    let error = try_execute_search(&combined, "external capability number 17", "bm25")
        .await
        .expect_err("enabled hybrid mode must fail closed when its model is unavailable");
    assert!(
        error
            .to_string()
            .contains("configured embedding model is offline")
    );
    assert_eq!(
        execute_search(&combined, "external_17", "regex").await,
        vec!["external_17"]
    );
}

struct AskPolicy;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn app_hidden_routes_preserve_the_model_catalog_and_reject_retired_origins() {
    let compose = |generation| {
        let mut service =
            FakeTools::catalog("external", 20, ActionSource::McpServer, "user:mcp:test");
        service.app_only =
            FakeTools::new("app_edit", ActionSource::McpServer, "user:mcp:test").definitions;
        compose_test_tools_at_generation(
            vec![ToolSource::mcp(Arc::new(service), Arc::new(AskPolicy)).unwrap()],
            ash_tools::ToolRegistryGeneration::new(generation),
        )
        .unwrap()
    };
    let ports = ReloadableTools::new(compose(7));
    let tools = ports.tools();
    let model = tools.model_definitions(&Default::default()).unwrap();
    assert_eq!(
        model
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        ["call_mcp_tool", "search_tools", "tool_search"]
    );
    let catalog = ports.catalog();
    assert_eq!(
        catalog
            .iter()
            .filter(|tool| tool.name == "external_7")
            .count(),
        1
    );
    let search = ToolCall {
        id: ash_protocol::ToolCallId::new("app-search").unwrap(),
        name: ToolName::new("search_tools").unwrap(),
        arguments: serde_json::json!({"query":"external_7"}),
    };
    let review = tools
        .prepare_with_facts(&search, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = ports
        .policy()
        .decide_async(
            None,
            &review,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap()
    else {
        panic!("read-only catalog search");
    };
    let ToolExecutionOutput::Success(output) = tools
        .execute_async(
            &search,
            &ToolAuthorization::UnsandboxedGrant { grant_id },
            &ash_async_utils::CancellationSource::new().token(),
            &ash_core::ToolExecutionFacts::test_turn(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await
        .unwrap()
    else {
        panic!("catalog result");
    };
    let output: serde_json::Value = serde_json::from_str(&output).unwrap();
    let entry = &output["tools"][0];
    let origin = ToolCall {
        id: ash_protocol::ToolCallId::new("app-origin").unwrap(),
        name: ToolName::new("call_mcp_tool").unwrap(),
        arguments: serde_json::json!({"tool":entry["name"],"catalog_digest":entry["catalog_digest"],"definition_digest":entry["definition_digest"],"arguments":{}}),
    };
    let binding = tools
        .bind_call(&origin, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    let (call, target) = tools
        .resolve_app_tool_call(
            &origin,
            &binding,
            "app_edit",
            serde_json::json!({"value":8}),
            ash_protocol::ToolCallId::new("app-edit").unwrap(),
        )
        .unwrap();
    assert_eq!(call.name.as_str(), "app_edit");
    assert_eq!(target.registry_generation, 7);
    tools.validate_call_binding(&call, Some(&target)).unwrap();
    assert_eq!(tools.model_definitions(&Default::default()).unwrap(), model);
    assert!(
        tools
            .resolve_app_tool_call(
                &origin,
                &binding,
                "other_server",
                serde_json::json!({}),
                ash_protocol::ToolCallId::new("app-forbidden").unwrap()
            )
            .is_err()
    );
    ports.replace(compose(8));
    assert!(
        tools
            .resolve_app_tool_call(
                &origin,
                &binding,
                "app_edit",
                serde_json::json!({}),
                ash_protocol::ToolCallId::new("app-retired").unwrap()
            )
            .is_err()
    );
}

impl ActionPolicyService for AskPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                "test",
            )))
        })
    }
}

struct FactsAwareTools {
    definition: ToolDefinition,
}

struct SandboxThenSuccessTools {
    definition: ToolDefinition,
    result: &'static str,
    calls: AtomicUsize,
}

impl ToolService for SandboxThenSuccessTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![self.definition.clone()]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move { fake_review(ActionSource::BuiltInTool, self.result) })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            if self.calls.fetch_add(1, Ordering::SeqCst) == 0 {
                return Ok(ToolExecutionOutput::SandboxDenied(
                    SandboxDenialOutput::safe_to_retry(
                        "test denial",
                        ProcessExecutionOutput::from_captured_streams(
                            ProcessExitStatus::Code(1),
                            "",
                            "denied",
                        ),
                    ),
                ));
            }
            Ok(ToolExecutionOutput::Success(self.result.into()))
        })
    }
}

impl ToolService for FactsAwareTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![self.definition.clone()]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move { fake_review(ActionSource::BuiltInTool, "facts-aware") })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move { Ok(ToolExecutionOutput::Success("facts-preserved".into())) })
    }
}

struct TestSink;

impl ToolOutputSink for TestSink {
    fn emit(&mut self, _: ToolOutputStream, _: String) -> Result<(), CoreError> {
        Ok(())
    }
}

fn fake_review(
    source: ActionSource,
    source_id: &'static str,
) -> Result<ActionReviewRequest, CoreError> {
    Ok(ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(source_id.as_bytes()),
            ActionKind::SystemOperation,
            source_id,
            CapabilitySet::new([]),
        ),
        ActionProvenance::new(source, source_id),
        SandboxCompatibility::NotApplicable {
            reason: "test".into(),
        },
        ActionPolicyRevision::new("test"),
    ))
}

fn scoped_tools(ports: &Arc<ReloadableTools>, thread: &str, turn: &str) -> Arc<dyn ToolService> {
    ports
        .tools()
        .scoped_to_turn(
            &ash_protocol::ThreadId::new(thread).unwrap(),
            &ash_protocol::TurnId::new(turn).unwrap(),
        )
        .unwrap()
}

#[test]
fn fixed_router_finishes_a_shared_service_once_for_all_its_names() {
    let (finished, events) = std::sync::mpsc::channel();
    let service =
        FakeTools::catalog("desktop", 4, ActionSource::BuiltInTool, "desktop").recording(&finished);
    let generation = compose_test_tools(vec![
        ToolSource::host(Arc::new(service), Arc::new(AskPolicy)).unwrap(),
    ])
    .unwrap()
    .unwrap();
    let scope = ToolCallScope {
        thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
        turn_id: ash_protocol::TurnId::new("turn").unwrap(),
        call_id: ash_protocol::ToolCallId::new("call").unwrap(),
    };
    generation.tools.finish_call(&scope);
    generation
        .tools
        .finish_turn(&scope.thread_id, &scope.turn_id);
    assert_eq!(
        events.try_iter().collect::<Vec<_>>(),
        [
            Finished::Call(scope.clone()),
            Finished::Turn(scope.thread_id, scope.turn_id),
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_services_finish_only_the_calls_they_own_after_reload() {
    let (finished, events) = std::sync::mpsc::channel();
    let (unused, unused_events) = std::sync::mpsc::channel();
    let compose = |generation, owner| {
        let suite =
            FakeTools::new("read_file", ActionSource::BuiltInTool, "files").recording(&unused);
        let service = FakeTools::catalog("local_action", 2, ActionSource::BuiltInTool, "local")
            .recording(owner);
        let source = crate::local_tools::LocalToolComposition::without_executors(
            Arc::new(suite),
            Arc::new(AskPolicy),
        )
        .with_service(Arc::new(service))
        .into_tool_source()
        .unwrap();
        compose_test_tools_at_generation(
            vec![source],
            ash_tools::ToolRegistryGeneration::new(generation),
        )
        .unwrap()
    };
    let ports = ReloadableTools::new(compose(1, &finished));
    let tools = scoped_tools(&ports, "thread", "turn");
    let prepare = async |name: &str| {
        let call = ToolCall {
            id: ash_protocol::ToolCallId::new(name).unwrap(),
            name: ToolName::new(name).unwrap(),
            arguments: serde_json::json!({}),
        };
        tools
            .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
            .unwrap();
        tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap()
            .tool_call_scope()
            .unwrap()
            .clone()
    };
    let completed = prepare("local_action_0").await;
    let pending = prepare("local_action_1").await;
    ports.replace(compose(2, &unused));
    let owner = ports.tools();
    owner.finish_call(&completed);
    owner.finish_turn(&pending.thread_id, &pending.turn_id);
    owner.finish_turn(&pending.thread_id, &pending.turn_id);
    assert_eq!(
        events.try_iter().collect::<Vec<_>>(),
        [
            Finished::Call(completed),
            Finished::Call(pending.clone()),
            Finished::Turn(pending.thread_id, pending.turn_id),
        ]
    );
    assert!(unused_events.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turn_cleanup_follows_the_bound_services_across_catalog_replacement() {
    let (finished, events) = std::sync::mpsc::channel();
    let service = Arc::new(
        FakeTools::catalog("desktop", 4, ActionSource::BuiltInTool, "desktop").recording(&finished),
    );
    let (other_finished, other_events) = std::sync::mpsc::channel();
    let compose = |generation| {
        compose_test_tools_at_generation(
            vec![
                ToolSource::host(service.clone(), Arc::new(AskPolicy)).unwrap(),
                ToolSource::local(
                    Arc::new(
                        FakeTools::new("unused", ActionSource::BuiltInTool, "unused")
                            .recording(&other_finished),
                    ),
                    Arc::new(AskPolicy),
                )
                .unwrap(),
            ],
            ash_tools::ToolRegistryGeneration::new(generation),
        )
        .unwrap()
    };
    let ports = ReloadableTools::new(compose(1));
    let owner = ports.tools();
    let tools = scoped_tools(&ports, "thread", "turn");
    let prepare = async |id: &str, name: &str| {
        let call = ToolCall {
            id: ash_protocol::ToolCallId::new(id).unwrap(),
            name: ToolName::new(name).unwrap(),
            arguments: serde_json::json!({}),
        };
        tools
            .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
            .unwrap();
        tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap()
            .tool_call_scope()
            .unwrap()
            .clone()
    };
    let retired = Arc::downgrade(&ports.current_generation());
    let completed = prepare("select", "desktop_0").await;
    ports.replace(compose(2));
    owner.finish_call(&completed);
    owner.finish_call(&completed);
    assert!(retired.upgrade().is_none());
    assert_eq!(
        events.try_iter().collect::<Vec<_>>(),
        [Finished::Call(completed)]
    );
    let observed = prepare("observe", "desktop_1").await;
    owner.finish_call(&observed);
    let (replacement, replacement_events) = std::sync::mpsc::channel();
    let next = FakeTools::catalog("desktop", 4, ActionSource::BuiltInTool, "desktop")
        .recording(&replacement);
    ports.replace(
        compose_test_tools_at_generation(
            vec![ToolSource::host(Arc::new(next), Arc::new(AskPolicy)).unwrap()],
            ash_tools::ToolRegistryGeneration::new(3),
        )
        .unwrap(),
    );
    let retired_service = Arc::downgrade(&service);
    drop(service);
    assert!(retired_service.upgrade().is_some());
    let pending = prepare("select-again", "desktop_0").await;
    ports.replace(None);
    owner.finish_turn(&pending.thread_id, &pending.turn_id);
    owner.finish_turn(&pending.thread_id, &pending.turn_id);
    assert!(retired_service.upgrade().is_none());
    assert_eq!(
        events.try_iter().collect::<Vec<_>>(),
        [
            Finished::Call(observed.clone()),
            Finished::Turn(observed.thread_id, observed.turn_id),
        ]
    );
    assert_eq!(
        replacement_events.try_iter().collect::<Vec<_>>(),
        [
            Finished::Call(pending.clone()),
            Finished::Turn(pending.thread_id, pending.turn_id),
        ]
    );
    assert!(other_events.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_turns_keep_distinct_policies_for_the_same_action_and_call_id() {
    struct GenerationPolicy(&'static str);

    impl ActionPolicyService for GenerationPolicy {
        fn revision(&self) -> String {
            "test".into()
        }

        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            Box::pin(async move {
                Ok(ExecutionDecision::RunUnsandboxed {
                    grant_id: GrantId::new(self.0),
                })
            })
        }
    }

    let compose = |generation, grant| {
        compose_test_tools_at_generation(
            vec![
                ToolSource::local(
                    Arc::new(FakeTools::new(
                        "shared_tool",
                        ActionSource::BuiltInTool,
                        "same-action",
                    )),
                    Arc::new(GenerationPolicy(grant)),
                )
                .unwrap(),
            ],
            ash_tools::ToolRegistryGeneration::new(generation),
        )
        .unwrap()
    };
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("same-call-id").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let ports = ReloadableTools::new(compose(1, "old-policy"));
    let older = scoped_tools(&ports, "older-thread", "same-turn-id");
    let older_binding = older
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    let older_review = older
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    ports.replace(compose(2, "new-policy"));
    let newer = scoped_tools(&ports, "newer-thread", "same-turn-id");
    let newer_binding = newer
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    let newer_review = newer
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();

    assert_eq!(
        older_review.action().digest(),
        newer_review.action().digest()
    );
    assert_eq!(older_binding.registry_generation, 1);
    assert_eq!(newer_binding.registry_generation, 2);
    let policy = ports.policy();
    let cancellation = ash_async_utils::CancellationSource::new();
    let grant = async |review| {
        let ExecutionDecision::RunUnsandboxed { grant_id } = policy
            .decide_async(None, review, &cancellation.token())
            .await
            .unwrap()
        else {
            panic!("expected the bound generation's grant");
        };
        grant_id
    };
    assert_eq!(grant(&older_review).await, GrantId::new("old-policy"));
    assert_eq!(grant(&newer_review).await, GrantId::new("new-policy"));
    newer.finish_call(newer_review.tool_call_scope().unwrap());
    assert!(
        policy
            .decide_async(None, &newer_review, &cancellation.token())
            .await
            .is_err()
    );
    assert_eq!(grant(&older_review).await, GrantId::new("old-policy"));
    let scope = older_review.tool_call_scope().unwrap();
    older.finish_turn(&scope.thread_id, &scope.turn_id);
    assert!(
        policy
            .decide_async(None, &older_review, &cancellation.token())
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn policy_denial_releases_the_old_generation_before_the_turn_ends() {
    use std::sync::Mutex;
    use std::sync::Weak;
    use std::sync::mpsc;
    use std::time::Duration;

    struct DenyAfterReload {
        prepared: mpsc::Sender<()>,
        reloaded: Mutex<mpsc::Receiver<()>>,
    }

    impl ActionPolicyService for DenyAfterReload {
        fn revision(&self) -> String {
            "test".into()
        }

        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            Box::pin(async move {
                self.prepared.send(()).unwrap();
                self.reloaded
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap();
                Ok(ExecutionDecision::Block(
                    ash_action_policy::BlockReason::DeterministicRule {
                        source: None,
                        reason: "blocked by the fixture".into(),
                    },
                ))
            })
        }
    }

    struct CheckDeniedGeneration {
        retired: Weak<super::ToolGeneration>,
        checked: mpsc::Sender<bool>,
    }

    #[async_trait::async_trait]
    impl core_api::HookService for CheckDeniedGeneration {
        fn has_enabled_event(&self, event: ash_protocol::HookEvent) -> bool {
            event == ash_protocol::HookEvent::PermissionDenied
        }

        async fn event(
            &self,
            request: &core_api::HookEventRequest,
            cancellation: &CancellationToken,
        ) -> Result<core_api::HookEventDecision, CoreError> {
            if request.event == ash_protocol::HookEvent::PermissionDenied {
                self.checked.send(self.retired.upgrade().is_none()).unwrap();
            }
            ash_core::NoHooks.event(request, cancellation).await
        }

        async fn before_tool(
            &self,
            request: &core_api::BeforeToolHookRequest,
            cancellation: &CancellationToken,
        ) -> Result<core_api::BeforeToolHookDecision, CoreError> {
            ash_core::NoHooks.before_tool(request, cancellation).await
        }

        async fn after_tool(
            &self,
            request: &core_api::AfterToolHookRequest,
            cancellation: &CancellationToken,
        ) -> Result<(), CoreError> {
            ash_core::NoHooks.after_tool(request, cancellation).await
        }

        async fn turn_completed(
            &self,
            request: &core_api::TurnCompletedHookRequest,
            cancellation: &CancellationToken,
        ) -> Result<(), CoreError> {
            ash_core::NoHooks
                .turn_completed(request, cancellation)
                .await
        }
    }

    struct UnusedModel;

    impl core_api::ModelService for UnusedModel {
        fn execute_async<'a>(
            &'a self,
            _: core_api::ModelSelection<'a>,
            _: &'a ash_protocol::ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { panic!("a host-resolved tool turn does not invoke the model") })
        }
    }

    let (prepared, preparing) = mpsc::channel();
    let (reloaded, reload_gate) = mpsc::channel();
    let (checked, checking) = mpsc::channel();
    let ports = ReloadableTools::new(
        compose_test_tools(vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "blocked_tool",
                    ActionSource::BuiltInTool,
                    "old-route",
                )),
                Arc::new(DenyAfterReload {
                    prepared,
                    reloaded: Mutex::new(reload_gate),
                }),
            )
            .unwrap(),
        ])
        .unwrap(),
    );
    let retired = Arc::downgrade(&ports.current_generation());
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let thread_id = ash_protocol::ThreadId::new("rejected-tool-thread").unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("test-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: ash_protocol::SessionId::new("test-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "Rejected tool".into(),
        })
        .await
        .unwrap();
    let executor = ash_core::TurnExecutor::new(
        Arc::clone(&threads),
        Arc::new(UnusedModel),
        ports.tools(),
        ports.policy(),
    )
    .with_hooks(Arc::new(CheckDeniedGeneration {
        retired: retired.clone(),
        checked,
    }));
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("blocked-call").unwrap(),
        name: ToolName::new("blocked_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = executor
        .bind_tool_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap();
    let turn = threads
        .start_tool_turn(
            &thread_id,
            ash_core::StartToolTurnRequest {
                command_id: ash_protocol::CommandId::new("blocked-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                policy_revision: executor.policy_revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                call,
                binding,
            },
        )
        .await
        .unwrap();
    executor.start(&thread_id, &turn.turn_id).await.unwrap();
    preparing.recv_timeout(Duration::from_secs(5)).unwrap();
    ports.replace(None);
    assert!(retired.upgrade().is_some());
    reloaded.send(()).unwrap();
    assert!(checking.recv_timeout(Duration::from_secs(5)).unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn routes_tool_and_policy_by_frozen_definition_and_provenance() {
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "local_tool",
                ActionSource::BuiltInTool,
                "local",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
        ToolSource::mcp(
            Arc::new(FakeTools::new(
                "mcp_tool",
                ActionSource::McpServer,
                "user:mcp:test",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("call-1").unwrap(),
        name: ToolName::new("mcp_tool").unwrap(),
        arguments: serde_json::json!({}),
    };

    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .expect("route tool");
    assert_eq!(review.provenance().source(), &ActionSource::McpServer);
    assert!(matches!(
        combined
            .policy
            .decide_async(
                None,
                &review,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .expect("route policy"),
        ExecutionDecision::AskUser(_)
    ));
}

#[test]
fn durable_binding_rejects_same_named_tool_from_a_new_generation() {
    let initial = compose_test_tools_at_generation(
        vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "shared_tool",
                    ActionSource::BuiltInTool,
                    "initial",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ],
        ash_tools::ToolRegistryGeneration::new(3),
    )
    .unwrap()
    .unwrap();
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("durable-call").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = initial
        .tools
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    assert_eq!(binding.registry_generation, 3);
    initial
        .tools
        .validate_call_binding(&call, Some(&binding))
        .unwrap();

    let replacement = compose_test_tools_at_generation(
        vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "shared_tool",
                    ActionSource::BuiltInTool,
                    "replacement",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ],
        ash_tools::ToolRegistryGeneration::new(4),
    )
    .unwrap()
    .unwrap();

    assert!(
        replacement
            .tools
            .validate_call_binding(&call, Some(&binding))
            .unwrap_err()
            .to_string()
            .contains("no longer matches")
    );
}

#[test]
fn rejects_duplicate_model_tool_names() {
    let result = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "duplicate",
                ActionSource::BuiltInTool,
                "local",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
        ToolSource::mcp(
            Arc::new(FakeTools::new(
                "duplicate",
                ActionSource::McpServer,
                "user:mcp:test",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ]);

    assert!(result.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reload_switches_future_calls_but_preserves_prepared_call_generation() {
    let initial = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "shared_tool",
                ActionSource::BuiltInTool,
                "initial",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(initial);
    let tools = scoped_tools(&reloadable, "thread", "turn");
    let prepared = ToolCall {
        id: ash_protocol::ToolCallId::new("prepared-call").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };

    tools
        .prepare_with_facts(&prepared, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .expect("prepare initial generation");
    let replacement = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "shared_tool",
                ActionSource::BuiltInTool,
                "replacement",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    reloadable.replace(replacement);

    assert_eq!(
        tools
            .execute_async(
                &prepared,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: GrantId::new("test")
                },
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::Success("initial".into())
    );
    let future = ToolCall {
        id: ash_protocol::ToolCallId::new("future-call").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    tools
        .prepare_with_facts(&future, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .expect("prepare replacement generation");
    assert_eq!(
        tools
            .execute_async(
                &future,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: GrantId::new("test")
                },
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::Success("replacement".into())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turn_scope_uses_the_bound_service_and_rejects_a_concurrent_catalog_change() {
    let server = crate::tests::server().await;
    let mut profile = core_api::AgentRuntime::tool_profile(&server.agent_runtime()).unwrap();
    let runtime = ReloadableTools::new(None);
    let disabled = std::collections::BTreeSet::from(["user:mcp:archived".to_owned()]);
    let direct = ToolName::new("explicit-service").unwrap();
    let excluded = ToolName::new("excluded-service").unwrap();
    let outside = ToolName::new("other-service").unwrap();
    profile.allowed_tools = Some(vec![direct.clone(), excluded.clone()]);
    profile.disabled_tools = vec![excluded.clone()];
    let active = || {
        core_api::AgentToolCatalog::from(vec![direct.clone(), excluded.clone(), outside.clone()])
    };
    runtime
        .restrict_turn_tools(&mut profile, &disabled, None, Default::default(), active)
        .unwrap();
    assert_eq!(
        profile.allowed_tools.as_deref(),
        Some(std::slice::from_ref(&direct))
    );
    let before = profile.clone();
    let result =
        runtime.restrict_turn_tools(&mut profile, &disabled, None, Default::default(), || {
            runtime.replace(None);
            active()
        });
    assert!(matches!(result, Err(CoreError::Policy(_))));
    assert_eq!(profile, before);
}

#[test]
fn capability_catalog_tracks_the_current_tool_generation() {
    let initial = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "read_file",
                ActionSource::BuiltInTool,
                "initial",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let ports = ReloadableTools::new(initial);
    assert_eq!(
        ports.catalog()[0].authority,
        ToolAuthorityDto::DirectoryRead
    );

    let replacement = compose_test_tools(vec![
        ToolSource::mcp(
            Arc::new(FakeTools::new(
                "external_status",
                ActionSource::McpServer,
                "mcp",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    ports.replace(replacement);
    let catalog = ports.catalog();
    assert_eq!(catalog.len(), 1);
    assert_eq!(catalog[0].name, "external_status");
    assert_eq!(catalog[0].authority, ToolAuthorityDto::ProviderDefined);
    assert_eq!(catalog[0].source, ToolSourceDto::Mcp);
    assert!(!catalog[0].source_chain.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reload_after_durable_binding_but_before_prepare_keeps_original_generation() {
    let initial = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "shared_tool",
                ActionSource::BuiltInTool,
                "initial",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(initial);
    let tools = scoped_tools(&reloadable, "thread", "turn");
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("bound-before-prepare").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = tools
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();

    reloadable.replace(
        compose_test_tools(vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "shared_tool",
                    ActionSource::BuiltInTool,
                    "replacement",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ])
        .unwrap(),
    );

    tools
        .validate_call_binding(&call, Some(&binding))
        .expect("in-flight binding must retain the original generation");
    let review = tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(review.provenance().source_id(), "initial");
    assert_eq!(
        tools
            .execute_async(
                &call,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: GrantId::new("test"),
                },
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::Success("initial".into())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_catalog_snapshot_binds_response_to_the_generation_visible_to_the_model() {
    let initial = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "shared_tool",
                ActionSource::BuiltInTool,
                "initial",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(initial);
    let tools = scoped_tools(&reloadable, "thread", "turn");
    let catalog = tools
        .model_catalog_snapshot(&mut std::iter::empty())
        .expect("freeze model catalog");

    reloadable.replace(
        compose_test_tools(vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "shared_tool",
                    ActionSource::BuiltInTool,
                    "replacement",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ])
        .unwrap(),
    );

    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("model-safe-point").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = catalog
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .expect("reloadable catalog installs a frozen binder")
        .expect("bind against model-visible generation")
        .expect("model-visible tool remains callable");
    tools
        .validate_call_binding(&call, Some(&binding))
        .expect("frozen model binding remains live");
    let review = tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(review.provenance().source_id(), "initial");
    assert_eq!(
        tools
            .execute_async(
                &call,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: GrantId::new("test"),
                },
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::Success("initial".into())
    );
}

#[test]
fn durable_binding_from_another_process_incarnation_fails_closed() {
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "shared_tool",
                ActionSource::BuiltInTool,
                "initial",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let first = ReloadableTools::new(combined);
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("restart-call").unwrap(),
        name: ToolName::new("shared_tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let binding = first
        .tools()
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();

    let recovered = ReloadableTools::new(
        compose_test_tools(vec![
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "shared_tool",
                    ActionSource::BuiltInTool,
                    "initial",
                )),
                Arc::new(AskPolicy),
            )
            .unwrap(),
        ])
        .unwrap(),
    );
    let error = recovered
        .tools()
        .validate_call_binding(&call, Some(&binding))
        .unwrap_err();

    assert!(error.to_string().contains("registry incarnation"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_retry_keeps_the_prepared_generation_across_reload() {
    let definition = ToolDefinition {
        name: ToolName::new("sandboxed-tool").unwrap(),
        description: "sandboxed tool".into(),
        parameters: serde_json::json!({"type": "object"}),
        strict: false,
    };
    let initial = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(SandboxThenSuccessTools {
                definition: definition.clone(),
                result: "initial",
                calls: AtomicUsize::new(0),
            }),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(initial);
    let tools = scoped_tools(&reloadable, "thread", "turn");
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("sandbox-retry").unwrap(),
        name: definition.name,
        arguments: serde_json::json!({}),
    };
    tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert!(matches!(
        tools
            .execute_async(
                &call,
                &ToolAuthorization::Sandboxed(ash_sandboxing::SandboxPolicy::new(
                    ash_sandboxing::FileSystemAccess::ReadOnly,
                    ash_sandboxing::NetworkAccess::Denied,
                )),
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::SandboxDenied(_)
    ));

    let replacement = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(SandboxThenSuccessTools {
                definition: ToolDefinition {
                    name: ToolName::new("sandboxed-tool").unwrap(),
                    description: "replacement".into(),
                    parameters: serde_json::json!({"type": "object"}),
                    strict: false,
                },
                result: "replacement",
                calls: AtomicUsize::new(1),
            }),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    reloadable.replace(replacement);

    assert_eq!(
        tools
            .execute_async(
                &call,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: GrantId::new("retry"),
                },
                &ash_async_utils::CancellationSource::new().token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .unwrap(),
        ToolExecutionOutput::Success("initial".into())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reloadable_tools_and_router_preserve_durable_execution_facts() {
    let definition = ToolDefinition {
        name: ToolName::new("facts-aware").unwrap(),
        description: "facts aware".into(),
        parameters: serde_json::json!({"type": "object"}),
        strict: false,
    };
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FactsAwareTools { definition }),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(combined);
    let tools = reloadable.tools();
    let call = ToolCall {
        id: ash_protocol::ToolCallId::new("facts-call").unwrap(),
        name: ToolName::new("facts-aware").unwrap(),
        arguments: serde_json::json!({}),
    };
    tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();

    let output = tools
        .execute_async(
            &call,
            &ToolAuthorization::UnsandboxedGrant {
                grant_id: GrantId::new("test"),
            },
            &ash_async_utils::CancellationSource::new().token(),
            &ToolExecutionFacts::default(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut TestSink,
        )
        .await
        .unwrap();

    assert_eq!(
        output,
        ToolExecutionOutput::Success("facts-preserved".into())
    );
}

#[test]
fn successful_replacement_clears_reconcile_diagnostic() {
    let reloadable = ReloadableTools::new(None);
    reloadable.record_reconcile_failure("invalid MCP config");
    assert_eq!(
        reloadable.diagnostic().as_deref(),
        Some("invalid MCP config")
    );

    reloadable.replace(None);

    assert_eq!(reloadable.diagnostic(), None);
}

#[test]
fn code_mode_catalog_excludes_direct_model_only_tools_after_reloadable_composition() {
    let name = ToolName::new("approval").unwrap();
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "approval",
                ActionSource::BuiltInTool,
                "approval",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap()
        .with_tool_exposure(&name, ToolExposure::DirectModelOnly)
        .unwrap(),
    ])
    .unwrap();
    let reloadable = ReloadableTools::new(combined);
    let tools = reloadable.tools();
    assert!(
        tools
            .model_catalog_snapshot(&mut std::iter::empty())
            .unwrap()
            .definitions()
            .iter()
            .any(|tool| tool.name == name)
    );
    assert!(
        !tools
            .code_mode_catalog_snapshot(&mut std::iter::empty())
            .unwrap()
            .definitions()
            .iter()
            .any(|tool| tool.name == name)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_only_keeps_model_tools_stable_across_third_party_catalog_changes() {
    use ash_async_utils::CancellationSource;
    use ash_core::CreateThreadRequest;
    use ash_core::InMemoryThreadStore;
    use ash_core::StartTurnRequest;
    use ash_core::ThreadController;
    use ash_core::TurnExecutor;
    use ash_protocol::AgentId;
    use ash_protocol::CommandId;
    use ash_protocol::ModelRequest;
    use ash_protocol::ModelResponse;
    use ash_protocol::ResponseItem;
    use ash_protocol::SessionId;
    use ash_protocol::StopReason;
    use ash_protocol::ThreadId;
    use ash_protocol::ThreadItem;
    use ash_protocol::ToolCallId;
    use ash_protocol::ToolMode;
    use ash_protocol::TurnStatus;
    use core_api::ModelSelection;
    use core_api::ModelService;
    use core_api::SequenceExpectation;
    use serde_json::json;
    use std::sync::Mutex;
    use std::time::Duration;
    use std::time::Instant;

    struct CatalogPolicy;

    impl ActionPolicyService for CatalogPolicy {
        fn revision(&self) -> String {
            "catalog-test-policy".into()
        }

        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            Box::pin(async move {
                Ok(ExecutionDecision::RunUnsandboxed {
                    grant_id: GrantId::new("catalog-test"),
                })
            })
        }
    }

    struct CatalogModel {
        requests: Mutex<Vec<ModelRequest>>,
    }

    impl ModelService for CatalogModel {
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            request: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                let mut requests = self.requests.lock().unwrap();
                let index = requests.len();
                requests.push(request.clone());
                let (output, stop_reason) = if index % 2 == 0 {
                    (
                        vec![ResponseItem::ToolCall(ToolCall {
                            id: ToolCallId::new(format!("catalog-cell-{index}")).unwrap(),
                            name: ToolName::new("exec").unwrap(),
                            arguments: json!({"source": r#"
                            const entries = ALL_TOOLS
                                .filter(entry => entry.toolName.startsWith('catalog_'))
                                .sort((left, right) => left.toolName.localeCompare(right.toolName));
                            const results = [];
                            for (const entry of entries) {
                                const version = entry.inputSchema.properties?.version;
                                const args = version ? {version: version.const} : {};
                                results.push({
                                    name: entry.toolName,
                                    description: entry.description,
                                    schema: entry.inputSchema,
                                    result: await tools[entry.name](args)
                                });
                            }
                            text(results);
                        "#}),
                        })],
                        StopReason::ToolUse,
                    )
                } else {
                    (
                        vec![ResponseItem::Text("done".into())],
                        StopReason::Completed,
                    )
                };
                Ok(ModelResponse {
                    output,
                    usage: None,
                    billing: None,
                    stop_reason,
                })
            })
        }
    }

    let dynamic_schema = json!({"type": "object"});
    let mcp_schema = |version: &str| {
        json!({
            "type": "object",
            "properties": {"version": {"type": "string", "const": version}},
            "required": ["version"]
        })
    };
    let (finished, cleanup) = std::sync::mpsc::channel();
    let catalog = |generation, mcp: Option<(&str, &'static str)>, dynamic, result| {
        let policy: Arc<dyn ActionPolicyService> = Arc::new(CatalogPolicy);
        let mut ports = vec![
            // Code Mode control requests use the built-in policy; nested calls retain
            // their MCP or dynamic source policy through the real composition path.
            ToolSource::local(Arc::new(ash_core::NoTools), Arc::clone(&policy)).unwrap(),
            ToolSource::from_service(
                super::ToolSourceKind::Dynamic,
                ToolExposure::Direct,
                Arc::new(
                    FakeTools::new(dynamic, ActionSource::DynamicTool, result).recording(&finished),
                ),
                Arc::clone(&policy),
            )
            .unwrap(),
        ];
        if let Some((version, result)) = mcp {
            let mut tools = FakeTools::new("catalog_status", ActionSource::McpServer, result);
            tools.definitions[0].parameters = mcp_schema(version);
            tools.definitions[0].description = format!("MCP status {version}");
            ports.push(ToolSource::mcp(Arc::new(tools), policy).unwrap());
        }
        compose_test_tools_at_generation(ports, ash_tools::ToolRegistryGeneration::new(generation))
            .unwrap()
    };
    let ports = ReloadableTools::new(catalog(
        1,
        Some(("v1", "mcp-v1")),
        "catalog_removed",
        "dynamic-removed",
    ));
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let thread_id = ThreadId::new("catalog-thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: AgentId::new("catalog-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("catalog-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "third-party catalog changes".into(),
        })
        .await
        .unwrap();
    let model = Arc::new(CatalogModel {
        requests: Mutex::new(Vec::new()),
    });
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        ports.tools(),
        ports.policy(),
    );
    let expected = [
        json!([
            {"name": "catalog_removed", "description":"catalog_removed\nCode mode: await tools.catalog_removed(<arguments>)", "schema": dynamic_schema, "result": "dynamic-removed"},
            {"name": "catalog_status", "description":"MCP status v1\n\nMODEL STATUS GUIDANCE\nCode mode: await tools.catalog_status(<arguments>)", "schema": mcp_schema("v1"), "result": "mcp-v1"}
        ]),
        json!([
            {"name": "catalog_added", "description":"catalog_added\nCode mode: await tools.catalog_added(<arguments>)", "schema": dynamic_schema, "result": "dynamic-added"},
            {"name": "catalog_status", "description":"MCP status v2\n\nMODEL STATUS GUIDANCE\nCode mode: await tools.catalog_status(<arguments>)", "schema": mcp_schema("v2"), "result": "mcp-v2"}
        ]),
        json!([
            {"name": "catalog_added", "description":"catalog_added\nCode mode: await tools.catalog_added(<arguments>)", "schema": dynamic_schema, "result": "dynamic-added"}
        ]),
    ];
    let replacements = [
        None,
        Some(catalog(
            2,
            Some(("v2", "mcp-v2")),
            "catalog_added",
            "dynamic-added",
        )),
        Some(catalog(3, None, "catalog_added", "dynamic-added")),
    ];
    let guidance_model = ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("test").unwrap(),
        ash_protocol::ModelId::new("catalog").unwrap(),
    );
    let asset = |text: &str| ash_protocol::InstructionText {
        owner: "models-manager".into(),
        id: text.into(),
        revision: ash_protocol::ContentDigest::sha256(text.as_bytes()).to_string(),
        body: text.into(),
    };
    let base = ash_prompts::AGENT_INSTRUCTIONS.freeze();
    let instructions =
        base.clone()
            .with_model_guidance(ash_protocol::ModelInstructionSelection::Specialized {
                model: guidance_model.clone(),
                instructions: base.as_text(),
                digest: ash_protocol::ContentDigest::sha256(base.body().as_bytes()),
                messages: Some(ash_protocol::ModelInstructionMessages {
                    tools: [
                        (
                            ToolName::new("catalog_status").unwrap(),
                            asset("MODEL STATUS GUIDANCE"),
                        ),
                        (ToolName::new("exec").unwrap(), asset("MODEL EXEC GUIDANCE")),
                    ]
                    .into(),
                    ..Default::default()
                }),
            });
    for (stage, (replacement, expected)) in replacements.into_iter().zip(expected).enumerate() {
        if let Some(replacement) = replacement {
            ports.replace(replacement);
        }
        let turn = threads
            .start_turn(
                &thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    command_id: CommandId::new(format!("catalog-turn-{stage}")).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: Some(guidance_model.clone()),
                    reasoning_effort: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: instructions.clone(),
                    policy_revision: ports.policy().revision(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ToolMode::CodeModeOnly,
                    tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                    activated_skills: Vec::new(),
                    input: vec![ash_protocol::UserInput::Text {
                        text: "discover and call current third-party tools".into(),
                    }],
                },
            )
            .await
            .unwrap();
        executor.start(&thread_id, &turn.turn_id).await.unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        let cancellation = CancellationSource::new().token();
        let snapshot = loop {
            let changed = threads.thread_changed(&thread_id).unwrap();
            let snapshot = threads.read_thread(&thread_id).await.unwrap();
            assert_ne!(
                snapshot.turns[stage].status,
                TurnStatus::Failed,
                "catalog stage {stage}: {:?}",
                snapshot.items
            );
            if snapshot.turns[stage].status == TurnStatus::Completed {
                break snapshot;
            }
            assert!(Instant::now() < deadline, "catalog stage {stage} timed out");
            ash_async_utils::wait_until(changed, deadline, &cancellation)
                .await
                .unwrap();
        };
        // The nested call commits before the real TurnExecutor releases its Turn resources.
        let Finished::Call(scope) = cleanup.recv_timeout(Duration::from_secs(5)).unwrap() else {
            panic!("nested tool call did not finish before its turn");
        };
        assert_eq!(scope.thread_id, thread_id);
        assert_eq!(scope.turn_id, turn.turn_id);
        assert_eq!(
            cleanup.recv_timeout(Duration::from_secs(5)).unwrap(),
            Finished::Turn(thread_id.clone(), turn.turn_id.clone())
        );
        let cell_id = ToolCallId::new(format!("catalog-cell-{}", stage * 2)).unwrap();
        let result = snapshot.items.iter().find_map(|item| match item {
            ThreadItem::ToolResult {
                tool_call_id,
                text,
                is_error: false,
                ..
            } if tool_call_id == &cell_id => Some(text),
            _ => None,
        });
        let result =
            result.unwrap_or_else(|| panic!("catalog stage {stage}: {:?}", snapshot.items));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(result).unwrap(),
            expected
        );
    }

    let requests = model.requests.lock().unwrap();
    assert!(
        requests[0]
            .tools
            .iter()
            .find(|tool| tool.name.as_str() == "exec")
            .unwrap()
            .description
            .ends_with("\n\nMODEL EXEC GUIDANCE")
    );
    assert!(requests.iter().all(|request| {
        !request
            .tools
            .iter()
            .any(|tool| tool.description.contains("MODEL STATUS GUIDANCE"))
    }));
    assert_eq!(requests.len(), 6);
    assert_eq!(
        requests[0]
            .tools
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        vec!["exec", "wait"]
    );
    let initial_tools = serde_json::to_value(&requests[0].tools).unwrap();
    for request in requests.iter().skip(1) {
        // Compare complete definitions so a schema or description leak cannot hide
        // behind an unchanged pair of control-tool names.
        assert_eq!(serde_json::to_value(&request.tools).unwrap(), initial_tools);
    }
}

#[test]
fn large_mcp_catalog_preserves_selectable_members_and_rejects_ambiguous_names() {
    let mcp = || {
        ToolSource::mcp(
            Arc::new(FakeTools::catalog(
                "external",
                16,
                ActionSource::McpServer,
                "server",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap()
    };
    let combined = compose_test_tools(vec![mcp()]).unwrap().unwrap();
    assert_eq!(combined.catalog.len(), 19);
    for index in 0..16 {
        let name = format!("external_{index}");
        let entry = combined
            .catalog
            .iter()
            .find(|tool| tool.name == name)
            .unwrap();
        assert_eq!(entry.source, ToolSourceDto::Mcp);
        assert_eq!(
            entry.exposure,
            ash_app_server_protocol::protocol::agent::ToolExposureDto::Deferred
        );
    }
    assert!(
        compose_test_tools(vec![
            mcp(),
            ToolSource::local(
                Arc::new(FakeTools::new(
                    "external_7",
                    ActionSource::BuiltInTool,
                    "local"
                )),
                Arc::new(AskPolicy)
            )
            .unwrap()
        ])
        .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_hooks_route_to_the_local_policy_revision_and_other_user_actions_are_rejected() {
    let combined = compose_test_tools(vec![
        ToolSource::local(
            Arc::new(FakeTools::new(
                "local_tool",
                ActionSource::BuiltInTool,
                "local",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    let provenance = ActionProvenance::new(ActionSource::User, "user:hook:symphony-before-run");
    assert_eq!(combined.policy.revision_for(&provenance), "test-policy-v1");
    let review = fake_review(ActionSource::User, "user:hook:symphony-before-run").unwrap();
    assert!(matches!(
        combined
            .policy
            .decide_async(
                None,
                &review,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    let unknown = fake_review(ActionSource::User, "unknown-user-action").unwrap();
    assert!(
        combined
            .policy
            .decide_async(
                None,
                &unknown,
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .is_err()
    );
}

#[test]
fn capability_scope_combines_named_sets_and_exact_tools_without_category_grants() {
    let mut reader = FakeTools::new("read_document", ActionSource::BuiltInTool, "reader");
    reader.category = Some(ash_protocol::ToolCategory::Read);
    reader.tool_set = Some("core.files");
    let mut unrelated = FakeTools::new("third_party_read", ActionSource::DynamicTool, "unrelated");
    unrelated.category = Some(ash_protocol::ToolCategory::Read);
    let combined = compose_test_tools(vec![
        ToolSource::local(Arc::new(reader), Arc::new(AskPolicy)).unwrap(),
        ToolSource::from_service(
            super::ToolSourceKind::Dynamic,
            ToolExposure::Direct,
            Arc::new(unrelated),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    let scope = ash_protocol::ToolScope {
        sets: vec!["core.files".into()],
        categories: vec![ash_protocol::ToolCategory::Read],
        ..Default::default()
    };
    let names = combined.tools.resolve_tool_scope(&scope).unwrap();
    assert!(names.iter().any(|name| name.as_str() == "read_document"));
    assert!(names.iter().all(|name| name.as_str() != "third_party_read"));
    let category_only = ash_protocol::ToolScope {
        categories: vec![ash_protocol::ToolCategory::Read],
        ..Default::default()
    };
    assert!(
        combined
            .tools
            .resolve_tool_scope(&category_only)
            .unwrap()
            .is_empty()
    );
    assert!(
        combined
            .tools
            .resolve_tool_scope(&ash_protocol::ToolScope::default())
            .unwrap()
            .is_empty()
    );
    let unknown = ash_protocol::ToolScope {
        sets: vec!["missing".into()],
        ..Default::default()
    };
    assert!(combined.tools.resolve_tool_scope(&unknown).is_err());
    for id in ["cowork", "design"] {
        assert!(
            combined
                .tools
                .resolve_tool_scope(&ash_protocol::ToolScope {
                    profile: Some(id.into()),
                    ..Default::default()
                })
                .is_err()
        );
    }
    let code = combined
        .tools
        .resolve_tool_scope(&ash_protocol::ToolScope {
            profile: Some("code".into()),
            tools: vec![ToolName::new("third_party_read").unwrap()],
            ..Default::default()
        })
        .unwrap();
    assert!(!code.iter().any(|name| name.as_str() == "third_party_read"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_picker_and_admission_share_host_authorized_membership() {
    use ash_protocol::ArtifactIntent;
    use ash_protocol::ArtifactKind;
    use ash_protocol::ArtifactOrigin;
    let mut native = FakeTools::new("create_artifact", ActionSource::BuiltInTool, "app");
    for name in [
        "edit_bound_document",
        "read_bound_artifact",
        "search_artifact_assets",
        "list_design_systems",
        "draft_design_system",
        "edit_bound_canvas",
        "edit_bound_sheet",
        "read_bound_data",
        "edit_bound_data",
    ] {
        let mut definition = native.definitions[0].clone();
        definition.name = ToolName::new(name).unwrap();
        native.definitions.push(definition);
    }
    let mut generation = compose_test_tools(vec![
        ToolSource::application(Arc::new(native), Arc::new(AskPolicy)).unwrap(),
        ToolSource::local(
            Arc::new(FakeTools::new(
                "read_file",
                ActionSource::BuiltInTool,
                "local",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
        ToolSource::mcp(
            Arc::new(FakeTools::catalog(
                "reader",
                3,
                ActionSource::McpServer,
                "user:mcp:test",
            )),
            Arc::new(AskPolicy),
        )
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    for tool in &mut generation.catalog {
        if tool.source == ToolSourceDto::Mcp {
            tool.category = Some(ash_protocol::ToolCategory::Read);
            if tool.name != "reader_1" {
                tool.authority = ToolAuthorityDto::DirectoryRead;
            }
            if tool.name == "reader_2" {
                tool.exposure = ash_app_server_protocol::protocol::agent::ToolExposureDto::Deferred;
            }
        }
    }
    let runtime = ReloadableTools::new(Some(generation));
    let host = ash_app_server_protocol::protocol::app_tools::AppToolsCapability {
        agents: true,
        cloud_tests: None,
        desktop: true,
        version: 1,
    };
    let server = crate::tests::server().await;
    let check = |intent: Option<ArtifactIntent>, expected: &[&str]| {
        let scope = super::ArtifactScope {
            intent: intent.as_ref(),
            ..Default::default()
        };
        let (tools, _) = runtime.capability_catalog(&Default::default(), Some(scope));
        let mut names = tools.into_iter().map(|tool| tool.name).collect::<Vec<_>>();
        names.sort();
        assert_eq!(names, expected);
        let mut profile = core_api::AgentRuntime::tool_profile(&server.agent_runtime()).unwrap();
        let admission = runtime.restrict_turn_tools(
            &mut profile,
            &Default::default(),
            Some(&host),
            scope,
            || runtime.tools().agent_tool_catalog(),
        );
        if expected.is_empty() {
            assert!(admission.is_err());
            return;
        }
        admission.unwrap();
        let mut admitted = profile
            .allowed_tools
            .unwrap()
            .into_iter()
            .map(|name| name.to_string())
            .collect::<Vec<_>>();
        admitted.sort();
        assert_eq!(admitted, names);
    };
    check(None, &["read_file", "reader_0", "reader_1", "reader_2"]);
    check(
        Some(ArtifactIntent::Create {
            design_system_grant: None,
            asset_grant: None,
            kind: ArtifactKind::Docs,
        }),
        &[
            "create_artifact",
            "edit_bound_document",
            "read_bound_artifact",
            "read_file",
            "reader_0",
        ],
    );
    for (kind, edit, read) in [
        (
            ArtifactKind::Docs,
            "edit_bound_document",
            "read_bound_artifact",
        ),
        (
            ArtifactKind::Sheet,
            "edit_bound_sheet",
            "read_bound_artifact",
        ),
        (ArtifactKind::Data, "edit_bound_data", "read_bound_data"),
        (
            ArtifactKind::Slides,
            "edit_bound_canvas",
            "read_bound_artifact",
        ),
        (
            ArtifactKind::Whiteboard,
            "edit_bound_canvas",
            "read_bound_artifact",
        ),
        (
            ArtifactKind::Motion,
            "edit_bound_canvas",
            "read_bound_artifact",
        ),
        (
            ArtifactKind::Design,
            "edit_bound_canvas",
            "read_bound_artifact",
        ),
    ] {
        check(
            Some(ArtifactIntent::Bound {
                asset_grant: None,
                kind,
                binding_id: "tab-a".into(),
                origin: ArtifactOrigin::Code,
            }),
            &[edit, read],
        );
        let mut expected = vec![
            edit,
            read,
            "read_file",
            "reader_0",
            "search_artifact_assets",
        ];
        if matches!(kind, ArtifactKind::Design | ArtifactKind::Slides) {
            expected.push("list_design_systems");
        }
        if kind == ArtifactKind::Design {
            expected.push("draft_design_system");
        }
        expected.sort_unstable();
        check(
            Some(ArtifactIntent::Bound {
                asset_grant: Some("ac844ba1-afd4-4178-b8bc-06b64ed47758".into()),
                kind,
                binding_id: "tab-b".into(),
                origin: ArtifactOrigin::Chat,
            }),
            &expected,
        );
    }
    check(
        Some(ArtifactIntent::Bound {
            asset_grant: None,
            kind: ArtifactKind::Design,
            binding_id: "tab-b".into(),
            origin: ArtifactOrigin::Chat,
        }),
        &[
            "draft_design_system",
            "edit_bound_canvas",
            "list_design_systems",
            "read_bound_artifact",
            "read_file",
            "reader_0",
        ],
    );
    check(
        Some(ArtifactIntent::External {
            binding_id: "gone".into(),
        }),
        &[],
    );
}
