use super::super::*;
use super::local_call;
use crate::ConnectionState;
use ash_async_utils::CancellationSource;
use ash_config::McpCredentialBinding;
use ash_config::McpServerConfig;
use ash_config::McpServerEnablement;
use ash_config::McpTransportConfig;
use ash_config::UserConfigCommand;
use ash_core::CreateThreadRequest;
use ash_core::StartTurnRequest;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::SessionId;
use ash_protocol::StopReason;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolMode;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use core_api::SequenceExpectation;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Write;
use std::net::TcpListener;
use std::net::TcpStream;
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const WAIT: Duration = Duration::from_secs(10);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_session_enablement_isolated_and_restored_from_profile() {
    let profile = tempfile::tempdir().unwrap();
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    let server_id = "user:mcp:catalog";
    runtime
        .config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("configure-session-mcp").unwrap(),
            expected_revision: runtime.config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::UpsertMcpServer {
                server: McpServerConfig {
                    id: McpServerId::new(server_id).unwrap(),
                    display_name: "Catalog fixture".into(),
                    transport: McpTransportConfig::StreamableHttp {
                        url: "http://127.0.0.1:1/mcp".into(),
                    },
                    credential: McpCredentialBinding::Unauthenticated,
                    enablement: McpServerEnablement::Disabled,
                },
            },
        })
        .unwrap();
    drop(runtime);
    let open = async || {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_codex_home(profile.path().join("codex"))
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let request_id = std::cell::Cell::new(0);
    let rpc = async |server: &AppServer,
                     connection: &mut ConnectionState,
                     method: &str,
                     params: Value| {
        let id = request_id.get() + 1;
        request_id.set(id);
        let response = local_call(
            server,
            connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("error").is_none(), "{method}: {response}");
        response["result"].clone()
    };
    let initialize = async |server: &AppServer| {
        let mut connection = server.connection();
        let response = rpc(
            server,
            &mut connection,
            "initialize",
            json!({"clientInfo":{"name":"mcp-test","version":"1"},"capabilities":{}}),
        )
        .await;
        assert_eq!(
            response["capabilities"]["contracts"]["sessionMcpServers"]["version"],
            1
        );
        connection
    };
    let server = open().await;
    let mut connection = initialize(&server).await;
    let mut create = async |id: &str| {
        rpc(
            &server,
            &mut connection,
            "session/create",
            json!({"commandId":id,"title":id,"access":"workspace","executionTarget":null}),
        )
        .await["session"]["sessionId"]
            .clone()
    };
    let one = create("mcp-session-one").await;
    let two = create("mcp-session-two").await;
    let result = rpc(
        &server,
        &mut connection,
        "mcp/session/server/enablement/set",
        json!({"sessionId":one,"serverId":server_id,"enabled":false}),
    )
    .await;
    assert_eq!(result["disabledServerIds"], json!([server_id]));
    assert_eq!(
        rpc(
            &server,
            &mut connection,
            "mcp/session/servers/read",
            json!({"sessionId":two})
        )
        .await["disabledServerIds"],
        json!([])
    );
    server.close_connection(connection).await;
    drop(server);

    let server = open().await;
    let mut connection = initialize(&server).await;
    assert_eq!(
        rpc(
            &server,
            &mut connection,
            "mcp/session/servers/read",
            json!({"sessionId":one})
        )
        .await["disabledServerIds"],
        json!([server_id])
    );
    let result = rpc(
        &server,
        &mut connection,
        "mcp/session/server/enablement/set",
        json!({"sessionId":one,"serverId":server_id,"enabled":true}),
    )
    .await;
    assert_eq!(result["disabledServerIds"], json!([]));
    assert_eq!(result["servers"][0]["state"]["status"], "disabled");
    server.close_connection(connection).await;
}

fn schema(name: &str, version: &str) -> Value {
    json!({
        "type": "object", "title": name,
        "properties": {"version": {"type": "string", "const": version}},
        "required": ["version"]
    })
}

