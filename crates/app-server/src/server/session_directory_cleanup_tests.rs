use super::*;
use crate::tests::{call, initialize};
use crate::{AppServerOptions, LocalProfileRuntime, TEST_ADAPTERS, open_app_server};
use ash_protocol::{CommandId, SessionId};
use serde_json::json;
use std::fs;
use std::time::{Duration, SystemTime};
use worktree::{ManagedDirProvisionRequest, ManagedDirSource, ManagedDirTarget};

async fn create(
    server: &AppServer,
    source: &Path,
    name: &str,
) -> (SessionId, ThreadId, ManagedDirBinding) {
    let mut connection = server.connection();
    initialize(server, &mut connection).await;
    let response = call(
        server,
        &mut connection,
        json!({
            "jsonrpc":"2.0","id":2,"method":"session/create","params":{
                "commandId":name,"title":name,"access":"workspace",
                "executionTarget":{"type":"local","root":source}
            }
        }),
    )
    .await;
    assert!(response.get("error").is_none(), "{response}");
    server.close_connection(connection).await;
    let session = &response["result"]["session"];
    let id = SessionId::new(session["sessionId"].as_str().unwrap()).unwrap();
    let thread = ThreadId::new(session["threads"][0]["threadId"].as_str().unwrap()).unwrap();
    let binding = server
        .git_turn_changes
        .as_ref()
        .unwrap()
        .binding(&thread)
        .unwrap();
    (id, thread, binding)
}

async fn delete(server: &AppServer, id: &SessionId) {
    let mut connection = server.connection();
    initialize(server, &mut connection).await;
    let response = call(
        server,
        &mut connection,
        json!({
            "jsonrpc":"2.0","id":2,"method":"session/request","params":{
                "commandId":format!("delete-{id}"),"sessionId":id,"request":{"type":"delete"}
            }
        }),
    )
    .await;
    assert!(response.get("error").is_none(), "{response}");
    server.close_connection(connection).await;
    assert!(
        server
            .threads
            .read_session_catalog(id)
            .await
            .unwrap()
            .is_none()
    );
}

