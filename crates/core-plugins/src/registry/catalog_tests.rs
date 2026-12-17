use semver::Version;

use super::CatalogManifest;
use super::language_ids_for;
use super::validate_manifest;

#[test]
fn signed_cli_projection_only_promotes_named_plugin_commands() {
    let value = serde_json::json!({
        "schemaVersion":2,"packageType":"plugin","source":"thirdParty","id":"ash/tool",
        "version":"1.0.0","displayName":"Tool","description":"A CLI",
        "capabilities":[{"kind":"executable","id":"cmd","path":"cli/main.cjs","runtime":"node"},
                         {"kind":"skill","id":"demo","path":"skills/demo"}]
    });
    let mut manifest: CatalogManifest = serde_json::from_value(value).unwrap();
    validate_manifest(&manifest).unwrap();
    for invalid in [
        serde_json::json!(["missing"]),
        serde_json::json!(["demo"]),
        serde_json::json!(["cmd", "cmd"]),
    ] {
        assert!(super::apply_cli_metadata(&mut manifest.clone(), &invalid).is_err());
    }
    super::apply_cli_metadata(&mut manifest, &serde_json::json!(["cmd"])).unwrap();
    validate_manifest(&manifest).unwrap();
    assert_eq!(
        manifest.available_capabilities()[0].permissions,
        ["process"]
    );
    assert_eq!(
        manifest.install_capabilities()[0].kind,
        crate::CapabilityKind::Cli
    );
    assert_eq!(
        manifest.install_capabilities()[1].kind,
        crate::CapabilityKind::Skill
    );
    for path in ["server/main", "cli/../main", "cli/", "cli/C:/main"] {
        let mut invalid = manifest.clone();
        invalid.capabilities[0].path = path.into();
        assert!(validate_manifest(&invalid).is_err());
    }
    manifest.capabilities[0].runtime = None;
    assert!(validate_manifest(&manifest).is_err());
}

#[test]
fn only_v2_can_omit_the_catalog_license_label() {
    let mut value = serde_json::json!({
        "schemaVersion": 2, "packageType": "skill", "source": "official",
        "id": "ash/review", "version": "1.0.0", "displayName": "Review",
        "description": "Review changes.",
        "capabilities": [{ "kind": "skill", "id": "review", "path": "skills/review" }]
    });
    let manifest: CatalogManifest = serde_json::from_value(value.clone()).unwrap();
    validate_manifest(&manifest).unwrap();
    assert!(manifest.license.is_none());

    value["schemaVersion"] = serde_json::json!(1);
    let manifest: CatalogManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(validate_manifest(&manifest).is_err());
    for version in [1, 2] {
        value["schemaVersion"] = serde_json::json!(version);
        value["license"] = serde_json::json!("MIT");
        let manifest: CatalogManifest = serde_json::from_value(value.clone()).unwrap();
        validate_manifest(&manifest).unwrap();
        assert_eq!(manifest.license.as_deref(), Some("MIT"));
        value["license"] = serde_json::Value::Null;
        assert!(serde_json::from_value::<CatalogManifest>(value.clone()).is_err());
        for label in ["".to_owned(), " ".to_owned(), "x".repeat(4097)] {
            value["license"] = serde_json::Value::String(label);
            let manifest: CatalogManifest = serde_json::from_value(value.clone()).unwrap();
            assert!(validate_manifest(&manifest).is_err());
        }
    }
}

#[test]
fn ui_targets_are_explicit_manifest_metadata_with_legacy_absence_preserved() {
    let legacy = serde_json::json!({
        "schemaVersion": 2, "packageType": "skill", "source": "official",
        "id": "ash/review", "version": "1.0.0", "displayName": "Review",
        "description": "Review changes.", "license": "MIT",
        "capabilities": [{ "kind": "skill", "id": "review", "path": "skills/review" }]
    });
    let manifest: CatalogManifest = serde_json::from_value(legacy.clone()).unwrap();
    validate_manifest(&manifest).unwrap();
    assert_eq!(manifest.ui_targets, None);
    for targets in [
        serde_json::json!(["ide"]),
        serde_json::json!(["agents"]),
        serde_json::json!(["ide", "agents"]),
    ] {
        let mut value = legacy.clone();
        value["uiTargets"] = targets.clone();
        let manifest: CatalogManifest = serde_json::from_value(value).unwrap();
        validate_manifest(&manifest).unwrap();
        assert_eq!(serde_json::to_value(manifest.ui_targets).unwrap(), targets);
    }
    for targets in [
        serde_json::json!([]),
        serde_json::json!(["ide", "ide"]),
        serde_json::json!(["agents", "ide", "agents"]),
        serde_json::json!(["web"]),
        serde_json::json!("ide"),
    ] {
        let mut value = legacy.clone();
        value["uiTargets"] = targets;
        let rejected = serde_json::from_value::<CatalogManifest>(value)
            .map(|manifest| validate_manifest(&manifest).is_err())
            .unwrap_or(true);
        assert!(rejected);
    }
}

