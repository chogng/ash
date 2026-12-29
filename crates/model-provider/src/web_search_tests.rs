use super::*;
use ash_web_search::{ModelWebSearch, WebSearchBackend, WebSearchError, WebSearchRequest};
use chrono::Utc;

pub(super) fn query() -> WebSearchRequest {
    serde_json::from_value(json!({"search_query":[{"q":"release notes"}]})).unwrap()
}

async fn direct(
    provider: &str,
    id: &str,
    response: Value,
) -> (Arc<dyn WebSearchBackend>, Arc<CapturingTransport>) {
    let transport = Arc::new(CapturingTransport::new(response));
    let backend = direct_with_transport(provider, id, transport.clone()).await;
    (backend, transport)
}

async fn direct_with_transport(
    provider: &str,
    id: &str,
    transport: Arc<dyn OperationClient>,
) -> Arc<dyn WebSearchBackend> {
    let secrets = Arc::new(MemorySecretStore::default());
    let config = provider_config(provider);
    let key = provider_api_key_secret_key(&config.connection);
    secrets
        .store(&key, &SecretValue::new(b"original".to_vec()))
        .unwrap();
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        transport,
        secrets.clone(),
    );
    let model = runtime
        .build_model(&config, &model_ref(provider, id))
        .await
        .unwrap();
    let ModelWebSearch::Backend(backend) = model.web_search() else {
        panic!("no provider search for {provider}/{id}");
    };
    assert_eq!(
        backend.credential_reference().as_deref(),
        Some(key.as_str())
    );
    secrets
        .store(&key, &SecretValue::new(b"replacement".to_vec()))
        .unwrap();
    backend
}

#[tokio::test]
async fn a_failed_search_does_not_redirect_retry_or_disclose_the_response() {
    struct Rejected(AtomicBool);
    impl OperationClient for Rejected {
        fn execute_async<'a>(
            &'a self,
            request: &'a ClientRequest,
            _: &'a ash_client::CancellationToken,
            _: Option<&'a mut dyn OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                assert!(!self.0.swap(true, Ordering::SeqCst));
                assert!(request.request().rejects_redirects());
                assert_eq!(request.retry_policy(), ash_client::RetryPolicy::never());
                Ok(ClientResponse::new(
                    429,
                    Vec::new(),
                    b"private response".to_vec(),
                ))
            })
        }
    }
    let rejected = Arc::new(Rejected(AtomicBool::new(false)));
    let backend = direct_with_transport("deepseek", "deepseek-flash", rejected.clone()).await;
    let mut request = query();
    request.search_query.push(request.search_query[0].clone());
    let error = backend
        .search(&request, &CancellationSource::new().token())
        .await
        .unwrap_err();
    assert!(rejected.0.load(Ordering::SeqCst));
    assert_eq!(
        error,
        WebSearchError::Unavailable("DeepSeek Web Search returned HTTP 429".into())
    );
}

#[tokio::test]
async fn standalone_routes_use_the_original_model_credential_and_provider_dialect() {
    let url = "https://docs.example/release";
    for (provider, id, host, path, expected, response) in [
        (
            "deepseek",
            "deepseek-flash",
            "api.deepseek.com",
            "/v1/tools/search",
            json!({"type":"text","query":"release notes","count":5,"need_content":false}),
            json!({"results":[{"url":url, "summary":"notes", "snippet":"short"}]}),
        ),
        (
            "kimi",
            "kimi-k3",
            "api.moonshot.ai",
            "/v1/tools/search",
            json!({"text_query":"release notes","limit":5,"timeout_seconds":30}),
            json!({"search_results":[{"url":url, "snippet":"notes"}]}),
        ),
        (
            "zai",
            "glm-5.3",
            "api.z.ai",
            "/api/paas/v4/web_search",
            json!({"search_engine":"search-prime","search_query":"release notes","count":5}),
            json!({"search_result":[{"link":url,"content":"notes"}]}),
        ),
        (
            "bigmodel",
            "glm-5.3",
            "open.bigmodel.cn",
            "/api/paas/v4/web_search",
            json!({"search_engine":"search_std","search_query":"release notes","count":5,"search_intent":false}),
            json!({"search_result":[{"link":url,"content":"notes"}]}),
        ),
    ] {
        let (backend, transport) = direct(provider, id, response).await;
        assert_eq!(backend.network_scopes(), [host]);
        let response = backend
            .search(&query(), &CancellationSource::new().token())
            .await
            .unwrap();
        let (endpoint, headers, body) = transport.request.lock().unwrap().take().unwrap();
        assert_eq!(endpoint, format!("https://{host}{path}"));
        assert_eq!(body, expected);
        assert!(
            headers
                .iter()
                .any(|h| h.name().eq_ignore_ascii_case("authorization")
                    && h.value() == "Bearer original")
        );
        assert_eq!(response.results.len(), 1);
        assert_eq!(response.results[0].url, url);
        assert_eq!(response.results[0].title, "docs.example");
        assert_eq!(response.results[0].snippet, "notes");
    }
}

