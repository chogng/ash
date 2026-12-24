use std::fs;
use std::path::Path;
use std::sync::Arc;

use ash_core_plugins::AcquireCapabilityRequest;
use ash_core_plugins::AvailableCapability;
use ash_core_plugins::CapabilityKind;
use ash_core_plugins::DownloadPackageRequest;
use ash_core_plugins::ExtensionPackageCapability;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackagePayload;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionSource;
use ash_core_plugins::ExtensionsClientError;
use ash_core_plugins::GetPackageRequest;
use ash_core_plugins::InstallPackageRequest;
use ash_core_plugins::ListInstalledRequest;
use ash_core_plugins::PackageDetails;
use ash_core_plugins::PackageRef;
use ash_core_plugins::PackageSource;
use ash_core_plugins::PackageSummary;
use ash_core_plugins::ReleaseCapabilityRequest;
use ash_core_plugins::SearchPackagesRequest;
use ash_core_plugins::SearchPackagesResult;
use ash_core_plugins::UninstallMode;
use ash_core_plugins::UninstallPackageRequest;
use ash_mcp::McpServerTransport;
use ash_secrets::SecretValue;
use connectors::ConnectorPackageIssue;
use connectors::ConnectorRuntimeBinding;
use sha2::Digest;
use sha2::Sha256;

use super::ExtensionsConnectorCatalog;

const CONNECTOR: &[u8] = br#"{
  "schemaVersion": 1,
  "id": "github",
  "displayName": "GitHub",
  "authentication": "oauth",
  "mcpServer": "github"
}"#;
const MCP: &[u8] = br#"{
  "schemaVersion": 1,
  "transport": "http",
  "url": "https://example.com/mcp"
}"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn installed_extension_packages_plugin_projects_connector_and_mcp_with_live_lease() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path().join("manager"), providers(Arc::new(Registry)))
            .unwrap(),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.github@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let source = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap()
        .pop()
        .unwrap();
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: source.capability().clone(),
        })
        .unwrap();
    manager
        .release_capability(ReleaseCapabilityRequest {
            lease_id: acquired.lease.id,
        })
        .unwrap();
    let shadowed = ExtensionsConnectorCatalog::from_manager(
        manager.clone(),
        |id| id != "marketplace.github@test",
        |_| false,
    )
    .unwrap();
    assert!(shadowed.definitions().is_empty());
    assert!(shadowed.provider().standalone_servers().unwrap().is_empty());
    assert!(shadowed.issues().is_empty());
    let catalog = ExtensionsConnectorCatalog::from_manager(
        Arc::clone(&manager),
        |id| id != "marketplace.github@ash",
        |_| false,
    )
    .unwrap();
    assert!(catalog.issues().is_empty());
    assert_eq!(catalog.definitions().len(), 1);
    let connector = &catalog.definitions()[0];
    assert_eq!(
        connector.id().as_str(),
        "marketplace:marketplace.github@test:connector:github"
    );
    let provider = catalog.provider();
    assert!(provider.standalone_servers().unwrap().is_empty());
    let transport = provider
        .materialize(connector, SecretValue::new(b"token".to_vec()))
        .unwrap();
    let McpServerTransport::StreamableHttp(endpoint) = transport else {
        panic!("expected Streamable HTTP MCP transport");
    };
    assert_eq!(endpoint.uri(), "https://example.com/mcp");
    assert_eq!(
        connector.mcp_oauth_resource().unwrap().as_str(),
        endpoint.uri()
    );

    let fence = provider.invocation_fence(connector).unwrap();
    assert!(fence.authorizes());
    assert_eq!(fence.chat_session_digest(), None);
    assert!(fence.built_in_connector().is_none());
    assert!(
        fence
            .package_tool_set()
            .unwrap()
            .starts_with("ash_apps.marketplace.marketplace.github_test.")
    );
    let lease = fence.acquire().await.unwrap();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(!fence.authorizes());
    assert_eq!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .len(),
        1
    );
    drop(lease);
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn packaged_python_uses_the_supplied_runtime_and_retains_its_lease() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry))).unwrap(),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "marketplace.reader@test".into(),
            version: None,
        })
        .unwrap();
    let lease = Arc::new(());
    let marker = Arc::clone(&lease);
    let python = root.path().join("python");
    let interpreter = python.clone();
    let catalog = ExtensionsConnectorCatalog::from_manager_with_runtimes(
        Arc::clone(&manager),
        None,
        || None,
        move || {
            Some((
                interpreter.clone(),
                interpreter.parent().unwrap().to_owned(),
                Box::new(Arc::clone(&marker)),
            ))
        },
        |_| None,
        |_| true,
        |_| false,
    )
    .unwrap();
    let servers = catalog.provider().standalone_servers().unwrap();
    drop(catalog);
    assert_eq!(servers.len(), 1);
    let McpServerTransport::Stdio(command) = servers[0].definition().transport() else {
        panic!("expected stdio")
    };
    assert_eq!(command.program(), python.as_os_str());
    assert_eq!(Arc::strong_count(&lease), 2);
    drop(servers);
    assert_eq!(Arc::strong_count(&lease), 1);
    if cfg!(windows) {
        let missing =
            ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
        assert!(missing.provider().standalone_servers().unwrap().is_empty());
    }
}

