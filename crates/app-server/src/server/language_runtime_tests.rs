use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use ash_config::LanguageServerConfig;
use ash_config::LanguageServerId;
use ash_config::LanguageServerModeConfig;
use ash_config::LanguageServersConfig;
use ash_lsp_server_provider::LanguageServerMode;
use ash_lsp_server_provider::LspServerProviders;
use ash_lsp_server_provider::ManagedNodeRuntime;
use ash_lsp_server_provider::NodePackageLanguageServerProvider;
const RUST_ANALYZER_SERVER_ID: &str = "rust-analyzer";
const TEST_SERVER_ID: &str = "css-language-server";
use ash_lsp_server_provider::TYPESCRIPT_LANGUAGE_SERVER_ID;
use tempfile::TempDir;

use super::AppServerLanguageRuntime;
use super::UpdateBroker;
use super::configure_definition;
use super::configured_provider_definitions;
use super::preference;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connection_guard_can_be_used_by_synchronous_adapters_inside_an_async_host() {
    let shared = std::sync::Mutex::new(AppServerLanguageRuntime::new(Arc::new(
        UpdateBroker::default(),
    )));
    let guard = super::LanguageRuntimeGuard::acquire(shared.lock().unwrap(), 1).await;
    assert!(
        shared.try_lock().is_ok(),
        "the profile registry is released before connection-local work"
    );
    drop(guard);
    shared.lock().unwrap().close_connection(1);
}

#[test]
fn installed_server_catalog_respects_configuration_without_starting_a_process() {
    let fixture = ProviderFixture::new();
    let entrypoint = fixture.root.path().join("typescript-server");
    fs::write(
        &entrypoint,
        b"// catalog queries must not execute this file",
    )
    .unwrap();
    let mut providers = LspServerProviders::new();
    providers
        .register_packaged(
            NodePackageLanguageServerProvider::new(
                TYPESCRIPT_LANGUAGE_SERVER_ID,
                [String::from("typescript"), String::from("javascript")],
                &entrypoint,
                ManagedNodeRuntime::from_path(&fixture.node).unwrap(),
            )
            .unwrap(),
        )
        .unwrap();
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.set_server_providers(providers);
    let mut configuration = LanguageServersConfig::default();
    let definitions = runtime
        .definitions(fixture.dir.path(), &configuration)
        .unwrap();
    assert_eq!(definitions.len(), 1);
    assert_eq!(
        definitions[0].language_ids().collect::<Vec<_>>(),
        ["javascript", "typescript"]
    );

    configuration.servers.insert(
        LanguageServerId::new(TYPESCRIPT_LANGUAGE_SERVER_ID).unwrap(),
        LanguageServerConfig {
            mode: LanguageServerModeConfig::Enabled,
            executable: Some(fixture.node.clone()),
            ..Default::default()
        },
    );
    let definitions = runtime
        .definitions(fixture.dir.path(), &configuration)
        .unwrap();
    assert_eq!(definitions.len(), 1);
    let (_, command, _) = definitions.into_iter().next().unwrap().into_launch_parts();
    assert!(command.arguments().is_empty());
    configuration.servers.values_mut().next().unwrap().mode = LanguageServerModeConfig::Disabled;
    assert!(
        runtime
            .definitions(fixture.dir.path(), &configuration)
            .unwrap()
            .is_empty()
    );
    assert!(runtime.manager().is_none());
}

#[test]
fn unconfigured_servers_have_no_core_rust_fallback() {
    assert_eq!(
        preference(&LanguageServersConfig::default(), RUST_ANALYZER_SERVER_ID).mode(),
        LanguageServerMode::Disabled
    );
    let runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    assert_eq!(
        runtime
            .acquisitions(&LanguageServersConfig::default())
            .count(),
        0
    );
}

