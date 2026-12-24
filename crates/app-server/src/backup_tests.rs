use super::call;
use super::initialize;
use super::server;
use serde_json::json;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backup_rpc_preserves_content_across_connections_and_profile_restart() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let open = async || {
        crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .with_dir_root(directory.path())
                .with_agent_model_service(Arc::new(crate::local::ProviderModelService::new(
                    Arc::new(super::EchoModel),
                ))),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open().await;
    let mut connection = first.product_host_connection();
    initialize_product(&first, &mut connection).await;
    let write = call(
        &first,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":2, "method":"backup/write", "params":{
            "clientId":"editor", "workspace":{"id":"empty", "folders":[], "configuration":null},
            "content":{"resource":"untitled:/note", "format":"text.v1", "content":"unsaved\n内容"}, "expectedRevision":null,
        }}),
    ).await;
    assert!(write.get("result").is_some(), "{write}");
    first.close_connection(connection).await;
    drop(first);
    let restarted = open().await;
    let mut connection = restarted.product_host_connection();
    initialize_product(&restarted, &mut connection).await;
    let list = call(
        &restarted,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":3, "method":"backup/list", "params":{"clientId":"editor", "workspaceId":"empty"}}),
    ).await;
    assert_eq!(list["result"]["backups"], json!([write["result"]]));
    for (resource, workspace, expected) in [
        ("untitled:/note", "empty", write["result"].clone()),
        ("untitled:/other", "empty", serde_json::Value::Null),
        ("untitled:/note", "other", serde_json::Value::Null),
    ] {
        let response = call(
            &restarted,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":8, "method":"backup/read", "params":{
                "clientId":"editor", "workspaceId":workspace, "resource":resource,
            }}),
        )
        .await;
        assert_eq!(response["result"]["backup"], expected, "{response}");
    }
    let workspaces = call(
        &restarted,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":4, "method":"backup/workspaces", "params":{"clientId":"editor"}}),
    ).await;
    assert_eq!(
        workspaces["result"]["workspaces"],
        json!([{"id":"empty", "folders":[], "configuration":null, "remoteAuthority":null}])
    );
    restarted.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backup_rpc_rejects_untrusted_readers_invalid_uris_and_stale_deletes() {
    let directory = tempfile::tempdir().unwrap();
    let server = server().await.with_backup_store(Arc::new(
        ash_state::SqliteBackupStore::open(&directory.path().join("state.db"))
            .await
            .unwrap(),
    ));
    let mut untrusted = server.connection();
    initialize(&server, &mut untrusted).await;
    let denied = call(
        &server,
        &mut untrusted,
        json!({"jsonrpc":"2.0", "id":2, "method":"backup/list", "params":{"clientId":"editor", "workspaceId":"empty"}}),
    ).await;
    assert_eq!(denied["error"]["data"]["kind"], "PermissionRequired");
    let denied = call(
        &server,
        &mut untrusted,
        json!({"jsonrpc":"2.0", "id":8, "method":"backup/read", "params":{
            "clientId":"editor", "workspaceId":"empty", "resource":"untitled:/note",
        }}),
    )
    .await;
    assert_eq!(denied["error"]["data"]["kind"], "PermissionRequired");
    let mut trusted = server.product_host_connection();
    initialize(&server, &mut trusted).await;
    let mut request = json!({"jsonrpc":"2.0", "id":3, "method":"backup/write", "params":{
        "clientId":"editor", "workspace":{"id":"empty", "folders":[], "configuration":null},
        "content":{"resource":"invalid URI", "format":"text.v1", "content":"draft"}, "expectedRevision":null,
    }});
    assert_eq!(
        call(&server, &mut trusted, request.clone()).await["error"]["data"]["kind"],
        "InvalidParams"
    );
    request["params"]["content"]["resource"] = json!("untitled:/note");
    request["id"] = json!(4);
    let response = call(&server, &mut trusted, request.clone()).await;
    assert!(response.get("result").is_some(), "{response}");
    let initial = response["result"].clone();
    request["params"]["expectedRevision"] = initial["revision"].clone();
    request["params"]["content"]["content"] = json!("newer");
    request["id"] = json!(5);
    let latest = call(&server, &mut trusted, request).await["result"].clone();
    let stale = call(
        &server,
        &mut trusted,
        json!({"jsonrpc":"2.0", "id":6, "method":"backup/discard", "params":{
            "clientId":"editor", "workspaceId":"empty", "resource":"untitled:/note", "expectedRevision":initial["revision"],
        }}),
    ).await;
    assert_eq!(stale["error"]["data"]["kind"], "BackupRevisionConflict");
    let list = call(
        &server,
        &mut trusted,
        json!({"jsonrpc":"2.0", "id":7, "method":"backup/list", "params":{"clientId":"editor", "workspaceId":"empty"}}),
    ).await;
    assert_eq!(list["result"]["backups"], json!([latest]));
    server.close_connection(trusted).await;
    server.close_connection(untrusted).await;
}

