use std::sync::Arc;

use ash_core_plugins::ExtensionPackageService;
use serde_json::Value;
use serde_json::json;

use super::AppServer;
use crate::local::ProviderModelService;
use crate::server::ConnectionState;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_model_provider::EchoModel;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn app_server_exposes_only_the_manager_business_contract() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = AppServer::new(
        threads,
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_plugin_package_service(Arc::new(FakeExtensionPackageManager));
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        1,
        "initialize",
        json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    assert_eq!(
        initialized["result"]["capabilities"]["extensionManagement"],
        true
    );

    let mut observer = server.connection();
    call(
        &server,
        &mut observer,
        21,
        "initialize",
        json!({
            "clientInfo": {"name": "observer", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;

    let found = call(
        &server,
        &mut connection,
        2,
        "extensions/search",
        json!({"query": "github", "packageType": "plugin", "capabilityKind": "skill", "languageId": "typescriptreact", "limit": 20, "forceRefresh": true}),
    ).await;
    assert_eq!(found["result"]["packages"][0]["id"], "extensions/github");
    assert_eq!(found["result"]["packages"][0]["updatedAt"], "2026-12-12");
    assert_eq!(found["result"]["packages"][0]["recommendationRank"], 3);
    assert_eq!(found["result"]["packages"][0]["hasIcon"], true);
    assert_eq!(
        initialized["result"]["capabilities"]["contracts"]["extensionsLookup"]["version"],
        1
    );
    let matched = call(
        &server,
        &mut connection,
        32,
        "extensions/lookup",
        json!({"packageIds": ["ash.github@ash", "ash.code-review@ash"]}),
    )
    .await;
    assert_eq!(matched["result"]["packages"][0]["id"], "ash.github@ash");
    assert_eq!(matched["result"]["packages"][0]["hasIcon"], true);
    let icon = call(
        &server,
        &mut connection,
        31,
        "extensions/icon",
        json!({"packageId":"extensions/github","version":"1.1.0"}),
    )
    .await;
    assert_eq!(
        icon["result"],
        json!({"mediaType":"image/svg+xml","dataBase64":"PHN2Zy8+"})
    );
    assert_eq!(
        found["result"]["packages"][0]["uiTargets"],
        json!(["agents"])
    );
    let paged = call(
        &server,
        &mut connection,
        22,
        "extensions/searchPage",
        json!({
            "sourceId": "ash", "query": "github", "packageType": "plugin", "capabilityKind": "skill",
            "languageId": "typescriptreact", "pageSize": 20, "cursor": null, "forceRefresh": true
        }),
    ).await;
    assert_eq!(paged["result"]["packages"][0]["id"], "extensions/github");
    assert_eq!(paged["result"]["packages"][0]["updatedAt"], "2026-12-12");
    assert_eq!(paged["result"]["packages"][0]["recommendationRank"], 3);
    assert_eq!(
        paged["result"]["packages"][0]["uiTargets"],
        json!(["agents"])
    );
    assert_eq!(paged["result"]["total"], 1);
    assert_eq!(paged["result"]["nextCursor"], Value::Null);
    assert_eq!(
        initialized["result"]["capabilities"]["contracts"]["extensionsPaging"]["version"],
        1
    );

    let details = call(
        &server,
        &mut connection,
        20,
        "extensions/get",
        json!({"packageId": "extensions/docs-mcp", "version": "1.2.3"}),
    )
    .await;
    assert_eq!(
        details["result"]["localizedDescriptions"]["en"],
        "Search documentation."
    );
    assert_eq!(
        details["result"]["developer"],
        serde_json::json!({"name": "Example", "verified": false})
    );
    assert_eq!(details["result"]["updatedAt"], "2026-12-12");
    assert_eq!(details["result"]["archiveSizeBytes"], 35_077);
    assert_eq!(details["result"]["downloadSizeBytes"], 45_077);
    assert_eq!(
        details["result"]["localizedOverviews"]["en"],
        "Find examples in the documentation."
    );
    assert_eq!(
        details["result"]["capabilities"][0]["mcpPreview"],
        json!({"apiUrl":"https://api.example.org","mcpUrl":null,"hosting":"local","label":{"en":"Docs"},"description":{},"tools":["search"],"connectors":{}})
    );
    assert_eq!(details["result"]["upstream"]["registry"], "officialMcp");
    assert_eq!(details["result"]["uiTargets"], json!(["ide", "agents"]));
    assert_eq!(details["result"]["upstream"]["name"], "ac.example/docs-mcp");
    assert!(details.to_string().find("targetUrl").is_none());

    let installed = call(
        &server,
        &mut connection,
        3,
        "extensions/install",
        json!({"packageId": "extensions/github", "version": "1.1.0"}),
    )
    .await;
    assert_eq!(installed["result"]["installationId"], "ins_opaque");
    assert_eq!(
        installed["result"]["firstInstalledAt"],
        1_723_456_789_000_u64
    );
    assert_eq!(installed["result"]["installedSizeBytes"], 98_765);
    assert_eq!(installed["result"]["capabilities"][0]["kind"], "skill");
    assert!(installed.to_string().find("path").is_none());

    let notifications = server.drain_notifications(&mut observer);
    assert_eq!(notifications.len(), 1);
    let changed: Value = serde_json::from_str(&notifications[0]).unwrap();
    assert_eq!(changed["method"], "extensions/changed");
    assert!(changed["params"]["instanceId"].as_str().is_some());
    assert_eq!(changed["params"]["generation"], 2);

    let installed_snapshot = call(
        &server,
        &mut observer,
        22,
        "extensions/listInstalled",
        json!({}),
    )
    .await;
    assert_eq!(
        installed_snapshot["result"]["instanceId"],
        changed["params"]["instanceId"]
    );
    assert_eq!(installed_snapshot["result"]["generation"], 2);
    assert_eq!(
        installed_snapshot["result"]["packages"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let acquired = call(
        &server,
        &mut connection,
        4,
        "extensions/acquireCapability",
        json!({"capability": {"id": "cap_opaque"}}),
    )
    .await;
    assert_eq!(acquired["result"]["lease"]["id"], "lease_opaque");

    let mut other_connection = server.connection();
    call(
        &server,
        &mut other_connection,
        5,
        "initialize",
        json!({
            "clientInfo": {"name": "other", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    let rejected = call(
        &server,
        &mut other_connection,
        6,
        "extensions/openResource",
        json!({"leaseId": "lease_opaque", "resource": {"id": "res_opaque"}}),
    )
    .await;
    assert!(rejected["error"].is_object());

    let released = call(
        &server,
        &mut connection,
        7,
        "extensions/releaseCapability",
        json!({"leaseId": "lease_opaque"}),
    )
    .await;
    assert_eq!(released["result"], json!(null));
    let notifications = server.drain_notifications(&mut observer);
    assert_eq!(notifications.len(), 1);
    let changed_after_release: Value = serde_json::from_str(&notifications[0]).unwrap();
    assert_eq!(changed_after_release["method"], "extensions/changed");
    assert_eq!(changed_after_release["params"]["generation"], 3);

    let mut disconnecting = server.connection();
    call(
        &server,
        &mut disconnecting,
        8,
        "initialize",
        json!({
            "clientInfo": {"name": "disconnecting", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    call(
        &server,
        &mut disconnecting,
        9,
        "extensions/acquireCapability",
        json!({"capability": {"id": "cap_opaque"}}),
    )
    .await;
    server.close_connection(disconnecting).await;
    let notifications = server.drain_notifications(&mut observer);
    assert_eq!(notifications.len(), 1);
    let changed_after_disconnect: Value = serde_json::from_str(&notifications[0]).unwrap();
    assert_eq!(changed_after_disconnect["method"], "extensions/changed");
    assert_eq!(changed_after_disconnect["params"]["generation"], 4);
}

struct FakeExtensionPackageManager;

impl FakeExtensionPackageManager {
    fn summary(id: &str) -> ash_core_plugins::SearchPackagesResult {
        ash_core_plugins::SearchPackagesResult {
            unavailable_sources: Vec::new(),
            packages: vec![ash_core_plugins::PackageSummary {
                localized_descriptions: None,
                has_icon: true,
                updated_at: Some("2026-12-12".to_owned()),
                recommendation_rank: Some(3),
                ui_targets: Some(vec![ash_core_plugins::ExtensionUiTarget::Agents]),
                id: id.to_owned(),
                version: "1.1.0".to_owned(),
                package_type: "plugin".to_owned(),
                display_name: "GitHub".to_owned(),
                description: "GitHub integration".to_owned(),
            }],
        }
    }
}

impl ExtensionPackageService for FakeExtensionPackageManager {
    fn lookup(
        &self,
        package_ids: &[String],
    ) -> Result<ash_core_plugins::SearchPackagesResult, ash_core_plugins::ExtensionsClientError>
    {
        assert_eq!(package_ids, ["ash.github@ash", "ash.code-review@ash"]);
        Ok(Self::summary(&package_ids[0]))
    }

    fn search_page(
        &self,
        request: ash_core_plugins::SearchPackagesPageRequest,
    ) -> Result<ash_core_plugins::SearchPackagesPageResult, ash_core_plugins::ExtensionsClientError>
    {
        let found = self.search(request.search)?;
        Ok(ash_core_plugins::SearchPackagesPageResult {
            total: found.packages.len(),
            packages: found.packages,
            next_cursor: None,
        })
    }
    fn search(
        &self,
        request: ash_core_plugins::SearchPackagesRequest,
    ) -> Result<ash_core_plugins::SearchPackagesResult, ash_core_plugins::ExtensionsClientError>
    {
        assert_eq!(request.query, "github");
        assert!(request.force_refresh);
        assert_eq!(request.package_type.as_deref(), Some("plugin"));
        assert_eq!(
            request.capability_kind,
            Some(ash_core_plugins::CapabilityKind::Skill)
        );
        assert_eq!(request.language_id.as_deref(), Some("typescriptreact"));
        assert_eq!(request.limit, Some(20));
        Ok(Self::summary("extensions/github"))
    }

    fn icon(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<ash_core_plugins::ResourceContent>, ash_core_plugins::ExtensionsClientError>
    {
        assert_eq!((id, version), ("extensions/github", "1.1.0"));
        Ok(Some(ash_core_plugins::ResourceContent {
            media_type: "image/svg+xml".into(),
            data_base64: "PHN2Zy8+".into(),
        }))
    }

    fn get(
        &self,
        _: ash_core_plugins::GetPackageRequest,
    ) -> Result<ash_core_plugins::PackageDetails, ash_core_plugins::ExtensionsClientError> {
        Ok(ash_core_plugins::PackageDetails {
            localized_descriptions: Some(std::collections::BTreeMap::from([(
                "en".into(),
                "Search documentation.".into(),
            )])),
            developer: Some(ash_core_plugins::PackageDeveloper { name: "Example".into(), verified: false }),
            updated_at: Some("2026-12-12".into()),
            archive_size_bytes: Some(35_077),
            download_size_bytes: Some(45_077),
            localized_overviews: Some(std::collections::BTreeMap::from([(
                "en".into(),
                "Find examples in the documentation.".into(),
            )])),
            ui_targets: Some(vec![ash_core_plugins::ExtensionUiTarget::Ide, ash_core_plugins::ExtensionUiTarget::Agents]),
            package: ash_core_plugins::PackageRef {
                id: "extensions/docs-mcp".to_owned(),
                version: "1.2.3".to_owned(),
                digest: format!("sha256:{}", "b".repeat(64)),
            },
            package_type: "mcp".to_owned(),
            display_name: "Docs MCP".to_owned(),
            description: "Search documentation".to_owned(),
            license: "MIT".to_owned(),
            source: ash_core_plugins::PackageSource::ThirdParty,
            upstream: Some(ash_core_plugins::UpstreamReference {
                registry: ash_core_plugins::UpstreamRegistry::OfficialMcp,
                name: "ac.example/docs-mcp".to_owned(),
                version: "1.2.3".to_owned(),
                record_url: "https://registry.modelcontextprotocol.io/v0.1/servers/ac.example%2Fdocs-mcp/versions/1.2.3".to_owned(),
                repository_url: Some("https://github.com/example/docs-mcp".to_owned()),
            }),
            capabilities: vec![ash_core_plugins::AvailableCapability {
                kind: ash_core_plugins::CapabilityKind::Mcp,
                id: "docs".into(),
                contract_version: "1".into(),
                permissions: Vec::new(),
                authentication_provider: None,
                mcp_preview: Some(ash_core_plugins::McpPreview {
                    api_url: Some("https://api.example.org".into()),
                    hosting: Some("local".into()),
                    label: std::collections::BTreeMap::from([("en".into(), "Docs".into())]),
                    tools: vec!["search".into()],
                    ..Default::default()
                }),
            }],
        })
    }

    fn download(
        &self,
        _: ash_core_plugins::DownloadPackageRequest,
    ) -> Result<ash_core_plugins::ArtifactHandle, ash_core_plugins::ExtensionsClientError> {
        unimplemented!()
    }

    fn install(
        &self,
        _: ash_core_plugins::InstallPackageRequest,
    ) -> Result<ash_core_plugins::InstalledPackage, ash_core_plugins::ExtensionsClientError> {
        Ok(ash_core_plugins::InstalledPackage {
            first_installed_at: Some(1_723_456_789_000),
            installed_size_bytes: Some(98_765),
            summary: None,
            installation_id: "ins_opaque".to_owned(),
            package: ash_core_plugins::PackageRef {
                id: "extensions/github".to_owned(),
                version: "1.1.0".to_owned(),
                digest: format!("sha256:{}", "a".repeat(64)),
            },
            state: ash_core_plugins::InstallationState::Installed,
            capabilities: vec![ash_core_plugins::CapabilityDescriptor {
                reference: ash_core_plugins::CapabilityRef {
                    id: "cap_opaque".to_owned(),
                },
                kind: ash_core_plugins::CapabilityKind::Skill,
                id: "github".to_owned(),
                contract_version: "1".to_owned(),
                permissions: Vec::new(),
                authentication_provider: None,
            }],
        })
    }

    fn update(
        &self,
        _: ash_core_plugins::UpdatePackageRequest,
    ) -> Result<ash_core_plugins::InstalledPackage, ash_core_plugins::ExtensionsClientError> {
        unimplemented!()
    }

    fn uninstall(
        &self,
        _: ash_core_plugins::UninstallPackageRequest,
    ) -> Result<(), ash_core_plugins::ExtensionsClientError> {
        unimplemented!()
    }

    fn list_installed(
        &self,
        _: ash_core_plugins::ListInstalledRequest,
    ) -> Result<Vec<ash_core_plugins::InstalledPackage>, ash_core_plugins::ExtensionsClientError>
    {
        Ok(vec![ash_core_plugins::InstalledPackage {
            first_installed_at: Some(1_723_456_789_000),
            installed_size_bytes: Some(98_765),
            summary: None,
            installation_id: "ins_opaque".to_owned(),
            package: ash_core_plugins::PackageRef {
                id: "extensions/github".to_owned(),
                version: "1.1.0".to_owned(),
                digest: format!("sha256:{}", "a".repeat(64)),
            },
            state: ash_core_plugins::InstallationState::Installed,
            capabilities: Vec::new(),
        }])
    }

    fn acquire_capability(
        &self,
        _: ash_core_plugins::AcquireCapabilityRequest,
    ) -> Result<ash_core_plugins::AcquiredCapability, ash_core_plugins::ExtensionsClientError> {
        Ok(ash_core_plugins::AcquiredCapability {
            lease: ash_core_plugins::CapabilityLease {
                id: "lease_opaque".to_owned(),
                capability: ash_core_plugins::CapabilityRef {
                    id: "cap_opaque".to_owned(),
                },
                installation_id: "ins_opaque".to_owned(),
            },
            spec: ash_core_plugins::ActivationSpec::Skill(ash_core_plugins::SkillActivationSpec {
                contract_version: "1".to_owned(),
                resource: ash_core_plugins::ResourceRef {
                    id: "res_opaque".to_owned(),
                },
            }),
        })
    }

    fn release_capability(
        &self,
        _: ash_core_plugins::ReleaseCapabilityRequest,
    ) -> Result<ash_core_plugins::ReleaseCapabilityOutcome, ash_core_plugins::ExtensionsClientError>
    {
        Ok(ash_core_plugins::ReleaseCapabilityOutcome {
            installation_changed: true,
        })
    }

    fn open_resource(
        &self,
        _: ash_core_plugins::OpenResourceRequest,
    ) -> Result<ash_core_plugins::ResourceContent, ash_core_plugins::ExtensionsClientError> {
        unimplemented!()
    }
}

async fn call(
    server: &AppServer,
    connection: &mut ConnectionState,
    id: u64,
    method: &str,
    params: Value,
) -> Value {
    let request = json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    serde_json::from_str(&server.handle_json(connection, &request.to_string()).await).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn extension_packages_source_mutations_share_authenticated_client_authority_and_persist_revisions()
 {
    let root = tempfile::tempdir().unwrap();
    let manager = Arc::new(
        ash_core_plugins::ExtensionPackageManager::open(
            root.path(),
            ash_core_plugins::ExtensionSources::new([]).unwrap(),
        )
        .unwrap(),
    );
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = AppServer::new(
        threads,
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_plugins_manager(Arc::clone(&manager));
    let mut ordinary = server.connection();
    let mut owner = server.product_host_connection();
    let mut browser = server.browser_connection();
    for connection in [&mut ordinary, &mut owner, &mut browser] {
        call(
            &server,
            connection,
            1,
            "initialize",
            json!({
                "clientInfo": {"name": "extensions-test", "version": "1"}, "capabilities": {}
            }),
        )
        .await;
    }
    let request = json!({
        "sourceId": "vendor",
        "metadataBaseUrl": "https://vendor.example/metadata/",
        "targetsBaseUrl": "https://vendor.example/targets/",
        "trustedRootJson": include_str!("../../../../resources/product-services/extensions-root.json"),
        "expectedRevision": 0
    });
    let denied = call(
        &server,
        &mut ordinary,
        2,
        "extensions/sources/add",
        request.clone(),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    assert_eq!(manager.sources().unwrap().revision, 0);
    let added = call(&server, &mut browser, 3, "extensions/sources/add", request).await;
    assert_eq!(added["result"]["revision"], 1);
    assert_eq!(
        added["result"]["sources"],
        json!([{
            "id": "vendor", "kind": "ash", "enabled": true, "productOwned": false
        }])
    );
    let stale = call(
        &server,
        &mut browser,
        4,
        "extensions/sources/setEnabled",
        json!({
            "sourceId": "vendor", "enabled": false, "expectedRevision": 0
        }),
    )
    .await;
    assert!(stale.get("error").is_some());
    let paused = call(
        &server,
        &mut owner,
        5,
        "extensions/sources/setEnabled",
        json!({
            "sourceId": "vendor", "enabled": false, "expectedRevision": 1
        }),
    )
    .await;
    assert_eq!(paused["result"]["revision"], 2);
    assert_eq!(paused["result"]["sources"][0]["enabled"], false);
    let denied = call(
        &server,
        &mut ordinary,
        5,
        "extensions/sources/setEnabled",
        json!({
            "sourceId": "vendor", "enabled": true, "expectedRevision": 2
        }),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    let listed = call(
        &server,
        &mut ordinary,
        6,
        "extensions/sources/list",
        json!({}),
    )
    .await;
    assert_eq!(listed["result"], paused["result"]);
    let policy = call(
        &server,
        &mut owner,
        20,
        "extensions/updates/read",
        json!({}),
    )
    .await;
    assert_eq!(policy["result"]["canManage"], true);
    assert_eq!(
        policy["result"]["policy"],
        json!({"autoCheckUpdates":true,"autoUpdate":false})
    );
    let denied = call(
        &server,
        &mut ordinary,
        21,
        "extensions/updates/setPolicy",
        json!({"policy":{"autoCheckUpdates":false,"autoUpdate":false},"expectedRevision":0}),
    )
    .await;
    assert!(denied.get("error").is_some());
    let configured = call(
        &server,
        &mut owner,
        22,
        "extensions/updates/setPolicy",
        json!({"policy":{"autoCheckUpdates":false,"autoUpdate":false},"expectedRevision":0}),
    )
    .await;
    assert_eq!(configured["result"]["revision"], 1);
    let conflict = call(
        &server,
        &mut owner,
        23,
        "extensions/updates/setPolicy",
        json!({"policy":{"autoCheckUpdates":true,"autoUpdate":false},"expectedRevision":0}),
    )
    .await;
    assert!(conflict.get("error").is_some());
    let checked = call(
        &server,
        &mut owner,
        24,
        "extensions/updates/check",
        json!({}),
    )
    .await;
    assert!(checked["result"]["lastCheckedAt"].as_u64().is_some());
    assert_eq!(
        checked["result"]["policy"]["autoCheckUpdates"], false,
        "manual checks do not change persisted policy"
    );
    drop(server);
    drop(manager);
    let reopened = ash_core_plugins::ExtensionPackageManager::open(
        root.path(),
        ash_core_plugins::ExtensionSources::new([]).unwrap(),
    )
    .unwrap();
    assert_eq!(reopened.sources().unwrap().revision, 2);
    assert!(!reopened.sources().unwrap().sources[0].enabled);
    assert!(!reopened.updates().unwrap().policy.auto_check_updates);
    assert_eq!(reopened.updates().unwrap().revision, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn built_in_provider_policy_checks_authority_revision_and_change_notifications() {
    use ash_core_plugins::EditorExtensionPolicy;
    use ash_external_ext::BuiltInExtensionRuntime;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    struct Runtime {
        policy: Arc<EditorExtensionPolicy>,
        running: AtomicBool,
    }
    #[async_trait::async_trait]
    impl BuiltInExtensionRuntime for Runtime {
        fn id(&self) -> &str {
            "ash.github-authentication"
        }
        fn is_running(&self) -> bool {
            self.running.load(Ordering::Acquire)
        }
        async fn reconcile_enablement(&self) -> Result<(), ash_external_ext::ExtensionHostError> {
            self.running.store(
                self.policy.is_extension_enabled(self.id()),
                Ordering::Release,
            );
            Ok(())
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let path = profile.path().join("editor-policy.json");
    let policy = Arc::new(EditorExtensionPolicy::open(path.clone()).unwrap());
    let runtime = Arc::new(Runtime {
        policy: policy.clone(),
        running: AtomicBool::new(true),
    });
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_editor_extension_policy(policy.clone())
    .with_built_in_extension_runtime(runtime);
    let mut owner = server.product_host_connection();
    let mut remote = server.open_connection(super::ConnectionAuthority::RemoteHost);
    let mut ordinary = server.connection();
    let mut browser = server.browser_connection();
    for connection in [&mut owner, &mut remote, &mut ordinary, &mut browser] {
        call(
            &server,
            connection,
            1,
            "initialize",
            json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}}),
        )
        .await;
    }
    let inspected = call(
        &server,
        &mut browser,
        2,
        "extensions/builtInProviders",
        json!({}),
    )
    .await;
    assert_eq!(
        inspected["result"],
        json!({
            "revision": 1,
            "canChangeEnablement": false,
            "providers": [{"id":"ash.github-authentication", "enabled":true, "running":true}]
        })
    );
    let denied = call(
        &server,
        &mut ordinary,
        2,
        "extensions/builtInProviders",
        json!({}),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    for connection in [&mut owner, &mut remote] {
        let inspected = call(
            &server,
            connection,
            2,
            "extensions/builtInProviders",
            json!({}),
        )
        .await;
        assert_eq!(inspected["result"]["canChangeEnablement"], true);
        assert_eq!(inspected["result"]["revision"], 1);
    }
    let request = json!({"id":"ash.github-authentication", "enabled":false, "expectedRevision":1});
    for connection in [&mut ordinary, &mut browser] {
        let denied = call(
            &server,
            connection,
            3,
            "extensions/setBuiltInProviderEnablement",
            request.clone(),
        )
        .await;
        assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    }
    assert_eq!(policy.generation(), 1);
    let generation = server.updates.extension_packages_generation();
    let result = call(
        &server,
        &mut owner,
        3,
        "extensions/setBuiltInProviderEnablement",
        request.clone(),
    )
    .await;
    assert_eq!(
        result["result"]["providers"][0],
        json!({"id":"ash.github-authentication","enabled":false,"running":false})
    );
    assert_eq!(result["result"]["revision"], 2);
    assert_eq!(result["result"]["canChangeEnablement"], true);
    let refreshed = call(
        &server,
        &mut browser,
        4,
        "extensions/builtInProviders",
        json!({}),
    )
    .await;
    assert_eq!(
        refreshed["result"],
        json!({
            "revision": 2,
            "canChangeEnablement": false,
            "providers": [{"id":"ash.github-authentication", "enabled":false, "running":false}]
        })
    );
    assert!(server.updates.extension_packages_generation() > generation);
    assert!(
        !EditorExtensionPolicy::open(path)
            .unwrap()
            .is_extension_enabled("ash.github-authentication")
    );
    assert!(
        call(
            &server,
            &mut owner,
            4,
            "extensions/setBuiltInProviderEnablement",
            request
        )
        .await
        .get("error")
        .is_some()
    );
    assert!(
        call(
            &server,
            &mut owner,
            5,
            "extensions/setBuiltInProviderEnablement",
            json!({"id":"ash.unknown","enabled":true,"expectedRevision":2})
        )
        .await
        .get("error")
        .is_some()
    );
    assert_eq!(policy.generation(), 2);
    let enabled = call(
        &server,
        &mut owner,
        6,
        "extensions/setBuiltInProviderEnablement",
        json!({"id":"ash.github-authentication","enabled":true,"expectedRevision":2}),
    )
    .await;
    assert_eq!(enabled["result"]["providers"][0]["enabled"], true);
}