fn age(binding: &ManagedDirBinding) {
    fs::OpenOptions::new()
        .write(true)
        .open(binding.checkout_root().join("ash-thread-dir.json"))
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(7200))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_delete_releases_shared_handles_and_preserves_other_sessions_and_edits() {
    let profile = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    fs::write(source.path().join("note"), "source").unwrap();
    let shared = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let options = || {
        AppServerOptions::new(profile.path())
            .with_profile_runtime(shared.clone())
            .without_built_in_skills()
    };
    let host = open_app_server(options().with_dir_root(source.path()), TEST_ADAPTERS)
        .await
        .unwrap();
    let window = open_app_server(options(), TEST_ADAPTERS).await.unwrap();
    let (id, thread, clean) = create(&host, source.path(), "clean").await;
    let (other, _, dirty) = create(&host, source.path(), "dirty").await;
    let runtime = host.git_turn_changes.as_ref().unwrap();
    let child = host
        .threads
        .fork_thread(
            runtime.as_ref(),
            core_api::ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: thread.clone(),
                title: "child".into(),
            },
        )
        .await
        .unwrap()
        .thread_id;
    assert_eq!(runtime.binding(&child).unwrap(), clean);
    assert!(clean.checkout_root().exists());
    assert_ne!(clean.checkout_root(), dirty.checkout_root());
    delete(&window, &id).await;
    assert!(!clean.checkout_root().exists());
    assert!(runtime.binding(&child).is_none());
    assert!(runtime.binding(&thread).is_none());
    assert!(dirty.checkout_root().exists());
    fs::write(dirty.dir().join("note"), "keep this edit").unwrap();
    let preview = window
        .retained_directories(std::slice::from_ref(&other))
        .await
        .unwrap();
    assert_eq!(preview.len(), 1);
    assert_eq!(preview[0].reason, DirectoryRetentionReason::Changes);
    assert!(preview[0].discard_revision.is_none());
    assert!(window.retained_directories(&[]).await.unwrap().is_empty());
    delete(&host, &other).await;
    assert_eq!(
        fs::read_to_string(dirty.dir().join("note")).unwrap(),
        "keep this edit"
    );
    assert_eq!(
        fs::read_to_string(source.path().join("note")).unwrap(),
        "source"
    );
    // A different live session still has a handle to this checkout.
    let (owner, owner_thread, shared_dir) = create(&host, source.path(), "shared").await;
    let (_, borrower, _) = create(&host, source.path(), "borrower").await;
    let reviewed = window.retained_directories(&[]).await.unwrap().remove(0);
    runtime
        .bind_prepared_directory(&borrower, dirty.clone())
        .await
        .unwrap();
    assert!(
        window
            .discard_directory(&StorageDiscardDirectoryParams {
                path: reviewed.path,
                expected_revision: reviewed.discard_revision.unwrap(),
                confirmed: true,
            })
            .await
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(dirty.dir().join("note")).unwrap(),
        "keep this edit"
    );
    runtime
        .bind_prepared_directory(&borrower, shared_dir.clone())
        .await
        .unwrap();
    delete(&window, &owner).await;
    let items = window.retained_directories(&[]).await.unwrap();
    let protected = items
        .iter()
        .find(|item| Path::new(&item.path) == shared_dir.dir())
        .unwrap();
    assert_eq!(protected.reason, DirectoryRetentionReason::Shared);
    assert!(protected.discard_revision.is_none());
    assert!(runtime.binding(&owner_thread).is_none());
    assert_eq!(runtime.binding(&borrower).unwrap(), shared_dir);
    assert_eq!(
        fs::read_to_string(shared_dir.dir().join("note")).unwrap(),
        "source"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn durable_startup_reclaims_only_old_unmodified_orphans() {
    let profile = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let open = || AppServerOptions::new(profile.path()).without_built_in_skills();
    let host = open_app_server(open().with_dir_root(source.path()), TEST_ADAPTERS)
        .await
        .unwrap();
    let (_, _, live) = create(&host, source.path(), "live").await;
    age(&live);
    let manager = WorktreeManager::new(WorktreeSettings::defaults(profile.path()));
    let provision = async |name: &str| {
        manager
            .provision(&ManagedDirProvisionRequest {
                source: ManagedDirSource::CurrentDirectory {
                    source_directory: source.path().to_owned(),
                },
                target: ManagedDirTarget::SourceHead,
                repository_targets: Default::default(),
                source_dir_id: "old-directory".into(),
                owner: ManagedDirOwner::Thread {
                    thread_id: name.into(),
                },
            })
            .await
            .unwrap()
    };
    let clean = provision("old-fork").await;
    let dirty = provision("edited-fork").await;
    let fresh = provision("in-flight").await;
    // Exercise the Windows long-path spelling of a child of an ordinary checkout.
    let child = PathBuf::from("directory-".repeat(14)).join("nested-".repeat(20));
    fs::create_dir_all(source.path().join(&child)).unwrap();
    fs::write(source.path().join(&child).join("note"), "open").unwrap();
    let opening = provision("being-opened").await;
    let opening_root = opening.dir().join(child);
    age(&opening);
    age(&clean);
    age(&dirty);
    fs::write(dirty.dir().join("draft"), "keep").unwrap();
    let unknown = manager.settings().root.join("abcd").join("abcd".repeat(16));
    fs::create_dir_all(&unknown).unwrap();
    fs::write(unknown.join("mine"), "keep").unwrap();
    drop(host);
    let ephemeral = open_app_server(
        open().with_session_state_mode(crate::SessionStateMode::Ephemeral),
        TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert!(clean.checkout_root().exists());
    drop(ephemeral);
    let reopened = open_app_server(open().with_dir_root(&opening_root), TEST_ADAPTERS)
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(opening_root.join("note")).unwrap(),
        "open"
    );
    let retained = reopened.retained_directories(&[]).await.unwrap();
    let legacy = retained
        .iter()
        .find(|item| Path::new(&item.path) == dirty.dir())
        .unwrap();
    assert!(legacy.title.is_none());
    assert!(legacy.discard_revision.is_some());
    assert_eq!(legacy.changes, ["draft"]);
    assert!(
        !retained
            .iter()
            .any(|item| Path::new(&item.path) == live.dir())
    );
    assert!(!clean.checkout_root().exists());
    assert!(fresh.checkout_root().exists());
    assert!(live.checkout_root().exists());
    assert_eq!(
        fs::read_to_string(dirty.dir().join("draft")).unwrap(),
        "keep"
    );
    assert_eq!(fs::read_to_string(unknown.join("mine")).unwrap(), "keep");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retained_discard_rechecks_contents_identity_and_ownership_after_confirmation() {
    let profile = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let host = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(source.path()),
        TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let (id, _, slot) = create(&host, source.path(), "Retained").await;
    let file = slot.dir().join("draft");
    fs::write(&file, "draft").unwrap();
    delete(&host, &id).await;
    drop(host);
    let server = open_app_server(
        AppServerOptions::new(profile.path()).without_built_in_skills(),
        TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let denied = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0","id":2,"method":"storage/worktree/retained","params":{"sessionIds":[]}
        }),
    )
    .await;
    assert_eq!(denied["error"]["code"], -32073);
    server.close_connection(connection).await;
    let mut connection = server.product_host_connection();
    initialize(&server, &mut connection).await;
    let mut rpc = async |id, method: &str, params: serde_json::Value| {
        call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await
    };
    let list = "storage/worktree/retained";
    let discard = "storage/worktree/discardRetained";
    let response = rpc(2, list, json!({"sessionIds":[]})).await;
    assert!(response.get("error").is_none(), "{response}");
    let item = &response["result"]["items"][0];
    assert_eq!(item["title"], "Retained");
    assert_eq!(item["sizeBytes"], 5);
    let mut request =
        json!({"path":item["path"],"expectedRevision":item["discardRevision"],"confirmed":false});
    assert!(
        rpc(3, discard, request.clone())
            .await
            .get("error")
            .is_some()
    );
    request["confirmed"] = json!(true);
    request["path"] = json!(source.path());
    assert!(
        rpc(4, discard, request.clone())
            .await
            .get("error")
            .is_some()
    );
    request["path"] = item["path"].clone();
    fs::write(&file, "newer").unwrap();
    assert!(
        rpc(5, discard, request.clone())
            .await
            .get("error")
            .is_some()
    );
    assert_eq!(fs::read_to_string(&file).unwrap(), "newer");
    request["expectedRevision"] = rpc(6, list, json!({"sessionIds":[]})).await["result"]["items"]
        [0]["discardRevision"]
        .clone();
    let reply = rpc(7, discard, request).await;
    assert!(reply.get("error").is_none(), "{reply}");
    assert!(!slot.checkout_root().exists());
    assert!(source.path().exists());
    assert!(server.retained_directories(&[]).await.unwrap().is_empty());
    server.close_connection(connection).await;
}