#[test]
fn editor_family_maps_only_its_editor_asset_to_the_existing_editor_extension_capability() {
    let value = serde_json::json!({
        "schemaVersion": 2, "packageType": "editor", "source": "official",
        "id": "ash/academy", "version": "1.0.0", "displayName": "Academy",
        "description": "A document editor.", "license": "MIT",
        "capabilities": [
            { "kind": "asset", "id": "editor-resources", "path": "editor" },
            { "kind": "executable", "id": "academy-runtime", "path": "bin/academy", "runtime": "direct" }
        ]
    });
    let manifest: CatalogManifest = serde_json::from_value(value.clone()).unwrap();
    validate_manifest(&manifest).unwrap();
    assert_eq!(manifest.package_type.as_str(), "editor");
    assert!(manifest.matches_filters(&crate::SearchPackagesRequest {
        package_type: Some("editor".into()),
        capability_kind: Some(crate::CapabilityKind::EditorExtension),
        ..Default::default()
    }));
    assert_eq!(
        manifest.capabilities[0].public_kind(manifest.package_type),
        crate::CapabilityKind::EditorExtension
    );
    assert_eq!(
        manifest.capabilities[1].public_kind(manifest.package_type),
        crate::CapabilityKind::Executable
    );
    for (pointer, replacement) in [
        ("/schemaVersion", serde_json::json!(1)),
        (
            "/capabilities/0/path",
            serde_json::json!("arbitrary-assets"),
        ),
        ("/capabilities/0/kind", serde_json::json!("connector")),
        ("/capabilities/1/runtime", serde_json::Value::Null),
    ] {
        let mut invalid = value.clone();
        *invalid.pointer_mut(pointer).unwrap() = replacement;
        let invalid: CatalogManifest = serde_json::from_value(invalid).unwrap();
        assert!(validate_manifest(&invalid).is_err());
    }
}

#[test]
fn accepts_ash_french_localization_example() {
    let manifest: CatalogManifest = serde_json::from_str(include_str!(
        "../../../../localization/examples/fr/manifest.json"
    ))
    .unwrap();
    validate_manifest(&manifest).unwrap();
    assert_eq!(manifest.localizations[0].locale, "fr");
    assert_eq!(manifest.capabilities[0].path, "localization");
    assert_eq!(
        manifest.capabilities[0].public_kind(manifest.package_type),
        crate::CapabilityKind::Localization
    );
}

#[test]
fn accepts_signed_official_mcp_registry_provenance() {
    let manifest: CatalogManifest = serde_json::from_str(
        r#"{
          "schemaVersion": 2,
          "packageType": "mcp",
          "source": "thirdParty",
          "id": "extensions/docs-mcp",
          "version": "1.2.3",
          "displayName": "Docs MCP",
          "description": "Search documentation.",
          "license": "MIT",
          "upstream": {
            "registry": "officialMcp",
            "name": "ac.example/docs-mcp",
            "version": "1.2.3",
            "recordUrl": "https://registry.modelcontextprotocol.io/v0.1/servers/ac.example%2Fdocs-mcp/versions/1.2.3",
            "repositoryUrl": "https://github.com/example/docs-mcp"
          },
          "capabilities": [{"kind": "mcp", "id": "docs-mcp", "path": "mcp/package.json"}]
        }"#,
    )
    .unwrap();

    validate_manifest(&manifest).unwrap();
    assert_eq!(manifest.upstream.unwrap().version, Version::new(1, 2, 3));
}