async fn initialize_product(server: &crate::AppServer, connection: &mut crate::ConnectionState) {
    let response = call(
        server,
        connection,
        json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{"clientInfo":{"name":"backup-test", "version":"1"}, "capabilities":{}}}),
    ).await;
    assert!(response.get("result").is_some(), "{response}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backup_rpc_pages_recovery_and_keeps_the_product_host_boundary() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_state::SqliteBackupStore::open(&directory.path().join("state.db"))
            .await
            .unwrap(),
    );
    let workspace = ash_state::BackupWorkspace {
        id: "workspace".into(),
        folders: vec![],
        configuration: None,
        remote_authority: None,
    };
    for index in 0..3 {
        store
            .write(
                "editor",
                &workspace,
                &ash_state::BackupContent {
                    type_id: Some(format!("example.format-{index}")),
                    resource: "untitled:/note".into(),
                    format: "text.v1".into(),
                    content: "\0".repeat(4 * 1024 * 1024),
                },
                None,
            )
            .await
            .unwrap();
    }
    let server = server().await.with_backup_store(store);
    let mut untrusted = server.connection();
    initialize(&server, &mut untrusted).await;
    let mut request = json!({"jsonrpc":"2.0", "id":2, "method":"backup/listPage", "params":{"clientId":"editor", "workspaceId":"workspace", "afterResource":null}});
    let denied = call(&server, &mut untrusted, request.clone()).await;
    assert_eq!(denied["error"]["data"]["kind"], "PermissionRequired");
    let mut trusted = server.product_host_connection();
    initialize_product(&server, &mut trusted).await;
    let mut types = Vec::new();
    loop {
        let response = call(&server, &mut trusted, request.clone()).await;
        assert!(response.get("error").is_none(), "{response}");
        assert!(serde_json::to_vec(&response).unwrap().len() < 50 * 1024 * 1024);
        let backups = response["result"]["backups"].as_array().unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(backups[0]["content"]["resource"], "untitled:/note");
        types.push(backups[0]["content"]["typeId"].clone());
        let cursor = response["result"]["nextResource"].clone();
        if cursor.is_null() {
            break;
        }
        request["params"]["afterResource"] = cursor;
        request["params"]["afterTypeId"] = response["result"]["nextTypeId"].clone();
        request["id"] = json!(request["id"].as_u64().unwrap() + 1);
    }
    assert_eq!(
        types,
        vec![
            json!("example.format-0"),
            json!("example.format-1"),
            json!("example.format-2")
        ]
    );
    server.close_connection(trusted).await;
    server.close_connection(untrusted).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn backup_rpc_move_routes_only_product_hosts_and_retires_the_old_catalog() {
    let directory = tempfile::tempdir().unwrap();
    let server = server().await.with_backup_store(Arc::new(
        ash_state::SqliteBackupStore::open(&directory.path().join("state.db"))
            .await
            .unwrap(),
    ));
    let mut trusted = server.product_host_connection();
    initialize(&server, &mut trusted).await;
    let record = call(&server, &mut trusted, json!({"jsonrpc":"2.0","id":2,"method":"backup/write","params":{"clientId":"editor","workspace":{"id":"old","folders":[],"configuration":null},"content":{"resource":"untitled:/note","format":"text.v1","content":"draft"},"expectedRevision":null}})).await["result"].clone();
    let request = json!({"jsonrpc":"2.0","id":3,"method":"backup/move","params":{"clientId":"editor","sourceWorkspaceId":"old","workspace":{"id":"new","folders":[],"configuration":null},"backups":[{"resource":"untitled:/note","revision":record["revision"]}]}});
    let mut untrusted = server.connection();
    initialize(&server, &mut untrusted).await;
    assert_eq!(
        call(&server, &mut untrusted, request.clone()).await["error"]["data"]["kind"],
        "PermissionRequired"
    );
    let moved = call(&server, &mut trusted, request).await;
    assert_eq!(
        moved["result"]["backups"],
        json!([{"resource":"untitled:/note","revision":record["revision"]}])
    );
    let catalog = call(
        &server,
        &mut trusted,
        json!({"jsonrpc":"2.0","id":4,"method":"backup/workspaces","params":{"clientId":"editor"}}),
    )
    .await;
    assert_eq!(
        catalog["result"]["workspaces"],
        json!([{"id":"new","folders":[],"configuration":null,"remoteAuthority":null}])
    );
    server.close_connection(trusted).await;
    server.close_connection(untrusted).await;
}
