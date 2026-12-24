use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_tools_require_host_authority_and_only_accept_product_selections() {
    let home = tempfile::tempdir().unwrap();
    let server =
        crate::tests::server()
            .await
            .with_home(std::sync::Arc::new(ash_home::AshHome::new(
                ash_utils_absolute_path::AbsolutePathBuf::try_from(home.path()).unwrap(),
            )));
    let mut client = server.connection();
    crate::tests::initialize(&server, &mut client).await;
    assert_eq!(
        server.agent_tools(&client, None).await.unwrap_err().code,
        -32073
    );
    let mut host = server.product_host_connection();
    crate::tests::initialize(&server, &mut host).await;
    let mut id = 10;
    let mut call = async |method: &str, params: serde_json::Value| -> serde_json::Value {
        id += 1;
        serde_json::from_str(
            &server
                .handle_json(
                    &mut host,
                    &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
                )
                .await,
        )
        .unwrap()
    };
    let listed = call("agentTools/list", json!({})).await;
    let tools = listed["result"]["tools"]
        .as_array()
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(tools.len(), 2);
    assert!(
        tools
            .iter()
            .all(|t| t["state"] == "missing" || t["state"] == "unsupported")
    );
    assert_eq!(
        call(
            "agentTools/update",
            json!({"operation":"repair","runtime":"node","url":"https://example.org"})
        )
        .await["error"]["code"],
        -32602
    );
    assert_eq!(
        call(
            "agentTools/update",
            json!({"operation":"repair","runtime":"shell"})
        )
        .await["error"]["code"],
        -32602
    );
    for operation in ["install", "installOffline", "remove"] {
        assert_eq!(
            call(
                "agentTools/update",
                json!({"runtime":"python", "operation":operation})
            )
            .await["error"]["code"],
            -32602
        );
    }
    if tools[1]["state"] == "missing" {
        assert_eq!(tools[1]["sources"].as_array().unwrap().len(), 1);
        assert!(
            tools[1]["sources"][0]
                .as_str()
                .unwrap()
                .starts_with("https://github.com/chogng/ash-agent-tools/releases/tag/v")
        );
    }
    let checked = call(
        "agentTools/update",
        json!({"runtime":"node","operation":"check"}),
    )
    .await;
    if tools[0]["state"] == "missing" {
        assert_eq!(checked["result"], listed["result"]);
    }
    assert!(!home.path().join("capabilities/agent-node").exists());
}
