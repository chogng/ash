use super::*;
use action_policy::ActionClassifier;
use action_policy::ActionReviewRequest;
use action_policy::ExecutionDecision;
use action_policy::ResolvedAction;
use action_policy::SandboxCompatibility;
use async_utils::CancellationSource;
use core_api::ActionPolicyService;
use core_api::CoreError;
use guardian_reviewer::AutoReviewError;
use guardian_reviewer::LlmActionClassifier;
use model_provider::ModelProviderError;
use model_provider_info::ApiProfile;
use model_provider_info::EndpointPolicy;
use model_provider_info::Model;
use model_provider_info::ModelCatalogPolicy;
use model_provider_info::ModelId;
use model_provider_info::ModelProviderConfig;
use model_provider_info::ProviderAdapter;
use model_provider_info::ProviderDefinition;
use model_provider_info::ProviderId;
use protocol::ActionDigest;
use protocol::ActionKind;
use protocol::ActionPolicyRevision;
use protocol::ActionProvenance;
use protocol::ActionSource;
use protocol::ApprovalMode;
use protocol::Capability;
use protocol::CapabilityKind;
use protocol::CapabilitySet;
use protocol::ContentPart;
use protocol::InputItem;
use protocol::ModelResponse;
use protocol::ProcessInvocationKind;
use protocol::ReviewContext;
use protocol::StopReason;
use std::collections::BTreeMap;
use std::sync::Mutex;

struct RecordingProvider {
    selected: Arc<Mutex<Vec<ModelRef>>>,
    requests: Arc<Mutex<Vec<ModelRequest>>>,
}

