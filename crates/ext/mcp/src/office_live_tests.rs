use super::*;
use crate::StandaloneMcpServer;
use crate::composition::McpInvocationAuthority;
use crate::composition::McpInvocationTransport;
use crate::runtime::McpRuntimeOwner;
use ash_mcp::McpRuntimeOptions;
use ash_rmcp_client::CallToolRequestParams;
use ash_rmcp_client::RmcpClient;
use ash_rmcp_client::RmcpClientOptions;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::PathBuf;

// Load the actual payload into the test registry. Exercise the production
// manager, connector binding and launch path without installing into a profile.
// Only project the live server so the test requires no Python runtime or network.
pub(super) fn payload(id: String) -> Payload {
    fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, Vec<u8>)>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                collect(root, &path, files);
            } else {
                assert!(meta.is_file());
                let relative = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .replace('\\', "/");
                files.push((relative, fs::read(path).unwrap()));
            }
        }
    }
    let (variable, server) = match id.as_str() {
        "ash.docs" => ("ASH_TEST_WORD", "word-live"),
        "ash.sheets" => ("ASH_TEST_EXCEL", "excel-live"),
        "ash.slides" => ("ASH_TEST_POWERPOINT", "powerpoint-live"),
        _ => panic!("unexpected test package"),
    };
    let source = PathBuf::from(std::env::var_os(variable).unwrap())
        .canonicalize()
        .unwrap();
    assert_eq!(source.file_name().unwrap(), "server");
    let package = source.parent().unwrap();
    let mut files = vec![];
    collect(package, package, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let digest = package_digest(
        &files
            .iter()
            .map(|(name, bytes)| (name.as_str(), bytes.as_slice()))
            .collect::<Vec<_>>(),
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(package.join("plugin.json")).unwrap()).unwrap();
    let cap = |kind, id: &str, path: &str| ExtensionPackageCapability {
        kind,
        id: id.into(),
        path: path.into(),
        runtime: None,
        language_ids: vec![],
    };
    Payload {
        package: PackageRef {
            id,
            version: manifest["version"].as_str().unwrap().to_owned(),
            digest,
        },
        capabilities: vec![
            cap(
                CapabilityKind::Connector,
                "document-provider",
                "plugin.json",
            ),
            cap(CapabilityKind::Mcp, server, "mcp.json"),
        ],
        files,
    }
}