#[tokio::test]
async fn catalog_models_use_the_verified_search_route_for_their_direct_connection() {
    let transport = Arc::new(CapturingTransport::new(json!({})));
    let secrets = Arc::new(MemorySecretStore::default());
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        transport.clone(),
        secrets.clone(),
    );
    for spec in model_provider_info::STATIC_MODEL_CATALOG.iter() {
        let provider = spec.provider_id.as_str();
        let standalone = matches!(
            provider,
            "bigmodel" | "zai" | "kimi" | "deepseek" | "google"
        );
        if !standalone && spec.hosted_web_search != Some(true) {
            continue;
        }
        let config = provider_config(provider);
        secrets
            .store(
                &provider_api_key_secret_key(&config.connection),
                &SecretValue::new(b"fixture-key".to_vec()),
            )
            .unwrap();
        let model = runtime
            .build_model(&config, &model_ref(&spec.provider_id, &spec.model_id))
            .await
            .unwrap();
        match model.web_search() {
            ModelWebSearch::Backend(backend) if standalone => {
                assert_eq!(backend.requires_display(), provider == "google");
            }
            ModelWebSearch::Hosted if !standalone => {}
            _ => panic!("wrong search route for {provider}/{}", spec.model_id),
        }
    }
    assert!(transport.request.lock().unwrap().is_none());
}

#[tokio::test]
async fn standalone_search_needs_a_credential_bound_to_the_selected_connection() {
    let runtime =
        ModelProviderRuntime::builtin_with_client(Arc::new(CapturingTransport::new(json!({}))));
    for (provider, id) in [
        ("deepseek", "deepseek-flash"),
        ("google", "gemini-3.8-flash"),
    ] {
        let model = runtime
            .build_model(&provider_config(provider), &model_ref(provider, id))
            .await
            .unwrap();
        assert!(matches!(model.web_search(), ModelWebSearch::Unavailable));
    }
}

#[tokio::test]
async fn filters_are_enforced_even_if_an_engine_ignores_them() {
    let today = Utc::now().date_naive();
    let since = today - chrono::Days::new(3);
    let date = format!("{today}T00:00:00+08:00");
    let mut input = query();
    input.search_query[0].domains = vec!["example.org".into()];
    input.search_query[0].recency_days = Some(3);
    let (backend, transport) = direct(
        "deepseek",
        "deepseek-v4-pro",
        json!({"results":[
            {"url":"https://notexample.org","date":date},
            {"url":"https://example.org.evil.test","date":date},
            {"url":"https://example.org/no-date"},
            {"url":"https://example.org/stale","date":"2000-01-01"},
            {"url":"https://ignored@example.org","date":date},
            {"url":"file://example.org/path","date":date},
            {"url":"https://docs.example.org","date":date,"snippet":"é".repeat(850)},
            {"url":"https://docs.example.org/","date":date}
        ]}),
    )
    .await;
    let results = backend
        .search(&input, &CancellationSource::new().token())
        .await
        .unwrap()
        .results;
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].snippet.chars().count(), 768);
    assert_eq!(results[0].published_at.as_deref(), Some(date.as_str()));
    let (_, _, body) = transport.request.lock().unwrap().take().unwrap();
    assert_eq!(
        body["query"],
        format!("release notes site:example.org after:{since}")
    );
    let (backend, transport) = direct(
        "kimi",
        "kimi-k3",
        json!({"search_results":[
            {"url":"https://example.org", "date":date, "chunks":[{"text":"passage"}]}
        ]}),
    )
    .await;
    let results = backend
        .search(&input, &CancellationSource::new().token())
        .await
        .unwrap()
        .results;
    assert_eq!(results[0].snippet, "passage");
    let (url, _, body) = transport.request.lock().unwrap().take().unwrap();
    assert_eq!(url, "https://api.moonshot.ai/v1/tools/search_pro");
    assert_eq!(body["sites"], json!(["example.org"]));
    assert_eq!(
        body["time_window"],
        json!({"start":since.to_string(),"end":today.to_string()})
    );
    let (backend, transport) = direct("zai", "glm-5.3", json!({"search_result":[]})).await;
    assert!(
        backend
            .search(&input, &CancellationSource::new().token())
            .await
            .unwrap()
            .results
            .is_empty()
    );
    let (_, _, body) = transport.request.lock().unwrap().take().unwrap();
    assert_eq!(body["search_domain_filter"], "example.org");
    assert_eq!(body["search_recency_filter"], "oneWeek");
}

