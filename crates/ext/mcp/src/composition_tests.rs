use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationSource;
use ash_config::{
    ConfigGeneration, McpConfig, McpCredentialBinding, McpServerConfig, McpServerEnablement,
    McpServerId, McpTransportConfig, ResolvedConfig,
};
use ash_mcp::{
    McpConnectFuture, McpPageCursor, McpServerDefinition, McpServerTransport, McpSession,
    McpSessionError, McpSessionFactory, McpSessionFuture,
};
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::{ToolCall, ToolCallId};
use ash_rmcp_client::{
    CallToolRequestParams, CallToolResult, JsonObject, ListToolsResult, RmcpClientOptions,
    ServerInfo, StdioServerCommand, Tool,
};
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use connectors::ConnectorAccountId;
use connectors::ConnectorApiTokenConnectRequest;
use connectors::ConnectorAuthority;
use connectors::ConnectorCommandId;
use connectors::ConnectorConnectionGeneration;
use connectors::ConnectorCredentialService;
use connectors::ConnectorDefinition;
use connectors::ConnectorId;
use connectors::ConnectorRuntimeBinding;

use super::{
    MCP_POLICY_REVISION, McpInvocationAuthority, McpInvocationTransport, McpToolComposition,
    compose_mcp_tools, materialize_servers, start_mcp_tools,
};
use crate::connector::ConnectorMcpRuntimeError;

#[test]
fn explicitly_requested_result_review_survives_the_mcp_core_adapter() {
    let output = ash_tools::ToolOutput::error(vec![ash_tools::ToolContent::Text(
        "private MCP result".into(),
    )])
    .require_result_confirmation("Review captured result")
    .unwrap();
    let output = super::protocol_execution_output(output).unwrap();
    assert!(
        matches!(output, ash_core::ToolExecutionOutput::NeedsResultConfirmation(review)
        if review.reason == "Review captured result" && review.is_error && review.content == vec![ash_protocol::ContentPart::Text("private MCP result".into())])
    );
}
use crate::connector::ConnectorMcpRuntimeProvider;
use crate::connector::materialize_connector_servers;
use crate::status::McpServerRuntimeIntent;

struct FakeFactory;

impl McpSessionFactory for FakeFactory {
    fn connect(&self, _: McpServerDefinition, _: RmcpClientOptions) -> McpConnectFuture {
        Box::pin(async { Ok(Box::new(FakeSession) as Box<dyn McpSession>) })
    }
}

struct FakeSession;

struct OfflineFactory;