fn catalog(stage: usize) -> Vec<(&'static str, &'static str)> {
    match stage {
        0 => vec![("removed", "v1"), ("status", "v1")],
        1 => vec![("added", "v2"), ("status", "v2")],
        2 => vec![("added", "v2")],
        _ => panic!("unexpected fixture stage {stage}"),
    }
}

enum ServerCommand {
    ChangeCatalog(usize, mpsc::Sender<()>),
    Stop,
}

/// The fixture speaks MCP over loopback HTTP, including the server's notification stream.
/// Catalog changes affect only the remote server; no Ash configuration or registry is changed
/// by the test, so a missing notification/reconcile step makes the next stage fail.
struct McpServer {
    url: String,
    commands: mpsc::Sender<ServerCommand>,
    streams: mpsc::Receiver<()>,
    worker: Option<thread::JoinHandle<()>>,
}

impl McpServer {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let (commands, receive) = mpsc::channel();
        let (ready, streams) = mpsc::channel();
        let worker = thread::spawn(move || {
            let mut stage = 0;
            let mut session = 0;
            let mut notifications = BTreeMap::<String, TcpStream>::new();
            loop {
                match receive.recv_timeout(Duration::from_millis(10)) {
                    Ok(ServerCommand::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Ok(ServerCommand::ChangeCatalog(next, done)) => {
                        stage = next;
                        assert!(!notifications.is_empty(), "MCP has no notification stream");
                        for stream in notifications.values_mut() {
                            stream.write_all(b"event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n\n").unwrap();
                        }
                        done.send(()).unwrap();
                    }
                }
                let (mut socket, _) = match listener.accept() {
                    Ok(connection) => connection,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => continue,
                    Err(error) => panic!("accept MCP request: {error}"),
                };
                // Accepted sockets inherit the listener's nonblocking mode on macOS.
                socket.set_nonblocking(false).unwrap();
                socket.set_read_timeout(Some(WAIT)).unwrap();
                socket.set_write_timeout(Some(WAIT)).unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let method = line.split_whitespace().next().unwrap().to_owned();
                let mut headers = BTreeMap::new();
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    let (key, value) = line.trim().split_once(':').unwrap();
                    headers.insert(key.to_ascii_lowercase(), value.trim().to_owned());
                }
                match method.as_str() {
                    "GET" => {
                        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: keep-alive\r\n\r\n").unwrap();
                        notifications.insert(headers["mcp-session-id"].clone(), socket);
                        ready.send(()).unwrap();
                    }
                    "DELETE" => {
                        notifications.remove(&headers["mcp-session-id"]);
                        reply(&mut socket, 200, "", "");
                    }
                    "POST" => {
                        let length = headers["content-length"].parse().unwrap();
                        let mut body = vec![0; length];
                        reader.read_exact(&mut body).unwrap();
                        let request: Value = serde_json::from_slice(&body).unwrap();
                        let Some(id) = request.get("id") else {
                            assert_eq!(request["method"], "notifications/initialized");
                            reply(&mut socket, 202, "", "");
                            continue;
                        };
                        let mut session_header = String::new();
                        let result = match request["method"].as_str().unwrap() {
                            "initialize" => {
                                session += 1;
                                session_header = format!("Mcp-Session-Id: {session}\r\n");
                                json!({
                                    "protocolVersion": request["params"]["protocolVersion"],
                                    "capabilities": {"tools": {"listChanged": true}},
                                    "serverInfo": {"name": "catalog-fixture", "version": "1"}
                                })
                            }
                            "tools/list" => {
                                json!({"tools": catalog(stage).into_iter().map(|(name, version)| json!({
                                "name": name, "description": format!("Catalog {name} {version}"),
                                "inputSchema": schema(name, version)
                            })).collect::<Vec<_>>()})
                            }
                            "tools/call" => {
                                let name = request["params"]["name"].as_str().unwrap();
                                let (_, version) = catalog(stage)
                                    .into_iter()
                                    .find(|(current, _)| *current == name)
                                    .unwrap();
                                assert_eq!(request["params"]["arguments"]["version"], version);
                                json!({"content": [{"type": "text", "text": format!("{name}-{version}")}], "isError": false})
                            }
                            method => panic!("unexpected MCP method {method}"),
                        };
                        let response =
                            json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string();
                        reply(&mut socket, 200, &response, &session_header);
                    }
                    method => panic!("unexpected HTTP method {method}"),
                }
            }
        });
        Self {
            url,
            commands,
            streams,
            worker: Some(worker),
        }
    }

    fn wait_for_stream(&self) {
        self.streams
            .recv_timeout(WAIT)
            .expect("MCP notification stream connected");
    }

    fn change_catalog(&self, stage: usize) {
        let (done, completed) = mpsc::channel();
        self.commands
            .send(ServerCommand::ChangeCatalog(stage, done))
            .unwrap();
        completed.recv_timeout(WAIT).expect("MCP notification sent");
    }
}

