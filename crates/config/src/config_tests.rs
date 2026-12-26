use super::*;
use ash_file_access::{Permission, Permissions};
use ash_protocol::{CommandId, Patch, ProviderId};
use model_provider_info::{ModelProviderConfig, ProviderConfigRegistry};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

fn config_path(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "ash-config-{label}-{}-{}.sqlite3",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn dir_config_path(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "ash-dir-config-{label}-{}-{}.toml",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn remove_config_files(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("toml"));
    let _ = std::fs::remove_file(path.with_extension("hooks.toml"));
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

fn persisted_config_document(path: &Path) -> String {
    std::fs::read_to_string(path.with_extension("toml")).unwrap()
}

fn provider_id(value: &str) -> ProviderId {
    ProviderId::new(value).unwrap()
}

fn model_ref(provider: &str, model: &str) -> ModelRef {
    ModelRef::new(
        provider_id(provider),
        ash_protocol::ModelId::new(model).unwrap(),
    )
}

#[test]
fn application_network_hosts_round_trip_and_validate() {
    let document = toml::from_str::<UserConfigDocument>(
        "[network]\nallowedHosts = ['api.openai.com', '::1']\n",
    )
    .unwrap();
    document.validate().unwrap();
    assert_eq!(
        ResolvedConfig::from(&document).network.allowed_hosts,
        Some(vec!["api.openai.com".into(), "::1".into()])
    );
    let encoded = toml::to_string(&document).unwrap();
    let decoded = toml::from_str::<UserConfigDocument>(&encoded).unwrap();
    assert_eq!(decoded.network, document.network);

    let offline = toml::from_str::<UserConfigDocument>("[network]\nallowedHosts = []\n").unwrap();
    offline.validate().unwrap();
    assert_eq!(offline.network.allowed_hosts, Some(Vec::new()));

    for host in [
        "*.example.com",
        "api.example.com.",
        "API.example.com",
        "a..b",
        "-bad",
    ] {
        let document = toml::from_str::<UserConfigDocument>(&format!(
            "[network]\nallowedHosts = ['{host}']\n"
        ))
        .unwrap();
        assert!(document.validate().is_err(), "{host}");
    }
}

#[test]
fn desktop_worktree_settings_survive_resolution() {
    let document = toml::from_str::<UserConfigDocument>(
        r#"
[desktop]
git-worktree-root = "/tmp/ash-worktrees"
worktree-auto-cleanup-enabled = false
worktree-keep-count = 4
"#,
    )
    .unwrap();
    let resolved = ResolvedConfig::from(&document);

    assert_eq!(
        resolved.desktop.get("git-worktree-root"),
        Some(&serde_json::json!("/tmp/ash-worktrees"))
    );
    assert_eq!(
        resolved.desktop.get("worktree-auto-cleanup-enabled"),
        Some(&serde_json::json!(false))
    );
    assert_eq!(
        resolved.desktop.get("worktree-keep-count"),
        Some(&serde_json::json!(4))
    );
}

#[test]
fn git_autofetch_is_shared_and_validated() {
    let default = UserConfigDocument::default();
    let resolved = ResolvedConfig::from(&default);
    assert_eq!(resolved.git, GitConfig::default());
    assert!(!resolved.git_configured);

    let configured =
        toml::from_str::<UserConfigDocument>("[git]\nautofetch = 'all'\nautofetchPeriod = 60\n")
            .unwrap();
    configured.validate().unwrap();
    let resolved = ResolvedConfig::from(&configured);
    assert_eq!(resolved.git.autofetch, GitAutoFetchMode::All);
    assert_eq!(resolved.git.autofetch_period, 60);
    assert!(resolved.git_configured);

    let invalid = toml::from_str::<UserConfigDocument>("[git]\nautofetchPeriod = 0\n").unwrap();
    assert!(invalid.validate().is_err());
}

#[test]
fn git_sync_rebase_preference_defaults_and_roundtrips() {
    let original = toml::from_str::<UserConfigDocument>("[git]\nautofetch = 'default'\n").unwrap();
    assert!(!ResolvedConfig::from(&original).git.rebase_when_sync);
    for rebase in [false, true] {
        let document =
            toml::from_str::<UserConfigDocument>(&format!("[git]\nrebaseWhenSync = {rebase}\n"))
                .unwrap();
        document.validate().unwrap();
        assert_eq!(ResolvedConfig::from(&document).git.rebase_when_sync, rebase);
        let serialized = toml::to_string(&document).unwrap();
        let restored = toml::from_str::<UserConfigDocument>(&serialized).unwrap();
        assert_eq!(ResolvedConfig::from(&restored).git.rebase_when_sync, rebase);
    }
    assert!(toml::from_str::<UserConfigDocument>("[git]\nrebaseWhenSync = 'true'\n").is_err());
}

#[test]
fn tool_search_defaults_to_lexical_and_requires_a_configured_embedding_model() {
    let default_document = toml::from_str::<UserConfigDocument>("").unwrap();
    assert_eq!(
        default_document.tool_search.mode,
        ToolSearchModeConfig::Lexical
    );

    let invalid_hybrid =
        toml::from_str::<UserConfigDocument>("[toolSearch]\nmode = \"hybridEmbedding\"\n").unwrap();
    assert!(invalid_hybrid.validate().is_err());

    let provider = provider_id("ollama");
    let embedding_model = model_ref("ollama", "nomic-embed-text");
    let mut hybrid_document = UserConfigDocument::default();
    hybrid_document.connections.insert(
        connection_id(provider.as_str()),
        ModelProviderConfig::new(provider),
    );
    hybrid_document.tool_search = ToolSearchConfig {
        mode: ToolSearchModeConfig::HybridEmbedding,
        embedding_model: Some(embedding_model.clone()),
    };
    hybrid_document.validate().unwrap();
    assert_eq!(
        ResolvedConfig::from(&hybrid_document).tool_search,
        ToolSearchConfig {
            mode: ToolSearchModeConfig::HybridEmbedding,
            embedding_model: Some(embedding_model),
        }
    );
}

#[test]
fn tool_search_command_persists_the_exact_embedding_model() {
    let path = config_path("tool-search-command");
    let store = ConfigStore::open(&path).unwrap();
    let provider = configure_provider(&store, 0, "ollama");
    let embedding_model = model_ref("ollama", "nomic-embed-text");

    let configured = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-tool-search").unwrap(),
            expected_revision: provider.revision,
            command: UserConfigCommand::ConfigureToolSearch {
                config: ToolSearchConfig {
                    mode: ToolSearchModeConfig::HybridEmbedding,
                    embedding_model: Some(embedding_model.clone()),
                },
            },
        })
        .unwrap();

    assert_eq!(configured.revision, ConfigRevision::new(2));
    assert_eq!(
        store.read_snapshot().unwrap().values.tool_search,
        ToolSearchConfig {
            mode: ToolSearchModeConfig::HybridEmbedding,
            embedding_model: Some(embedding_model),
        }
    );
    drop(store);
    remove_config_files(&path);
}

fn configure_provider(store: &ConfigStore, revision: u64, provider: &str) -> ConfigCommandResult {
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new(format!("configure-{provider}-{revision}")).unwrap(),
            expected_revision: ConfigRevision::new(revision),
            command: UserConfigCommand::ConfigureConnection {
                connection: connection_id(provider),
                config: ModelProviderConfig::for_connection(connection_id(provider)),
            },
        })
        .unwrap()
}

#[test]
fn configuring_provider_selects_its_first_api_model_and_preserves_selection_after_restart() {
    let path = config_path("provider-default-model");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let expected = model_ref("openai", "gpt-6.3-astra");
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(expected.clone())
    );
    configure_provider(&store, configured.revision.get(), "anthropic");
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(
        reopened.read_snapshot().unwrap().values.model,
        Some(expected)
    );
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn saving_connection_does_not_select_a_model() {
    let path = config_path("subscription-provider");
    let store = ConfigStore::open(&path).unwrap();
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("ensure-openai").unwrap(),
            expected_revision: ConfigRevision::new(0),
            command: UserConfigCommand::SaveConnection {
                connection: connection_id("chatgpt-subscription"),
                config: ModelProviderConfig::for_connection(connection_id("chatgpt-subscription")),
            },
        })
        .unwrap();
    let snapshot = store.read_snapshot().unwrap();
    assert!(
        snapshot
            .values
            .connections
            .contains_key(&connection_id("chatgpt-subscription"))
    );
    assert!(snapshot.values.model.is_none());
    assert_eq!(
        snapshot.values.active_connections[&provider_id("openai")],
        connection_id("chatgpt-subscription")
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn saving_existing_provider_restores_missing_model_but_preserves_explicit_choice() {
    let path = config_path("provider-existing-model");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "anthropic");
    let cleared = store
        .apply(update_preferences(
            "clear",
            configured.revision.get(),
            Patch::Null,
        ))
        .unwrap();
    let saved = configure_provider(&store, cleared.revision.get(), "anthropic");
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(model_ref("anthropic", "claude-sonnet-5-5"))
    );
    let explicit = model_ref("anthropic", "custom-deployment");
    let selected = store
        .apply(update_preferences(
            "select",
            saved.revision.get(),
            Patch::Value(explicit.clone()),
        ))
        .unwrap();
    configure_provider(&store, selected.revision.get(), "anthropic");
    assert_eq!(store.read_snapshot().unwrap().values.model, Some(explicit));
    drop(store);
    remove_config_files(&path);
}

#[test]
fn configuring_provider_without_builtin_models_does_not_invent_a_model() {
    let path = config_path("provider-no-default");
    let store = ConfigStore::open(&path).unwrap();
    configure_provider(&store, 0, "ollama");
    assert_eq!(store.read_snapshot().unwrap().values.model, None);
    drop(store);
    remove_config_files(&path);
}

#[test]
fn issue_refresh_settings_survive_restart_and_reject_stale_writes() {
    let path = config_path("issues");
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .issues
            .auto_refresh_minutes,
        10
    );
    let outcome = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("issue-refresh").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureIssues {
                config: IssueConfig {
                    auto_refresh_minutes: 30,
                },
            },
        })
        .unwrap();
    assert!(
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("stale-refresh").unwrap(),
                expected_revision: ConfigRevision::INITIAL,
                command: UserConfigCommand::ConfigureIssues {
                    config: IssueConfig::default()
                },
            })
            .is_err()
    );
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(reopened.read_snapshot().unwrap().revision, outcome.revision);
    assert_eq!(
        reopened
            .read_snapshot()
            .unwrap()
            .values
            .issues
            .auto_refresh_minutes,
        30
    );
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn issue_execution_settings_are_removed_once_from_versioned_configuration() {
    let source = "schemaVersion = 1\n[issues]\nautoRefreshMinutes = 30\nrecommendMerge = true\n[issues.analysisModel]\nprovider = 'old'\nmodel = 'old'\n[issues.repositories.legacy]\nworker_agent = 'worker'\n";
    let decoded = crate::document_migration::decode(source).unwrap();
    assert!(decoded.rewrite_required);
    assert_eq!(decoded.document.issues.auto_refresh_minutes, 30);
    let encoded = crate::document_migration::encode(&decoded.document).unwrap();
    for removed in [
        "recommendMerge",
        "analysisModel",
        "repositories",
        "worker_agent",
    ] {
        assert!(!encoded.contains(removed));
    }
    assert!(encoded.contains(&format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}")));
    assert!(
        !crate::document_migration::decode(&encoded)
            .unwrap()
            .rewrite_required
    );
    assert!(
        crate::document_migration::decode("schemaVersion = 2\n[issues]\nrecommendMerge = true\n")
            .is_err()
    );
}

#[test]
fn model_settings_are_migrated_once_from_version_two() {
    let database_path = config_path("model-settings-migration");
    let config_path = database_path.with_extension("toml");
    let mut document = UserConfigDocument::default();
    document.connections.insert(
        connection_id("openai"),
        ModelProviderConfig::new(provider_id("openai")),
    );
    document.agent.model = Some(model_ref("openai", "gpt-6-astra"));
    document.agent.model_reasoning_effort = Some(ash_protocol::ReasoningEffort::High);
    let mut legacy: toml::Value =
        toml::from_str(&crate::document_migration::encode(&document).unwrap()).unwrap();
    let root = legacy.as_table_mut().unwrap();
    root.insert("schemaVersion".into(), toml::Value::Integer(2));
    let agent = root.get_mut("agent").unwrap().as_table_mut().unwrap();
    let model = agent.remove("model").unwrap();
    agent.insert("preferredModel".into(), model);
    let effort = agent.remove("modelReasoningEffort").unwrap();
    agent.insert("preferredReasoningEffort".into(), effort);
    std::fs::write(&config_path, toml::to_string_pretty(&legacy).unwrap()).unwrap();

    let store = ConfigStore::open(&database_path).unwrap();
    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(snapshot.values.model, document.agent.model);
    assert_eq!(
        snapshot.values.model_reasoning_effort,
        document.agent.model_reasoning_effort
    );
    let persisted = std::fs::read_to_string(&config_path).unwrap();
    assert!(persisted.contains(&format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}")));
    assert!(!persisted.contains("preferredModel"));
    assert!(!persisted.contains("preferredReasoningEffort"));
    drop(store);

    let reopened = ConfigStore::open(&database_path).unwrap();
    assert_eq!(
        reopened.read_snapshot().unwrap().values.model,
        document.agent.model
    );
    assert_eq!(std::fs::read_to_string(&config_path).unwrap(), persisted);
    drop(reopened);
    remove_config_files(&database_path);
}

#[test]
fn automatic_model_candidates_roundtrip_in_order_and_reject_duplicates() {
    let mut document = UserConfigDocument::default();
    let candidates = vec![
        model_ref("openai", "gpt-6.1-sol"),
        model_ref("openai", "gpt-6-luna"),
    ];
    document.agent.auto_model_candidates = candidates.clone();
    document.validate().unwrap();
    let encoded = crate::document_migration::encode(&document).unwrap();
    let decoded = crate::document_migration::decode(&encoded).unwrap();
    assert_eq!(decoded.document.agent.auto_model_candidates, candidates);
    assert_eq!(
        ResolvedConfig::from(&decoded.document).auto_model_candidates,
        candidates
    );

    document
        .agent
        .auto_model_candidates
        .push(candidates[0].clone());
    assert!(
        document
            .validate()
            .unwrap_err()
            .0
            .contains("duplicate automatic model candidate")
    );
    document.agent.auto_model_candidates = vec![model_ref("unregistered", "example")];
    assert!(
        document
            .validate()
            .unwrap_err()
            .0
            .contains("is not configured")
    );
}

#[test]
fn legacy_xai_subscription_provider_moves_to_vendor_identity_once() {
    let legacy = r#"schemaVersion = 5
[providers.openai]
provider = "openai"
[providers.kimi]
provider = "kimi"
[providers.xai-subscription]
provider = "xai-subscription"
[agent.model]
provider = "xai-subscription"
model = "grok-4.5"
[agent.approvalReviewModel]
type = "explicit"
[agent.approvalReviewModel.model]
provider = "openai"
model = "gpt-5.6-sol"
[agent.commitMessageModel]
provider = "kimi"
model = "kimi-k2.7-code"
"#;
    let decoded = crate::document_migration::decode(&legacy).unwrap();
    assert!(decoded.rewrite_required);
    assert_eq!(
        decoded.document.agent.model,
        Some(model_ref("xai", "grok-4.5"))
    );
    assert_eq!(
        decoded
            .document
            .agent
            .approval_review_model
            .explicit_model(),
        Some(&model_ref("openai", "gpt-5.6-sol"))
    );
    assert_eq!(
        decoded.document.agent.commit_message_model,
        Some(model_ref("kimi", "kimi-k2.7-code"))
    );
    for id in ["openai", "kimi", "xai-subscription"] {
        assert!(
            decoded
                .document
                .connections
                .contains_key(&connection_id(id))
        );
    }
    assert_eq!(
        ResolvedConfig::from(&decoded.document).active_connections[&provider_id("xai")],
        connection_id("xai-subscription")
    );
    let current = crate::document_migration::encode(&decoded.document).unwrap();
    let reopened = crate::document_migration::decode(&current).unwrap();
    assert!(!reopened.rewrite_required);
    assert_eq!(reopened.document, decoded.document);
}

#[test]
fn model_setting_migration_rejects_conflicting_names() {
    let error = crate::document_migration::decode(
        "schemaVersion = 2\n[agent]\nmodelReasoningEffort = 'low'\npreferredReasoningEffort = 'high'\n",
    )
    .err()
    .unwrap();
    assert!(
        error
            .0
            .contains("both agent.preferredReasoningEffort and agent.modelReasoningEffort")
    );
    assert!(
        crate::document_migration::decode(
            "schemaVersion = 3\n[agent]\npreferredReasoningEffort = 'high'\n"
        )
        .is_err()
    );
}

#[test]
fn custom_provider_survives_restart_and_rejects_stale_update() {
    let path = config_path("custom-provider");
    let store = ConfigStore::open(&path).unwrap();
    let mut config = ModelProviderConfig::new(provider_id("custom-test"));
    config.base_url = Some("https://example.test/v1".into());
    config.custom = Some(model_provider_info::CustomProviderConfig {
        model_aliases: Default::default(),
        context_window: 272_000,
        order: 0,
        model: None,
        name: "Example".into(),
        protocol: model_provider_info::CustomProviderProtocol::Responses,
    });
    let command = |id: &str, config: ModelProviderConfig| ConfigCommandRequest {
        command_id: CommandId::new(id).unwrap(),
        expected_revision: ConfigRevision::INITIAL,
        command: UserConfigCommand::ConfigureConnection {
            connection: config.connection.clone(),
            config,
        },
    };
    store.apply(command("create", config.clone())).unwrap();
    let mut changed = config.clone();
    changed.custom.as_mut().unwrap().protocol =
        model_provider_info::CustomProviderProtocol::ChatCompletions;
    assert!(store.apply(command("stale", changed)).is_err());
    drop(store);
    config.custom.as_mut().unwrap().order = 1;
    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(
        reopened
            .read_snapshot()
            .unwrap()
            .values
            .providers
            .get(&config.provider),
        Some(&config)
    );
    assert!(!persisted_config_document(&path).contains("api_key"));
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn legacy_lightweight_model_is_removed_without_creating_or_overwriting_task_choices() {
    let legacy = "[agent.lightweightModel]\nprovider = 'openai'\nmodel = 'old-default'\n";
    for version in ["", "schemaVersion = 14\n"] {
        let decoded = crate::document_migration::decode(&format!("{version}{legacy}")).unwrap();
        assert!(decoded.rewrite_required);
        assert_eq!(
            decoded.document.agent,
            crate::document::AgentConfig::default()
        );
    }
    let source = format!(
        "schemaVersion = 14\n{legacy}
[agent.threadTitleModel]
provider = 'openai'
model = 'dedicated-title'
[agent.threadRecapModel]
provider = 'google'
model = 'dedicated-recap'
[agent.activity_title.providers.openai]
model = 'dedicated-activity'
"
    );
    let decoded = crate::document_migration::decode(&source).unwrap();
    assert!(decoded.rewrite_required);
    let encoded = crate::document_migration::encode(&decoded.document).unwrap();
    assert!(!encoded.contains("lightweightModel"));
    let reopened = crate::document_migration::decode(&encoded).unwrap();
    assert!(!reopened.rewrite_required);
    let agent = reopened.document.agent;
    assert_eq!(
        agent.thread_title_model.unwrap().model,
        model_ref("openai", "dedicated-title")
    );
    assert_eq!(
        agent.thread_recap_model.unwrap().model,
        model_ref("google", "dedicated-recap")
    );
    assert_eq!(
        agent.activity_title.providers[&provider_id("openai")]
            .model
            .as_str(),
        "dedicated-activity"
    );
    assert!(
        crate::document_migration::decode(&format!(
            "schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}\n{legacy}"
        ))
        .is_err()
    );
}

#[test]
fn title_selection_survives_restart_and_can_be_cleared_independently() {
    let path = config_path("thread-title");
    let update = |id, rev, patch| {
        let mut request = update_preferences(id, rev, Patch::Missing);
        let UserConfigCommand::UpdatePreferences(prefs) = &mut request.command else {
            unreachable!()
        };
        prefs.thread_title_model = patch;
        request
    };
    let model = TaskModelSelection {
        model: model_ref("openai", "gpt-6-luna"),
        reasoning_effort: Some(ash_protocol::ReasoningEffort::Low),
    };
    let store = ConfigStore::open(&path).unwrap();
    let revision = store
        .apply(update("select", 0, Patch::Value(model.clone())))
        .unwrap()
        .revision;
    drop(store);
    let store = ConfigStore::open(&path).unwrap();
    let values = store.read_snapshot().unwrap().values;
    assert_eq!(values.thread_title_model.as_ref(), Some(&model));
    assert!(values.thread_recap_model.is_none());
    assert_eq!(values.activity_title, ActivityTitleConfig::default());
    store
        .apply(update("clear", revision.get(), Patch::Null))
        .unwrap();
    assert!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .thread_title_model
            .is_none()
    );
    drop(store);
    remove_config_files(&path);
}

fn update_preferences(
    command_id: &str,
    revision: u64,
    model: Patch<ModelRef>,
) -> ConfigCommandRequest {
    ConfigCommandRequest {
        command_id: CommandId::new(command_id).unwrap(),
        expected_revision: ConfigRevision::new(revision),
        command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            trace: Patch::Missing,
            execution: Patch::Missing,
            context: Patch::Missing,
            advisor: Default::default(),
            time_context: ash_protocol::Patch::Missing,
            features: Default::default(),
            model,
            model_reasoning_effort: Patch::Missing,
            approval_review_model: Patch::Missing,
            thread_title_model: Patch::Missing,
            thread_recap_model: Patch::Missing,
            thread_recap_enabled: Patch::Missing,
            code_review_model: Patch::Missing,
            commit_message_model: Patch::Missing,
            commit_message_enabled: Patch::Missing,
            commit_message_instructions: Patch::Missing,
            tool_mode: Patch::Missing,
            grep_backend: Patch::Missing,
            git: Patch::Missing,
            worktrees: None,
            gui: Patch::Missing,
            tui: Patch::Missing,
        }),
    }
}

