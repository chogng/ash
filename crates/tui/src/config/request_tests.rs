use crate::keymap::KeyEvent;
use crate::test_support::empty_config_snapshot;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::provider::ProviderListResult;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;

#[derive(Clone)]
struct RecordingTransport {
    responses: VecDeque<String>,
    requests: Arc<Mutex<Vec<serde_json::Value>>>,
}

impl JsonRpcTransport for RecordingTransport {
    async fn round_trip(&mut self, request: &str) -> Result<String, ClientError> {
        self.requests
            .lock()
            .expect("request log is not poisoned")
            .push(serde_json::from_str(request).expect("request is valid JSON"));
        self.responses
            .pop_front()
            .ok_or_else(|| ClientError::Transport("no response".into()))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_complete_tui_candidate_is_rejected_before_config_update() {
    let mut config = empty_config_snapshot();
    config
        .tui
        .0
        .insert("showTip".into(), serde_json::json!(false));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::new(),
    });
    let error = super::set_settings(
        &mut client,
        crate::config::ConfigEdit {
            server_config: config,
            providers: ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
            terminal: crate::config::TerminalSettings::default(),
            status_line: crate::status::StatusLineSettings::default(),
        },
    )
    .await
    .err()
    .unwrap();
    assert_eq!(
        error.to_string(),
        "Unknown [tui] configuration key: showTip."
    );
    assert!(requests.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn feature_editors_reject_invalid_siblings_before_config_update() {
    for editor in ["theme", "keybindings", "statusLine"] {
        let mut config = empty_config_snapshot();
        config
            .tui
            .0
            .insert("showTip".into(), serde_json::json!(false));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let mut client = AppServerClient::new(RecordingTransport {
            requests: requests.clone(),
            responses: VecDeque::from([response(1, serde_json::to_value(&config).unwrap())]),
        });
        let error = match editor {
            "theme" => crate::theme::set_preference(&mut client, "ash-code-light".into())
                .await
                .err()
                .unwrap()
                .to_string(),
            "keybindings" => crate::keymap_setup::set_keymap(
                &mut client,
                crate::keymap_setup::KeymapEdit {
                    expected_revision: config.revision,
                    command_id: "ashCode.action.copyLastResponse".into(),
                    kind: crate::keymap_setup::KeymapEditKind::ClearUser,
                },
            )
            .await
            .err()
            .unwrap(),
            "statusLine" => crate::status::execute(
                &mut client,
                crate::status::Command::EditLine(crate::status::StatusLineEdit {
                    expected_revision: config.revision,
                    item: crate::status::StatusLineItem::GitChanges,
                    enabled: false,
                }),
            )
            .await
            .err()
            .unwrap(),
            _ => unreachable!(),
        };
        assert_eq!(
            error, "Unknown [tui] configuration key: showTip.",
            "{editor}"
        );
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 1, "{editor}");
        assert_eq!(requests[0]["method"], "config/read", "{editor}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn advisor_model_selection_updates_global_config() {
    let mut current = empty_config_snapshot();
    current.revision = 4;
    let advisor = ash_protocol::AdvisorConfig::new(ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("openai").unwrap(),
        ash_protocol::ModelId::new("gpt-ash").unwrap(),
    ));
    let mut saved = current.clone();
    saved.revision = 5;
    saved.advisor = Some(advisor.clone());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(1, serde_json::json!({"models":[]})),
            response(2, serde_json::to_value(&current).unwrap()),
            response(
                3,
                serde_json::json!({"revision":5,"generation":2,"disposition":"updated"}),
            ),
            response(4, serde_json::to_value(&saved).unwrap()),
            response(5, serde_json::json!({"providers":[]})),
        ]),
    });
    let crate::config::Event::AdvisorSaved(_, _) =
        super::execute(&mut client, super::Command::SetAdvisor(Some(advisor)))
            .await
            .unwrap()
    else {
        panic!("expected refreshed settings")
    };
    let requests = requests.lock().unwrap();
    assert_eq!(
        requests
            .iter()
            .map(|request| request["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "model/list",
            "config/read",
            "config/update",
            "config/read",
            "provider/list"
        ]
    );
    assert_eq!(requests[2]["params"]["expectedRevision"], 4);
    assert_eq!(requests[0]["params"], serde_json::json!({}));
    assert_eq!(
        requests[2]["params"]["advisor"]["model"],
        serde_json::json!({"provider":"openai","model":"gpt-ash"})
    );
    assert!(requests[2]["params"].get("tui").is_none());
    assert!(requests[2]["params"].get("model").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn advisor_off_command_preserves_the_selected_model() {
    let mut current = empty_config_snapshot();
    current.revision = 4;
    current.advisor = Some(ash_protocol::AdvisorConfig::new(
        ash_protocol::ModelRef::new(
            ash_protocol::ProviderId::new("openai").unwrap(),
            ash_protocol::ModelId::new("reviewer").unwrap(),
        ),
    ));
    let mut saved = current.clone();
    saved.revision = 5;
    saved.advisor.as_mut().unwrap().enabled = false;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(1, serde_json::to_value(&current).unwrap()),
            response(2, serde_json::to_value(&current).unwrap()),
            response(
                3,
                serde_json::json!({"revision":5,"generation":2,"disposition":"updated"}),
            ),
            response(4, serde_json::to_value(&saved).unwrap()),
            response(5, serde_json::json!({"providers":[]})),
        ]),
    });
    super::execute(&mut client, super::Command::SelectAdvisor("off".into()))
        .await
        .unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests[2]["method"], "config/update");
    assert_eq!(requests[2]["params"]["advisor"]["enabled"], false);
    assert_eq!(
        requests[2]["params"]["advisor"]["model"],
        serde_json::json!({"provider":"openai","model":"reviewer"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn advisor_model_command_selects_a_configured_provider_model() {
    use ash_app_server_protocol::protocol::model::{ModelCatalogEntry, ModelListResult};
    use ash_protocol::{AdvisorConfig, ModelCapabilities, ModelId, ModelRef, ProviderId};

    let model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("reviewer").unwrap(),
    );
    let mut current = empty_config_snapshot();
    current.revision = 4;
    current.providers.insert(
        "openai".into(),
        ash_app_server_protocol::protocol::config::ProviderConfigDto {
            model_acceleration: Default::default(),
            ultra_models: Default::default(),
            disabled_acceleration_options: Default::default(),
            connection: "openai".into(),
            provider: "openai".into(),
            custom: None,
            base_url: None,
            max_output_tokens: None,
            model_context: Default::default(),
        },
    );
    current.connections = current
        .providers
        .values()
        .map(|config| (config.connection.clone(), config.clone()))
        .collect();
    current.active_connections = current
        .providers
        .values()
        .map(|config| (config.provider.clone(), config.connection.clone()))
        .collect();
    let catalog = ModelListResult {
        catalog_statuses: Vec::new(),
        catalog_scopes: None,
        models: vec![ModelCatalogEntry {
            ultra_description: None,
            source: None,
            pricing: Vec::new(),
            retirement: None,
            description: None,
            discovered: None,
            model: model.clone(),
            display_name: "Reviewer".into(),

            context_window: None,

            maximum_context_window: None,
            default_context_window: None,
            long_context: None,
            selected_acceleration: None,
            ultra: None,
            acceleration_options: Vec::new(),
            auto_compact_token_limit: None,
            available_context_window: None,
            usable_context_window: None,
            capabilities: ModelCapabilities::UNKNOWN,
            settings: Default::default(),
            supported_reasoning_efforts: Vec::new(),
            default_reasoning_effort: None,
            effective_reasoning_effort: None,
            reasoning_effort_override: None,
            default_personality: None,
        }],
    };
    let mut saved = current.clone();
    saved.revision = 5;
    saved.advisor = Some(AdvisorConfig::new(model));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(1, serde_json::to_value(&current).unwrap()),
            response(2, serde_json::to_value(&catalog).unwrap()),
            response(3, serde_json::to_value(&current).unwrap()),
            response(
                4,
                serde_json::json!({"revision":5,"generation":2,"disposition":"updated"}),
            ),
            response(5, serde_json::to_value(&saved).unwrap()),
            response(6, serde_json::json!({"providers":[]})),
        ]),
    });
    super::execute(
        &mut client,
        super::Command::SelectAdvisor("openai/reviewer".into()),
    )
    .await
    .unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests[3]["method"], "config/update");
    assert_eq!(requests[3]["params"]["advisor"]["enabled"], true);
    assert_eq!(
        requests[3]["params"]["advisor"]["model"],
        serde_json::json!({"provider":"openai","model":"reviewer"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_config_write_uses_its_backend_contract_without_changing_tui_preferences() {
    let mut current = empty_config_snapshot();
    current.revision = 2;
    current.issues.auto_refresh_minutes = 30;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"revision":2,"generation":2,"disposition":"updated"}),
            ),
            response(2, serde_json::to_value(&current).unwrap()),
            response(3, serde_json::json!({"providers":[]})),
        ]),
    });
    super::set_issue_settings(
        &mut client,
        crate::config::IssueConfigEdit {
            expected_revision: 1,
            config: current.issues.clone(),
        },
    )
    .await
    .unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(
        requests
            .iter()
            .map(|request| request["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["issue/configure", "config/read", "provider/list"]
    );
    assert_eq!(requests[0]["params"]["expectedRevision"], 1);
    assert_eq!(
        requests[0]["params"]["config"],
        serde_json::json!({"autoRefreshMinutes":30})
    );
    assert!(requests[0]["params"].get("tui").is_none());
    assert!(requests[0]["params"].get("model").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn probing_unsaved_values_does_not_write_configuration_or_credentials() {
    for operation in [crate::config::provider::Operation::Test] {
        let current = empty_config_snapshot();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let mut client = AppServerClient::new(RecordingTransport {
            requests: requests.clone(),
            responses: VecDeque::from([
                response(
                    1,
                    serde_json::json!({"type":"failed","message":"Check the API key"}),
                ),
                response(2, serde_json::to_value(&current).unwrap()),
                response(3, serde_json::json!({"providers":[]})),
            ]),
        });
        let (_, result) = super::execute_connection(
            &mut client,
            crate::config::provider::Request {
                model: Some("alias".into()),
                id: crate::client::new_command_id("probe"),
                revision: 7,
                config: ash_app_server_protocol::protocol::config::ProviderConfigDto {
                    model_acceleration: Default::default(),
                    ultra_models: Default::default(),
                    disabled_acceleration_options: Default::default(),
                    connection: "custom-test".into(),
                    provider: "custom-test".into(),
                    custom: None,
                    base_url: Some("https://example.test/v1".into()),
                    max_output_tokens: None,
                    model_context: [(
                        "alias".into(),
                        ash_app_server_protocol::protocol::config::ModelContextConfigDto {
                            context_window: Some(272_000),
                            long_context: None,
                            auto_compact_token_limit: None,
                        },
                    )]
                    .into(),
                },
                key: Some(crate::config::ProviderApiKeyEdit::new(
                    "custom-test".into(),
                    "draft-key".into(),
                )),
                operation,
            },
        )
        .await
        .unwrap();
        assert_eq!(result.unwrap().unwrap_err(), "Check the API key");
        let requests = requests.lock().unwrap();
        assert_eq!(
            requests
                .iter()
                .map(|request| request["method"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["provider/probe", "config/read", "provider/list"]
        );
        assert_eq!(requests[0]["params"]["apiKey"], "draft-key");
        assert_eq!(
            requests[0]["params"]["config"]["baseUrl"],
            "https://example.test/v1"
        );
        if operation == crate::config::provider::Operation::Test {
            assert_eq!(requests[0]["params"]["model"], "alias");
        } else {
            assert!(requests[0]["params"]["model"].is_null());
        }
    }
}

fn response(id: u64, result: serde_json::Value) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
    .to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn probe_transport_failure_returns_without_writing_or_refreshing() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::new(),
    });
    let result = super::execute_connection(
        &mut client,
        crate::config::provider::Request {
            model: Some("alias".into()),
            id: crate::client::new_command_id("test"),
            revision: 0,
            config: ash_app_server_protocol::protocol::config::ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "custom-test".into(),
                provider: "custom-test".into(),
                custom: None,
                base_url: Some("https://example.test/v1".into()),
                max_output_tokens: None,
                model_context: Default::default(),
            },
            key: None,
            operation: crate::config::provider::Operation::Test,
        },
    )
    .await;
    assert!(result.is_err());
    assert_eq!(requests.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_provider_saves_settings_and_key_separately_then_refreshes() {
    let config = ash_app_server_protocol::protocol::config::ProviderConfigDto {
        model_acceleration: Default::default(),
        ultra_models: Default::default(),
        disabled_acceleration_options: Default::default(),
        connection: "custom-one".into(),
        provider: "custom-one".into(),
        custom: Some(
            ash_app_server_protocol::protocol::config::CustomProviderConfigDto {
                model_aliases: Some(std::collections::BTreeMap::from([(
                    "alias".into(),
                    "upstream-model".into(),
                )])),
                context_window: 272_000,
                order: 0,
                model: None,
                name: "Example".into(),
                protocol:
                    ash_app_server_protocol::protocol::config::CustomProviderProtocolDto::Responses,
            },
        ),
        base_url: Some("https://example.test/v1".into()),
        max_output_tokens: Some(2048),
        model_context: Default::default(),
    };
    let mut refreshed = empty_config_snapshot();
    refreshed.revision = 8;
    refreshed
        .providers
        .insert(config.provider.clone(), config.clone());
    refreshed.connections = refreshed
        .providers
        .values()
        .map(|config| (config.connection.clone(), config.clone()))
        .collect();
    refreshed.active_connections = refreshed
        .providers
        .values()
        .map(|config| (config.provider.clone(), config.connection.clone()))
        .collect();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(1, serde_json::to_value(empty_config_snapshot()).unwrap()),
            response(
                2,
                serde_json::json!({"revision":8,"generation":2,"disposition":"updated"}),
            ),
            response(
                3,
                serde_json::json!({"connection":"custom-one","apiKeyConfigured":true}),
            ),
            response(4, serde_json::to_value(refreshed).unwrap()),
            response(5, serde_json::json!({"providers":[]})),
        ]),
    });
    let result = super::execute(
        &mut client,
        super::Command::Connection(crate::config::provider::Request {
            model: Some("alias".into()),
            id: crate::client::new_command_id("test"),
            revision: 7,
            config: config.clone(),
            key: Some(crate::config::ProviderApiKeyEdit::new(
                "custom-one".into(),
                "test-key".into(),
            )),
            operation: crate::config::provider::Operation::Save,
        }),
    )
    .await
    .unwrap();
    assert!(matches!(result, super::Event::Connection(reply) if reply.result.is_ok()));
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 5);
    assert_eq!(requests[1]["method"], "provider/configure");
    assert_eq!(requests[1]["params"]["expectedRevision"], 7);
    assert_eq!(
        requests[1]["params"]["config"],
        serde_json::to_value(config).unwrap()
    );
    assert!(!requests[1].to_string().contains("test-key"));
    assert_eq!(requests[2]["method"], "provider/apiKey/set");
    assert_eq!(requests[2]["params"]["connection"], "custom-one");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_connection_update_does_not_send_key_or_report_saved() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(), responses: VecDeque::from([
            response(1, serde_json::to_value(empty_config_snapshot()).unwrap()),
            serde_json::json!({"jsonrpc":"2.0","id":2,"error":{"code":-32602,"message":"InvalidParams"}}).to_string(),
        ]),
    });
    let result = super::execute(
        &mut client,
        super::Command::Connection(crate::config::provider::Request {
            model: Some("alias".into()),
            id: crate::client::new_command_id("test"),
            revision: 7,
            config: ash_app_server_protocol::protocol::config::ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "openai-compatible".into(),
                provider: "openai-compatible".into(),
                custom: None,
                base_url: Some("invalid".into()),
                max_output_tokens: None,
                model_context: Default::default(),
            },
            key: Some(crate::config::ProviderApiKeyEdit::new(
                "openai-compatible".into(),
                "test-key".into(),
            )),
            operation: crate::config::provider::Operation::Save,
        }),
    )
    .await
    .unwrap();
    assert!(matches!(result, super::Event::Connection(reply) if reply.result.is_err()));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saving_keys_targets_the_exact_connection_and_leaves_activation_to_the_backend() {
    let id = "openai";
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"connection":id,"apiKeyConfigured":true}),
            ),
            response(2, serde_json::json!({"type":"models","models":[]})),
            response(3, serde_json::to_value(empty_config_snapshot()).unwrap()),
            response(4, serde_json::json!({"providers":[]})),
        ]),
    });
    let edit = crate::config::ProviderApiKeyEdit::new(id.into(), "fixture-key".into());
    let update = super::set_provider_api_key(&mut client, edit)
        .await
        .unwrap();
    assert_eq!(update.provider, id);
    assert_eq!(update.models, Some(Ok(0)));
    let requests = requests.lock().unwrap();
    assert_eq!(
        requests
            .iter()
            .map(|request| request["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "provider/apiKey/set",
            "provider/models/list",
            "config/read",
            "provider/list"
        ]
    );
    assert_eq!(
        requests[0]["params"],
        serde_json::json!({"connection":id,"apiKey":"fixture-key"})
    );
    assert_eq!(requests[1]["params"], serde_json::json!({"connection":id}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_model_discovery_does_not_report_api_key_save_as_failed() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests,
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"connection":"xai","apiKeyConfigured":true}),
            ),
            response(
                2,
                serde_json::json!({"type":"failed","failure":{"code":"authentication"}}),
            ),
            response(3, serde_json::to_value(empty_config_snapshot()).unwrap()),
            response(4, serde_json::json!({"providers":[]})),
        ]),
    });
    let update = super::set_provider_api_key(
        &mut client,
        crate::config::ProviderApiKeyEdit::new("xai".into(), "fixture-key".into()),
    )
    .await
    .unwrap();
    assert_eq!(update.models, Some(Err("Authentication".into())));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saving_unchanged_connection_with_no_model_still_configures_provider() {
    let mut current = empty_config_snapshot();
    let config = ash_app_server_protocol::protocol::config::ProviderConfigDto {
        model_acceleration: Default::default(),
        ultra_models: Default::default(),
        disabled_acceleration_options: Default::default(),
        connection: "openai".into(),
        provider: "openai".into(),
        custom: None,
        base_url: None,
        max_output_tokens: None,
        model_context: Default::default(),
    };
    current.providers.insert("openai".into(), config.clone());
    current.connections = current
        .providers
        .values()
        .map(|config| (config.connection.clone(), config.clone()))
        .collect();
    current.active_connections = current
        .providers
        .values()
        .map(|config| (config.provider.clone(), config.connection.clone()))
        .collect();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(1, serde_json::to_value(&current).unwrap()),
            response(
                2,
                serde_json::json!({"revision":8,"generation":2,"disposition":"updated"}),
            ),
            response(3, serde_json::to_value(&current).unwrap()),
            response(4, serde_json::json!({"providers":[]})),
        ]),
    });
    let result = super::execute(
        &mut client,
        super::Command::Connection(crate::config::provider::Request {
            model: Some("alias".into()),
            id: crate::client::new_command_id("test"),
            revision: current.revision,
            config,
            key: None,
            operation: crate::config::provider::Operation::Save,
        }),
    )
    .await
    .unwrap();
    assert!(matches!(result, super::Event::Connection(reply) if reply.result.is_ok()));
    let requests = requests.lock().unwrap();
    assert_eq!(
        requests
            .iter()
            .map(|request| request["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "config/read",
            "provider/configure",
            "config/read",
            "provider/list"
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn config_reset_saves_with_revision_and_preserves_other_values() {
    let mut current = empty_config_snapshot();
    current.revision = 7;
    let mut terminal = crate::config::TerminalSettings::default();
    terminal.set_input_mode(crate::thread::composer::ChatInputMode::Vim);
    terminal.set_memory_diagnostics(true);
    current.tui = terminal.write_to_tui(&current.tui).unwrap();
    current
        .tui
        .0
        .insert("theme".into(), serde_json::json!("ash-code-light"));
    let mut editor = crate::config::ConfigEditor::new(crate::config::config_choices(
        &current,
        &ProviderListResult {
            connection_selection: Default::default(),
            providers: Vec::new(),
        },
        terminal,
        crate::status::StatusLineSettings::default(),
    ));
    let crate::config::ConfigEditorOutcome::Action(
        crate::config::ConfigSelectionAction::SetVimMode(edit),
    ) = editor.handle_key(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::NONE))
    else {
        panic!("expected reset edit")
    };
    let mut saved = current.clone();
    saved.revision = 8;
    saved.tui = edit
        .status_line
        .write_to_tui(&edit.terminal.write_to_tui(&current.tui).unwrap());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"revision":8,"generation":2,"disposition":"updated"}),
            ),
            response(2, serde_json::to_value(&saved).unwrap()),
        ]),
    });
    let crate::config::Event::Updated(result) =
        super::execute(&mut client, super::Command::Edit(edit))
            .await
            .unwrap()
    else {
        panic!("expected refreshed settings")
    };
    assert_eq!(
        result.terminal.input_mode(),
        crate::thread::composer::ChatInputMode::Standard
    );
    assert!(result.terminal.memory_diagnostics());
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0]["method"], "config/update");
    assert_eq!(requests[1]["method"], "config/read");
    let params = &requests[0]["params"];
    assert_eq!(params["expectedRevision"], 7);
    assert_eq!(params["tui"]["inputMode"], "standard");
    assert_eq!(params["tui"]["memoryDiagnostics"], true);
    assert_eq!(params["tui"]["theme"], serde_json::json!("ash-code-light"));
    assert!(params.get("gui").is_none());
    assert!(params.get("model").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memories_toggle_updates_backend_features_and_preserves_other_overrides() {
    let mut current = empty_config_snapshot();
    current.features = features::resolve(
        &[
            (features::Feature::Queue, false),
            (features::Feature::Memories, true),
        ]
        .into_iter()
        .collect(),
    );
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"revision":1,"generation":1,"disposition":"updated"}),
            ),
            response(2, serde_json::to_value(&current).unwrap()),
        ]),
    });
    super::set_memories(
        &mut client,
        crate::config::ConfigEdit {
            terminal: Default::default(),
            status_line: Default::default(),
            server_config: current,
            providers: ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        },
    )
    .await
    .unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests[0]["method"], "config/update");
    assert_eq!(
        requests[0]["params"]["features"],
        serde_json::json!({"queue":false,"memories":true})
    );
    assert!(requests[0]["params"].get("tui").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_settings_update_only_the_shared_git_section() {
    let mut current = empty_config_snapshot();
    current.revision = 7;
    current.git.autofetch = ash_app_server_protocol::protocol::config::GitAutoFetchModeDto::All;
    current.git.autofetch_period = 300;
    let mut saved = current.clone();
    saved.revision = 8;
    let requests = Arc::new(Mutex::new(Vec::new()));
    let mut client = AppServerClient::new(RecordingTransport {
        requests: requests.clone(),
        responses: VecDeque::from([
            response(
                1,
                serde_json::json!({"revision":8,"generation":2,"disposition":"updated"}),
            ),
            response(2, serde_json::to_value(&saved).unwrap()),
        ]),
    });
    let crate::config::Event::Updated(_) = super::execute(
        &mut client,
        super::Command::SetGit(crate::config::ConfigEdit {
            terminal: Default::default(),
            status_line: Default::default(),
            server_config: current,
            providers: ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        }),
    )
    .await
    .unwrap() else {
        panic!("expected refreshed settings");
    };
    let requests = requests.lock().unwrap();
    assert_eq!(requests[0]["method"], "config/update");
    assert_eq!(requests[0]["params"]["expectedRevision"], 7);
    assert_eq!(
        requests[0]["params"]["git"],
        serde_json::json!({"autofetch":"all","autofetchPeriod":300,"rebaseWhenSync":false})
    );
    assert!(requests[0]["params"].get("tui").is_none());
}
