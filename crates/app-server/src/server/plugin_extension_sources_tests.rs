use super::PluginExtensionSourceProvider;
use ash_core_plugins::LocalPluginPackage;
use ash_core_plugins::PluginActivationAuthority;
use ash_core_plugins::PluginAuthorityCommand;
use ash_core_plugins::PluginAuthorityCommandId;
use ash_core_plugins::PluginAuthorityCommandRequest;
use ash_core_plugins::PluginPackageStore;
use ash_external_ext::packages::DynamicExtensionSourceProvider;
use std::fs;
use std::sync::Arc;

#[test]
fn retired_javascript_is_not_projected_even_when_old_records_remain_active() {
    let source = tempfile::tempdir().unwrap();
    fs::write(source.path().join("plugin.json"), serde_json::json!({
        "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "name": "retired", "version": "1.0.0",
        "extensions": {"io.github.chogng.ash": {
            "id": "acme/retired","displayName":"Retired",
            "compatibility":{"ash":">=0.1.0"},"permissions":[],"contributions":{"editorExtensions":[{
                "id":"runtime","runtime":"javascript","api":"vscode","entrypoint":"extension.js",
                "runtimeApiVersion":1,"activationEvents":[{"type":"onCommand","id":"retired.run"}],"capabilities":["command"]
            }]}
        }}
    }).to_string()).unwrap();
    fs::write(source.path().join("package.json"), r#"{"publisher":"acme","name":"retired","version":"1.0.0","main":"extension.js","contributes":{"commands":[{"command":"retired.run","title":"Retired"}]}}"#).unwrap();
    fs::write(
        source.path().join("extension.js"),
        "exports.activate = () => {};",
    )
    .unwrap();
    let local = LocalPluginPackage::load(source.path()).unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = PluginPackageStore::open(profile.path()).unwrap();
    let installed = store.install_local(&local).unwrap();
    fs::write(profile.path().join("authority.json"), serde_json::json!({
        "schemaVersion":3,"revision":3,"activationGeneration":2,"nodeExecutionContractVersion":2,
        "installed":[installed],"enabled":[installed],"granted":[installed],"revoked":[],
        "active":[{"package":installed,"activationRevision":2}],"receipts":{}
    }).to_string()).unwrap();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(authority.snapshot().activation().packages().len(), 1);
    let snapshot = PluginExtensionSourceProvider::new(authority.clone())
        .snapshot()
        .unwrap();
    assert!(snapshot.packages.is_empty());
    assert!(snapshot.diagnostics.is_empty());
    apply(
        &authority,
        3,
        "disable-retired",
        PluginAuthorityCommand::Disable {
            package: installed.clone(),
        },
    );
    apply(
        &authority,
        4,
        "revoke-retired",
        PluginAuthorityCommand::RevokeGrant {
            package: installed.clone(),
        },
    );
    assert!(authority.snapshot().granted().is_empty());
    apply(
        &authority,
        5,
        "uninstall-retired",
        PluginAuthorityCommand::Uninstall { package: installed },
    );
    assert!(authority.snapshot().installed().is_empty());
}

#[test]
fn ash_package_declarations_share_runtime_enablement_and_revocation() {
    let source = tempfile::tempdir().unwrap();
    fs::write(source.path().join("plugin.json"), serde_json::json!({
        "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "name": "standard", "version": "1.0.0",
        "extensions": {"io.github.chogng.ash": {
            "id": "acme/standard", "displayName": "Standard",
            "compatibility": {"ash": ">=0.1.0"}, "permissions": [],
            "contributions": {"editorExtensions": [{"id": "tasks", "runtime": "javascript", "api": "ash",
                "entrypoint": "extension.cjs", "runtimeApiVersion": 1,
                "activationEvents": [{"type": "onCommand", "id": "acme.run"}], "capabilities": ["command"]}]}
        }}
    }).to_string()).unwrap();
    let manifest = serde_json::json!({
        "name": "standard", "publisher": "acme", "version": "1.0.0", "main": "./extension.cjs",
        "contributes": {"taskDefinitions": [{"type": "builder", "required": [], "properties": {}}],
            "problemMatchers": [{"name": "builder", "owner": "builder", "pattern": {"regexp": "^(.+):(.*)$", "file": 1, "message": 2, "kind": "file"}}]}
    });
    fs::write(source.path().join("package.json"), manifest.to_string()).unwrap();
    fs::write(
        source.path().join("extension.cjs"),
        "exports.activate = () => {};",
    )
    .unwrap();
    let local = LocalPluginPackage::load(source.path()).unwrap();
    let store_root = tempfile::tempdir().unwrap();
    let authority =
        PluginActivationAuthority::in_memory(PluginPackageStore::open(store_root.path()).unwrap())
            .unwrap();
    let installed = authority
        .install_local(PluginAuthorityCommandId::new("install").unwrap(), 0, &local)
        .unwrap()
        .package;
    let provider = Arc::new(PluginExtensionSourceProvider::new(authority.clone()));
    let mut catalog = ash_external_ext::packages::ExtensionPackages::new(vec![])
        .with_dynamic_sources(provider.clone());
    assert!(
        catalog
            .list(ash_external_ext::packages::ExtensionPackagesReload::Cached)
            .extensions
            .is_empty()
    );
    apply(
        &authority,
        1,
        "enable",
        PluginAuthorityCommand::Enable {
            package: installed.clone(),
        },
    );
    assert!(provider.snapshot().unwrap().packages.is_empty());
    apply(
        &authority,
        2,
        "grant",
        PluginAuthorityCommand::Grant {
            package: installed.clone(),
        },
    );
    let sources = provider.snapshot().unwrap();
    assert_eq!(sources.packages.len(), 1);
    assert_eq!(sources.packages[0].subject, "acme/standard:tasks");
    let binding = sources.packages[0].runtime_binding.as_ref().unwrap();
    assert_eq!(binding.runtime_id, "acme/standard:tasks");
    assert_eq!(binding.package_digest, local.package_digest().as_str());
    let snapshot = catalog.list(ash_external_ext::packages::ExtensionPackagesReload::Cached);
    assert!(
        snapshot.diagnostics.is_empty(),
        "{:?}",
        snapshot.diagnostics
    );
    assert_eq!(snapshot.extensions.len(), 1);
    assert_eq!(snapshot.extensions[0].id, "acme.standard");
    assert_eq!(
        snapshot.extensions[0].runtime_binding.as_ref(),
        Some(binding)
    );
    assert_ne!(
        snapshot.extensions[0].package_sha256,
        binding.package_digest
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&snapshot.extensions[0].manifest_json).unwrap(),
        manifest
    );
    assert_eq!(
        catalog
            .open_resource(snapshot.generation, "acme.standard", "extension.cjs")
            .unwrap()
            .bytes,
        b"exports.activate = () => {};"
    );
    apply(
        &authority,
        3,
        "revoke",
        PluginAuthorityCommand::RevokeGrant { package: installed },
    );
    let retired = catalog.list(ash_external_ext::packages::ExtensionPackagesReload::Cached);
    assert!(retired.generation > snapshot.generation);
    assert!(retired.extensions.is_empty());
    assert!(
        catalog
            .open_resource(snapshot.generation, "acme.standard", "extension.cjs")
            .is_err()
    );
}

