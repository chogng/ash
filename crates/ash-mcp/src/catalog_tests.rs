use super::exposed_name;
use super::slug;
use ash_config::McpServerId;

#[test]
fn aliases_use_the_publisher_server_and_action() {
    for (id, remote, alias) in [
        (
            "marketplace:ash.docs@store:mcp:word",
            "read_document",
            "mcp_ash_word_read_document",
        ),
        (
            "marketplace:ash.docs@ash:mcp:word",
            "create_document",
            "mcp_ash_word_create_document",
        ),
        (
            "plugin:acme/review:mcp:code-review",
            "List.Issues",
            "mcp_acme_code_review_list_issues",
        ),
        (
            "acme/review:connector:team:mcp:review",
            "list_issues",
            "mcp_acme_review_list_issues",
        ),
        (
            "marketplace:acme.repo@store:connector:team:mcp:review",
            "list_issues",
            "mcp_acme_review_list_issues",
        ),
        (
            "builtin:ash.github:connector:github:mcp:github",
            "create_issue",
            "mcp_ash_github_create_issue",
        ),
        ("user:mcp:catalog", "lookup", "mcp_user_catalog_lookup"),
    ] {
        let server = McpServerId::new(id).unwrap();
        assert_eq!(
            exposed_name(&server, remote, &serde_json::Value::Null)
                .unwrap()
                .as_str(),
            alias
        );
    }
}

#[test]
fn companion_tools_share_the_application_namespace_only_with_matching_metadata() {
    for (service, namespace, remote, expected) in [
        ("word-files", "word", "read_file", "mcp_ash_word_read_file"),
        (
            "word-files",
            "excel",
            "read_file",
            "mcp_ash_word_files_read_file",
        ),
        (
            "word-files",
            "",
            "read_file",
            "mcp_ash_word_files_read_file",
        ),
        (
            "word-live",
            "word",
            "read_document",
            "mcp_ash_word_read_document",
        ),
        (
            "word-live",
            "excel",
            "read_document",
            "mcp_ash_word_live_read_document",
        ),
        (
            "word-live",
            "",
            "read_document",
            "mcp_ash_word_live_read_document",
        ),
    ] {
        let server = McpServerId::new(format!("marketplace:ash.docs@ash:mcp:{service}")).unwrap();
        let tool = serde_json::from_value(serde_json::json!({
            "name":remote, "description":"Read content", "inputSchema":{"type":"object"},
            "_meta":{"ash/toolNamespace":namespace}
        }))
        .unwrap();
        let projected =
            super::project_tool(&server, tool, 1, 1, ash_tools::ToolLoading::Eager).unwrap();
        assert_eq!(projected.definition().name().as_str(), expected);
        assert_eq!(projected.binding().remote().server(), &server);
        assert_eq!(projected.binding().remote().remote_name(), remote);
    }
}

#[test]
fn collisions_are_order_independent_and_keep_exact_routes_and_digests() {
    let tools = [
        ("marketplace:ash.docs@one:mcp:word", "read.document"),
        ("marketplace:ash.docs@one:mcp:word", "read_document"),
        ("marketplace:ash.docs@two:mcp:word", "read_document"),
        ("marketplace:ash.docs@one:mcp:word", "insert_table"),
    ]
    .map(|(id, name)| {
        let tool = serde_json::from_value(serde_json::json!({
            "name":name, "description":name, "inputSchema":{"type":"object"}
        }))
        .unwrap();
        super::project_tool(
            &McpServerId::new(id).unwrap(),
            tool,
            1,
            1,
            ash_tools::ToolLoading::Eager,
        )
        .unwrap()
    });
    let forward = super::McpCatalogSnapshot::new(1, tools.to_vec()).unwrap();
    let reverse = super::McpCatalogSnapshot::new(1, tools.into_iter().rev().collect()).unwrap();
    assert!(
        forward
            .resolve(&ash_tools::ToolName::new("mcp_ash_word_read_document").unwrap())
            .is_none()
    );
    for tool in forward.tools() {
        let binding = tool.binding();
        let name = binding.exposed_name();
        assert_eq!(reverse.resolve(name), Some(tool));
        assert_eq!(name, tool.definition().name());
        assert_eq!(binding.definition_digest(), &tool.definition().digest());
        assert_eq!(
            tool.app_definition()["name"],
            binding.remote().remote_name()
        );
        if binding.remote().remote_name() == "insert_table" {
            assert_eq!(name.as_str(), "mcp_ash_word_insert_table");
        } else {
            assert!(name.as_str().starts_with("mcp_ash_word_read_document__"));
            assert!(name.as_str().len() <= 64);
        }
    }
}