#[test]
fn extension_advertisement_is_lazy_and_respects_language_and_extension_disablement() {
    use ash_external_ext::packages::ExtensionPackages;
    use ash_external_ext::packages::ExtensionPackagesReload;
    use ash_external_ext::packages::ExtensionRoot;
    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("rust");
    fs::create_dir(&package).unwrap();
    fs::write(
        package.join("package.json"),
        super::super::extension_host_runtime::product::fixture_manifest("rust").to_string(),
    )
    .unwrap();
    let mut catalog = ExtensionPackages::new(vec![ExtensionRoot::built_in(root.path())]);
    let snapshot = catalog.list(ExtensionPackagesReload::Cached);
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.set_home(root.path());
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    let mut configuration = LanguageServersConfig::default();
    assert_eq!(runtime.acquisitions(&configuration).count(), 0);
    assert_eq!(
        runtime.inventory(Some(root.path()), &configuration).entries[0]
            .marketplace_package
            .as_deref(),
        Some("ash.rust@ash")
    );
    assert!(
        runtime
            .definitions(root.path(), &configuration)
            .unwrap()
            .is_empty()
    );
    assert!(!root.path().join("capabilities").exists());
    assert!(
        runtime
            .request_workspace_diagnostics(root.path(), "rust")
            .unwrap()
            .is_none()
    );
    fs::write(root.path().join("Cargo.toml"), "").unwrap();
    assert!(
        runtime
            .request_workspace_diagnostics(root.path(), "rust")
            .unwrap()
            .is_none()
    );
    assert!(runtime.manager().is_none());
    assert!(!root.path().join("capabilities").exists());
    configuration.servers.insert(
        LanguageServerId::new(RUST_ANALYZER_SERVER_ID).unwrap(),
        LanguageServerConfig {
            mode: LanguageServerModeConfig::Disabled,
            executable: None,
            ..Default::default()
        },
    );
    assert_eq!(runtime.acquisitions(&configuration).count(), 0);
    let policy =
        ash_core_plugins::EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap();
    configuration.servers.clear();
    policy
        .set_built_in_enablement(
            "ash.rust",
            ash_core_plugins::EditorExtensionPolicyAction::Disable,
            policy.generation(),
        )
        .unwrap();
    runtime
        .reconcile_extensions(&snapshot, Some(&policy))
        .unwrap();
    assert_eq!(runtime.acquisitions(&configuration).count(), 0);
    policy
        .set_built_in_enablement(
            "ash.rust",
            ash_core_plugins::EditorExtensionPolicyAction::Enable,
            policy.generation(),
        )
        .unwrap();
    runtime
        .reconcile_extensions(&snapshot, Some(&policy))
        .unwrap();
    assert_eq!(runtime.acquisitions(&configuration).count(), 0);
    assert_eq!(
        runtime.inventory(Some(root.path()), &configuration).entries[0]
            .marketplace_package
            .as_deref(),
        Some("ash.rust@ash")
    );
    configuration.servers.insert(
        LanguageServerId::new(RUST_ANALYZER_SERVER_ID).unwrap(),
        LanguageServerConfig {
            mode: LanguageServerModeConfig::Enabled,
            executable: None,
            ..Default::default()
        },
    );
    // Removing the extension never resurrects the old hard-coded provider, even with an override.
    fs::remove_dir_all(package).unwrap();
    runtime
        .reconcile_extensions(&catalog.list(ExtensionPackagesReload::Refresh), None)
        .unwrap();
    configuration.servers.values_mut().next().unwrap().mode = LanguageServerModeConfig::Enabled;
    configuration
        .servers
        .values_mut()
        .next()
        .unwrap()
        .executable = Some(root.path().join("rust-analyzer"));
    assert_eq!(runtime.acquisitions(&configuration).count(), 0);
    assert!(
        runtime
            .definitions(root.path(), &configuration)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn manually_injected_provider_requires_explicit_user_enablement() {
    let fixture = ProviderFixture::new();
    let providers = fixture.providers();
    assert!(
        configured_provider_definitions(
            &Default::default(),
            &providers,
            &LanguageServersConfig::default(),
            fixture.dir.path(),
        )
        .unwrap()
        .is_empty()
    );

    let configuration = configuration(LanguageServerModeConfig::Enabled, None);
    let definitions = configured_provider_definitions(
        &Default::default(),
        &providers,
        &configuration,
        fixture.dir.path(),
    )
    .unwrap();
    assert_eq!(definitions.len(), 1);
    assert_eq!(definitions[0].name().as_str(), TEST_SERVER_ID);
}

#[test]
fn configured_provider_definitions_preserve_explicit_executable_override_semantics() {
    let fixture = ProviderFixture::new();
    let executable = fixture.root.path().join("explicit-css-server");
    write_executable(&executable);
    let definitions = configured_provider_definitions(
        &Default::default(),
        &fixture.providers(),
        &configuration(LanguageServerModeConfig::Enabled, Some(executable.clone())),
        fixture.dir.path(),
    )
    .unwrap();
    let (_, command, _) = definitions.into_iter().next().unwrap().into_launch_parts();
    assert_eq!(
        command.program(),
        fs::canonicalize(executable).unwrap().as_os_str()
    );
    assert!(command.arguments().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_enablement_fences_stale_launches_and_preserves_server_preferences() {
    let fixture = ProviderFixture::new();
    let enabled = configuration(LanguageServerModeConfig::Enabled, None);
    let mut disabled = enabled.clone();
    disabled.enabled = false;
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.set_server_providers(fixture.providers());
    runtime.reconcile_configuration(&enabled);
    let mut connection = runtime.child_runtime();
    let root = fixture.dir.path();
    assert_eq!(connection.definitions(root, &enabled).unwrap().len(), 1);

    runtime.reconcile_configuration(&disabled);
    assert!(connection.definitions(root, &disabled).unwrap().is_empty());
    assert!(connection.restart(root, 1, &enabled, "css").await.is_err());
    assert!(connection.manager().is_none());

    runtime.reconcile_configuration(&enabled);
    connection.refresh_sources();
    let definitions = connection.definitions(root, &enabled).unwrap();
    assert_eq!(definitions[0].name().as_str(), TEST_SERVER_ID);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_switches_filter_rust_before_acquisition_without_affecting_other_folders() {
    let root = TempDir::new().unwrap();
    let other = TempDir::new().unwrap();
    let id = ash_file_access::Dir::open_local(root.path()).unwrap().id();
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.bind_project(root.path(), id.clone());
    runtime.bind_project(
        other.path(),
        ash_file_access::Dir::open_local(other.path()).unwrap().id(),
    );
    let manifest = super::super::extension_host_runtime::product::fixture_manifest("rust");
    let acquisition = ash_lsp_server_provider::LanguageServerAcquisition::from_contribution(
        manifest["ashLanguageServers"].clone(),
    )
    .unwrap()
    .remove(0);
    Arc::make_mut(&mut runtime.sources.lock().unwrap().acquisitions).insert(
        acquisition.id.clone(),
        super::CatalogLanguageServer {
            acquisition,
            package: None,
            development_lease: None,
        },
    );
    let mut config = LanguageServersConfig::default();
    config
        .projects
        .entry(id.clone())
        .or_default()
        .disabled_servers
        .insert(LanguageServerId::new(RUST_ANALYZER_SERVER_ID).unwrap());
    runtime.reconcile_configuration(&config);
    let catalog = runtime.inventory(Some(root.path()), &config);
    assert_eq!(catalog.entries.len(), 1);
    assert_eq!(
        catalog.entries[0].source,
        super::LanguageServerSourceDto::OnDemand
    );
    assert!(!catalog.entries[0].project_enabled);
    assert!(runtime.inventory(Some(other.path()), &config).entries[0].project_enabled);
    assert_eq!(
        runtime
            .acquisitions(&runtime.project_configuration(other.path(), &config))
            .count(),
        0
    );
    assert_eq!(
        runtime
            .acquisitions(&runtime.project_configuration(root.path(), &config))
            .count(),
        0
    );
    assert!(
        runtime
            .restart(root.path(), 1, &config, "rust")
            .await
            .is_err()
    );
    assert!(runtime.manager().is_none());
    assert!(runtime.acquired.lock().unwrap().is_empty());
    config.projects.get_mut(&id).unwrap().disabled = true;
    runtime.reconcile_configuration(&config);
    assert!(!runtime.directory_enabled(root.path(), &config));
    assert!(runtime.directory_enabled(other.path(), &config));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_inventory_is_read_only_and_overrides_follow_the_authorized_directory() {
    use serde_json::json;
    let fixture = ProviderFixture::new();
    let store = Arc::new(
        ash_config::ConfigStore::open(fixture.root.path().join("config.sqlite3")).unwrap(),
    );
    let dir = ash_file_access::Dir::open_local(fixture.dir.path()).unwrap();
    let id = dir.id().to_string();
    let grant = ash_file_access::Grant::for_environment(
        dir,
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::UseLanguageServices,
            ash_file_access::Permission::ExecuteCommands,
            ash_file_access::Permission::ReadFiles,
        ]),
    );
    let mut server = crate::tests::server()
        .await
        .with_config_store(store.clone())
        .with_file_system(Arc::new(ash_file_system::LocalFileSystem::new(
            grant.clone(),
        )));
    server.environment_runtime_mut().selected_grant = Some(grant);
    let mut first = server.connection();
    let mut second = server.connection();
    crate::tests::initialize(&server, &mut first).await;
    crate::tests::initialize(&server, &mut second).await;
    let call = async |connection: &mut crate::ConnectionState,
                      seq: u32,
                      method: &str,
                      params: serde_json::Value| {
        crate::tests::call(
            &server,
            connection,
            json!({"jsonrpc":"2.0","id":seq,"method":method,"params":params}),
        )
        .await
    };
    let setup = call(
        &mut first,
        2,
        "languageServer/configure",
        json!({
            "commandId":"setup","expectedRevision":0,"serverId":"fixture",
            "config":{"mode":"enabled","executable":fixture.node,"languageIds":["demo"]}
        }),
    )
    .await;
    assert!(setup.get("result").is_some(), "{setup}");
    let read = async |connection: &mut crate::ConnectionState, seq: u32| {
        let value = call(
            connection,
            seq,
            "language/servers",
            json!({"inventory":"project"}),
        )
        .await;
        assert_eq!(value["result"]["inventory"]["projectId"], id, "{value}");
        value["result"].clone()
    };
    let before = read(&mut second, 2).await;
    assert!(
        before["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "fixture")
    );
    let mut edit = json!({"commandId":"disable-one","expectedRevision":1,"scope":"project","projectId":"wrong","enabled":false,"serverId":"fixture"});
    let rejected = call(&mut first, 3, "languageServer/setEnabled", edit.clone()).await;
    assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
    edit["projectId"] = json!(id);
    let result = call(&mut first, 4, "languageServer/setEnabled", edit.clone()).await;
    assert!(result.get("result").is_some(), "{result}");
    let after = read(&mut second, 3).await;
    assert!(
        !after["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "fixture")
    );
    let entry = after["inventory"]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == "fixture")
        .unwrap();
    assert_eq!(entry["source"], "local");
    assert_eq!(entry["projectEnabled"], false);
    let profile = call(
        &mut second,
        4,
        "language/servers",
        json!({"inventory":"profile"}),
    )
    .await;
    assert!(
        profile["result"]["inventory"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == "fixture" && e["projectEnabled"] == true)
    );
    for (seq, enabled) in [(5, false), (6, true)] {
        let response = call(&mut first, seq, "languageServer/setEnabled", json!({
            "commandId":format!("project-{seq}"),"expectedRevision":seq-3,"scope":"project","projectId":id,"enabled":enabled
        })).await;
        assert!(response.get("result").is_some(), "{response}");
        let state = read(&mut second, seq).await;
        assert_eq!(state["inventory"]["projectEnabled"], enabled);
        assert!(
            !state["servers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == "fixture")
        );
    }
    edit["commandId"] = json!("restore-one");
    edit["enabled"] = json!(true);
    edit["expectedRevision"] = json!(4);
    let restored = call(&mut first, 7, "languageServer/setEnabled", edit).await;
    assert!(restored.get("result").is_some(), "{restored}");
    assert!(
        store
            .committed_snapshot()
            .values
            .language_servers
            .projects
            .is_empty()
    );
    assert!(
        read(&mut second, 7).await["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "fixture")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worktree_enablement_controls_only_managed_roots_and_fences_stale_launches() {
    let fixture = ProviderFixture::new();
    let primary = fixture.dir.path().to_path_buf();
    let worktree = tempfile::tempdir().unwrap();
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.set_server_providers(fixture.providers());
    runtime.retain_dir_roots(super::LanguageDirectoryRoots {
        granted: [primary.clone(), worktree.path().to_path_buf()]
            .into_iter()
            .collect(),
        worktrees: [worktree.path().to_path_buf()].into_iter().collect(),
    });
    let disabled = configuration(LanguageServerModeConfig::Enabled, None);
    runtime.reconcile_configuration(&disabled);
    assert_eq!(runtime.definitions(&primary, &disabled).unwrap().len(), 1);
    assert!(
        runtime
            .definitions(worktree.path(), &disabled)
            .unwrap()
            .is_empty()
    );
    let mut enabled = disabled.clone();
    enabled.worktrees_enabled = true;
    runtime.reconcile_configuration(&enabled);
    let mut connection = runtime.child_runtime();
    assert_eq!(
        connection
            .definitions(worktree.path(), &enabled)
            .unwrap()
            .len(),
        1
    );

    runtime.reconcile_configuration(&disabled);
    assert!(
        connection
            .restart(worktree.path(), 1, &enabled, "css")
            .await
            .is_err()
    );
    assert!(connection.manager().is_none());
    assert_eq!(
        connection.definitions(&primary, &disabled).unwrap().len(),
        1
    );
}

fn configuration(
    mode: LanguageServerModeConfig,
    executable: Option<std::path::PathBuf>,
) -> LanguageServersConfig {
    LanguageServersConfig {
        enabled: true,
        worktrees_enabled: false,
        projects: Default::default(),
        servers: [(
            LanguageServerId::new(TEST_SERVER_ID).unwrap(),
            LanguageServerConfig {
                mode,
                executable,
                ..Default::default()
            },
        )]
        .into_iter()
        .collect(),
    }
}

struct ProviderFixture {
    root: TempDir,
    dir: TempDir,
    node: std::path::PathBuf,
}

impl ProviderFixture {
    fn new() -> Self {
        let root = TempDir::new().unwrap();
        let dir = TempDir::new().unwrap();
        let node = root.path().join("node");
        write_executable(&node);
        Self { root, dir, node }
    }

    fn providers(&self) -> LspServerProviders {
        let entrypoint = self.root.path().join("server/css-language-server");
        fs::create_dir_all(entrypoint.parent().unwrap()).unwrap();
        fs::write(&entrypoint, b"// server").unwrap();
        let provider = NodePackageLanguageServerProvider::new(
            TEST_SERVER_ID,
            ["css", "less", "scss"].map(str::to_owned),
            entrypoint,
            ManagedNodeRuntime::from_path(&self.node).unwrap(),
        )
        .unwrap();
        let mut registry = LspServerProviders::new();
        registry.register(provider).unwrap();
        registry
    }
}

fn write_executable(path: &Path) {
    fs::write(path, b"runtime").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

#[test]
fn configured_server_uses_the_complete_launch_contract_without_starting_during_discovery() {
    let fixture = ProviderFixture::new();
    let mut configuration = LanguageServersConfig::default();
    let config = LanguageServerConfig {
        executable: Some(fixture.node.clone()),
        language_ids: vec!["demo".into()],
        args: vec!["--stdio".into(), "argument with spaces".into()],
        environment: std::collections::BTreeMap::from([("LSP_TEST".into(), "yes".into())]),
        initialization_options: Some(serde_json::json!({"feature":true})),
        settings: std::collections::BTreeMap::from([(
            "demo".into(),
            serde_json::json!({"enabled":true}),
        )]),
        ..Default::default()
    };
    configuration
        .servers
        .insert(LanguageServerId::new("custom-lsp").unwrap(), config.clone());
    let runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    let definition = runtime
        .definitions(fixture.dir.path(), &configuration)
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(definition.settings(), &config.settings);
    let (route, command, options) = definition.into_launch_parts();
    assert_eq!(route.language_ids().collect::<Vec<_>>(), ["demo"]);
    assert_eq!(
        command.arguments(),
        [
            std::ffi::OsString::from("--stdio"),
            "argument with spaces".into()
        ]
    );
    assert_eq!(
        command.environment()[std::ffi::OsStr::new("LSP_TEST")],
        "yes"
    );
    assert_eq!(options, config.initialization_options);
    assert!(runtime.manager().is_none());
}

#[test]
fn invalid_provider_and_custom_overrides_do_not_poison_other_definitions() {
    let fixture = ProviderFixture::new();
    let mut configuration = configuration(
        LanguageServerModeConfig::Enabled,
        Some(fixture.root.path().join("missing-css")),
    );
    for (id, executable) in [
        ("broken-custom", fixture.root.path().join("missing-custom")),
        ("working-custom", fixture.node.clone()),
    ] {
        configuration.servers.insert(
            LanguageServerId::new(id).unwrap(),
            LanguageServerConfig {
                executable: Some(executable),
                language_ids: vec!["demo".into()],
                ..Default::default()
            },
        );
    }
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.set_server_providers(fixture.providers());
    let definitions = runtime
        .definitions(fixture.dir.path(), &configuration)
        .unwrap();
    assert_eq!(
        definitions
            .iter()
            .map(|definition| definition.name().as_str())
            .collect::<Vec<_>>(),
        ["working-custom"]
    );
    assert!(runtime.manager().is_none());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn acquisition_uses_configured_environment_and_failure_does_not_block_other_servers() {
    let root = tempfile::tempdir().unwrap();
    let executable = root.path().join("rust-analyzer");
    fs::write(
        &executable,
        "#!/bin/sh\ntest \"$RUSTUP_TOOLCHAIN\" = configured\n",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let manifest: serde_json::Value =
        super::super::extension_host_runtime::product::fixture_manifest("rust");
    let acquisition = ash_lsp_server_provider::LanguageServerAcquisition::from_contribution(
        manifest["ashLanguageServers"].clone(),
    )
    .unwrap()
    .remove(0);
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    let mut configuration = LanguageServersConfig::default();
    configuration.servers.insert(
        LanguageServerId::new("rust-analyzer").unwrap(),
        LanguageServerConfig {
            executable: Some(executable.clone()),
            environment: std::collections::BTreeMap::from([(
                "RUSTUP_TOOLCHAIN".into(),
                "configured".into(),
            )]),
            ..Default::default()
        },
    );
    let server = runtime
        .resolve_server(&acquisition, root.path(), &configuration)
        .await
        .unwrap();
    let (_, command, _) = server.definition().clone().into_launch_parts();
    assert_eq!(
        command.environment()[std::ffi::OsStr::new("RUSTUP_TOOLCHAIN")],
        "configured"
    );

    Arc::make_mut(&mut runtime.sources.lock().unwrap().acquisitions).insert(
        acquisition.id.clone(),
        super::CatalogLanguageServer {
            acquisition,
            package: None,
            development_lease: None,
        },
    );
    runtime.reconcile_configuration(&configuration);
    // Changing an authoritative override retires that acquisition while other languages remain usable.
    runtime
        .acquired
        .lock()
        .unwrap()
        .insert("rust-analyzer".into(), server);
    fs::remove_file(executable).unwrap();
    configuration
        .servers
        .get_mut(&LanguageServerId::new("rust-analyzer").unwrap())
        .unwrap()
        .executable = Some(root.path().join("missing-rust-analyzer"));
    configuration.servers.insert(
        LanguageServerId::new("working").unwrap(),
        LanguageServerConfig {
            executable: Some("/bin/sh".into()),
            language_ids: vec!["demo".into()],
            args: vec!["-c".into(), "exit 0".into()],
            ..Default::default()
        },
    );
    runtime.reconcile_configuration(&configuration);
    runtime
        .restart(root.path(), 1, &configuration, "demo")
        .await
        .unwrap();
    assert_eq!(
        runtime
            .dir_state
            .language_servers
            .get("demo")
            .map(String::as_str),
        Some("working")
    );
    assert!(runtime.acquired.lock().unwrap().is_empty());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn default_python_server_is_lazy_and_yields_to_explicit_configuration() {
    use ash_external_ext::packages::ExtensionPackages;
    use ash_external_ext::packages::ExtensionPackagesReload;
    use ash_external_ext::packages::ExtensionRoot;

    let root = tempfile::tempdir().unwrap();
    let package = root.path().join("python");
    fs::create_dir(&package).unwrap();
    // Exercise the fallback policy independently of marketplace activation.
    let mut manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../../extensions/python/package.json")).unwrap();
    manifest["ashLanguageServers"]["servers"][0]
        .as_object_mut()
        .unwrap()
        .remove("marketplacePackage");
    fs::write(package.join("package.json"), manifest.to_string()).unwrap();
    let mut catalog = ExtensionPackages::new(vec![ExtensionRoot::built_in(root.path())]);
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime
        .reconcile_extensions(&catalog.list(ExtensionPackagesReload::Cached), None)
        .unwrap();
    let mut configuration = LanguageServersConfig::default();
    runtime.reconcile_configuration(&configuration);
    assert_eq!(
        runtime.acquisitions(&configuration).next().unwrap().id,
        "ty"
    );
    let default_version = runtime.source_versions["ty"];
    assert!(
        runtime
            .restart(root.path(), 1, &configuration, "json")
            .await
            .is_err()
    );
    assert!(runtime.dir_state.acquisition_retries.is_empty());

    configuration.servers.insert(
        LanguageServerId::new("other-server").unwrap(),
        LanguageServerConfig {
            executable: Some("/bin/sh".into()),
            language_ids: vec!["demo".into()],
            args: vec!["-c".into(), "exit 0".into()],
            ..Default::default()
        },
    );
    runtime.reconcile_configuration(&configuration);
    runtime
        .restart(root.path(), 2, &configuration, "demo")
        .await
        .unwrap();

    // With no installation home, the first request fails without needing network access.
    let failure = runtime
        .control_servers(
            root.path(),
            None,
            2,
            &configuration,
            Some(("ty", "python")),
            ash_lsp_manager::LanguageServerControl::Restart,
        )
        .await
        .unwrap_err();
    assert!(failure.contains("Ash home is unavailable"), "{failure}");
    assert_eq!(runtime.dir_state.language_servers["demo"], "other-server");
    assert!(runtime.dir_state.acquisition_retries["ty"] > std::time::Instant::now());
    let result = runtime
        .ensure(
            root.path(),
            None,
            1,
            &configuration,
            "python",
            super::LanguageDocumentPurpose::SemanticRequest,
        )
        .await;
    assert!(matches!(result, Err(message) if message.contains("waiting to retry")));

    configuration.servers.insert(
        LanguageServerId::new("custom-python").unwrap(),
        LanguageServerConfig {
            executable: Some("/bin/sh".into()),
            language_ids: vec!["python".into()],
            ..Default::default()
        },
    );
    runtime.reconcile_configuration(&configuration);
    assert!(runtime.acquisitions(&configuration).next().is_none());
    assert!(runtime.dir_state.acquisition_retries.is_empty());
    assert!(runtime.source_versions["ty"] > default_version);
    let definitions = runtime.definitions(root.path(), &configuration).unwrap();
    assert_eq!(definitions[0].name().as_str(), "custom-python");

    configuration.servers.clear();
    runtime.reconcile_configuration(&configuration);
    assert_eq!(
        runtime.acquisitions(&configuration).next().unwrap().id,
        "ty"
    );

    let id = LanguageServerId::new("ty").unwrap();
    let config = LanguageServerConfig {
        executable: Some("/bin/sh".into()),
        ..Default::default()
    };
    configuration.servers.insert(id.clone(), config);
    for args in [Vec::new(), vec!["server".into()]] {
        configuration.servers.get_mut(&id).unwrap().args = args;
        let acquisition = runtime.acquisitions(&configuration).next().unwrap().clone();
        let server = runtime
            .resolve_server(&acquisition, root.path(), &configuration)
            .await
            .unwrap();
        let (_, command, initialization) = configure_definition(
            server.definition().clone(),
            &configuration,
            &BTreeMap::new(),
        )
        .unwrap()
        .into_launch_parts();
        assert_eq!(command.arguments(), ["server"]);
        assert_eq!(initialization.unwrap()["untrustedWorkspace"], true);
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connection_sessions_keep_independent_revisions_saved_text_and_process_lifetimes() {
    let root = tempfile::tempdir().unwrap();
    let script = root.path().join("server.sh");
    fs::write(&script, super::regression_tests::SERVER).unwrap();
    let logs = root.path().join("logs");
    fs::create_dir(&logs).unwrap();
    let path = root.path().join("same.demo");
    fs::write(&path, "disk").unwrap();
    let configuration = LanguageServersConfig {
        enabled: true,
        worktrees_enabled: false,
        projects: Default::default(),
        servers: std::collections::BTreeMap::from([(
            LanguageServerId::new("fixture").unwrap(),
            LanguageServerConfig {
                executable: Some("/bin/sh".into()),
                language_ids: vec!["demo".into()],
                args: vec![
                    script.to_string_lossy().into_owned(),
                    "--custom-flag".into(),
                ],
                environment: std::collections::BTreeMap::from([
                    ("LSP_LOG".into(), logs.to_string_lossy().into_owned()),
                    ("LSP_OPTION".into(), "applied".into()),
                ]),
                initialization_options: Some(serde_json::json!({"custom":true})),
                ..Default::default()
            },
        )]),
    };
    let store =
        Arc::new(ash_config::ConfigStore::open(root.path().join("config.sqlite3")).unwrap());
    let grant = ash_file_access::Grant::for_environment(
        ash_file_access::Dir::open_local(root.path()).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::UseLanguageServices,
            ash_file_access::Permission::ExecuteCommands,
            ash_file_access::Permission::ReadFiles,
        ]),
    );
    let mut server = crate::tests::server()
        .await
        .with_config_store(store)
        .with_file_system(Arc::new(ash_file_system::LocalFileSystem::new(
            grant.clone(),
        )));
    server.environment_runtime_mut().selected_grant = Some(grant);
    let mut first = server.connection();
    let mut second = server.connection();
    crate::tests::initialize(&server, &mut first).await;
    crate::tests::initialize(&server, &mut second).await;
    let sequence = std::sync::atomic::AtomicU64::new(2);
    let request =
        async |connection: &mut crate::ConnectionState, method: &str, params: serde_json::Value| {
            let id = sequence.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let response = crate::tests::call(
                &server,
                connection,
                serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
            )
            .await;
            assert!(response.get("result").is_some(), "{response}");
            response["result"].clone()
        };
    let config = configuration.servers.values().next().unwrap();
    request(
        &mut first,
        "languageServer/configure",
        serde_json::json!({
            "commandId":"configure-fixture","expectedRevision":0,"serverId":"fixture",
            "config":{"mode":"enabled","executable":config.executable,"languageIds":config.language_ids,"args":config.args,"environment":config.environment,"initializationOptions":config.initialization_options,"settings":{"demo":{"strict":true}}}
        }),
    ).await;
    let missing = root.path().join("missing-custom");
    request(
        &mut first,
        "languageServer/configure",
        serde_json::json!({
            "commandId":"configure-broken","expectedRevision":1,"serverId":"broken",
            "config":{"mode":"enabled","executable":missing,"languageIds":["broken"]}
        }),
    )
    .await;
    let catalog = request(&mut first, "language/servers", serde_json::json!({})).await;
    assert!(
        catalog["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|server| server["id"] == "fixture")
    );
    let read = request(&mut first, "config/read", serde_json::json!({})).await;
    assert_eq!(
        read["languageServers"]["broken"]["executable"],
        serde_json::json!(missing)
    );
    let hover = async |connection: &mut crate::ConnectionState, revision, text: &str| {
        let operation = sequence.load(std::sync::atomic::Ordering::Relaxed);
        let result = request(
            connection,
            "language/hover",
            serde_json::json!({"operationId":format!("hover-{operation}"),"request":{
                "document":{"path":"same.demo","languageId":"demo","revision":revision,"text":text},
                "position":{"lineIndex":0,"columnIndex":0}
            }}),
        )
        .await;
        result["contents"].as_str().unwrap().to_owned()
    };
    assert!(hover(&mut first, 9, "alpha").await.starts_with("alpha||"));
    request(
        &mut first,
        "languageServer/configure",
        serde_json::json!({
            "commandId":"correct-broken","expectedRevision":2,"serverId":"broken", "config":{"mode":"disabled"}
        }),
    ).await;
    request(
        &mut first,
        "languageServer/remove",
        serde_json::json!({
            "commandId":"reset-broken","expectedRevision":3,"serverId":"broken"
        }),
    )
    .await;
    let second_result = hover(&mut second, 1, "beta").await;
    assert!(second_result.starts_with("beta||"), "{second_result}");
    assert!(hover(&mut first, 10, "dirty").await.starts_with("dirty||"));
    request(
        &mut first,
        "language/save",
        serde_json::json!({"path":"same.demo","text":"alpha"}),
    )
    .await;
    assert!(
        hover(&mut first, 10, "dirty")
            .await
            .starts_with("dirty|alpha|")
    );
    let notifications = server.drain_notifications(&mut first);
    let capabilities: serde_json::Value = notifications
        .iter()
        .map(|raw| serde_json::from_str::<serde_json::Value>(raw).unwrap())
        .find(|value| value["method"] == "language/serverCapabilities")
        .unwrap();
    assert_eq!(
        capabilities["params"]["completionTriggerCharacters"],
        serde_json::json!(["="])
    );
    assert_eq!(
        capabilities["params"]["features"],
        serde_json::json!(["hover", "completion", "signatureHelp"])
    );
    request(
        &mut first,
        "language/close",
        serde_json::json!({"path":"same.demo"}),
    )
    .await;
    assert_eq!(hover(&mut second, 1, "beta").await, second_result);
    server.close_connection(first).await;
    assert_eq!(hover(&mut second, 1, "beta").await, second_result);
    request(
        &mut second,
        "languageServer/configure",
        serde_json::json!({"commandId":"disable-fixture","expectedRevision":4,"serverId":"fixture","config":{"mode":"disabled"}}),
    ).await;
    assert!(
        !server.language.lock().unwrap().server_running("fixture"),
        "configuration must retire the affected route before returning"
    );
    server.close_connection(second).await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        if fs::read_dir(&logs).unwrap().all(|entry| {
            fs::read_to_string(entry.unwrap().path())
                .unwrap()
                .lines()
                .last()
                .is_some_and(|line| line.contains("\"method\":\"exit\""))
        }) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    for entry in fs::read_dir(logs).unwrap() {
        let messages: Vec<serde_json::Value> = fs::read_to_string(entry.unwrap().path())
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            messages[0],
            serde_json::json!({"environment":"applied","argument":"--custom-flag"})
        );
        let initialize = messages
            .iter()
            .find(|message| message["method"] == "initialize")
            .unwrap();
        assert_eq!(
            initialize["params"]["initializationOptions"],
            serde_json::json!({"custom":true})
        );
        assert_eq!(
            initialize["params"]["workspaceFolders"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(messages.last().unwrap()["method"], "exit");
    }
}

#[test]
fn initialization_mapping_requires_opt_in_and_uses_only_the_servers_section() {
    let fixture = ProviderFixture::new();
    let mut config = LanguageServersConfig::default();
    let id = LanguageServerId::new("rust-analyzer").unwrap();
    let definition = ash_lsp_server_provider::resolve_executable(
        id.as_str(),
        &["rust".into()],
        &fixture.node,
        fixture.dir.path(),
    )
    .unwrap();
    let launch = |definition, config: &LanguageServersConfig| {
        configure_definition(definition, config, &BTreeMap::new())
            .unwrap()
            .into_launch_parts()
            .2
    };
    let mapped = definition.clone().with_initialization_from_settings();
    assert_eq!(launch(mapped.clone(), &config), None);
    config.servers.insert(
        id.clone(),
        LanguageServerConfig {
            settings: BTreeMap::from([
                ("other".into(), serde_json::json!({"secret":42})),
                (id.as_str().into(), serde_json::json!({})),
            ]),
            ..Default::default()
        },
    );
    assert_eq!(launch(mapped.clone(), &config), Some(serde_json::json!({})));
    config
        .servers
        .get_mut(&id)
        .unwrap()
        .settings
        .insert(id.as_str().into(), serde_json::json!({"checkOnSave":false}));
    assert_eq!(launch(definition, &config), None);
    assert_eq!(
        launch(
            mapped.with_initialization_options(serde_json::json!({"cargo":{"allTargets":true}})),
            &config
        ),
        Some(serde_json::json!({"cargo":{"allTargets":true},"checkOnSave":false}))
    );
}

#[test]
fn rust_workspace_settings_merge_profile_options_before_initialization_and_stay_directory_local() {
    let fixture = ProviderFixture::new();
    let configuration = configuration(LanguageServerModeConfig::Enabled, None);
    let definition = ash_lsp_server_provider::resolve_executable(
        "rust-analyzer",
        &["rust".to_owned()],
        &fixture.node,
        fixture.dir.path(),
    )
    .unwrap();
    let definition = definition.with_initialization_from_settings();
    let mut config = configuration;
    config.servers.insert(LanguageServerId::new("rust-analyzer").unwrap(), LanguageServerConfig {
        initialization_options: Some(serde_json::json!({"cargo":{"features":["profile-feature"]}})),
        settings: BTreeMap::from([("rust-analyzer".into(), serde_json::json!({"cargo":{"allTargets":true,"extraEnv":{"NATIVE_LIB":"/prepared/lib"}}}))]),
        ..Default::default()
    });
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    let settings = BTreeMap::from([(
        "rust-analyzer".into(),
        serde_json::json!({"cargo":{"allTargets":false,"buildScripts":{"enable":false}},"check":{"workspace":false}}),
    )]);
    runtime.configure_workspace_settings(fixture.dir.path(), settings.clone());
    let other = fixture.root.path().join("another");
    runtime.configure_workspace_settings(&other, BTreeMap::new());
    assert_eq!(runtime.dir_state.settings, settings);
    assert!(runtime.dir_runtimes[&other].dir_state.settings.is_empty());
    let resolved = configure_definition(definition, &config, &runtime.dir_state.settings).unwrap();
    assert_eq!(
        resolved.settings()["rust-analyzer"]["cargo"]["allTargets"],
        false
    );
    let (_, _, options) = resolved.into_launch_parts();
    assert_eq!(
        options.unwrap(),
        serde_json::json!({
            "cargo":{"features":["profile-feature"],"allTargets":false,"extraEnv":{"NATIVE_LIB":"/prepared/lib"},"buildScripts":{"enable":false}},
            "check":{"workspace":false}
        })
    );
    runtime.definitions_dirty = false;
    runtime.configure_workspace_settings(fixture.dir.path(), settings);
    assert!(
        !runtime.definitions_dirty,
        "unchanged discovery must not restart the server"
    );
    runtime.configure_workspace_settings(fixture.dir.path(), BTreeMap::new());
    assert!(
        runtime.definitions_dirty,
        "removing settings retires the prior launch"
    );
    runtime.dir_state.root = None;
    let settings = BTreeMap::from([(
        "rust-analyzer".into(),
        serde_json::json!({"check":{"workspace":false}}),
    )]);
    runtime.configure_workspace_settings(&other, settings.clone());
    assert_eq!(runtime.dir_runtimes[&other].dir_state.settings, settings);
    assert!(
        runtime.dir_state.root.is_none(),
        "a retained directory keeps its existing owner"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replaced_configuration_snapshot_cannot_adopt_the_new_source_version() {
    assert_pending_configuration_change(PendingConfigurationChange::Replace).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_configuration_snapshot_cannot_adopt_the_new_source_version() {
    assert_pending_configuration_change(PendingConfigurationChange::Disable).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_configuration_updates_do_not_reauthorize_a_waiting_request() {
    assert_pending_configuration_change(PendingConfigurationChange::ReplaceTwice).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connection_cancellation_fences_a_waiting_configuration_snapshot() {
    assert_pending_configuration_change(PendingConfigurationChange::CloseConnection).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn global_disablement_fences_a_waiting_configuration_snapshot() {
    assert_pending_configuration_change(PendingConfigurationChange::DisableProfile).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_revocation_fences_a_waiting_configuration_snapshot() {
    assert_pending_configuration_change(PendingConfigurationChange::RevokeDirectory).await;
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unrelated_source_update_preserves_a_waiting_configuration_snapshot() {
    assert_pending_configuration_change(PendingConfigurationChange::Unrelated).await;
}

#[cfg(unix)]
#[derive(Clone, Copy, Eq, PartialEq)]
enum PendingConfigurationChange {
    Replace,
    Disable,
    ReplaceTwice,
    CloseConnection,
    DisableProfile,
    RevokeDirectory,
    Unrelated,
}

#[cfg(unix)]
async fn assert_pending_configuration_change(change: PendingConfigurationChange) {
    let root = tempfile::tempdir().unwrap();
    let script = root.path().join("server.sh");
    fs::write(&script, super::regression_tests::SERVER).unwrap();
    let logs = root.path().join("logs");
    fs::create_dir(&logs).unwrap();
    let path = root.path().join("same.demo");
    let configuration = LanguageServersConfig {
        servers: BTreeMap::from([(
            LanguageServerId::new("fixture").unwrap(),
            LanguageServerConfig {
                executable: Some("/bin/sh".into()),
                language_ids: vec!["demo".into()],
                args: vec![script.to_string_lossy().into_owned()],
                environment: BTreeMap::from([
                    ("LSP_LOG".into(), logs.to_string_lossy().into_owned()),
                    ("LSP_OPTION".into(), "retired".into()),
                ]),
                ..Default::default()
            },
        )]),
        ..Default::default()
    };
    let shared = Arc::new(std::sync::Mutex::new(AppServerLanguageRuntime::new(
        Arc::new(UpdateBroker::default()),
    )));
    shared
        .lock()
        .unwrap()
        .reconcile_configuration(&configuration);
    // Hold only this connection while a request captures A under the profile lock. The
    // channel and subsequent profile-lock acquisition prove the request has released the
    // registry before B is published; releasing the connection then resumes that request.
    let occupied = super::LanguageRuntimeGuard::acquire(shared.lock().unwrap(), 1).await;
    let pending = Arc::clone(&shared);
    let (captured, waiting) = tokio::sync::oneshot::channel();
    let request_configuration = configuration.clone();
    let request = tokio::spawn(async move {
        let acquire = {
            let runtime = pending.lock().unwrap();
            captured.send(()).unwrap();
            super::LanguageRuntimeGuard::acquire(runtime, 1)
        };
        (acquire.await, request_configuration)
    });
    tokio::time::timeout(std::time::Duration::from_secs(5), waiting)
        .await
        .unwrap()
        .unwrap();
    let mut updated = configuration.clone();
    match change {
        PendingConfigurationChange::Replace | PendingConfigurationChange::ReplaceTwice => {
            updated
                .servers
                .values_mut()
                .next()
                .unwrap()
                .environment
                .insert("LSP_OPTION".into(), "current".into());
        }
        PendingConfigurationChange::Disable => {
            updated.servers.values_mut().next().unwrap().mode = LanguageServerModeConfig::Disabled;
        }
        PendingConfigurationChange::CloseConnection => {
            shared.lock().unwrap().close_connection(1);
        }
        PendingConfigurationChange::DisableProfile => updated.enabled = false,
        PendingConfigurationChange::RevokeDirectory => {
            shared
                .lock()
                .unwrap()
                .retain_dir_roots(super::LanguageDirectoryRoots::default());
        }
        PendingConfigurationChange::Unrelated => {
            updated.servers.insert(
                LanguageServerId::new("other").unwrap(),
                LanguageServerConfig::default(),
            );
        }
    }
    shared.lock().unwrap().reconcile_configuration(&updated);
    if change == PendingConfigurationChange::ReplaceTwice {
        updated
            .servers
            .values_mut()
            .next()
            .unwrap()
            .environment
            .insert("LSP_OPTION".into(), "latest".into());
        shared.lock().unwrap().reconcile_configuration(&updated);
    }
    drop(occupied);
    let (mut guard, configuration) = request.await.unwrap();
    let revision = ash_lsp_manager::LanguageDocumentRevision::new(1);
    let synchronized = guard
        .synchronize_document(
            root.path(),
            None,
            1,
            &configuration,
            Path::new("same.demo"),
            ash_lsp_manager::LspDocumentSnapshot::new(&path, "demo", revision, "private-fixture")
                .unwrap(),
            super::LanguageDocumentPurpose::SemanticRequest,
        )
        .await;
    let observed = if synchronized.is_ok() {
        let request = guard
            .manager()
            .unwrap()
            .request_hover(
                &path,
                revision,
                ash_lsp_manager::LanguageDocumentPosition::new(0, 0),
            )
            .unwrap();
        format!(
            "{:?}",
            guard
                .wait_for_request(request, &ash_async_utils::CancellationSource::new().token(),)
                .await
        )
    } else {
        drop(guard);
        String::new()
    };
    shared.lock().unwrap().close_connection(1);
    let messages = fs::read_dir(&logs)
        .unwrap()
        .map(|entry| fs::read_to_string(entry.unwrap().path()).unwrap())
        .collect::<String>();
    if change == PendingConfigurationChange::Unrelated {
        assert!(
            synchronized.is_ok(),
            "an unrelated source update rejected this request: {synchronized:?}"
        );
        assert!(observed.contains("private-fixture"), "{observed}");
    } else {
        assert!(
            synchronized.is_err(),
            "stale configuration launched: {observed}; {messages}"
        );
        assert!(
            !messages.contains("private-fixture"),
            "retired fixture received a document: {messages}"
        );
    }
}

#[tokio::test]
async fn readiness_wait_yields_and_is_woken_only_by_its_own_retirement() {
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime
        .dir_state
        .language_servers
        .insert("demo".into(), "first".into());
    let (_sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    runtime.receiver = Some(receiver);
    let sources = Arc::clone(&runtime.sources);
    let mut wait =
        Box::pin(runtime.wait_until_ready("demo", super::LanguageDocumentPurpose::SemanticRequest));
    tokio::select! {
        biased;
        outcome = &mut wait => panic!("unexpected ready result {outcome:?}"),
        _ = tokio::task::yield_now() => {}
    }
    sources.lock().unwrap().retire(vec!["second".into()]);
    tokio::select! {
        biased;
        outcome = &mut wait => panic!("unrelated retirement ended wait {outcome:?}"),
        _ = tokio::task::yield_now() => {}
    }
    sources.lock().unwrap().retire(vec!["first".into()]);
    let error = tokio::time::timeout(std::time::Duration::from_secs(1), wait)
        .await
        .unwrap()
        .unwrap_err();
    assert_eq!(error, "language server source was retired");
    assert!(sources.lock().unwrap().retirement("first", 0).is_err());
    assert!(
        !sources
            .lock()
            .unwrap()
            .retirement("first", 1)
            .unwrap()
            .is_cancelled()
    );
}

#[tokio::test]
async fn request_channel_keeps_early_result_and_closes_on_abandonment() {
    let requests = super::LanguageRequestResults::default();
    let id = ash_lsp_manager::LanguageRequestId::new(1);
    requests.register(id);
    let result = ash_lsp_manager::LspManagerRequestResult::RequestFailed {
        request_id: id,
        kind: ash_lsp_manager::LanguageRequestKind::Hover,
        path: "example.demo".into(),
        revision: ash_lsp_manager::LanguageDocumentRevision::INITIAL,
        message: "rejected".into(),
    };
    requests.publish(result.clone());
    assert_eq!(requests.take(id).unwrap().await.unwrap(), result);
    assert!(requests.take(id).is_err());
    requests.remove(id);
    requests.register(id);
    let receiver = requests.take(id).unwrap();
    requests.remove(id);
    assert!(receiver.await.is_err());
}

#[test]
fn development_language_publications_are_scoped_verified_and_selectively_retired() {
    use ash_external_ext::packages::ExtensionPackages;
    use ash_external_ext::packages::ExtensionPackagesReload;
    use ash_external_ext::packages::ExtensionRoot;
    use serde_json::json;
    use sha2::Digest;
    use sha2::Sha256;

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let runtime_root = root.join("generations").join("a".repeat(64));
    let extensions = runtime_root.join("ash-resources/extensions");
    for name in ["rust", "typescript-basics"] {
        let package = extensions.join(name);
        fs::create_dir_all(&package).unwrap();
        let manifest = super::super::extension_host_runtime::product::fixture_manifest(name);
        fs::write(package.join("package.json"), manifest.to_string()).unwrap();
    }
    fs::write(
        extensions.join("typescript-basics/server.mjs"),
        "// initial",
    )
    .unwrap();
    let mut catalog = ExtensionPackages::new(vec![ExtensionRoot::built_in(&extensions)]);
    let snapshot = catalog.list(ExtensionPackagesReload::Cached);
    let mut runtime = AppServerLanguageRuntime::new(Arc::new(UpdateBroker::default()));
    runtime.development = Some(super::development::LanguageUpdates::new(&runtime_root));
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    let versions = runtime.source_versions.clone();
    let publish = |name: &str, patch: serde_json::Value, bundle: Option<&str>| {
        let store = root.join(format!("language-{name}"));
        let mut files = BTreeMap::from([("ash-resources/language.json", patch.to_string())]);
        if let Some(contents) = bundle {
            files.insert("ash-resources/new.mjs", contents.into());
        }
        let digests: BTreeMap<_, _> = files
            .iter()
            .map(|(name, contents)| (*name, format!("{:x}", Sha256::digest(contents.as_bytes()))))
            .collect();
        let data = json!({"base_runtime":"a".repeat(64),"binaries":digests}).to_string();
        let generation = format!("generations/{:x}", Sha256::digest(data.as_bytes()));
        let frozen = store.join(&generation);
        fs::create_dir_all(frozen.join("ash-resources")).unwrap();
        fs::write(frozen.join("ash-development.json"), format!("{data}\n")).unwrap();
        for (name, contents) in files {
            fs::write(frozen.join(name), contents).unwrap();
        }
        fs::write(frozen.join(".lease"), "").unwrap();
        fs::write(store.join("publish.lock"), "").unwrap();
        fs::write(
            store.join("current.json"),
            json!({"version":3,"runtime":generation}).to_string(),
        )
        .unwrap();
        frozen
    };
    publish("rust", json!({"initializeFromSettings":false}), None);
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    assert_eq!(
        runtime.source_versions[RUST_ANALYZER_SERVER_ID],
        versions[RUST_ANALYZER_SERVER_ID] + 1
    );
    assert_eq!(
        runtime.source_versions[TYPESCRIPT_LANGUAGE_SERVER_ID],
        versions[TYPESCRIPT_LANGUAGE_SERVER_ID]
    );
    let entry = json!({"entrypoint":"new.mjs"});
    let generation = publish("typescript-basics", entry.clone(), Some("// replacement"));
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    let version = runtime.source_versions.clone();
    assert_eq!(
        version[TYPESCRIPT_LANGUAGE_SERVER_ID],
        versions[TYPESCRIPT_LANGUAGE_SERVER_ID] + 1
    );
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(generation.join(".lease"))
        .unwrap();
    assert!(lock.try_lock().is_err());
    publish("rust", json!({"executable":"untrusted"}), None);
    publish(
        "typescript-basics",
        json!({"entrypoint":"../new.mjs"}),
        Some("// escape"),
    );
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    assert_eq!(runtime.source_versions, version);
    let corrupt = publish("typescript-basics", entry, Some("// later"));
    fs::write(corrupt.join("ash-resources/new.mjs"), "// unexpected").unwrap();
    runtime.reconcile_extensions(&snapshot, None).unwrap();
    assert_eq!(runtime.source_versions, version);
    assert!(lock.try_lock().is_err());
    drop(runtime);
    lock.try_lock().unwrap();
}