fn directory_grant_id() -> DirId {
    format!("sha256:{}", "12".repeat(32)).parse().unwrap()
}

#[test]
fn unversioned_config_is_migrated_and_rewritten_once() {
    let database_path = config_path("unversioned-file-migration");
    let document_path = database_path.with_extension("toml");
    let trusted_dir = database_path.with_extension("trusted-dir");
    std::fs::create_dir(&trusted_dir).unwrap();
    let trusted_path = ash_file_access::Dir::open_local(&trusted_dir)
        .unwrap()
        .canonical_path()
        .to_path_buf();
    let trusted = crate::document_migration::legacy_id_for_path(&trusted_path);
    let mismatched_dir = database_path.with_extension("mismatched-dir");
    std::fs::create_dir(&mismatched_dir).unwrap();
    let mismatched_path = ash_file_access::Dir::open_local(&mismatched_dir)
        .unwrap()
        .canonical_path()
        .to_path_buf();
    let mismatched = format!("sha256:{}", "56".repeat(32));
    let restricted = format!("sha256:{}", "34".repeat(32));
    std::fs::write(
        &document_path,
        format!(
            r#"
[semanticCodeIndex]
automaticContext = "firstInvocation"

[semanticCodeIndex.selection]
type = "disabled"

[workspaceTrust.roots]
"{trusted}" = "trusted"
"{mismatched}" = "trusted"
"{restricted}" = "restricted"

[workspaceTrust.rootPaths]
"{trusted}" = {}
"{mismatched}" = {}
"{restricted}" = "/tmp/restricted"
"#,
            toml::Value::String(trusted_path.to_string_lossy().into_owned()),
            toml::Value::String(mismatched_path.to_string_lossy().into_owned())
        ),
    )
    .unwrap();

    let store = ConfigStore::open(&database_path).unwrap();
    let snapshot = store.read_snapshot().unwrap();
    let trusted_id = ash_file_access::Dir::open_local(&trusted_path)
        .unwrap()
        .id();
    let mismatched_id = ash_file_access::Dir::open_local(&mismatched_path)
        .unwrap()
        .id();
    let restricted_id = restricted.parse::<DirId>().unwrap();
    let permissions = snapshot
        .values
        .directory_grants
        .explicit_permissions_for(&trusted_id)
        .unwrap();

    assert_eq!(
        snapshot.values.codebase.automatic_context,
        CodebaseAutomaticContext::FirstInvocation
    );
    assert_eq!(permissions.entries().count(), 15);
    assert!(permissions.allows(Permission::LoadConfig));
    assert!(permissions.allows(Permission::MutateRepository));
    assert!(
        snapshot
            .values
            .directory_grants
            .explicit_permissions_for(&restricted_id)
            .is_none()
    );
    assert!(
        snapshot
            .values
            .directory_grants
            .explicit_permissions_for(&mismatched_id)
            .is_none()
    );
    assert_eq!(
        snapshot.values.directory_grants.path_for(&trusted_id),
        Some(trusted_path.as_path())
    );

    let persisted = persisted_config_document(&database_path);
    assert!(persisted.contains(&format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}")));
    assert!(persisted.contains("[codebase]"));
    assert!(persisted.contains("[directoryGrants.entries]"));
    assert!(!persisted.contains("semanticCodeIndex"));
    assert!(!persisted.contains("workspaceTrust"));
    assert!(!persisted.contains("/tmp/restricted"));
    assert!(!persisted.contains(&mismatched_path.display().to_string()));

    drop(store);
    remove_config_files(&database_path);
    std::fs::remove_dir(trusted_dir).unwrap();
    std::fs::remove_dir(mismatched_dir).unwrap();
}

#[test]
fn config_migration_support_window_has_no_expired_compatibility() {
    let expired = crate::document_migration::expired_migrations();

    assert!(
        expired.is_empty(),
        "remove expired user configuration migrations: {}",
        expired.join(", ")
    );
}

#[test]
fn semantic_index_migration_keeps_models_but_removes_egress_grants() {
    let database_path = config_path("semantic-index-file-migration");
    let grant = format!("sha256:{}", "12".repeat(32));
    std::fs::write(
        database_path.with_extension("toml"),
        format!(
            r#"
[providers.ollama]
provider = "ollama"

[semanticCodeIndex]
automaticContext = "firstInvocation"

[semanticCodeIndex.selection]
type = "remote"

[semanticCodeIndex.selection.models.embeddingModel]
provider = "ollama"
model = "embed"

[semanticCodeIndex.sourceEgressGrants."{grant}".models.embeddingModel]
provider = "ollama"
model = "embed"

[semanticCodeIndex.sourceEgressGrants."{grant}".providers.ollama]
provider = "ollama"
"#
        ),
    )
    .unwrap();

    let store = ConfigStore::open(&database_path).unwrap();
    let codebase = store.read_snapshot().unwrap().values.codebase;

    assert_eq!(
        codebase.models.unwrap().embedding_model,
        model_ref("ollama", "embed")
    );
    assert_eq!(
        codebase.automatic_context,
        CodebaseAutomaticContext::FirstInvocation
    );
    let persisted = persisted_config_document(&database_path);
    assert!(!persisted.contains("sourceEgressGrants"));
    assert!(!persisted.contains(&grant));

    drop(store);
    remove_config_files(&database_path);
}

#[test]
fn file_migration_rejects_ambiguous_legacy_and_current_fields() {
    let database_path = config_path("ambiguous-file-migration");
    std::fs::write(
        database_path.with_extension("toml"),
        "[semanticCodeIndex]\n[codebase]\n",
    )
    .unwrap();

    let error = ConfigStore::open(&database_path).err().unwrap();

    assert!(
        error
            .0
            .contains("contains both semanticCodeIndex and codebase")
    );
    remove_config_files(&database_path);
}

#[test]
fn versioned_config_keeps_unknown_fields_strict() {
    let database_path = config_path("strict-versioned-file");
    std::fs::write(
        database_path.with_extension("toml"),
        "schemaVersion = 1\nunknownField = true\n",
    )
    .unwrap();

    let error = ConfigStore::open(&database_path).err().unwrap();

    assert!(error.0.contains("unknown field `unknownField`"));
    remove_config_files(&database_path);
}

#[test]
fn newer_file_schema_is_rejected_explicitly() {
    let database_path = config_path("newer-file-schema");
    std::fs::write(
        database_path.with_extension("toml"),
        &format!("schemaVersion = {}\n", CONFIG_FILE_SCHEMA_VERSION + 1),
    )
    .unwrap();

    let error = ConfigStore::open(&database_path).err().unwrap();

    assert!(error.0.contains(&format!(
        "newer than supported version {}",
        CONFIG_FILE_SCHEMA_VERSION
    )));
    remove_config_files(&database_path);
}

#[test]
fn gui_section_is_read_without_interpreting_frontend_fields() {
    let database_path = config_path("gui");
    std::fs::write(
        database_path.with_extension("toml"),
        r#"schemaVersion = 1

[gui]
theme = "ash-dark"
interfaceFontFamily = "Inter"
interfaceFontSize = 15
editorFontFamily = "JetBrains Mono"
editorFontSize = 15
editorLineHeight = 24
"#,
    )
    .unwrap();

    let store = ConfigStore::open(&database_path).unwrap();

    assert_eq!(
        store.read_snapshot().unwrap().values.gui,
        BTreeMap::from([
            ("interfaceFontFamily".into(), serde_json::json!("Inter")),
            ("interfaceFontSize".into(), serde_json::json!(15)),
            (
                "editorFontFamily".into(),
                serde_json::json!("JetBrains Mono")
            ),
            ("editorFontSize".into(), serde_json::json!(15)),
            ("editorLineHeight".into(), serde_json::json!(24)),
            ("theme".into(), serde_json::json!("ash-dark")),
        ])
    );
    drop(store);
    remove_config_files(&database_path);
}

#[test]
fn frontend_section_patch_is_durable_and_null_clears_the_section() {
    let database_path = config_path("gui-patch");
    let store = ConfigStore::open(&database_path).unwrap();
    let configured = BTreeMap::from([
        ("interfaceFontFamily".into(), serde_json::json!("Inter")),
        ("interfaceFontSize".into(), serde_json::json!(15)),
        (
            "editorFontFamily".into(),
            serde_json::json!("JetBrains Mono"),
        ),
        ("editorFontSize".into(), serde_json::json!(15)),
        ("editorLineHeight".into(), serde_json::json!(24)),
        ("theme".into(), serde_json::json!("ash-dark")),
    ]);

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-gui").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                gui: Patch::Value(configured.clone()),
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.gui, configured);

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("reset-gui").unwrap(),
            expected_revision: ConfigRevision::new(1),
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                gui: Patch::Null,
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();
    assert!(store.read_snapshot().unwrap().values.gui.is_empty());
    drop(store);
    remove_config_files(&database_path);
}

#[test]
fn frontend_sections_preserve_fields_the_backend_does_not_understand() {
    let document = toml::from_str::<UserConfigDocument>(
        "[gui]\neditorFontSize = 16\neditorLineHeight = 15\nfutureOption = true\n",
    )
    .unwrap();

    assert_eq!(document.gui["futureOption"], serde_json::json!(true));
    assert!(document.validate().is_ok());
}

#[test]
fn frontend_structured_arrays_persist_and_reopen_without_losing_fields() {
    let database_path = config_path("frontend-structured-arrays");
    let store = ConfigStore::open(&database_path).unwrap();
    let configured = BTreeMap::from([
        (
            "keybindings".into(),
            serde_json::json!([
                {"key": "ctrl+y", "command": "ashCode.action.copyLastResponse"}
            ]),
        ),
        (
            "pinnedModels".into(),
            serde_json::json!([
                {"provider": "custom-first", "model": "shared-alias"},
                {"provider": "custom-second", "model": "shared-alias"}
            ]),
        ),
    ]);
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-structured-frontend").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                tui: Patch::Value(configured.clone()),
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.tui, configured);
    drop(store);
    let store = ConfigStore::open(&database_path).unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.tui, configured);
    drop(store);
    remove_config_files(&database_path);
}

#[test]
fn canonical_config_digest_ignores_nested_object_order_and_survives_toml() {
    let mut document = UserConfigDocument::default();
    document.tui.insert(
        "keybindings".into(),
        serde_json::from_str(r#"[{"key":"ctrl+y","command":"copy","when":{"z":1,"a":2}}]"#)
            .unwrap(),
    );
    document
        .desktop
        .insert("z".into(), serde_json::json!({"z":1,"a":2}));
    document.desktop.insert("a".into(), serde_json::json!(true));
    let digest = crate::store_file::document_digest(&document).unwrap();
    let encoded = crate::document_migration::encode(&document).unwrap();
    let decoded = crate::document_migration::decode(&encoded)
        .unwrap()
        .document;
    assert_eq!(document, decoded);
    assert_eq!(
        digest,
        crate::store_file::document_digest(&decoded).unwrap()
    );
    let mut changed = decoded;
    changed
        .tui
        .insert("keybindings".into(), serde_json::json!([]));
    assert_ne!(
        digest,
        crate::store_file::document_digest(&changed).unwrap()
    );
}

#[tokio::test]
async fn legacy_config_digest_upgrades_without_a_revision_change() {
    use sha2::Digest;
    use sha2::Sha256;
    let path = config_path("legacy-digest-upgrade");
    let store = ConfigStore::open(&path).unwrap();
    let revision = store.read_snapshot().unwrap().revision;
    drop(store);
    let document = crate::store_file::read_document(&path.with_extension("toml"))
        .unwrap()
        .document;
    let legacy = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&document).unwrap())
    );
    let mut connection = test_database(&path).await;
    sqlx::query("UPDATE config_metadata SET content_digest=?1")
        .bind(&legacy)
        .execute(&mut connection)
        .await
        .unwrap();
    drop(connection);
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(store.read_snapshot().unwrap().revision, revision);
    let digest: String = sqlx::query_scalar("SELECT content_digest FROM config_metadata")
        .fetch_one(&mut test_database(&path).await)
        .await
        .unwrap();
    assert_eq!(
        digest,
        crate::store_file::document_digest(&document).unwrap()
    );
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn legacy_pending_config_recovers_the_exact_command_and_rejects_tampering() {
    use sha2::Digest;
    use sha2::Sha256;
    for tampered in [false, true] {
        let path = config_path("legacy-pending-digest");
        let store = ConfigStore::open(&path).unwrap();
        drop(store);
        let document_path = path.with_extension("toml");
        let document = crate::store_file::read_document(&document_path)
            .unwrap()
            .document;
        let command = UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            tui: Patch::Value(BTreeMap::from([(
                "keybindings".into(),
                serde_json::json!([{"key":"ctrl+y","command":"copy"}]),
            )])),
            ..Default::default()
        });
        let mut prepared = document.clone();
        crate::mutation::apply_command(&mut prepared, &command).unwrap();
        let legacy_digest = |document: &UserConfigDocument| {
            format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(document).unwrap())
            )
        };
        let previous_digest = legacy_digest(&document);
        let result_digest = legacy_digest(&prepared);
        if tampered {
            prepared
                .tui
                .insert("keybindings".into(), serde_json::json!([]));
        }
        let staged = crate::store_file::staged_document_path(&document_path);
        crate::store_file::write_document(&staged, &prepared).unwrap();
        let mut connection = test_database(&path).await;
        sqlx::query("UPDATE config_metadata SET content_digest=?1")
            .bind(&previous_digest)
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("INSERT INTO config_command_receipts VALUES ('legacy-pending', 0, ?1, 1, 1)")
            .bind(serde_json::to_string(&command).unwrap())
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("INSERT INTO config_pending_command VALUES (1, 'legacy-pending', ?1, ?2)")
            .bind(previous_digest)
            .bind(result_digest)
            .execute(&mut connection)
            .await
            .unwrap();
        drop(connection);
        let reopened = ConfigStore::open(&path);
        if tampered {
            assert!(reopened.err().unwrap().0.contains("digest does not match"));
            assert_eq!(
                crate::store_file::read_document(&document_path)
                    .unwrap()
                    .document,
                document
            );
        } else {
            let store = reopened.unwrap();
            let snapshot = store.read_snapshot().unwrap();
            assert_eq!(snapshot.revision.get(), 1);
            assert_eq!(snapshot.values.tui, prepared.tui);
            let replay = store
                .apply(ConfigCommandRequest {
                    command_id: CommandId::new("legacy-pending").unwrap(),
                    expected_revision: ConfigRevision::INITIAL,
                    command,
                })
                .unwrap();
            assert_eq!(replay.disposition, ConfigCommandDisposition::Replayed);
            assert_eq!(replay.revision, snapshot.revision);
        }
        let _ = std::fs::remove_file(staged);
        remove_config_files(&path);
    }
}