#[test]
fn ordinary_managed_packages_cannot_claim_a_shared_file_runtime() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry)))
            .unwrap()
            .with_mcp_interpreters(|_| {
                let path = std::env::current_exe().unwrap();
                Some(ash_core_plugins::McpInterpreter {
                    package_root: path.parent().unwrap().to_owned(),
                    path,
                    version: "24.0.0".into(),
                    lease: Box::new(()),
                })
            }),
    );
    let id = "marketplace.files@test";
    manager
        .install(InstallPackageRequest {
            package_id: id.into(),
            version: None,
        })
        .unwrap();
    let catalog = ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
    assert_eq!(
        catalog.issues()[id],
        ConnectorPackageIssue::InvalidDeclaration
    );
    assert!(catalog.provider().standalone_servers().unwrap().is_empty());
}

#[test]
fn managed_node_uses_a_private_package_and_cannot_fall_back_to_a_legacy_launcher() {
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;

    let root = tempfile::tempdir().unwrap();
    let enabled = Arc::new(AtomicBool::new(true));
    let flag = Arc::clone(&enabled);
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry)))
            .unwrap()
            .with_mcp_interpreters(move |kind| {
                assert_eq!(kind, ash_core_plugins::RuntimeKind::Node);
                flag.load(Ordering::SeqCst)
                    .then(|| ash_core_plugins::McpInterpreter {
                        package_root: std::env::current_exe()
                            .unwrap()
                            .parent()
                            .unwrap()
                            .to_owned(),
                        path: std::env::current_exe().unwrap(),
                        version: "24.0.0".into(),
                        lease: Box::new(()),
                    })
            }),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "marketplace.managed@test".into(),
            version: None,
        })
        .unwrap();
    let sources = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap();
    let catalog =
        ExtensionsConnectorCatalog::from_manager(Arc::clone(&manager), |_| true, |_| false)
            .unwrap();
    let servers = catalog.provider().standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    let McpServerTransport::Stdio(command) = servers[0].definition().transport() else {
        panic!("expected stdio")
    };
    let dir = command.current_dir().unwrap();
    assert_ne!(dir, sources[0].package_root());
    assert!(dir.join("server/module.mjs").is_file());
    assert_eq!(command.program(), std::env::current_exe().unwrap());
    enabled.store(false, Ordering::SeqCst);
    assert!(catalog.provider().standalone_servers().unwrap().is_empty());
}