async fn call(client: &RmcpClient, name: &'static str, args: Value, id: Option<&str>) -> Value {
    let mut request =
        CallToolRequestParams::new(name).with_arguments(args.as_object().unwrap().clone());
    if let Some(id) = id {
        request
            .meta
            .get_or_insert_with(Default::default)
            .insert("ash/document".to_owned(), json!(id));
    }
    let result = serde_json::to_value(client.call_tool(request).await.unwrap()).unwrap();
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

// Exercise the app-only route as well as the low-level sandbox transport.
// The real plugin does not implement authorize/revoke and must never see them.
async fn verify_document_control(server: StandaloneMcpServer, application: &'static str) {
    let (definition, fence) = server.into_parts();
    let id = definition.id().clone();
    let fence = fence.unwrap();
    assert_eq!(fence.desktop_application(), Some(application));
    let digest = fence.chat_session_digest().unwrap().to_owned();
    let authority = McpInvocationAuthority {
        display_name: definition.display_name().to_owned(),
        transport: McpInvocationTransport::Stdio {
            executable: "managed".into(),
        },
        connector_fence: None,
        runtime_fence: Some(fence),
    };
    let options = McpRuntimeOptions::new("ash-test", "1")
        .with_catalog_generation(7)
        .with_first_connection_generation(7)
        .with_mcp_apps();
    let owner = Arc::new(
        McpRuntimeOwner::start(vec![definition], options)
            .await
            .unwrap(),
    );
    let providers =
        crate::McpChatProviders::discover(&owner, &BTreeMap::from([(id.clone(), authority)]));
    let call = async |request: Value| -> Option<Value> {
        let input = json!({"packageDigest":digest,"request":request});
        let output = providers.project(id.as_str(), 7, input).await?;
        serde_json::from_str(&output).ok()
    };
    let grant = "a".repeat(64);
    let connected = call(json!({"action":"connect"})).await.unwrap();
    let handle = &connected["id"];
    let mut bind = json!({"action":"bind","id":handle,"sessionId":"s","threadId":"t"});
    assert!(call(bind.clone()).await.is_none());
    assert!(
        call(json!({"action":"authorize","id":grant,"application":"Other.App"}))
            .await
            .is_none()
    );
    assert_eq!(
        call(json!({"action":"authorize","id":grant,"application":application}))
            .await
            .unwrap()["kind"],
        "authorized"
    );
    let check = async || {
        call(json!({"action":"checkAccess","id":grant}))
            .await
            .unwrap()["enabled"]
            .clone()
    };
    assert_eq!(check().await, true);
    bind["grant"] = json!(grant);
    assert_eq!(call(bind).await.unwrap()["kind"], "bound");
    let bindings = providers.documents(id.as_str()).unwrap();
    assert_eq!(
        bindings.handle_for("s", "t", None).as_deref(),
        handle.as_str()
    );
    assert_eq!(
        call(json!({"action":"revoke","id":grant})).await.unwrap()["kind"],
        "revoked"
    );
    assert!(!bindings.visible("s"));
    assert_eq!(check().await, false);
    assert_eq!(
        call(json!({"action":"disconnect","id":handle}))
            .await
            .unwrap()["kind"],
        "disconnected"
    );
}

async fn round_trip(
    package: &str,
    server: &str,
    application: &'static str,
    read_tool: &'static str,
    args: Value,
    marker: String,
) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let interpreter = root.join("interpreter");
    fs::create_dir(&interpreter).unwrap();
    let node = interpreter.join("node.exe");
    fs::copy(std::env::var_os("ASH_TEST_NODE").unwrap(), &node).unwrap();
    let registry: Arc<dyn ExtensionSource> = Arc::new(Registry);
    let sources = ash_core_plugins::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
        registry,
    )])
    .unwrap();
    let manager = Arc::new(
        ExtensionPackageManager::open(root.join("registry"), sources)
            .unwrap()
            .with_mcp_interpreters(move |kind| {
                assert_eq!(kind, ash_core_plugins::RuntimeKind::Node);
                Some(ash_core_plugins::McpInterpreter {
                    package_root: interpreter.clone(),
                    path: node.clone(),
                    version: "24.0.0".into(),
                    lease: Box::new(()),
                })
            }),
    );
    let installed = manager
        .install(InstallPackageRequest {
            package_id: package.into(),
            version: None,
        })
        .unwrap();
    let permission = format!("desktop:{application}");
    assert!(installed.capabilities[1].permissions.contains(&permission));
    let catalog = ExtensionsConnectorCatalog::from_manager(manager, |_| true, |_| false).unwrap();
    assert!(catalog.issues().is_empty());
    let servers = catalog.provider().standalone_servers().unwrap();
    assert_eq!(servers.len(), 1);
    let app = catalog.provider().standalone_servers().unwrap().remove(0);
    verify_document_control(app, application).await;
    let McpServerTransport::Stdio(command) = servers[0].definition().transport() else {
        panic!("expected stdio")
    };
    let grant = ash_core_plugins::DesktopGrant::find(&installed.package, server).unwrap();
    assert!(
        !fs::read_dir(command.current_dir().unwrap())
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .path()
                .extension()
                .is_some_and(|ext| ext == "ps1"))
    );
    let mut target: Value = serde_json::from_str(&grant.target_json()).unwrap();
    // A matching display name alone must never grant desktop access.
    target["publisherName"] = json!("Microsoft Corporation");
    let invalid = serde_json::from_value::<ash_windows_desktop::Target>(target).unwrap();
    let host = std::path::Path::new("unused");
    let rejected = if let Ok(pid) = std::env::var("ASH_TEST_EXCEL_PID") {
        invalid.start_fixture(host, pid.parse().unwrap())
    } else {
        invalid.start(host)
    };
    let Err(err) = rejected else {
        panic!("unexpected grant")
    };
    assert!(
        err.to_string().contains("unexpected desktop publisher"),
        "{err}"
    );
    let client =
        RmcpClient::connect_stdio(command.clone(), RmcpClientOptions::new("ash-test", "1"))
            .await
            .unwrap();
    assert!(
        client
            .list_tools()
            .await
            .unwrap()
            .tools
            .iter()
            .any(|tool| tool.name == read_tool)
    );
    let describe = call(
        &client,
        "document_provider",
        json!({"action":"describe"}),
        None,
    )
    .await;
    assert_eq!(describe["available"], true, "{describe}");
    let connected = call(
        &client,
        "document_provider",
        json!({"action":"connect"}),
        None,
    )
    .await;
    let id = connected["id"]
        .as_str()
        .unwrap_or_else(|| panic!("Office connect failed: {}", connected["kind"]));
    assert_eq!(connected["kind"], "application");
    let name = &args["document"];
    let read = call(&client, read_tool, args.clone(), Some(id)).await;
    assert_ne!(read["kind"], "text");
    let bound = call(
        &client,
        "document_provider",
        json!({"action":"bind","id":id}),
        None,
    )
    .await;
    assert_eq!(bound["kind"], "bound");
    {
        let status = call(
            &client,
            "document_status",
            json!({"documents":[name, marker]}),
            Some(id),
        )
        .await;
        assert_eq!(status["documents"][0]["state"], "live", "{status}");
        assert_eq!(status["documents"][1]["state"], "closed");
    }
    let read = call(&client, read_tool, args.clone(), Some(id)).await;
    assert_eq!(read["kind"], "text", "{read}");

    match server {
        "word-live" => word_edits(&client, id, &args, &read, &marker).await,
        "excel-live" => excel_edits(&client, id, &args, &read, &marker).await,
        "powerpoint-live" => powerpoint_edits(&client, id, &args, &read, &marker).await,
        _ => unreachable!(),
    }
    let disconnected = call(
        &client,
        "document_provider",
        json!({"action":"disconnect","id":id}),
        None,
    )
    .await;
    assert_eq!(disconnected["kind"], "disconnected");
    let closed = call(&client, read_tool, args, Some(id)).await;
    assert_ne!(closed["kind"], "text");
    client.shutdown().await.unwrap();
}