#[test]
fn tool_mode_defaults_to_direct_and_updates_durably() {
    let database_path = config_path("tool-mode");
    let store = ConfigStore::open(&database_path).unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.tool_mode,
        ash_protocol::ToolMode::Direct
    );
    assert_eq!(
        store.read_snapshot().unwrap().values.grep_backend,
        GrepBackend::Tgrep
    );

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-code-mode-only").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                execution: Patch::Missing,
                trace: Patch::Missing,
                context: Patch::Missing,
                advisor: Default::default(),
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                model: Patch::Missing,
                model_reasoning_effort: Patch::Missing,
                approval_review_model: Patch::Missing,
                thread_title_model: Patch::Missing,
                thread_recap_model: Patch::Missing,
                thread_recap_enabled: Patch::Missing,
                code_review_model: Patch::Missing,
                commit_message_model: Patch::Missing,
                commit_message_enabled: Patch::Missing,
                commit_message_instructions: Patch::Missing,
                tool_mode: Patch::Value(ash_protocol::ToolMode::CodeModeOnly),
                grep_backend: Patch::Value(GrepBackend::Tgrep),
                git: Patch::Missing,
                worktrees: None,
                gui: Patch::Missing,
                tui: Patch::Missing,
            }),
        })
        .unwrap();

    assert_eq!(
        store.read_snapshot().unwrap().values.tool_mode,
        ash_protocol::ToolMode::CodeModeOnly
    );
    assert_eq!(
        store.read_snapshot().unwrap().values.grep_backend,
        GrepBackend::Tgrep
    );
    let persisted = persisted_config_document(&database_path);
    assert!(!persisted.contains("[gui]"));
    drop(store);
    remove_config_files(&database_path);
}

#[test]
fn tui_section_is_persisted_in_the_tui_table() {
    let path = config_path("tui-theme");
    let store = ConfigStore::open(&path).unwrap();

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-tui-theme").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                tui: Patch::Value(BTreeMap::from([(
                    "theme".into(),
                    serde_json::json!("ash-code-light"),
                )])),
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();

    assert_eq!(
        store.read_snapshot().unwrap().values.tui["theme"],
        serde_json::json!("ash-code-light")
    );
    let document = persisted_config_document(&path);
    assert!(document.contains("[tui]\n"));
    assert!(document.contains("theme = \"ash-code-light\""));
    remove_config_files(&path);
}

#[test]
fn tui_section_values_are_not_interpreted_by_the_backend() {
    let path = config_path("opaque-tui-theme");
    let store = ConfigStore::open(&path).unwrap();

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-frontend-owned-theme").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                tui: Patch::Value(BTreeMap::from([(
                    "theme".into(),
                    serde_json::json!("Not A Theme"),
                )])),
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();

    assert_eq!(
        store.read_snapshot().unwrap().values.tui["theme"],
        serde_json::json!("Not A Theme")
    );
    remove_config_files(&path);
}

#[test]
fn shared_semantic_models_respect_domain_overrides_and_codebase_opt_out() {
    let mut document: UserConfigDocument = toml::from_str(
        r#"
[connections.ollama]
provider = "ollama"
connection = "ollama"

[semantic]
embeddingModel = { provider = "ollama", model = "shared" }

[toolSearch]
mode = "hybridEmbedding"
"#,
    )
    .unwrap();
    document.validate().unwrap();
    let shared = document.semantic.clone().unwrap();
    let resolved = ResolvedConfig::from(&document);
    assert_eq!(resolved.codebase.models.as_ref(), Some(&shared));
    assert_eq!(
        resolved.tool_search.embedding_model.as_ref(),
        Some(&shared.embedding_model)
    );

    let specific = model_ref("ollama", "specific");
    document.codebase.models = Some(CodebaseModelSelection {
        embedding_model: specific.clone(),
        rerank_model: None,
    });
    document.tool_search.embedding_model = Some(specific.clone());
    let resolved = ResolvedConfig::from(&document);
    assert_eq!(resolved.codebase.models.unwrap().embedding_model, specific);
    assert_eq!(resolved.tool_search.embedding_model, Some(specific));
    assert_eq!(resolved.semantic.as_ref(), Some(&shared));

    crate::mutation::apply_command(
        &mut document,
        &UserConfigCommand::ConfigureCodebase {
            models: None,
            automatic_context: CodebaseAutomaticContext::Off,
        },
    )
    .unwrap();
    let resolved = ResolvedConfig::from(&document);
    assert!(resolved.codebase.models.is_none());
    assert_eq!(resolved.semantic, Some(shared));
}

#[test]
fn codebase_config_persists_model_selection_without_runtime_state() {
    let models = CodebaseModelSelection {
        embedding_model: model_ref("openai-compatible", "embed-v1"),
        rerank_model: Some(model_ref("openai-compatible", "rerank-v1")),
    };
    let mut config = CodebaseConfig::default();
    config.replace_models(Some(models.clone()));
    assert_eq!(config.models, Some(models));
    config.replace_models(None);
    assert_eq!(config.models, None);
}

#[test]
fn commit_message_egress_grant_is_bound_to_dir_model_and_endpoint() {
    let dir = directory_grant_id();
    let provider = provider_id("openai-compatible");
    let mut provider_config = ModelProviderConfig::new(provider.clone());
    provider_config.base_url = Some("https://models.example.test/v1".into());
    let mut providers = BTreeMap::from([(provider.clone(), provider_config.clone())]);
    let first_model = model_ref("openai-compatible", "summary-v1");
    let second_model = model_ref("openai-compatible", "summary-v2");
    let mut config = CommitMessageConfig::default();

    config
        .authorize(dir.clone(), Some(&first_model), &providers)
        .unwrap();
    assert_eq!(
        config.authorized_model(&dir, Some(&first_model), &providers),
        Some(&first_model)
    );
    assert_eq!(
        config.authorized_model(&dir, Some(&second_model), &providers),
        None
    );

    providers.get_mut(&provider).unwrap().base_url =
        Some("https://different.example.test/v1".into());
    assert_eq!(
        config.authorized_model(&dir, Some(&first_model), &providers),
        None
    );

    providers.insert(provider, provider_config);
    config
        .authorize(dir.clone(), Some(&second_model), &providers)
        .unwrap();
    assert_eq!(
        config.authorized_model(&dir, Some(&second_model), &providers),
        Some(&second_model)
    );
    config.revoke(&dir);
    assert_eq!(
        config.authorized_model(&dir, Some(&second_model), &providers),
        None
    );
}

fn mcp_server() -> McpServerConfig {
    McpServerConfig {
        id: McpServerId::new("user:mcp:github").unwrap(),
        display_name: "GitHub".into(),
        transport: McpTransportConfig::StreamableHttp {
            url: "https://mcp.github.example".into(),
        },
        credential: McpCredentialBinding::Reference {
            credential_ref: "user:credential:github".into(),
        },
        enablement: McpServerEnablement::Disabled,
    }
}

fn skill_source() -> SkillSourceConfig {
    SkillSourceConfig {
        id: SkillSourceId::new("user:skill-source:personal").unwrap(),
        root_reference: "user:skill-root:personal".into(),
        enablement: SkillSourceEnablement::Disabled,
    }
}

fn plugin_request() -> PluginRequest {
    PluginRequest {
        plugin_id: PluginPackageId::new("acme/code-review").unwrap(),
        version: PluginVersion::new("1.2.3").unwrap(),
        enablement: PluginRequestEnablement::Disabled,
    }
}

fn hook(id: &str) -> HookConfig {
    HookConfig {
        id: HookId::new(id).unwrap(),
        event: HookEvent::BeforeTool,
        matcher: HookMatcher {
            tool_names: BTreeSet::from(["shell_command".into()]),
        },
        action: HookAction::Process {
            program: "review-hook".into(),
            args: vec!["--check".into()],
        },
        enablement: HookEnablement::Disabled,
        claude_pre_tool_use: None,
    }
}

fn built_in_skill() -> SkillId {
    SkillId::new(
        SkillSourceId::new("builtin:skill-source:ash-release").unwrap(),
        SkillName::new("skill-creator").unwrap(),
    )
}

fn dir_scope() -> DirConfigScope {
    DirConfigScope::new(directory_grant_id())
}

fn dir_document(model: Option<ModelRef>) -> DirConfigDocument {
    let namespace = format!("dir:{}", directory_grant_id());
    let mcp_id = format!("{namespace}:mcp:github");
    let skill_id = format!("{namespace}:skill-source:review");
    let mcp_server = DirMcpServerConfig {
        id: McpServerId::new(mcp_id).unwrap(),
        display_name: "Project GitHub".into(),
        transport: McpTransportConfig::Stdio {
            command: "github-mcp".into(),
            args: Vec::new(),
        },
        enablement: McpServerEnablement::Enabled,
    };
    let skill_source = SkillSourceConfig {
        id: SkillSourceId::new(skill_id).unwrap(),
        root_reference: "dir:skill-root:review".into(),
        enablement: SkillSourceEnablement::Enabled,
    };
    let plugin_id = PluginPackageId::new("acme/code-review").unwrap();
    DirConfigDocument {
        agent: DirAgentConfig {
            model,
            model_reasoning_effort: None,
        },
        mcp: DirMcpConfig {
            servers: BTreeMap::from([(mcp_server.id.clone(), mcp_server)]),
        },
        plugin_requests: DirPluginRequests {
            requests: BTreeMap::from([(
                plugin_id.clone(),
                DirPluginRequest {
                    plugin_id,
                    version: PluginVersion::new("1.2.3").unwrap(),
                    requested_scope: DirPluginRequestScope::Directory,
                },
            )]),
        },
        skills: DirSkillsConfig {
            sources: BTreeMap::from([(skill_source.id.clone(), skill_source)]),
        },
        exec_policy: DirExecPolicyConfig::default(),
    }
}

#[tokio::test]
async fn toml_authority_and_sqlite_metadata_survive_reopen() {
    let path = config_path("single-authority");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let updated = store
        .apply(update_preferences(
            "select-model",
            configured.revision.get(),
            Patch::Value(model_ref("openai", "model")),
        ))
        .unwrap();

    let reopened = ConfigStore::open(&path).unwrap();
    let snapshot = reopened.read_snapshot().unwrap();
    assert_eq!(updated.revision, ConfigRevision::new(2));
    assert_eq!(snapshot.revision, updated.revision);
    assert_eq!(snapshot.generation.get(), 2);
    assert_eq!(snapshot.values.model, Some(model_ref("openai", "model")));
    assert_eq!(
        snapshot.values.selected_provider().unwrap().provider,
        provider_id("openai")
    );
    assert!(path.with_extension("toml").exists());
    let columns: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info('config_metadata')")
            .fetch_all(&mut test_database(&path).await)
            .await
            .unwrap();
    assert!(!columns.iter().any(|column| column == "document_json"));
    remove_config_files(&path);
}

#[tokio::test]
async fn legacy_sqlite_document_is_migrated_once_into_toml() {
    let path = config_path("legacy-document-migration");
    let provider = ModelProviderConfig::new(provider_id("openai"));
    let document = UserConfigDocument {
        connections: BTreeMap::from([(connection_id("openai"), provider)]),
        ..UserConfigDocument::default()
    };
    let mut connection = test_database(&path).await;
    sqlx::raw_sql(
        "CREATE TABLE ash_schema_migrations (
                 component TEXT PRIMARY KEY,
                 version INTEGER NOT NULL
             );
             INSERT INTO ash_schema_migrations (component, version) VALUES ('config', 1);
             CREATE TABLE config_authority (
                 authority_id INTEGER PRIMARY KEY,
                 schema_version INTEGER NOT NULL,
                 revision INTEGER NOT NULL,
                 generation INTEGER NOT NULL,
                 document_json TEXT NOT NULL
             );
             CREATE TABLE config_command_receipts (
                 command_id TEXT PRIMARY KEY,
                 expected_revision INTEGER NOT NULL,
                 command_json TEXT NOT NULL,
                 result_revision INTEGER NOT NULL,
                 result_generation INTEGER NOT NULL
             );",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let mut legacy_document = serde_json::to_value(&document).unwrap();
    legacy_document
        .as_object_mut()
        .unwrap()
        .remove("languageServers");
    sqlx::query("INSERT INTO config_authority VALUES (1, 7, 7, 9, ?1)")
        .bind(serde_json::to_string(&legacy_document).unwrap())
        .execute(&mut connection)
        .await
        .unwrap();
    drop(connection);

    let blocked = path.with_extension("blocked");
    std::fs::write(&blocked, "not a directory").unwrap();
    assert!(ConfigStore::open_with_paths(&path, blocked.join("config.toml")).is_err());
    std::fs::remove_file(blocked).unwrap();

    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(|| {
                barrier.wait();
                let store = ConfigStore::open(&path).unwrap();
                let snapshot = store.read_snapshot().unwrap();
                assert_eq!(snapshot.revision, ConfigRevision::new(7));
                assert_eq!(snapshot.generation, ConfigGeneration::new(9));
                assert!(
                    snapshot
                        .values
                        .providers
                        .contains_key(&provider_id("openai"))
                );
                assert!(store.config_path().exists());
            });
        }
    });
    let old_table: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master
             WHERE type = 'table' AND name = 'config_authority'",
    )
    .fetch_one(&mut test_database(&path).await)
    .await
    .unwrap();
    assert_eq!(old_table, 0);
    remove_config_files(&path);
}

#[tokio::test]
async fn newer_database_document_schema_does_not_create_a_missing_toml() {
    let path = config_path("newer-database-document-schema");
    let store = ConfigStore::open(&path).unwrap();
    let config_path = store.config_path().to_owned();
    drop(store);
    let mut connection = test_database(&path).await;
    let newer_version = CONFIG_FILE_SCHEMA_VERSION + 1;
    sqlx::query("UPDATE config_metadata SET document_schema_version = ?1")
        .bind(newer_version)
        .execute(&mut connection)
        .await
        .unwrap();
    std::fs::remove_file(&config_path).unwrap();

    let error = ConfigStore::open(&path).err().unwrap();
    assert!(error.0.contains(&format!(
        "unsupported config document schema version {newer_version}"
    )));
    assert!(!config_path.exists());
    drop(connection);
    remove_config_files(&path);
}

#[tokio::test]
async fn additive_document_schema_upgrade_keeps_revision_and_generation() {
    let path = config_path("document-schema-upgrade");
    let config_path = path.with_extension("toml");
    std::fs::write(
        &config_path,
        toml::to_string_pretty(&UserConfigDocument::default()).unwrap(),
    )
    .unwrap();
    let mut connection = test_database(&path).await;
    sqlx::raw_sql(
        "CREATE TABLE ash_schema_migrations (
                 component TEXT PRIMARY KEY,
                 version INTEGER NOT NULL
             );
             INSERT INTO ash_schema_migrations (component, version) VALUES ('config', 2);
             CREATE TABLE config_metadata (
                 authority_id INTEGER PRIMARY KEY,
                 document_schema_version INTEGER NOT NULL,
                 revision INTEGER NOT NULL,
                 generation INTEGER NOT NULL,
                 content_digest TEXT NOT NULL
             );
             INSERT INTO config_metadata VALUES (1, 7, 7, 9, 'legacy-digest');
             CREATE TABLE config_command_receipts (
                 command_id TEXT PRIMARY KEY,
                 expected_revision INTEGER NOT NULL,
                 command_json TEXT NOT NULL,
                 result_revision INTEGER NOT NULL,
                 result_generation INTEGER NOT NULL
             );",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    drop(connection);

    let store = ConfigStore::open(&path).unwrap();
    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(snapshot.revision, ConfigRevision::new(7));
    assert_eq!(snapshot.generation, ConfigGeneration::new(9));
    let document_schema_version: u32 = sqlx::query_scalar(
        "SELECT document_schema_version FROM config_metadata WHERE authority_id = 1",
    )
    .fetch_one(&mut test_database(&path).await)
    .await
    .unwrap();
    assert_eq!(document_schema_version, CONFIG_FILE_SCHEMA_VERSION as u32);
    drop(store);
    remove_config_files(&path);
}

#[test]
fn preference_patches_preserve_missing_fields_and_clear_null_fields() {
    let path = config_path("patch-semantics");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let first = store
        .apply(update_preferences(
            "initial",
            configured.revision.get(),
            Patch::Value(model_ref("openai", "model")),
        ))
        .unwrap();
    store
        .apply(update_preferences(
            "clear-model",
            first.revision.get(),
            Patch::Null,
        ))
        .unwrap();

    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(snapshot.values.model, None);
    remove_config_files(&path);
}