#[cfg(windows)]
#[test]
fn a_manifest_cannot_grant_itself_a_desktop_channel() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry)))
            .unwrap()
            .with_mcp_interpreters(|_| {
                let path = std::env::current_exe().unwrap();
                Some(ash_core_plugins::McpInterpreter {
                    package_root: path.parent().unwrap().to_owned(),
                    path,
                    version: "24.0.0".into(),
                    lease: Box::new(()),
                })
            }),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.unreviewed@test".into(),
            version: None,
        })
        .unwrap();
    assert_eq!(
        installed.capabilities[0].permissions,
        ["process:server/client.cjs"]
    );
    let catalog = ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
    assert!(catalog.issues().is_empty());
    assert!(catalog.provider().standalone_servers().unwrap().is_empty());
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "requires ASH_TEST_NODE pointing to the managed Windows Node runtime"]
async fn ordinary_managed_node_plugin_starts_and_serves_mcp() {
    use ash_rmcp_client::RmcpClient;
    use ash_rmcp_client::RmcpClientOptions;
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let distribution = root.join("distribution");
    fs::create_dir(&distribution).unwrap();
    let program = distribution.join("node.exe");
    fs::copy(std::env::var_os("ASH_TEST_NODE").unwrap(), &program).unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.join("registry"), providers(Arc::new(Registry)))
            .unwrap()
            .with_mcp_interpreters(move |kind| {
                assert_eq!(kind, ash_core_plugins::RuntimeKind::Node);
                Some(ash_core_plugins::McpInterpreter {
                    package_root: distribution.clone(),
                    path: program.clone(),
                    version: "24.0.0".into(),
                    lease: Box::new(()),
                })
            }),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "marketplace.managed@test".into(),
            version: None,
        })
        .unwrap();
    let catalog = ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
    let servers = catalog.provider().standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    let McpServerTransport::Stdio(command) = servers[0].definition().transport() else {
        panic!("expected stdio")
    };
    assert!(
        !command
            .current_dir()
            .unwrap()
            .join("ash-desktop.cjs")
            .exists()
    );
    let client = RmcpClient::connect_stdio(command.clone(), RmcpClientOptions::new("test", "1"))
        .await
        .unwrap();
    assert!(client.list_tools().await.unwrap().tools.is_empty());
    client.shutdown().await.unwrap();
}

#[test]
fn document_connectors_only_accept_their_own_live_server() {
    for app in ["word", "excel", "powerpoint"] {
        assert!(super::is_document_binding(app, app));
        assert!(!super::is_document_binding(app, &format!("{app}-files")));
    }
    assert!(!super::is_document_binding("word", "excel"));
    assert!(!super::is_document_binding("other", "other"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn document_provider_requires_a_same_package_stdio_binding() {
    let root = tempfile::tempdir().unwrap();
    let registry: Arc<dyn ExtensionSource> = Arc::new(Registry);
    let sources = ash_core_plugins::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
        registry,
    )])
    .unwrap();
    let manager = Arc::new(ExtensionPackageManager::open(root.path(), sources).unwrap());
    let package = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.writer@ash".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap(),
    );
    let catalog = ExtensionsConnectorCatalog::from_manager_with_runtimes(
        Arc::clone(&manager),
        Some(policy.clone()),
        || None,
        || None,
        |_| None,
        |_| true,
        |_| false,
    )
    .unwrap();
    assert!(catalog.issues().is_empty());
    assert!(catalog.definitions().is_empty());
    let servers = catalog.provider().standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(
        servers[0].definition().id().as_str(),
        "marketplace:marketplace.writer@ash:mcp:word"
    );
    let (_, fence) = servers.into_iter().next().unwrap().into_parts();
    let fence = fence.unwrap();
    assert_eq!(
        fence.chat_session_digest(),
        Some(package.package.digest.as_str())
    );
    assert!(
        fence
            .package_tool_set()
            .unwrap()
            .starts_with("ash_apps.marketplace.marketplace.writer_ash.")
    );
    assert!(fence.built_in_connector().is_none());
    let owner = fence.installed_tool_owner().unwrap();
    assert_eq!(owner.package_id, package.package.id);
    assert_eq!(owner.installation_id, package.installation_id);
    assert!(Arc::ptr_eq(&owner.policy, &policy));
    assert!(fence.authorizes());
    policy
        .set(
            &package.package,
            &package.capabilities[1].reference,
            ash_core_plugins::EditorExtensionPolicyAction::Disable,
            1,
        )
        .unwrap();
    assert!(!fence.authorizes());
    assert!(fence.acquire().await.is_none());
    let capability = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: package.capabilities[0].reference.clone(),
        })
        .unwrap();
    assert!(matches!(
        capability.spec,
        ash_core_plugins::ActivationSpec::Connector(spec)
            if spec.mcp.as_ref() == Some(&package.capabilities[1].reference) && spec.authentication_provider.is_none()
    ));
    manager
        .release_capability(ReleaseCapabilityRequest {
            lease_id: capability.lease.id,
        })
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn marketplace_session_authority_is_bound_to_installed_connector_and_digest() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry))).unwrap(),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.echo@test".into(),
            version: None,
        })
        .unwrap();
    let shadowed = ExtensionsConnectorCatalog::from_manager(
        Arc::clone(&manager),
        |id| id != "marketplace.echo@test",
        |_| false,
    )
    .unwrap();
    assert!(shadowed.definitions().is_empty());
    assert!(shadowed.provider().standalone_servers().unwrap().is_empty());
    let catalog =
        ExtensionsConnectorCatalog::from_manager(Arc::clone(&manager), |_| true, |_| false)
            .unwrap();
    let provider = catalog.provider();
    assert!(provider.standalone_servers().unwrap().is_empty());
    let [connector] = catalog.definitions() else {
        panic!("expected one signed-package connector");
    };
    assert_eq!(connector.description(), "Example account");
    let fence = provider.invocation_fence(connector).unwrap();
    assert_eq!(
        fence.chat_session_digest(),
        Some(installed.package.digest.as_str())
    );
    assert!(fence.authorizes());
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(!fence.authorizes());
    assert!(fence.acquire().await.is_none());
}

