use super::*;
use crate::PluginManifest;
use serde::Deserialize;
use serde_json::{Value, json};

#[test]
fn local_manifest_ui_targets_are_optional_and_reject_ambiguous_values() {
    let legacy: PluginManifest = serde_json::from_value(valid_manifest()).unwrap();
    assert_eq!(legacy.ui_targets, None);
    for targets in [json!(["ide"]), json!(["agents"]), json!(["ide", "agents"])] {
        let mut value = valid_manifest();
        value["uiTargets"] = targets.clone();
        let manifest: PluginManifest = serde_json::from_value(value).unwrap();
        assert_eq!(
            serde_json::to_value(manifest).unwrap()["uiTargets"],
            targets
        );
    }
    for targets in [
        json!([]),
        json!(["ide", "ide"]),
        json!(["agents", "ide", "agents"]),
        json!(["unknown"]),
        json!("ide"),
    ] {
        let mut value = valid_manifest();
        value["uiTargets"] = targets;
        assert!(serde_json::from_value::<PluginManifest>(value).is_err());
    }
}

fn valid_manifest() -> Value {
    json!({
        "schemaVersion": 1,
        "id": "acme/code-review",
        "version": "1.2.3",
        "displayName": "Acme Code Review",
        "description": "Review workflows.",
        "license": "Apache-2.0",
        "compatibility": {
            "ash": ">=0.1.0"
        },
        "contributions": {
            "skills": [
                { "id": "code-review", "path": "skills/code-review" }
            ],
            "mcpServers": [
                { "id": "review", "definition": "mcp/review-server.json" }
            ],
            "connectors": [
                {
                    "id": "review-account",
                    "displayName": "Acme Review",
                    "description": "Connect an Acme Review account.",
                    "mcpServer": "review"
                }
            ],
            "assets": [
                { "id": "icon", "path": "assets/icon.png" }
            ],
            "editorExtensions": [
                {
                    "id": "review-runtime",
                    "entrypoint": "bin/review-server",
                    "runtime": "hostRpc",
                    "runtimeApiVersion": 1,
                    "activationEvents": [
                        { "type": "startup" },
                        { "type": "onCommand", "id": "acme.review.run" },
                        { "type": "onLanguage", "id": "rust" },
                        { "type": "onDemand", "capability": "debugAdapter" },
                        { "type": "onDebugType", "debugType": "acme-review" },
                        { "type": "onTaskType", "taskType": "acme-review" },
                        { "type": "onTestProfile", "profileId": "acme-review" }
                    ],
                    "capabilities": [
                        "command",
                        "languageProvider",
                        "debugAdapter",
                        "taskProvider",
                        "testProfileProvider",
                        "dataChannel",
                        "linkPresentationProvider",
                        "externalUriOpener"
                    ]
                }
            ],
            "declarativeExtensions": [
                {
                    "id": "review-theme",
                    "path": "extensions/review-theme"
                }
            ]
        },
        "permissions": [
            { "type": "process", "executable": "bin/review-server" },
            { "type": "directory", "access": "read" },
            { "type": "network", "hosts": ["api.example.com"] }
        ],
        "credentialSlots": [
            {
                "name": "api-token",
                "kind": "secretText",
                "requiredFor": [
                    "mcp:review",
                    "connector:review-account",
                    "editorExtension:review-runtime"
                ]
            }
        ],
        "metadata": {
            "acme/category": "review"
        }
    })
}

fn parse(value: &Value) -> Result<PluginManifest, crate::PluginError> {
    PluginManifest::deserialize(value)
        .map_err(|error| PluginError::new(PluginErrorKind::ManifestInvalid, error.to_string()))
}