#[test]
fn directory_grant_commands_persist_user_owned_decisions() {
    let path = config_path("dir-permissions");
    let store = ConfigStore::open(&path).unwrap();
    let dir = directory_grant_id();
    let display_path = std::path::PathBuf::from("/tmp/ash-dir-permissions");
    let permissions = Permissions::new([Permission::ReadFiles, Permission::SearchFiles]);
    let configured = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("set-dir-permissions").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.clone(),
                permissions: permissions.clone(),
                display_path: Some(display_path.clone()),
            },
        })
        .unwrap();

    assert_eq!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .explicit_permissions_for(&dir),
        Some(&permissions)
    );
    assert_eq!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .path_for(&dir),
        Some(display_path.as_path())
    );
    assert!(persisted_config_document(&path).contains("[directoryGrants.entries]"));

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("forget-dir-permissions").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::ForgetDirectoryGrant { dir: dir.clone() },
        })
        .unwrap();
    assert_eq!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .explicit_permissions_for(&dir),
        None
    );
    assert_eq!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .path_for(&dir),
        None
    );
    remove_config_files(&path);
}

#[test]
fn model_effort_round_trips_per_identity_and_clearing_one_preserves_the_others() {
    use ash_protocol::ReasoningEffort;
    let path = config_path("model-efforts");
    let first = model_ref("openai", "gpt-6-sol");
    let second = model_ref("openai", "gpt-6.1-sol");
    let third = model_ref("kimi", "kimi-k3");
    let select = |revision, model: &ModelRef, effort, expected| {
        let store = ConfigStore::open(&path).unwrap();
        let mut request = update_preferences(
            &format!("select-{revision}"),
            revision,
            Patch::Value(model.clone()),
        );
        let UserConfigCommand::UpdatePreferences(update) = &mut request.command else {
            unreachable!()
        };
        update.model_reasoning_effort = effort;
        store.apply(request).unwrap();
        let snapshot = store.read_snapshot().unwrap();
        assert_eq!(snapshot.values.model.as_ref(), Some(model));
        assert_eq!(snapshot.values.model_reasoning_effort, expected);
    };
    select(
        0,
        &first,
        Patch::Value(ReasoningEffort::None),
        Some(ReasoningEffort::None),
    );
    select(1, &second, Patch::Missing, None);
    select(
        2,
        &second,
        Patch::Value(ReasoningEffort::ExtraHigh),
        Some(ReasoningEffort::ExtraHigh),
    );
    select(3, &third, Patch::Missing, None);
    select(4, &first, Patch::Missing, Some(ReasoningEffort::None));
    select(5, &first, Patch::Null, None);
    select(6, &second, Patch::Missing, Some(ReasoningEffort::ExtraHigh));
    select(7, &first, Patch::Missing, None);
    remove_config_files(&path);
}

#[test]
fn built_in_model_can_be_selected_before_any_connection_is_configured() {
    let path = config_path("selected-provider");
    let store = ConfigStore::open(&path).unwrap();
    store
        .apply(update_preferences(
            "select-model",
            0,
            Patch::Value(model_ref("openai", "gpt-6-astra")),
        ))
        .unwrap();
    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(
        snapshot.values.model,
        Some(model_ref("openai", "gpt-6-astra"))
    );
    assert!(snapshot.values.connections.is_empty());
    assert!(snapshot.values.active_connections.is_empty());
    remove_config_files(&path);
}

#[test]
fn code_review_model_persists_independently_and_clears_to_current() {
    let path = config_path("code-review-model");
    let store = ConfigStore::open(&path).unwrap();
    assert!(
        store
            .read_snapshot()
            .unwrap()
            .values
            .code_review_model
            .is_none()
    );
    let configured = configure_provider(&store, 0, "openai");
    let chat_model = model_ref("openai", "gpt-6-astra");
    let review_model = crate::TaskModelSelection {
        model: model_ref("openai", "gpt-6.1-sol"),
        reasoning_effort: Some(ash_protocol::ReasoningEffort::High),
    };
    let selected = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("code-review-model").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model: Patch::Value(chat_model.clone()),
                code_review_model: Patch::Value(review_model.clone()),
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();
    let restored = ConfigStore::open(&path).unwrap().read_snapshot().unwrap();
    assert_eq!(
        restored.values.code_review_model,
        Some(review_model.clone())
    );
    assert_eq!(restored.values.model, Some(chat_model.clone()));
    assert_eq!(
        restored.values.approval_review_model,
        ApprovalReviewModelSelection::Automatic
    );
    assert!(
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("stale-code-review-model").unwrap(),
                expected_revision: configured.revision,
                command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                    code_review_model: Patch::Null,
                    ..PreferencesUpdate::default()
                }),
            })
            .is_err()
    );
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("clear-code-review-model").unwrap(),
            expected_revision: selected.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                code_review_model: Patch::Null,
                ..PreferencesUpdate::default()
            }),
        })
        .unwrap();
    let cleared = store.read_snapshot().unwrap();
    assert_eq!(cleared.values.code_review_model, None);
    assert_eq!(cleared.values.model, Some(chat_model));
    remove_config_files(&path);
}

#[test]
fn approval_review_model_is_explicit_and_keeps_its_provider_configured() {
    let path = config_path("approval-review-model");
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.approval_review_model,
        ApprovalReviewModelSelection::Automatic
    );

    let configured = configure_provider(&store, 0, "openai");
    let selected = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-review-model").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                execution: Patch::Missing,
                trace: Patch::Missing,
                context: Patch::Missing,
                advisor: Default::default(),
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                model: Patch::Missing,
                model_reasoning_effort: Patch::Missing,
                thread_title_model: Patch::Missing,
                thread_recap_model: Patch::Missing,
                thread_recap_enabled: Patch::Missing,
                code_review_model: Patch::Missing,
                commit_message_model: Patch::Missing,
                commit_message_enabled: Patch::Missing,
                commit_message_instructions: Patch::Missing,
                tool_mode: Patch::Missing,
                grep_backend: Patch::Missing,
                git: Patch::Missing,
                worktrees: None,
                gui: Patch::Missing,
                tui: Patch::Missing,
                approval_review_model: Patch::Value(ApprovalReviewModelSelection::Explicit {
                    model: model_ref("openai", "codex-auto-review"),
                    connection: None,
                    reasoning_effort: Some(ash_protocol::ReasoningEffort::Low),
                }),
            }),
        })
        .unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.approval_review_model,
        ApprovalReviewModelSelection::Explicit {
            model: model_ref("openai", "codex-auto-review"),
            connection: None,
            reasoning_effort: Some(ash_protocol::ReasoningEffort::Low),
        }
    );

    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("remove-review-provider").unwrap(),
            expected_revision: selected.revision,
            command: UserConfigCommand::RemoveConnection {
                connection: connection_id("openai"),
            },
        })
        .unwrap();
    assert!(
        !store
            .read_snapshot()
            .unwrap()
            .values
            .providers
            .contains_key(&provider_id("openai"))
    );
    remove_config_files(&path);
}

#[test]
fn automatic_approval_review_follows_the_selected_model_provider() {
    let resolved = ResolvedConfig {
        model: Some(model_ref("anthropic", "claude-main")),
        providers: BTreeMap::from([(
            provider_id("anthropic"),
            ModelProviderConfig::new(provider_id("anthropic")),
        )]),
        ..ResolvedConfig::default()
    };

    assert_eq!(
        resolved
            .selected_approval_review_provider()
            .map(|provider| provider.provider.clone()),
        Some(provider_id("anthropic"))
    );
    assert_eq!(
        resolved
            .resolve_approval_review_model(&ProviderConfigRegistry::builtin())
            .unwrap(),
        model_ref("anthropic", "claude-main")
    );
}

#[test]
fn automatic_review_uses_connection_defaults_without_inheriting_agent_effort() {
    for (connection, expected) in [
        ("openai", "gpt-6-luna"),
        ("chatgpt-subscription", "codex-auto-review"),
    ] {
        let provider = ModelProviderConfig::for_connection(connection_id(connection));
        let resolved = ResolvedConfig {
            model: Some(model_ref("openai", "gpt-6-astra")),
            model_reasoning_effort: Some(ash_protocol::ReasoningEffort::High),
            providers: BTreeMap::from([(provider_id("openai"), provider)]),
            ..Default::default()
        };
        let review = resolved
            .resolve_approval_review_config(&ProviderConfigRegistry::builtin())
            .unwrap();
        assert_eq!(review.model, Some(model_ref("openai", expected)));
        assert_eq!(
            review.model_reasoning_effort,
            Some(ash_protocol::ReasoningEffort::Low)
        );
        assert_eq!(
            review.selected_provider().unwrap().connection,
            connection_id(connection)
        );
        assert_eq!(resolved.model, Some(model_ref("openai", "gpt-6-astra")));
        assert_eq!(
            resolved.model_reasoning_effort,
            Some(ash_protocol::ReasoningEffort::High)
        );
    }
}

#[test]
fn explicit_review_freezes_its_connection_and_effort_independently() {
    let api = ModelProviderConfig::for_connection(connection_id("openai"));
    let subscription = ModelProviderConfig::for_connection(connection_id("chatgpt-subscription"));
    let resolved = ResolvedConfig {
        model: Some(model_ref("openai", "gpt-6-astra")),
        approval_review_model: ApprovalReviewModelSelection::Explicit {
            model: model_ref("openai", "gpt-6-luna"),
            connection: Some(connection_id("openai")),
            reasoning_effort: Some(ash_protocol::ReasoningEffort::Medium),
        },
        providers: BTreeMap::from([(provider_id("openai"), subscription.clone())]),
        connections: BTreeMap::from([
            (api.connection.clone(), api),
            (subscription.connection.clone(), subscription),
        ]),
        ..Default::default()
    };
    let review = resolved
        .resolve_approval_review_config(&ProviderConfigRegistry::builtin())
        .unwrap();
    assert_eq!(
        review.selected_provider().unwrap().connection,
        connection_id("openai")
    );
    assert_eq!(review.model, Some(model_ref("openai", "gpt-6-luna")));
    assert_eq!(
        review.model_reasoning_effort,
        Some(ash_protocol::ReasoningEffort::Medium)
    );
    assert_eq!(
        resolved.selected_provider().unwrap().connection,
        connection_id("chatgpt-subscription")
    );
    assert_eq!(serde_json::from_value::<ApprovalReviewModelSelection>(serde_json::json!({"type":"explicit", "model":{"provider":"openai","model":"gpt-6-luna"}})).unwrap(), ApprovalReviewModelSelection::Explicit { model: model_ref("openai", "gpt-6-luna"), connection: None, reasoning_effort: None });
}

#[test]
fn unknown_provider_connection_cannot_be_saved_or_configured() {
    let path = config_path("unknown-provider-connection");
    let store = ConfigStore::open(&path).unwrap();
    let before = store.read_snapshot().unwrap();
    let config = ModelProviderConfig::new(provider_id("unknown-provider"));
    for (index, command) in [
        UserConfigCommand::SaveConnection {
            connection: config.connection.clone(),
            config: config.clone(),
        },
        UserConfigCommand::ConfigureConnection {
            connection: config.connection.clone(),
            config: config.clone(),
        },
    ]
    .into_iter()
    .enumerate()
    {
        let error = store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new(format!("unknown-provider-{index}")).unwrap(),
                expected_revision: before.revision,
                command,
            })
            .unwrap_err();
        assert!(matches!(error, ConfigCommandError::Config(_)));
        assert_eq!(store.read_snapshot().unwrap(), before);
    }
    let mut document = UserConfigDocument::default();
    document
        .connections
        .insert(config.connection.clone(), config);
    assert!(document.validate().is_err());
    drop(store);
    remove_config_files(&path);
}

#[test]
fn provider_entries_validate_their_key_and_static_settings() {
    let path = config_path("provider-validation");
    let store = ConfigStore::open(&path).unwrap();
    let error = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("bad-provider").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: connection_id("openai"),
                config: ModelProviderConfig {
                    model_acceleration: Default::default(),
                    ultra_models: Default::default(),
                    disabled_acceleration_options: Default::default(),
                    connection: connection_id("anthropic"),
                    custom: None,
                    provider: provider_id("anthropic"),
                    base_url: Some("file:///tmp/provider".into()),
                    max_output_tokens: Some(0),
                    model_context: BTreeMap::new(),
                },
            },
        })
        .unwrap_err();

    assert!(matches!(error, ConfigCommandError::Config(_)));
    assert_eq!(
        store.read_snapshot().unwrap().revision,
        ConfigRevision::INITIAL
    );
    remove_config_files(&path);
}

#[tokio::test]
async fn command_replay_returns_its_original_revision_without_copying_a_snapshot() {
    let path = config_path("command-replay");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let first = update_preferences(
        "first",
        configured.revision.get(),
        Patch::Value(model_ref("openai", "model-a")),
    );
    let first_result = store.apply(first.clone()).unwrap();
    let second = store
        .apply(update_preferences(
            "second",
            first_result.revision.get(),
            Patch::Value(model_ref("openai", "model-b")),
        ))
        .unwrap();

    let replayed = ConfigStore::open(&path).unwrap().apply(first).unwrap();
    assert_eq!(first_result.disposition, ConfigCommandDisposition::Updated);
    assert_eq!(replayed.disposition, ConfigCommandDisposition::Replayed);
    assert_eq!(replayed.revision, first_result.revision);
    assert_eq!(second.revision, ConfigRevision::new(3));
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(model_ref("openai", "model-b"))
    );

    let receipt_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM config_command_receipts")
        .fetch_one(&mut test_database(&path).await)
        .await
        .unwrap();
    assert_eq!(receipt_count, 3);
    remove_config_files(&path);
}

#[tokio::test]
async fn config_command_reopens_after_a_failure_on_either_side_of_the_toml_replace() {
    let path = config_path("recover-command");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let original = std::fs::read(store.config_path()).unwrap();
    let request = update_preferences(
        "interrupted",
        configured.revision.get(),
        Patch::Value(model_ref("openai", "model-a")),
    );
    let mut database = test_database(&path).await;

    sqlx::raw_sql(
        "CREATE TRIGGER reject_receipt BEFORE INSERT ON config_command_receipts
         BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;",
    )
    .execute(&mut database)
    .await
    .unwrap();
    assert!(store.apply(request.clone()).is_err());
    assert_eq!(std::fs::read(store.config_path()).unwrap(), original);
    sqlx::raw_sql(
        "DROP TRIGGER reject_receipt;
         CREATE TRIGGER reject_metadata BEFORE UPDATE ON config_metadata
         BEGIN SELECT RAISE(ABORT, 'metadata failed'); END;",
    )
    .execute(&mut database)
    .await
    .unwrap();
    assert!(store.apply(request.clone()).is_err());
    assert_ne!(std::fs::read(store.config_path()).unwrap(), original);
    assert_eq!(store.committed_snapshot().revision, configured.revision);
    drop(store);
    sqlx::raw_sql("DROP TRIGGER reject_metadata")
        .execute(&mut database)
        .await
        .unwrap();
    drop(database);

    let store = ConfigStore::open(&path).unwrap();
    let replay = store.apply(request).unwrap();
    assert_eq!(replay.disposition, ConfigCommandDisposition::Replayed);
    assert_eq!(replay.revision, configured.revision.next());
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(model_ref("openai", "model-a"))
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn no_op_command_keeps_the_resolved_snapshot_generation() {
    let path = config_path("no-op-generation");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let first = store
        .apply(update_preferences(
            "set-model",
            configured.revision.get(),
            Patch::Value(model_ref("openai", "model")),
        ))
        .unwrap();
    let no_op = store
        .apply(update_preferences(
            "set-model-again",
            first.revision.get(),
            Patch::Value(model_ref("openai", "model")),
        ))
        .unwrap();

    assert_eq!(no_op.disposition, ConfigCommandDisposition::Updated);
    assert_eq!(no_op.revision, first.revision);
    assert_eq!(no_op.generation, first.generation);
    assert_eq!(store.read_snapshot().unwrap().generation, first.generation);
    remove_config_files(&path);
}

#[tokio::test]
async fn committed_changes_publish_after_the_sqlite_snapshot_advances() {
    let path = config_path("change-subscription");
    let store = ConfigStore::open(&path).unwrap();
    let mut changes = store.subscribe_changes();
    let configured = configure_provider(&store, 0, "openai");
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), changes.recv()).await;
    let changed = store
        .apply(update_preferences(
            "set-model-and-notify",
            configured.revision.get(),
            Patch::Value(model_ref("openai", "model")),
        ))
        .unwrap();
    let notification = tokio::time::timeout(std::time::Duration::from_secs(1), changes.recv())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(notification.revision, changed.revision);
    assert_eq!(notification.generation, changed.generation);
    assert_eq!(
        store.committed_snapshot().values.model,
        Some(model_ref("openai", "model"))
    );
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(model_ref("openai", "model"))
    );
    remove_config_files(&path);
}

#[tokio::test]
async fn changes_committed_by_another_connection_publish_to_local_subscribers() {
    let path = config_path("cross-connection-subscription");
    let observing_store = ConfigStore::open(&path).unwrap();
    let writing_store = ConfigStore::open(&path).unwrap();
    let mut changes = observing_store.subscribe_changes();

    let changed = configure_provider(&writing_store, 0, "openai");
    let notification = tokio::time::timeout(std::time::Duration::from_secs(2), changes.recv())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(notification.revision, changed.revision);
    assert_eq!(notification.generation, changed.generation);
    assert_eq!(
        observing_store.committed_snapshot().values.providers.len(),
        1
    );
    drop(writing_store);
    drop(observing_store);
    remove_config_files(&path);
}