#[tokio::test]
#[ignore = "run scripts/test-word-live.ps1 with desktop Word installed"]
async fn word_live_round_trip() {
    let name = std::env::var("ASH_TEST_DOCUMENT").unwrap();
    let marker = std::env::var("ASH_TEST_MARKER").unwrap();
    assert!(marker.starts_with("ash-word-test-") && marker.len() >= 40);

    round_trip(
        "ash.docs@ash",
        "word-live",
        "Word.Application",
        "read_document",
        json!({"document":name}),
        marker,
    )
    .await;
}

async fn word_edits(client: &RmcpClient, id: &str, args: &Value, read: &Value, marker: &str) {
    let name = &args["document"];
    assert_eq!(
        read["content"], marker,
        "Refusing to edit a non-fixture document"
    );
    let mut edit = args.clone();
    edit["revision"] = read["revision"].clone();
    edit["target"] = json!(marker);
    edit["text"] = json!("Ash Word Live verified");
    let result = call(client, "replace_text", edit.clone(), Some(id)).await;
    assert_eq!(result["kind"], "applied", "{result}");
    let stale = call(client, "replace_text", edit, Some(id)).await;
    assert_eq!(stale["kind"], "conflict");
    let updated = call(client, "read_document", args.clone(), Some(id)).await;
    assert_eq!(updated["content"], "Ash Word Live verified");
    {
        let mut format = args.clone();
        format["revision"] = updated["revision"].clone();
        format["target"] = json!("verified");
        format["bold"] = json!(true);
        let applied = call(client, "format_text", format, Some(id)).await;
        assert_eq!(applied["kind"], "applied", "{applied}");
        let formatted = call(client, "read_document", args.clone(), Some(id)).await;
        assert_eq!(formatted["details"]["lastFormat"]["bold"], -1);
    }
    // These edits all leave the temporary document's text unchanged.
    // A multi-byte fixture helps catch lossy string/VARIANT conversions.
    for (name, params) in [
        (
            "format_paragraph",
            json!({"target":"verified","align":"center"}),
        ),
        (
            "highlight_text",
            json!({"target":"verified","color":"yellow"}),
        ),
        (
            "add_comment",
            json!({"target":"verified","text":"检查用例 📝"}),
        ),
        ("delete_comment", json!({"index":1})),
        ("track_changes", json!({"enabled":true})),
        ("track_changes", json!({"enabled":false})),
    ] {
        let page = call(client, "read_document", args.clone(), Some(id)).await;
        assert_eq!(page["kind"], "text", "before {name}");
        if name == "delete_comment" {
            assert_eq!(page["details"]["comments"][0]["text"], "检查用例 📝");
        }
        let mut request = params;
        request["document"] = args["document"].clone();
        request["revision"] = page["revision"].clone();
        let result = call(client, name, request, Some(id)).await;
        assert_eq!(result["kind"], "applied", "{name}: {result}");
    }
    // Embed a one-pixel PNG without granting the bridge a temporary directory.
    let page = call(client, "read_document", args.clone(), Some(id)).await;
    let image=call(client,"insert_image",json!({
        "document":name,"revision":page["revision"],"width":16,
        "png":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
    }),Some(id)).await;
    assert_eq!(image["kind"], "applied", "{image}");
    let page = call(client, "read_document", args.clone(), Some(id)).await;
    assert_eq!(page["details"]["images"], 1);
}

