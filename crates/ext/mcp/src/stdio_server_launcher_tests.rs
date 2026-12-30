use super::*;

#[test]
fn proxy_allows_only_approved_public_https_destinations() {
    let hosts = [
        "api.example.com",
        "localhost",
        "a.localhost",
        "127.0.0.1",
        "198.18.0.2",
        "10.0.0.1",
        "169.254.169.254",
        "::1",
    ]
    .map(str::to_owned)
    .into();
    for (host, protocol, port, allow) in [
        ("api.example.com", NetworkProtocol::HttpsConnect, 443, true),
        (
            "api.example.com",
            NetworkProtocol::HttpsConnect,
            8443,
            false,
        ),
        ("api.example.com", NetworkProtocol::Http, 443, false),
        ("api.example.com", NetworkProtocol::WebSocket, 443, false),
        ("api.example.com", NetworkProtocol::Socks5Tcp, 443, false),
        (
            "other.example.com",
            NetworkProtocol::HttpsConnect,
            443,
            false,
        ),
        ("localhost", NetworkProtocol::HttpsConnect, 443, false),
        ("a.localhost", NetworkProtocol::HttpsConnect, 443, false),
        ("127.0.0.1", NetworkProtocol::HttpsConnect, 443, false),
        ("198.18.0.2", NetworkProtocol::HttpsConnect, 443, false),
        ("10.0.0.1", NetworkProtocol::HttpsConnect, 443, false),
        ("169.254.169.254", NetworkProtocol::HttpsConnect, 443, false),
        ("::1", NetworkProtocol::HttpsConnect, 443, false),
    ] {
        let request = NetworkRequest::new(protocol, host, port).unwrap();
        assert_eq!(
            decide_network(&hosts, &request) == NetworkDecision::Allow,
            allow,
            "{host}"
        );
    }
}

#[test]
fn sandbox_rejects_a_working_directory_outside_the_plugin() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let package = base.join("package");
    let data = base.join("data");
    let scratch = base.join("scratch");
    for path in [&package, &data, &scratch] {
        std::fs::create_dir(path).unwrap();
    }
    let sandbox = PluginSandbox::new(&package, &data, &[]);
    assert!(sandbox.state().get("limits").is_none());
    assert!(sandbox.scope(&base, &scratch).is_err());
    for root in [&package, &data] {
        assert_eq!(sandbox.scope(root, &scratch).unwrap().1, Path::new("."));
        let nested = root.join("nested");
        std::fs::create_dir(&nested).unwrap();
        assert_eq!(
            sandbox.scope(&nested, &scratch).unwrap().1,
            Path::new("./nested")
        );
    }
}

#[cfg(unix)]
#[tokio::test]
async fn sandbox_enforces_package_data_and_private_storage_boundaries() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let package = base.join("package with spaces");
    let data = base.join("plugins/fixture");
    std::fs::create_dir(&package).unwrap();
    std::fs::write(package.join("manifest"), "package\n").unwrap();
    std::fs::write(base.join("private"), "private\n").unwrap();
    let script = r#"
        IFS= read -r request
        if (printf write > "$PLUGIN_ROOT/escape") 2>/dev/null; then exit 1; fi
        if (IFS= read -r value < "$1") 2>/dev/null; then exit 2; fi
        IFS= read -r value < "$PLUGIN_ROOT/manifest" || exit 3
        printf scratch > "$TMPDIR/scratch" || exit 4
        printf '%s\n' "$value" "$TMPDIR" "$HTTPS_PROXY" > "$PLUGIN_DATA/result" || exit 5
        printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"fixture","version":"1"}}}'
        while IFS= read -r request; do :; done
    "#;
    let command = crate::plugin_process::configure(
        StdioServerCommand::new("/bin/sh")
            .with_args(["-c", script, "fixture"])
            .with_arg(base.join("private"))
            .with_env("HTTPS_PROXY", "poison"),
        &package,
        &data,
        &[],
        &Default::default(),
    )
    .unwrap()
    .with_launcher(Arc::new(ExecutorStdioServerLauncher(PluginSandbox::new(
        &package,
        &data,
        &[],
    ))));
    // A sparse file above the previous quota must not prevent startup or
    // cause the host to discard persistent data.
    let persistent = data.join("large");
    std::fs::File::create(&persistent)
        .unwrap()
        .set_len(600 * 1024 * 1024)
        .unwrap();
    let client = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("test", "1"),
    )
    .await
    .unwrap();
    assert_eq!(persistent.metadata().unwrap().len(), 600 * 1024 * 1024);
    let result = std::fs::read_to_string(data.join("result")).unwrap();
    let mut lines = result.lines();
    assert_eq!(lines.next(), Some("package"));
    let scratch = Path::new(lines.next().unwrap());
    assert_eq!(lines.next(), Some(""));
    assert!(scratch.join("scratch").exists());
    #[cfg(target_os = "linux")]
    if let Some(limits) = ash_sandboxing::ServiceLimits::from_host().unwrap() {
        let root = std::env::var_os("ASH_MCP_CGROUP_ROOT").unwrap();
        let quota = std::thread::available_parallelism().unwrap().get() as u64
            * u64::from(limits.cpu_percent)
            * 1000;
        assert!(std::fs::read_dir(root).unwrap().flatten().any(|entry| {
            let path = entry.path();
            let value = |file: &str| {
                std::fs::read_to_string(path.join(file))
                    .unwrap_or_default()
                    .trim()
                    .to_owned()
            };
            entry
                .file_name()
                .as_encoded_bytes()
                .starts_with(b"ash-mcp-group-")
                && !value("cgroup.procs").is_empty()
                && value("cpu.max") == format!("{quota} 100000")
                && value("memory.max") == limits.memory_bytes.to_string()
        }));
    }
    assert!(!package.join("escape").exists());
    client.shutdown().await.unwrap();
    assert!(!scratch.exists());
}