#[test]
fn cached_config_parse_observes_same_length_edits_and_invalid_toml() {
    let path = config_path("cached-config-edit");
    let store = ConfigStore::open(&path).unwrap();
    let file = store.config_path();
    let source = std::fs::read_to_string(file).unwrap();
    let modified = std::fs::metadata(file).unwrap().modified().unwrap();
    let initial = store.read_snapshot().unwrap();
    assert_eq!(store.read_snapshot().unwrap().revision, initial.revision);
    let invalid = source.replacen("=", "!", 1);
    assert_ne!(source, invalid);
    std::fs::write(file, invalid).unwrap();
    std::fs::File::options()
        .write(true)
        .open(file)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert!(store.read_snapshot().is_err());
    std::fs::write(file, source).unwrap();
    assert_eq!(store.read_snapshot().unwrap().revision, initial.revision);
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn valid_external_toml_edits_advance_revision_and_publish() {
    let path = config_path("external-toml-edit");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let mut changes = store.subscribe_changes();
    let config_path = store.config_path().to_path_buf();
    let mut document =
        crate::document_migration::decode(&std::fs::read_to_string(&config_path).unwrap())
            .unwrap()
            .document;
    document.agent.model = Some(model_ref("openai", "external-model"));
    std::fs::write(
        &config_path,
        crate::document_migration::encode(&document).unwrap(),
    )
    .unwrap();

    let change = tokio::time::timeout(std::time::Duration::from_secs(2), changes.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(change.revision, configured.revision.next());
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        Some(model_ref("openai", "external-model"))
    );
    document.agent.model = Some(model_ref("openai", "external-nextx"));
    crate::store_file::write_document(&config_path, &document).unwrap();
    let next = tokio::time::timeout(std::time::Duration::from_secs(2), changes.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(next.revision, change.revision.next());
    assert_eq!(
        store.committed_snapshot().values.model,
        Some(model_ref("openai", "external-nextx"))
    );
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn external_migration_waits_for_the_config_writer_even_if_the_values_match() {
    use sqlx::Connection;

    let path = config_path("external-migration-write-lock");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let current = persisted_config_document(&path);
    let legacy = current.replacen(
        &format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}"),
        "schemaVersion = 12",
        1,
    );
    assert_ne!(legacy, current);

    let mut writer = test_database(&path).await;
    let mut observer = test_database(&path).await;
    sqlx::query("PRAGMA busy_timeout = 0")
        .execute(&mut observer)
        .await
        .unwrap();
    let transaction = writer.begin_with("BEGIN IMMEDIATE").await.unwrap();
    std::fs::write(store.config_path(), &legacy).unwrap();

    let result =
        crate::store::reconcile_external_snapshot(&mut observer, store.config_path()).await;
    assert_eq!(persisted_config_document(&path), legacy);
    assert!(
        result.is_err(),
        "observer should need the writer lock to migrate the restored file"
    );
    transaction.commit().await.unwrap();

    let result = store
        .apply(update_preferences(
            "save-after-legacy-restore",
            configured.revision.get(),
            Patch::Value(model_ref("openai", "saved-model")),
        ))
        .unwrap();
    // The migration changes the file format but must not invalidate the command revision.
    assert_eq!(result.revision, configured.revision.next());
    let observed = crate::store::reconcile_external_snapshot(&mut observer, store.config_path())
        .await
        .unwrap();
    assert_eq!(observed.generation, result.generation);
    assert_eq!(
        observed.values.model,
        Some(model_ref("openai", "saved-model"))
    );
    let persisted = crate::document_migration::decode(&persisted_config_document(&path)).unwrap();
    assert!(!persisted.rewrite_required);
    assert_eq!(persisted.document.agent.model, observed.values.model);
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn invalid_external_toml_does_not_replace_the_last_valid_metadata() {
    let path = config_path("invalid-external-toml");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let accepted = store.committed_snapshot();
    let mut changes = store.subscribe_changes();
    std::fs::write(store.config_path(), "unknown = true").unwrap();

    assert!(store.read_snapshot().is_err());
    let metadata_revision: i64 =
        sqlx::query_scalar("SELECT revision FROM config_metadata WHERE authority_id = 1")
            .fetch_one(&mut test_database(&path).await)
            .await
            .unwrap();
    assert_eq!(metadata_revision as u64, configured.revision.get());
    assert_eq!(store.committed_snapshot(), accepted);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(250), changes.recv())
            .await
            .is_err()
    );
    assert_eq!(store.committed_snapshot(), accepted);
    drop(store);
    remove_config_files(&path);
}

#[test]
fn concurrent_open_installs_one_config_schema() {
    let path = config_path("concurrent-open");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
    let threads = (0..2)
        .map(|_| {
            let path = path.clone();
            let barrier = std::sync::Arc::clone(&barrier);
            std::thread::spawn(move || {
                barrier.wait();
                let store = ConfigStore::open(path).unwrap();
                store.read_snapshot().unwrap().revision
            })
        })
        .collect::<Vec<_>>();
    barrier.wait();

    for thread in threads {
        assert_eq!(thread.join().unwrap(), ConfigRevision::INITIAL);
    }
    remove_config_files(&path);
}

#[test]
fn command_rejects_stale_revisions_and_conflicting_retries() {
    let path = config_path("revision-conflict");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let first = update_preferences(
        "first",
        configured.revision.get(),
        Patch::Value(model_ref("openai", "model-a")),
    );
    store.apply(first.clone()).unwrap();

    assert_eq!(
        store
            .apply(update_preferences(
                "stale",
                configured.revision.get(),
                Patch::Value(model_ref("openai", "model-b")),
            ))
            .unwrap_err(),
        ConfigCommandError::RevisionConflict {
            expected: ConfigRevision::new(1),
            actual: ConfigRevision::new(2),
        }
    );
    assert_eq!(
        store
            .apply(update_preferences(
                "first",
                2,
                Patch::Value(model_ref("openai", "model-b")),
            ))
            .unwrap_err(),
        ConfigCommandError::CommandConflict
    );
    remove_config_files(&path);
}

#[test]
fn removing_a_subscription_leaves_the_saved_api_connection() {
    let path = config_path("remove-provider");
    let store = ConfigStore::open(&path).unwrap();
    configure_provider(&store, 0, "openai");
    let selected = configure_provider(&store, 1, "chatgpt-subscription");
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("remove-current").unwrap(),
            expected_revision: selected.revision,
            command: UserConfigCommand::RemoveConnection {
                connection: connection_id("chatgpt-subscription"),
            },
        })
        .unwrap();
    let snapshot = ConfigStore::open(&path).unwrap().read_snapshot().unwrap();
    assert_eq!(
        snapshot.values.active_connections[&provider_id("openai")],
        connection_id("openai")
    );
    assert!(
        snapshot
            .values
            .providers
            .contains_key(&provider_id("openai"))
    );
    assert!(
        snapshot
            .values
            .connections
            .contains_key(&connection_id("openai"))
    );
    assert!(snapshot.values.model.is_some());
    remove_config_files(&path);
}

#[test]
fn mcp_and_skill_declarations_are_durable_desired_config() {
    let path = config_path("mcp-and-skills");
    let store = ConfigStore::open(&path).unwrap();
    let mcp = mcp_server();
    let added_mcp = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("add-mcp").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpsertMcpServer {
                server: mcp.clone(),
            },
        })
        .unwrap();
    let source = skill_source();
    let added_source = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("add-skill-source").unwrap(),
            expected_revision: added_mcp.revision,
            command: UserConfigCommand::AddSkillSource {
                source: source.clone(),
            },
        })
        .unwrap();
    let enabled = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-mcp").unwrap(),
            expected_revision: added_source.revision,
            command: UserConfigCommand::SetMcpServerEnablement {
                server_id: mcp.id.clone(),
                enablement: McpServerEnablement::Enabled,
            },
        })
        .unwrap();

    let snapshot = ConfigStore::open(&path).unwrap().read_snapshot().unwrap();
    assert_eq!(snapshot.revision, enabled.revision);
    assert_eq!(
        snapshot.values.mcp.servers[&mcp.id].enablement,
        McpServerEnablement::Enabled
    );
    assert_eq!(
        snapshot.values.skills.sources[&source.id].root_reference,
        "user:skill-root:personal"
    );
    let persisted = persisted_config_document(&path);
    assert!(persisted.contains("credentialRef"));
    assert!(!persisted.contains("secretValue"));
    remove_config_files(&path);
}

#[test]
fn plugin_and_hook_declarations_are_durable_desired_config() {
    let path = config_path("plugin-and-hooks");
    let store = ConfigStore::open(&path).unwrap();
    let plugin = plugin_request();
    let added_plugin = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("request-plugin").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpsertPluginRequest {
                request: plugin.clone(),
            },
        })
        .unwrap();
    let hook = hook("user:hook:review");
    let added_hook = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("add-hook").unwrap(),
            expected_revision: added_plugin.revision,
            command: UserConfigCommand::UpsertHook { hook: hook.clone() },
        })
        .unwrap();
    let enabled_plugin = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-plugin-request").unwrap(),
            expected_revision: added_hook.revision,
            command: UserConfigCommand::SetPluginRequestEnablement {
                plugin_id: plugin.plugin_id.clone(),
                enablement: PluginRequestEnablement::Enabled,
            },
        })
        .unwrap();
    let enabled_hook = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-hook").unwrap(),
            expected_revision: enabled_plugin.revision,
            command: UserConfigCommand::SetHookEnablement {
                hook_id: hook.id.clone(),
                enablement: HookEnablement::Enabled,
            },
        })
        .unwrap();

    let snapshot = ConfigStore::open(&path).unwrap().read_snapshot().unwrap();
    assert_eq!(snapshot.revision, enabled_hook.revision);
    assert_eq!(
        snapshot.values.plugins.requests[&plugin.plugin_id].enablement,
        PluginRequestEnablement::Enabled
    );
    assert_eq!(
        snapshot.values.hooks.hooks[&hook.id].enablement,
        HookEnablement::Enabled
    );
    let persisted = persisted_config_document(&path);
    assert!(persisted.contains("[plugins.requests"));
    assert!(!persisted.contains("[hooks"));
    assert!(
        std::fs::read_to_string(store.hooks_path())
            .unwrap()
            .contains("[\"user:hook:review\"]")
    );
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn standalone_hook_edits_publish_without_rewriting_user_settings() {
    let tmp = config_path("hook-edits").with_extension("");
    std::fs::create_dir(&tmp).unwrap();
    let path = tmp.join("config.toml");
    let source = format!(
        "schemaVersion = {}\n# User settings stay intact.\n",
        crate::document_migration::CURRENT_FILE_SCHEMA_VERSION
    );
    std::fs::write(&path, &source).unwrap();
    let hooks_path = tmp.join("hooks.toml");
    let hook = hook("user:hook:review");
    let hooks = HooksConfig {
        hooks: BTreeMap::from([(hook.id.clone(), hook.clone())]),
        ..HooksConfig::default()
    };
    crate::store_file::write_hooks(&hooks_path, &hooks).unwrap();
    let store = ConfigStore::open_with_paths(tmp.join("state.sqlite3"), &path).unwrap();
    assert_eq!(store.hooks_path(), hooks_path);
    assert_eq!(store.read_snapshot().unwrap().values.hooks, hooks);
    assert_eq!(
        store.committed_snapshot().values.hooks.hooks[&hook.id],
        hook
    );

    let mut changes = store.subscribe_changes();
    std::fs::write(&hooks_path, "").unwrap();
    let change = tokio::time::timeout(std::time::Duration::from_secs(3), changes.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(change.revision, ConfigRevision::INITIAL.next());
    assert!(store.committed_snapshot().values.hooks.hooks.is_empty());
    assert!(store.read_snapshot().unwrap().values.hooks.hooks.is_empty());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);
    drop(store);
    std::fs::remove_dir_all(tmp).unwrap();
}

#[test]
fn user_config_rejects_embedded_hook_tables() {
    let source = format!(
        "schemaVersion = {}\n[hooks]\n",
        crate::document_migration::CURRENT_FILE_SCHEMA_VERSION
    );
    let error = crate::document_migration::decode(&source).err().unwrap();
    assert!(error.to_string().contains("unknown field `hooks`"));
}

#[test]
fn project_hooks_load_only_the_namespaced_standalone_document() {
    let tmp = config_path("project-hooks").with_extension("");
    std::fs::create_dir_all(tmp.join(".ash")).unwrap();
    let dir = ash_file_access::Dir::open_local(&tmp).unwrap();
    let path = dir.canonical_path().join(".ash/config.toml");
    let hooks_path = dir.canonical_path().join(PROJECT_HOOKS_PATH);
    let project_hook = hook(&format!("dir:{}:hook:review", dir.id()));
    let hooks = HooksConfig {
        hooks: BTreeMap::from([(project_hook.id.clone(), project_hook)]),
        ..HooksConfig::default()
    };

    std::fs::write(&path, "[hooks]\n").unwrap();
    let error = DirConfigStore::open(&path, DirConfigScope::new(dir.id()))
        .read_document()
        .unwrap_err();
    assert!(error.to_string().contains("unknown field `hooks`"));
    let empty = read_project_hooks(&dir).unwrap();
    assert_eq!(empty.path, hooks_path);
    assert_eq!(empty.hooks, HooksConfig::default());

    std::fs::write(&hooks_path, toml::to_string_pretty(&hooks.hooks).unwrap()).unwrap();
    let standalone = read_project_hooks(&dir).unwrap();
    assert_eq!(standalone.path, hooks_path);
    assert_eq!(standalone.hooks, hooks);

    let foreign = hook("dir:other:hook:review");
    std::fs::write(
        &hooks_path,
        toml::to_string_pretty(&BTreeMap::from([(foreign.id.clone(), foreign)])).unwrap(),
    )
    .unwrap();
    assert!(
        read_project_hooks(&dir)
            .unwrap_err()
            .to_string()
            .contains("namespace")
    );
    drop(dir);
    std::fs::remove_dir_all(tmp).unwrap();
}

#[test]
fn project_hook_edit_preserves_comments_and_supports_implicit_disablement() {
    let root = config_path("project-hook-edit").with_extension("");
    std::fs::create_dir_all(root.join(".ash")).unwrap();
    let dir = ash_file_access::Dir::open_local(&root).unwrap();
    let path = root.join(PROJECT_HOOKS_PATH);
    let id = HookId::new(format!("dir:{}:hook:review", dir.id())).unwrap();
    let template = format!(
        "# project hooks\n[\"{id}\"]\nid = \"{id}\"\nevent = \"preToolUse\"\n{{enablement}}\n[\"{id}\".action]\ntype = \"process\"\nprogram = \"review\"",
    );
    let source = template.replace(
        "{enablement}",
        "enablement = \"disabled\" # keep the comment",
    );
    std::fs::write(&path, &source).unwrap();
    let document = read_project_hooks(&dir).unwrap();
    assert_eq!(document.source(), source);
    assert_eq!(
        document
            .edit_enablement(&id, HookEnablement::Disabled)
            .unwrap(),
        None
    );
    let enabled = document
        .edit_enablement(&id, HookEnablement::Enabled)
        .unwrap()
        .unwrap();
    assert_eq!(
        enabled.trim_end_matches('\n'),
        source.replace("\"disabled\"", "\"enabled\"")
    );
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);

    let implicit = template.replace("{enablement}", "# The default is disabled.");
    std::fs::write(&path, implicit).unwrap();
    let enabled = read_project_hooks(&dir)
        .unwrap()
        .edit_enablement(&id, HookEnablement::Enabled)
        .unwrap()
        .unwrap();
    assert!(enabled.contains("# The default is disabled."));
    std::fs::write(&path, enabled).unwrap();
    assert_eq!(
        read_project_hooks(&dir).unwrap().hooks.hooks[&id].enablement,
        HookEnablement::Enabled
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn plugin_and_hook_commands_reject_missing_targets_and_unsafe_shapes() {
    assert!(PluginVersion::new("latest").is_err());
    assert!(HookId::new("review").is_err());

    let path = config_path("plugin-hook-validation");
    let store = ConfigStore::open(&path).unwrap();
    let missing_plugin = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-missing-plugin").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetPluginRequestEnablement {
                plugin_id: PluginPackageId::new("acme/review").unwrap(),
                enablement: PluginRequestEnablement::Enabled,
            },
        })
        .unwrap_err();
    assert!(matches!(missing_plugin, ConfigCommandError::Config(_)));

    let invalid_hook = HookConfig {
        id: HookId::new("user:hook:complete").unwrap(),
        event: HookEvent::TurnCompleted,
        matcher: HookMatcher {
            tool_names: BTreeSet::from(["shell_command".into()]),
        },
        action: HookAction::Process {
            program: "notify".into(),
            args: Vec::new(),
        },
        enablement: HookEnablement::Enabled,
        claude_pre_tool_use: None,
    };
    let error = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("invalid-hook").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpsertHook { hook: invalid_hook },
        })
        .unwrap_err();
    assert!(matches!(error, ConfigCommandError::Config(_)));
    drop(store);
    remove_config_files(&path);
}

