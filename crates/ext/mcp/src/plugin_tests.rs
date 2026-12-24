use std::fs;

use ash_core_plugins::LocalPluginPackage;
use ash_core_plugins::PluginActivationAuthority;
use ash_core_plugins::PluginActivationSnapshot;
use ash_core_plugins::PluginAuthorityCommand;
use ash_core_plugins::PluginAuthorityCommandId;
use ash_core_plugins::PluginAuthorityCommandRequest;
use ash_core_plugins::PluginPackageStore;
use ash_mcp::McpServerTransport;
use ash_secrets::SecretValue;
use connectors::ConnectorCatalog;
use connectors::ConnectorDefinition;
use tempfile::tempdir;

use super::ConnectorMcpRuntimeProvider;
use super::PluginConnectorMcpRuntimeProvider;

fn package(root: &std::path::Path, executable_permission: &str) -> LocalPluginPackage {
    for directory in ["mcp", "bin"] {
        fs::create_dir_all(root.join(directory)).unwrap();
    }
    fs::write(
        root.join("plugin.json"),
        format!(
            r#"{{
                "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name": "review", "version": "1.0.0",
                "displayName": "Review",
                "extensions": {{"io.github.chogng.ash": {{
                    "id": "acme/review",
                    "compatibility": {{"ash": ">=0.1.0"}},
                    "contributions": {{
                        "mcpServers": [{{"id": "review", "definition": "mcp/review.json"}}],
                        "connectors": [{{
                            "id": "account",
                            "displayName": "Review account",
                            "description": "Connect a Review account.",
                            "mcpServer": "review"
                        }}]
                    }},
                    "permissions": [{{"type": "process", "executable": "{executable_permission}"}}],
                    "credentialSlots": [{{
                        "name": "token",
                        "kind": "secretText",
                        "requiredFor": ["connector:account", "mcp:review"]
                    }}]
                }}}}
            }}"#
        ),
    )
    .unwrap();
    fs::write(
        root.join("mcp/review.json"),
        r#"{
            "transport": {
                "type": "stdio",
                "executable": "bin/review-server",
                "args": ["serve"],
                "credentialEnv": "REVIEW_TOKEN"
            }
        }"#,
    )
    .unwrap();
    fs::write(root.join("bin/review-server"), "binary").unwrap();
    fs::write(root.join("bin/other"), "binary").unwrap();
    LocalPluginPackage::load(root).unwrap()
}

fn standalone_package(root: &std::path::Path) -> LocalPluginPackage {
    for directory in ["mcp", "bin"] {
        fs::create_dir_all(root.join(directory)).unwrap();
    }
    fs::write(
        root.join("plugin.json"),
        r#"{
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "local-tools", "version": "1.0.0",
            "displayName": "Local tools",
            "extensions": {"io.github.chogng.ash": {
                "id": "acme/local-tools",
                "compatibility": {"ash": ">=0.1.0"},
                "contributions": {
                    "mcpServers": [{"id": "local", "definition": "mcp/local.json"}]
                },
                "permissions": [{"type": "process", "executable": "bin/local-server"}]
            }}
        }"#,
    )
    .unwrap();
    fs::write(
        root.join("mcp/local.json"),
        r#"{
            "transport": {
                "type": "stdio",
                "executable": "bin/local-server",
                "args": ["serve"]
            }
        }"#,
    )
    .unwrap();
    fs::write(root.join("bin/local-server"), "binary").unwrap();
    LocalPluginPackage::load(root).unwrap()
}

fn activation(package: LocalPluginPackage) -> PluginActivationSnapshot {
    let store_root = tempdir().unwrap().keep();
    let store = PluginPackageStore::open(&store_root).unwrap();
    let installed = store.install_local(&package).unwrap();
    PluginActivationSnapshot::resolve(1, &store, [installed]).unwrap()
}

fn enabled_authority(package: LocalPluginPackage) -> PluginActivationAuthority {
    let store_root = tempdir().unwrap().keep();
    let store = PluginPackageStore::open(&store_root).unwrap();
    let installed = store.install_local(&package).unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("install").unwrap(),
            expected_revision: 0,
            command: PluginAuthorityCommand::Install {
                package: installed.clone(),
            },
        })
        .unwrap();
    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("grant").unwrap(),
            expected_revision: 1,
            command: PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        })
        .unwrap();
    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("enable").unwrap(),
            expected_revision: 2,
            command: PluginAuthorityCommand::Enable { package: installed },
        })
        .unwrap();
    authority
}