#[test]
fn rejects_registry_provenance_on_non_mcp_packages() {
    let manifest: CatalogManifest = serde_json::from_str(
        r#"{
          "schemaVersion": 2,
          "packageType": "skill",
          "source": "thirdParty",
          "id": "extensions/docs-skill",
          "version": "1.2.3",
          "displayName": "Docs Skill",
          "description": "Search documentation.",
          "license": "MIT",
          "upstream": {
            "registry": "officialMcp",
            "name": "ac.example/docs-mcp",
            "version": "1.2.3",
            "recordUrl": "https://registry.modelcontextprotocol.io/v0.1/servers/ac.example%2Fdocs-mcp/versions/1.2.3"
          },
          "capabilities": [{"kind": "skill", "id": "docs", "path": "skill"}]
        }"#,
    )
    .unwrap();

    assert!(validate_manifest(&manifest).is_err());
}

#[test]
fn schema_two_language_routes_bind_exact_executable_capabilities() {
    let manifest: CatalogManifest = serde_json::from_str(
        r#"{
          "schemaVersion": 2,
          "packageType": "language",
          "source": "official",
          "id": "extensions/demo-language",
          "version": "1.0.0",
          "displayName": "Demo Language",
          "description": "Demo language support.",
          "license": "MIT",
          "languages": [{
            "id": "demo",
            "displayName": "Demo",
            "aliases": ["demo"],
            "fileExtensions": [".demo"],
            "languageServer": "demo-server"
          }],
          "capabilities": [
            {"kind": "asset", "id": "language-assets", "path": "language"},
            {"kind": "executable", "id": "demo-server", "path": "server/demo.js", "runtime": "node"}
          ]
        }"#,
    )
    .unwrap();

    validate_manifest(&manifest).unwrap();
    let executable = manifest
        .capabilities
        .iter()
        .find(|capability| capability.id == "demo-server")
        .unwrap();
    assert_eq!(language_ids_for(&manifest, executable), vec!["demo"]);
}

#[test]
fn schema_two_language_rejects_an_unknown_server_route() {
    let manifest: CatalogManifest = serde_json::from_str(
        r#"{
          "schemaVersion": 2,
          "packageType": "language",
          "source": "official",
          "id": "extensions/demo-language",
          "version": "1.0.0",
          "displayName": "Demo Language",
          "description": "Demo language support.",
          "license": "MIT",
          "languages": [{"id": "demo", "displayName": "Demo", "languageServer": "missing"}],
          "capabilities": [{"kind": "asset", "id": "language-assets", "path": "language"}]
        }"#,
    )
    .unwrap();

    assert!(validate_manifest(&manifest).is_err());
}

#[test]
fn language_search_matches_signed_routes_aliases_extensions_and_server_ids() {
    let manifest: CatalogManifest = serde_json::from_value(serde_json::json!({
        "schemaVersion": 2,
        "packageType": "language",
        "source": "official",
        "id": "example/web",
        "version": "1.0.0",
        "displayName": "Web language support",
        "description": "Editor resources and a bundled server.",
        "license": "MIT",
        "languages": [
            {
                "id": "typescriptreact",
                "displayName": "TypeScript JSX",
                "aliases": ["TypeScript React", "tsx"],
                "fileExtensions": [".tsx"],
                "languageServer": "typescript-language-server"
            },
            {
                "id": "javascript",
                "displayName": "JavaScript",
                "aliases": ["js"],
                "fileExtensions": [".mjs", ".cjs"],
                "languageServer": "typescript-language-server"
            },
            { "id": "jsx-tags", "displayName": "JSX Tags" }
        ],
        "capabilities": [
            { "kind": "asset", "id": "language-assets", "path": "language" },
            {
                "kind": "executable",
                "id": "typescript-language-server",
                "path": "server/entry.js",
                "runtime": "node"
            }
        ]
    }))
    .unwrap();
    validate_manifest(&manifest).unwrap();

    for query in [
        "typescriptreact",
        "typescript jsx",
        "typescript react",
        "tsx",
        ".tsx",
        ".mjs",
        "javascript",
        "typescript-language-server",
        "jsx-tags",
    ] {
        assert!(manifest.matches(query), "language query: {query}");
    }
    for query in ["python", "pyright", ".py", "server/entry.js", "node"] {
        assert!(!manifest.matches(query), "unrelated query: {query}");
    }

    let executable = manifest
        .capabilities
        .iter()
        .find(|capability| capability.id == "typescript-language-server")
        .unwrap();
    assert_eq!(
        language_ids_for(&manifest, executable),
        ["typescriptreact", "javascript"],
        "discovering static resources must not add a server route for them"
    );
    for (language_id, expected) in [
        ("typescriptreact", true),
        ("javascript", true),
        ("jsx-tags", false),
        ("typescript", false),
    ] {
        assert_eq!(
            manifest.matches_filters(&crate::SearchPackagesRequest {
                language_id: Some(language_id.into()),
                capability_kind: Some(crate::CapabilityKind::Executable),
                ..Default::default()
            }),
            expected,
            "server route for {language_id}"
        );
    }
}