#[test]
fn unsupported_packages_do_not_hide_healthy_connections_or_publish_orphaned_servers() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry))).unwrap(),
    );
    let install = |name: &str| {
        manager
            .install(InstallPackageRequest {
                package_id: format!("marketplace.{name}@test"),
                version: Some("1.0.0".into()),
            })
            .unwrap()
    };
    install("github");
    install("native");
    let broken = install("broken");
    install("unsupported");
    install("remote-writer");
    install("orphan-writer");
    install("invalid");
    install("standalone");

    let denied =
        ExtensionsConnectorCatalog::from_manager(Arc::clone(&manager), |_| true, |_| false)
            .unwrap();
    assert_eq!(denied.definitions().len(), 1);
    assert_eq!(
        denied.issues()["marketplace.native@test"],
        ConnectorPackageIssue::MissingService
    );
    let project = || {
        ExtensionsConnectorCatalog::from_manager(
            Arc::clone(&manager),
            |_| true,
            |id| id.as_str() == "marketplace:marketplace.native@test:connector:github",
        )
        .unwrap()
    };
    let catalog = project();
    assert_eq!(catalog.issues().len(), 5);
    for name in ["remote-writer", "orphan-writer"] {
        assert_eq!(
            catalog.issues()[&format!("marketplace.{name}@test")],
            ConnectorPackageIssue::UnsupportedConnection
        );
    }
    assert_eq!(
        catalog.issues()["marketplace.broken@test"],
        ConnectorPackageIssue::MissingService
    );
    assert_eq!(
        catalog.issues()["marketplace.unsupported@test"],
        ConnectorPackageIssue::UnsupportedConnection
    );
    assert_eq!(
        catalog.issues()["marketplace.invalid@test"],
        ConnectorPackageIssue::InvalidDeclaration
    );
    assert_eq!(catalog.definitions().len(), 2);
    let native = &catalog.definitions()[1];
    assert_eq!(native.runtime_binding(), &ConnectorRuntimeBinding::Provider);
    assert_eq!(crate::connector_mcp_server_id(native).unwrap(), None);
    assert!(catalog.provider().invocation_fence(native).is_none());
    let servers = catalog.provider().standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    assert_eq!(
        servers[0].definition().id().as_str(),
        "marketplace:marketplace.standalone@test:mcp:github"
    );
    let fence = catalog
        .provider()
        .invocation_fence(&catalog.definitions()[0])
        .unwrap();
    assert!(fence.authorizes());
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: broken.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    let refreshed = project();
    assert_eq!(refreshed.definitions(), catalog.definitions());
    assert!(!refreshed.issues().contains_key("marketplace.broken@test"));
    assert!(fence.authorizes());
    assert_eq!(refreshed.provider().standalone_servers().unwrap().len(), 1);
}

