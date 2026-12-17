use std::fs;
use std::path::Path;
use std::sync::Arc;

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
use ash_core_plugins::SearchPackagesRequest;
use ash_core_plugins::SearchPackagesResult;
use ash_core_plugins::UninstallMode;
use ash_core_plugins::UninstallPackageRequest;
use sha2::Digest;
use sha2::Sha256;

use super::ExtensionsEditorExtensionAdmission;
use super::ExtensionsEditorExtensionAdmissionLease;
use super::ExtensionsEditorExtensionBinding;
use super::deployments;
use super::valid_event_selector;
use super::valid_local_id;

const EXECUTABLE: &[u8] = b"#!/bin/sh\nexit 0\n";
const MCP: &[u8] = br#"{
  "schemaVersion": 1,
  "transport": "http",
  "url": "https://example.com/mcp"
}"#;
const PRODUCT_MANIFEST: &[u8] = br#"{
  "schemaVersion": 1,
  "editorExtensions": [{
    "id": "demo",
    "executable": "editor-runtime",
    "runtimeApiVersion": 1,
    "activationEvents": [{"type": "onCommand", "id": "demo.run"}],
    "capabilities": ["command", "dataChannel", "linkPresentationProvider", "externalUriOpener"]
  }]
}"#;

#[test]
fn product_adapter_uses_manifest_local_identifiers() {
    assert!(valid_local_id("demo-extension"));
    assert!(!valid_local_id("DemoExtension"));
    assert!(!valid_local_id("demo--extension"));
    assert!(valid_event_selector("demo.run"));
    assert!(!valid_event_selector(""));
    assert!(!valid_event_selector("demo run"));
}

#[test]
fn signed_product_sidecar_requires_independent_admission_and_manager_lease() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.path().join("manager"), providers(Arc::new(Registry)))
            .unwrap(),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.demo-plugin@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let admission: Arc<dyn ExtensionsEditorExtensionAdmission> = Arc::new(AllowAdmission);
    let projected = deployments(&manager, &admission).unwrap();
    assert_eq!(projected.len(), 1);
    let deployment = &projected[0];
    assert_eq!(
        deployment.id,
        "marketplace:marketplace.demo-plugin@test:editor-extension:demo"
    );
    assert_eq!(deployment.params.activation_events, ["onCommand:demo.run"]);
    assert_eq!(
        deployment.params.capabilities,
        [
            ash_external_ext::ExtensionCapability::Command,
            ash_external_ext::ExtensionCapability::DataChannel,
            ash_external_ext::ExtensionCapability::LinkPresentationProvider,
            ash_external_ext::ExtensionCapability::ExternalUriOpener,
        ]
    );
    assert!(deployment.authority.authorizes());
    let lease = deployment.authority.acquire().unwrap();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(!deployment.authority.authorizes());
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

struct AllowAdmission;

impl ExtensionsEditorExtensionAdmission for AllowAdmission {
    fn generation(&self) -> u64 {
        1
    }

    fn authorizes(&self, _: &ExtensionsEditorExtensionBinding) -> bool {
        true
    }

    fn acquire(
        &self,
        _: &ExtensionsEditorExtensionBinding,
    ) -> Option<Box<dyn ExtensionsEditorExtensionAdmissionLease>> {
        Some(Box::new(AdmissionLease))
    }
}

struct AdmissionLease;

impl ExtensionsEditorExtensionAdmissionLease for AdmissionLease {}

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
                ui_targets: None,
                id: "marketplace.demo-plugin".into(),
                version: "1.0.0".into(),
                package_type: "plugin".into(),
                display_name: "Demo".into(),
                description: "Demo integration bundle".into(),
            }],
        })
    }

    fn get(&self, _: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        let payload = Payload::new();
        Ok(PackageDetails {
            localized_descriptions: None,
            localized_overviews: None,
            developer: None,
            updated_at: None,
            archive_size_bytes: None,
            download_size_bytes: None,
            ui_targets: None,
            package: payload.package,
            package_type: "plugin".into(),
            display_name: "Demo".into(),
            description: "Demo integration bundle".into(),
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
        _: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new(Payload::new()))
    }
}

struct Payload {
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
}