fn connector(activation: &PluginActivationSnapshot) -> ConnectorDefinition {
    ConnectorCatalog::from_activation(activation)
        .unwrap()
        .snapshot()
        .entries()[0]
        .definition()
        .clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn activation_materializes_package_rooted_stdio_with_exact_permission() {
    let source = tempdir().unwrap();
    let activation = activation(package(source.path(), "bin/review-server"));
    let connector = connector(&activation);
    let provider = PluginConnectorMcpRuntimeProvider::from_activation(&activation).unwrap();

    let fence = provider.invocation_fence(&connector).unwrap();
    assert_eq!(fence.chat_session_digest(), None);
    assert!(fence.acquire().await.is_some());
    assert!(
        fence
            .package_tool_set()
            .unwrap()
            .starts_with("ash_apps.plugin.acme_review.")
    );
    let transport = provider
        .materialize(&connector, SecretValue::new(b"secret-token".to_vec()))
        .unwrap();
    let McpServerTransport::Stdio(command) = transport else {
        panic!("expected stdio transport");
    };
    assert!(std::path::Path::new(command.program()).is_absolute());
    assert!(
        std::path::Path::new(command.program())
            .ends_with(std::path::Path::new("bin").join("review-server"))
    );
}

#[test]
fn activation_rejects_an_executable_outside_the_manifest_permission() {
    let source = tempdir().unwrap();
    let activation = activation(package(source.path(), "bin/other"));

    assert!(PluginConnectorMcpRuntimeProvider::from_activation(&activation).is_err());
}

#[test]
fn activation_materializes_connector_free_plugin_mcp_as_standalone() {
    let source = tempdir().unwrap();
    let activation = activation(standalone_package(source.path()));
    let provider = PluginConnectorMcpRuntimeProvider::from_activation(&activation).unwrap();

    let servers = provider.standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(
        servers[0].definition().id().as_str(),
        "plugin:acme/local-tools:mcp:local"
    );
    let (definition, fence) = servers.into_iter().next().unwrap().into_parts();
    let fence = fence.unwrap();
    assert!(
        fence
            .package_tool_set()
            .unwrap()
            .starts_with("ash_apps.plugin.acme_local-tools.")
    );
    assert!(fence.built_in_connector().is_none());
    let McpServerTransport::Stdio(command) = definition.transport() else {
        panic!("expected stdio transport");
    };
    assert!(
        std::path::Path::new(command.program())
            .ends_with(std::path::Path::new("bin").join("local-server"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_authority_fences_old_connector_runtime_after_disable() {
    let source = tempdir().unwrap();
    let authority = enabled_authority(package(source.path(), "bin/review-server"));
    let snapshot = authority.snapshot();
    let connector = connector(snapshot.activation());
    let provider =
        PluginConnectorMcpRuntimeProvider::from_authority(&authority, snapshot.activation())
            .unwrap();
    let fence = provider.invocation_fence(&connector).unwrap();
    assert!(fence.authorizes());
    assert!(fence.chat_session_digest().is_some());
    assert!(
        fence
            .package_tool_set()
            .unwrap()
            .starts_with("ash_apps.plugin.acme_review.")
    );

    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("disable").unwrap(),
            expected_revision: snapshot.revision(),
            command: PluginAuthorityCommand::Disable {
                package: snapshot.enabled()[0].clone(),
            },
        })
        .unwrap();
    assert!(!fence.authorizes());
    assert!(fence.acquire().await.is_none());
}

#[test]
fn live_rebuild_rejects_stale_connector_and_standalone_plugin_snapshots() {
    for package in [
        |root: &std::path::Path| self::package(root, "bin/review-server"),
        standalone_package,
    ] {
        let source = tempdir().unwrap();
        let authority = enabled_authority(package(source.path()));
        let stale = authority.snapshot();
        let package = stale.enabled()[0].clone();
        let disabled = authority
            .apply(PluginAuthorityCommandRequest {
                command_id: PluginAuthorityCommandId::new("disable-during-rebuild").unwrap(),
                expected_revision: stale.revision(),
                command: PluginAuthorityCommand::Disable {
                    package: package.clone(),
                },
            })
            .unwrap();
        assert!(
            PluginConnectorMcpRuntimeProvider::from_authority(&authority, stale.activation())
                .is_err()
        );

        authority
            .apply(PluginAuthorityCommandRequest {
                command_id: PluginAuthorityCommandId::new("re-enable-during-rebuild").unwrap(),
                expected_revision: disabled.revision,
                command: PluginAuthorityCommand::Enable { package },
            })
            .unwrap();
        assert!(
            PluginConnectorMcpRuntimeProvider::from_authority(&authority, stale.activation())
                .is_err()
        );
        let current = authority.snapshot();
        assert!(
            PluginConnectorMcpRuntimeProvider::from_authority(&authority, current.activation())
                .is_ok()
        );
    }
}

#[test]
fn portable_mcp_selects_each_https_endpoint_from_one_definition() {
    let source = tempdir().unwrap();
    fs::write(
        source.path().join("plugin.json"),
        r#"{
        "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        "name": "reader"
    }"#,
    )
    .unwrap();
    fs::write(
        source.path().join("mcp.json"),
        r#"{
        "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
        "mcpServers": {
            "one": {"type": "streamable-http", "url": "https://docs.example.com/one"},
            "two": {"type": "streamable-http", "url": "https://docs.example.com/two"},
            "unsupported": {"type": "stdio", "command": "unknown"},
            "invalid": {"type": "streamable-http", "url": "http://insecure.example.com"}
        }
    }"#,
    )
    .unwrap();
    let package = LocalPluginPackage::load(source.path()).unwrap();
    let [ash_plugin::Permission::Network { hosts }] = package.manifest().permissions.as_slice()
    else {
        panic!("expected only a request for the supported MCP host");
    };
    assert_eq!(hosts.len(), 1);
    assert_eq!(hosts[0].as_str(), "docs.example.com");
    // An HTTP endpoint does not grant network access to sibling processes.
    assert!(package.declared_permissions().is_empty());
    let snapshot = activation(package);
    let provider = PluginConnectorMcpRuntimeProvider::from_activation(&snapshot).unwrap();
    let servers = provider.standalone_servers().unwrap();
    assert_eq!(servers.len(), 2);
    for (server, name) in servers.iter().zip(["one", "two"]) {
        assert_eq!(
            server.definition().id().as_str(),
            format!("plugin:agent/reader:mcp:{name}")
        );
        let McpServerTransport::StreamableHttp(endpoint) = server.definition().transport() else {
            panic!("expected HTTPS transport");
        };
        assert_eq!(endpoint.uri(), format!("https://docs.example.com/{name}"));
    }
}

#[test]
fn portable_stdio_infers_one_request_per_packaged_executable() {
    let source = tempdir().unwrap();
    fs::create_dir(source.path().join("server")).unwrap();
    fs::write(source.path().join("server/start"), "fixture").unwrap();
    fs::write(
        source.path().join("plugin.json"),
        r#"{
        "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json","name":"reader"
    }"#,
    )
    .unwrap();
    fs::write(
        source.path().join("mcp.json"),
        r#"{
        "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
        "mcpServers":{
            "reader":{"type":"stdio","command":"./server/start","args":["--reader"]},
            "shared":{"type":"stdio","command":"./server/start"},
            "missing":{"type":"stdio","command":"./server/other"},
            "directory":{"type":"stdio","command":"./server"},
            "outside":{"type":"stdio","command":"./../server/start"}
        }
    }"#,
    )
    .unwrap();
    let package = LocalPluginPackage::load(source.path()).unwrap();
    assert_eq!(package.manifest().contributions.mcp_servers.len(), 2);
    assert!(matches!(package.manifest().permissions.as_slice(),
        [ash_plugin::Permission::Process { executable }] if executable.as_str() == "server/start"));
    let snapshot = activation(package);
    let provider = PluginConnectorMcpRuntimeProvider::from_activation(&snapshot).unwrap();
    let servers = provider.standalone_servers().unwrap();
    assert_eq!(servers.len(), 2);
    let McpServerTransport::Stdio(command) = servers[0].definition().transport() else {
        panic!("expected stdio");
    };
    assert!(std::path::Path::new(command.program()).ends_with("server/start"));
}