#[test]
fn projects_only_effective_declarative_extension_packages() {
    let source = tempfile::tempdir().unwrap();
    write_plugin(source.path());
    let local = LocalPluginPackage::load(source.path()).unwrap();
    let store_root = tempfile::tempdir().unwrap();
    let store = PluginPackageStore::open(store_root.path()).unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    let installed = authority
        .install_local(PluginAuthorityCommandId::new("install").unwrap(), 0, &local)
        .unwrap()
        .package;
    let provider = PluginExtensionSourceProvider::new(authority.clone());

    let installed_snapshot = provider.snapshot().unwrap();

    assert!(installed_snapshot.packages.is_empty());
    apply(
        &authority,
        1,
        "grant",
        PluginAuthorityCommand::Grant {
            package: installed.clone(),
        },
    );
    apply(
        &authority,
        2,
        "enable",
        PluginAuthorityCommand::Enable { package: installed },
    );

    let active_snapshot = provider.snapshot().unwrap();

    assert_eq!(active_snapshot.generation, 2);
    assert_eq!(active_snapshot.packages.len(), 1);
    assert_eq!(active_snapshot.packages[0].subject, "acme/theme:theme");
    assert!(active_snapshot.packages[0].runtime_binding.is_none());
    assert!(
        active_snapshot.packages[0]
            .path
            .ends_with("extensions/theme")
    );
}