#[tokio::test]
async fn rejects_the_entire_invalid_batch_and_cancellation_before_dispatch() {
    let (backend, transport) =
        direct("bigmodel", "glm-5.3", json!({"error":"sensitive text"})).await;
    let mut input = query();
    input.search_query.push(input.search_query[0].clone());
    input.search_query[1].q = "x".repeat(71);
    assert!(matches!(
        backend
            .search(&input, &CancellationSource::new().token())
            .await,
        Err(WebSearchError::InvalidRequest(_))
    ));
    let cancel = CancellationSource::new();
    cancel.cancel();
    assert!(matches!(
        backend.search(&query(), &cancel.token()).await,
        Err(WebSearchError::Unavailable(_))
    ));
    assert!(transport.request.lock().unwrap().is_none());
    let err = backend
        .search(&query(), &CancellationSource::new().token())
        .await
        .unwrap_err();
    assert!(matches!(err, WebSearchError::InvalidResponse(_)));
    assert!(!err.to_string().contains("sensitive text"));
}

#[tokio::test]
async fn kimi_desktop_binds_its_search_service_to_the_current_gateway_model_and_search_key() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.toml");
    let config = r#"[providers.daimon-kimi-code]
type = "kimi"
base_url = "https://agent-gw.kimi.com/coding/v1"
api_key = "chat-key"
[services.moonshot_search]
base_url = "https://agent-gw.kimi.com/coding/v1/search"
api_key = "search-key"
"#;
    std::fs::write(&path, config).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let desktop = Arc::new(KimiDesktop::at(path.clone(), secrets.clone()));
    let transport = Arc::new(CapturingTransport::new(
        json!({"search_results":[{"url":"https://kimi.com","snippet":"source"}]}),
    ));
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        transport.clone(),
        secrets,
    )
    .with_kimi_desktop(desktop.clone());
    let model = runtime
        .build_model(
            &provider_config("kimi-desktop"),
            &model_ref("kimi-desktop", "k3d2-flash"),
        )
        .await
        .unwrap();
    let ModelWebSearch::Backend(backend) = model.web_search() else {
        panic!("missing Kimi Desktop search")
    };
    assert_eq!(backend.network_scopes(), ["agent-gw.kimi.com"]);
    assert_eq!(
        backend.credential_reference().as_deref(),
        Some("provider/kimi-desktop/moonshot_search")
    );
    let cancel = CancellationSource::new();
    let results = backend
        .search(&query(), &cancel.token())
        .await
        .unwrap()
        .results;
    assert_eq!(results[0].snippet, "source");
    let (url, headers, body) = transport.request.lock().unwrap().take().unwrap();
    assert_eq!(url, "https://agent-gw.kimi.com/coding/v1/search");
    assert!(
        headers
            .iter()
            .any(|h| h.name() == "Authorization" && h.value() == "Bearer search-key")
    );
    assert_eq!(
        body,
        json!({"text_query":"release notes","search_mode":"links"})
    );
    for change in [
        "chat-key",
        "search-key",
        "agent-gw.kimi.com/coding/v1/search",
    ] {
        std::fs::write(&path, config.replace(change, "changed")).unwrap();
        assert!(matches!(
            backend.search(&query(), &cancel.token()).await,
            Err(WebSearchError::Unavailable(_))
        ));
    }
    std::fs::write(&path, config).unwrap();
    desktop.set_reuse_enabled(false).await.unwrap();
    assert!(matches!(
        backend.search(&query(), &cancel.token()).await,
        Err(WebSearchError::Unavailable(_))
    ));
    assert!(transport.request.lock().unwrap().is_none());
}