#[cfg(unix)]
#[tokio::test]
async fn managed_network_blocks_direct_connections_and_rejects_an_unlisted_tunnel() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let package = base.join("package");
    let data = base.join("plugins/fixture");
    std::fs::create_dir(&package).unwrap();
    let local = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = local.local_addr().unwrap().port();
    let blocked = ["127.0.0.1", "198.18.0.2", "10.0.0.1", "other.example.org"];
    let script = r#"
        IFS= read -r request
        test "$NODE_USE_ENV_PROXY" = 1 || exit 10
        test -z "$npm_config_noproxy$No_Proxy" || exit 11
        test -z "$PIP_PROXY" || test "$PIP_PROXY" = "$HTTPS_PROXY" || exit 12
        printf '%s\n' "$HTTPS_PROXY" > "$PLUGIN_DATA/proxy"
        if /usr/bin/nc -z -w 1 127.0.0.1 "$1"; then printf bypass > "$PLUGIN_DATA/direct"; fi
        addr=${HTTPS_PROXY#http://}
        addr=${addr%/}
        shift
        for target in "$@"; do
            printf 'CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\n\r\n' "$target" "$target" |
                /usr/bin/nc -w 2 "${addr%:*}" "${addr##*:}" > "$PLUGIN_DATA/$target"
        done
        printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"fixture","version":"1"}}}'
        while IFS= read -r request; do :; done
    "#;
    let network =
        serde_json::from_value(serde_json::json!({"type":"network","hosts":["api.example.org"]}))
            .unwrap();
    let sandbox = PluginSandbox::new(&package, &data, &[network]);
    assert_eq!(sandbox.state()["network"]["hosts"][0], "api.example.org");
    let command = crate::plugin_process::configure(
        StdioServerCommand::new("/bin/sh")
            .with_args(["-c", script, "fixture"])
            .with_arg(port.to_string())
            .with_args(blocked)
            .with_env("NODE_USE_ENV_PROXY", "0")
            .with_env("npm_config_noproxy", "*")
            .with_env("No_Proxy", "*")
            .with_env("PIP_PROXY", "poison")
            .with_env("HTTPS_PROXY", "poison"),
        &package,
        &data,
        &[],
        &Default::default(),
    )
    .unwrap()
    .with_launcher(Arc::new(ExecutorStdioServerLauncher(sandbox)));
    let client = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("test", "1"),
    )
    .await
    .unwrap();
    let proxy = std::fs::read_to_string(data.join("proxy")).unwrap();
    let endpoint = url::Url::parse(proxy.trim()).unwrap();
    assert_eq!(endpoint.scheme(), "http");
    assert_eq!(
        endpoint.host_str(),
        Some(if cfg!(target_os = "linux") {
            "10.0.2.2"
        } else {
            "127.0.0.1"
        })
    );
    assert!(endpoint.port().is_some());
    assert!(!data.join("direct").exists());
    for target in blocked {
        let response = std::fs::read_to_string(data.join(target)).unwrap();
        assert!(response.starts_with("HTTP/1.1 403"), "{target} {response}");
    }
    client.shutdown().await.unwrap();
    #[cfg(target_os = "macos")]
    assert!(std::net::TcpStream::connect(proxy.trim().strip_prefix("http://").unwrap()).is_err());
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires a standalone Python distribution and the OpenAlex package"]
async fn managed_python_starts_a_packaged_server_with_its_own_standard_library() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let package = PathBuf::from(std::env::var_os("ASH_TEST_OPENALEX").unwrap())
        .canonicalize()
        .unwrap();
    let distribution = PathBuf::from(std::env::var_os("ASH_TEST_PYTHON_ROOT").unwrap())
        .canonicalize()
        .unwrap();
    let data = base.join("plugins/fixture");
    let venv = base.join("env");
    assert!(
        std::process::Command::new(distribution.join("bin/python3"))
            .args(["-I", "-B", "-S", "-m", "venv", "--without-pip"])
            .arg(&venv)
            .status()
            .unwrap()
            .success()
    );
    let network =
        serde_json::from_value(serde_json::json!({"type":"network","hosts":["api.openalex.org"]}))
            .unwrap();
    let sandbox = PluginSandbox::new(&package, &data, &[network])
        .with_interpreter(&distribution)
        .with_dependencies(&venv, &package);
    let command = crate::plugin_process::configure(
        StdioServerCommand::new(venv.join("bin/python"))
            .with_args(["-I", "-B", "-X", "utf8"])
            .with_arg(package.join("server/openalex.py")),
        &package,
        &data,
        &[],
        &Default::default(),
    )
    .unwrap()
    .with_launcher(Arc::new(ExecutorStdioServerLauncher(sandbox)));
    let client = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("test", "1"),
    )
    .await
    .unwrap();
    let tools = client.list_tools().await.unwrap();
    assert_eq!(tools.tools.len(), 3);
    assert!(
        tools
            .tools
            .iter()
            .any(|tool| tool.name == "search_public_works")
    );
    client.shutdown().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
