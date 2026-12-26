use crate::AppServer;
use crate::CodebaseModels;
use crate::local::ProviderModelService;
use crate::server::DirGrantPolicy;
use ash_config::ConfigStore;
use ash_config::GrepBackend;
use ash_config::ResolvedConfig;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_file_access::GrantSource;
use ash_model_provider::EchoModel;
use ash_model_provider::EmbeddingRuntimeIdentity;
use ash_model_provider::EmbeddingRuntimeRequest;
use ash_model_provider::ModelProviderError;
use ash_model_provider::RerankRuntimeRequest;
use ash_model_provider::SemanticModelProvider;
use ash_model_provider::SemanticRuntimeLocation;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::RerankInvoker;
use ash_semantic_model::SemanticModelError;
use ash_state::DirIndexKind;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

struct StatusTestEmbedding {
    started: mpsc::Sender<()>,
    gate: Arc<(Mutex<bool>, Condvar)>,
    outcome: Result<(), &'static str>,
}

#[async_trait::async_trait]
impl EmbeddingInvoker for StatusTestEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        let _ = self.started.send(());
        {
            let (released, changed) = &*self.gate;
            let guard = released.lock().unwrap();
            drop(changed.wait_while(guard, |released| !*released).unwrap());
        }
        self.outcome
            .map_err(|message| SemanticModelError::InvalidResponse(message.into()))?;
        SemanticTestEmbedding.embed(request, cancellation).await
    }
}

// Release before the server's worker is joined, including when an assertion unwinds.
struct ReleaseStatusEmbedding(Arc<(Mutex<bool>, Condvar)>);

impl Drop for ReleaseStatusEmbedding {
    fn drop(&mut self) {
        let (released, changed) = &*self.0;
        *released.lock().unwrap() = true;
        changed.notify_all();
    }
}

