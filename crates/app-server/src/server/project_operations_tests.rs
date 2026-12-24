use super::AppServer;
use super::ConnectionState;
use crate::local::ProviderModelService;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_file_access::Dir;
use ash_file_access::DirId;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_model_provider::EchoModel;
use ash_protocol::CommandId;
use ash_protocol::ContentDigest;
use ash_utils_path_uri::PathUri;
use core_api::StartThreadRequest;
use std::str::FromStr;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_catalog_includes_both_origins_and_preserves_legacy_filters() {
    let fixture = Fixture::new().await;
    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let legacy_folder = format!("folder-{}", "a".repeat(64));
    let mut request_id = 2;
    for (id, scope) in [
        ("chat-project", Some("chat")),
        ("code-project", Some("code")),
        ("legacy-chat", None),
        (legacy_folder.as_str(), None),
    ] {
        let created = call(
            &fixture.server,
            &mut host,
            request_id,
            "project/create",
            serde_json::json!({
                "commandId": id, "projectId": id, "name": id, "description": "", "scope": scope,
            }),
        )
        .await;
        assert_eq!(created["result"]["project"]["projectId"], id, "{created}");
        request_id += 1;
    }
    let shared = call(
        &fixture.server,
        &mut host,
        request_id,
        "project/list",
        serde_json::json!({}),
    )
    .await;
    request_id += 1;
    let projects = shared["result"]["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 4);
    for project in projects {
        let details = call(
            &fixture.server,
            &mut host,
            request_id,
            "project/read",
            serde_json::json!({ "projectId": project["projectId"] }),
        )
        .await;
        request_id += 1;
        assert_eq!(
            details["result"]["project"]["projectId"],
            project["projectId"]
        );
    }
    for (scope, expected) in [
        ("chat", vec!["chat-project", "legacy-chat"]),
        ("code", vec!["code-project", legacy_folder.as_str()]),
    ] {
        let response = call(
            &fixture.server,
            &mut host,
            request_id,
            "project/list",
            serde_json::json!({ "scope": scope }),
        )
        .await;
        let ids: Vec<_> = response["result"]["projects"]
            .as_array()
            .unwrap()
            .iter()
            .map(|project| project["projectId"].as_str().unwrap())
            .collect();
        assert_eq!(ids, expected);
        request_id += 1;
    }
    let denied = call(
        &fixture.server,
        &mut host,
        request_id,
        "project/read",
        serde_json::json!({ "projectId": "code-project", "scope": "chat" }),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ProjectNotFound");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scheduling_scope_reuses_projects_without_deleting_their_records() {
    let fixture = Fixture::new().await;
    let path = fixture.directory.path().join("state.sqlite3");
    let scheduler = Arc::new(ash_symphony::Store::open(&path).unwrap());
    let server = fixture.server.with_symphony_store(scheduler.clone());
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut rpc =
        async |id, method: &str, params| call(&server, &mut host, id, method, params).await;
    let urls = serde_json::json!(["https://github.com/team/shared"]);
    let created = rpc(
        2,
        "project/create",
        serde_json::json!({"commandId":"create","projectId":"shared","name":"Shared","description":"","repositoryUrls":urls}),
    ).await;
    assert_eq!(
        created["result"]["project"]["repositoryUrls"], urls,
        "{created}"
    );
    let scope = |id, included| serde_json::json!({"commandId":id,"projectId":"shared","expectedRevision":1,"change":{"type":"setIncluded","included":included}});
    assert_eq!(
        rpc(3, "symphony/project/list", serde_json::json!({})).await["result"]["projects"],
        serde_json::json!([])
    );
    let added = rpc(4, "symphony/project/update", scope("add", true)).await;
    assert_eq!(added["result"]["project"]["projectId"], "shared", "{added}");
    let listed = rpc(5, "symphony/project/list", serde_json::json!({})).await;
    assert_eq!(listed["result"]["projects"][0]["repositoryUrls"], urls);
    rpc(6, "symphony/project/update", scope("remove", false)).await;
    assert_eq!(
        rpc(7, "symphony/project/list", serde_json::json!({})).await["result"]["projects"],
        serde_json::json!([])
    );
    assert_eq!(
        rpc(8, "project/read", serde_json::json!({"projectId":"shared"})).await["result"]["project"],
        created["result"]["project"]
    );
    rpc(9, "symphony/project/update", scope("again", true)).await;
    let deleted = rpc(
        10,
        "project/delete",
        serde_json::json!({"commandId":"delete","projectId":"shared","expectedRevision":1}),
    )
    .await;
    assert_eq!(
        deleted["result"]["project"]["status"], "deleted",
        "{deleted}"
    );
    assert!(scheduler.project_scope().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_uses_shared_projects_and_teams() {
    let fixture = Fixture::new().await;
    let root = fixture.directory.path();
    let server = fixture
        .server
        .with_symphony_store(Arc::new(
            ash_symphony::Store::open(&root.join("state.sqlite3")).unwrap(),
        ))
        .with_local_teams(&root.join("state.sqlite3"))
        .await
        .unwrap();
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut rpc =
        async |id, method: &str, params| call(&server, &mut host, id, method, params).await;

    let create = serde_json::json!({
        "commandId": "create-delivery", "projectId": "delivery", "name": "Delivery", "description": "", "scope": "code",
    });
    let code = rpc(2, "project/create", create.clone()).await;
    let denied = rpc(3, "symphony/project/create", create).await;
    assert_eq!(denied["error"]["message"], "InvalidParams");
    rpc(
        19,
        "symphony/project/update",
        serde_json::json!({"commandId":"include-delivery", "projectId":"delivery","expectedRevision":1,"change":{"type":"setIncluded","included":true}}),
    ).await;
    let listed = rpc(4, "symphony/project/list", serde_json::json!({})).await;
    assert_eq!(
        listed["result"]["projects"][0]["name"], "Delivery",
        "{listed}"
    );
    assert_eq!(code["result"]["project"]["name"], "Delivery", "{code}");
    let ensure =
        serde_json::json!({"projectId": "delivery", "coordinatorResponsibility": "Handle work"});
    let code = rpc(6, "project/team/ensure", ensure.clone()).await["result"]["project"].clone();
    let symphony =
        rpc(7, "symphony/project/team/ensure", ensure).await["result"]["project"].clone();
    assert!(code["defaultTeamId"].is_string());
    assert!(symphony["defaultTeamId"].is_string());
    assert_eq!(code["defaultTeamId"], symphony["defaultTeamId"]);

    let updated = rpc(
        8,
        "symphony/project/update",
        serde_json::json!({
            "commandId": "rename-delivery", "projectId": "delivery", "expectedRevision": symphony["revision"], "change": {"type":"rename", "name": "Orchestration"},
        }),
    ).await;
    assert_eq!(
        updated["result"]["project"]["name"], "Orchestration",
        "{updated}"
    );
    assert_eq!(
        rpc(
            9,
            "project/read",
            serde_json::json!({"projectId": "delivery"})
        )
        .await["result"]["project"]["name"],
        "Orchestration"
    );

    let archived = rpc(10, "symphony/project/update", serde_json::json!({
        "commandId": "archive-delivery", "projectId": "delivery", "expectedRevision": updated["result"]["project"]["revision"], "change": {"type":"archive"},
    })).await["result"]["project"].clone();
    assert_eq!(archived["archived"], true);
    assert_eq!(archived["defaultTeamId"], symphony["defaultTeamId"]);
    assert_eq!(
        rpc(11, "symphony/project/list", serde_json::json!({})).await["result"]["projects"],
        serde_json::json!([])
    );
    assert_eq!(
        rpc(
            12,
            "symphony/project/list",
            serde_json::json!({"includeArchived": true})
        )
        .await["result"]["projects"],
        serde_json::json!([archived])
    );
    let restored = rpc(13, "symphony/project/update", serde_json::json!({
        "commandId": "restore-delivery", "projectId": "delivery", "expectedRevision": archived["revision"], "change": {"type":"restore"},
    })).await["result"]["project"].clone();
    assert_eq!(restored["archived"], false);
    assert_eq!(
        rpc(14, "symphony/project/list", serde_json::json!({})).await["result"]["projects"],
        serde_json::json!([restored])
    );

    let delete = serde_json::json!({
        "commandId": "delete-delivery", "projectId": "delivery", "expectedRevision": restored["revision"],
    });
    let deleted = rpc(15, "symphony/project/delete", delete.clone()).await;
    assert_eq!(deleted["result"]["project"]["deleted"], true, "{deleted}");
    assert_eq!(
        rpc(16, "symphony/project/delete", delete).await["result"]["disposition"],
        "replayed"
    );
    assert_eq!(
        rpc(
            17,
            "symphony/project/list",
            serde_json::json!({"includeArchived": true})
        )
        .await["result"]["projects"],
        serde_json::json!([])
    );
    assert_eq!(
        rpc(
            18,
            "project/read",
            serde_json::json!({"projectId": "delivery"})
        )
        .await["error"]["message"],
        "ProjectNotFound"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_display_defaults_are_validated_and_shared_between_hosts() {
    let fixture = Fixture::new().await;
    let database = fixture.directory.path().join("state.sqlite3");
    let server = fixture
        .server
        .with_symphony_store(Arc::new(ash_symphony::Store::open(&database).unwrap()));
    let mut writer = server.product_host_connection();
    let mut reader = server.product_host_connection();
    initialize(&server, &mut writer).await;
    initialize(&server, &mut reader).await;
    let mut rpc =
        async |id, method: &str, params| call(&server, &mut writer, id, method, params).await;
    let created = rpc(
        2,
        "symphony/project/create",
        serde_json::json!({
            "commandId": "create-review", "projectId": "review", "name": "Review",
        }),
    )
    .await;
    assert_eq!(created["result"]["project"]["revision"], 1, "{created}");
    assert!(created["result"]["project"].get("defaultDisplay").is_none());
    let notifications = server.connection_notifications(&reader);
    notifications.drain();
    let display = serde_json::json!({
        "layout": "board", "columns": "status", "rows": "assignee", "ordering": "dueDate",
        "reverseColumns": false, "reverseOrdering": true, "completedByRecency": true,
        "showSubIssues": false, "showEmptyColumns": true, "properties": ["id", "timeInStatus", "pullRequests"],
    });
    let update = serde_json::json!({
        "commandId": "default-view", "projectId": "review", "expectedRevision": 1,
        "change": { "type": "setDefaultDisplay", "display": display },
    });
    for (id, key, value, error) in [
        (3, "rows", serde_json::json!("status"), "SymphonyInvalid"),
        (
            4,
            "properties",
            serde_json::json!(["id", "id"]),
            "SymphonyInvalid",
        ),
        (5, "ordering", serde_json::json!("unknown"), "InvalidParams"),
    ] {
        let mut invalid = update.clone();
        invalid["change"]["display"][key] = value;
        let response = rpc(id, "symphony/project/update", invalid).await;
        assert_eq!(response["error"]["message"], error, "{response}");
    }
    assert!(notifications.drain().is_empty());
    let saved = rpc(6, "symphony/project/update", update.clone()).await;
    let project = &saved["result"]["project"];
    assert_eq!(project["revision"], 2, "{saved}");
    assert_eq!(project["name"], "Review");
    assert_eq!(project["defaultDisplay"], display);
    let changed = notifications.drain_values();
    assert_eq!(changed.len(), 2);
    assert_eq!(changed[0]["method"], "project/changed");
    assert_eq!(changed[1]["method"], "symphony/changed");
    let listed = call(
        &server,
        &mut reader,
        2,
        "symphony/project/list",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(&listed["result"]["projects"][0], project);
    let replay = rpc(7, "symphony/project/update", update.clone()).await;
    assert_eq!(replay["result"]["disposition"], "replayed");
    let mut stale = update;
    stale["commandId"] = serde_json::json!("another-view");
    let response = call(&server, &mut reader, 3, "symphony/project/update", stale).await;
    assert_eq!(response["error"]["message"], "SymphonyConflict");
    assert!(notifications.drain().is_empty());
    let edited = rpc(
        8,
        "symphony/project/update",
        serde_json::json!({
            "commandId": "edit-review", "projectId": "review", "expectedRevision": 2,
            "change": { "type": "edit", "name": "Updated", "description": "", "repositoryUrls": [], "sourceFolders": [] },
        }),
    ).await;
    assert_eq!(
        edited["result"]["project"]["defaultDisplay"], display,
        "{edited}"
    );
    let reopened = ash_symphony::project_catalog::Catalog(Arc::new(
        ash_projects::ProjectCoordinator::new(Arc::new(
            ash_projects::SqliteProjectStore::open(&database)
                .await
                .unwrap(),
        )),
    ));
    let persisted = reopened.list().unwrap().pop().unwrap();
    assert_eq!(persisted.details.name, "Updated");
    assert_eq!(serde_json::json!(persisted.default_display), display);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_delete_rpc_is_revision_checked_retry_safe_and_notifies_other_hosts() {
    let fixture = Fixture::new().await;
    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let notifications = fixture.server.connection_notifications(&host);
    let created = call(
        &fixture.server,
        &mut host,
        2,
        "project/create",
        serde_json::json!({
            "commandId": "create-delete-test", "projectId": "delete-test", "name": "Delete test", "description": "",
        }),
    ).await;
    assert_eq!(created["result"]["project"]["revision"], 1);
    let stale = call(
        &fixture.server,
        &mut host,
        3,
        "project/delete",
        serde_json::json!({
            "commandId": "stale-delete", "projectId": "delete-test", "expectedRevision": 0,
        }),
    )
    .await;
    assert_eq!(stale["error"]["message"], "ProjectRevisionConflict");
    let params = serde_json::json!({ "commandId": "delete-test", "projectId": "delete-test", "expectedRevision": 1 });
    let deleted = call(
        &fixture.server,
        &mut host,
        4,
        "project/delete",
        params.clone(),
    )
    .await;
    assert_eq!(deleted["result"]["project"]["status"], "deleted");
    assert_eq!(notifications.drain().len(), 2);
    let replayed = call(&fixture.server, &mut host, 5, "project/delete", params).await;
    assert_eq!(replayed["result"]["disposition"], "replayed");
    assert!(notifications.drain().is_empty());
    let list = call(
        &fixture.server,
        &mut host,
        6,
        "project/list",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(list["result"]["projects"], serde_json::json!([]));
    let read = call(
        &fixture.server,
        &mut host,
        7,
        "project/read",
        serde_json::json!({"projectId": "delete-test"}),
    )
    .await;
    assert_eq!(read["error"]["message"], "ProjectNotFound");
    let mut renderer = fixture.server.connection();
    initialize(&fixture.server, &mut renderer).await;
    let denied = call(
        &fixture.server,
        &mut renderer,
        8,
        "project/delete",
        serde_json::json!({
            "commandId": "forged-delete", "projectId": "delete-test", "expectedRevision": 2,
        }),
    )
    .await;
    assert_eq!(denied["error"]["message"], "PermissionRequired");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_rpc_keeps_catalog_associations_separate_from_directory_authority() {
    let fixture = Fixture::new().await;
    let root_thread = fixture.start_root("project-root-thread").await;
    let source = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(source.path()).unwrap();
    fixture.grant(&root_thread.session_id, dir.clone());
    let grant_revision = fixture
        .server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .revision(&root_thread.session_id);

    let mut renderer = fixture.server.connection();
    initialize(&fixture.server, &mut renderer).await;
    let denied = call(
        &fixture.server,
        &mut renderer,
        2,
        "project/list",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(denied["error"]["message"], "PermissionRequired");

    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let notifications = fixture.server.connection_notifications(&host);
    let created = call(
        &fixture.server,
        &mut host,
        4,
        "project/create",
        serde_json::json!({
            "commandId": "create-project-rpc",
            "projectId": "project-rpc",
            "name": "Ash",
            "description": "long-lived multi-root entry"
        }),
    )
    .await;
    assert_eq!(created["result"]["project"]["revision"], 1);
    assert_eq!(notifications.drain().len(), 1);

    let forged = call(
        &fixture.server,
        &mut host,
        5,
        "project/root/add",
        serde_json::json!({
            "commandId": "forged-project-root",
            "projectId": "project-rpc",
            "expectedRevision": 1,
            "sessionId": root_thread.session_id,
            "dirId": DirId::from_str(ContentDigest::sha256(b"forged").as_str()).unwrap(),
            "name": "forged",
            "purpose": "must be rejected"
        }),
    )
    .await;
    assert_eq!(forged["error"]["message"], "InvalidParams");

    let params = serde_json::json!({
        "commandId": "add-project-root",
        "projectId": "project-rpc",
        "expectedRevision": 1,
        "sessionId": root_thread.session_id,
        "dirId": dir.id(),
        "name": "source",
        "purpose": "primary source root"
    });
    let added = call(
        &fixture.server,
        &mut host,
        6,
        "project/root/add",
        params.clone(),
    )
    .await;
    assert_eq!(added["result"]["disposition"], "committed");
    assert_eq!(
        added["result"]["project"]["roots"][0]["dirId"],
        dir.id().as_str()
    );
    let root_uri: PathUri =
        serde_json::from_value(added["result"]["project"]["roots"][0]["path"].clone()).unwrap();
    assert_eq!(
        root_uri.to_host_path().unwrap().as_path(),
        dir.canonical_path()
    );
    assert_eq!(
        fixture
            .server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .revision(&root_thread.session_id),
        grant_revision
    );

    let replayed = call(&fixture.server, &mut host, 7, "project/root/add", params).await;
    assert_eq!(replayed["result"]["disposition"], "replayed");
    let changed = notifications.drain();
    assert_eq!(changed.len(), 1);
    let changed: serde_json::Value = serde_json::from_str(&changed[0]).unwrap();
    assert_eq!(changed["method"], "project/changed");
    assert_eq!(
        changed["params"]["project"]["roots"][0]["path"],
        root_uri.to_string()
    );
    let listed = call(
        &fixture.server,
        &mut host,
        8,
        "project/list",
        serde_json::json!({}),
    )
    .await;
    let summary = &listed["result"]["projects"][0];
    assert_eq!(summary["folderPaths"], serde_json::json!([root_uri]));
    assert_eq!(summary["sessionIds"], serde_json::json!([]));
    assert!(summary.get("description").is_none());
    assert!(summary.get("materials").is_none());

    fixture
        .server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .remove_dir(&root_thread.session_id, dir.canonical_path());
    let read = call(
        &fixture.server,
        &mut host,
        9,
        "project/read",
        serde_json::json!({"projectId": "project-rpc"}),
    )
    .await;
    assert_eq!(
        read["result"]["project"]["roots"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        read["result"]["project"]["roots"][0]["path"],
        root_uri.to_string()
    );
    assert!(
        fixture
            .server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .authorize(
                &root_thread.session_id,
                dir.canonical_path(),
                Permission::InspectRepository,
            )
            .unwrap()
            .is_none()
    );
}

struct Fixture {
    directory: tempfile::TempDir,
    server: AppServer,
}

impl Fixture {
    async fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.sqlite3");
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let server = AppServer::new(
            Arc::clone(&threads),
            Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_local_projects(&path)
        .await
        .unwrap();
        Self { directory, server }
    }

    async fn start_root(&self, command_id: &str) -> ash_core::ThreadSnapshot {
        self.server
            .start_thread(StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new(command_id).unwrap(),
                title: command_id.into(),
            })
            .await
            .unwrap()
    }

    fn grant(&self, session_id: &ash_protocol::SessionId, dir: Dir) {
        self.server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .add_dir(
                session_id.clone(),
                Grant::for_session_tree(
                    session_id.clone(),
                    dir,
                    GrantSource::HostConfiguration,
                    Permissions::new([
                        Permission::ExecuteCommands,
                        Permission::InspectRepository,
                        Permission::MutateRepository,
                    ]),
                ),
            )
            .unwrap();
    }
}

async fn initialize(server: &AppServer, connection: &mut ConnectionState) {
    let initialized = call(
        server,
        connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "project-test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some());
}

async fn call(
    server: &AppServer,
    connection: &mut ConnectionState,
    id: u64,
    method: &str,
    params: serde_json::Value,
) -> serde_json::Value {
    serde_json::from_str(
        &server
            .handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "method": method,
                    "params": params
                })
                .to_string(),
            )
            .await,
    )
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_appearance_updates_one_field_and_preserves_project_details() {
    let fixture = Fixture::new().await;
    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let created = call(
        &fixture.server,
        &mut host,
        2,
        "project/create",
        serde_json::json!({
            "commandId": "create-review", "projectId": "review", "name": "Review", "description": "Check results",
            "icon": "folder", "color": "terminal.ansiBlue",
        }),
    ).await;
    assert_eq!(created["result"]["project"]["revision"], 1);
    assert_eq!(created["result"]["project"]["icon"], "folder");
    assert_eq!(created["result"]["project"]["color"], "terminal.ansiBlue");
    let mut update = async |id, revision, field: &str, value| {
        call(
            &fixture.server,
            &mut host,
            id,
            "project/appearance/update",
            serde_json::json!({
                "commandId": format!("review-appearance-{id}"), "projectId": "review",
                "expectedRevision": revision, "field": field, "value": value,
            }),
        )
        .await
    };
    assert_eq!(
        update(3, 1, "icon", Some("chat")).await["result"]["project"]["icon"],
        "chat"
    );
    assert_eq!(
        update(4, 1, "color", Some("terminal.ansiRed")).await["error"]["message"],
        "ProjectRevisionConflict"
    );
    assert_eq!(
        update(5, 2, "color", Some("invalid token")).await["error"]["message"],
        "ProjectOperationFailed"
    );
    let updated = update(6, 2, "color", Some("terminal.ansiRed")).await;
    assert_eq!(updated["result"]["project"]["icon"], "chat");
    assert_eq!(updated["result"]["project"]["color"], "terminal.ansiRed");
    let cleared = update(7, 3, "icon", None).await;
    assert_eq!(cleared["result"]["project"]["color"], "terminal.ansiRed");
    assert!(cleared["result"]["project"].get("icon").is_none());
    let listed = call(
        &fixture.server,
        &mut host,
        8,
        "project/list",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(listed["result"]["projects"][0]["color"], "terminal.ansiRed");
    let read = call(
        &fixture.server,
        &mut host,
        9,
        "project/read",
        serde_json::json!({"projectId": "review"}),
    )
    .await;
    assert_eq!(read["result"]["project"]["description"], "Check results");
    assert_eq!(read["result"]["project"]["color"], "terminal.ansiRed");
    assert!(read["result"]["project"].get("icon").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_materials_round_trip_without_granting_file_access() {
    let fixture = Fixture::new().await;
    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let source = tempfile::tempdir().unwrap();
    let path = ash_utils_path_uri::PathUri::from_absolute_path(
        &ash_utils_absolute_path::AbsolutePathBuf::from_absolute(source.path().join("paper.pdf"))
            .unwrap(),
    );
    let material =
        serde_json::json!({"path": path, "name": "paper.pdf", "kind": "file", "sizeBytes": 12345});
    let text = serde_json::json!({"id": "research-note", "name": "Reading notes", "kind": "text", "content": "Line 1\n第二行\n"});
    let created = call(
        &fixture.server,
        &mut host,
        2,
        "project/create",
        serde_json::json!({
            "commandId": "create-material-project", "projectId": "material-project", "name": "Research", "description": "Read the evidence", "materials": [material]
        }),
    ).await;
    assert_eq!(
        created["result"]["project"]["materials"],
        serde_json::json!([material])
    );
    let updated = call(
        &fixture.server,
        &mut host,
        3,
        "project/details/update",
        serde_json::json!({
            "commandId": "add-text-material", "projectId": "material-project", "expectedRevision": 1, "name": "Research notes", "description": "Updated goal", "materials": [material, text]
        }),
    ).await;
    assert_eq!(
        updated["result"]["project"]["materials"],
        serde_json::json!([material, text])
    );
    let read = call(
        &fixture.server,
        &mut host,
        4,
        "project/read",
        serde_json::json!({"projectId": "material-project"}),
    )
    .await;
    assert_eq!(
        read["result"]["project"]["materials"],
        serde_json::json!([material, text])
    );
    let removed = call(
        &fixture.server,
        &mut host,
        5,
        "project/details/update",
        serde_json::json!({
            "commandId": "remove-material-project", "projectId": "material-project", "expectedRevision": 2, "name": "Research notes", "description": "Updated goal", "materials": []
        }),
    ).await;
    assert_eq!(
        removed["result"]["project"]["materials"],
        serde_json::json!([])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_members_follow_the_active_project_and_reject_stale_targets() {
    let fixture = Fixture::new().await;
    let session = fixture.start_root("member-session").await.session_id;
    let server = fixture
        .server
        .with_local_teams(&fixture.directory.path().join("state.sqlite3"))
        .await
        .unwrap();
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut id = 1;
    let mut rpc = async |method, params| {
        id += 1;
        let response = call(&server, &mut host, id, method, params).await;
        assert!(response["result"].is_object(), "{response}");
        response["result"]["project"].clone()
    };
    let resolver = server.session_members.get().unwrap();
    let mut previous = None;
    for name in ["first", "second"] {
        rpc(
            "project/create",
            serde_json::json!({
                "commandId":name, "projectId":name, "name":name, "description":"", "scope":"code"
            }),
        )
        .await;
        let project = rpc(
            "project/team/ensure",
            serde_json::json!({
                "projectId":name, "coordinatorResponsibility":"Coordinate"
            }),
        )
        .await;
        let team_id =
            ash_protocol::TeamId::new(project["defaultTeamId"].as_str().unwrap()).unwrap();
        let team = server.teams.as_ref().unwrap().read(&team_id).await.unwrap();
        let member = team.coordinator_id;
        assert!(resolver.member(&session, &member).await.is_err());
        rpc(
            "project/session/link",
            serde_json::json!({
                "commandId":format!("link-{name}"), "projectId":name,
                "expectedRevision":project["revision"], "sessionId":session
            }),
        )
        .await;
        assert_eq!(
            resolver.member(&session, &member).await.unwrap().agent_id,
            member
        );
        if let Some(old) = previous {
            assert!(resolver.member(&session, &old).await.is_err());
            let stale = ash_protocol::ProjectId::new("first").unwrap();
            assert!(
                server
                    .project_agents()
                    .unwrap()
                    .resolve(Some(&stale), &session, &member)
                    .await
                    .is_err()
            );
        }
        previous = Some(member);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_context_follows_membership_without_reading_referenced_files() {
    let fixture = Fixture::new().await;
    let mut host = fixture.server.product_host_connection();
    initialize(&fixture.server, &mut host).await;
    let code = fixture.start_root("writing").await;
    let chat = fixture
        .server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Profile,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("planning").unwrap(),
            title: "Planning".into(),
        })
        .await
        .unwrap();
    let file = fixture.directory.path().join("private.txt");
    std::fs::write(&file, "Only a reference").unwrap();
    let path = PathUri::from_absolute_path(
        &ash_utils_absolute_path::AbsolutePathBuf::from_absolute(file).unwrap(),
    );
    let mut id = 0;
    let mut rpc = async |method, params| {
        id += 1;
        let response = call(&fixture.server, &mut host, id + 1, method, params).await;
        assert!(response["result"].is_object(), "{response}");
    };
    rpc(
        "project/create",
        serde_json::json!({
            "commandId":"create-notes", "projectId":"notes", "name":"Notes", "description":"Use metric units",
            "scope":"chat", "materials":[
                {"kind":"text", "name":"Style", "id":"style", "content":"简明"},
                {"kind":"file", "name":"private.txt", "path":path, "sizeBytes":16}
            ]
        }),
    ).await;
    let context = async |thread: &ash_core::ThreadSnapshot| {
        fixture
            .server
            .agent_extension_registry()
            .collect_context(
                &ash_extension_api::ContextSourceRequest {
                    session_id: &thread.session_id,
                    thread_id: &thread.thread_id,
                    turn_id: &ash_protocol::TurnId::new("turn").unwrap(),
                    query: "Notes",
                },
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
            .unwrap()
            .into_iter()
            .filter(|entry| entry.source == "projects")
            .map(|entry| entry.body)
            .collect::<Vec<_>>()
    };
    for (index, thread) in [&chat, &code].into_iter().enumerate() {
        assert!(context(thread).await.is_empty());
        rpc(
            "project/session/link",
            serde_json::json!({
                "commandId":format!("link-{index}"), "projectId":"notes", "expectedRevision":index+1,
                "sessionId":thread.session_id
            }),
        ).await;
        assert_eq!(context(thread).await, ["Use metric units\n\nStyle\n简明"]);
    }
    rpc(
        "project/session/unlink",
        serde_json::json!({
            "commandId":"unlink", "projectId":"notes", "expectedRevision":3, "sessionId":chat.session_id
        }),
    ).await;
    assert!(context(&chat).await.is_empty());
    assert_eq!(context(&code).await.len(), 1);
    rpc(
        "project/archive",
        serde_json::json!({
            "commandId":"archive", "projectId":"notes", "expectedRevision":4
        }),
    )
    .await;
    assert!(context(&code).await.is_empty());
}
