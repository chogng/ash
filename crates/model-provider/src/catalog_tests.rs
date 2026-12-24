use ash_client::ClientError;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_glm::{GlmOAuth, GlmProvider};
use ash_models_manager::CatalogQuery;
use ash_models_manager::CatalogReadPolicy;
use ash_models_manager::CatalogReadSource;
use ash_models_manager::CatalogSourceErrorKind;
use ash_protocol::CapabilitySupport;
use ash_protocol::ProviderId;
use ash_secrets::{SecretKey, SecretStore, SecretValue};
use model_provider_info::ModelId;
use model_provider_info::ModelProviderConfig;
use model_provider_info::ProviderConfigRegistry;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use crate::ProviderCredentialService;

#[derive(Default)]
struct CapturedDiagnostics(Mutex<Vec<response_debug_context::ResponseDiagnostic>>);

impl response_debug_context::ResponseDiagnosticSink for CapturedDiagnostics {
    fn record_response(&self, diagnostic: response_debug_context::ResponseDiagnostic) {
        self.0.lock().unwrap().push(diagnostic);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_diagnostics_retain_response_evidence_after_error_mapping() {
    struct Rejected;
    impl OperationClient for Rejected {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Ok(ClientResponse::new(
                    401,
                    vec![
                        ash_http_client::HttpHeader::new("x-oai-request-id", "catalog-rejected"),
                        ash_http_client::HttpHeader::new("set-cookie", "secret-cookie"),
                    ],
                    b"secret-body".to_vec(),
                ))
            })
        }
    }
    let diagnostics = Arc::new(CapturedDiagnostics::default());
    let runtime = crate::ModelProviderRuntime::builtin_with_client(Arc::new(Rejected))
        .with_response_diagnostics(diagnostics.clone());
    let binding = runtime
        .catalog_binding(&ModelProviderConfig::new(
            ProviderId::new("openai").unwrap(),
        ))
        .await
        .unwrap()
        .unwrap();
    let result = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(
            runtime
                .models_manager()
                .refresh(binding.scope().clone(), binding.source()),
        );
    assert!(matches!(
        result,
        Err(ash_models_manager::ModelsManagerError::Source { .. })
    ));
    let records = diagnostics.0.lock().unwrap();
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert_eq!(
        record.operation,
        response_debug_context::ResponseOperation::ModelCatalog
    );
    assert_eq!(
        record.outcome,
        response_debug_context::DiagnosticOutcome::Failed
    );
    assert_eq!(
        record
            .first_unauthorized
            .as_ref()
            .unwrap()
            .response
            .request_id
            .as_deref(),
        Some("catalog-rejected")
    );
    assert!(record.latest.as_ref().unwrap().auth_headers.is_empty());
    assert!(!serde_json::to_string(record).unwrap().contains("secret"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_catalog_operation_retains_its_sanitized_failure() {
    struct Cancelled;
    impl OperationClient for Cancelled {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Err(ClientError::Cancelled("private cancellation detail".into()))
            })
        }
    }
    let diagnostics = Arc::new(CapturedDiagnostics::default());
    let runtime = crate::ModelProviderRuntime::builtin_with_client(Arc::new(Cancelled))
        .with_response_diagnostics(diagnostics.clone());
    let binding = runtime
        .catalog_binding(&ModelProviderConfig::new(
            ProviderId::new("openai").unwrap(),
        ))
        .await
        .unwrap()
        .unwrap();
    let result = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(
            runtime
                .models_manager()
                .refresh(binding.scope().clone(), binding.source()),
        );
    assert!(result.is_err());
    let records = diagnostics.0.lock().unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(
        records[0].outcome,
        response_debug_context::DiagnosticOutcome::Cancelled
    );
    assert_eq!(
        records[0].latest.as_ref().unwrap().outcome,
        response_debug_context::RequestOutcome::Cancelled
    );
    assert!(
        !serde_json::to_string(&records[0])
            .unwrap()
            .contains("private")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dropping_catalog_future_records_abandonment_once() {
    use std::future::Future;
    struct Pending;
    impl OperationClient for Pending {
        fn execute_async<'a>(
            &'a self,
            _: &'a ClientRequest,
            _: &'a ash_async_utils::CancellationToken,
            _: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(std::future::pending())
        }
    }
    let diagnostics = Arc::new(CapturedDiagnostics::default());
    let provider = crate::ModelProviderRuntime::builtin_with_client(Arc::new(Pending))
        .with_response_diagnostics(diagnostics.clone());
    let binding = provider
        .catalog_binding(&ModelProviderConfig::new(
            ProviderId::new("openai").unwrap(),
        ))
        .await
        .unwrap()
        .unwrap();
    let manager = provider.models_manager();
    let executor = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let entered = executor.enter();
    let mut future = Box::pin(manager.refresh(binding.scope().clone(), binding.source()));
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(future.as_mut().poll(&mut context).is_pending());
    drop(future);
    drop(entered);
    executor.shutdown_timeout(Duration::from_secs(2));
    let reports = diagnostics.0.lock().unwrap();
    assert_eq!(reports.len(), 1);
    assert_eq!(reports[0].attempts, 1);
    assert_eq!(
        reports[0].outcome,
        response_debug_context::DiagnosticOutcome::Abandoned
    );
}