#[test]
fn standard_servers_keep_the_plugin_id_and_transport_through_activation() {
    let source = tempdir().unwrap();
    fs::create_dir(source.path().join("server")).unwrap();
    fs::write(source.path().join("server/start"), "fixture").unwrap();
    for remote in [false, true] {
        let plugin = serde_json::json!({"$schema":ash_plugin::PLUGIN_SCHEMA, "name":"reader"});
        let server = if remote {
            serde_json::json!({"type":"streamable-http","url":"https://docs.example.com/mcp"})
        } else {
            serde_json::json!({"type":"stdio","command":"./server/start","args":["--read","${PLUGIN_ROOT}/config"],"env":{"CACHE_DIR":"${PLUGIN_DATA}/cache"},"cwd":"${PLUGIN_DATA}"})
        };
        fs::write(source.path().join("plugin.json"), plugin.to_string()).unwrap();
        fs::write(
            source.path().join("mcp.json"),
            serde_json::json!({
                "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
                "mcpServers":{"reader":server}
            })
            .to_string(),
        )
        .unwrap();
        let snapshot = activation(LocalPluginPackage::load(source.path()).unwrap());
        let provider = PluginConnectorMcpRuntimeProvider::from_activation(&snapshot).unwrap();
        let servers = provider.standalone_servers().unwrap();
        assert_eq!(servers.len(), 1);
        let definition = servers[0].definition();
        assert_eq!(definition.id().as_str(), "plugin:agent/reader:mcp:reader");
        match definition.transport() {
            McpServerTransport::Stdio(command) if !remote => {
                assert!(std::path::Path::new(command.program()).ends_with("server/start"));
                let cwd = command.current_dir().unwrap();
                assert!(cwd.is_dir());
                assert!(cwd.parent().unwrap().ends_with("plugin-data"));
            }
            McpServerTransport::StreamableHttp(endpoint) if remote => {
                assert_eq!(endpoint.uri(), "https://docs.example.com/mcp")
            }
            _ => panic!("unexpected MCP transport"),
        }
    }
}