#[tokio::test]
#[ignore = "run scripts/test-office-live.ps1 with desktop Excel installed"]
async fn excel_live_round_trip() {
    let marker = std::env::var("ASH_TEST_MARKER").unwrap();
    assert!(marker.starts_with("ash-excel-test-") && marker.len() >= 40);
    let args = json!({"document":std::env::var("ASH_TEST_DOCUMENT").unwrap(),"sheet":"AshFixture","range":"A1:C3"});
    round_trip(
        "ash.sheets@ash",
        "excel-live",
        "Excel.Application",
        "read_range",
        args,
        marker,
    )
    .await;
}

#[tokio::test]
#[ignore = "run scripts/test-office-live.ps1 with desktop PowerPoint installed"]
async fn powerpoint_live_round_trip() {
    let marker = std::env::var("ASH_TEST_MARKER").unwrap();
    assert!(marker.starts_with("ash-powerpoint-test-") && marker.len() >= 40);
    let args = json!({"document":std::env::var("ASH_TEST_DOCUMENT").unwrap()});
    round_trip(
        "ash.slides@ash",
        "powerpoint-live",
        "PowerPoint.Application",
        "read_presentation",
        args,
        marker,
    )
    .await;
}

async fn edit_and_read(
    client: &RmcpClient,
    id: &str,
    args: &Value,
    page: &Value,
    tool: &'static str,
    mut input: Value,
) -> Value {
    input["document"] = args["document"].clone();
    input["revision"] = page["revision"].clone();
    let result = call(client, tool, input.clone(), Some(id)).await;
    assert_eq!(
        result,
        json!({"kind":"applied","saved":false}),
        "{tool}: {result}"
    );
    assert_eq!(
        call(client, tool, input, Some(id)).await["kind"],
        "conflict"
    );
    let read = if args["sheet"].is_string() {
        "read_range"
    } else {
        "read_presentation"
    };
    let page = call(client, read, args.clone(), Some(id)).await;
    assert_eq!(page["kind"], "text", "after {tool}: {page}");
    page
}

fn content(page: &Value) -> Value {
    serde_json::from_str(page["content"].as_str().unwrap()).unwrap()
}

// Take a genuinely independent snapshot. A change made through the first
// session must be detected by the second native bridge, even on a first write.
async fn second_snapshot(client: &RmcpClient, tool: &'static str, args: &Value) -> (String, Value) {
    let connection = call(
        client,
        "document_provider",
        json!({"action":"connect"}),
        None,
    )
    .await;
    let id = connection["id"].as_str().unwrap();
    let bound = call(
        client,
        "document_provider",
        json!({"action":"bind","id":id}),
        None,
    )
    .await;
    assert_eq!(bound["kind"], "bound");
    let snapshot = call(client, tool, args.clone(), Some(id)).await;
    assert_eq!(snapshot["kind"], "text", "{snapshot}");
    (id.to_owned(), snapshot["revision"].clone())
}

async fn expect_conflict(
    client: &RmcpClient,
    second: (String, Value),
    tool: &'static str,
    mut input: Value,
) {
    let (id, revision) = second;
    input["revision"] = revision;
    let result = call(client, tool, input, Some(&id)).await;
    assert_eq!(result["kind"], "conflict", "{result}");
    let released = call(
        client,
        "document_provider",
        json!({"action":"disconnect","id":id}),
        None,
    )
    .await;
    assert_eq!(released["kind"], "disconnected");
}