impl Payload {
    fn new() -> Self {
        Self {
            package: PackageRef {
                id: "marketplace.demo-plugin".into(),
                version: "1.0.0".into(),
                digest: package_digest(&[
                    ("ash/editor-extensions.json", PRODUCT_MANIFEST),
                    ("bin/demo", EXECUTABLE),
                    ("mcp/package.json", MCP),
                ]),
            },
            capabilities: vec![
                ExtensionPackageCapability {
                    kind: CapabilityKind::Mcp,
                    id: "demo".into(),
                    path: "mcp/package.json".into(),
                    runtime: None,
                    language_ids: Vec::new(),
                },
                ExtensionPackageCapability {
                    kind: CapabilityKind::Executable,
                    id: "editor-runtime".into(),
                    path: "bin/demo".into(),
                    runtime: Some("direct".into()),
                    language_ids: Vec::new(),
                },
            ],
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
        3
    }

    fn expected_size_bytes(&self) -> u64 {
        (EXECUTABLE.len() + MCP.len() + PRODUCT_MANIFEST.len()) as u64
    }

    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        fs::create_dir(destination.join("bin")).map_err(|_| ExtensionsClientError::storage())?;
        fs::create_dir(destination.join("mcp")).map_err(|_| ExtensionsClientError::storage())?;
        fs::create_dir(destination.join("ash")).map_err(|_| ExtensionsClientError::storage())?;
        fs::write(destination.join("bin/demo"), EXECUTABLE)
            .map_err(|_| ExtensionsClientError::storage())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                destination.join("bin/demo"),
                fs::Permissions::from_mode(0o755),
            )
            .map_err(|_| ExtensionsClientError::storage())?;
        }
        fs::write(destination.join("mcp/package.json"), MCP)
            .map_err(|_| ExtensionsClientError::storage())?;
        fs::write(
            destination.join("ash/editor-extensions.json"),
            PRODUCT_MANIFEST,
        )
        .map_err(|_| ExtensionsClientError::storage())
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

#[cfg(any(
    target_os = "macos",
    target_os = "linux",
    all(windows, target_pointer_width = "64")
))]
#[path = "extension_packages_editor_extensions_web_tests.rs"]
mod web;

#[test]
fn standard_manifest_derives_implicit_commands_languages_and_tasks_and_preserves_startup_events() {
    let plan = super::activation_plan(&serde_json::json!({
        "activationEvents": ["onStartupFinished", "onLanguage", "*"],
        "contributes": { "commands": [{"command":"demo.run","title":"Run"}], "languages": [{"id":"rust"}], "taskDefinitions": [{"type":"build"}] }
    })).unwrap();
    assert_eq!(
        plan.events,
        [
            "*",
            "onCommand:demo.run",
            "onLanguage",
            "onLanguage:rust",
            "onStartupFinished",
            "onTaskType:build"
        ]
    );
    assert_eq!(plan.commands, [("demo.run".into(), "Run".into())]);
    for manifest in [
        serde_json::json!({"contributes":{"commands":[{"command":"demo.run","title":"Run"},{"command":"demo.run","title":"Again"}]}}),
        serde_json::json!({"activationEvents":[1]}),
        serde_json::json!({"contributes":{"commands":[{"command":"demo.run","title":{}}]}}),
    ] {
        assert!(super::activation_plan(&manifest).is_err());
    }
}

#[test]
fn ash_speech_capability_requests_only_its_explicit_host_ceiling() {
    let root = tempfile::tempdir().unwrap();
    for (manifest, expected) in [
        (serde_json::json!({"main":"main.js"}), false),
        (
            serde_json::json!({"main":"main.js","ashCapabilities":["speechProvider"]}),
            true,
        ),
    ] {
        fs::write(
            root.path().join("package.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        assert_eq!(
            super::javascript_capabilities_requested(root.path())
                .unwrap()
                .contains(&ash_external_ext::ExtensionCapability::SpeechProvider),
            expected
        );
    }
    for capabilities in [
        serde_json::json!(["unknownCapability"]),
        serde_json::json!(true),
        serde_json::json!(["speechProvider", "speechProvider"]),
        serde_json::json!([42]),
        serde_json::json!(["speech extra"]),
    ] {
        fs::write(
            root.path().join("package.json"),
            serde_json::to_vec(
                &serde_json::json!({"main":"main.js","ashCapabilities":capabilities}),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(super::javascript_capabilities_requested(root.path()).is_err());
    }
}

#[test]
fn ash_capability_ceiling_has_no_implicit_grants_or_product_only_escape() {
    assert!(
        super::declared_capabilities(&serde_json::json!({"main":"main.js"}))
            .unwrap()
            .is_empty()
    );
    for manifest in [
        serde_json::json!({"enabledApiProposals":[],"ashCapabilities":["command"]}),
        serde_json::json!({"ashCapabilities":["productRemoteAuthorityResolver"]}),
    ] {
        assert!(super::declared_capabilities(&manifest).is_err());
        assert!(super::activation_plan(&manifest).is_err());
    }
}

#[test]
fn speech_manifest_declaration_produces_the_standard_activation_event() {
    let plan = super::activation_plan(&serde_json::json!({"main":"main.js","contributes":{"speechProviders":[{"name":"acme.recognition","description":"Recognition"}]}})).unwrap();
    assert_eq!(plan.events, ["onSpeech"]);
    for providers in [
        serde_json::json!([{"name":""}]),
        serde_json::json!([{"name":"same"},{"name":"same"}]),
        serde_json::json!([{"name":"a","endpoint":"untrusted"}]),
        serde_json::json!([{"name":"a","description":1}]),
    ] {
        assert!(
            super::activation_plan(
                &serde_json::json!({"main":"main.js","contributes":{"speechProviders":providers}})
            )
            .is_err()
        );
    }
}

struct ProductRegistry;
impl ExtensionSource for ProductRegistry {
    fn product_runtime_authority(&self, _: &str) -> Option<String> {
        Some("product-root:marketplace".into())
    }
    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Registry.search(request)
    }
    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        Registry.get(request)
    }
    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Registry.download(request)
    }
}

