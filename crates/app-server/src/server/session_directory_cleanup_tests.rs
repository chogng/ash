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
    runtime
        .bind_prepared_directory(&borrower, shared_dir.clone())
        .await
        .unwrap();
    delete(&window, &owner).await;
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
    let _reopened = open_app_server(open(), TEST_ADAPTERS).await.unwrap();
    assert!(!clean.checkout_root().exists());
    assert!(fresh.checkout_root().exists());
    assert!(live.checkout_root().exists());
    assert_eq!(
        fs::read_to_string(dirty.dir().join("draft")).unwrap(),
        "keep"
    );
    assert_eq!(fs::read_to_string(unknown.join("mine")).unwrap(), "keep");
}