#[test]
fn recipe_and_runtime_hooks_are_typed_disabled_declarations() {
    let source = r#"
["user:hook:log"]
id = "user:hook:log"
event = "postToolUseFailure"
enablement = "disabled"
["user:hook:log".action]
type = "recipe"
recipe = "logFailure"
["user:hook:data"]
id = "user:hook:data"
event = "stop"
enablement = "disabled"
["user:hook:data".action]
type = "runtime"
runtime = "python"
args = ["-c","print(1)"]
"#;
    let hooks = crate::hooks::decode_document(source, "user").unwrap();
    assert!(
        hooks
            .hooks
            .values()
            .all(|hook| hook.enablement == HookEnablement::Disabled)
    );
    let encoded = crate::hooks::encode_document(&hooks).unwrap();
    assert_eq!(
        crate::hooks::decode_document(&encoded, "user").unwrap(),
        hooks
    );
    for bad in [
        source.replace("postToolUseFailure", "stop"),
        source.replace("logFailure", "bad"),
        source.replace("python", "sh"),
        source.replace(r#"["-c","print(1)"]"#, "[]"),
    ] {
        assert!(crate::hooks::decode_document(&bad, "user").is_err());
    }
}

#[test]
fn builtin_hooks_are_opt_in_global_choices_and_keep_their_fixed_actions() {
    use ash_protocol::BuiltinHook;
    let path = config_path("builtin-hook-enablement");
    let store = ConfigStore::open(&path).unwrap();
    let choice = BuiltinHook::GitIndexCheckOnStop;
    let hook_id = HookId::new(choice.hook_id()).unwrap();
    let defaults = store.committed_snapshot().values.hooks;
    assert_eq!(defaults.builtin_declarations().count(), 3);
    assert!(
        defaults
            .builtin_declarations()
            .all(|hook| hook.enablement == HookEnablement::Disabled)
    );
    assert!(!store.hooks_path().exists());

    let change = |expected_revision, name, command| {
        store.apply(ConfigCommandRequest {
            expected_revision,
            command_id: CommandId::new(name).unwrap(),
            command,
        })
    };
    change(
        ConfigRevision::INITIAL,
        "enable-index-hook",
        UserConfigCommand::SetHookEnablement {
            hook_id: hook_id.clone(),
            enablement: HookEnablement::Enabled,
        },
    )
    .unwrap();
    let committed = store.committed_snapshot();
    let hooks_file = std::fs::read_to_string(store.hooks_path()).unwrap();
    assert!(hooks_file.contains("enabledBuiltins"));
    assert!(!hooks_file.contains("builtin:hook:"));
    assert_eq!(committed.values.hooks.enabled_builtins, [choice].into());
    assert!(
        committed
            .values
            .hooks
            .builtin_declarations()
            .any(|hook| hook.id == hook_id && hook.enablement == HookEnablement::Enabled)
    );
    assert!(crate::hooks::decode_document(&hooks_file, "dir:fixture").is_err());
    assert!(
        change(
            committed.revision,
            "remove-builtin",
            UserConfigCommand::RemoveHook { hook_id }
        )
        .is_err()
    );
    assert!(
        change(
            committed.revision,
            "pause-builtin-event",
            UserConfigCommand::SetHookEventEnablement {
                event: choice.event(),
                enablement: HookEnablement::Disabled,
            }
        )
        .is_ok()
    );
    drop(store);

    let reopened = ConfigStore::open(&path).unwrap();
    let config = reopened.committed_snapshot().values.hooks;
    assert_eq!(config.enabled_builtins, [choice].into());
    assert!(config.paused_events.contains(&choice.event()));
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn per_skill_enablement_is_durable_and_enabled_removes_the_override() {
    let path = config_path("skill-enablement");
    let store = ConfigStore::open(&path).unwrap();
    let skill_id = built_in_skill();
    let disabled = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("disable-built-in-skill").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetSkillEnablement {
                skill_id: skill_id.clone(),
                enablement: SkillEnablement::Disabled,
            },
        })
        .unwrap();

    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(
        reopened
            .read_snapshot()
            .unwrap()
            .values
            .skills
            .skill_enablement(&skill_id),
        SkillEnablement::Disabled
    );
    reopened
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-built-in-skill").unwrap(),
            expected_revision: disabled.revision,
            command: UserConfigCommand::SetSkillEnablement {
                skill_id: skill_id.clone(),
                enablement: SkillEnablement::Enabled,
            },
        })
        .unwrap();

    let skills = ConfigStore::open(&path)
        .unwrap()
        .read_snapshot()
        .unwrap()
        .values
        .skills;
    assert_eq!(skills.skill_enablement(&skill_id), SkillEnablement::Enabled);
    assert!(skills.enablement.is_empty());
    remove_config_files(&path);
}

#[test]
fn mcp_and_skill_declarations_reject_invalid_identity_or_missing_target() {
    assert!(McpServerId::new("github").is_err());
    assert!(SkillSourceId::new("personal").is_err());

    let path = config_path("mcp-and-skills-validation");
    let store = ConfigStore::open(&path).unwrap();
    let error = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-missing-mcp").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetMcpServerEnablement {
                server_id: McpServerId::new("user:mcp:missing").unwrap(),
                enablement: McpServerEnablement::Enabled,
            },
        })
        .unwrap_err();

    assert!(matches!(error, ConfigCommandError::Config(_)));
    assert_eq!(
        store.read_snapshot().unwrap().revision,
        ConfigRevision::INITIAL
    );
    remove_config_files(&path);
}

#[test]
fn dir_document_is_namespaced_and_cannot_bind_credentials() {
    let path = dir_config_path("declared-intent");
    std::fs::write(
        &path,
        toml::to_string_pretty(&dir_document(Some(model_ref("openai", "gpt-5.6")))).unwrap(),
    )
    .unwrap();

    let scope = dir_scope();
    let document = DirConfigStore::open(&path, scope).read_document().unwrap();
    assert_eq!(document.mcp.servers.len(), 1);
    assert_eq!(document.skills.sources.len(), 1);
    assert_eq!(document.plugin_requests.requests.len(), 1);
    assert_eq!(
        document
            .plugin_requests
            .requests
            .values()
            .next()
            .unwrap()
            .version
            .to_string(),
        "1.2.3"
    );
    remove_config_files(&path);
}

#[test]
fn dir_document_rejects_foreign_namespace_and_unknown_fields() {
    let path = dir_config_path("invalid");
    let scope = dir_scope();
    std::fs::write(
        &path,
        r#"
[mcp.servers."dir:other:mcp:github"]
id = "dir:other:mcp:github"
displayName = "Other GitHub"
enablement = "disabled"

[mcp.servers."dir:other:mcp:github".transport]
type = "stdio"
command = "github-mcp"
args = []
"#,
    )
    .unwrap();
    assert!(
        DirConfigStore::open(&path, scope.clone())
            .read_document()
            .is_err()
    );

    std::fs::write(&path, "unknown = true").unwrap();
    assert!(
        DirConfigStore::open(&path, scope.clone())
            .read_document()
            .is_err()
    );

    std::fs::write(
        &path,
        format!(
            "[workspaceTrust.roots]\n\"{}\" = \"trusted\"\n",
            directory_grant_id()
        ),
    )
    .unwrap();
    assert!(
        DirConfigStore::open(&path, scope.clone())
            .read_document()
            .is_err()
    );

    remove_config_files(&path);
}

#[test]
fn dir_document_requires_current_model_names_without_rewriting_the_file() {
    let path = dir_config_path("model-names");
    let scope = dir_scope();
    let source = "[agent]\npreferredReasoningEffort = 'high'\n";
    std::fs::write(&path, source).unwrap();

    assert!(DirConfigStore::open(&path, scope).read_document().is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn dir_resolution_overrides_only_a_user_configured_model_provider() {
    let path = config_path("dir-resolution");
    let store = ConfigStore::open(&path).unwrap();
    configure_provider(&store, 0, "openai");
    let user = store.read_snapshot().unwrap();
    let scope = dir_scope();
    let document = dir_document(Some(model_ref("openai", "gpt-6-astra")));

    let resolved = resolve_scoped_config(
        &user,
        Some(DirConfigInput::new(
            &scope,
            DirConfigRevision::new(7),
            &document,
        )),
    )
    .unwrap();

    assert_eq!(resolved.user_revision, user.revision);
    assert_eq!(resolved.dir_revision, Some(DirConfigRevision::new(7)));
    assert_eq!(
        resolved.values.model,
        Some(model_ref("openai", "gpt-6-astra"))
    );
    assert_eq!(
        resolved.provenance.model,
        Some(ConfigValueSource::Dir(directory_grant_id()))
    );
    assert_eq!(
        resolved
            .values
            .dir_config
            .as_ref()
            .unwrap()
            .plugin_requests
            .requests
            .len(),
        1
    );
    assert!(resolved.diagnostics.iter().any(|diagnostic| {
        diagnostic.code == ConfigDiagnosticCode::DirMcpCapabilityRequired
            && diagnostic.subject.ends_with(":mcp:github")
    }));
    assert!(resolved.diagnostics.iter().any(|diagnostic| {
        diagnostic.code == ConfigDiagnosticCode::DirPluginCapabilityRequired
            && diagnostic.subject == "acme/code-review"
    }));
    assert!(resolved.diagnostics.iter().any(|diagnostic| {
        diagnostic.code == ConfigDiagnosticCode::DirSkillCapabilityRequired
            && diagnostic.subject.ends_with(":skill-source:review")
    }));
    remove_config_files(&path);
}

#[test]
fn dir_resolution_keeps_user_model_when_the_dir_provider_is_unconfigured() {
    let path = config_path("dir-model-rejected");
    let store = ConfigStore::open(&path).unwrap();
    let user = store.read_snapshot().unwrap();
    let scope = dir_scope();
    let document = dir_document(Some(model_ref("anthropic", "claude")));

    let resolved = resolve_scoped_config(
        &user,
        Some(DirConfigInput::new(
            &scope,
            DirConfigRevision::INITIAL,
            &document,
        )),
    )
    .unwrap();

    assert_eq!(resolved.values.model, None);
    assert!(resolved.diagnostics.iter().any(|diagnostic| {
        diagnostic.code == ConfigDiagnosticCode::DirModelProviderUnconfigured
            && diagnostic.subject == "anthropic"
    }));
    remove_config_files(&path);
}

#[test]
fn language_server_preferences_are_typed_persisted_and_revision_safe() {
    let path = config_path("language-server-preference");
    let executable = std::env::temp_dir().join("rust-analyzer");
    let store = ConfigStore::open(&path).unwrap();
    let server_id = LanguageServerId::new("rust-analyzer").unwrap();

    let result = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-rust-analyzer").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureLanguageServer {
                server_id: server_id.clone(),
                config: LanguageServerConfig {
                    mode: LanguageServerModeConfig::Enabled,
                    executable: Some(executable.clone()),
                    ..Default::default()
                },
            },
        })
        .unwrap();

    assert_eq!(result.revision, ConfigRevision::new(1));
    let snapshot = store.read_snapshot().unwrap();
    assert!(snapshot.values.language_servers.enabled);
    assert_eq!(
        snapshot.values.language_servers.servers.get(&server_id),
        Some(&LanguageServerConfig {
            mode: LanguageServerModeConfig::Enabled,
            executable: Some(executable),
            ..Default::default()
        })
    );
    assert!(persisted_config_document(&path).contains("rust-analyzer"));
    assert!(!snapshot.values.language_servers.worktrees_enabled);

    let invalid = store.apply(ConfigCommandRequest {
        command_id: CommandId::new("configure-relative-rust-analyzer").unwrap(),
        expected_revision: ConfigRevision::new(1),
        command: UserConfigCommand::ConfigureLanguageServer {
            server_id,
            config: LanguageServerConfig {
                mode: LanguageServerModeConfig::Enabled,
                executable: Some("relative/rust-analyzer".into()),
                ..Default::default()
            },
        },
    });
    assert!(matches!(invalid, Err(ConfigCommandError::Config(_))));
    let worktrees_enabled = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-worktree-language-servers").unwrap(),
            expected_revision: snapshot.revision,
            command: UserConfigCommand::SetWorktreeLanguageServersEnabled { enabled: true },
        })
        .unwrap();
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("disable-language-servers").unwrap(),
            expected_revision: worktrees_enabled.revision,
            command: UserConfigCommand::SetLanguageServersEnabled { enabled: false },
        })
        .unwrap();
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    let saved = reopened.read_snapshot().unwrap();
    assert!(!saved.values.language_servers.enabled);
    assert!(saved.values.language_servers.worktrees_enabled);
    assert_eq!(
        saved.values.language_servers.servers,
        snapshot.values.language_servers.servers
    );
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn language_server_mode_accepts_only_enabled_or_disabled() {
    assert_eq!(
        LanguageServerConfig::default().mode,
        LanguageServerModeConfig::Enabled
    );
    assert!(
        serde_json::from_value::<LanguageServerModeConfig>(serde_json::json!("automatic")).is_err()
    );
}

#[test]
fn issue_refresh_settings_validate_persist_and_reject_stale_writes() {
    let path = config_path("issue-refresh");
    let store = ConfigStore::open(&path).unwrap();
    for minutes in [1, 6, 120, u32::MAX] {
        let mut config = IssueConfig::default();
        config.auto_refresh_minutes = minutes;
        assert!(
            store
                .apply(ConfigCommandRequest {
                    command_id: CommandId::new(format!("bad-{minutes}")).unwrap(),
                    expected_revision: ConfigRevision::INITIAL,
                    command: UserConfigCommand::ConfigureIssues { config }
                })
                .is_err()
        );
    }
    for (index, minutes) in [0, 5, 10, 30, 60].into_iter().enumerate() {
        let revision = store.read_snapshot().unwrap().revision;
        let mut config = IssueConfig::default();
        config.auto_refresh_minutes = minutes;
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new(format!("refresh-{index}")).unwrap(),
                expected_revision: revision,
                command: UserConfigCommand::ConfigureIssues {
                    config: config.clone(),
                },
            })
            .unwrap();
        assert_eq!(
            ConfigStore::open(&path)
                .unwrap()
                .read_snapshot()
                .unwrap()
                .values
                .issues,
            config
        );
        assert!(
            store
                .apply(ConfigCommandRequest {
                    command_id: CommandId::new(format!("stale-{index}")).unwrap(),
                    expected_revision: revision,
                    command: UserConfigCommand::ConfigureIssues {
                        config: IssueConfig::default()
                    }
                })
                .is_err()
        );
    }
    assert!(persisted_config_document(&path).contains("autoRefreshMinutes = 60"));
    drop(store);
    remove_config_files(&path);
}

#[test]
fn time_context_policy_validates_persists_and_resets_without_changing_model_preferences() {
    let path = config_path("time-context");
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.time_context,
        TimeContextConfig::default()
    );
    let policy = TimeContextConfig {
        mode: ash_protocol::TimeContextMode::Time,
        time_zone: Some("Asia/Tokyo".into()),
    };
    let update = |value| {
        UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            context: Patch::Missing,
            time_context: value,
            ..PreferencesUpdate::default()
        })
    };
    let saved = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("time-save").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: update(Patch::Value(policy.clone())),
        })
        .unwrap();
    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(snapshot.values.time_context, policy);
    let invalid = TimeContextConfig {
        mode: ash_protocol::TimeContextMode::Date,
        time_zone: Some("Mars/Base".into()),
    };
    assert!(
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("invalid-time").unwrap(),
                expected_revision: saved.revision,
                command: update(Patch::Value(invalid))
            })
            .is_err()
    );
    assert_eq!(store.read_snapshot().unwrap().revision, saved.revision);
    drop(store);
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.time_context, policy);
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("time-reset").unwrap(),
            expected_revision: saved.revision,
            command: update(Patch::Null),
        })
        .unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.time_context,
        TimeContextConfig::default()
    );
    assert_eq!(
        store.read_snapshot().unwrap().values.model,
        snapshot.values.model
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn retired_search_backend_is_rewritten_to_tgrep_in_existing_configuration() {
    let decoded = crate::document_migration::decode(
        "schemaVersion = 3\n[agent]\ngrepBackend = 'fastRegex'\n",
    )
    .unwrap();
    assert!(decoded.rewrite_required);
    assert_eq!(decoded.document.grep.backend, GrepBackend::Tgrep);
    let persisted = crate::document_migration::encode(&decoded.document).unwrap();
    assert!(persisted.contains("backend = \"tgrep\""));
    assert!(!persisted.contains("fastRegex"));
}

#[test]
fn grep_configuration_moves_out_of_agent_and_rejects_conflicting_owners() {
    let decoded =
        crate::document_migration::decode("schemaVersion = 4\n[agent]\ngrepBackend = 'ripgrep'\n")
            .unwrap();
    assert_eq!(decoded.document.grep.backend, GrepBackend::Ripgrep);
    assert!(decoded.rewrite_required);
    let encoded = crate::document_migration::encode(&decoded.document).unwrap();
    assert!(encoded.contains("[grep]"));
    assert!(!encoded.contains("grepBackend"));
    assert!(
        crate::document_migration::decode(
            "schemaVersion = 4\n[agent]\ngrepBackend = 'ripgrep'\n[grep]\nbackend = 'tgrep'\n"
        )
        .is_err()
    );
    let legacy =
        crate::document_migration::decode_legacy_json(r#"{"agent":{"grepBackend":"fastRegex"}}"#)
            .unwrap();
    assert_eq!(legacy.grep.backend, GrepBackend::Tgrep);
}

#[test]
fn advisor_default_validates_provider_and_survives_reopening() {
    let path = config_path("advisor-default");
    let store = ConfigStore::open(&path).unwrap();
    let configured = configure_provider(&store, 0, "openai");
    let advisor = ash_protocol::AdvisorConfig::new(model_ref("openai", "reviewer"));
    let selected = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("advisor-default").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                advisor: Patch::Value(advisor.clone()),
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        ConfigStore::open(&path)
            .unwrap()
            .read_snapshot()
            .unwrap()
            .values
            .advisor,
        Some(advisor.clone())
    );
    let mut disabled = advisor.clone();
    disabled.enabled = false;
    let disabled_result = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("disable-advisor").unwrap(),
            expected_revision: selected.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                advisor: Patch::Value(disabled.clone()),
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        ConfigStore::open(&path)
            .unwrap()
            .read_snapshot()
            .unwrap()
            .values
            .advisor,
        Some(disabled)
    );
    let mut invalid = advisor;
    invalid.max_calls = 0;
    assert!(
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("invalid-advisor").unwrap(),
                expected_revision: disabled_result.revision,
                command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                    context: Patch::Missing,
                    advisor: Patch::Value(invalid),
                    ..Default::default()
                })
            })
            .is_err()
    );
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("clear-advisor").unwrap(),
            expected_revision: disabled_result.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                context: Patch::Missing,
                advisor: Patch::Null,
                ..Default::default()
            }),
        })
        .unwrap();
    assert!(store.read_snapshot().unwrap().values.advisor.is_none());
    remove_config_files(&path);
}