#[test]
fn strict_v1_manifest_parses_typed_security_fields() {
    let manifest = parse(&valid_manifest()).unwrap();

    assert_eq!(manifest.id.as_str(), "acme/code-review");
    assert_eq!(manifest.version.to_string(), "1.2.3");
    assert!(
        manifest
            .compatibility
            .ash
            .matches(&semver::Version::new(0, 1, 0))
    );
    assert_eq!(manifest.contributions.skills[0].id.as_str(), "code-review");
    assert_eq!(
        manifest.credential_slots[0].required_for[0].to_string(),
        "mcp:review"
    );
    assert_eq!(
        manifest.credential_slots[0].required_for[1].to_string(),
        "connector:review-account"
    );
    assert_eq!(
        manifest.credential_slots[0].required_for[2].to_string(),
        "editorExtension:review-runtime"
    );
    assert!(matches!(
        manifest.permissions[2],
        crate::Permission::Network { .. }
    ));
    let editor_extension = &manifest.contributions.editor_extensions[0];
    assert_eq!(editor_extension.id.as_str(), "review-runtime");
    assert_eq!(editor_extension.runtime_api_version.as_u16(), 1);
    assert!(matches!(
        editor_extension.activation_events[1],
        crate::EditorExtensionActivationEvent::OnCommand { .. }
    ));
    assert_eq!(
        editor_extension.capabilities[1],
        crate::EditorExtensionCapability::LanguageProvider
    );
    assert_eq!(
        editor_extension.capabilities[5],
        crate::EditorExtensionCapability::DataChannel
    );
    assert_eq!(
        editor_extension.capabilities[6],
        crate::EditorExtensionCapability::LinkPresentationProvider
    );
    assert_eq!(
        editor_extension.capabilities[7],
        crate::EditorExtensionCapability::ExternalUriOpener
    );
    let declarative_extension = &manifest.contributions.declarative_extensions[0];
    assert_eq!(declarative_extension.id.as_str(), "review-theme");
    assert_eq!(
        declarative_extension.path.as_str(),
        "extensions/review-theme"
    );
}

#[test]
fn declarative_extension_identity_is_unique_and_bounded() {
    let extension = valid_manifest()["contributions"]["declarativeExtensions"][0].clone();
    let mut duplicate = valid_manifest();
    duplicate["contributions"]["declarativeExtensions"] = json!([extension.clone(), extension]);

    let error = parse(&duplicate).unwrap_err();

    assert!(
        error
            .to_string()
            .contains("duplicate declarative Extension")
    );
}

#[test]
fn editor_extension_runtime_api_and_process_permission_are_exact() {
    let mut future_api = valid_manifest();
    future_api["contributions"]["editorExtensions"][0]["runtimeApiVersion"] = json!(2);
    assert!(
        parse(&future_api)
            .unwrap_err()
            .to_string()
            .contains("runtimeApiVersion 2")
    );

    let mut missing_permission = valid_manifest();
    missing_permission["permissions"][0]["executable"] = json!("bin/other-host");
    assert!(
        parse(&missing_permission)
            .unwrap_err()
            .to_string()
            .contains("exact process permission")
    );
}

#[test]
fn editor_extension_identity_and_entrypoint_are_unique() {
    let extension = valid_manifest()["contributions"]["editorExtensions"][0].clone();

    let mut duplicate_id = valid_manifest();
    duplicate_id["contributions"]["editorExtensions"] = json!([
        extension.clone(),
        {
            "id": "review-runtime",
            "entrypoint": "bin/second-host",
            "runtime": "hostRpc",
                    "runtimeApiVersion": 1,
            "activationEvents": [{"type": "startup"}],
            "capabilities": ["command"]
        }
    ]);
    assert!(
        parse(&duplicate_id)
            .unwrap_err()
            .to_string()
            .contains("duplicate Editor Extension")
    );

    let mut duplicate_entrypoint = valid_manifest();
    duplicate_entrypoint["contributions"]["editorExtensions"] = json!([
        extension,
        {
            "id": "second-runtime",
            "entrypoint": "bin/review-server",
            "runtime": "hostRpc",
                    "runtimeApiVersion": 1,
            "activationEvents": [{"type": "startup"}],
            "capabilities": ["command"]
        }
    ]);
    assert!(
        parse(&duplicate_entrypoint)
            .unwrap_err()
            .to_string()
            .contains("declared more than once")
    );
}

