use super::*;

#[test]
fn directory_picker_lists_names_outside_the_current_workspace() {
    let directory = tempfile::tempdir().unwrap();
    let current = directory.path().join("current");
    let other = directory.path().join("other");
    std::fs::create_dir(&current).unwrap();
    std::fs::create_dir(&other).unwrap();
    std::fs::create_dir(other.join("project")).unwrap();
    std::fs::write(other.join("private.txt"), "content").unwrap();

    let request = serde_json::json!({ "path": other }).to_string();
    let listing: WebWorkspaceListResult =
        serde_json::from_str(&list_directories(&current, &request).unwrap()).unwrap();
    assert_eq!(listing.directories.len(), 1);
    assert_eq!(listing.directories[0].name, "project");
}

async fn workspace_control_fixture() -> (
    tempfile::TempDir,
    Arc<ProfileAppServerRegistry>,
    ConnectionOptions,
    Arc<AppServer>,
    Mutex<WebWorkspaceSession>,
) {
    let temporary = tempfile::tempdir().unwrap();
    let profile = temporary.path().join("profile");
    let root = temporary.path().join("first");
    std::fs::create_dir(&root).unwrap();
    let root = dunce::canonicalize(&root).unwrap();
    std::fs::create_dir(temporary.path().join("second")).unwrap();
    std::fs::write(root.join("team.ash-workspace"), "{}").unwrap();
    let options = ConnectionOptions::new(
        &profile,
        Some(root.clone()),
        GrantSource::HostConfiguration,
        None,
    );
    let registry = Arc::new(
        ProfileAppServerRegistry::open(options.clone(), crate::TEST_ADAPTERS)
            .await
            .unwrap(),
    );
    let server = registry.open_web_workspace(&options).await.unwrap();
    let id = server.browser_workspace_id(&root).await.unwrap();
    let session = Mutex::new(WebWorkspaceSession {
        current: WebWorkspaceState {
            id: id.clone(),
            configuration: None,
            folders: vec![WebWorkspaceFolder {
                id,
                path: dunce::canonicalize(root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
                name: None,
            }],
        },
        pending: None,
        completed: None,
    });
    (temporary, registry, options, server, session)
}

fn update_body(root: &Path, second: &Path, transaction: &str) -> String {
    serde_json::json!({ "operation": "apply", "transaction": transaction, "configuration": url::Url::from_file_path(root.join("team.ash-workspace")).unwrap(), "folders": [{ "path": root, "name": "First" }, { "path": second, "name": "Second" }], "approved": true }).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_control_requires_host_approval_and_rolls_back_without_touching_desktop()
{
    let (temporary, registry, options, server, session) = workspace_control_fixture().await;
    let root = options.dir_root().unwrap();
    let second = dunce::canonicalize(temporary.path().join("second")).unwrap();
    let cached = registry.server_for(options.clone()).await.unwrap();
    cached.browser_workspace_id(root).await.unwrap();
    assert!(cached.resolve_file_path(root).await.is_ok());
    assert!(!Arc::ptr_eq(&cached, &server));
    let active = tokio::sync::Mutex::new(true);
    let transaction = "11111111-1111-4111-8111-111111111111";
    let body = update_body(root, &second, transaction);
    let denied = update_workspace_state(&server, &session, &active, &body, async |_| false)
        .await
        .unwrap_err();
    assert_eq!(denied.kind(), io::ErrorKind::PermissionDenied);
    assert!(
        !server.web_workspace_authorizes_directory(
            &ash_file_access::Dir::open_local(&second).unwrap()
        )
    );
    let mut approvals = Vec::new();
    let next: WebWorkspaceState = serde_json::from_str(
        &update_workspace_state(&server, &session, &active, &body, async |path| {
            approvals.push(path.to_path_buf());
            true
        })
        .await
        .unwrap(),
    )
    .unwrap();
    assert_eq!(approvals, [second.clone()]);
    assert_eq!(next.folders.len(), 2);
    assert_eq!(session.lock().unwrap().current.folders.len(), 1);
    assert!(
        cached
            .resolve_file_path(&second.join("file.txt"))
            .await
            .is_err()
    );
    let retained = server
        .resolve_file_path(&second.join("file.txt"))
        .await
        .unwrap();
    let ash_app_server_protocol::protocol::fs::FsDirectoryTarget::Environment { dir_id } =
        retained.target
    else {
        panic!("root should have an environment target")
    };
    // A different transaction cannot replace unacknowledged authorization.
    let competing = update_body(root, &second, "22222222-2222-4222-8222-222222222222");
    assert_eq!(
        update_workspace_state(&server, &session, &active, &competing, async |_| true)
            .await
            .unwrap_err()
            .kind(),
        io::ErrorKind::WouldBlock
    );
    let rollback =
        serde_json::json!({ "operation": "finish", "transaction": transaction, "accepted": false })
            .to_string();
    update_workspace_state(&server, &session, &active, &rollback, async |_| {
        panic!("rollback does not prompt")
    })
    .await
    .unwrap();
    assert!(
        server
            .resolve_file_path(&second.join("file.txt"))
            .await
            .is_err()
    );
    assert!(!dir_id.is_empty());
    assert_eq!(session.lock().unwrap().current.folders.len(), 1);
    assert!(cached.resolve_file_path(root).await.is_ok());
    update_workspace_state(
        &server,
        &session,
        &active,
        &rollback,
        async |_| unreachable!(),
    )
    .await
    .unwrap();
    let opposite =
        serde_json::json!({ "operation": "finish", "transaction": transaction, "accepted": true })
            .to_string();
    assert_eq!(
        update_workspace_state(
            &server,
            &session,
            &active,
            &opposite,
            async |_| unreachable!()
        )
        .await
        .unwrap_err()
        .kind(),
        io::ErrorKind::WouldBlock
    );
    server.close_web_workspace();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_close_during_host_approval_rejects_the_late_result() {
    let (temporary, _registry, options, server, session) = workspace_control_fixture().await;
    let body = update_body(
        options.dir_root().unwrap(),
        &temporary.path().join("second"),
        "33333333-3333-4333-8333-333333333333",
    );
    let active = Arc::new(tokio::sync::Mutex::new(true));
    let result = update_workspace_state(&server, &session, &active, &body, async |_| {
        *active.lock().await = false;
        server.close_web_workspace();
        true
    })
    .await;
    assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
    assert!(
        server
            .resolve_file_path(&temporary.path().join("second/file.txt"))
            .await
            .is_err()
    );
}

async fn workspace_rpc(
    server: &AppServer,
    method: &str,
    params: serde_json::Value,
) -> serde_json::Value {
    let mut connection = server.connection();
    let initialize = serde_json::json!({"jsonrpc":"2.0", "id":1,"method":"initialize","params":{"clientInfo":{"name":"web-native-test","version":"1"}}});
    let initialized: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(&mut connection, &initialize.to_string())
            .await,
    )
    .unwrap();
    assert!(initialized.get("error").is_none(), "{initialized}");
    let request = serde_json::json!({"jsonrpc":"2.0","id":2,"method":method,"params":params});
    let result = serde_json::from_str(
        &server
            .handle_json(&mut connection, &request.to_string())
            .await,
    )
    .unwrap();
    server.close_connection(connection).await;
    result
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_web_approval_grants_session_file_writes_without_persisting_trust() {
    let (temporary, registry, options, server, session) = workspace_control_fixture().await;
    let second = dunce::canonicalize(temporary.path().join("second")).unwrap();
    let body = update_body(
        options.dir_root().unwrap(),
        &second,
        "44444444-4444-4444-8444-444444444444",
    );
    update_workspace_state(
        &server,
        &session,
        &tokio::sync::Mutex::new(true),
        &body,
        async |_| true,
    )
    .await
    .unwrap();
    let route = server
        .resolve_file_path(&second.join("saved.txt"))
        .await
        .unwrap();
    let ash_app_server_protocol::protocol::fs::FsDirectoryTarget::Environment { dir_id } =
        route.target
    else {
        panic!("native root must have an environment proof")
    };
    let write = workspace_rpc(
        &server,
        "fs/writeFile",
        serde_json::json!({"dirId":dir_id,"path":"saved.txt","content":"native approval"}),
    )
    .await;
    assert!(write.get("error").is_none(), "{write}");
    assert_eq!(
        std::fs::read(second.join("saved.txt")).unwrap(),
        b"native approval"
    );
    let config = server.config.as_ref().unwrap().read_snapshot().unwrap();
    assert!(
        config
            .values
            .directory_grants
            .explicit_permissions_for(&ash_file_access::Dir::open_local(&second).unwrap().id())
            .is_none()
    );
    let cached = registry
        .server_for(ConnectionOptions::new(
            options.profile_root(),
            Some(second.clone()),
            GrantSource::UserConfig,
            None,
        ))
        .await
        .unwrap();
    assert!(
        workspace_rpc(
            &cached,
            "fs/writeFile",
            serde_json::json!({"path":"desktop.txt","content":"no session grant"})
        )
        .await
        .get("error")
        .is_some()
    );
    server.close_web_workspace();
    assert!(
        workspace_rpc(
            &server,
            "fs/writeFile",
            serde_json::json!({"dirId":dir_id,"path":"closed.txt","content":"closed"})
        )
        .await
        .get("error")
        .is_some()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_web_open_installs_only_the_approved_proof_before_startup() {
    let (temporary, registry, options, server, _session) = workspace_control_fixture().await;
    let second = dunce::canonicalize(temporary.path().join("second")).unwrap();
    let directory = ash_file_access::Dir::open_local(&second).unwrap();
    let grant = server.approve_web_directory(directory).unwrap();
    let selected = ConnectionOptions::new(
        options.profile_root(),
        Some(second.clone()),
        GrantSource::UserConfig,
        None,
    );
    let revision = server
        .config
        .as_ref()
        .unwrap()
        .read_snapshot()
        .unwrap()
        .revision;
    let opened = registry
        .open_native_web_workspace(&selected, grant, revision)
        .await
        .unwrap();
    let id = opened.browser_workspace_id(&second).await.unwrap();
    let permissions = workspace_rpc(&opened, "env/dir/read", serde_json::json!({"dirId":id})).await;
    assert!(
        permissions["result"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("writeFiles"))
    );
    assert!(
        !permissions["result"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("executeCommands"))
    );
    let saved = workspace_rpc(
        &opened,
        "fs/writeFile",
        serde_json::json!({"dirId":id,"path":"opened.txt","content":"native open"}),
    )
    .await;
    assert!(saved.get("error").is_none(), "{saved}");
    assert_eq!(
        std::fs::read(second.join("opened.txt")).unwrap(),
        b"native open"
    );
    assert!(
        opened
            .config
            .as_ref()
            .unwrap()
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .entries
            .is_empty()
    );
    opened.close_web_workspace();
    let directory = ash_file_access::Dir::open_local(&second).unwrap();
    let stale = server.approve_web_directory(directory.clone()).unwrap();
    let config = server.config.as_ref().unwrap();
    let readonly = config
        .apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new("open-readonly").unwrap(),
            expected_revision: revision,
            command: ash_config::UserConfigCommand::SetDirectoryGrant {
                dir: directory.id(),
                permissions: ash_file_access::Permissions::new([
                    ash_file_access::Permission::ReadFiles,
                    ash_file_access::Permission::BrowseFiles,
                ]),
                display_path: None,
            },
        })
        .unwrap();
    config
        .apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new("open-forget").unwrap(),
            expected_revision: readonly.revision,
            command: ash_config::UserConfigCommand::ForgetDirectoryGrant {
                dir: directory.id(),
            },
        })
        .unwrap();
    let opened = registry
        .open_native_web_workspace(&selected, stale, revision)
        .await
        .unwrap();
    let saved = workspace_rpc(
        &opened,
        "fs/writeFile",
        serde_json::json!({"path":"stale-open.txt","content":"must not revive consent"}),
    )
    .await;
    assert!(saved.get("error").is_some(), "{saved}");
    assert!(!second.join("stale-open.txt").exists());
    opened.close_web_workspace();
}