#[tokio::test]
async fn kimi_code_uses_its_own_oauth_and_rejects_account_changes() {
    let transport = Arc::new(CapturingTransport::new(
        json!({"search_results":[{"url":"https://kimi.com","snippet":"ok"}]}),
    ));
    let secrets = Arc::new(MemorySecretStore::default());
    let sign_in = |device: &str| {
        let credentials = json!({"access_token":"coding-token","refresh_token":"refresh","token_type":"Bearer","scope":"coding","expires_at":4102444800u64,"device_id":device,"credential_revision":3});
        secrets
            .store(
                &SecretKey::new("provider/kimi/current/oauth").unwrap(),
                &SecretValue::new(serde_json::to_vec(&credentials).unwrap()),
            )
            .unwrap();
    };
    sign_in("first");
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        transport.clone(),
        secrets.clone(),
    )
    .with_kimi_oauth(KimiOAuth::with_client(secrets.clone(), transport.clone()));
    let model = runtime
        .build_model(
            &provider_config("kimi-subscription"),
            &model_ref("kimi", "kimi-k2.7-code"),
        )
        .await
        .unwrap();
    let ModelWebSearch::Backend(backend) = model.web_search() else {
        panic!("missing Kimi Code search")
    };
    let results = backend
        .search(&query(), &CancellationSource::new().token())
        .await
        .unwrap()
        .results;
    assert_eq!(results[0].snippet, "ok");
    let (url, headers, body) = transport.request.lock().unwrap().take().unwrap();
    assert_eq!(url, "https://api.kimi.com/coding/v1/search");
    assert!(
        headers
            .iter()
            .any(|h| h.name() == "Authorization" && h.value() == "Bearer coding-token")
    );
    assert_eq!(
        body,
        json!({"text_query":"release notes","search_mode":"links"})
    );
    sign_in("second");
    assert!(matches!(
        backend
            .search(&query(), &CancellationSource::new().token())
            .await,
        Err(WebSearchError::Unavailable(_))
    ));
    assert!(transport.request.lock().unwrap().is_none());
}

#[tokio::test]
async fn google_uses_native_grounding_on_the_frozen_model_with_a_display_only_response() {
    use ash_web_search::WebSearchOutput;
    let html = r#"<a href="https://www.google.com/search?q=ash">Ash</a>"#;
    let response = json!({"candidates":[{
        "content":{"parts":[{"text":"private", "thought":true},{"text":"First. "},{"text":"Second."}]},
        "finishReason":"STOP",
        "groundingMetadata":{
            "searchEntryPoint":{"renderedContent":html},
            "groundingChunks":[{"web":{"uri":"https://example.org/read","title":"Example"}}]
        }
    }]});
    for model in [
        "gemini-3.8-flash",
        "gemini-3.7-flash",
        "gemini-3.6-flash",
        "gemini-3.1-pro-preview",
    ] {
        let (backend, transport) = direct("google", model, response.clone()).await;
        assert_eq!(
            backend.network_scopes(),
            ["generativelanguage.googleapis.com"]
        );
        assert!(backend.requires_display());
        assert!(matches!(
            ModelWebSearch::Backend(backend.clone()).for_turn(false, None),
            ModelWebSearch::Unavailable
        ));
        let token = CancellationSource::new().token();
        assert!(backend.search(&query(), &token).await.is_err());
        let mut filtered = query();
        filtered.search_query[0].domains = vec!["example.org".into()];
        assert!(matches!(
            backend.search_for_tool(&filtered, &token).await,
            Err(WebSearchError::InvalidRequest(_))
        ));
        assert!(transport.request.lock().unwrap().is_none());
        let WebSearchOutput::DisplayOnly(answer) =
            backend.search_for_tool(&query(), &token).await.unwrap()
        else {
            panic!("grounding must not become model snippets");
        };
        assert_eq!(answer.text, "First. Second.");
        assert_eq!(answer.sources[0].title, "Example");
        assert_eq!(answer.sources[0].url, "https://example.org/read");
        assert_eq!(answer.suggestions_html, html);
        let (url, headers, body) = transport.request.lock().unwrap().take().unwrap();
        assert_eq!(
            url,
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            )
        );
        assert!(headers.iter().any(|h| h.name().eq_ignore_ascii_case("x-goog-api-key") && h.value()=="original"));
        assert!(
            !headers
                .iter()
                .any(|h| h.name().eq_ignore_ascii_case("authorization"))
        );
        assert_eq!(body["tools"], json!([{"google_search":{}}]));
        assert_eq!(
            body["contents"],
            json!([{"role":"user","parts":[{"text":"release notes"}]}])
        );
        for (length, expected) in [
            (ash_web_search::WebSearchResponseLength::Short, "brief"),
            (ash_web_search::WebSearchResponseLength::Long, "detailed"),
        ] {
            let mut request = query();
            request.response_length = length;
            let WebSearchOutput::DisplayOnly(answer) =
                backend.search_for_tool(&request, &token).await.unwrap()
            else {
                panic!("expected a full answer");
            };
            assert_eq!(answer.text, "First. Second.");
            let (_, _, body) = transport.request.lock().unwrap().take().unwrap();
            assert!(
                body["systemInstruction"]["parts"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains(expected)
            );
        }
    }
}