#[test]
fn package_search_preserves_package_metadata_and_matches_bundled_capabilities() {
    let manifest: CatalogManifest = serde_json::from_value(serde_json::json!({
        "schemaVersion": 2,
        "packageType": "plugin",
        "source": "thirdParty",
        "id": "example/developer-tools",
        "version": "1.0.0",
        "displayName": "Developer Kit",
        "description": "Review changes and maintain repositories.",
        "license": "MIT",
        "capabilities": [
            { "kind": "skill", "id": "code-review", "path": "skills/review" },
            { "kind": "mcp", "id": "repository-tools", "path": "mcp/package.json" }
        ]
    }))
    .unwrap();
    validate_manifest(&manifest).unwrap();

    for query in [
        "",
        "example/developer-tools",
        "developer kit",
        "maintain repositories",
        "code-review",
        "repository-tools",
    ] {
        assert!(manifest.matches(query), "package query: {query}");
    }
    assert!(!manifest.matches("typescriptreact"));
    assert!(manifest.matches_filters(&crate::SearchPackagesRequest {
        capability_kind: Some(crate::CapabilityKind::Skill),
        ..Default::default()
    }));
    assert!(!manifest.matches_filters(&crate::SearchPackagesRequest {
        package_type: Some("skill".into()),
        capability_kind: Some(crate::CapabilityKind::Skill),
        ..Default::default()
    }));
    assert!(!manifest.matches_filters(&crate::SearchPackagesRequest {
        capability_kind: Some(crate::CapabilityKind::Language),
        ..Default::default()
    }));
}

#[test]
fn plugin_asset_roots_determine_search_and_installation_kinds() {
    use crate::CapabilityKind;
    let mut manifest: CatalogManifest = serde_json::from_value(serde_json::json!({
        "schemaVersion":2,"packageType":"plugin","source":"official","id":"ash/mixed",
        "version":"1.0.0","displayName":"Mixed","description":"Editor resources",
        "languages":[{"id":"demo","displayName":"Demo"}],
        "localizations":[{"locale":"fr","languageName":"French","localizedLanguageName":"Français"}],
        "capabilities":[{"kind":"asset","id":"palette","path":"theme"},
                        {"kind":"asset","id":"grammar","path":"language"},
                        {"kind":"asset","id":"keys","path":"editor"},
                        {"kind":"asset","id":"fr","path":"localization"}]
    })).unwrap();
    validate_manifest(&manifest).unwrap();
    let installed = manifest.install_capabilities();
    for (index, kind) in [
        CapabilityKind::Theme,
        CapabilityKind::Language,
        CapabilityKind::EditorExtension,
        CapabilityKind::Localization,
    ]
    .into_iter()
    .enumerate()
    {
        assert!(manifest.matches_filters(&crate::SearchPackagesRequest {
            capability_kind: Some(kind),
            ..Default::default()
        }));
        assert_eq!(installed[index].kind, kind);
    }
    manifest.capabilities.pop();
    assert!(validate_manifest(&manifest).is_err());
    manifest.localizations.clear();
    manifest.languages.clear();
    assert!(validate_manifest(&manifest).is_err());
}