#[async_trait::async_trait]
impl ModelProvider for RecordingProvider {
    async fn runtime(
        &self,
        request: ModelRuntimeRequest,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError> {
        self.selected.lock().unwrap().push(request.model);
        Ok(Arc::new(RecordingInvoker {
            requests: self.requests.clone(),
        }))
    }
}

struct RecordingInvoker {
    requests: Arc<Mutex<Vec<ModelRequest>>>,
}

impl ModelInvoker for RecordingInvoker {
    fn output_transport(&self) -> protocol::ModelOutputTransport {
        protocol::ModelOutputTransport::Unary
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        _: &'a async_utils::CancellationToken,
        _: Option<&'a mut dyn model_provider::ModelEventSink>,
    ) -> model_provider::ModelFuture<'a> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(request.clone());
            Ok(ModelResponse {
                output: vec![ResponseItem::Message(protocol::AssistantMessage {
                    id: "assessment".into(),
                    text: r#"{"recommendation":"deny","reason":"unsafe"}"#.into(),
                    phase: Some(protocol::MessagePhase::FinalAnswer),
                    citations: None,
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct StaticResponseInvoker(String);

struct StaticFailureInvoker(ModelProviderError);

impl ModelInvoker for StaticFailureInvoker {
    fn output_transport(&self) -> protocol::ModelOutputTransport {
        protocol::ModelOutputTransport::Unary
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn model_provider::ModelEventSink>,
    ) -> model_provider::ModelFuture<'a> {
        Box::pin(async move { Err(self.0.clone()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_adapter_preserves_rate_limit_deadlines_without_retrying_authentication_failures() {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    for retry_at in [None, Some(deadline)] {
        let reviewer = ProviderReviewModel {
            metrics: diagnostics::Metrics::default(),
            model: model_ref("test", "review-model"),
            reasoning: None,
            invoker: Arc::new(StaticFailureInvoker(ModelProviderError::Api(
                model_provider::ApiError::RateLimited { retry_at },
            ))),
        };
        assert_eq!(
            LlmActionClassifier::new(reviewer)
                .classify_async(&review_request(), &CancellationSource::new().token())
                .await
                .unwrap_err(),
            AutoReviewError::RateLimited { retry_at },
        );
    }
    let reviewer = ProviderReviewModel {
        metrics: diagnostics::Metrics::default(),
        model: model_ref("test", "review-model"),
        reasoning: None,
        invoker: Arc::new(StaticFailureInvoker(ModelProviderError::AuthFailed(
            "expired".into(),
        ))),
    };
    assert!(matches!(
        LlmActionClassifier::new(reviewer)
            .classify_async(&review_request(), &CancellationSource::new().token())
            .await,
        Err(AutoReviewError::Model(_))
    ));
}

impl ModelInvoker for StaticResponseInvoker {
    fn output_transport(&self) -> protocol::ModelOutputTransport {
        protocol::ModelOutputTransport::Unary
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ModelRequest,
        _: &'a async_utils::CancellationToken,
        _: Option<&'a mut dyn model_provider::ModelEventSink>,
    ) -> model_provider::ModelFuture<'a> {
        Box::pin(async move {
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(self.0.clone())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

fn provider_id(value: &str) -> ProviderId {
    ProviderId::new(value).unwrap()
}

fn model_ref(provider: &str, model: &str) -> ModelRef {
    ModelRef::new(provider_id(provider), ModelId::new(model).unwrap())
}

fn registry() -> ProviderConfigRegistry {
    ProviderConfigRegistry::from_definitions([ProviderDefinition::new(
        provider_id("test"),
        "Test",
        ProviderAdapter::OpenAiCompatible,
        ApiProfile::OpenAiChatCompletions,
        EndpointPolicy::ProviderDefault {
            base_url: "https://example.test/v1".into(),
        },
        ModelCatalogPolicy::ListedOnly,
    )
    .with_default_model(Model::new(
        ModelId::new("review-model").unwrap(),
        "Reviewer",
    ))])
    .unwrap()
}

fn review_request() -> ActionReviewRequest {
    ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"curl api.example.com"),
            ActionKind::LocalProcess(ProcessInvocationKind::Direct),
            "call the configured API",
            CapabilitySet::new([Capability::new(CapabilityKind::Network, "api.example.com")]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
        SandboxCompatibility::Unsupported {
            reason: "network is unavailable".into(),
        },
        ActionPolicyRevision::new("policy-1"),
    )
    .with_context(ReviewContext::new(
        "call the configured API for this task",
        [],
    ))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_review_resolves_provider_default_and_uses_a_review_only_request() {
    let selected = Arc::new(Mutex::new(Vec::new()));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let resolver = ReviewModelResolver::new(
        registry(),
        Arc::new(RecordingProvider {
            selected: selected.clone(),
            requests: requests.clone(),
        }),
    );
    let config = ResolvedConfig {
        model: Some(model_ref("test", "agent-model")),
        model_reasoning_effort: Some(protocol::ReasoningEffort::High),
        providers: BTreeMap::from([(
            provider_id("test"),
            ModelProviderConfig::new(provider_id("test")),
        )]),
        ..ResolvedConfig::default()
    };

    let reviewer = resolver.resolve(&config).await.unwrap();
    assert_eq!(reviewer.model(), &model_ref("test", "review-model"));
    let classifier = LlmActionClassifier::new(reviewer);
    classifier
        .classify_async(&review_request(), &CancellationSource::new().token())
        .await
        .unwrap();

    assert_eq!(
        selected.lock().unwrap().as_slice(),
        &[model_ref("test", "review-model")]
    );
    let recorded = requests.lock().unwrap();
    let request = recorded.first().unwrap();
    assert!(request.tools.is_empty());
    assert_eq!(request.tool_choice, ToolChoice::None);
    assert!(!request.parallel_tool_calls);
    assert_eq!(request.reasoning, None);
    let instructions = request.instructions.as_deref().unwrap();
    assert!(instructions.contains("security review classifier"));
    assert!(instructions.contains("response schema"));
    let InputItem::Message(message) = &request.input[0] else {
        panic!("review input must be a user message");
    };
    let ContentPart::Text(input) = &message.content[0] else {
        panic!("review input must be text");
    };
    assert!(input.contains("\"policy_revision\":\"policy-1\""));
    assert!(input.contains("\"user_intent\":\"call the configured API for this task\""));
    drop(recorded);
    let explicit = ResolvedConfig {
        approval_review_model: config::ApprovalReviewModelSelection::Explicit {
            model: model_ref("test", "review-model"),
            connection: None,
            reasoning_effort: Some(protocol::ReasoningEffort::Low),
        },
        ..config
    };
    LlmActionClassifier::new(resolver.resolve(&explicit).await.unwrap())
        .classify_async(&review_request(), &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(
        requests.lock().unwrap().last().unwrap().reasoning,
        Some(protocol::ReasoningConfig {
            effort: protocol::ReasoningEffort::Low,
            summary: false
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_adapter_enforces_the_classifier_response_budget_while_collecting_text() {
    let reviewer = ProviderReviewModel {
        metrics: diagnostics::Metrics::default(),
        model: model_ref("test", "review-model"),
        reasoning: None,
        invoker: Arc::new(StaticResponseInvoker("x".repeat(20 * 1024))),
    };
    let classifier = LlmActionClassifier::new(reviewer);

    assert!(matches!(
        classifier
            .classify_async(&review_request(), &CancellationSource::new().token())
            .await,
        Err(AutoReviewError::ResponseTooLarge { .. })
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_review_rejects_a_model_outside_a_listed_catalog() {
    let resolver = ReviewModelResolver::new(
        registry(),
        Arc::new(RecordingProvider {
            selected: Arc::new(Mutex::new(Vec::new())),
            requests: Arc::new(Mutex::new(Vec::new())),
        }),
    );
    let config = ResolvedConfig {
        approval_review_model: config::ApprovalReviewModelSelection::Explicit {
            model: model_ref("test", "missing"),
            connection: None,
            reasoning_effort: None,
        },
        providers: BTreeMap::from([(
            provider_id("test"),
            ModelProviderConfig::new(provider_id("test")),
        )]),
        ..ResolvedConfig::default()
    };

    assert_eq!(
        resolver.resolve(&config).await.err().unwrap().to_string(),
        "model 'missing' is not registered for provider 'test'"
    );
}

struct AskPolicy;

impl ActionPolicyService for AskPolicy {
    fn revision(&self) -> String {
        "base-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::AskUser(
                action_policy::ApprovalRequest::new(
                    request.action().digest().clone(),
                    request.action().required_capabilities().clone(),
                    "needs approval",
                ),
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approval_mode_policy_runs_the_reviewer_only_for_auto_review() {
    let review_model = ProviderReviewModel {
        metrics: diagnostics::Metrics::default(),
        reasoning: None,
        model: model_ref("test", "review-model"),
        invoker: Arc::new(StaticResponseInvoker(
            r#"{"recommendation":"deny","reason":"unsafe"}"#.into(),
        )),
    };
    let policy =
        ash_core::TurnActionPolicy::new(Arc::new(AskPolicy), crate::reviewer(review_model));
    let revision = policy.revision();
    let request = review_request();

    assert!(matches!(
        ash_core::decide_turn_action(
            &policy,
            &revision,
            ApprovalMode::Manual,
            &request,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    assert!(matches!(
        ash_core::decide_turn_action(
            &policy,
            &revision,
            ApprovalMode::Auto,
            &request,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap(),
        ExecutionDecision::Block(_)
    ));
    assert!(matches!(
        ash_core::decide_turn_action(
            &policy,
            &revision,
            ApprovalMode::BypassPermissions,
            &request,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap(),
        ExecutionDecision::RunWithPermissionBypass(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_control_grants_only_the_isolated_runtime_capability() {
    let policy = ash_core::TurnActionPolicy::new(
        Arc::new(AskPolicy),
        extension_api::ApprovalReviewer::Unavailable,
    );
    let request = |revision: String, capability: Capability| {
        ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(b"code-mode-test"),
                ActionKind::SystemOperation,
                "Code Mode",
                CapabilitySet::new([capability]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, "code-mode"),
            SandboxCompatibility::NotApplicable {
                reason: "isolated runtime".into(),
            },
            ActionPolicyRevision::new(revision),
        )
    };
    let cancellation = CancellationSource::new();
    let control = request(
        policy.revision(),
        Capability::new(CapabilityKind::SystemConfiguration, "code-mode"),
    );
    assert!(matches!(
        policy
            .decide_async(None, &control, &cancellation.token())
            .await,
        Ok(ExecutionDecision::RunUnsandboxed { .. })
    ));
    let write = request(
        policy.revision(),
        Capability::new(CapabilityKind::FileWrite, "/tmp"),
    );
    assert!(matches!(
        policy
            .decide_async(None, &write, &cancellation.token())
            .await,
        Err(CoreError::Policy(_))
    ));
    let stale = request(
        "old-policy".into(),
        Capability::new(CapabilityKind::SystemConfiguration, "code-mode"),
    );
    assert!(matches!(
        policy
            .decide_async(None, &stale, &cancellation.token())
            .await,
        Err(CoreError::Policy(_))
    ));
    cancellation.cancel();
    assert!(matches!(
        policy
            .decide_async(None, &control, &cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
}

struct UsageInvoker(protocol::ModelOutputTransport);
impl ModelInvoker for UsageInvoker {
    fn output_transport(&self) -> protocol::ModelOutputTransport {
        self.0
    }
    fn execute_async<'a>(
        &'a self,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        mut sink: Option<&'a mut dyn model_provider::ModelEventSink>,
    ) -> model_provider::ModelFuture<'a> {
        Box::pin(async move {
            if let Some(sink) = sink.as_deref_mut() {
                sink.emit(protocol::ModelStreamEvent::TextDelta(String::new()))?;
            }
            if let Some(sink) = sink.as_deref_mut() {
                sink.emit(protocol::ModelStreamEvent::ReasoningDelta(
                    "private reasoning".into(),
                ))?;
            }
            if let Some(sink) = sink.as_deref_mut() {
                sink.emit(protocol::ModelStreamEvent::TextDelta(
                    "private delta".into(),
                ))?;
            }
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(
                    r#"{"recommendation":"deny","reason":"private reason"}"#.into(),
                )],
                usage: Some(protocol::ModelUsage {
                    input_tokens: Some(12),
                    output_tokens: Some(4),
                    cached_input_tokens: Some(5),
                    ..Default::default()
                }),
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn production_review_adapter_exports_reported_usage_and_only_real_stream_ttft() {
    for transport in [
        protocol::ModelOutputTransport::NativeStreaming,
        protocol::ModelOutputTransport::Unary,
    ] {
        let metrics = diagnostics::Metrics::default();
        let model = ProviderReviewModel::new(
            model_ref("test", "review-model"),
            Arc::new(UsageInvoker(transport)),
        )
        .with_metrics(metrics.clone());
        let mut builder = extension_api::ExtensionRegistryBuilder::new();
        crate::install(&mut builder, model);
        let registry = builder.build();
        let path = ash_utils_critical_path::CriticalPath::new(std::time::Instant::now());
        let review = path.start_review();
        registry
            .review_async(
                &review_request(),
                &CancellationSource::new().token(),
                Some(review.execution()),
            )
            .await
            .unwrap();
        drop(review);
        let durations = path.finish(None).unwrap().durations;
        assert!(durations.auto_review_overhead.unwrap() < durations.auto_review);
        let snapshot = metrics.snapshot();
        assert!(snapshot.iter().any(|s| s.name == "ash.guardian.review"
            && s.tags["status"] == "denied"
            && s.count == 1));
        for (kind, count) in [("input", 12), ("output", 4), ("cached_input", 5)] {
            assert!(
                snapshot
                    .iter()
                    .any(|s| s.name == "ash.guardian.review.tokens"
                        && s.tags["token_type"] == kind
                        && s.count == 1
                        && s.total == count)
            );
        }
        assert_eq!(
            snapshot
                .iter()
                .filter(|s| s.name == "ash.guardian.review.ttft_ms")
                .map(|s| s.count)
                .sum::<u64>(),
            u64::from(transport == protocol::ModelOutputTransport::NativeStreaming)
        );
        assert!(
            !serde_json::to_string(&snapshot)
                .unwrap()
                .contains("private")
        );
    }
}

#[test]
fn native_review_awaits_the_selected_transport_without_entering_the_sync_adapter() {
    struct Native;
    impl ModelInvoker for Native {
        fn output_transport(&self) -> protocol::ModelOutputTransport {
            protocol::ModelOutputTransport::NativeStreaming
        }

        fn execute_async<'a>(
            &'a self,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            sink: Option<&'a mut dyn model_provider::ModelEventSink>,
        ) -> model_provider::ModelFuture<'a> {
            Box::pin(async move {
                assert!(sink.is_some());
                Err(ModelProviderError::AuthFailed("native rejection".into()))
            })
        }
    }
    let model = ProviderReviewModel::new(model_ref("openai", "review"), Arc::new(Native));
    let classifier = LlmActionClassifier::new(model);
    let result = async_utils::block_on(
        classifier.classify_async(&review_request(), &CancellationSource::new().token()),
    );
    assert!(matches!(result, Err(AutoReviewError::Model(_))));
}
