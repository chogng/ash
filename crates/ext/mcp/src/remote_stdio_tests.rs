use super::*;

#[test]
fn routes_require_full_ids_and_cannot_redirect_user_commands() {
    assert!(Placement::parse(r#"{"review":"review-host"}"#, &[]).is_err());
    assert!(Placement::parse(r#"{"user:mcp:review":"bad id"}"#, &[]).is_err());
    let placement = Placement::parse(r#"{"user:mcp:review":"review-host"}"#, &[]).unwrap();
    let server = McpServerId::new("user:mcp:review").unwrap();
    let definition = McpServerDefinition::new(
        server.clone(),
        "Review",
        McpServerTransport::Stdio(StdioServerCommand::new("local")),
    )
    .unwrap();
    let mut authorities = BTreeMap::from([(
        server,
        McpInvocationAuthority {
            display_name: "Review".into(),
            transport: McpInvocationTransport::Stdio {
                executable: "local".into(),
            },
            connector_fence: None,
            runtime_fence: None,
        },
    )]);
    assert!(
        placement
            .apply(&mut [definition], &mut authorities)
            .is_err()
    );
}

#[tokio::test]
async fn missing_executor_never_launches_here() {
    let command = StdioServerCommand::new("must-not-run").with_launcher(Arc::new(RemoteLauncher {
        id: "absent".into(),
        environment: None,
    }));
    let error = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("fixture", "1"),
    )
    .await
    .err()
    .unwrap();
    assert!(
        error.to_string().contains("executor unavailable"),
        "{error}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn authenticated_executor_syncs_the_full_package_into_an_isolated_cache() {
    use exec_server::ExecClient;
    use exec_server::ExecListener;
    use exec_server::LocalEnvironment;
    use exec_server::RemoteEndpoint;
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let local = base.join("local");
    let remote = base.join("remote");
    std::fs::create_dir(&remote).unwrap();
    {
        let root = &local;
        std::fs::create_dir(root).unwrap();
        let path = root.join("entry");
        std::fs::write(&path,r#"#!/bin/sh
        IFS= read -r init
        [ "$PWD" = "$PLUGIN_ROOT" ] || exit 3
        [ -z "$HOST_SECRET" ] || exit 4
        IFS= read -r version < "$PLUGIN_ROOT/lib/executor" || exit 5
        [ ! -f "$PLUGIN_ROOT/workspace" ] || exit 7
        [ -z "$PLUGIN_DATA" ] || exit 8
        if (echo illegal > "$PLUGIN_ROOT/escape") 2>/dev/null; then exit 6; fi
        printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"executor","version":"'"$version"'"}}}'
        IFS= read -r initialized
        IFS= read -r list
        printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}'
        while IFS= read -r line; do :; done
        "#).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    std::fs::create_dir(local.join("lib")).unwrap();
    std::fs::write(local.join("lib/executor"), b"1\n").unwrap();
    std::fs::write(remote.join("workspace"), b"must stay hidden").unwrap();
    let backend =
        exec_server::LocalSandbox::new(ash_install_context::InstallContext::current()).build();
    let host = Arc::new(
        LocalEnvironment::open(
            "fixture".into(),
            &remote,
            FileAccess::ReadOnly,
            exec_server_protocol::NetworkAccess::Denied,
            Arc::new(backend),
        )
        .unwrap(),
    );
    let token = "4".repeat(64);
    let listener =
        ExecListener::bind("127.0.0.1:0".parse().unwrap(), &token, host.clone()).unwrap();
    let client =
        ExecClient::connect(RemoteEndpoint::new(listener.address(), token).unwrap()).unwrap();
    struct Package;
    #[async_trait::async_trait]
    impl crate::RuntimeInvocationFence for Package {
        fn package_tool_set(&self) -> Option<&str> {
            Some("review")
        }
        fn authorizes(&self) -> bool {
            true
        }
        async fn acquire(&self) -> Option<Box<dyn crate::RuntimeInvocationLease>> {
            None
        }
    }
    let placement = Placement::parse(
        r#"{"marketplace:ash.review@ash:mcp:review":"fixture"}"#,
        &[ExecutionEnvironment::Remote(client)],
    )
    .unwrap();
    let server = McpServerId::new("marketplace:ash.review@ash:mcp:review").unwrap();
    let mut authorities = BTreeMap::from([(
        server.clone(),
        McpInvocationAuthority {
            display_name: "Review".into(),
            transport: McpInvocationTransport::Stdio {
                executable: "entry".into(),
            },
            connector_fence: None,
            runtime_fence: Some(Arc::new(Package)),
        },
    )]);
    let command = StdioServerCommand::new(local.join("entry"))
        .with_current_dir(&local)
        .with_env("PLUGIN_ROOT", &local);
    let mut definitions =
        [
            McpServerDefinition::new(server.clone(), "Review", McpServerTransport::Stdio(command))
                .unwrap(),
        ];
    placement.apply(&mut definitions, &mut authorities).unwrap();
    assert!(
        matches!(&authorities[&server].transport, McpInvocationTransport::Executor {
        environment, incarnation
    } if environment == "fixture" && incarnation == &host.info().incarnation)
    );
    let McpServerTransport::Stdio(command) = definitions[0].transport() else {
        panic!()
    };
    let command = command.clone();
    let options = || ash_rmcp_client::RmcpClientOptions::new("fixture", "1");
    let secret = command.clone().with_env("HOST_SECRET", "do not forward");
    assert!(
        ash_rmcp_client::RmcpClient::connect_stdio(secret, options())
            .await
            .is_err()
    );
    assert!(!host.has_active_processes().unwrap());
    let connected = ash_rmcp_client::RmcpClient::connect_stdio(command.clone(), options())
        .await
        .unwrap();
    assert_eq!(connected.server_info().server_info.version, "1");
    assert!(connected.list_tools().await.unwrap().tools.is_empty());
    connected.shutdown().await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(6), async {
        while host.has_active_processes().unwrap() {
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    assert!(!remote.join("entry").exists());
    assert!(!remote.join("lib").exists());
    std::fs::write(local.join("lib/executor"), b"2\n").unwrap();
    let updated = ash_rmcp_client::RmcpClient::connect_stdio(command, options())
        .await
        .unwrap();
    assert_eq!(updated.server_info().server_info.version, "2");
    assert!(updated.list_tools().await.unwrap().tools.is_empty());
    updated.shutdown().await.unwrap();
    assert!(!remote.join("escape").exists());
}
