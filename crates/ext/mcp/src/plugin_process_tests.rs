use super::*;

#[test]
fn substitutions_are_exact_and_non_recursive() {
    assert_eq!(
        expand(
            "${PLUGIN_ROOT}/${PLUGIN_DATA}/${PLUGIN_ROOT}/$HOME",
            Path::new("${PLUGIN_DATA}"),
            Path::new("cache")
        ),
        OsString::from("${PLUGIN_DATA}/cache/${PLUGIN_DATA}/$HOME")
    );
}

#[test]
fn data_survives_upgrades_and_working_directory_cannot_escape() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let data = base.join("plugin-data/example");
    let launch = |version: &str, cwd: &str| {
        let root = base.join(version);
        std::fs::create_dir_all(root.join("server")).unwrap();
        configure(
            StdioServerCommand::new("fixture"),
            &root,
            &data,
            &[],
            &AgentStdioOptions {
                cwd: Some(cwd.into()),
                ..Default::default()
            },
        )
    };
    assert_eq!(
        launch("v1", "./server").unwrap().current_dir(),
        Some(base.join("v1/server").as_path())
    );
    #[cfg(windows)]
    assert_eq!(
        launch("v1", "./server")
            .unwrap()
            .environment()
            .get(std::ffi::OsStr::new("LOCALAPPDATA")),
        std::env::var_os("LOCALAPPDATA").as_ref()
    );
    std::fs::write(data.join("state"), "saved").unwrap();
    assert_eq!(
        launch("v2", "${PLUGIN_DATA}").unwrap().current_dir(),
        Some(data.as_path())
    );
    assert_eq!(
        std::fs::read_to_string(data.join("state")).unwrap(),
        "saved"
    );
    assert!(launch("v2", "${PLUGIN_ROOT}/../v1").is_err());
    assert!(launch("v2", "${PLUGIN_DATA}/..").is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&base, data.join("escape")).unwrap();
        assert!(launch("v2", "${PLUGIN_DATA}/escape").is_err());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn real_stdio_receives_only_public_configuration_and_host_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let data = base.join("plugin-data/example");
    let root = base.join("package with spaces");
    std::fs::create_dir(&root).unwrap();
    let script = r#"
        read -r request
        printf '%s\n' "$PLUGIN_ROOT" "$PLUGIN_DATA" "$CONFIG" "$1" "$PWD" "$CARGO_MANIFEST_DIR" > "$PLUGIN_DATA/seen"
        printf '%s\n' '{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"fixture","version":"1"}}}'
        cat >/dev/null
    "#;
    let command = configure(
        StdioServerCommand::new("/bin/sh").with_args(["-c", script, "fixture"]),
        &root,
        &data,
        &["${PLUGIN_ROOT}/file name".into()],
        &AgentStdioOptions {
            env: [("CONFIG".into(), "${PLUGIN_DATA}/config".into())].into(),
            cwd: Some("${PLUGIN_DATA}".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let _client = ash_rmcp_client::RmcpClient::connect_stdio(
        command,
        ash_rmcp_client::RmcpClientOptions::new("test", "1"),
    )
    .await
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(data.join("seen")).unwrap(),
        format!(
            "{root}\n{data}\n{data}/config\n{root}/file name\n{data}\n\n",
            root = root.display(),
            data = data.display()
        )
    );
}