async fn excel_edits(client: &RmcpClient, id: &str, args: &Value, read: &Value, marker: &str) {
    assert_eq!(
        content(read)["cells"][0]["value"],
        marker,
        "unexpected workbook"
    );
    let page = edit_and_read(
        client,
        id,
        args,
        read,
        "set_values",
        json!({"sheet":"AshFixture","range":"A1:C1","values":[["测试 🍐",12,30]]}),
    )
    .await;
    assert_eq!(content(&page)["cells"][0]["value"], "测试 🍐");
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "set_formula",
        json!({"sheet":"AshFixture","range":"B2","formula":"=SUM(B1:C1)"}),
    )
    .await;
    assert_eq!(content(&page)["cells"][3]["value"].as_f64(), Some(42.0));
    let second = second_snapshot(client, "read_range", args).await;
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "format_range",
        json!({"sheet":"AshFixture","range":"A1:C3","bold":true}),
    )
    .await;
    assert_eq!(page["details"]["style"]["bold"], true);
    expect_conflict(
        client,
        second,
        "format_range",
        json!({"document":args["document"],"sheet":"AshFixture","range":"A1:C3","bold":false}),
    )
    .await;
    let mut page = page;
    for (name, range, mut data) in [
        (
            "set_values",
            "A2:A3",
            json!({"values":[["=10+2"],["Plain"]]}),
        ),
        (
            "set_formulas",
            "B3:C3",
            json!({"formulas":[["=B1*2","=C1*2"]]}),
        ),
        ("clear_range", "B3:C3", json!({})),
        ("set_column_width", "A1:C1", json!({"width":16})),
        ("set_row_height", "A1:A3", json!({"height":22})),
        ("auto_fit_columns", "A1:C3", json!({})),
        ("auto_fit_rows", "A1:C3", json!({})),
        (
            "set_borders",
            "A1:C3",
            json!({"style":"grid","color":"#129844"}),
        ),
        ("set_vertical_alignment", "A1", json!({"align":"center"})),
        ("set_text_rotation", "A1", json!({"degrees":15})),
        ("clear_fill", "A1", json!({})),
        ("set_values", "C2:C3", json!({"values":[[8],[3]]})),
        (
            "sort_range",
            "C2:C3",
            json!({"column":1,"order":"ascending","header":false}),
        ),
    ] {
        data["sheet"] = args["sheet"].clone();
        data["range"] = json!(range);
        page = edit_and_read(client, id, args, &page, name, data).await;
        let view = content(&page);
        assert_eq!(view["cells"][3], json!({"address":"A2","value":"=10+2"}));
        if name == "set_formulas" {
            assert_eq!(view["cells"][7]["value"].as_f64(), Some(60.0));
        }
    }
    assert_eq!(content(&page)["cells"][5]["value"].as_f64(), Some(3.0));
    let rejected = call(
        client,
        "set_values",
        json!({
            "document":args["document"],"sheet":"AshFixture","range":"D1",
            "values":[[99]],"revision":page["revision"]
        }),
        Some(id),
    )
    .await;
    assert_eq!(rejected["kind"], "invalid", "{rejected}");
}