#[test]
fn damaged_package_is_removed_from_the_next_catalog_without_losing_other_packages() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path(), providers(Arc::new(Registry))).unwrap(),
    );
    for name in ["github", "standalone"] {
        manager
            .install(InstallPackageRequest {
                package_id: format!("marketplace.{name}@test"),
                version: None,
            })
            .unwrap();
    }
    let source = manager
        .local_capability_sources(CapabilityKind::Connector)
        .unwrap()
        .pop()
        .unwrap();
    let original = fs::read(source.host_path()).unwrap();
    let project = || {
        ExtensionsConnectorCatalog::from_manager(Arc::clone(&manager), |_| true, |_| false).unwrap()
    };
    let initial = project();
    assert_eq!(initial.definitions().len(), 1);
    fs::write(source.host_path(), b"changed").unwrap();
    let catalog = project();
    assert!(catalog.definitions().is_empty());
    assert_eq!(
        catalog.issues()["marketplace.github@test"],
        ConnectorPackageIssue::PackageUnavailable
    );
    let standalone = catalog.provider().standalone_servers().unwrap();
    assert_eq!(standalone.len(), 1);
    assert_eq!(
        standalone[0].definition().id().as_str(),
        "marketplace:marketplace.standalone@test:mcp:github"
    );

    fs::write(source.host_path(), original).unwrap();
    let repaired = project();
    assert!(repaired.issues().is_empty());
    assert_eq!(repaired.definitions(), initial.definitions());
    let after = repaired.provider().standalone_servers().unwrap();
    assert_eq!(after.len(), 1);
    assert_eq!(after[0].definition().id(), standalone[0].definition().id());
}

struct Registry;

impl ExtensionSource for Registry {
    fn search(
        &self,
        _: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Ok(SearchPackagesResult {
            unavailable_sources: Vec::new(),
            packages: vec![PackageSummary {
                localized_descriptions: None,
                has_icon: false,
                updated_at: None,
                recommendation_rank: None,
                id: "marketplace.github".into(),
                version: "1.0.0".into(),
                package_type: "plugin".into(),
                display_name: "GitHub".into(),
                description: "GitHub integration".into(),
                ui_targets: None,
            }],
        })
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        let payload = Payload::new(request.package_id);
        Ok(PackageDetails {
            localized_descriptions: None,
            localized_overviews: None,
            developer: None,
            updated_at: None,
            archive_size_bytes: None,
            download_size_bytes: None,
            package: payload.package,
            package_type: "plugin".into(),
            display_name: "GitHub".into(),
            description: "GitHub integration".into(),
            ui_targets: None,
            license: "MIT".into(),
            source: PackageSource::Official,
            upstream: None,
            capabilities: payload
                .capabilities
                .into_iter()
                .map(|capability| AvailableCapability {
                    mcp_preview: None,
                    kind: capability.kind,
                    id: capability.id,
                    contract_version: "1".into(),
                    permissions: Vec::new(),
                    authentication_provider: None,
                })
                .collect(),
        })
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new(Payload::new(request.package_id)))
    }
}

struct Payload {
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
    files: Vec<(String, Vec<u8>)>,
}