#[test]
fn long_registry_tool_aliases_fit_provider_limits_without_collisions() {
    let server = McpServerId::new("marketplace:ash.pdf-reading@ash:mcp:pdf").unwrap();
    let prefix = "mcp_ash_pdf_";
    let limit = "x".repeat(64 - prefix.len());
    assert_eq!(
        exposed_name(&server, &limit, &serde_json::Value::Null)
            .unwrap()
            .as_str(),
        format!("{prefix}{limit}")
    );
    assert!(
        exposed_name(&server, &format!("{limit}x"), &serde_json::Value::Null)
            .unwrap()
            .as_str()
            .contains("__")
    );
    for remote in ["read_pages", "render_page", &"x".repeat(200), "🔥"] {
        let name = exposed_name(&server, remote, &serde_json::Value::Null).unwrap();
        assert!(name.as_str().len() <= 64, "{name:?}");
        assert!(
            name.as_str()
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        );
        assert_eq!(
            name,
            exposed_name(&server, remote, &serde_json::Value::Null).unwrap()
        );
    }
    let prefix = "x".repeat(200);
    assert_ne!(
        exposed_name(&server, &format!("{prefix}a"), &serde_json::Value::Null).unwrap(),
        exposed_name(&server, &format!("{prefix}b"), &serde_json::Value::Null).unwrap()
    );
}

#[test]
fn slug_collapses_untrusted_punctuation() {
    assert_eq!(slug("GitHub / Search...Issues", 40), "github_search_issues");
    assert_eq!(slug("🔥", 40), "unnamed");
}

#[test]
fn app_uri_is_retained_only_from_declared_tool_ui_metadata() {
    let server = McpServerId::new("user:mcp:apps").unwrap();
    let tool = |uri: &str| {
        serde_json::from_value(serde_json::json!({"name":"chart","description":"Chart","inputSchema":{"type":"object"},"_meta":{"ui":{"resourceUri":uri}}})).unwrap()
    };
    let descriptor = super::project_tool(
        &server,
        tool("ui://charts/view"),
        1,
        1,
        ash_tools::ToolLoading::Eager,
    )
    .unwrap();
    assert_eq!(
        descriptor.app_resource_uri.as_deref(),
        Some("ui://charts/view")
    );
    for uri in [
        "file:///secret.html",
        "https://untrusted.example/app",
        "ui://bad\nuri",
    ] {
        assert!(
            super::project_tool(&server, tool(uri), 1, 1, ash_tools::ToolLoading::Eager).is_err()
        );
    }
}

#[test]
fn app_only_tools_stay_in_the_origin_catalog_but_never_enter_model_definitions() {
    let server = McpServerId::new("user:mcp:apps").unwrap();
    let mut descriptors = Vec::new();
    for (name, visibility) in [
        ("shared", serde_json::json!(["model", "app"])),
        ("model", serde_json::json!(["model"])),
        ("app", serde_json::json!(["app"])),
    ] {
        let tool = serde_json::from_value(serde_json::json!({"name":name,"description":name,"inputSchema":{"type":"object"},"_meta":{"ui":{"visibility":visibility}}})).unwrap();
        descriptors
            .push(super::project_tool(&server, tool, 1, 1, ash_tools::ToolLoading::Eager).unwrap());
    }
    let app_name = descriptors[2].binding().exposed_name().clone();
    let catalog = super::McpCatalogSnapshot::new(1, descriptors).unwrap();
    assert_eq!(catalog.tools().len(), 3);
    assert!(catalog.resolve(&app_name).is_some());
    assert_eq!(catalog.model_definitions().unwrap().len(), 2);
    assert!(
        catalog
            .model_definitions()
            .unwrap()
            .iter()
            .all(|definition| definition.name != app_name)
    );
}