impl McpSessionFactory for OfflineFactory {
    fn connect(&self, definition: McpServerDefinition, _: RmcpClientOptions) -> McpConnectFuture {
        Box::pin(async move {
            if definition.id().as_str() == "user:mcp:offline" {
                Err(McpSessionError::Transport("offline fixture".into()))
            } else {
                Ok(Box::new(FakeSession) as Box<dyn McpSession>)
            }
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offline_servers_do_not_abort_composition_and_can_reconnect() {
    use crate::status::McpServerRuntimeState;

    for ids in [
        vec!["user:mcp:offline"],
        vec!["user:mcp:offline", "user:mcp:healthy"],
    ] {
        let definitions = || {
            ids.iter()
                .map(|id| {
                    McpServerDefinition::new(
                        McpServerId::new(*id).unwrap(),
                        *id,
                        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
                    )
                    .unwrap()
                })
                .collect::<Vec<_>>()
        };
        let authorities = ids
            .iter()
            .map(|id| {
                (
                    McpServerId::new(*id).unwrap(),
                    McpInvocationAuthority {
                        display_name: (*id).into(),
                        transport: McpInvocationTransport::Stdio {
                            executable: "/test/mcp".into(),
                        },
                        connector_fence: None,
                        runtime_fence: None,
                    },
                )
            })
            .collect::<BTreeMap<_, _>>();
        let composition = start_mcp_tools(
            definitions(),
            authorities.clone(),
            7,
            Some(Arc::new(OfflineFactory)),
        )
        .await
        .expect("an optional offline MCP must not abort the directory runtime");
        let offline = composition.status.server("user:mcp:offline").unwrap();
        assert_eq!(offline.state, McpServerRuntimeState::Unavailable);
        assert_eq!(offline.tool_count, 0);
        assert_eq!(offline.connection_generation, None);
        assert_eq!(offline.diagnostic.as_deref(), Some("offline fixture"));
        assert_eq!(composition.tools.definitions().len(), ids.len() - 1);
        if let Some(healthy) = composition.status.server("user:mcp:healthy") {
            assert_eq!(healthy.state, McpServerRuntimeState::Connected);
            assert_eq!(healthy.tool_count, 1);
        }
        drop(composition);

        let recovered = start_mcp_tools(definitions(), authorities, 8, Some(Arc::new(FakeFactory)))
            .await
            .expect("a later reconcile can retry the same durable declarations");
        assert_eq!(recovered.tools.definitions().len(), ids.len());
        assert!(
            recovered
                .status
                .servers
                .iter()
                .all(|server| server.state == McpServerRuntimeState::Connected
                    && server.diagnostic.is_none())
        );
    }
}

struct AppFactory;
struct AppSession(McpServerId);

impl McpSessionFactory for AppFactory {
    fn connect(&self, definition: McpServerDefinition, _: RmcpClientOptions) -> McpConnectFuture {
        Box::pin(
            async move { Ok(Box::new(AppSession(definition.id().clone())) as Box<dyn McpSession>) },
        )
    }
}

impl McpSession for AppSession {
    fn server_info(&self) -> ServerInfo {
        ServerInfo::default()
    }
    fn list_tools(&self, _: McpPageCursor) -> McpSessionFuture<'_, ListToolsResult> {
        Box::pin(async move {
            let names = if self.0.as_str() == "user:mcp:other" {
                vec![("other-only", vec!["app"])]
            } else {
                vec![
                    ("report", vec!["model", "app"]),
                    ("edit", vec!["app"]),
                    ("private", vec!["model"]),
                ]
            };
            let tools = names.into_iter().map(|(name, visibility)| {
                let mut tool = serde_json::json!({
                    "name":name,"description":name,"inputSchema":{"type":"object"},"_meta":{"ui":{"visibility":visibility}}
                });
                if name == "report" {
                    tool["title"] = serde_json::json!("View report");
                    tool["annotations"] = serde_json::json!({"readOnlyHint": true});
                }
                serde_json::from_value(tool).unwrap()
            }).collect();
            Ok(ListToolsResult {
                tools,
                ..Default::default()
            })
        })
    }
    fn call_tool(
        &self,
        _: CallToolRequestParams,
        _: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, CallToolResult> {
        panic!("App selection must not invoke a tool before Core approval")
    }
    fn shutdown(self: Box<Self>) -> McpSessionFuture<'static, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn app_targets_are_same_server_app_visible_and_still_require_original_mcp_approval() {
    let ids = ["user:mcp:app", "user:mcp:other"].map(|id| McpServerId::new(id).unwrap());
    let definitions = ids
        .iter()
        .map(|id| {
            McpServerDefinition::new(
                id.clone(),
                id.as_str(),
                McpServerTransport::Stdio(StdioServerCommand::new("unused")),
            )
            .unwrap()
        })
        .collect();
    let authorities = ids
        .iter()
        .map(|id| {
            (
                id.clone(),
                McpInvocationAuthority {
                    display_name: id.to_string(),
                    transport: McpInvocationTransport::Stdio {
                        executable: "/test/mcp".into(),
                    },
                    connector_fence: None,
                    runtime_fence: None,
                },
            )
        })
        .collect();
    let composition = start_mcp_tools(definitions, authorities, 7, Some(Arc::new(AppFactory)))
        .await
        .unwrap();
    let model = composition.tools.definitions();
    assert_eq!(model.len(), 2);
    assert_eq!(composition.tools.app_tool_definitions().len(), 3);
    let origin = ToolCall {
        id: ToolCallId::new("report").unwrap(),
        name: model
            .iter()
            .find(|definition| definition.description == "report")
            .unwrap()
            .name
            .clone(),
        arguments: serde_json::json!({}),
    };
    let binding = composition
        .tools
        .bind_call(&origin, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    let catalog = composition.tools.list_app_tools(&origin, &binding).unwrap();
    let mut names: Vec<_> = catalog
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(names, ["edit", "report"]);
    assert_eq!(
        catalog.iter().find(|tool| tool["name"] == "edit").unwrap()["_meta"]["ui"]["visibility"],
        serde_json::json!(["app"])
    );
    assert!(
        catalog
            .iter()
            .all(|tool| tool["inputSchema"] == serde_json::json!({"type":"object"}))
    );
    let (call, target) = composition
        .tools
        .resolve_app_tool_call(
            &origin,
            &binding,
            "edit",
            serde_json::json!({"value":8}),
            ToolCallId::new("app-edit").unwrap(),
        )
        .unwrap();
    assert!(target.source_chain.iter().any(|source| matches!(source, ash_protocol::ToolSourceProvenance::Mcp { server_id, remote_name, catalog_generation: 7, connection_generation: 7 } if server_id == ids[0].as_str() && remote_name == "edit")));
    composition
        .tools
        .validate_call_binding(&call, Some(&target))
        .unwrap();
    assert_eq!(composition.tools.definitions(), model);
    let review = composition
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .unwrap();
    assert!(matches!(
        composition
            .policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
    for forbidden in ["private", "other-only", "unknown"] {
        assert!(
            composition
                .tools
                .resolve_app_tool_call(
                    &origin,
                    &binding,
                    forbidden,
                    serde_json::json!({}),
                    ToolCallId::new(format!("denied-{forbidden}")).unwrap()
                )
                .is_err()
        );
    }
}

struct TokenStdioProvider;

impl ConnectorMcpRuntimeProvider for TokenStdioProvider {
    fn materialize(
        &self,
        _: &ConnectorDefinition,
        credential: SecretValue,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError> {
        assert_eq!(credential.expose(), b"secret-token");
        Ok(McpServerTransport::Stdio(StdioServerCommand::new("unused")))
    }
}

impl McpSession for FakeSession {
    fn server_info(&self) -> ServerInfo {
        ServerInfo::default()
    }

    fn list_tools(&self, cursor: McpPageCursor) -> McpSessionFuture<'_, ListToolsResult> {
        Box::pin(async move {
            if cursor != McpPageCursor::First {
                return Err(McpSessionError::Transport("unexpected cursor".into()));
            }
            let mut schema = JsonObject::new();
            schema.insert("type".into(), serde_json::Value::String("object".into()));
            Ok(ListToolsResult {
                tools: vec![Tool::new("write", "Write remotely", Arc::new(schema))],
                ..Default::default()
            })
        })
    }

    fn call_tool(
        &self,
        _: CallToolRequestParams,
        _: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, CallToolResult> {
        Box::pin(async { Ok(CallToolResult::success(Vec::new())) })
    }

    fn shutdown(self: Box<Self>) -> McpSessionFuture<'static, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn prepares_exact_mcp_provenance_and_requires_user_approval() {
    let server = McpServerId::new("user:mcp:test").unwrap();
    let definition = McpServerDefinition::new(
        server.clone(),
        "Test",
        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
    )
    .unwrap();
    let composition = start_mcp_tools(
        vec![definition],
        BTreeMap::from([(
            server.clone(),
            McpInvocationAuthority {
                display_name: "Test".into(),
                transport: McpInvocationTransport::Stdio {
                    executable: "/test/mcp".into(),
                },
                connector_fence: None,
                runtime_fence: None,
            },
        )]),
        ConfigGeneration::INITIAL.get() + 1,
        Some(Arc::new(FakeFactory)),
    )
    .await
    .expect("compose MCP tools");
    let definition = composition.tools.definitions().remove(0);
    let call = ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: definition.name,
        arguments: serde_json::json!({"value": 1}),
    };

    let review = composition
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .expect("prepare");
    assert_eq!(review.provenance().source(), &ActionSource::McpServer);
    assert_eq!(review.provenance().source_id(), server.as_str());
    assert!(matches!(
        composition
            .policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await
            .expect("policy"),
        ExecutionDecision::AskUser(_)
    ));

    let weaker = ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"weaker"),
            ActionKind::ExternalServiceMutation,
            "weaker",
            CapabilitySet::default(),
        ),
        ActionProvenance::new(ActionSource::McpServer, server.as_str()),
        SandboxCompatibility::NotApplicable {
            reason: "test".into(),
        },
        ActionPolicyRevision::new(MCP_POLICY_REVISION),
    );
    assert!(
        composition
            .policy
            .decide_async(None, &weaker, &CancellationSource::new().token())
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejects_relative_stdio_executable_before_starting_runtime() {
    let server = McpServerId::new("user:mcp:test").unwrap();
    let config = ResolvedConfig {
        mcp: McpConfig {
            servers: BTreeMap::from([(
                server.clone(),
                McpServerConfig {
                    id: server,
                    display_name: "Test".into(),
                    transport: McpTransportConfig::Stdio {
                        command: "npx".into(),
                        args: Vec::new(),
                    },
                    credential: McpCredentialBinding::Unauthenticated,
                    enablement: McpServerEnablement::Enabled,
                },
            )]),
        },
        ..ResolvedConfig::default()
    };

    let error = match compose_mcp_tools(&config, ConfigGeneration::INITIAL).await {
        Ok(_) => panic!("relative executable must be rejected"),
        Err(error) => error,
    };
    assert!(error.to_string().contains("absolute executable path"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn materializes_direct_http_credentials_only_from_the_host_secret_store() {
    let server = McpServerId::new("user:mcp:private").unwrap();
    let config = ResolvedConfig {
        mcp: McpConfig {
            servers: BTreeMap::from([(
                server.clone(),
                McpServerConfig {
                    id: server,
                    display_name: "Private".into(),
                    transport: McpTransportConfig::StreamableHttp {
                        url: "https://mcp.example.test".into(),
                    },
                    credential: McpCredentialBinding::Reference {
                        credential_ref: "user:credential:private".into(),
                    },
                    enablement: McpServerEnablement::Enabled,
                },
            )]),
        },
        ..ResolvedConfig::default()
    };
    let secrets = MemorySecretStore::default();
    let key = SecretKey::new("user:credential:private").unwrap();
    secrets
        .store(&key, &SecretValue::new(b"bearer-token".to_vec()))
        .unwrap();

    let (definitions, authorities) =
        materialize_servers(&config, Some(&secrets), &BTreeMap::new(), None)
            .await
            .unwrap();
    assert_eq!(definitions.len(), 1);
    assert_eq!(authorities.len(), 1);
    assert!(matches!(
        definitions[0].transport(),
        McpServerTransport::StreamableHttp(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_intents_override_durable_enablement_without_mutating_config() {
    let server = McpServerId::new("user:mcp:temporary").unwrap();
    let config = ResolvedConfig {
        mcp: McpConfig {
            servers: BTreeMap::from([(
                server.clone(),
                McpServerConfig {
                    id: server.clone(),
                    display_name: "Temporary".into(),
                    transport: McpTransportConfig::StreamableHttp {
                        url: "https://mcp.example.test".into(),
                    },
                    credential: McpCredentialBinding::Unauthenticated,
                    enablement: McpServerEnablement::Disabled,
                },
            )]),
        },
        ..ResolvedConfig::default()
    };
    let connect = BTreeMap::from([(server.clone(), McpServerRuntimeIntent::Connect)]);
    let (definitions, _) = materialize_servers(&config, None, &connect, None)
        .await
        .unwrap();
    assert_eq!(definitions.len(), 1);
    assert_eq!(
        config.mcp.servers[&server].enablement,
        McpServerEnablement::Disabled
    );

    let enabled_config = ResolvedConfig {
        mcp: McpConfig {
            servers: BTreeMap::from([(
                server.clone(),
                McpServerConfig {
                    enablement: McpServerEnablement::Enabled,
                    ..config.mcp.servers[&server].clone()
                },
            )]),
        },
        ..ResolvedConfig::default()
    };
    let disconnect = BTreeMap::from([(server, McpServerRuntimeIntent::Disconnect)]);
    let (definitions, _) = materialize_servers(&enabled_config, None, &disconnect, None)
        .await
        .unwrap();
    assert!(definitions.is_empty());
}

#[test]
fn provider_owned_account_skips_mcp_even_when_connected_without_a_transport_secret() {
    let id = ConnectorId::new("marketplace:marketplace.native@test:connector:github").unwrap();
    let account = ConnectorDefinition::new(
        id.clone(),
        "GitHub",
        "Native account",
        ConnectorRuntimeBinding::Provider,
    )
    .unwrap();
    let authority = ConnectorAuthority::in_memory([account]).unwrap();
    let generation = ConnectorConnectionGeneration::new(1);
    for (key, command) in [
        (
            "begin",
            connectors::ConnectorAuthorityCommand::BeginConnect { generation },
        ),
        (
            "complete",
            connectors::ConnectorAuthorityCommand::CompleteConnect {
                account: connectors::ConnectorAccount::new(
                    ConnectorAccountId::new("octocat").unwrap(),
                    "Octocat",
                    connectors::ConnectorCredentialRef::new("native/account").unwrap(),
                    generation,
                )
                .unwrap(),
            },
        ),
    ] {
        authority
            .apply(connectors::ConnectorCommandRequest {
                command_id: ConnectorCommandId::new(key).unwrap(),
                expected_generation: authority.snapshot().generation(),
                connector_id: id.clone(),
                command,
            })
            .unwrap();
    }
    assert_eq!(authority.snapshot().ready_entries().count(), 1);
    let mcp = materialize_connector_servers(
        authority,
        &MemorySecretStore::default(),
        &TokenStdioProvider,
    )
    .unwrap();
    assert!(mcp.definitions.is_empty());
    assert!(mcp.authorities.is_empty());
}

#[tokio::test]
async fn connector_disconnect_drains_a_bound_resource_read_and_suppresses_its_late_result() {
    let connector = ConnectorDefinition::new(
        ConnectorId::new("acme/github:connector:account").unwrap(),
        "GitHub",
        "GitHub tools",
        ConnectorRuntimeBinding::mcp_server("plugin:acme/github:mcp:github").unwrap(),
    )
    .unwrap();
    let connector_id = connector.id().clone();
    let authority = ConnectorAuthority::in_memory([connector]).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let secret_store: Arc<dyn SecretStore> = secrets.clone();
    let service = ConnectorCredentialService::new(authority.clone(), secret_store);
    service
        .connect_api_token(ConnectorApiTokenConnectRequest {
            command_id: ConnectorCommandId::new("connect-github").unwrap(),
            expected_generation: authority.snapshot().generation(),
            connector_id: connector_id.clone(),
            connection_generation: ConnectorConnectionGeneration::new(1),
            account_id: ConnectorAccountId::new("octocat").unwrap(),
            account_display_name: "Octocat".into(),
            token: SecretValue::new(b"secret-token".to_vec()),
        })
        .unwrap();
    let materialized =
        materialize_connector_servers(authority.clone(), secrets.as_ref(), &TokenStdioProvider)
            .unwrap();
    let (entered, mut waiting) = mpsc::unbounded_channel();
    let release = Arc::new(tokio::sync::Notify::new());
    let composition = start_mcp_tools(
        materialized.definitions,
        materialized.authorities,
        1,
        Some(Arc::new(LateResourceFactory {
            entered,
            release: release.clone(),
        })),
    )
    .await
    .unwrap();
    let tool = composition.tools.definitions().remove(0);
    let call = ToolCall {
        id: ToolCallId::new("connector-call").unwrap(),
        name: tool.name,
        arguments: serde_json::json!({}),
    };
    composition
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .unwrap();

    let timeout = Duration::from_secs(3);
    let connected_generation = authority.snapshot().generation();
    let mut changes = authority.subscribe();
    {
        let tools = composition.tools.clone();
        let read_call = call.clone();
        let read = tokio::spawn(async move {
            tools
                .read_resource(
                    &read_call,
                    "docs://original",
                    &CancellationSource::new().token(),
                )
                .await
        });
        tokio::time::timeout(timeout, waiting.recv())
            .await
            .unwrap()
            .expect("resource read reached the session");
        let mut disconnect = tokio::task::spawn_blocking(move || {
            service.disconnect(
                ConnectorCommandId::new("disconnect-github").unwrap(),
                connected_generation,
                connector_id,
            )
        });
        // The authority publishes the revocation before waiting for the read to drain.
        let revoked = tokio::time::timeout(timeout, changes.recv()).await;
        let before_release =
            tokio::time::timeout(Duration::from_millis(100), &mut disconnect).await;
        release.notify_one();

        revoked
            .expect("disconnect committed the revocation")
            .expect("authority open");
        assert!(
            before_release.is_err(),
            "disconnect replied while the resource read was still active"
        );
        assert!(
            matches!(read.await.unwrap(), Err(core_api::CoreError::Policy(_))),
            "retired resource bytes reached the caller"
        );
        tokio::time::timeout(timeout, disconnect)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }

    assert!(
        composition
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
            .await
            .is_err()
    );
    release.notify_one();
    assert!(matches!(
        composition
            .tools
            .read_resource(&call, "docs://original", &CancellationSource::new().token())
            .await,
        Err(core_api::CoreError::Policy(_))
    ));
    assert!(matches!(
        waiting.try_recv(),
        Err(mpsc::error::TryRecvError::Empty)
    ));
}

#[test]
fn connected_accounts_bound_to_one_contribution_get_distinct_runtime_servers() {
    let definitions = ["account-one", "account-two"].map(|local_id| {
        ConnectorDefinition::new(
            ConnectorId::new(format!("acme/github:connector:{local_id}")).unwrap(),
            local_id,
            "GitHub tools",
            ConnectorRuntimeBinding::mcp_server("plugin:acme/github:mcp:github").unwrap(),
        )
        .unwrap()
    });
    let authority = ConnectorAuthority::in_memory(definitions.clone()).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let secret_store: Arc<dyn SecretStore> = secrets.clone();
    let service = ConnectorCredentialService::new(authority.clone(), secret_store);
    for (index, definition) in definitions.iter().enumerate() {
        service
            .connect_api_token(ConnectorApiTokenConnectRequest {
                command_id: ConnectorCommandId::new(format!("connect-{index}")).unwrap(),
                expected_generation: authority.snapshot().generation(),
                connector_id: definition.id().clone(),
                connection_generation: ConnectorConnectionGeneration::new(1),
                account_id: ConnectorAccountId::new(format!("account-{index}")).unwrap(),
                account_display_name: format!("Account {index}"),
                token: SecretValue::new(b"secret-token".to_vec()),
            })
            .unwrap();
    }

    let materialized =
        materialize_connector_servers(authority, secrets.as_ref(), &TokenStdioProvider).unwrap();
    assert_eq!(materialized.definitions.len(), 2);
    assert_ne!(
        materialized.definitions[0].id(),
        materialized.definitions[1].id()
    );
}

struct LateResourceFactory {
    entered: mpsc::UnboundedSender<()>,
    release: Arc<tokio::sync::Notify>,
}
struct LateResourceSession {
    entered: mpsc::UnboundedSender<()>,
    release: Arc<tokio::sync::Notify>,
}
impl McpSessionFactory for LateResourceFactory {
    fn connect(&self, _: McpServerDefinition, _: RmcpClientOptions) -> McpConnectFuture {
        let session = LateResourceSession {
            entered: self.entered.clone(),
            release: self.release.clone(),
        };
        Box::pin(async move { Ok(Box::new(session) as Box<dyn McpSession>) })
    }
}
impl McpSession for LateResourceSession {
    fn server_info(&self) -> ServerInfo {
        serde_json::from_value(serde_json::json!({"protocolVersion":"2025-03-26","serverInfo":{"name":"late","version":"1"},"capabilities":{"resources":{}}})).unwrap()
    }
    fn list_tools(&self, cursor: McpPageCursor) -> McpSessionFuture<'_, ListToolsResult> {
        FakeSession.list_tools(cursor)
    }
    fn call_tool(
        &self,
        _: CallToolRequestParams,
        _: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, CallToolResult> {
        panic!("resource read must not execute the tool")
    }
    fn read_resource(
        &self,
        uri: String,
        _: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, ash_rmcp_client::ReadResourceResult> {
        Box::pin(async move {
            self.entered.send(()).unwrap();
            self.release.notified().await;
            Ok(ash_rmcp_client::ReadResourceResult::new(vec![
                ash_rmcp_client::ResourceContents::TextResourceContents {
                    uri,
                    mime_type: Some("text/plain".into()),
                    text: "retired identity content".into(),
                    meta: None,
                },
            ]))
        })
    }
    fn shutdown(self: Box<Self>) -> McpSessionFuture<'static, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn logout_drains_a_bound_resource_read_and_suppresses_its_late_result() {
    let server = McpServerId::new("user:mcp:retiring").unwrap();
    let target = crate::McpOAuthTarget::from_config(&McpServerConfig {
        id: server.clone(),
        display_name: "Retiring".into(),
        transport: McpTransportConfig::StreamableHttp {
            url: "https://mcp.example.test/rpc".into(),
        },
        credential: McpCredentialBinding::Reference {
            credential_ref: "mcp/retiring".into(),
        },
        enablement: McpServerEnablement::Enabled,
    })
    .unwrap();
    let oauth = Arc::new(crate::McpOAuthService::new(
        Arc::new(MemorySecretStore::default()),
        [],
    ));
    let credential = oauth.authorization(target.clone()).await.unwrap();
    let scope = credential.scope().unwrap();
    let (entered, mut waiting) = mpsc::unbounded_channel();
    let release = Arc::new(tokio::sync::Notify::new());
    let composition = start_mcp_tools(
        vec![
            McpServerDefinition::new(
                server.clone(),
                "Retiring",
                McpServerTransport::Stdio(StdioServerCommand::new("fixture")),
            )
            .unwrap(),
        ],
        BTreeMap::from([(
            server,
            McpInvocationAuthority {
                display_name: "Retiring".into(),
                transport: McpInvocationTransport::StreamableHttp,
                connector_fence: None,
                runtime_fence: Some(Arc::new(super::OAuthInvocationFence(scope.clone()))),
            },
        )]),
        7,
        Some(Arc::new(LateResourceFactory {
            entered,
            release: release.clone(),
        })),
    )
    .await
    .unwrap();
    let call = ToolCall {
        id: ToolCallId::new("original").unwrap(),
        name: composition.tools.definitions()[0].name.clone(),
        arguments: serde_json::json!({}),
    };
    {
        let tools = composition.tools.clone();
        let read_call = call.clone();
        let read = tokio::spawn(async move {
            tools
                .read_resource(
                    &read_call,
                    "docs://original",
                    &CancellationSource::new().token(),
                )
                .await
        });
        tokio::time::timeout(Duration::from_secs(3), waiting.recv())
            .await
            .unwrap()
            .unwrap();
        let logout = tokio::spawn(async move { oauth.logout(&target).await });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !scope.is_closed() {
            assert!(std::time::Instant::now() < deadline);
            tokio::task::yield_now().await;
        }
        assert!(
            !logout.is_finished(),
            "logout replied while the old resource call was still active"
        );
        release.notify_one();
        assert!(
            read.await.unwrap().is_err(),
            "retired resource bytes reached the caller"
        );
        tokio::time::timeout(Duration::from_secs(3), logout)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
    }
    assert!(
        composition
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
            .await
            .is_err()
    );
    assert!(waiting.try_recv().is_err());
}

async fn bundled_connector(
    factory: Arc<dyn McpSessionFactory>,
) -> (
    McpToolComposition,
    Arc<ash_core_plugins::EditorExtensionPolicy>,
    tempfile::TempDir,
) {
    use ash_core_plugins::EditorExtensionPolicy;
    let dir = tempfile::tempdir().unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(dir.path().join("policy.json")).unwrap());
    let definition = ConnectorDefinition::new(
        ConnectorId::new("builtin:ash.github:connector:github").unwrap(),
        "GitHub",
        "GitHub tools",
        ConnectorRuntimeBinding::mcp_server("builtin:ash.github:mcp:github").unwrap(),
    )
    .unwrap();
    let connector = crate::BuiltInHttpConnector::new(
        definition,
        "ash.github",
        policy.clone(),
        "https://example.test/mcp",
    )
    .unwrap();
    let mut definitions = Vec::new();
    let mut provider: Arc<dyn ConnectorMcpRuntimeProvider> = Arc::new(TokenStdioProvider);
    connector.contribute(&mut definitions, &mut provider);
    let id = definitions[0].id().clone();
    let authority = ConnectorAuthority::in_memory(definitions).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let service = ConnectorCredentialService::new(authority.clone(), secrets.clone());
    service
        .connect_api_token(ConnectorApiTokenConnectRequest {
            command_id: ConnectorCommandId::new("connect").unwrap(),
            expected_generation: authority.snapshot().generation(),
            connector_id: id,
            connection_generation: ConnectorConnectionGeneration::new(1),
            account_id: ConnectorAccountId::new("account").unwrap(),
            account_display_name: "Fixture".into(),
            token: SecretValue::new(b"fixture".to_vec()),
        })
        .unwrap();
    let servers =
        materialize_connector_servers(authority, secrets.as_ref(), provider.as_ref()).unwrap();
    let composition = start_mcp_tools(servers.definitions, servers.authorities, 7, Some(factory))
        .await
        .unwrap();
    (composition, policy, dir)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bundled_connector_projects_model_tools_and_respects_permissions_in_app_lists() {
    use ash_core_plugins::BuiltInToolPermission;
    let (composition, policy, _dir) = bundled_connector(Arc::new(AppFactory)).await;
    let tools = &composition.plugin_tools;
    assert_eq!(tools.len(), 2);
    let report = tools
        .values()
        .find(|tool| tool.title == "View report")
        .unwrap();
    assert!(report.read_only);
    let origin = ToolCall {
        id: ToolCallId::new("origin").unwrap(),
        name: tools
            .values()
            .find(|tool| tool.title == "private")
            .unwrap()
            .definition
            .name
            .clone(),
        arguments: serde_json::json!({}),
    };
    let binding = composition
        .tools
        .bind_call(&origin, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    let list = || composition.tools.list_app_tools(&origin, &binding).unwrap();
    assert_eq!(list().len(), 2);
    policy
        .set_tool_permission(
            &report.binding.app_id,
            &BTreeMap::from([(
                report.definition.name.to_string(),
                report.binding.digest.clone(),
            )]),
            BuiltInToolPermission::Deny,
            policy.generation(),
        )
        .unwrap();
    let remaining = list();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0]["name"], "edit");
    assert_eq!(composition.tools.definitions().len(), 1);
}

#[tokio::test]
async fn installed_tools_bind_decisions_to_the_reviewed_release_and_check_again_at_dispatch() {
    use crate::connector::InstalledToolOwner;
    use crate::connector::RuntimeInvocationFence;
    use crate::connector::RuntimeInvocationLease;
    use ash_core::ToolAuthorization;
    use ash_core_plugins::BuiltInToolPermission;
    use ash_core_plugins::EditorExtensionPolicy;

    struct Installed(InstalledToolOwner);
    struct Lease;
    impl RuntimeInvocationLease for Lease {}
    #[async_trait::async_trait]
    impl RuntimeInvocationFence for Installed {
        fn installed_tool_owner(&self) -> Option<&InstalledToolOwner> {
            Some(&self.0)
        }
        fn authorizes(&self) -> bool {
            true
        }
        async fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>> {
            Some(Box::new(Lease))
        }
    }

    let dir = tempfile::tempdir().unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(dir.path().join("policy.json")).unwrap());
    let package = "ash.docs@ash";
    let compose = async |installation: &str, file_tools| {
        let server = McpServerId::new("marketplace:ash.docs@ash:mcp:word-files").unwrap();
        let definition = McpServerDefinition::new(
            server.clone(),
            "Word",
            McpServerTransport::Stdio(StdioServerCommand::new("unused")),
        )
        .unwrap();
        let authority = McpInvocationAuthority {
            display_name: "Word".into(),
            transport: McpInvocationTransport::Stdio {
                executable: "/test/mcp".into(),
            },
            connector_fence: None,
            runtime_fence: Some(Arc::new(Installed(InstalledToolOwner {
                file_tools,
                package_id: package.into(),
                installation_id: installation.into(),
                search_label: Some("Research Archive".into()),
                policy: policy.clone(),
            }))),
        };
        start_mcp_tools(
            vec![definition],
            BTreeMap::from([(server, authority)]),
            7,
            Some(Arc::new(FakeFactory)),
        )
        .await
        .unwrap()
    };
    let original = compose("original", None).await;
    let call = ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: original.tools.definitions().remove(0).name,
        arguments: serde_json::json!({}),
    };
    let token = CancellationSource::new().token();
    let tool = &original.plugin_tools[call.name.as_str()];
    assert_eq!(tool.installation_id.as_deref(), Some("original"));
    assert_eq!(tool.search_label(), Some("Research Archive"));
    let requested = BTreeMap::from([(call.name.to_string(), tool.binding.digest.clone())]);
    let set = |permission| {
        ash_connectors::set_provider_permission(
            package,
            &policy,
            vec![tool.connected_tool().unwrap().summary(&policy)],
            &requested,
            permission,
            policy.generation(),
        )
        .unwrap()
    };
    set(BuiltInToolPermission::Allow);
    let request = original
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = original
        .policy
        .decide_async(None, &request, &token)
        .await
        .unwrap()
    else {
        panic!("expected a saved grant")
    };
    let grant = ToolAuthorization::UnsandboxedGrant { grant_id };
    original
        .tools
        .execute_async(
            &call,
            &grant,
            &token,
            &ash_core::ToolExecutionFacts::default(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await
        .unwrap();
    // A package file server can only dispatch declared tools with staged access.
    let hidden = compose("file", Some(BTreeMap::new())).await;
    assert!(hidden.tools.definitions().is_empty());
    assert!(
        hidden
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
            .await
            .is_err()
    );
    let access = |value| Some(BTreeMap::from([("write".into(), value)]));
    let file = compose("file", access(ash_plugin::DirectoryAccess::Read)).await;
    let reader = &file.plugin_tools[call.name.as_str()];
    assert!(reader.read_only);
    let refresh = compose("file", access(ash_plugin::DirectoryAccess::Read)).await;
    let replaced = compose("other", access(ash_plugin::DirectoryAccess::Read)).await;
    let changed_access = compose("file", access(ash_plugin::DirectoryAccess::Write)).await;
    assert!(reader.same_enabled_file_tool(&refresh.plugin_tools[call.name.as_str()]));
    assert!(!reader.same_enabled_file_tool(&replaced.plugin_tools[call.name.as_str()]));
    assert!(!reader.same_enabled_file_tool(&changed_access.plugin_tools[call.name.as_str()]));
    assert!(!reader.same_enabled_file_tool(tool));
    let key = BTreeMap::from([(call.name.to_string(), reader.binding.digest.clone())]);
    policy
        .set_tool_permission(
            package,
            &key,
            BuiltInToolPermission::Allow,
            policy.generation(),
        )
        .unwrap();
    let request = file
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = file
        .policy
        .decide_async(None, &request, &token)
        .await
        .unwrap()
    else {
        panic!("expected file grant")
    };
    let saved = ToolAuthorization::UnsandboxedGrant { grant_id };
    assert!(
        matches!(file.tools.execute_async(&call,&saved,&token,&ash_core::ToolExecutionFacts::default(),std::sync::Arc::new(ash_core::test_support::TestToolPort),&mut ash_core::test_support::TestToolPort).await, Err(core_api::CoreError::Policy(message)) if message.contains("snapshot"))
    );
    let input = dir.path().join("input");
    let output = dir.path().join("output");
    assert!(
        reader
            .execute_file(&call, &saved, &token, &input, Some(&output))
            .await
            .is_err()
    );
    reader
        .execute_file(&call, &saved, &token, &input, None)
        .await
        .unwrap();
    set(BuiltInToolPermission::Allow);
    let upgrade = compose("upgrade", None).await;
    let next = &upgrade.plugin_tools[call.name.as_str()];
    assert_eq!(next.permission(), BuiltInToolPermission::Ask);
    assert!(
        upgrade
            .tools
            .execute_async(
                &call,
                &grant,
                &token,
                &ash_core::ToolExecutionFacts::default(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    set(BuiltInToolPermission::Deny);
    assert!(original.tools.definitions().is_empty());
    assert!(
        original
            .tools
            .execute_async(
                &call,
                &grant,
                &token,
                &ash_core::ToolExecutionFacts::default(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    assert!(tool.connected_tool().is_some());
    set(BuiltInToolPermission::Ask);
    assert_eq!(original.tools.definitions().len(), 1);
}

#[tokio::test]
async fn bundled_connector_tools_keep_their_schema_and_enforce_live_plugin_decisions() {
    use ash_core::ToolAuthorization;
    use ash_core_plugins::BuiltInToolPermission;
    let (composition, policy, _dir) = bundled_connector(Arc::new(FakeFactory)).await;
    let definition = composition.tools.definitions().remove(0);
    let name = definition.name.to_string();
    let tool = &composition.plugin_tools[&name];
    assert_eq!(tool.binding.app_id, "ash.github");
    assert_eq!(tool.title, "write");
    assert!(!tool.read_only);
    assert_eq!(tool.definition.parameters["type"], "object");
    let call = ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: definition.name,
        arguments: serde_json::json!({}),
    };
    let token = CancellationSource::new().token();
    let review = composition
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
        .await
        .unwrap();
    let decide = async || {
        composition
            .policy
            .decide_async(None, &review, &token)
            .await
            .unwrap()
    };
    let set = |permission, digest: String| {
        policy
            .set_tool_permission(
                "ash.github",
                &BTreeMap::from([(name.clone(), digest)]),
                permission,
                policy.generation(),
            )
            .unwrap();
    };
    assert!(matches!(decide().await, ExecutionDecision::AskUser(_)));
    set(BuiltInToolPermission::Allow, tool.binding.digest.clone());
    let ExecutionDecision::RunUnsandboxed { grant_id } = decide().await else {
        panic!("expected plugin grant");
    };
    let grant = ToolAuthorization::UnsandboxedGrant { grant_id };
    composition
        .tools
        .execute_async(
            &call,
            &grant,
            &token,
            &ash_core::ToolExecutionFacts::default(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await
        .unwrap();
    set(BuiltInToolPermission::Allow, "0".repeat(64));
    assert!(matches!(decide().await, ExecutionDecision::AskUser(_)));
    assert!(
        composition
            .tools
            .execute_async(
                &call,
                &grant,
                &token,
                &ash_core::ToolExecutionFacts::default(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    set(BuiltInToolPermission::Deny, tool.binding.digest.clone());
    assert!(matches!(decide().await, ExecutionDecision::Block(_)));
    assert!(composition.tools.definitions().is_empty());
    assert!(composition.tools.app_tool_definitions().is_empty());
    assert!(
        composition
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::default())
            .await
            .is_err()
    );
    assert!(
        composition
            .tools
            .execute_async(
                &call,
                &grant,
                &token,
                &ash_core::ToolExecutionFacts::default(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    assert!(tool.is_current());
    set(BuiltInToolPermission::Ask, tool.binding.digest.clone());
    assert_eq!(composition.tools.definitions().len(), 1);
    assert!(matches!(decide().await, ExecutionDecision::AskUser(_)));
}