#[test]
fn mixed_package_binding_selects_javascript_and_preserves_host_rpc_only_catalogs() {
    for javascript in [true, false] {
        let source = tempfile::tempdir().unwrap();
        let mut entries = vec![serde_json::json!({
            "id": "host", "runtime": "hostRpc", "entrypoint": "host-program",
            "runtimeApiVersion": 1, "activationEvents": [{"type": "startup"}],
            "capabilities": ["command"]
        })];
        if javascript {
            entries.push(serde_json::json!({
                "id": "standard", "runtime": "javascript", "api": "ash", "entrypoint": "extension.js",
                "runtimeApiVersion": 1, "activationEvents": [{"type": "startup"}],
                "capabilities": ["terminalProfileProvider"]
            }));
        }
        fs::write(
            source.path().join("plugin.json"),
            serde_json::json!({
                "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
                "name": "mixed", "version": "1.0.0",
                "extensions": {"io.github.chogng.ash": {
                    "id": "acme/mixed", "displayName": "Mixed",
                    "compatibility": {"ash": ">=0.1.0"},
                    "permissions": [{"type": "process", "executable": "host-program"}],
                    "contributions": {"editorExtensions": entries}
                }}
            })
            .to_string(),
        )
        .unwrap();
        fs::write(source.path().join("host-program"), "synthetic host fixture").unwrap();
        fs::write(
            source.path().join("extension.js"),
            "exports.activate = () => {};",
        )
        .unwrap();
        fs::write(
            source.path().join("package.json"),
            r#"{"publisher":"acme","name":"mixed","version":"1.0.0","main":"extension.js"}"#,
        )
        .unwrap();
        let local = LocalPluginPackage::load(source.path()).unwrap();
        let store = tempfile::tempdir().unwrap();
        let authority =
            PluginActivationAuthority::in_memory(PluginPackageStore::open(store.path()).unwrap())
                .unwrap();
        let installed = authority
            .install_local(PluginAuthorityCommandId::new("install").unwrap(), 0, &local)
            .unwrap()
            .package;
        apply(
            &authority,
            1,
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        );
        apply(
            &authority,
            2,
            "grant",
            PluginAuthorityCommand::Grant { package: installed },
        );
        let snapshot = PluginExtensionSourceProvider::new(authority)
            .snapshot()
            .unwrap();
        assert_eq!(snapshot.packages.len(), 1);
        if javascript {
            let binding = snapshot.packages[0].runtime_binding.as_ref().unwrap();
            assert_eq!(binding.runtime_id, "acme/mixed:standard");
            assert_eq!(binding.package_digest, local.package_digest().as_str());
            assert_eq!(snapshot.packages[0].subject, binding.runtime_id);
        } else {
            assert_eq!(snapshot.packages[0].subject, "acme/mixed:host");
            assert!(snapshot.packages[0].runtime_binding.is_none());
        }
    }
}

fn apply(
    authority: &PluginActivationAuthority,
    expected_revision: u64,
    command_id: &str,
    command: PluginAuthorityCommand,
) {
    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new(command_id).unwrap(),
            expected_revision,
            command,
        })
        .unwrap();
}

fn write_plugin(root: &std::path::Path) {
    fs::create_dir_all(root.join("extensions/theme/themes")).unwrap();
    fs::write(
        root.join("plugin.json"),
        r#"{
            "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            "name": "theme", "version": "1.0.0",
            "extensions": {"io.github.chogng.ash": {
                "id": "acme/theme",
                "displayName": "Theme",
                "compatibility": {"ash": ">=0.1.0"},
                "contributions": {
                    "declarativeExtensions": [{"id":"theme","path":"extensions/theme"}]
                }
            }}
        }"#,
    )
    .unwrap();
    fs::write(
        root.join("extensions/theme/package.json"),
        r#"{"name":"theme","publisher":"acme","version":"1.0.0"}"#,
    )
    .unwrap();
    fs::write(root.join("extensions/theme/themes/theme.json"), "{}").unwrap();
}

#[test]
fn one_failed_authority_does_not_remove_other_external_packages() {
    use super::super::extension_packages_extension_sources::CombinedExtensionSourceProvider;
    use ash_external_ext::packages::DynamicExtensionPackageSource;
    use ash_external_ext::packages::DynamicExtensionSourceSnapshot;
    use ash_external_ext::packages::ExtensionDiagnosticCode;
    use ash_external_ext::packages::ExtensionPackages;
    use ash_external_ext::packages::ExtensionPackagesReload;

    struct FailedSource;
    impl DynamicExtensionSourceProvider for FailedSource {
        fn snapshot(&self) -> Result<DynamicExtensionSourceSnapshot, String> {
            Err("source unavailable".into())
        }
    }
    struct HealthySource(std::path::PathBuf);
    impl DynamicExtensionSourceProvider for HealthySource {
        fn snapshot(&self) -> Result<DynamicExtensionSourceSnapshot, String> {
            Ok(DynamicExtensionSourceSnapshot {
                generation: 1,
                packages: vec![DynamicExtensionPackageSource::plugin("healthy", &self.0)],
                diagnostics: Vec::new(),
            })
        }
    }
    let root = tempfile::tempdir().unwrap();
    fs::write(
        root.path().join("package.json"),
        r#"{"name":"healthy","publisher":"test","version":"1.0.0"}"#,
    )
    .unwrap();
    fs::write(root.path().join("resource.txt"), "healthy resource").unwrap();
    let combined = CombinedExtensionSourceProvider::new(vec![
        Arc::new(FailedSource),
        Arc::new(HealthySource(root.path().to_path_buf())),
    ]);
    let mut packages = ExtensionPackages::new(Vec::new()).with_dynamic_sources(Arc::new(combined));
    let snapshot = packages.list(ExtensionPackagesReload::Refresh);
    assert_eq!(snapshot.extensions[0].id, "test.healthy");
    assert_eq!(snapshot.diagnostics.len(), 1);
    assert_eq!(
        snapshot.diagnostics[0].code,
        ExtensionDiagnosticCode::SourceUnavailable
    );
    assert_eq!(
        packages
            .open_resource(snapshot.generation, "test.healthy", "resource.txt")
            .unwrap()
            .bytes,
        b"healthy resource"
    );
    assert_eq!(packages.list(ExtensionPackagesReload::Cached), snapshot);
}