#[test]
fn signed_mcp_previews_only_decorate_declared_servers() {
    let mut manifest: CatalogManifest = serde_json::from_value(serde_json::json!({
        "schemaVersion": 2, "packageType": "plugin", "source": "official",
        "id": "ash/demo", "version": "1.0.0", "displayName": "Demo", "description": "Demo plugin",
        "capabilities": [
            {"kind":"connector", "id":"account", "path":"connectors/account.json"},
            {"kind":"mcp", "id":"live", "path":"mcp.json"},
            {"kind":"mcp", "id":"local", "path":"mcp.json"}
        ]
    }))
    .unwrap();
    validate_manifest(&manifest).unwrap();
    for invalid in [
        serde_json::json!({"tools":["search","search"]}),
        serde_json::json!({"tools":["https://private"]}),
        serde_json::json!({"connectors":{"missing":"Account"}}),
        serde_json::json!({"label":{"en":"bad\ntext"}}),
    ] {
        super::apply_mcp_previews(&mut manifest, &serde_json::json!({"live":invalid}));
        assert!(manifest.available_capabilities()[1].mcp_preview.is_none());
    }
    super::apply_mcp_previews(
        &mut manifest,
        &serde_json::json!({
            "live":{"tools":["sync"],"connectors":{"account":"Account"},"hosting":"live_hosted","mcp_url":"https://service.example/mcp"},
            "local":{"label":{"en":"Search"},"tools":["search"],"hosting":"local","mcp_url":null,"api_url":"https://api.example.org"},
            "missing":{"tools":["extra"]}, "account":{"tools":["other"]}
        }),
    );
    for url in [
        "http://service.example",
        "https://user:pass@example.org",
        "https://example.org/mcp?key=private",
    ] {
        let mut invalid = manifest.clone();
        super::apply_mcp_previews(
            &mut invalid,
            &serde_json::json!({"live":{"hosting":"live_hosted","mcp_url":url,"api_url":url}}),
        );
        let capabilities = invalid.available_capabilities();
        let preview = capabilities[1].mcp_preview.as_ref().unwrap();
        assert!(preview.mcp_url.is_none());
        assert!(preview.api_url.is_none());
        super::apply_mcp_permissions(
            &mut invalid,
            &serde_json::json!({
                "live":[{"type":"network","hosts":["service.example"]}]
            }),
        )
        .unwrap();
        assert_eq!(
            invalid.available_capabilities()[1].permissions,
            ["service.example"]
        );
    }
    let capabilities = manifest.available_capabilities();
    assert_eq!(capabilities.len(), 3);
    assert_eq!(capabilities[1].permissions, ["service.example"]);
    assert_eq!(capabilities[2].permissions, ["process"]);
    for invalid in [
        serde_json::json!({"bad":[{"type":"process","executable":"server/run"}]}),
        serde_json::json!({"local":[{"type":"process","executable":"../run"}]}),
        serde_json::json!({"local":[{"type":"process","executable":"server/run"},{"type":"network","hosts":["*"]}]}),
    ] {
        assert!(super::apply_mcp_permissions(&mut manifest.clone(), &invalid).is_err());
    }
    super::apply_mcp_permissions(
        &mut manifest,
        &serde_json::json!({"local":[
            {"type":"process","executable":"server/run"},
            {"type":"network","hosts":["other.example"]},
            {"type":"directory","access":"read"}
        ]}),
    )
    .unwrap();
    assert_eq!(
        manifest.available_capabilities()[2].permissions,
        ["directory:read", "other.example", "process:server/run"]
    );
    let remote = capabilities[1].mcp_preview.as_ref().unwrap();
    assert_eq!(
        remote.mcp_url.as_deref(),
        Some("https://service.example/mcp")
    );
    let local = capabilities[2].mcp_preview.as_ref().unwrap();
    assert_eq!(local.hosting.as_deref(), Some("local"));
    assert!(local.mcp_url.is_none());
    assert_eq!(local.api_url.as_deref(), Some("https://api.example.org"));
    assert!(capabilities[0].mcp_preview.is_none());
    assert_eq!(
        capabilities[1].mcp_preview.as_ref().unwrap().connectors["account"],
        "Account"
    );
    assert_eq!(
        capabilities[2].mcp_preview.as_ref().unwrap().tools,
        ["search"]
    );
    assert_eq!(manifest.install_capabilities().len(), 3);
}