#[test]
fn inherited_advisor_survives_reopening_without_a_pinned_provider() {
    let path = config_path("advisor-inherit");
    let store = ConfigStore::open(&path).unwrap();
    let advisor: ash_protocol::AdvisorConfig = serde_json::from_value(serde_json::json!({
        "enabled": true, "maxCalls": 7, "maxOutputTokens": 8192
    }))
    .unwrap();
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("inherit-advisor").unwrap(),
            expected_revision: store.read_snapshot().unwrap().revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                advisor: Patch::Value(advisor.clone()),
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        ConfigStore::open(&path)
            .unwrap()
            .read_snapshot()
            .unwrap()
            .values
            .advisor,
        Some(advisor)
    );
    remove_config_files(&path);
}

fn connection_id(id: &str) -> ash_protocol::ModelConnectionId {
    ash_protocol::ModelConnectionId::new(id).unwrap()
}

#[test]
fn saved_connections_survive_restarting() {
    let path = config_path("connection-selection");
    let store = ConfigStore::open(&path).unwrap();
    let mut revision = 0;
    for id in [
        "openai",
        "chatgpt-subscription",
        "bigmodel",
        "zai",
        "bigmodel-coding-plan",
        "zai-coding-plan",
    ] {
        revision = configure_provider(&store, revision, id).revision.get();
        let snapshot = store.read_snapshot().unwrap();
        let vendor = model_provider_info::connection_provider(&connection_id(id));
        assert_eq!(snapshot.values.providers[&vendor].provider, vendor);
    }
    let snapshot = ConfigStore::open(&path).unwrap().read_snapshot().unwrap();
    assert_eq!(snapshot.values.connections.len(), 6);
    assert_eq!(
        snapshot.values.active_connections,
        BTreeMap::from([
            (provider_id("openai"), connection_id("chatgpt-subscription")),
            (
                provider_id("bigmodel"),
                connection_id("bigmodel-coding-plan")
            ),
            (provider_id("zai"), connection_id("zai-coding-plan")),
        ])
    );
    remove_config_files(&path);
}

#[test]
fn migration_preserves_four_glm_connections_without_a_saved_choice() {
    let mut legacy = String::from("schemaVersion = 6\n");
    for id in ["bigmodel", "zai", "bigmodel-coding-plan", "zai-coding-plan"] {
        legacy.push_str(&format!("[providers.{id}]\nprovider = \"{id}\"\nbaseUrl = \"https://{id}.example/v1\"\nmaxOutputTokens = 1234\n"));
    }
    let ambiguous = crate::document_migration::decode(&legacy).unwrap().document;
    assert_eq!(ambiguous.connections.len(), 4);
    assert_eq!(
        ResolvedConfig::from(&ambiguous).active_connections[&provider_id("bigmodel")],
        connection_id("bigmodel-coding-plan")
    );
    legacy.push_str("[agent.model]\nprovider = \"bigmodel-coding-plan\"\nmodel = \"glm-5.1\"\n[[tui.pinnedModels]]\nprovider = \"bigmodel\"\nmodel = \"glm-5.1\"\n");
    legacy.push_str("[[tui.pinnedModels]]\nprovider = \"zai\"\nmodel = \"glm-5.1\"\n");
    let migrated = crate::document_migration::decode(&legacy).unwrap().document;
    assert_eq!(migrated.agent.model, Some(model_ref("bigmodel", "glm-5.1")));
    assert_eq!(
        ResolvedConfig::from(&migrated).active_connections[&provider_id("bigmodel")],
        connection_id("bigmodel-coding-plan")
    );
    assert_eq!(migrated.connections, ambiguous.connections);
    assert_eq!(migrated.tui["pinnedModels"][0]["provider"], "bigmodel");
    assert_eq!(migrated.tui["pinnedModels"].as_array().unwrap().len(), 2);
    let encoded = crate::document_migration::encode(&migrated).unwrap();
    let reopened = crate::document_migration::decode(&encoded).unwrap();
    assert!(!reopened.rewrite_required);
    assert_eq!(reopened.document, migrated);
}

#[test]
fn version_seven_glm_identity_migrates_without_changing_connection_ids() {
    let source = r#"
schemaVersion = 7
[agent.model]
provider = "zai"
model = "glm-5.1"
[connections.bigmodel]
provider = "zai"
connection = "bigmodel"
[connections.zai-coding-plan]
provider = "zai"
connection = "zai-coding-plan"
[activeConnections]
zai = "zai-coding-plan"
[[tui.pinnedModels]]
provider = "zai"
model = "glm-5.1"
"#;
    let migrated = crate::document_migration::decode(source).unwrap();
    assert!(migrated.rewrite_required);
    assert_eq!(
        migrated.document.agent.model,
        Some(model_ref("zai", "glm-5.1"))
    );
    assert_eq!(
        migrated.document.connections[&connection_id("bigmodel")].provider,
        provider_id("bigmodel")
    );
    assert_eq!(
        ResolvedConfig::from(&migrated.document).active_connections[&provider_id("zai")],
        connection_id("zai-coding-plan")
    );
    assert_eq!(migrated.document.tui["pinnedModels"][0]["provider"], "zai");
    let encoded = crate::document_migration::encode(&migrated.document).unwrap();
    assert!(encoded.contains(&format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}")));
    assert!(!encoded.contains("activeConnections"));
    let with_old_selection = format!("{encoded}\n[activeConnections]\nglm = \"zai-coding-plan\"\n");
    let rewritten = crate::document_migration::decode(&with_old_selection).unwrap();
    assert!(rewritten.rewrite_required);
    assert_eq!(rewritten.document, migrated.document);
    assert!(
        !crate::document_migration::decode(&encoded)
            .unwrap()
            .rewrite_required
    );
}

#[test]
fn imported_directory_model_migrates_without_rewriting_or_selecting_a_connection() {
    let path = dir_config_path("connection-model-migration");
    let source = toml::to_string_pretty(&dir_document(Some(model_ref(
        "bigmodel-coding-plan",
        "glm-5.1",
    ))))
    .unwrap();
    std::fs::write(&path, &source).unwrap();
    let store = DirConfigStore::open(&path, dir_scope());
    for _ in 0..2 {
        assert_eq!(
            store.read_document().unwrap().agent.model,
            Some(model_ref("bigmodel", "glm-5.1"))
        );
    }
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn http_compatibility_mode_persists_preserves_host_policy_and_rejects_stale_writes() {
    let path = config_path("http-compatibility");
    let config_file = path.with_extension("toml");
    std::fs::write(
        &config_file,
        "[network]\nallowedHosts = ['gateway.example']\n",
    )
    .unwrap();
    let store = ConfigStore::open(&path).unwrap();
    let initial = store.read_snapshot().unwrap();
    assert_eq!(
        initial.values.network.http_mode,
        HttpCompatibilityMode::Http2
    );
    let request = ConfigCommandRequest {
        command_id: CommandId::new("http1").unwrap(),
        expected_revision: initial.revision,
        command: UserConfigCommand::SetHttpCompatibilityMode {
            mode: HttpCompatibilityMode::Http1,
        },
    };
    let outcome = store.apply(request.clone()).unwrap();
    assert_eq!(
        store.apply(request).unwrap().disposition,
        ConfigCommandDisposition::Replayed
    );
    assert!(matches!(
        store.apply(ConfigCommandRequest {
            command_id: CommandId::new("stale-http2").unwrap(),
            expected_revision: initial.revision,
            command: UserConfigCommand::SetHttpCompatibilityMode {
                mode: HttpCompatibilityMode::Http2
            },
        }),
        Err(ConfigCommandError::RevisionConflict { .. })
    ));
    let expected = NetworkConfig {
        http_mode: HttpCompatibilityMode::Http1,
        allowed_hosts: Some(vec!["gateway.example".into()]),
    };
    assert_eq!(store.read_snapshot().unwrap().values.network, expected);
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(reopened.read_snapshot().unwrap().values.network, expected);
    assert_eq!(reopened.read_snapshot().unwrap().revision, outcome.revision);
    for value in ["http3", "HTTP/1.1", ""] {
        assert!(
            toml::from_str::<UserConfigDocument>(&format!("[network]\nhttpMode = '{value}'\n"))
                .is_err()
        );
    }
}

#[test]
fn context_compaction_policy_persists_and_rejects_invalid_updates_atomically() {
    let path = config_path("context-compaction");
    let store = ConfigStore::open(&path).unwrap();
    let policy = ash_protocol::ContextCompactionPolicy::Handoff {
        context_window_as_tool_output: true,
        buffer_tokens: 16_384,
        state_tokens: 8_192,
    };
    let update = |context| {
        UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            context,
            ..Default::default()
        })
    };
    let saved = store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("save-context-policy").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: update(Patch::Value(policy.clone())),
        })
        .unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.context, policy);
    assert!(persisted_config_document(&path).contains("[agent.context]"));
    assert!(
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("invalid-context-policy").unwrap(),
                expected_revision: saved.revision,
                command: update(Patch::Value(
                    ash_protocol::ContextCompactionPolicy::Handoff {
                        context_window_as_tool_output: false,
                        buffer_tokens: 4,
                        state_tokens: 8
                    }
                )),
            })
            .is_err()
    );
    assert_eq!(store.read_snapshot().unwrap().revision, saved.revision);
    drop(store);
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.context, policy);
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("reset-context-policy").unwrap(),
            expected_revision: saved.revision,
            command: update(Patch::Null),
        })
        .unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.context,
        Default::default()
    );
    assert!(
        serde_json::from_value::<ash_protocol::ContextCompactionPolicy>(
            serde_json::json!({"mode":"summary","bufferTokens":20})
        )
        .is_err()
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn message_board_remote_configuration_roundtrips_without_credentials() {
    let mut document = crate::UserConfigDocument::default();
    document.message_board = crate::MessageBoardConfig::Remote {
        endpoint: "https://boards.example.test/service".into(),
        credential_env: "ASH_BOARD_HOST_TOKEN".into(),
    };
    document.validate().unwrap();
    let source = crate::document_migration::encode(&document).unwrap();
    assert!(source.contains("credentialEnv"));
    assert_eq!(
        crate::document_migration::decode(&source).unwrap().document,
        document
    );
    for endpoint in [
        "file:///tmp/board",
        "https://user:secret@board.test",
        "https://board.test/?token=x",
        "https://board.test/#x",
    ] {
        document.message_board = crate::MessageBoardConfig::Remote {
            endpoint: endpoint.into(),
            credential_env: "ASH_BOARD_HOST_TOKEN".into(),
        };
        assert!(document.validate().is_err());
    }
    document.message_board = crate::MessageBoardConfig::Remote {
        endpoint: "https://board.test".into(),
        credential_env: "invalid name".into(),
    };
    assert!(document.validate().is_err());
}

#[test]
fn message_board_cleanup_is_independent_of_the_selected_backend() {
    let source = r#"
[[messageBoardCleanup]]
endpoint = "https://retired.test/board"
credentialEnv = "ASH_RETIRED_BOARD_TOKEN"
deletedSessions = ["deleted-session"]
"#;
    let document = crate::document_migration::decode(source).unwrap().document;
    assert_eq!(document.message_board, crate::MessageBoardConfig::Local);
    let resolved = crate::ResolvedConfig::from(&document);
    assert_eq!(
        resolved.message_board_cleanup,
        document.message_board_cleanup
    );
    assert!(
        document.message_board_cleanup[0]
            .deleted_sessions
            .contains(&ash_protocol::SessionId::new("deleted-session").unwrap())
    );
    assert_eq!(
        crate::document_migration::decode(&crate::document_migration::encode(&document).unwrap())
            .unwrap()
            .document,
        document
    );
    for source in [
        source.replace(
            "deletedSessions = [\"deleted-session\"]",
            "deletedSessions = []",
        ),
        source.replace("deleted-session", ""),
        source.replace(
            "https://retired.test/board",
            "https://retired.test/?secret=data",
        ),
    ] {
        assert!(crate::document_migration::decode(&source).is_err());
    }
}

#[test]
fn fast_model_migration_preserves_each_connection_and_declared_mechanism() {
    let source = r#"
schemaVersion = 8
[connections.openai]
provider = "openai"
connection = "openai"
maxOutputTokens = 1234
fastModels = ["gpt-6.1-sol"]
[connections.chatgpt-subscription]
provider = "openai"
connection = "chatgpt-subscription"
[connections.anthropic]
provider = "anthropic"
connection = "anthropic"
fastModels = ["claude-opus-5-5"]
[connections.kimi-subscription]
provider = "kimi"
connection = "kimi-subscription"
fastModels = ["kimi-k2.7-code"]
"#;
    let decoded = crate::document_migration::decode(source).unwrap();
    assert!(decoded.rewrite_required);
    for (connection, model, option) in [
        ("openai", "gpt-6.1-sol", "priority"),
        ("anthropic", "claude-opus-5-5", "speed:fast"),
        (
            "kimi-subscription",
            "kimi-k2.7-code",
            "model:kimi-k2.7-code-highspeed",
        ),
    ] {
        assert_eq!(
            decoded.document.connections[&connection_id(connection)].model_acceleration
                [&ash_protocol::ModelId::new(model).unwrap()],
            option
        );
    }
    assert!(
        decoded.document.connections[&connection_id("chatgpt-subscription")]
            .model_acceleration
            .is_empty()
    );
    assert_eq!(
        decoded.document.connections[&connection_id("openai")].max_output_tokens,
        Some(1234)
    );
    let encoded = crate::document_migration::encode(&decoded.document).unwrap();
    assert!(!encoded.contains("fastModels"));
    let reopened = crate::document_migration::decode(&encoded).unwrap();
    assert!(!reopened.rewrite_required);
    assert_eq!(reopened.document, decoded.document);
}

#[test]
fn fast_model_migration_merges_equal_values_and_rejects_conflicts_without_writing() {
    for (model, current, succeeds) in [
        ("gpt-6.1-sol", "priority", true),
        ("gpt-6.1-sol", "ultrafast", false),
        ("unlisted-model", "priority", false),
    ] {
        let path = config_path("acceleration-migration");
        let source = format!(
            "schemaVersion = 8\n[connections.openai]\nprovider = 'openai'\nconnection = 'openai'\nfastModels = ['{model}']\n[connections.openai.modelAcceleration]\n'{model}' = '{current}'\n'gpt-6-astra' = 'ultrafast'\n"
        );
        std::fs::write(path.with_extension("toml"), &source).unwrap();
        let result = ConfigStore::open(&path).and_then(|store| store.read_snapshot());
        if succeeds {
            let values = result.unwrap().values;
            assert_eq!(
                values.connections[&connection_id("openai")].model_acceleration
                    [&ash_protocol::ModelId::new("gpt-6-astra").unwrap()],
                "ultrafast"
            );
            assert!(!persisted_config_document(&path).contains("fastModels"));
        } else {
            assert!(result.is_err());
            assert_eq!(persisted_config_document(&path), source);
        }
        remove_config_files(&path);
    }
    assert!(crate::document_migration::decode("schemaVersion = 9\n[connections.openai]\nprovider = 'openai'\nconnection = 'openai'\nfastModels = []\n").is_err());
}

#[test]
fn long_context_migration_preserves_selection_compaction_and_manual_budgets() {
    let source = r#"schemaVersion = 9
[connections.openai]
provider = "openai"
connection = "openai"
[connections.openai.modelContext.gpt-6-astra]
contextWindow = 1000000
autoCompactTokenLimit = 200000
[connections.openai.modelContext.gpt-6-sol]
contextWindow = 272000
[connections.openai.modelContext.gpt-6-luna]
contextWindow = 128000
"#;
    let decoded = crate::document_migration::decode(source).unwrap();
    assert!(decoded.rewrite_required);
    let connection =
        &decoded.document.connections[&ash_protocol::ModelConnectionId::new("openai").unwrap()];
    let context = &connection.model_context[&ash_protocol::ModelId::new("gpt-6-astra").unwrap()];
    assert_eq!(context.context_window, None);
    assert_eq!(context.long_context, Some(true));
    assert_eq!(context.auto_compact_token_limit, Some(200000));
    assert_eq!(
        connection.model_context[&ash_protocol::ModelId::new("gpt-6-sol").unwrap()].long_context,
        Some(false)
    );
    assert_eq!(
        connection.model_context[&ash_protocol::ModelId::new("gpt-6-luna").unwrap()].context_window,
        Some(128000)
    );
    let encoded = crate::document_migration::encode(&decoded.document).unwrap();
    let reopened = crate::document_migration::decode(&encoded).unwrap();
    assert!(!reopened.rewrite_required);
    assert_eq!(reopened.document, decoded.document);
    assert!(
        crate::document_migration::decode(&source.replace(
            "contextWindow = 1000000",
            "contextWindow = 1000000\nlongContext = true"
        ))
        .is_err()
    );
}

#[test]
fn trace_preferences_are_validated_persisted_and_reset_to_disabled() {
    let path = config_path("trace");
    let store = ConfigStore::open(&path).unwrap();
    let directory = path.with_extension("traces");
    let trace = TraceConfig {
        enabled: true,
        directory: Some(directory.clone()),
    };
    let command = ConfigCommandRequest {
        command_id: CommandId::new("trace-save").unwrap(),
        expected_revision: ConfigRevision::INITIAL,
        command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            trace: Patch::Value(trace.clone()),
            ..Default::default()
        }),
    };
    store.apply(command.clone()).unwrap();
    assert_eq!(
        store.apply(command).unwrap().disposition,
        ConfigCommandDisposition::Replayed
    );
    drop(store);
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(store.read_snapshot().unwrap().values.trace, Some(trace));
    let rejected = store.apply(ConfigCommandRequest {
        command_id: CommandId::new("trace-invalid").unwrap(),
        expected_revision: ConfigRevision::new(1),
        command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            trace: Patch::Value(TraceConfig {
                enabled: true,
                directory: Some("relative".into()),
            }),
            ..Default::default()
        }),
    });
    assert!(rejected.is_err());
    assert_eq!(
        store.read_snapshot().unwrap().revision,
        ConfigRevision::new(1)
    );
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("trace-reset").unwrap(),
            expected_revision: ConfigRevision::new(1),
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                execution: Patch::Missing,
                trace: Patch::Null,
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.trace,
        Some(TraceConfig::default())
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn execution_defaults_persist_reset_and_reject_unknown_modes() {
    let path = config_path("execution-defaults");
    let store = ConfigStore::open(&path).unwrap();
    assert_eq!(
        store.read_snapshot().unwrap().values.execution,
        ExecutionConfig::default()
    );
    let execution = ExecutionConfig {
        approval_mode: ash_protocol::ApprovalMode::Auto,
        command_file_access: CommandFileAccess::ReadOnly,
        command_network_access: CommandNetworkAccess::Allowed,
    };
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("execution-defaults").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                execution: Patch::Value(execution),
                ..Default::default()
            }),
        })
        .unwrap();
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    let snapshot = reopened.read_snapshot().unwrap();
    assert_eq!(snapshot.values.execution, execution);
    reopened
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("reset-execution-defaults").unwrap(),
            expected_revision: snapshot.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                execution: Patch::Null,
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        reopened.read_snapshot().unwrap().values.execution,
        ExecutionConfig::default()
    );
    assert!(
        toml::from_str::<UserConfigDocument>(
            "[agent.execution]\ncommandFileAccess = 'fullAccess'\n"
        )
        .is_err()
    );
    assert!(
        toml::from_str::<UserConfigDocument>("[agent.execution]\napprovalMode = 'unknown'\n")
            .is_err()
    );
    drop(reopened);
    remove_config_files(&path);
}

