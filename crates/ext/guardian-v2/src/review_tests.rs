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
    sessions: Arc<Mutex<usize>>,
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
            sessions: self.sessions.clone(),
            requests: self.requests.clone(),
        }))
    }
}

struct RecordingInvoker {
    sessions: Arc<Mutex<usize>>,
    requests: Arc<Mutex<Vec<ModelRequest>>>,
}

impl ModelInvoker for RecordingInvoker {
    fn review_session(&self) -> Option<Arc<dyn ModelInvoker>> {
        *self.sessions.lock().unwrap() += 1;
        // This provider does not implement a dedicated transport.
        None
    }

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
async fn only_auto_prepares_a_session_and_an_unsupported_provider_keeps_its_invoker() {
    let sessions = Arc::new(Mutex::new(0));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let resolver = ReviewModelResolver::new(
        registry(),
        Arc::new(RecordingProvider {
            sessions: sessions.clone(),
            selected: Default::default(),
            requests: requests.clone(),
        }),
    );
    let mut config = ResolvedConfig {
        model: Some(model_ref("test", "agent-model")),
        providers: BTreeMap::from([(
            provider_id("test"),
            ModelProviderConfig::new(provider_id("test")),
        )]),
        ..ResolvedConfig::default()
    };
    for mode in [ApprovalMode::Manual, ApprovalMode::BypassPermissions] {
        config.execution.approval_mode = mode;
        resolver.resolve(&config).await.unwrap();
    }
    assert_eq!(*sessions.lock().unwrap(), 0);
    config.execution.approval_mode = ApprovalMode::Auto;
    let reviewer = resolver.resolve(&config).await.unwrap();
    assert_eq!(reviewer.model(), &model_ref("test", "review-model"));
    assert_eq!(*sessions.lock().unwrap(), 1);
    assert!(requests.lock().unwrap().is_empty());
    let classifier = LlmActionClassifier::new(reviewer);
    for _ in 0..2 {
        classifier
            .classify_async(&review_request(), &CancellationSource::new().token())
            .await
            .unwrap();
    }
    assert_eq!(*sessions.lock().unwrap(), 1);
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn subscription_auto_resolves_only_one_full_reviewer_and_defers_its_decision() {
    let selected = Arc::new(Mutex::new(Vec::new()));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let resolver = ReviewModelResolver::new(
        ProviderConfigRegistry::builtin(),
        Arc::new(RecordingProvider {
            sessions: Default::default(),
            selected: selected.clone(),
            requests: requests.clone(),
        }),
    );
    let mut config = ResolvedConfig {
        model: Some(model_ref("openai", "gpt-6-astra")),
        providers: BTreeMap::from([(
            provider_id("openai"),
            ModelProviderConfig::for_connection(
                protocol::ModelConnectionId::new("chatgpt-subscription").unwrap(),
            ),
        )]),
        ..Default::default()
    };
    config.execution.approval_mode = ApprovalMode::Auto;
    let model = resolver.resolve(&config).await.unwrap();
    let policy = ash_core::TurnActionPolicy::new(Arc::new(AskPolicy), crate::reviewer(model));
    let request = review_request();
    let token = CancellationSource::new().token();
    let apply = policy
        .prefetch_approval(&request, &token)
        .unwrap()
        .await
        .unwrap();
    assert_eq!(
        *selected.lock().unwrap(),
        [model_ref("openai", "codex-auto-review")]
    );
    assert_eq!(requests.lock().unwrap().len(), 1);
    assert!(matches!(
        apply(&request).unwrap(),
        ExecutionDecision::Block(_)
    ));
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_review_resolves_provider_default_and_uses_a_review_only_request() {
    let selected = Arc::new(Mutex::new(Vec::new()));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let resolver = ReviewModelResolver::new(
        registry(),
        Arc::new(RecordingProvider {
            sessions: Default::default(),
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
            sessions: Default::default(),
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

#[tokio::test]
async fn concise_guidance_is_limited_to_openai_auto_review_and_keeps_the_schema() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let invoker = Arc::new(RecordingInvoker {
        sessions: Default::default(),
        requests: requests.clone(),
    });
    for (provider, model, expected) in [
        ("openai", "gpt-6-luna", "review-protocol-6"),
        ("test", "codex-auto-review", "review-protocol-6"),
        ("openai", "codex-auto-review", "review-protocol-6-concise"),
    ] {
        let classifier = LlmActionClassifier::new(ProviderReviewModel::new(
            model_ref(provider, model),
            invoker.clone(),
        ));
        let result = classifier
            .classify_async(&review_request(), &CancellationSource::new().token())
            .await
            .unwrap();
        assert_eq!(result.review_protocol_revision(), expected);
    }
    let recorded = requests.lock().unwrap();
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0].instructions, recorded[1].instructions);
    let original = recorded[0].instructions.as_deref().unwrap();
    assert!(!original.contains("Keep the reason concise"));
    let suffix = recorded[2]
        .instructions
        .as_deref()
        .unwrap()
        .strip_prefix(original)
        .unwrap();
    assert!(suffix.contains("Keep the reason concise"));
    assert_eq!(recorded[0].input, recorded[2].input);
}

#[tokio::test]
async fn low_risk_alone_or_a_changed_scope_cannot_authorize_an_action() {
    for response in [
        "low",
        r#"{"outcome":"allow"}"#,
        r#"{"recommendation":"approve","risk":"low","capabilities":[{"kind":"network","scope":"api.example.com"}],"reason":"safe"}"#,
        r#"{"recommendation":"approve","risk":"low","user_authorization":"explicit","capabilities":[{"kind":"network","scope":"other.example.com"}],"reason":"safe"}"#,
    ] {
        let model = ProviderReviewModel::new(
            model_ref("openai", "codex-auto-review"),
            Arc::new(StaticResponseInvoker(response.to_owned())),
        );
        let policy = ash_core::TurnActionPolicy::new(
            Arc::new(AskPolicy),
            reviewer_with_executor(model, tokio::runtime::Handle::current()),
        );
        let decision = ash_core::decide_turn_action(
            &policy,
            &policy.revision(),
            ApprovalMode::Auto,
            &review_request(),
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
        assert!(
            matches!(decision, ExecutionDecision::AskUser(_)),
            "{response}"
        );
    }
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
    assert!(
        policy
            .prefetch_approval(&request, &CancellationSource::new().token())
            .is_none()
    );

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