async fn powerpoint_image(client: &RmcpClient, id: &str, args: &Value, page: &Value) -> Value {
    // A 2:1 PNG in a taller frame must be centered, with no cropping.
    let input = json!({
        "slide":1,"left":360,"top":200,"width":120,"height":100,
        "png":"iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNUzuxgYGAAAAUNARa/vdbBAAAAAElFTkSuQmCC"
    });
    let mut rejected = input.clone();
    rejected["document"] = args["document"].clone();
    rejected["revision"] = page["revision"].clone();
    rejected["left"] = json!(4032);
    let result = call(client, "add_image", rejected, Some(id)).await;
    assert_eq!(result["kind"], "invalid", "{result}");
    let fresh = call(client, "read_presentation", args.clone(), Some(id)).await;
    assert_eq!(fresh["content"], page["content"]);
    let second = second_snapshot(client, "read_presentation", args).await;
    let next = edit_and_read(client, id, args, &fresh, "add_image", input.clone()).await;
    let mut stale = input;
    stale["document"] = args["document"].clone();
    expect_conflict(client, second, "add_image", stale).await;
    let slide = content(&next);
    assert_eq!(
        slide["shapeCount"],
        content(page)["shapeCount"].as_u64().unwrap() + 1
    );
    let image = slide["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["type"] == 13)
        .expect("embedded picture");
    assert!(image["shapeId"].as_u64().unwrap() > 0);
    for (field, expected) in [
        ("left", 360.),
        ("top", 220.),
        ("width", 120.),
        ("height", 60.),
    ] {
        assert!(
            (image[field].as_f64().unwrap() - expected).abs() < 0.01,
            "{image}"
        );
    }
    next
}

async fn powerpoint_edits(client: &RmcpClient, id: &str, args: &Value, read: &Value, marker: &str) {
    let slide = content(read);
    let shape = &slide["textShapes"][0];
    assert_eq!(shape["text"], marker, "unexpected presentation");
    let page = edit_and_read(
        client,
        id,
        args,
        read,
        "replace_text",
        json!({"slide":1,"shapeId":shape["shapeId"],"target":marker,"text":"已验证 🍐"}),
    )
    .await;
    assert_eq!(content(&page)["textShapes"][0]["text"], "已验证 🍐");
    let second = second_snapshot(client, "read_presentation", args).await;
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "format_text",
        json!({"slide":1,"shapeId":shape["shapeId"],"bold":true}),
    )
    .await;
    assert_eq!(content(&page)["textShapes"][0]["bold"], -1);
    expect_conflict(
        client,
        second,
        "format_text",
        json!({"document":args["document"],"slide":1,"shapeId":shape["shapeId"],"bold":false}),
    )
    .await;
    let mut page = page;
    for (tool, params) in [
        (
            "set_bullets",
            json!({"slide":1,"shapeId":shape["shapeId"],"enabled":true}),
        ),
        ("set_background", json!({"slide":1,"color":"#F2E7DF"})),
        ("restore_master_background", json!({"slide":1})),
        ("set_slide_hidden", json!({"slide":1,"hidden":true})),
        (
            "add_text_box",
            json!({"slide":1,"text":"Another","left":40,"top":100,"width":200,"height":50}),
        ),
        (
            "add_shape",
            json!({"slide":1,"shape":"ellipse","left":50,"top":160,"width":150,"height":45,"fill":"#1060AA"}),
        ),
    ] {
        page = edit_and_read(client, id, args, &page, tool, params).await;
    }
    let ellipse = content(&page)["objects"][0]["shapeId"].clone();
    for (tool, mut params) in [
        ("set_shape_fill", json!({"color":"#ABCDEF"})),
        ("set_shape_line", json!({"color":"#123456","weight":2})),
        ("set_shape_order", json!({"order":"back"})),
        ("rotate_shape", json!({"degrees":18})),
        (
            "move_shape",
            json!({"left":55,"top":130,"width":130,"height":44}),
        ),
    ] {
        params["slide"] = json!(1);
        params["shapeId"] = ellipse.clone();
        page = edit_and_read(client, id, args, &page, tool, params).await;
    }
    let page=edit_and_read(client,id,args,&page,"add_table",json!({"slide":1,"rows":[["Head","Value"],["A","11"]],"left":40,"top":220,"width":240,"height":120})).await;
    let table = content(&page)["objects"][1]["shapeId"].clone();
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "set_table_cell",
        json!({"slide":1,"shapeId":table,"row":2,"column":2,"text":"42"}),
    )
    .await;
    assert_eq!(content(&page)["objects"][1]["rows"][1][1], "42");
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "set_table_cell_fill",
        json!({"slide":1,"shapeId":table,"row":2,"column":2,"color":"#F2E7DF"}),
    )
    .await;
    let page = powerpoint_image(client, id, args, &page).await;
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "add_slide",
        json!({"title":"Second","body":"Live content"}),
    )
    .await;
    assert_eq!(page["details"]["slideCount"], 2);
    assert!(page["content"].as_str().unwrap().contains("Live content"));
    let page = edit_and_read(client, id, args, &page, "add_blank_slide", json!({})).await;
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "duplicate_slide",
        json!({"slide":3}),
    )
    .await;
    let page = edit_and_read(
        client,
        id,
        args,
        &page,
        "move_slide",
        json!({"slide":4,"position":3}),
    )
    .await;
    assert_eq!(page["details"]["slideCount"], 4);
}