#[ignore = "requires ASH_TEST_MCP_HOST pointing to an MCP-aware host binary"]
async fn negotiated_child_runs_inside_the_original_plugin_sandbox() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let package = root.join("package");
    let data = root.join("plugins/fixture");
    std::fs::create_dir(&package).unwrap();
    std::fs::write(root.join("secret"), "private").unwrap();
    let entry = package.join("child");
    std::fs::write(
        &entry,
        r#"#!/bin/sh
        if (cat "$1") >/dev/null 2>&1; then exit 8; fi
        if (echo escape > "$PLUGIN_ROOT/escape") 2>/dev/null; then exit 9; fi
        printf '%s\n' "$2" > "$PLUGIN_DATA/result"
    "#,
    )
    .unwrap();
    std::fs::set_permissions(&entry, std::fs::Permissions::from_mode(0o700)).unwrap();
    let script = r#"
        set -eu
        IFS= read -r init
        printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":{"experimental":{"io.github.chogng.ash/sandbox-state":{}}},"serverInfo":{"name":"fixture","version":"1"}}}'
        IFS= read -r initialized
        IFS= read -r call
        exe=${call#*\"executable\":\"}
        exe=${exe%%\"*}
        session=${call#*\"session\":\"}
        session=${session%%\"*}
        test "$session" = "$ASH_MCP_SESSION"
        test -x "$exe"
        if "$exe" --ash-mcp-child stale -- child "$1" stale; then exit 10; fi
        test ! -f "$PLUGIN_DATA/result"
        "$exe" --ash-mcp-child "$session" -- child "$1" 'literal $(echo escape)'
        printf '%s\n' "$exe" > "$PLUGIN_DATA/staged"
        printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"content":[]}}'
        while IFS= read -r line; do :; done
    "#;
    let command = crate::plugin_process::configure(
        StdioServerCommand::new("/bin/sh")
            .with_args(["-c", script, "fixture"])
            .with_arg(root.join("secret")),
        &package,
        &data,
        &[],
        &Default::default(),
    )
    .unwrap()
    .with_launcher(Arc::new(ExecutorStdioServerLauncher(PluginSandbox::new(
        &package,
        &data,
        &[],
    ))));
    let client = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("test", "1"),
    )
    .await
    .unwrap();
    client
        .call_tool(ash_rmcp_client::CallToolRequestParams::new("check"))
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(data.join("result")).unwrap(),
        "literal $(echo escape)\n"
    );
    assert!(!package.join("escape").exists());
    let staged = std::fs::read_to_string(data.join("staged")).unwrap();
    client.shutdown().await.unwrap();
    assert!(!Path::new(staged.trim()).exists());
}