#[tokio::test]
async fn directory_receipts_upgrade_once_and_replay_with_only_current_command_tags() {
    let path = config_path("directory-receipt-upgrade");
    let store = ConfigStore::open(&path).unwrap();
    let request = ConfigCommandRequest {
        command_id: ash_protocol::CommandId::new("persisted-directory-grant").unwrap(),
        expected_revision: ConfigRevision::new(0),
        command: UserConfigCommand::SetDirectoryGrant {
            dir: directory_grant_id(),
            permissions: ash_file_access::Permissions::new([
                ash_file_access::Permission::ReadFiles,
            ]),
            display_path: None,
        },
    };
    let original = store.apply(request.clone()).unwrap();
    drop(store);
    let mut connection = test_database(&path).await;
    sqlx::query("UPDATE config_metadata SET document_schema_version=10")
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE config_command_receipts SET command_json=replace(command_json,'setDirectoryGrant','setDirPermissions')",
    ).execute(&mut connection).await.unwrap();
    drop(connection);
    let store = ConfigStore::open(&path).unwrap();
    let replay = store.apply(request).unwrap();
    assert_eq!(replay.revision, original.revision);
    assert_eq!(replay.generation, original.generation);
    let persisted: String = sqlx::query_scalar("SELECT command_json FROM config_command_receipts")
        .fetch_one(&mut test_database(&path).await)
        .await
        .unwrap();
    assert!(persisted.contains("setDirectoryGrant"));
    assert!(!persisted.contains("setDirPermissions"));
    drop(store);
    remove_config_files(&path);
}

#[test]
fn custom_language_server_configuration_round_trips_and_rejects_invalid_boundaries() {
    let path = config_path("custom-language-server");
    let config: LanguageServerConfig = serde_json::from_value(serde_json::json!({
        "mode":"enabled", "executable":std::env::temp_dir().join("custom-lsp"),
        "languageIds":["python"], "args":["--stdio","path with spaces"],
        "environment":{"LSP_OPTION":"enabled"}, "initializationOptions":r#"{"feature":true,"nullable":null,"mixed":[1,"two",null]}"#,
        "settings":r#"{"python":{"analysis":{"typeCheckingMode":"strict","nullable":null}}}"#
    }))
    .unwrap();
    let id = LanguageServerId::new("custom-python").unwrap();
    let store = ConfigStore::open(&path).unwrap();
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("custom-server").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureLanguageServer {
                server_id: id.clone(),
                config: config.clone(),
            },
        })
        .unwrap();
    drop(store);
    let reopened = ConfigStore::open(&path).unwrap();
    assert_eq!(
        reopened
            .read_snapshot()
            .unwrap()
            .values
            .language_servers
            .servers[&id],
        config
    );
    for field in ["args", "languageIds", "environment"] {
        let mut invalid = serde_json::to_value(&config).unwrap();
        invalid[field] = match field {
            "args" => serde_json::json!(["bad\0arg"]),
            "languageIds" => serde_json::json!(["python", "python"]),
            _ => serde_json::json!({"BAD=NAME":"value"}),
        };
        let invalid: LanguageServerConfig = serde_json::from_value(invalid).unwrap();
        assert!(invalid.validate().is_err(), "{field}");
    }
    assert!(
        serde_json::from_value::<LanguageServerConfig>(serde_json::json!({"args":"--stdio"}))
            .is_err()
    );
    drop(reopened);
    remove_config_files(&path);
}

#[test]
fn activity_title_defaults_to_auto_and_low_without_storing_provider_defaults() {
    let base = format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}\n");
    for settings in [
        "",
        "[agent.activity_title]",
        "[agent.activity_title]\nmode = 'auto'",
    ] {
        let document = crate::document_migration::decode(&format!("{base}{settings}"))
            .unwrap()
            .document;
        let title = ResolvedConfig::from(&document).activity_title;
        assert_eq!(title.mode, ActivityTitleMode::Auto);
        assert_eq!(title.reasoning_effort, ash_protocol::ReasoningEffort::Low);
        assert!(title.providers.is_empty());
        let encoded = crate::document_migration::encode(&document).unwrap();
        assert!(!encoded.contains("activity_title"));
    }
}

#[test]
fn activity_title_round_trips_modes_effort_and_provider_overrides() {
    let base = format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}\n[agent.activity_title]\n");
    for (mode, expected) in [
        ("off", ActivityTitleMode::Off),
        ("current", ActivityTitleMode::Current),
    ] {
        let document = crate::document_migration::decode(&format!("{base}mode = '{mode}'"))
            .unwrap()
            .document;
        assert_eq!(document.agent.activity_title.mode, expected);
        assert_eq!(
            document.agent.activity_title.reasoning_effort,
            ash_protocol::ReasoningEffort::Low
        );
        let encoded = crate::document_migration::encode(&document).unwrap();
        assert_eq!(
            crate::document_migration::decode(&encoded)
                .unwrap()
                .document,
            document
        );
    }
    let source = format!(
        "{base}reasoning_effort = 'minimal'
[agent.activity_title.providers.openai]
model = 'first'
[agent.activity_title.providers.google]
model = 'second'
"
    );
    let document = crate::document_migration::decode(&source).unwrap().document;
    let title = ResolvedConfig::from(&document).activity_title;
    assert_eq!(title.mode, ActivityTitleMode::Auto);
    assert_eq!(
        title.reasoning_effort,
        ash_protocol::ReasoningEffort::Minimal
    );
    assert_eq!(
        title.providers[&provider_id("openai")].model.as_str(),
        "first"
    );
    assert_eq!(
        title.providers[&provider_id("google")].model.as_str(),
        "second"
    );
    let encoded = crate::document_migration::encode(&document).unwrap();
    assert!(encoded.contains("[agent.activity_title.providers.openai]"));
    assert!(encoded.contains("reasoning_effort = \"minimal\""));
    assert_eq!(
        crate::document_migration::decode(&encoded)
            .unwrap()
            .document,
        document
    );
}

#[test]
fn activity_title_rejects_unknown_fields_modes_efforts_and_providers() {
    let base = format!("schemaVersion = {CONFIG_FILE_SCHEMA_VERSION}\n[agent.activity_title]\n");
    for setting in [
        "mode = 'invalid'",
        "reasoningEffort = 'high'",
        "reasoning_effort = 'invalid'",
        "model = 'unscoped'",
        "[agent.activity_title.providers.unknown-provider]\nmodel = 'unknown'",
        "[agent.activity_title.providers.openai]\nmodel = ''",
        "[agent.activity_title.providers.openai]\nmodel = 'small'\nprovider = 'google'",
    ] {
        assert!(
            crate::document_migration::decode(&format!("{base}{setting}")).is_err(),
            "{setting}"
        );
    }
}

#[test]
fn commit_message_enablement_migrates_once_without_changing_the_override() {
    for (legacy_model, enabled) in [
        ("", false),
        (
            "[agent.commitMessageModel]\nprovider = 'openai'\nmodel = 'summary'\n",
            true,
        ),
    ] {
        let source = format!("schemaVersion = 11\n{legacy_model}");
        let decoded = crate::document_migration::decode(&source).unwrap();
        assert!(decoded.rewrite_required);
        assert_eq!(decoded.document.agent.commit_message_enabled, enabled);
        let encoded = crate::document_migration::encode(&decoded.document).unwrap();
        let reopened = crate::document_migration::decode(&encoded).unwrap();
        assert!(!reopened.rewrite_required);
        assert_eq!(reopened.document, decoded.document);
        assert_eq!(
            reopened.document.agent.commit_message_model.is_some(),
            enabled
        );
    }
    let conflict = "schemaVersion = 11\n[agent]\ncommitMessageEnabled = false\n[agent.commitMessageModel]\nprovider = 'openai'\nmodel = 'summary'\n";
    assert!(crate::document_migration::decode(conflict).is_err());
    assert!(
        crate::document_migration::decode(
            "schemaVersion = 11\n[agent]\ncommitMessageEnabled = 'invalid'\n"
        )
        .is_err()
    );
    assert!(
        UserConfigDocument::default()
            .agent
            .commit_message_model
            .is_none()
    );
}

#[test]
fn commit_message_toggle_preserves_the_model_and_inherited_authorization_is_exact() {
    let mut document = UserConfigDocument::default();
    let model = model_ref("openai", "summary");
    let dir = directory_grant_id();
    let update = |document: &mut UserConfigDocument, enabled| {
        crate::mutation::apply_command(
            document,
            &UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                commit_message_enabled: Patch::Value(enabled),
                commit_message_instructions: Patch::Missing,
                ..Default::default()
            }),
        )
        .unwrap();
    };
    let provider = ModelProviderConfig::new(model.provider.clone());
    document
        .connections
        .insert(provider.connection.clone(), provider);
    document.agent.commit_message_model = Some(model.clone());
    update(&mut document, true);
    update(&mut document, false);
    assert!(!document.agent.commit_message_enabled);
    assert_eq!(document.agent.commit_message_model, Some(model.clone()));
    crate::mutation::apply_command(
        &mut document,
        &UserConfigCommand::UpdatePreferences(PreferencesUpdate {
            commit_message_model: Patch::Null,
            ..Default::default()
        }),
    )
    .unwrap();
    assert!(document.agent.commit_message_model.is_none());
    crate::mutation::apply_command(
        &mut document,
        &UserConfigCommand::AuthorizeCommitMessageEgress {
            dir: dir.clone(),
            model: Some(model.clone()),
        },
    )
    .unwrap();
    let config = ResolvedConfig::from(&document);
    assert_eq!(
        config
            .commit_messages
            .authorized_model(&dir, Some(&model), &config.providers),
        Some(&model)
    );
    let other = model_ref("openai", "another-model");
    assert!(
        config
            .commit_messages
            .authorized_model(&dir, Some(&other), &config.providers)
            .is_none()
    );
    document.agent.commit_message_model = Some(other);
    assert!(
        crate::mutation::apply_command(
            &mut document,
            &UserConfigCommand::AuthorizeCommitMessageEgress {
                dir,
                model: Some(model),
            }
        )
        .is_err()
    );
}

#[test]
fn cancelling_a_listener_disconnects_only_its_own_waiter() {
    let path = config_path("cancel-change-listener");
    let store = ConfigStore::open(&path).unwrap();
    let (mut changes, cancel) = store.subscribe_changes_cancellable();
    let mut survivor = store.subscribe_changes();
    cancel();
    assert_eq!(
        changes.try_recv(),
        Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
    );
    let committed = configure_provider(&store, 0, "openai");
    assert_eq!(
        survivor.try_recv().unwrap().generation,
        committed.generation
    );
    drop(store);
    remove_config_files(&path);
}

#[test]
fn shared_glm_selections_are_dropped_without_reassigning_the_model() {
    let source = r#"
schemaVersion = 13
[agent]
modelReasoningEffort = "high"
autoModelCandidates = [{provider = "glm", model = "glm-5.1"}, {provider = "zai", model = "glm-5.1"}]
[agent.otherModelReasoningEfforts.glm]
"glm-5.1" = "high"
[[tui.pinnedModels]]
provider = "glm"
model = "glm-5.1"
[[tui.pinnedModels]]
provider = "bigmodel"
model = "glm-5.1"
[agent.model]
provider = "glm"
model = "glm-5.1"
[agent.approvalReviewModel]
type = "explicit"
connection = "bigmodel"
[agent.approvalReviewModel.model]
provider = "glm"
model = "glm-5.1"
[connections.zai-start-plan]
provider = "glm"
connection = "zai-start-plan"
[connections.bigmodel]
provider = "glm"
connection = "bigmodel"
"#;
    let migrated = crate::document_migration::decode(source).unwrap().document;
    assert!(migrated.agent.model.is_none());
    assert!(migrated.agent.model_reasoning_effort.is_none());
    assert!(migrated.agent.other_model_reasoning_efforts.is_empty());
    assert!(
        migrated
            .agent
            .approval_review_model
            .explicit_model()
            .is_none()
    );
    assert_eq!(
        migrated.agent.auto_model_candidates,
        [model_ref("zai", "glm-5.1")]
    );
    assert_eq!(
        migrated.tui["pinnedModels"],
        serde_json::json!([{"provider":"bigmodel","model":"glm-5.1"}])
    );
    let encoded = crate::document_migration::encode(&migrated).unwrap();
    assert_eq!(
        crate::document_migration::decode(&encoded)
            .unwrap()
            .document,
        migrated
    );
    assert_eq!(
        migrated.connections[&connection_id("zai-start-plan")].provider,
        provider_id("zai")
    );
    assert_eq!(
        migrated.connections[&connection_id("bigmodel")].provider,
        provider_id("bigmodel")
    );
}

#[test]
fn shared_glm_directory_override_is_ignored_without_rewriting_the_source() {
    let path = dir_config_path("retired-glm");
    let source = r#"
[agent]
modelReasoningEffort = "high"
[agent.model]
provider = "glm"
model = "glm-5.1"
"#;
    std::fs::write(&path, source).unwrap();
    let document = DirConfigStore::open(&path, dir_scope())
        .read_document()
        .unwrap();
    assert!(document.agent.model.is_none());
    assert!(document.agent.model_reasoning_effort.is_none());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn shared_glm_model_does_not_select_the_only_configured_provider() {
    for connection in ["bigmodel", "zai"] {
        let source = format!(
            r#"
schemaVersion = 13
[agent.model]
provider = "glm"
model = "glm-5.1"
[connections.{connection}]
provider = "glm"
connection = "{connection}"
"#
        );
        let migrated = crate::document_migration::decode(&source).unwrap().document;
        assert!(migrated.agent.model.is_none());
        assert_eq!(
            migrated.connections[&connection_id(connection)].provider,
            provider_id(connection)
        );
    }
}

async fn test_database(path: &std::path::Path) -> sqlx::SqliteConnection {
    use sqlx::Connection;
    sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true),
    )
    .await
    .unwrap()
}

#[test]
fn strict_reads_key_cached_digest_by_both_current_documents() {
    let path = config_path("both-config-sources");
    let store = ConfigStore::open(&path).unwrap();
    let initial = store.read_snapshot().unwrap();
    let hooks = HooksConfig {
        paused_events: BTreeSet::from([HookEvent::BeforeTool]),
        ..HooksConfig::default()
    };
    let file = store.hooks_path();
    crate::store_file::write_hooks(&file, &hooks).unwrap();
    let added = store.read_snapshot().unwrap();
    assert!(added.revision > initial.revision);
    assert_eq!(added.values.hooks, hooks);
    assert_eq!(added, store.read_snapshot().unwrap());
    let content = std::fs::read_to_string(&file).unwrap();
    let time = std::fs::metadata(&file).unwrap().modified().unwrap();
    std::fs::write(&file, content.replacen('=', "!", 1)).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(time))
        .unwrap();
    assert!(store.read_snapshot().is_err());
    assert_eq!(store.committed_snapshot(), added);
    std::fs::remove_file(&file).unwrap();
    let removed = store.read_snapshot().unwrap();
    assert!(removed.revision > added.revision);
    assert_eq!(removed.values.hooks, initial.values.hooks);
    drop(store);
    remove_config_files(&path);
}

#[tokio::test]
async fn strict_snapshot_tracks_metadata_changes_even_when_both_files_match() {
    let path = config_path("same-bytes-new-version");
    let store = ConfigStore::open(&path).unwrap();
    let first = store.read_snapshot_async().await.unwrap();
    let mut db = test_database(&path).await;
    sqlx::query("UPDATE config_metadata SET generation = generation + 2, revision = revision + 2 WHERE authority_id = 1")
        .execute(&mut db)
        .await
        .unwrap();
    let current = store.read_snapshot_async().await.unwrap();
    assert_eq!(current.generation.get(), first.generation.get() + 2);
    assert_eq!(current.revision.get(), first.revision.get() + 2);
    assert_eq!(current.values, first.values);
    assert_eq!(store.committed_snapshot().generation, current.generation);
    sqlx::query("UPDATE config_metadata SET document_schema_version = document_schema_version + 1 WHERE authority_id = 1")
        .execute(&mut db)
        .await
        .unwrap();
    assert!(store.read_snapshot_async().await.is_err());
    assert_eq!(store.committed_snapshot().generation, current.generation);
    drop(db);
    drop(store);
    remove_config_files(&path);
}