struct CatalogClient {
    request: Mutex<Option<ClientRequest>>,
}

impl ash_client::OperationClient for CatalogClient {
    fn execute_async<'a>(
        &'a self,
        request: &'a ash_client::ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_client::ClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            *self.request.lock().unwrap() = Some(request.clone());
            let body = if request.url().ends_with("/api/tags") {
                br#"{"models":[{"name":"llama3.1:8b"},{"name":"nomic-embed-text"}]}"#.to_vec()
            } else if request
                .body()
                .windows("nomic-embed-text".len())
                .any(|value| value == b"nomic-embed-text")
            {
                br#"{"capabilities":["embedding"]}"#.to_vec()
            } else {
                br#"{"capabilities":["completion","tools"]}"#.to_vec()
            };
            Ok(ClientResponse::new(200, Vec::new(), body))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ollama_catalog_uses_shared_client_and_adds_installed_models() {
    let client = Arc::new(CatalogClient {
        request: Mutex::new(None),
    });
    let runtime =
        crate::ModelProviderRuntime::with_client(ProviderConfigRegistry::builtin(), client.clone());
    let config = ModelProviderConfig::new(ProviderId::new("ollama").unwrap());
    let binding = runtime.catalog_binding(&config).await.unwrap().unwrap();

    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(runtime.models_manager().read(
            binding.scope().clone(),
            CatalogReadPolicy::RequireFresh,
            CatalogReadSource::dynamic(binding.source()),
        ))
        .unwrap();

    let models = runtime
        .models_manager()
        .list(&[binding.scope().clone()], &CatalogQuery::all())
        .unwrap();
    assert_eq!(
        models
            .iter()
            .map(|entry| entry.model().model.as_str())
            .collect::<Vec<_>>(),
        vec!["llama3.1:8b"]
    );
    assert_eq!(
        client.request.lock().unwrap().as_ref().unwrap().url(),
        "http://localhost:11434/api/show"
    );
    assert_eq!(
        models[0].info().capabilities.tools,
        CapabilitySupport::Supported
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn providers_without_dynamic_discovery_return_no_binding() {
    let runtime = crate::ModelProviderRuntime::builtin_with_client(Arc::new(CatalogClient {
        request: Mutex::new(None),
    }));
    let config = ModelProviderConfig::new(ProviderId::new("google").unwrap());

    assert!(runtime.catalog_binding(&config).await.unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn coding_plans_use_the_shared_catalog_without_a_second_discovery_list() {
    let runtime = crate::ModelProviderRuntime::builtin_with_client(Arc::new(CatalogClient {
        request: Mutex::new(None),
    }));
    for id in ["bigmodel-coding-plan", "zai-coding-plan"] {
        let config =
            ModelProviderConfig::for_connection(ash_protocol::ModelConnectionId::new(id).unwrap());
        assert!(runtime.catalog_binding(&config).await.unwrap().is_none());
        let manager = runtime.models_manager_for_config(&config).unwrap();
        let model = ash_protocol::ModelRef::new(
            config.provider.clone(),
            ash_protocol::ModelId::new("glm-5.3").unwrap(),
        );
        assert!(
            manager
                .resolve_static(&model, &ash_models_manager::ModelRequirements::agent())
                .is_ok()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn api_and_coding_plan_connections_have_separate_credentials() {
    let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
    let client = Arc::new(CatalogClient {
        request: Mutex::new(None),
    });
    let runtime = crate::ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client.clone(),
        secrets.clone(),
    )
    .with_glm_accounts([
        GlmOAuth::with_client(GlmProvider::BigModel, secrets.clone(), client.clone()),
        GlmOAuth::with_client(GlmProvider::Zai, secrets.clone(), client),
    ]);
    let mut config = ModelProviderConfig::for_connection(
        ash_protocol::ModelConnectionId::new("zai-coding-plan").unwrap(),
    );
    config.base_url = Some(model_provider_info::ZAI_CODING_PLAN_BASE_URL.into());
    assert!(
        runtime.catalog_binding(&config).await.unwrap().is_none(),
        "Coding Plans do not invent a discovery source"
    );

    let credentials =
        ProviderCredentialService::new(ProviderConfigRegistry::builtin(), secrets.clone());
    credentials
        .set_api_key(
            &ash_protocol::ModelConnectionId::new(ProviderId::new("zai").unwrap().as_str())
                .unwrap(),
            b"api-key".to_vec(),
        )
        .unwrap();
    assert!(runtime.catalog_binding(&config).await.unwrap().is_none());
    assert!(matches!(
        credentials
            .set_api_key(
                &ash_protocol::ModelConnectionId::new(
                    ProviderId::new("zai-coding-plan").unwrap().as_str(),
                )
                .unwrap(),
                b"plan-key".to_vec(),
            )
            .unwrap_err(),
        crate::ProviderCredentialError::ApiKeyUnsupported
    ));
    secrets
        .store(
            &SecretKey::new("provider/zai/current/oauth").unwrap(),
            &SecretValue::new(
                serde_json::to_vec(&serde_json::json!({
                    "account_id":"account-1", "email":null, "display_name":null,
                    "model_key":"plan-key", "revision":1
                }))
                .unwrap(),
            ),
        )
        .unwrap();
    let binding = runtime.catalog_binding(&config).await.unwrap().unwrap();
    let manager = runtime.models_manager();
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap();
    assert!(
        manager
            .list(&[binding.scope().clone()], &CatalogQuery::all())
            .unwrap()
            .iter()
            .any(|entry| entry.model().model.as_str() == "glm-5.1")
    );
    let config =
        ModelProviderConfig::for_connection(ash_protocol::ModelConnectionId::new("zai").unwrap());
    assert!(
        runtime.catalog_binding(&config).await.unwrap().is_none(),
        "a stored API key with the default endpoint stays in API mode"
    );

    let mut config =
        ModelProviderConfig::for_connection(ash_protocol::ModelConnectionId::new("zai").unwrap());
    config.base_url = Some("https://api.z.ai/api/paas/v4".into());
    assert!(
        runtime.catalog_binding(&config).await.unwrap().is_none(),
        "a stored API key with a custom endpoint stays in API mode"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn openai_catalog_handles_empty_lists_invalid_payloads_and_http_errors() {
    struct Client {
        responses: Mutex<std::collections::VecDeque<ClientResponse>>,
    }
    impl OperationClient for Client {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Ok(self.responses.lock().unwrap().pop_front().unwrap())
            })
        }
    }
    let client = Arc::new(Client {
        responses: Mutex::new(std::collections::VecDeque::from([
            ClientResponse::new(
                200,
                vec![],
                br#"{"data":[{"id":"example-model"}]}"#.to_vec(),
            ),
            ClientResponse::new(200, vec![], br#"{"data":[]}"#.to_vec()),
            ClientResponse::new(200, vec![], br#"{"wrong":[]}"#.to_vec()),
            ClientResponse::new(401, vec![], b"sensitive-response-body".to_vec()),
        ])),
    });
    let runtime = crate::ModelProviderRuntime::builtin_with_client(client);
    let binding = runtime
        .catalog_binding(&ModelProviderConfig::new(
            ProviderId::new("openai").unwrap(),
        ))
        .await
        .unwrap()
        .unwrap();
    let executor = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let manager = runtime.models_manager();
    let first = executor
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap();
    assert_eq!(
        first
            .entries()
            .iter()
            .filter(|entry| entry.availability() == ash_protocol::ModelAvailability::Available)
            .count(),
        1
    );
    let empty = executor
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap();
    assert!(
        empty
            .entries()
            .iter()
            .all(|entry| entry.availability() != ash_protocol::ModelAvailability::Available)
    );
    assert!(
        executor
            .block_on(manager.refresh(binding.scope().clone(), binding.source()))
            .is_err()
    );
    let error = executor
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap_err()
        .to_string();
    assert!(error.contains("401"));
    assert!(!error.contains("sensitive-response-body"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_catalog_fetches_models_with_its_own_key_and_invalidates_scope() {
    use model_provider_info::CustomProviderConfig;
    use model_provider_info::CustomProviderProtocol;
    struct Client {
        requests: Mutex<Vec<ClientRequest>>,
        body: Vec<u8>,
    }
    impl OperationClient for Client {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                self.requests.lock().unwrap().push(request.clone());
                Ok(ClientResponse::new(200, vec![], self.body.clone()))
            })
        }
    }
    let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
    let client = Arc::new(Client {
        requests: Mutex::new(vec![]),
        body: br#"{"data":[{"id":"one"},{"id":"two"},{"id":"one"}]}"#.to_vec(),
    });
    let mut config = ModelProviderConfig::new(ProviderId::new("custom-test").unwrap());
    config.base_url = Some("https://example.test/v1/".into());
    config.custom = Some(CustomProviderConfig {
        model_aliases: Default::default(),
        context_window: 272_000,
        order: 0,
        // Keep this discovery fixture independent of inherited built-in model rows.
        model: Some(ModelId::new("catalog-test-model").unwrap()),
        name: "Example".into(),
        protocol: CustomProviderProtocol::Responses,
    });
    let registry = ProviderConfigRegistry::builtin()
        .with_configs([&config])
        .unwrap();
    let credentials = ProviderCredentialService::new(registry.clone(), secrets.clone());
    credentials
        .set_api_key(
            &ash_protocol::ModelConnectionId::new(config.provider.as_str()).unwrap(),
            b"custom-key".to_vec(),
        )
        .unwrap();
    let runtime = crate::ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client.clone(),
        secrets,
    );
    let binding = runtime.catalog_binding(&config).await.unwrap().unwrap();
    assert!(client.requests.lock().unwrap().is_empty());
    let manager = runtime.models_manager().with_registry(registry);
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap();
    let entries = manager
        .list(&[binding.scope().clone()], &CatalogQuery::all())
        .unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.model().model.as_str())
            .collect::<Vec<_>>(),
        vec!["one", "two"]
    );
    let requests = client.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].url(), "https://example.test/v1/models");
    assert_eq!(requests[0].method(), ash_http_client::HttpMethod::Get);
    assert_eq!(
        requests[0].headers(),
        &[ash_http_client::HttpHeader::new(
            "Authorization",
            "Bearer custom-key"
        )]
    );
    drop(requests);
    credentials
        .set_api_key(
            &ash_protocol::ModelConnectionId::new(config.provider.as_str()).unwrap(),
            b"rotated-key".to_vec(),
        )
        .unwrap();
    let changed_key = runtime.catalog_binding(&config).await.unwrap().unwrap();
    assert_ne!(binding.scope(), changed_key.scope());
    config.custom.as_mut().unwrap().model_aliases.insert(
        ModelId::new("local-id").unwrap(),
        ModelId::new("wire-id").unwrap(),
    );
    assert_eq!(
        changed_key.scope(),
        runtime
            .catalog_binding(&config)
            .await
            .unwrap()
            .unwrap()
            .scope()
    );
    config.custom.as_mut().unwrap().protocol = CustomProviderProtocol::ChatCompletions;
    let changed_protocol = runtime.catalog_binding(&config).await.unwrap().unwrap();
    assert_ne!(changed_key.scope(), changed_protocol.scope());
    config.base_url = Some("https://other.test/v1".into());
    assert_ne!(
        changed_protocol.scope(),
        runtime
            .catalog_binding(&config)
            .await
            .unwrap()
            .unwrap()
            .scope()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_discovery_classifies_http_failures_without_exposing_response_bodies() {
    struct Client(u16);
    impl OperationClient for Client {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Ok(ClientResponse::new(
                    self.0,
                    vec![],
                    b"secret-response".to_vec(),
                ))
            })
        }
    }
    let executor = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    for (status, expected) in [
        (401, CatalogSourceErrorKind::Authentication),
        (403, CatalogSourceErrorKind::Permission),
        (404, CatalogSourceErrorKind::Unsupported),
        (405, CatalogSourceErrorKind::Unsupported),
        (501, CatalogSourceErrorKind::Unsupported),
        (429, CatalogSourceErrorKind::RateLimited),
        (400, CatalogSourceErrorKind::InvalidRequest),
        (503, CatalogSourceErrorKind::ProviderUnavailable),
    ] {
        for provider in ["openai", "ollama"] {
            let runtime =
                crate::ModelProviderRuntime::builtin_with_client(Arc::new(Client(status)));
            let binding = runtime
                .catalog_binding(&ModelProviderConfig::new(
                    ProviderId::new(provider).unwrap(),
                ))
                .await
                .unwrap()
                .unwrap();
            let error = executor
                .block_on(
                    runtime
                        .models_manager()
                        .refresh(binding.scope().clone(), binding.source()),
                )
                .unwrap_err();
            assert!(!error.to_string().contains("secret-response"));
            let ash_models_manager::ModelsManagerError::Source { error, .. } = error else {
                panic!("expected source error")
            };
            assert_eq!(error.kind(), expected, "{provider}: {status}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_discovery_classifies_client_failures_without_exposing_details() {
    struct Client(ClientError);
    impl OperationClient for Client {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Err(self.0.clone())
            })
        }
    }
    let executor = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    for (error, expected) in [
        (
            ClientError::Transport("secret".into()),
            CatalogSourceErrorKind::Unreachable,
        ),
        (
            ClientError::Cancelled("secret".into()),
            CatalogSourceErrorKind::Cancelled,
        ),
        (
            ClientError::InvalidRequest("secret".into()),
            CatalogSourceErrorKind::InvalidRequest,
        ),
        (
            ClientError::InvalidResponse("secret".into()),
            CatalogSourceErrorKind::InvalidPayload,
        ),
        (
            ClientError::Framing("secret".into()),
            CatalogSourceErrorKind::InvalidPayload,
        ),
    ] {
        let runtime = crate::ModelProviderRuntime::builtin_with_client(Arc::new(Client(error)));
        let binding = runtime
            .catalog_binding(&ModelProviderConfig::new(
                ProviderId::new("openai").unwrap(),
            ))
            .await
            .unwrap()
            .unwrap();
        let error = executor
            .block_on(
                runtime
                    .models_manager()
                    .refresh(binding.scope().clone(), binding.source()),
            )
            .unwrap_err();
        assert!(!error.to_string().contains("secret"));
        let ash_models_manager::ModelsManagerError::Source { error, .. } = error else {
            panic!("expected source error")
        };
        assert_eq!(error.kind(), expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn anthropic_catalog_reads_all_pages_and_retains_the_last_complete_observation() {
    struct Pages {
        calls: std::sync::atomic::AtomicUsize,
    }
    impl OperationClient for Pages {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                assert!(
                    request
                        .headers()
                        .iter()
                        .any(|header| header.name() == "anthropic-version"
                            && header.value() == "2023-06-01")
                );
                let call = self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                match call {
                    0 | 2 => {
                        assert_eq!(request.url(), "https://example.test/v1/models");
                        Ok(ClientResponse::new(200, vec![], br#"{"data":[{"id":"first","display_name":"First model"}],"has_more":true,"last_id":"first"}"#.to_vec()))
                    }
                    1 => {
                        assert_eq!(
                            request.url(),
                            "https://example.test/v1/models?after_id=first"
                        );
                        Ok(ClientResponse::new(
                            200,
                            vec![],
                            br#"{"data":[{"id":"second"}],"has_more":false,"last_id":"second"}"#
                                .to_vec(),
                        ))
                    }
                    3 => Ok(ClientResponse::new(403, vec![], b"private body".to_vec())),
                    _ => panic!("unexpected catalog request"),
                }
            })
        }
    }
    let client = Arc::new(Pages {
        calls: std::sync::atomic::AtomicUsize::new(0),
    });
    let runtime = crate::ModelProviderRuntime::builtin_with_client(client.clone());
    let mut config = ModelProviderConfig::new(ProviderId::new("anthropic").unwrap());
    config.base_url = Some("https://example.test".into());
    let binding = runtime.catalog_binding(&config).await.unwrap().unwrap();
    let manager = runtime.models_manager();
    let executor = tokio::runtime::Runtime::new().unwrap();
    executor
        .block_on(manager.refresh(binding.scope().clone(), binding.source()))
        .unwrap();
    let catalog = manager
        .list_discovered(&[binding.scope().clone()], &CatalogQuery::all())
        .unwrap();
    assert_eq!(
        catalog
            .iter()
            .map(|entry| entry.model().model.as_str())
            .collect::<Vec<_>>(),
        ["first", "second"]
    );
    assert_eq!(
        catalog[0].model_info(&config).unwrap().display_name,
        "First model"
    );
    assert!(
        executor
            .block_on(manager.refresh(binding.scope().clone(), binding.source()))
            .is_err()
    );
    assert_eq!(
        manager
            .list_discovered(&[binding.scope().clone()], &CatalogQuery::all())
            .unwrap()
            .iter()
            .map(|entry| entry.model_info(&config).unwrap())
            .collect::<Vec<_>>(),
        catalog
            .iter()
            .map(|entry| entry.model_info(&config).unwrap())
            .collect::<Vec<_>>()
    );
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn openai_catalog_consumes_and_withdraws_connection_scoped_shutdown_dates() {
    struct Catalog(Mutex<std::collections::VecDeque<serde_json::Value>>);
    impl OperationClient for Catalog {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                let entry = self.0.lock().unwrap().pop_front().unwrap();
                Ok(ClientResponse::new(
                    200,
                    vec![],
                    serde_json::to_vec(&serde_json::json!({"data": [entry]})).unwrap(),
                ))
            })
        }
    }
    let client = Arc::new(Catalog(Mutex::new(std::collections::VecDeque::from([
        serde_json::json!({"id": "example", "shutdown_date": "2027-01-31"}),
        serde_json::json!({"id": "example"}),
        serde_json::json!({"id": "example", "shutdown_date": null}),
        serde_json::json!({"id": "example", "shutdown_date": "2027-02-30"}),
    ]))));
    let runtime = crate::ModelProviderRuntime::builtin_with_client(client);
    let config = ModelProviderConfig::new(ProviderId::new("openai").unwrap());
    let binding = runtime.catalog_binding(&config).await.unwrap().unwrap();
    let manager = runtime.models_manager();
    let executor = tokio::runtime::Runtime::new().unwrap();
    for expected in [Some("2027-01-31"), Some("2027-01-31"), None] {
        executor
            .block_on(manager.refresh(binding.scope().clone(), binding.source()))
            .unwrap();
        let catalog = manager
            .list_discovered(&[binding.scope().clone()], &CatalogQuery::all())
            .unwrap();
        let entry = catalog
            .iter()
            .find(|entry| entry.model().model.as_str() == "example")
            .unwrap();
        assert_eq!(
            entry
                .info()
                .retirement
                .as_ref()
                .and_then(|retirement| retirement.shutdown_date.as_deref()),
            expected
        );
    }
    assert!(
        executor
            .block_on(manager.refresh(binding.scope().clone(), binding.source()))
            .is_err()
    );
}