fn reply(socket: &mut TcpStream, status: u16, body: &str, headers: &str) {
    write!(socket, "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}", body.len()).unwrap();
}

impl Drop for McpServer {
    fn drop(&mut self) {
        let _ = self.commands.send(ServerCommand::Stop);
        let result = self.worker.take().unwrap().join();
        if !thread::panicking() {
            result.expect("MCP fixture worker completed");
        }
    }
}

#[derive(Default)]
struct CatalogModel(Mutex<Vec<ModelRequest>>);

impl ModelService for CatalogModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut requests = self.0.lock().unwrap();
            let index = requests.len();
            requests.push(request.clone());
            let (output, stop_reason) = if index % 2 == 0 {
                (
                    vec![ResponseItem::ToolCall(ToolCall {
                        id: ToolCallId::new(format!("catalog-cell-{index}")).unwrap(),
                        name: ToolName::new("exec").unwrap(),
                        arguments: json!({"source": r#"
                    const entries = ALL_TOOLS.filter(entry => entry.toolName.startsWith('mcp_user_catalog_'));
                    const results = [];
                    for (const entry of entries) {
                        const result = await tools[entry.name]({version: entry.inputSchema.properties.version.const});
                        results.push({name: entry.inputSchema.title, schema: entry.inputSchema, result: result.text, isError: result.isError});
                    }
                    results.sort((left, right) => left.name.localeCompare(right.name));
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_notifications_refresh_code_mode_catalog_without_changing_model_tools() {
    let fixture = McpServer::start();
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("configure-mcp").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::UpsertMcpServer {
                server: McpServerConfig {
                    id: McpServerId::new("user:mcp:catalog").unwrap(),
                    display_name: "Catalog fixture".into(),
                    transport: McpTransportConfig::StreamableHttp {
                        url: fixture.url.clone(),
                    },
                    credential: McpCredentialBinding::Unauthenticated,
                    enablement: McpServerEnablement::Enabled,
                },
            },
        })
        .unwrap();
    let snapshot = config.read_snapshot().unwrap();
    let updates = McpCatalogUpdates::default();
    let changes = updates.subscribe();
    let initial = ash_mcp_extension::compose_mcp_tools_at_generation_with_updates(
        &snapshot.values,
        1,
        updates.clone(),
    )
    .await
    .unwrap()
    .unwrap();
    fixture.wait_for_stream();
    let history = Arc::new(
        ash_state::SqliteThreadStore::open(profile.path().join("threads.sqlite3"))
            .await
            .unwrap(),
    );
    let threads = Arc::new(ThreadController::with_store(history.clone()));
    let model = Arc::new(CatalogModel::default());
    let server = AppServer::new(threads.clone(), model.clone(), ash_app_server_diff::compute)
        .await
        .unwrap()
        .with_history_store(history)
        .with_ephemeral_environment_state()
        .with_config_store(config.clone())
        .with_environment_config(&snapshot.values)
        .with_mcp_status_snapshot(initial.status)
        .with_local_environment_host(
            Some(ToolSource::mcp(initial.tools, initial.policy).unwrap()),
            crate::server::DirGrantPolicy::UserConfig(config.clone()),
        )
        .await
        .unwrap();
    let network_policy = OutboundNetworkPolicy::new(NetworkAccess::Any);
    let network = ash_http_client::OutboundNetworkSnapshot::with_policy(
        ash_http_client::HttpClientConfig::default(),
        network_policy.clone(),
    )
    .unwrap();
    let intents = Arc::clone(&server.mcp_runtime);
    let _watcher = ToolConfigWatcher::start(ToolConfigWatcherInputs {
        built_in_tools: None,
        config: config.clone(),
        network,
        network_policy,
        dir_config: None,
        environment_tools: server.local_tool_runtime().unwrap(),
        environment_runtime: server.environment_runtime_control().unwrap(),
        connector_runtime: None,
        mcp_oauth: Arc::new(McpOAuthService::new(
            Arc::new(ash_secrets::MemorySecretStore::default()),
            [],
        )),
        mcp_runtime_intent_changes: intents.subscribe(),
        mcp_runtime: intents,
        mcp_changes: changes,
        mcp_updates: updates,
    });
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{"clientInfo":{"name":"catalog-test","version":"1"},"capabilities":{}}}),
    ).await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let thread_id = ThreadId::new("catalog-thread").unwrap();
    let session_id = SessionId::new("catalog-session").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: AgentId::new("catalog-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "MCP refresh".into(),
        })
        .await
        .unwrap();
    let mut request_id = 1;
    for stage in 0..3 {
        if stage != 0 {
            server.drain_notifications(&mut connection);
            fixture.change_catalog(stage);
        }
        let deadline = Instant::now() + WAIT;
        loop {
            request_id += 1;
            let status = local_call(
                &server,
                &mut connection,
                json!({"jsonrpc":"2.0", "id":request_id, "method":"mcp/server/status", "params":{}}),
            ).await;
            assert!(status.get("result").is_some(), "{status}");
            if status["result"]["catalogGeneration"].as_u64() == Some(stage as u64 + 2) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "MCP stage {stage} did not reconcile: {status}"
            );
            thread::sleep(Duration::from_millis(10));
        }
        fixture.wait_for_stream();
        if stage != 0 {
            let notifications = server.drain_notifications(&mut connection);
            assert!(
                notifications.iter().any(|raw| {
                    let event: serde_json::Value = serde_json::from_str(raw).unwrap();
                    event["method"] == "agent/tools/changed" && event["params"] == json!({})
                }),
                "reconciled MCP catalog must invalidate connected tool consumers"
            );
            request_id += 1;
            let capabilities = local_call(
                &server,
                &mut connection,
                json!({"jsonrpc":"2.0", "id":request_id, "method":"agent/tools/read", "params":{"sessionId":session_id}}),
            ).await;
            let current_names = capabilities["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|tool| tool["source"] == "mcp")
                .flat_map(|tool| tool["sourceChain"].as_array().unwrap())
                .filter(|source| source["type"] == "mcp")
                .map(|source| source["remoteName"].as_str().unwrap())
                .collect::<std::collections::BTreeSet<_>>();
            let expected_names = catalog(stage).iter().map(|(name, _)| *name).collect();
            assert_eq!(
                current_names, expected_names,
                "invalidated reads must see the installed catalog"
            );
            let mut restricted =
                core_api::AgentRuntime::tool_profile(&server.agent_runtime()).unwrap();
            server
                .local_tool_runtime()
                .unwrap()
                .restrict_turn_tools(
                    &mut restricted,
                    &std::collections::BTreeSet::from(["user:mcp:catalog".into()]),
                    None,
                    Default::default(),
                    || core_api::AgentRuntime::agent_tool_catalog(&server.agent_runtime()),
                )
                .unwrap();
            assert!(restricted.allows_tool(&ToolName::new("exec").unwrap()));
            for tool in capabilities["result"]["tools"].as_array().unwrap() {
                if tool["sourceChain"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|source| source["serverId"] == "user:mcp:catalog")
                {
                    assert!(
                        !restricted
                            .allows_tool(&ToolName::new(tool["name"].as_str().unwrap()).unwrap())
                    );
                }
            }
        }
        if stage == 2 {
            request_id += 1;
            let disabled = local_call(
                &server,
                &mut connection,
                json!({"jsonrpc":"2.0", "id":request_id, "method":"mcp/session/server/enablement/set", "params":{"sessionId":session_id,"serverId":"user:mcp:catalog","enabled":false}}),
            ).await;
            assert_eq!(
                disabled["result"]["disabledServerIds"],
                json!(["user:mcp:catalog"])
            );
            assert!(
                server
                    .drain_notifications(&mut connection)
                    .iter()
                    .any(|raw| {
                        let event: Value = serde_json::from_str(raw).unwrap();
                        event["method"] == "agent/tools/changed"
                            && event["params"]["sessionId"] == json!(session_id)
                    })
            );
            request_id += 1;
            let scoped = local_call(
                &server,
                &mut connection,
                json!({"jsonrpc":"2.0", "id":request_id, "method":"agent/tools/read", "params":{"sessionId":session_id}}),
            ).await;
            assert!(
                scoped["result"]["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|tool| tool["source"] != "mcp")
            );
            assert!(
                scoped["result"]["sourceGroups"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|group| group["source"] != "mcp")
            );
        }
        // A notification must cause a new runtime catalog without any config mutation.
        assert_eq!(config.read_snapshot().unwrap().revision, snapshot.revision);
        let turn = server
            .admit_bound_turn(
                &thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    command_id: CommandId::new(format!("catalog-turn-{stage}")).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    policy_revision: server.test_action_policy_revision(),
                    approval_mode: ash_protocol::ApprovalMode::BypassPermissions,
                    tool_mode: ToolMode::CodeModeOnly,
                    tool_profile: Some(
                        core_api::AgentRuntime::tool_profile(&server.agent_runtime()).unwrap(),
                    ),
                    activated_skills: Vec::new(),
                    input: vec![ash_protocol::UserInput::Text {
                        text: "discover and call current MCP tools".into(),
                    }],
                },
                None,
                crate::client_host::TextDocumentMode::FileSystem,
            )
            .await
            .unwrap();
        server
            .turn_executor_backend()
            .start(&thread_id, &turn.turn_id)
            .await
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        let cancellation = CancellationSource::new().token();
        let completed = loop {
            let changed = threads.thread_changed(&thread_id).unwrap();
            let snapshot = threads.read_thread(&thread_id).await.unwrap();
            assert_ne!(
                snapshot.turns[stage].status,
                TurnStatus::Failed,
                "{:?}",
                snapshot.items
            );
            if snapshot.turns[stage].status == TurnStatus::Completed {
                break snapshot;
            }
            assert!(
                Instant::now() < deadline,
                "MCP turn {stage} timed out: {:?}",
                snapshot.items
            );
            ash_async_utils::wait_until(changed, deadline, &cancellation)
                .await
                .unwrap();
        };
        let call_id = ToolCallId::new(format!("catalog-cell-{}", stage * 2)).unwrap();
        let result = completed
            .items
            .iter()
            .find_map(|item| match item {
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: false,
                    ..
                } if tool_call_id == &call_id => Some(text),
                _ => None,
            })
            .unwrap_or_else(|| panic!("MCP stage {stage}: {:?}", completed.items));
        let expected = catalog(stage).into_iter().filter(|_| stage != 2).map(|(name, version)| json!({
            "name": name, "schema": schema(name, version), "result": format!("{name}-{version}"), "isError": false
        })).collect::<Vec<_>>();
        assert_eq!(
            serde_json::from_str::<Value>(result).unwrap(),
            json!(expected)
        );
    }
    let requests = model.0.lock().unwrap();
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
        assert_eq!(serde_json::to_value(&request.tools).unwrap(), initial_tools);
    }
}
