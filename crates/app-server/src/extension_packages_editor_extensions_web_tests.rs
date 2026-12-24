use std::path::Path;
use std::sync::Arc;

use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_core_plugins::CapabilityKind;
use ash_core_plugins::DownloadPackageRequest;
use ash_core_plugins::EditorExtensionPolicy;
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
use ash_core_plugins::SearchPackagesRequest;
use ash_core_plugins::SearchPackagesResult;
use ash_core_plugins::UninstallMode;
use ash_core_plugins::UninstallPackageRequest;
use ash_model_provider::EchoModel;
use serde_json::json;

use crate::AppServer;
use crate::ExtensionsEditorExtensionAdmission;
use crate::extension_packages_editor_extensions::ProfileEditorExtensionAdmission;
use crate::local::ProviderModelService;

struct WebRegistry(&'static str);
struct WebPackage {
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
    manifest: Vec<u8>,
    source_path: &'static str,
}
const SOURCE: &[u8] = b"exports.activate = context => context.subscriptions.push(require('@ash/sdk').commands.register('web.hello', () => {}));";
impl WebPackage {
    fn new(entry: &str) -> Self {
        let source_path = if entry == "./main.cjs" {
            "editor/main.cjs"
        } else {
            "editor/main.js"
        };
        let manifest = serde_json::to_vec(&json!({"name":"web", "publisher":"test", "version":"1.0.0", "engines":{"ash":"*"}, "ashCapabilities":["command"], "browser":"missing.js", "main":entry, "contributes":{"commands":[{"command":"web.hello","title":"Hello"}]}})).unwrap();
        Self {
            package: PackageRef {
                id: "test.web".into(),
                version: "1.0.0".into(),
                digest: super::package_digest(&[
                    (source_path, SOURCE),
                    ("editor/package.json", &manifest),
                ]),
            },
            capabilities: vec![ExtensionPackageCapability {
                kind: CapabilityKind::EditorExtension,
                id: "test.web".into(),
                path: "editor".into(),
                runtime: None,
                language_ids: Vec::new(),
            }],
            manifest,
            source_path,
        }
    }
}
impl ExtensionPackagePayload for WebPackage {
    fn package(&self) -> &PackageRef {
        &self.package
    }
    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }
    fn expected_file_count(&self) -> u64 {
        2
    }
    fn expected_size_bytes(&self) -> u64 {
        (SOURCE.len() + self.manifest.len()) as u64
    }
    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        std::fs::create_dir(destination.join("editor"))
            .map_err(|_| ExtensionsClientError::storage())?;
        std::fs::write(destination.join(self.source_path), SOURCE)
            .map_err(|_| ExtensionsClientError::storage())?;
        std::fs::write(destination.join("editor/package.json"), &self.manifest)
            .map_err(|_| ExtensionsClientError::storage())
    }
}
impl ExtensionSource for WebRegistry {
    fn search(
        &self,
        _: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Ok(SearchPackagesResult {
            unavailable_sources: Vec::new(),
            packages: Vec::new(),
        })
    }
    fn get(&self, _: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        Ok(PackageDetails {
            localized_descriptions: None,
            localized_overviews: None,
            developer: None,
            updated_at: None,
            archive_size_bytes: None,
            download_size_bytes: None,
            ui_targets: None,
            package: WebPackage::new(self.0).package,
            package_type: "editorExtension".into(),
            display_name: "Web".into(),
            description: "Web".into(),
            license: "MIT".into(),
            source: PackageSource::ThirdParty,
            upstream: None,
            capabilities: Vec::new(),
        })
    }
    fn download(
        &self,
        _: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new(WebPackage::new(self.0)))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn extension_packages_web_execution_requires_exact_persistent_consent_and_pins_the_package() {
    let profile = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(
            profile.path().join("manager"),
            super::providers(Arc::new(WebRegistry("./main"))),
        )
        .unwrap(),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "test.web@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let path = profile.path().join("editor-policy.json");
    let policy = Arc::new(EditorExtensionPolicy::open(path.clone()).unwrap());
    let admission: Arc<dyn ExtensionsEditorExtensionAdmission> =
        Arc::new(ProfileEditorExtensionAdmission(Arc::clone(&policy)));
    let deployment = super::super::deployments(&manager, &admission)
        .unwrap()
        .remove(0);
    assert!(deployment.command.is_node_host());
    let plan = deployment.activation.as_ref().unwrap();
    assert_eq!(plan.events, ["onCommand:web.hello"]);
    assert_eq!(plan.commands, [("web.hello".into(), "Hello".into())]);
    assert_eq!(deployment.params.package.entrypoint, "main.js");
    assert!(!deployment.authority.authorizes());
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_plugins_manager(Arc::clone(&manager))
    .with_editor_extension_policy(Arc::clone(&policy));
    let mut untrusted = server.connection();
    server.handle_json(&mut untrusted, &json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{"clientInfo":{"name":"test","version":"1"}, "capabilities":{}}}).to_string()).await;
    for (id, method, params) in [
        (2, "extensions/editorExtensions", json!({})),
        (
            4,
            "extensionHost/activate",
            json!({"extensionId":"lazy","activationGeneration":1,"event":{"type":"command","command":"lazy.run"}}),
        ),
        (
            3,
            "extensions/setEditorExtensionPolicy",
            json!({"installationId":installed.installation_id,"packageDigest":installed.package.digest,"expectedRevision":1,"action":"grant"}),
        ),
    ] {
        let denied: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut untrusted,
                    &json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
                        .to_string(),
                )
                .await,
        )
        .unwrap();
        assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    }
    assert_eq!(policy.generation(), 1);
    let mut connection = server.product_host_connection();
    let mut sequence = 0;
    let mut call = async |method: &str, params: serde_json::Value| {
        sequence += 1;
        serde_json::from_str::<serde_json::Value>(
            &server
                .handle_json(
                    &mut connection,
                    &json!({"jsonrpc":"2.0", "id":sequence, "method":method, "params":params})
                        .to_string(),
                )
                .await,
        )
        .unwrap()
    };
    call(
        "initialize",
        json!({"clientInfo":{"name":"test","version":"1"}, "capabilities":{}}),
    )
    .await;
    let invalid_activation = call(
        "extensionHost/activate",
        json!({"extensionId":"lazy","activationGeneration":1,"event":{"type":"language","languageId":""}}),
    ).await;
    assert_eq!(invalid_activation["error"]["code"], -32602);
    let listing = call("extensions/editorExtensions", json!({})).await;
    assert_eq!(listing["result"]["extensions"][0]["entrypoint"], "main.js");
    let params = |action: &str, revision: u64, digest: &str| json!({"installationId":installed.installation_id,"packageDigest":digest,"expectedRevision":revision,"action":action});
    let enabled = call(
        "extensions/setEditorExtensionPolicy",
        params("enable", 1, &installed.package.digest),
    )
    .await;
    assert_eq!(enabled["result"]["extensions"][0]["granted"], false);
    assert!(!deployment.authority.authorizes());
    let conflict = call(
        "extensions/setEditorExtensionPolicy",
        params("grant", 1, &installed.package.digest),
    )
    .await;
    assert_eq!(conflict["error"]["code"], -32041);
    let mismatch = call(
        "extensions/setEditorExtensionPolicy",
        params("grant", 2, "wrong-digest"),
    )
    .await;
    assert_eq!(mismatch["error"]["code"], -32602);
    let granted = call(
        "extensions/setEditorExtensionPolicy",
        params("grant", 2, &installed.package.digest),
    )
    .await;
    assert_eq!(granted["result"]["revision"], 3);
    assert!(deployment.authority.authorizes());
    let source = manager
        .local_capability_sources(CapabilityKind::EditorExtension)
        .unwrap()
        .remove(0);
    assert!(
        EditorExtensionPolicy::open(path)
            .unwrap()
            .snapshot(source.package(), source.capability())
            .granted
    );
    let lease = deployment.authority.acquire().unwrap();
    assert!(
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: installed.installation_id.clone(),
                mode: UninstallMode::IfUnused
            })
            .is_err()
    );
    call(
        "extensions/setEditorExtensionPolicy",
        params("revoke", 3, &installed.package.digest),
    )
    .await;
    assert!(!deployment.authority.authorizes());
    assert!(deployment.authority.acquire().is_none());
    drop(lease);
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id.clone(),
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn extension_packages_commonjs_entry_reaches_the_installed_package_deployment() {
    let profile = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(
            profile.path().join("manager"),
            super::providers(Arc::new(WebRegistry("./main.cjs"))),
        )
        .unwrap(),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "test.web@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let admission: Arc<dyn ExtensionsEditorExtensionAdmission> =
        Arc::new(ProfileEditorExtensionAdmission(Arc::new(
            EditorExtensionPolicy::open(profile.path().join("editor-policy.json")).unwrap(),
        )));
    let deployment = super::super::deployments(&manager, &admission)
        .unwrap()
        .remove(0);
    assert!(deployment.command.is_node_host());
    assert_eq!(deployment.params.package.entrypoint, "main.cjs");
    assert_eq!(
        deployment.activation.unwrap().events,
        ["onCommand:web.hello"]
    );
    assert!(!deployment.authority.authorizes());
}

#[test]
fn extension_packages_web_entry_cannot_escape_the_verified_extension_directory() {
    let profile = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(
            profile.path().join("manager"),
            super::providers(Arc::new(WebRegistry("../../outside.js"))),
        )
        .unwrap(),
    );
    manager
        .install(InstallPackageRequest {
            package_id: "test.web@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let source = manager
        .local_capability_sources(CapabilityKind::EditorExtension)
        .unwrap()
        .remove(0);
    assert!(super::super::javascript_entrypoint(&source).is_err());
}
