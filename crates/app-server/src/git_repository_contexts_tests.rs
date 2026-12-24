use super::*;
use crate::server::DirGrantPolicy;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use serde_json::json;

fn initialize_repository(root: &std::path::Path, branch: &str, remote: &str) {
    std::fs::create_dir_all(root).unwrap();
    for args in [
        vec!["init", "-b", branch],
        vec!["remote", "add", "origin", remote],
    ] {
        let output = std::process::Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn draft_worktree_watch_observes_detached_checkouts_and_retires_on_revocation() {
    let directories = tempfile::tempdir().unwrap();
    let repo = directories.path().join("draft");
    initialize_repository(&repo, "draft-main", "https://example.invalid/draft.git");
    let git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(&repo)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{:?}", output.stderr);
    };
    git(&[
        "-c",
        "user.name=Ash Test",
        "-c",
        "user.email=ash@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "initial",
    ]);
    let config = Arc::new(ConfigStore::open(&directories.path().join("state.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_ephemeral_environment_state()
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"draft-watch-fixture","version":"1"},"capabilities":{"directoryGrantsHost":{"version":1}}
        }}),
    ).await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let watch = |id| json!({"jsonrpc":"2.0","id":id,"method":"git/worktree/watch","params":{"sourcePath":repo,"watchId":"draft-watch"}});
    let denied = call(&server, &mut connection, watch(2)).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");
    let grant = |id, command_id, permissions| {
        json!({"jsonrpc":"2.0","id":id,"method":"config/directoryGrants/set","params":{
            "commandId":command_id,"expectedRevision":config.read_snapshot().unwrap().revision,"path":repo,"permissions":permissions
        }})
    };
    let granted = call(
        &server,
        &mut connection,
        grant(3, "grant-watch", vec!["watchFiles", "inspectRepository"]),
    )
    .await;
    assert!(granted.get("error").is_none(), "{granted}");
    let armed = call(&server, &mut connection, watch(4)).await;
    assert!(armed.get("error").is_none(), "{armed}");
    let wait_for_watch = |connection: &mut _, watching| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            for raw in server.drain_notifications(connection) {
                let event: serde_json::Value = serde_json::from_str(&raw).unwrap();
                if event["method"] == "git/worktree/changed"
                    && event["params"] == json!({"watchId":"draft-watch","watching":watching})
                {
                    return;
                }
            }
            assert!(
                std::time::Instant::now() < deadline,
                "missing draft worktree watch event: {watching}"
            );
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
    };
    let checkout = directories.path().join("detached");
    git(&["worktree", "add", "--detach", checkout.to_str().unwrap()]);
    wait_for_watch(&mut connection, true);
    let revoked = call(
        &server,
        &mut connection,
        grant(5, "revoke-watch", vec!["inspectRepository"]),
    )
    .await;
    assert!(revoked.get("error").is_none(), "{revoked}");
    wait_for_watch(&mut connection, false);
    let released = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":6,"method":"git/worktree/unwatch","params":{"watchId":"draft-watch"}}),
    ).await;
    assert!(released.get("error").is_none(), "{released}");
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn historical_session_repository_contexts_use_its_grant_without_environment_fallback() {
    let directories = tempfile::tempdir().unwrap();
    let primary = directories.path().join("primary");
    let history = directories.path().join("history");
    initialize_repository(&primary, "primary", "https://github.com/primary/wrong.git");
    initialize_repository(
        &history,
        "history",
        "https://token@github.com/historical/right.git",
    );
    initialize_repository(
        &history.join("nested"),
        "nested",
        "git@github.com:nested/second.git",
    );
    let server = server()
        .await
        .with_ephemeral_environment_state()
        .with_local_environment_host(
            None,
            DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration),
        )
        .await
        .unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&primary).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository]),
    );
    server
        .activate_local_dirs(vec![("primary".into(), grant)])
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"historical-session-fixture","version":"1"},
            "capabilities":{"directoryGrantsHost":{"version":1}}
        }}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let session = create_session(&server, &mut connection, 2, "history-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let created = create_thread(&server, &mut connection, 3, "history-thread", session_id, 0).await;
    assert!(created.get("error").is_none(), "{created}");
    let added = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"session/dirs/add","params":{"sessionId":session_id,"path":history,"permissions":["inspectRepository"]}}),
    ).await;
    assert!(added.get("error").is_none(), "{added}");
    let query = |session_id: &str, request_id: u64| json!({"jsonrpc":"2.0","id":request_id,"method":"git/repositoryContexts","params":{"sessionDirectory":{"sessionId":session_id,"path":history}}});
    let read = call(&server, &mut connection, query(session_id, 5)).await;
    assert!(read.get("error").is_none(), "{read}");
    let repositories = read["result"]["repositories"].as_array().unwrap();
    assert_eq!(repositories.len(), 2, "{read}");
    let historical = repositories
        .iter()
        .find(|repository| repository["path"] == "")
        .unwrap();
    assert_eq!(
        historical["rootPath"],
        dunce::canonicalize(&history)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/")
    );
    assert_eq!(historical["head"]["name"], "history");
    assert_eq!(historical["remotes"][0]["identity"]["owner"], "historical");
    assert_eq!(historical["remotes"][0]["identity"]["repository"], "right");
    assert!(
        !read.to_string().contains("token"),
        "wire context must not contain credentials"
    );
    assert!(
        !read.to_string().contains("wrong"),
        "do not consult the primary environment repository"
    );
    let again = call(&server, &mut connection, query(session_id, 6)).await;
    assert!(again.get("error").is_none(), "{again}");
    assert_eq!(
        again["result"], read["result"],
        "read-only projection must preserve repository identity without a cursor"
    );
    let other = create_session(&server, &mut connection, 7, "other-session").await;
    let other_id = other["result"]["session"]["sessionId"].as_str().unwrap();
    create_thread(&server, &mut connection, 8, "other-thread", other_id, 0).await;
    let denied = call(&server, &mut connection, query(other_id, 9)).await;
    assert!(
        denied.get("error").is_some(),
        "Session grants must not cross identities: {denied}"
    );
    assert_eq!(
        denied["error"]["data"]["kind"], "PermissionRequired",
        "{denied}"
    );
    let revoked = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":10,"method":"session/directoryGrants/set","params":{"sessionId":session_id,"path":history,"expectedRevision":added["result"]["revision"],"permissions":[]}}),
    ).await;
    assert!(revoked.get("error").is_none(), "{revoked}");
    let retired = call(&server, &mut connection, query(session_id, 11)).await;
    assert!(
        retired.get("error").is_some(),
        "revoked historical scope must not fall back to primary: {retired}"
    );
    assert_eq!(
        retired["error"]["data"]["kind"], "PermissionRequired",
        "{retired}"
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn draft_worktrees_use_the_explicit_source_grant_without_activating_a_workspace() {
    let directories = tempfile::tempdir().unwrap();
    let repo = directories.path().join("draft");
    initialize_repository(&repo, "draft-main", "https://example.invalid/draft.git");
    let commit = std::process::Command::new("git")
        .current_dir(&repo)
        .args([
            "-c",
            "user.name=Ash Test",
            "-c",
            "user.email=ash@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "initial",
        ])
        .output()
        .unwrap();
    assert!(commit.status.success(), "{:?}", commit.stderr);
    let config = Arc::new(ConfigStore::open(&directories.path().join("state.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_ephemeral_environment_state()
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"draft-worktree-fixture","version":"1"},
            "capabilities":{"directoryGrantsHost":{"version":1}}
        }}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let query = |id| json!({"jsonrpc":"2.0","id":id,"method":"git/worktree/list","params":{"sourcePath":repo}});
    let denied = call(&server, &mut connection, query(2)).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");
    let changes = |id, query| json!({"jsonrpc":"2.0","id":id,"method":"git/worktree/changes","params":{"sourcePath":repo,"query":query}});
    let denied = call(&server, &mut connection, changes(7, "diff")).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");

    let granted = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,"method":"config/directoryGrants/set","params":{
            "commandId":"grant-draft","expectedRevision":config.read_snapshot().unwrap().revision,
            "path":repo,"permissions":["inspectRepository"]
        }}),
    )
    .await;
    assert!(granted.get("error").is_none(), "{granted}");
    let listed = call(&server, &mut connection, query(4)).await;
    assert_eq!(
        listed["result"]["worktrees"][0]["branch"], "draft-main",
        "{listed}"
    );
    assert_eq!(
        listed["result"]["worktrees"][0]["current"], true,
        "{listed}"
    );
    let clean = call(&server, &mut connection, changes(8, "summary")).await;
    assert_eq!(clean["result"], json!({"kind":"summary","files":0}));
    std::fs::write(repo.join("draft.txt"), "An uncommitted change\n").unwrap();
    let dirty = call(&server, &mut connection, changes(9, "summary")).await;
    assert_eq!(dirty["result"], json!({"kind":"summary","files":1}));
    let diff = call(&server, &mut connection, changes(10, "diff")).await;
    assert_eq!(diff["result"]["kind"], "diff", "{diff}");
    let files = diff["result"]["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["path"], "draft.txt");
    assert_eq!(files[0]["original"]["kind"], "missing");
    assert_eq!(files[0]["modified"]["text"], "An uncommitted change\n");
    let denied = call(&server, &mut connection, changes(11, "snapshot")).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");
    let status = call(&server, &mut connection, changes(12, "status")).await;
    assert_eq!(status["result"]["changedPaths"], json!(["draft.txt"]));
    let grant = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":13,"method":"config/directoryGrants/set","params":{
            "commandId":"grant-draft-read","expectedRevision":config.read_snapshot().unwrap().revision,
            "path":repo,"permissions":["inspectRepository","readFiles"]
        }}),
    ).await;
    assert!(grant.get("error").is_none(), "{grant}");
    std::fs::write(repo.join("image.bin"), [0, 255, 9]).unwrap();
    let captured = call(&server, &mut connection, changes(14, "snapshot")).await;
    assert_eq!(
        captured["result"]["identity"], status["result"]["identity"],
        "{captured}"
    );
    assert_eq!(
        captured["result"]["unsupportedPaths"],
        json!([]),
        "{captured}"
    );
    assert_eq!(
        captured["result"]["files"][1]["modified"],
        json!({"kind":"binary","data":"AP8J"}),
        "{captured}"
    );
    let catalog = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":5,"method":"git/repositories","params":{}}),
    )
    .await;
    assert_eq!(catalog["result"]["repositories"], json!([]), "{catalog}");

    let status = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":6,"method":"git/status","params":{}}),
    )
    .await;
    assert_eq!(status["error"]["code"], -32060, "{status}");
    assert_eq!(
        status["error"]["data"]["kind"], "GitWorkspaceUnavailable",
        "{status}"
    );
}