#[tokio::test]
async fn google_rejects_incomplete_grounding_and_unsafe_links() {
    for metadata in [
        json!({}),
        json!({"groundingChunks":[{"web":{"uri":"https://example.org"}}]}),
        json!({"groundingChunks":[{"web":{"uri":"javascript:alert()"}}],"searchEntryPoint":{"renderedContent":"unsafe"}}),
    ] {
        let (backend, _) = direct("google","gemini-3.8-flash",json!({
            "candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"test"}]},"groundingMetadata":metadata}]
        })).await;
        assert!(matches!(
            backend
                .search_for_tool(&query(), &CancellationSource::new().token())
                .await,
            Err(WebSearchError::InvalidResponse(_))
        ));
    }
}

#[tokio::test]
async fn coding_plan_uses_only_its_own_mcp_service_and_rechecks_the_account() {
    for (connection, platform, host, kind) in [
        (
            "bigmodel-coding-plan",
            "bigmodel",
            "open.bigmodel.cn",
            GlmProvider::BigModel,
        ),
        ("zai-coding-plan", "zai", "api.z.ai", GlmProvider::Zai),
    ] {
        let transport = Arc::new(CapturingTransport::new(json!({})));
        let secrets = Arc::new(MemorySecretStore::default());
        let key = SecretKey::new(format!("provider/{platform}/current/oauth")).unwrap();
        let switch = |account: &str| {
            let credentials = json!({"account_id":account, "email":null, "display_name":null, "model_key":"plan-key", "revision":1});
            secrets
                .store(
                    &key,
                    &SecretValue::new(serde_json::to_vec(&credentials).unwrap()),
                )
                .unwrap();
        };
        switch("first");
        let auth = GlmOAuth::with_client(kind, secrets.clone(), transport.clone());
        let runtime = ModelProviderRuntime::with_client_and_secrets(
            ProviderConfigRegistry::builtin(),
            transport.clone(),
            secrets.clone(),
        )
        .with_glm_accounts([auth]);
        let model = runtime
            .build_model(
                &provider_config(connection),
                &model_ref(platform, "glm-5.3"),
            )
            .await
            .unwrap();
        let ModelWebSearch::Backend(backend) = model.web_search() else {
            panic!("missing search for {connection}")
        };
        assert_eq!(backend.network_scopes(), [host]);
        assert_eq!(
            backend.credential_reference().as_deref(),
            Some(key.as_str())
        );
        switch("second");
        assert!(matches!(
            backend
                .search(&query(), &CancellationSource::new().token())
                .await,
            Err(WebSearchError::Unavailable(_))
        ));
        assert!(transport.request.lock().unwrap().is_none());
    }
}