struct SemanticTestEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for SemanticTestEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|input| {
                    let values = if input.contains("conceptual execution flow")
                        || input.contains("hidden_semantic_target")
                    {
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

struct SemanticTestProvider {
    embedding_runtime_count: AtomicUsize,
}

impl SemanticModelProvider for SemanticTestProvider {
    fn embedding_runtime_identity(
        &self,
        request: &EmbeddingRuntimeRequest,
    ) -> Result<EmbeddingRuntimeIdentity, ModelProviderError> {
        EmbeddingRuntimeIdentity::new(format!(
            "test:{}:{}",
            request.model.provider, request.model.model
        ))
    }

    fn embedding_runtime_location(
        &self,
        _: &EmbeddingRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError> {
        Ok(SemanticRuntimeLocation::Device)
    }

    fn rerank_runtime_location(
        &self,
        _: &RerankRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError> {
        Ok(SemanticRuntimeLocation::Device)
    }

    fn embedding_runtime(
        &self,
        _: EmbeddingRuntimeRequest,
    ) -> Result<Arc<dyn EmbeddingInvoker>, ModelProviderError> {
        self.embedding_runtime_count.fetch_add(1, Ordering::Relaxed);
        Ok(Arc::new(SemanticTestEmbedding))
    }

    fn rerank_runtime(
        &self,
        _: RerankRuntimeRequest,
    ) -> Result<Arc<dyn RerankInvoker>, ModelProviderError> {
        Err(ModelProviderError::Unavailable(
            "test rerank is not configured".into(),
        ))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_reports_generation_and_returns_revision_bound_local_chunks() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(
        dir.path().join("lib.rs"),
        "pub fn dir_side_chunking() -> bool { true }\n",
    )
    .unwrap();
    let server = server()
        .await
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    let Ok(codebase) = server.codebase_service() else {
        panic!("Codebase should be installed");
    };
    codebase.rebuild().await.unwrap();
    let mut connection = server.connection();

    let initialize = call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    assert_eq!(initialize["result"]["capabilities"]["codebase"], true);

    let mut status = call(
        &server,
        &mut connection,
        2,
        "codebase/status",
        serde_json::json!({}),
    )
    .await;
    for request_id in 100..200 {
        if status["result"]["sourceState"] != "indexing" {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
        status = call(
            &server,
            &mut connection,
            request_id,
            "codebase/status",
            serde_json::json!({}),
        )
        .await;
    }
    assert_eq!(status["result"]["sourceState"], "ready");
    assert_eq!(
        status["result"]["embedding"],
        serde_json::json!({"type": "disabled"})
    );
    assert!(status["result"]["generation"].as_u64().unwrap() >= 1);
    assert!(status["result"].get("semantic").is_none());

    let search = call(
        &server,
        &mut connection,
        3,
        "codebase/search",
        serde_json::json!({"query": "dir_side_chunking", "maxResults": 10}),
    )
    .await;
    assert_eq!(search["result"]["hits"][0]["path"], "lib.rs");
    assert_eq!(search["result"]["hits"][0]["language"], "rust");
    assert!(
        search["result"]["hits"][0]["sourceRevision"]
            .as_str()
            .unwrap()
            .starts_with("sha256:")
    );
    assert!(
        search["result"]["hits"][0]["content"]
            .as_str()
            .unwrap()
            .contains("dir_side_chunking")
    );

    let retrieval = call(
        &server,
        &mut connection,
        4,
        "codebase/retrieve",
        serde_json::json!({"query": "dir_side_chunking", "maxResults": 10}),
    )
    .await;
    assert_eq!(retrieval["result"]["hits"][0]["path"], "lib.rs");
    assert!(retrieval["result"]["hits"][0].get("origins").is_none());
    assert_eq!(retrieval["result"]["degradations"], serde_json::json!([]));

    let invalid_limit = call(
        &server,
        &mut connection,
        5,
        "codebase/search",
        serde_json::json!({"query": "dir_side_chunking", "maxResults": 101}),
    )
    .await;
    assert_eq!(invalid_limit["error"]["message"], "InvalidParams");

    let invalid_empty_params = call(
        &server,
        &mut connection,
        6,
        "codebase/status",
        serde_json::json!({"unexpected": true}),
    )
    .await;
    assert_eq!(invalid_empty_params["error"]["message"], "InvalidParams");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grep_rpc_shares_search_with_codebase_and_editor_then_releases_the_index() {
    let dir = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let initialized = std::process::Command::new("git")
        .arg("-C")
        .arg(dir.path())
        .args(["init", "--quiet"])
        .output()
        .unwrap();
    assert!(initialized.status.success());
    assert!(
        std::process::Command::new("git")
            .arg("-C")
            .arg(dir.path())
            .args([
                "-c",
                "user.name=Search Test",
                "-c",
                "user.email=search@example.test",
                "commit",
                "--allow-empty",
                "-m",
                "initial"
            ])
            .output()
            .unwrap()
            .status
            .success()
    );
    std::fs::write(dir.path().join("source.rs"), "tgrep_rpc_marker\n").unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let index_storage = Arc::new(ash_state::StateRuntime::open(profile.path()).unwrap());
    let resolved = ResolvedConfig {
        grep_backend: GrepBackend::Tgrep,
        ..ResolvedConfig::default()
    };
    let server = server()
        .await
        .with_config_store(config)
        .with_state_runtime(Arc::clone(&index_storage))
        .with_environment_config(&resolved)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    // Search storage belongs to the common Git directory; deletion must release
    // that repository lease even though the active Directory is its worktree.
    let common = ash_file_access::Dir::open_local(dir.path().join(".git")).unwrap();
    let index_directory = index_storage.index_directory(&common.id(), DirIndexKind::Grep);
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    let enabled = call(
        &server,
        &mut connection,
        2,
        "config/update",
        serde_json::json!({
            "commandId": "enable-tgrep",
            "expectedRevision": 0,
            "grepBackend": "tgrep"
        }),
    )
    .await;
    assert_eq!(enabled["result"]["revision"], 0);

    let deadline = Instant::now() + Duration::from_secs(20);
    let mut status_request_id = 1000;
    loop {
        let status = call(
            &server,
            &mut connection,
            status_request_id,
            "grep/index/status",
            serde_json::json!({}),
        )
        .await;
        assert_eq!(status["result"]["enabled"], true, "{status}");
        if status["result"]["ready"] == true {
            assert_eq!(status["result"]["active"], true, "{status}");
            break;
        }
        assert!(Instant::now() < deadline, "background grep index: {status}");
        status_request_id += 1;
        std::thread::sleep(Duration::from_millis(25));
    }

    let rebuilt = call(
        &server,
        &mut connection,
        4,
        "grep/index/rebuild",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(
        rebuilt["result"]["active"], true,
        "unexpected rebuild response: {rebuilt}"
    );
    assert_eq!(rebuilt["result"]["ready"], true);
    assert!(rebuilt["result"]["indexedFileCount"].as_u64().unwrap() >= 1);
    let runtime_lock: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../third_party/tgrep/runtime-lock.json"
    ))
    .unwrap();
    let version = runtime_lock["version"].as_str().unwrap();
    assert!(index_directory.join(format!("tgrep-{version}")).is_dir());

    // A substring inside an FTS token must be supplied by the shared grep capability.
    server.codebase_service().unwrap().rebuild().await.unwrap();
    let codebase = call(
        &server,
        &mut connection,
        10,
        "codebase/search",
        serde_json::json!({"query": "grep_rpc_mark", "maxResults": 10}),
    )
    .await;
    assert_eq!(
        codebase["result"]["hits"].as_array().unwrap().len(),
        1,
        "{codebase}"
    );
    let retrieval = call(
        &server,
        &mut connection,
        12,
        "codebase/retrieve",
        serde_json::json!({"query": "grep_rpc_mark", "maxResults": 10}),
    )
    .await;
    assert_eq!(
        retrieval["result"]["hits"].as_array().unwrap().len(),
        1,
        "{retrieval}"
    );
    let started = call(
        &server,
        &mut connection,
        11,
        "grep/search/start",
        serde_json::json!({
            "query": "grep_rpc_mark", "patternKind": "literal", "caseSensitivity": "sensitive", "freshness": "indexed",
            "includePatterns": ["*.rs"], "excludePatterns": [], "maxResults": 200
        }),
    ).await;
    let search_id = started["result"]["searchId"].as_str().unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let mut read_id = 100;
    loop {
        let page = call(
            &server,
            &mut connection,
            read_id,
            "grep/search/read",
            serde_json::json!({"searchId": search_id, "afterMatch": 0, "maxMatches": 100}),
        )
        .await;
        read_id += 1;
        assert!(page.get("error").is_none(), "{page}");
        if page["result"]["completed"] == true {
            assert!(page["result"]["error"].is_null(), "{page}");
            assert_eq!(page["result"]["matches"].as_array().unwrap().len(), 1);
            assert_eq!(page["result"]["freshness"], "indexed");
            let stats = &page["result"]["indexStats"];
            assert!(
                stats["queryPlan"]
                    .as_str()
                    .is_some_and(|plan| !plan.is_empty()),
                "{page}"
            );
            assert_eq!(stats["candidates"], 1, "{page}");
            assert!(
                stats["rawCandidates"].as_u64().unwrap() <= stats["totalFiles"].as_u64().unwrap()
            );
            break;
        }
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    call(
        &server,
        &mut connection,
        13,
        "grep/search/cancel",
        serde_json::json!({"searchId": search_id}),
    )
    .await;

    let deleted = call(
        &server,
        &mut connection,
        5,
        "grep/index/disableAndDelete",
        serde_json::json!({
            "commandId": "disable-delete-tgrep",
            "expectedRevision": 0
        }),
    )
    .await;
    assert_eq!(deleted["result"]["config"]["revision"], 1);
    assert_eq!(deleted["result"]["deletion"], "cleared");
    assert!(!index_directory.exists());

    let disabled = call(
        &server,
        &mut connection,
        6,
        "grep/index/status",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(disabled["result"]["enabled"], false);
    assert_eq!(disabled["result"]["active"], false);
    let codebase = call(
        &server,
        &mut connection,
        14,
        "codebase/search",
        serde_json::json!({"query": "grep_rpc_mark", "maxResults": 10}),
    )
    .await;
    assert_eq!(
        codebase["result"]["hits"].as_array().unwrap().len(),
        1,
        "{codebase}"
    );
    assert!(
        !index_directory.exists(),
        "Codebase must share the updated backend selection"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_retrieval_uses_local_semantic_models_installed_before_dir_activation() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(
        dir.path().join("semantic.rs"),
        "pub fn hidden_semantic_target() -> bool { true }\n",
    )
    .unwrap();
    std::fs::write(
        dir.path().join("other.rs"),
        "pub fn unrelated_symbol() -> bool { false }\n",
    )
    .unwrap();
    let models = CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("semantic-test-v1").unwrap(),
        Arc::new(SemanticTestEmbedding),
    );
    let server = server()
        .await
        .with_codebase_models(models)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    let Ok(codebase) = server.codebase_service() else {
        panic!("Codebase should be installed");
    };
    codebase.rebuild().await.unwrap();
    server
        .codebase_semantic_service()
        .expect("semantic runtime")
        .sync()
        .await
        .expect("semantic sync");
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;

    let retrieval = call(
        &server,
        &mut connection,
        2,
        "codebase/retrieve",
        serde_json::json!({"query": "conceptual execution flow", "maxResults": 10}),
    )
    .await;

    assert_eq!(retrieval["result"]["hits"][0]["path"], "semantic.rs");
    assert!(retrieval["result"]["hits"][0].get("origins").is_none());
    assert_eq!(retrieval["result"]["degradations"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn settings_search_reuses_legacy_models_without_a_directory_or_available_reranker() {
    let profile = tempfile::tempdir().unwrap();
    std::fs::write(
        profile.path().join("config.toml"),
        r#"
[connections.ollama]
provider = "ollama"
connection = "ollama"

[codebase.models]
embeddingModel = { provider = "ollama", model = "embed" }
rerankModel = { provider = "ollama", model = "unavailable" }
"#,
    )
    .unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(config)
        .with_semantic_model_provider(Arc::new(SemanticTestProvider {
            embedding_runtime_count: AtomicUsize::new(0),
        }));
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"}, "capabilities": {}
        }),
    )
    .await;
    assert!(server.codebase_service().is_err());
    let snapshot = call(
        &server,
        &mut connection,
        2,
        "config/read",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(snapshot["result"]["settingsSearchEnabled"], true);
    let response = call(
        &server,
        &mut connection,
        3,
        "settings/search",
        serde_json::json!({
            "query": "conceptual execution flow",
            "documents": [
                {"id": "editor.font", "text": "editor.font Font family"},
                {"id": "debug.steps", "text": "debug.steps hidden_semantic_target"}
            ]
        }),
    )
    .await;
    assert_eq!(
        response["result"]["ids"],
        serde_json::json!(["debug.steps", "editor.font"]),
        "{response}"
    );
    let invalid = call(
        &server,
        &mut connection,
        4,
        "settings/search",
        serde_json::json!({
            "query": "format", "documents": [{"id":"font","text":"Font","value":"private"}]
        }),
    )
    .await;
    assert_eq!(invalid["error"]["code"], -32602);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn codebase_model_config_rebinds_after_provider_changes() {
    let dir = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(
        dir.path().join("semantic.rs"),
        "pub fn hidden_semantic_target() -> bool { true }\n",
    )
    .unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let provider = Arc::new(SemanticTestProvider {
        embedding_runtime_count: AtomicUsize::new(0),
    });
    let provider_trait: Arc<dyn SemanticModelProvider> = provider.clone();
    let server = server()
        .await
        .with_config_store(config)
        .with_semantic_model_provider(provider_trait)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    let Ok(codebase) = server.codebase_service() else {
        panic!("Codebase should be installed");
    };
    codebase.rebuild().await.unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;

    let configured_provider = call(
        &server,
        &mut connection,
        2,
        "provider/configure",
        serde_json::json!({
            "commandId": "configure-semantic-provider",
            "expectedRevision": 0,
            "config": {
                "provider": "openai-compatible",
                "connection": "openai-compatible",
                "baseUrl": "https://models-one.example.test/v1",
                "modelContext": {}
            }
        }),
    )
    .await;
    assert_eq!(configured_provider["result"]["revision"], 1);
    let configured_models = call(
        &server,
        &mut connection,
        3,
        "codebase/configure",
        serde_json::json!({
            "commandId": "configure-semantic-models",
            "expectedRevision": 1,
            "models": {
                "embeddingModel": {
                    "provider": "openai-compatible",
                    "model": "embed-v1"
                },
                "rerankModel": null
            }
        }),
    )
    .await;
    assert_eq!(configured_models["result"]["revision"], 2);
    server
        .codebase_semantic_service()
        .expect("configured semantic runtime")
        .sync()
        .await
        .unwrap();
    assert_eq!(provider.embedding_runtime_count.load(Ordering::Relaxed), 1);

    let changed_provider = call(
        &server,
        &mut connection,
        4,
        "provider/configure",
        serde_json::json!({
            "commandId": "change-semantic-provider",
            "expectedRevision": 2,
            "config": {
                "provider": "openai-compatible",
                "connection": "openai-compatible",
                "baseUrl": "https://models-two.example.test/v1",
                "modelContext": {}
            }
        }),
    )
    .await;
    assert_eq!(changed_provider["result"]["revision"], 3);
    assert!(server.codebase_semantic_service().is_some());
    assert_eq!(provider.embedding_runtime_count.load(Ordering::Relaxed), 2);
    let snapshot = call(
        &server,
        &mut connection,
        5,
        "config/read",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(
        snapshot["result"]["codebase"]["models"]["embeddingModel"]["model"],
        "embed-v1"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unavailable_rerank_keeps_codebase_model_runtime_inactive() {
    let dir = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let provider = Arc::new(SemanticTestProvider {
        embedding_runtime_count: AtomicUsize::new(0),
    });
    let provider_trait: Arc<dyn SemanticModelProvider> = provider.clone();
    let server = server()
        .await
        .with_config_store(config)
        .with_semantic_model_provider(provider_trait)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    call(
        &server,
        &mut connection,
        2,
        "provider/configure",
        serde_json::json!({
            "commandId": "configure-semantic-provider",
            "expectedRevision": 0,
            "config": {
                "provider": "openai-compatible",
                "connection": "openai-compatible",
                "baseUrl": "https://models.example.test/v1",
                "modelContext": {}
            }
        }),
    )
    .await;
    let rejected = call(
        &server,
        &mut connection,
        3,
        "codebase/configure",
        serde_json::json!({
            "commandId": "configure-semantic-models",
            "expectedRevision": 1,
            "models": {
                "embeddingModel": {
                    "provider": "openai-compatible",
                    "model": "embed-v1"
                },
                "rerankModel": {
                    "provider": "openai-compatible",
                    "model": "rerank-v1"
                }
            }
        }),
    )
    .await;
    assert_eq!(rejected["result"]["revision"], 2);
    let snapshot = call(
        &server,
        &mut connection,
        4,
        "config/read",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(snapshot["result"]["revision"], 2);
    assert_eq!(
        snapshot["result"]["codebase"]["models"]["rerankModel"]["model"],
        "rerank-v1"
    );
    assert!(server.codebase_semantic_service().is_none());

    server.codebase_service().unwrap().rebuild().await.unwrap();
    let status = call(
        &server,
        &mut connection,
        5,
        "codebase/status",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(status["result"]["sourceState"], "ready");
    assert_eq!(
        status["result"]["embedding"],
        serde_json::json!({"type": "unavailable"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_codebase_status_keeps_source_ready_during_embedding_work_and_failure() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(dir.path().join("lib.rs"), "pub fn lexical_marker() {}\n").unwrap();
    let (started, started_rx) = mpsc::channel();
    let gate = Arc::new((Mutex::new(false), Condvar::new()));
    let embedding = Arc::new(StatusTestEmbedding {
        started,
        gate: Arc::clone(&gate),
        outcome: Err("test model failed with private diagnostic details"),
    });
    let models = CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("status-test-v1").unwrap(),
        embedding,
    );
    let server = server()
        .await
        .with_codebase_models(models)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    let release = ReleaseStatusEmbedding(gate);
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    started_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "status-test", "version": "1"}, "capabilities": {}
        }),
    )
    .await;

    let indexing = call(
        &server,
        &mut connection,
        2,
        "codebase/status",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(indexing["result"]["sourceState"], "ready");
    assert_eq!(indexing["result"]["embedding"]["type"], "active");
    assert_eq!(indexing["result"]["embedding"]["state"], "indexing");
    assert_eq!(
        indexing["result"]["embedding"]["targetGeneration"],
        indexing["result"]["generation"]
    );
    assert_eq!(
        indexing["result"]["embedding"]["publishedGeneration"],
        serde_json::Value::Null
    );
    let search = call(
        &server,
        &mut connection,
        3,
        "codebase/search",
        serde_json::json!({
            "query": "lexical_marker", "maxResults": 10
        }),
    )
    .await;
    assert_eq!(search["result"]["hits"][0]["path"], "lib.rs");
    assert_eq!(search["result"]["status"]["sourceState"], "ready");

    drop(release);
    let mut next_request_id = 100;
    let failed =
        wait_for_embedding_state(&server, &mut connection, &mut next_request_id, "failed").await;
    assert_eq!(failed["result"]["sourceState"], "ready");
    assert_eq!(
        failed["result"]["embedding"]["lastErrorCode"],
        "modelInvocationFailed"
    );
    assert!(!failed.to_string().contains("private diagnostic details"));
    let search = call(
        &server,
        &mut connection,
        4,
        "codebase/search",
        serde_json::json!({
            "query": "lexical_marker", "maxResults": 10
        }),
    )
    .await;
    assert_eq!(search["result"]["hits"][0]["path"], "lib.rs");
    assert_eq!(search["result"]["status"]["embedding"]["state"], "failed");
    let retrieval = call(
        &server,
        &mut connection,
        5,
        "codebase/retrieve",
        serde_json::json!({"query": "lexical_marker", "maxResults": 10}),
    )
    .await;
    assert_eq!(retrieval["result"]["hits"][0]["path"], "lib.rs");
    assert_eq!(retrieval["result"]["status"]["sourceState"], "ready");
    assert_eq!(
        retrieval["result"]["degradations"],
        serde_json::json!([
            {"type": "codebaseIncomplete"}
        ])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_codebase_status_reports_vector_publication_and_source_generation_drift() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(
        dir.path().join("lib.rs"),
        "pub fn hidden_semantic_target() {}\n",
    )
    .unwrap();
    let models = CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("publication-test-v1").unwrap(),
        Arc::new(SemanticTestEmbedding),
    );
    let server = server()
        .await
        .with_codebase_models(models)
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path().to_path_buf())
        .await
        .unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "publication-test", "version": "1"}, "capabilities": {}
        }),
    )
    .await;
    let mut next_request_id = 100;
    let ready =
        wait_for_embedding_state(&server, &mut connection, &mut next_request_id, "ready").await;
    assert_eq!(ready["result"]["sourceState"], "ready");
    assert_eq!(
        ready["result"]["embedding"]["publishedGeneration"],
        ready["result"]["generation"]
    );
    assert_eq!(
        ready["result"]["embedding"]["processedChunkCount"],
        ready["result"]["indexedChunkCount"]
    );

    // Rebuilding identical sources publishes a new source generation without new model
    // work. This exercises the interval before the watcher schedules semantic refresh.
    server.codebase_service().unwrap().rebuild().await.unwrap();
    let stale = call(
        &server,
        &mut connection,
        2,
        "codebase/status",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(stale["result"]["sourceState"], "ready");
    assert_eq!(stale["result"]["embedding"]["state"], "stale");
    assert_ne!(
        stale["result"]["generation"],
        stale["result"]["embedding"]["publishedGeneration"]
    );

    server.codebase_semantic_job().unwrap().schedule().await;
    let refreshed =
        wait_for_embedding_state(&server, &mut connection, &mut next_request_id, "ready").await;
    assert_eq!(
        refreshed["result"]["embedding"]["publishedGeneration"],
        refreshed["result"]["generation"]
    );
    assert_eq!(
        refreshed["result"]["embedding"]["reusedEmbeddingCount"],
        refreshed["result"]["indexedChunkCount"]
    );
}

async fn wait_for_embedding_state(
    server: &AppServer,
    connection: &mut super::super::ConnectionState,
    next_request_id: &mut u64,
    expected: &str,
) -> serde_json::Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let request_id = *next_request_id;
        *next_request_id += 1;
        let status = call(
            server,
            connection,
            request_id,
            "codebase/status",
            serde_json::json!({}),
        )
        .await;
        if status["result"]["embedding"]["state"] == expected {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "embedding did not become {expected}: {status}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

async fn server() -> AppServer {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    AppServer::new(
        threads,
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
}

async fn call(
    server: &AppServer,
    connection: &mut super::super::ConnectionState,
    id: u64,
    method: &str,
    params: serde_json::Value,
) -> serde_json::Value {
    serde_json::from_str(
        &server
            .handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": method,
                    "params": params
                })
                .to_string(),
            )
            .await,
    )
    .unwrap()
}