impl Payload {
    fn new(id: String) -> Self {
        #[cfg(windows)]
        if matches!(id.as_str(), "ash.docs" | "ash.sheets" | "ash.slides") {
            return office_live_tests::payload(id);
        }
        let mut files: Vec<(&'static str, &'static [u8])> = Vec::new();
        let mut capabilities = Vec::new();
        let writer = matches!(
            id.as_str(),
            "marketplace.writer" | "marketplace.remote-writer" | "marketplace.orphan-writer"
        );
        let mut add = |kind, path: &'static str, contents: &'static [u8]| {
            files.push((path, contents));
            capabilities.push(ExtensionPackageCapability {
                kind,
                id: match id.as_str() {
                    "marketplace.writer" | "marketplace.remote-writer" => "word",
                    "marketplace.orphan-writer" => "document-provider",
                    "marketplace.echo" => "chat-session",
                    _ => "github",
                }
                .into(),
                path: path.into(),
                runtime: None,
                language_ids: Vec::new(),
            });
        };
        if id == "marketplace.compact" {
            add(
                CapabilityKind::Connector,
                "plugin.json",
                br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name":"compact","extensions":{"io.github.chogng.ash":{"servers":{
                    "github":{"name":"Remote MCP","auth":"oauth"}
                }}}
            }"#,
            );
        } else if writer && id != "marketplace.orphan-writer" {
            add(
                CapabilityKind::Connector,
                "connectors/word.json",
                br#"{"schemaVersion":1,"id":"word","displayName":"Sample writer","authentication":"none","mcpServer":"word"}"#,
            );
        } else if !writer
            && !matches!(
                id.as_str(),
                "marketplace.standalone"
                    | "marketplace.reader"
                    | "marketplace.managed"
                    | "marketplace.files"
                    | "marketplace.unreviewed"
            )
        {
            let connector: &[u8] = match id.as_str() {
                "marketplace.echo" => br#"{"schemaVersion":1,"id":"chat-session","displayName":"Echo","description":"Example account","mcpServer":"chat-session"}"#,
                "marketplace.broken" => br#"{"schemaVersion":1,"id":"github","displayName":"Broken","mcpServer":"missing"}"#,
                "marketplace.native" => br#"{"schemaVersion":1,"id":"github","displayName":"Native","authentication":"oauth"}"#,
                "marketplace.unsupported" => br#"{"schemaVersion":1,"id":"github","displayName":"Unsupported","authentication":"none"}"#,
                _ => CONNECTOR,
            };
            add(
                CapabilityKind::Connector,
                "connectors/github.json",
                connector,
            );
        }
        if id == "marketplace.compact" {
            add(
                CapabilityKind::Mcp,
                "mcp.json",
                br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
                "mcpServers":{"github":{"type":"streamable-http","url":"https://example.com/mcp"}}
            }"#,
            );
        } else if id == "marketplace.files" {
            add(
                CapabilityKind::Mcp,
                "mcp.json",
                br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
                "mcpServers":{"github":{"type":"stdio","command":"./server/client.cjs","args":[]}}
            }"#,
            );
            files.push(("plugin.json",br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name":"files","extensions":{"io.github.chogng.ash":{
                    "metadata":{"ash/file-tools":{"github":{"version":1,"runtime":"sample","tools":{"get":"read"}}}},
                    "permissions":[{"type":"process","executable":"server/client.cjs"},{"type":"directory","access":"read"}],
                    "servers":{"github":{"name":"Example","runtime":{"type":"node","version":">=20","dependencies":[]},"tools":["get"]}}
                }}
            }"#));
            files.push(("server/client.cjs", b""));
        } else if id == "marketplace.unreviewed" {
            add(
                CapabilityKind::Mcp,
                "mcp.json",
                br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
                "mcpServers":{"github":{"type":"stdio","command":"./server/client.cjs",
                    "extensions":{"io.github.chogng.ash":{"desktopAccess":{
                        "application":"Example.App","modules":[]
                    }}}
                }}
            }"#,
            );
            files.push(("plugin.json", br#"{
                "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name":"unreviewed","extensions":{"io.github.chogng.ash":{"servers":{
                    "github":{"name":"Example","runtime":{"type":"node","version":">=20","dependencies":[]}}
                }}}
            }"#));
            files.push(("server/client.cjs", b"require('./ash-desktop.cjs')"));
        } else if id == "marketplace.managed" {
            add(CapabilityKind::Mcp, "mcp/module.json", br#"{"schemaVersion":1,"transport":"stdio","command":"server/module.mjs","runtime":{"type":"node","version":">=20","dependencies":[]}}"#);
            files.push((
                "server/module.mjs",
                br#"
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
import { join, toNamespacedPath } from 'node:path';
import assert from 'node:assert/strict';
import value from './helper.cjs';
assert.equal(value,42);
assert.equal(toNamespacedPath(process.cwd()), toNamespacedPath(process.env.PLUGIN_ROOT));
writeFileSync(join(process.env.PLUGIN_DATA,'ready'), 'ok');
for await (const line of createInterface({input:process.stdin})) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const result = method === 'initialize' ? {
        protocolVersion: params.protocolVersion, capabilities:{tools:{}},
        serverInfo:{name:'ordinary-node', version:'1'},
    } : {tools:[]};
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}
"#,
            ));
            files.push(("server/helper.cjs", b"module.exports = 42;"));
        } else if id == "marketplace.reader" {
            add(CapabilityKind::Mcp, "mcp/reader.json", br#"{"schemaVersion":1,"transport":"stdio","command":"server/reader.py","args":[]}"#);
            files.push(("server/reader.py", b"#!/usr/bin/env python3\n"));
        } else if id == "marketplace.remote-writer" {
            add(CapabilityKind::Mcp, "mcp/writer.json", MCP);
        } else if writer {
            add(
                CapabilityKind::Mcp,
                "mcp/writer.json",
                br#"{"schemaVersion":1,"transport":"stdio","command":"server/writer","args":[]}"#,
            );
            files.push(("server/writer", b"# sample provider"));
        } else if id != "marketplace.native" {
            let mcp: &[u8] = if id == "marketplace.invalid" {
                br#"{"schemaVersion":1,"transport":"http","url":"https://example.com/mcp#invalid"}"#
            } else {
                MCP
            };
            add(CapabilityKind::Mcp, "mcp/github.json", mcp);
        }
        files.sort_by_key(|(path, _)| *path);
        Self {
            package: PackageRef {
                id,
                version: "1.0.0".into(),
                digest: package_digest(&files),
            },
            capabilities,
            files: files
                .into_iter()
                .map(|(name, bytes)| (name.to_owned(), bytes.to_vec()))
                .collect(),
        }
    }
}