#[test]
fn editor_extension_activation_and_capability_sets_are_nonempty_unique_and_bounded() {
    let mut empty_events = valid_manifest();
    empty_events["contributions"]["editorExtensions"][0]["activationEvents"] = json!([]);
    assert!(
        parse(&empty_events)
            .unwrap_err()
            .to_string()
            .contains("at least one activation")
    );

    let mut duplicate_events = valid_manifest();
    duplicate_events["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{"type": "startup"}, {"type": "startup"}]);
    assert!(
        parse(&duplicate_events)
            .unwrap_err()
            .to_string()
            .contains("duplicate activation")
    );

    let mut too_many_events = valid_manifest();
    too_many_events["contributions"]["editorExtensions"][0]["activationEvents"] = Value::Array(
        (0..65)
            .map(|index| json!({"type": "onCommand", "id": format!("acme.command.{index}")}))
            .collect(),
    );
    assert!(
        parse(&too_many_events)
            .unwrap_err()
            .to_string()
            .contains("at most 64")
    );

    let mut empty_capabilities = valid_manifest();
    empty_capabilities["contributions"]["editorExtensions"][0]["capabilities"] = json!([]);
    assert!(
        parse(&empty_capabilities)
            .unwrap_err()
            .to_string()
            .contains("at least one capability")
    );

    let mut duplicate_capabilities = valid_manifest();
    duplicate_capabilities["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["command", "command"]);
    assert!(
        parse(&duplicate_capabilities)
            .unwrap_err()
            .to_string()
            .contains("duplicate capability")
    );
}

#[test]
fn editor_extension_activation_cannot_expand_its_capability_ceiling() {
    let mut missing_capability = valid_manifest();
    missing_capability["contributions"]["editorExtensions"][0]["capabilities"] = json!(["command"]);

    let error = parse(&missing_capability).unwrap_err();

    assert!(error.to_string().contains("undeclared capability"));
}

#[test]
fn editor_extension_activation_selectors_are_bounded_and_unknown_triggers_are_rejected() {
    let mut whitespace_selector = valid_manifest();
    whitespace_selector["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{"type": "onCommand", "id": "acme invalid"}]);
    whitespace_selector["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["command"]);
    assert!(
        parse(&whitespace_selector)
            .unwrap_err()
            .to_string()
            .contains("selector")
    );

    let mut unsupported_workspace_scan = valid_manifest();
    unsupported_workspace_scan["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{"type": "workspaceContains", "pattern": "**/Cargo.toml"}]);
    unsupported_workspace_scan["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["command"]);
    assert!(parse(&unsupported_workspace_scan).is_err());
}

#[test]
fn unknown_and_duplicate_json_fields_are_rejected() {
    let mut unknown = valid_manifest();
    unknown["autoApprove"] = json!(true);
    assert_eq!(
        parse(&unknown).unwrap_err().kind(),
        PluginErrorKind::ManifestInvalid
    );

    let duplicate = br#"{
        "schemaVersion": 1,
        "schemaVersion": 1,
        "id": "acme/review",
        "version": "1.0.0",
        "displayName": "Review",
        "compatibility": {"ash": ">=0.1.0"},
        "contributions": {"assets": [{"id": "icon", "path": "assets/icon.png"}]}
    }"#;
    assert!(serde_json::from_slice::<PluginManifest>(duplicate).is_err());
}

#[test]
fn duplicate_contribution_and_credential_ids_are_rejected() {
    let mut duplicate = valid_manifest();
    duplicate["contributions"]["skills"] = json!([
        { "id": "review", "path": "skills/one" },
        { "id": "review", "path": "skills/two" }
    ]);
    assert!(serde_json::from_value::<PluginManifest>(duplicate.clone()).is_err());
    assert!(
        parse(&duplicate)
            .unwrap_err()
            .to_string()
            .contains("duplicate skill")
    );

    let mut slots = valid_manifest();
    slots["credentialSlots"] = json!([
        {"name": "token", "kind": "secretText", "requiredFor": []},
        {"name": "token", "kind": "secretText", "requiredFor": []}
    ]);
    assert!(
        parse(&slots)
            .unwrap_err()
            .to_string()
            .contains("duplicate credential slot")
    );
}

#[test]
fn credential_requirements_must_reference_declared_contributions() {
    let mut manifest = valid_manifest();
    manifest["credentialSlots"][0]["requiredFor"] = json!(["mcp:missing"]);

    let error = parse(&manifest).unwrap_err();

    assert!(error.to_string().contains("missing contribution"));
}

#[test]
fn connector_must_reference_a_declared_mcp_server() {
    let mut manifest = valid_manifest();
    manifest["contributions"]["connectors"][0]["mcpServer"] = json!("missing");

    let error = parse(&manifest).unwrap_err();

    assert!(error.to_string().contains("missing MCP server"));
}

#[test]
fn permissions_and_metadata_are_conservative_in_v1() {
    let mut wildcard = valid_manifest();
    wildcard["permissions"][2]["hosts"] = json!(["*.example.com"]);
    assert!(parse(&wildcard).is_err());

    let mut empty_network = valid_manifest();
    empty_network["permissions"][2]["hosts"] = json!([]);
    assert!(
        parse(&empty_network)
            .unwrap_err()
            .to_string()
            .contains("at least one exact host")
    );

    let mut metadata = valid_manifest();
    metadata["metadata"] = json!({"category": "review"});
    assert!(
        parse(&metadata)
            .unwrap_err()
            .to_string()
            .contains("namespaced")
    );
}

#[test]
fn schema_and_version_are_explicit() {
    let mut future = valid_manifest();
    future["schemaVersion"] = json!(2);
    assert!(
        parse(&future)
            .unwrap_err()
            .to_string()
            .contains("unsupported")
    );

    let mut non_semver = valid_manifest();
    non_semver["version"] = json!("latest");
    assert!(parse(&non_semver).is_err());
}

#[test]
fn javascript_entry_uses_sdk_without_requesting_execution_of_its_source_file() {
    let mut value = valid_manifest();
    value["contributions"]["editorExtensions"] = json!([{
        "id": "review-runtime", "runtime": "javascript", "entrypoint": "extension/main.js",
        "runtimeApiVersion": 1, "activationEvents": [{"type": "startup"}], "capabilities": ["command"]
    }]);
    value["permissions"] = json!([{"type": "directory", "access": "read"}]);
    let manifest = parse(&value).unwrap();
    assert_eq!(
        manifest.contributions.editor_extensions[0].runtime,
        super::super::EditorExtensionRuntime::JavaScript
    );
    let mut unsupported = value.clone();
    unsupported["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["command", "statusBar"]);
    assert!(parse(&unsupported).is_ok());
    unsupported["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["languageProvider"]);
    unsupported["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{"type": "onLanguage", "id": "typescript"}]);
    assert!(parse(&unsupported).is_ok());
    for (capability, event) in [
        (
            "sourceControl",
            json!({"type": "onDemand", "capability": "sourceControl"}),
        ),
        (
            "taskProvider",
            json!({"type": "onTaskType", "taskType": "builder"}),
        ),
        (
            "debugAdapter",
            json!({"type": "onDebugType", "debugType": "example"}),
        ),
    ] {
        unsupported["contributions"]["editorExtensions"][0]["capabilities"] = json!([capability]);
        unsupported["contributions"]["editorExtensions"][0]["activationEvents"] = json!([event]);
        let admitted = parse(&unsupported).unwrap();
        assert_eq!(admitted.permissions.len(), 1);
        assert!(matches!(
            admitted.permissions[0],
            Permission::Directory { .. }
        ));
    }
    unsupported["contributions"]["editorExtensions"][0]["capabilities"] = json!(["dataChannel"]);
    unsupported["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{"type": "startup"}]);
    assert!(parse(&unsupported).is_ok());
    value["contributions"]["editorExtensions"][0]["entrypoint"] = json!("bin/program");
    assert!(parse(&value).is_err());
}

#[test]
fn javascript_terminal_providers_preserve_the_admitted_capability_ceiling() {
    let mut value = valid_manifest();
    value["contributions"]["editorExtensions"] = json!([{
        "id": "terminal-runtime", "runtime": "javascript", "entrypoint": "extension.js",
        "runtimeApiVersion": 1, "activationEvents": [{"type": "startup"}],
        "capabilities": [
            "command", "terminalProfileProvider", "terminalLinkProvider",
            "terminalCompletionProvider", "terminalQuickFixProvider", "speechProvider"
        ]
    }]);
    value["permissions"] = json!([]);
    value["credentialSlots"] = json!([]);
    let manifest = parse(&value).unwrap();
    assert!(manifest.permissions.is_empty());
    assert_eq!(
        manifest.contributions.editor_extensions[0]
            .capabilities
            .len(),
        6
    );

    // Terminal providers share the JavaScript host, but admitting them must not
    // authorize unrelated registrations or remove activation's capability bound.
    for unsupported in [
        "linkPresentationProvider",
        "testProfileProvider",
        "externalUriOpener",
    ] {
        let mut rejected = value.clone();
        rejected["contributions"]["editorExtensions"][0]["capabilities"] =
            json!(["terminalCompletionProvider", unsupported]);
        assert!(parse(&rejected).is_err(), "{unsupported}");
    }
    value["contributions"]["editorExtensions"][0]["capabilities"] =
        json!(["terminalCompletionProvider"]);
    for undeclared in ["terminalQuickFixProvider", "dataChannel"] {
        value["contributions"]["editorExtensions"][0]["activationEvents"] =
            json!([{"type": "onDemand", "capability": undeclared}]);
        assert!(parse(&value).is_err(), "{undeclared}");
    }
}

#[test]
fn standard_manifest_needs_no_ash_namespace_and_rejects_other_versions() {
    let mut plugin = json!({
        "$schema": crate::PLUGIN_SCHEMA, "name":"books", "displayName":"Book search",
        "privacyPolicyUrl":"https://example.org/privacy", "termsOfServiceUrl":"https://example.org/terms",
        "unknownField": "ignored"
    });
    let load = |value: &Value| {
        PluginManifest::from_agent_plugin(
            value.to_string().as_bytes(),
            ["skills/read/SKILL.md", "hooks.json"].into_iter(),
            None,
        )
    };
    let manifest = load(&plugin).unwrap();
    assert_eq!(manifest.id.as_str(), "agent/books");
    assert_eq!(manifest.display_name, "Book search");
    assert!(manifest.permissions.is_empty());
    plugin["author"] = json!({"name":"A".repeat(256)});
    plugin["description"] = json!("A".repeat(5000));
    plugin["license"] = json!("A".repeat(500));
    plugin["version"] = json!("release candidate");
    plugin["displayName"] = json!("   ");
    assert_eq!(load(&plugin).unwrap().display_name, "books");
    for field in [
        "privacyPolicyUrl",
        "termsOfServiceUrl",
        "displayName",
        "extensions",
    ] {
        let mut invalid = plugin.clone();
        invalid[field] = json!(3);
        assert!(load(&invalid).is_err(), "{field}");
    }
    plugin["extensions"] = json!({"com.example.unimplemented":{"abc":false}});
    assert!(load(&plugin).is_ok());
    plugin["$schema"] = json!("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    assert!(load(&plugin).is_err());
    assert!(load(&json!({"id":"books","type":"plugin","name":"Books"})).is_err());
}

#[test]
fn mismatched_mcp_does_not_disable_independent_skills() {
    let plugin = json!({"$schema":crate::PLUGIN_SCHEMA, "name":"books",
        "extensions":{"io.github.chogng.ash":{"servers":{"search":{"name":"Search","auth":"oauth"}}}}});
    let config = br#"{"$schema":"https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        "mcpServers":{"search":{"type":"streamable-http","url":"https://example.org/mcp"}}}"#;
    let manifest = PluginManifest::from_agent_plugin(
        plugin.to_string().as_bytes(),
        ["skills/read/SKILL.md", "mcp.json"].into_iter(),
        Some(config),
    )
    .unwrap();
    assert_eq!(manifest.contributions.skills.len(), 1);
    assert!(manifest.contributions.mcp_servers.is_empty());
    assert!(manifest.contributions.connectors.is_empty());
    assert!(manifest.credential_slots.is_empty());
}

#[test]
fn sdk_example_manifest_declares_the_supported_javascript_contract() {
    let manifest = PluginManifest::from_agent_plugin(
        include_bytes!("../../../../examples/extensions/inspect/plugin.json"),
        std::iter::empty(),
        None,
    )
    .unwrap();
    assert_eq!(
        manifest.contributions.editor_extensions[0].runtime,
        super::super::EditorExtensionRuntime::JavaScript
    );
    assert_eq!(
        manifest.contributions.editor_extensions[0].api,
        super::super::EditorExtensionApi::Ash
    );
}

#[test]
fn javascript_accepts_ash_and_preserves_legacy_default_for_installed_packages() {
    let mut value = valid_manifest();
    value["contributions"]["editorExtensions"] = json!([{
        "id": "review-runtime", "runtime": "javascript", "api": "vscode", "entrypoint": "extension.cjs",
        "runtimeApiVersion": 1, "activationEvents": [{"type": "onTaskType", "taskType": "build"}],
        "capabilities": ["taskProvider"]
    }]);
    value["permissions"] = json!([]);
    let manifest = parse(&value).unwrap();
    assert_eq!(
        manifest.contributions.editor_extensions[0].api,
        super::super::EditorExtensionApi::Retired
    );
    assert!(
        serde_json::to_value(&manifest).unwrap()["contributions"]["editorExtensions"][0]
            .get("api")
            .is_none()
    );
    for entry in ["extension.js", "extension.mjs", "extension.cjs"] {
        value["contributions"]["editorExtensions"][0]["entrypoint"] = json!(entry);
        assert!(parse(&value).is_ok());
    }
    value["contributions"]["editorExtensions"][0]["api"] = json!("node");
    assert!(parse(&value).is_err());
    value["contributions"]["editorExtensions"][0]["api"] = json!("ash");
    assert!(
        parse(&value).is_ok(),
        "historical Ash manifests remain readable"
    );
    value["contributions"]["editorExtensions"][0]["capabilities"] = json!(["command"]);
    value["contributions"]["editorExtensions"][0]["activationEvents"] =
        json!([{ "type": "onCommand", "id": "acme.run" }]);
    let native = parse(&value).unwrap();
    assert_eq!(
        native.contributions.editor_extensions[0].api,
        super::super::EditorExtensionApi::Ash
    );
    assert_eq!(
        serde_json::to_value(&native).unwrap()["contributions"]["editorExtensions"][0]["api"],
        "ash"
    );
    value["contributions"]["editorExtensions"][0]
        .as_object_mut()
        .unwrap()
        .remove("api");
    value["contributions"]["editorExtensions"][0]["entrypoint"] = json!("extension.js");
    let manifest = parse(&value).unwrap();
    assert!(
        serde_json::to_value(&manifest).unwrap()["contributions"]["editorExtensions"][0]
            .get("api")
            .is_none()
    );
    value["contributions"]["editorExtensions"][0]["api"] = json!("vscode");
    let mut multiple = value.clone();
    let mut second = multiple["contributions"]["editorExtensions"][0].clone();
    second["id"] = json!("another-runtime");
    second["entrypoint"] = json!("another.js");
    multiple["contributions"]["editorExtensions"]
        .as_array_mut()
        .unwrap()
        .push(second);
    assert!(
        parse(&multiple)
            .unwrap_err()
            .to_string()
            .contains("only one JavaScript API entry")
    );
    multiple["contributions"]["editorExtensions"][1]["api"] = json!("ash");
    assert!(parse(&multiple).is_err());
    value["contributions"]["editorExtensions"][0]["runtime"] = json!("hostRpc");
    value["permissions"] = json!([{"type": "process", "executable": "extension.js"}]);
    assert!(parse(&value).is_ok());
}

#[test]
fn tool_search_names_are_plain_text_and_scoped_to_one_server() {
    let mut plugin = json!({
        "displayName":"Research Archive",
        "extensions":{"io.github.chogng.ash":{"servers":{
            "studies":{"name":"cBioPortal", "url":"https://example.org/api"},
            "papers":{"name":"Research Archive"},
            "bad":{"name":"one\ntwo"}
        }}}
    });
    let label = crate::InlineMcp::search_label;
    assert_eq!(
        label(&plugin, "studies").as_deref(),
        Some("Research Archive cBioPortal")
    );
    assert_eq!(
        label(&plugin, "papers").as_deref(),
        Some("Research Archive")
    );
    plugin["displayName"] = json!("x".repeat(1024));
    assert_eq!(label(&plugin, "studies").as_deref(), Some("cBioPortal"));
    assert_eq!(label(&plugin, "bad"), None);
    assert_eq!(label(&plugin, "absent"), None);
}

#[test]
fn server_bindings_scope_oauth_and_never_authorize_a_product_account() {
    let mut plugin = json!({"$schema":crate::PLUGIN_SCHEMA,"name":"github","extensions":{"io.github.chogng.ash":{
        "id":"ash/github",
        "servers":{
            "github-api":{"name":"GitHub API","url":"https://api.github.com","urlType":"api","auth":"github"},
            "alpha":{"name":"Alpha","auth":"oauth"},
            "beta":{"name":"Beta","auth":"oauth","connector":{"id":"team","name":"Team"}},
            "public":{"name":"Public"}
        }
    }}});
    let config =
        json!({"$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json","mcpServers":{
            "alpha":{"type":"streamable-http","url":"https://example.org/alpha"},
            "beta":{"type":"streamable-http","url":"https://example.org/beta"},
            "public":{"type":"streamable-http","url":"https://example.org/public"}
        }})
        .to_string();
    let load = |v: &Value| {
        PluginManifest::from_agent_plugin(
            v.to_string().as_bytes(),
            std::iter::empty(),
            Some(config.as_bytes()),
        )
    };
    let manifest = load(&plugin).unwrap();
    assert_eq!(manifest.contributions.mcp_servers.len(), 3);
    assert_eq!(manifest.contributions.connectors.len(), 2);
    assert_eq!(manifest.credential_slots.len(), 2);
    let parsed = crate::InlineMcp::from_package(&plugin, config.as_bytes())
        .unwrap()
        .unwrap();
    assert!(
        parsed
            .oauth
            .iter()
            .any(|(key, server)| key.as_str() == "team" && server.as_str() == "beta")
    );
    assert!(
        !parsed
            .oauth
            .values()
            .any(|server| server.as_str() == "public")
    );
    for (id, key, value) in [
        ("github-api", "url", json!("https://example.org")),
        ("github-api", "command", json!("./server/go")),
        ("beta", "auth", json!("secret")),
        ("alpha", "mcp_url", json!("https://example.org/legacy")),
    ] {
        let mut changed = plugin.clone();
        changed["extensions"]["io.github.chogng.ash"]["servers"][id][key] = value;
        assert!(load(&changed).is_err());
    }
    plugin["name"] = json!("unrelated");
    assert!(load(&plugin).is_err());
}

#[test]
fn compact_package_matches_transports_and_scopes_oauth_to_remote_only() {
    let plugin = json!({
        "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        "name":"library","version":"0.1.0","extensions":{"io.github.chogng.ash":{
            "icon":"assets/icon.svg", "permissions":[{"type":"network","hosts":["api.example.org"]}],
            "servers":{
                "remote":{"name":"Library MCP","auth":"oauth","connector":{"id":"account"}},
                "public":{"name":"Public search","url":"https://api.example.org","urlType":"api",
                    "runtime":{"type":"python","version":"~3.13.0","dependencies":[]}}
            }
        }}
    });
    let config = br#"{
        "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json","mcpServers":{
            "remote":{"type":"streamable-http","url":"https://example.org/mcp"},
            "public":{"type":"stdio","command":"./server/search.py","args":["--public"]}
        }
    }"#;
    let load = |v: &Value| {
        PluginManifest::from_agent_plugin(
            v.to_string().as_bytes(),
            ["mcp.json", "server/search.py"].into_iter(),
            Some(config),
        )
    };
    let mut windows = plugin.clone();
    windows["extensions"]["io.github.chogng.ash"]["supported_windows"] = json!(["ide"]);
    let m = load(&windows).unwrap();
    assert_eq!(
        serde_json::to_value(&m.permissions).unwrap(),
        json!([
            {"type":"network","hosts":["api.example.org"]},
            {"type":"process","executable":"server/search.py"},
            {"type":"network","hosts":["example.org"]}
        ])
    );
    assert_eq!(serde_json::to_value(&m.ui_targets).unwrap(), json!(["ide"]));
    windows["extensions"]["io.github.chogng.ash"]["uiTargets"] = json!(["agents"]);
    assert!(load(&windows).is_err());
    let mut legacy = plugin.clone();
    legacy["extensions"]["io.github.chogng.ash"]["uiTargets"] = json!(["ide"]);
    assert_eq!(load(&legacy).unwrap().ui_targets, m.ui_targets);
    assert_eq!(m.contributions.mcp_servers.len(), 2);
    assert!(
        m.contributions
            .mcp_servers
            .iter()
            .all(|s| s.definition.as_str() == "mcp.json")
    );
    assert_eq!(m.credential_slots.len(), 1);
    assert_eq!(m.credential_slots[0].name.as_str(), "account");
    assert_eq!(m.contributions.connectors[0].mcp_server.as_str(), "remote");
    for (pointer, value) in [
        ("/servers/public", json!({"name":"Public","auth":"oauth"})),
        (
            "/servers/remote",
            json!({"name":"Remote","urlType":"mcp","url":"https://other.example.org"}),
        ),
        ("/servers", json!({"remote":{"name":"Remote"}})),
    ] {
        let mut changed = plugin.clone();
        *changed["extensions"]["io.github.chogng.ash"]
            .pointer_mut(pointer)
            .unwrap() = value;
        assert!(load(&changed).is_err());
    }
    assert!(
        PluginManifest::from_agent_plugin(
            plugin.to_string().as_bytes(),
            ["connectors/account.json"].into_iter(),
            Some(config)
        )
        .is_err()
    );
}

#[test]
fn desktop_requests_are_scoped_to_a_single_stdio_service() {
    let ext = json!({"io.github.chogng.ash":{"desktopAccess":{
        "application":"Example.App", "modules":[]
    }}});
    let config = json!({
        "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
        "mcpServers":{
            "live":{"type":"stdio", "command":"./server/live.cjs", "extensions":ext},
            "files":{"type":"stdio", "command":"./server/files.py"},
            "remote":{"type":"streamable-http", "url":"https://example.org/mcp", "extensions":ext},
            "invalid":{"type":"stdio", "command":"./server/other.cjs",
                "extensions":{"io.github.chogng.ash":{"desktopAccess":{"command":"untrusted"}}}}
        }
    });
    let servers = crate::agent_mcp_servers(config.to_string().as_bytes());
    assert_eq!(servers.len(), 2);
    for (id, service) in servers {
        let crate::AgentMcpServer::Stdio { options, .. } = service else {
            panic!("expected stdio")
        };
        assert_eq!(options.desktop_access.is_some(), id.as_str() == "live");
    }
}