#[test]
fn first_party_runtime_retains_exact_execution_consent_and_artifact_lease() {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(
            root.path().join("manager"),
            providers(Arc::new(ProductRegistry)),
        )
        .unwrap(),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.demo-plugin@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap(),
    );
    let admission: Arc<dyn ExtensionsEditorExtensionAdmission> =
        Arc::new(super::ProfileEditorExtensionAdmission(policy.clone()));
    let projected = deployments(&manager, &admission).unwrap();
    let deployment = &projected[0];
    assert_eq!(deployment.id, "marketplace.demo-plugin");
    assert!(
        deployment.scope
            == crate::server::extension_host_runtime::source::EditorExtensionScope::ProductPackage
    );
    assert!(!deployment.authority.authorizes());
    assert!(deployment.authority.acquire().is_none());
    let executable = installed
        .capabilities
        .iter()
        .find(|capability| capability.kind == CapabilityKind::Executable)
        .unwrap();
    policy
        .set(
            &installed.package,
            &executable.reference,
            ash_core_plugins::EditorExtensionPolicyAction::Grant,
            policy.generation(),
        )
        .unwrap();
    assert!(deployment.authority.authorizes());
    let lease = deployment.authority.acquire().unwrap();
    policy
        .set(
            &installed.package,
            &executable.reference,
            ash_core_plugins::EditorExtensionPolicyAction::Revoke,
            policy.generation(),
        )
        .unwrap();
    assert!(!deployment.authority.authorizes());
    assert!(deployment.authority.acquire().is_none());
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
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
fn platform_sidecars_select_one_native_entry_without_falling_back_to_foreign_code() {
    let mut declaration: serde_json::Value = serde_json::from_slice(PRODUCT_MANIFEST).unwrap();
    let original = declaration["editorExtensions"][0].clone();
    let mut selected = 0;
    let mut entries = Vec::new();
    for platform in [
        "darwin-arm64",
        "darwin-x64",
        "linux-x64",
        "linux-arm64",
        "linux-armhf",
        "win32-x64",
        "win32-arm64",
        "win32-ia32",
    ] {
        let mut entry = original.clone();
        entry["targetPlatform"] = platform.into();
        entry["executable"] = format!("editor-{platform}").into();
        let parsed: super::ExtensionsEditorExtensionDeclaration =
            serde_json::from_value(entry.clone()).unwrap();
        super::validate_declaration(&parsed).unwrap();
        if parsed.matches_platform() {
            selected += 1;
        }
        entries.push(entry);
    }
    assert_eq!(selected, 1);
    declaration["editorExtensions"] = entries.into();
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("ash")).unwrap();
    fs::write(
        root.path().join("ash/editor-extensions.json"),
        serde_json::to_vec(&declaration).unwrap(),
    )
    .unwrap();
    assert_eq!(
        super::read_product_manifest(root.path())
            .unwrap()
            .unwrap()
            .editor_extensions
            .len(),
        8
    );
    let mut invalid = original;
    invalid["targetPlatform"] = "unknown-x64".into();
    assert!(
        serde_json::from_value::<super::ExtensionsEditorExtensionDeclaration>(invalid).is_err()
    );
}

#[test]
fn terminal_capabilities_request_distinct_capabilities_and_demand_activation() {
    let root = tempfile::tempdir().unwrap();
    let manifest = serde_json::json!({ "main": "main.js", "ashCapabilities": ["terminalCompletionProvider", "terminalQuickFixProvider"] });
    fs::write(
        root.path().join("package.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    assert_eq!(
        super::javascript_capabilities_requested(root.path()).unwrap(),
        [
            ash_external_ext::ExtensionCapability::TerminalCompletionProvider,
            ash_external_ext::ExtensionCapability::TerminalQuickFixProvider
        ]
    );
    assert_eq!(
        super::activation_plan(&manifest).unwrap().events,
        [
            "onDemand:terminalCompletionProvider",
            "onDemand:terminalQuickFixProvider"
        ]
    );
}

#[test]
fn terminal_profile_activation_uses_standard_shape_and_rejects_ambiguous_legacy() {
    let profiles = serde_json::json!([{"id": "acme.shell", "title": "Shell"}]);
    for manifest in [
        serde_json::json!({"contributes": {"terminal": {"profiles": profiles}}}),
        serde_json::json!({"contributes": {"terminalProfiles": profiles}}),
    ] {
        assert_eq!(
            super::activation_plan(&manifest).unwrap().events,
            ["onTerminalProfile:acme.shell"]
        );
    }
    for manifest in [
        serde_json::json!({"contributes": {"terminal": {"profiles": profiles}, "terminalProfiles": profiles}}),
        serde_json::json!({"contributes": {"terminal": []}}),
        serde_json::json!({"contributes": {"terminal": {"profiles": {}}}}),
        serde_json::json!({"contributes": {"terminal": {"profiles": [{"id":"invalid profile"}]}}}),
    ] {
        assert!(super::activation_plan(&manifest).is_err());
    }
}