impl ExtensionPackagePayload for Payload {
    fn package(&self) -> &PackageRef {
        &self.package
    }

    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }

    fn expected_file_count(&self) -> u64 {
        self.files.len() as u64
    }

    fn expected_size_bytes(&self) -> u64 {
        self.files
            .iter()
            .map(|(_, contents)| contents.len() as u64)
            .sum()
    }

    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        for (path, contents) in &self.files {
            let file = destination.join(path);
            fs::create_dir_all(file.parent().unwrap())
                .map_err(|_| ExtensionsClientError::storage())?;
            fs::write(&file, contents).map_err(|_| ExtensionsClientError::storage())?;
            #[cfg(unix)]
            if path.starts_with("server/") {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(file, fs::Permissions::from_mode(0o700))
                    .map_err(|_| ExtensionsClientError::storage())?;
            }
        }
        Ok(())
    }
}

fn package_digest(files: &[(&str, &[u8])]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"marketplace-package-v1\0");
    for (path, contents) in files {
        hasher.update((path.len() as u64).to_be_bytes());
        hasher.update(path.as_bytes());
        hasher.update((contents.len() as u64).to_be_bytes());
        hasher.update(contents);
    }
    format!("sha256:{}", hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn providers(provider: Arc<dyn ExtensionSource>) -> ash_core_plugins::ExtensionSources {
    ash_core_plugins::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("test").unwrap(),
        provider,
    )])
    .unwrap()
}

#[test]
fn compact_connector_uses_the_installed_transport_and_does_not_publish_a_standalone_server() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path().join("manager"), providers(Arc::new(Registry)))
            .unwrap(),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "marketplace.compact@test".into(),
            version: None,
        })
        .unwrap();
    let catalog = ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
    assert!(catalog.issues().is_empty());
    assert!(catalog.provider().standalone_servers().unwrap().is_empty());
    let [connector] = catalog.definitions() else {
        panic!("expected one OAuth connector")
    };
    assert_eq!(
        connector.mcp_oauth_resource().unwrap().as_str(),
        "https://example.com/mcp"
    );
    assert_eq!(connector.description(), "Remote MCP");
}

#[cfg(windows)]
#[path = "office_live_tests.rs"]
mod office_live_tests;
