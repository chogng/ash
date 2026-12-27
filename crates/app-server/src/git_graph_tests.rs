use super::*;
use ash_file_access::Grant;
use serde_json::Value;
use serde_json::json;
use tokio::time::timeout;

async fn graph_server(root: &std::path::Path) -> (AppServer, Grant) {
    run_git(root, &["init", "-b", "main"]);
    run_git(root, &["config", "user.name", "Ash Test"]);
    run_git(root, &["config", "user.email", "ash@example.invalid"]);
    for message in ["first", "second"] {
        run_git(
            root,
            &["commit", "--no-gpg-sign", "--allow-empty", "-m", message],
        );
    }
    let grant = Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([DirPermission::InspectRepository]),
    );
    let server = server()
        .await
        .with_git_root(grant.authorize(DirPermission::InspectRepository).unwrap())
        .await
        .unwrap();
    (server, grant)
}

fn graph(id: u64, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"git/graph","params":params})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn graph_validates_pages_and_binds_continuations_to_the_authorized_connection() {
    let root = tempfile::tempdir().unwrap();
    let (server, grant) = graph_server(root.path()).await;
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    for request in [
        graph(2, json!({"limit":0})),
        graph(3, json!({"limit":1001})),
        graph(4, json!({"limit":1,"revisions":["HEAD"]})),
        graph(5, json!({"limit":1,"revisions":vec!["0".repeat(40); 1001]})),
    ] {
        let reply = call(&server, &mut owner, request).await;
        assert_eq!(reply["error"]["code"], -32602, "{reply}");
    }
    let wrong_scope = call(
        &server,
        &mut owner,
        graph(6, json!({"limit":1,"repositoryId":"session_repo_missing"})),
    )
    .await;
    assert_eq!(
        wrong_scope["error"]["message"], "GitRepositoryNotFound",
        "{wrong_scope}"
    );
    let full = call(&server, &mut owner, graph(7, json!({"limit":1000}))).await;
    assert_eq!(full["result"]["commits"].as_array().unwrap().len(), 2);

    let first = call(&server, &mut owner, graph(8, json!({"limit":1}))).await;
    let cursor = first["result"]["nextCursor"].as_str().unwrap();
    let next = graph(9, json!({"limit":1,"cursor":cursor}));
    let foreign = call(&server, &mut other, next.clone()).await;
    assert_eq!(foreign["error"]["message"], "InvalidParams", "{foreign}");
    grant.revoke();
    let revoked = call(&server, &mut owner, next).await;
    assert_eq!(
        revoked["error"]["message"], "PermissionRequired",
        "{revoked}"
    );
    server.close_connection(other).await;
    server.close_connection(owner).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn graph_cancels_while_queued_for_the_repository_lock() {
    let root = tempfile::tempdir().unwrap();
    let (server, _grant) = graph_server(root.path()).await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let repository = ash_git::GitClient::system()
        .open_repository(root.path())
        .await
        .unwrap();
    let lock = ash_git::repository_operation_lock(&repository);
    let reader = lock.read().await.unwrap();
    let close = connection.clone();
    let request = graph(2, json!({"limit":1}));
    {
        let pending = call(&server, &mut connection, request.clone());
        tokio::pin!(pending);
        // The fair lock stops admitting readers once the graph writer is queued.
        let queued = async {
            loop {
                match lock.try_read() {
                    Ok(guard) => drop(guard),
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                    Err(error) => panic!("{error}"),
                }
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            biased;
            reply = &mut pending => panic!("graph bypassed the repository lock: {reply}"),
            result = timeout(Duration::from_secs(5), queued) => result.unwrap(),
        }
        server.cancel_connection_requests(&close);
        let reply = timeout(Duration::from_secs(3), pending).await.unwrap();
        assert_eq!(reply["error"]["code"], -32800, "{reply}");
    }
    drop(reader);
    server.close_connection(connection).await;
    let mut other = server.connection();
    initialize(&server, &mut other).await;
    let reply = timeout(Duration::from_secs(5), call(&server, &mut other, request))
        .await
        .unwrap();
    assert_eq!(reply["result"]["hasMore"], true, "{reply}");
    server.close_connection(other).await;
}
