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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_links_existing_work_without_dispatching_or_moving_it() {
    use serde_json::json;
    let fixture = Fixture::new().await;
    let task = fixture.start_root("previous-work").await;
    let root = fixture.directory.path();
    let scheduler = Arc::new(ash_symphony::Store::open(&root.join("state.sqlite3")).unwrap());
    let server = fixture
        .server
        .with_symphony_store(scheduler.clone())
        .with_context_extensions()
        .unwrap();
    let mut other = server.product_host_connection();
    initialize(&server, &mut other).await;
    let mut client = server.connection();
    initialize(&server, &mut client).await;
    let denied = call(&server, &mut client, 2, "workflow/list", json!({})).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut id = 1;
    let mut rpc = async |method: &str, params| {
        id += 1;
        call(&server, &mut host, id, method, params).await
    };
    let project = rpc(
        "project/create",
        json!({
            "commandId":"notes", "projectId":"notes","name":"Notes","description":"","scope":"chat"
        }),
    )
    .await;
    let linked = rpc("project/session/link",json!({
        "commandId":"link-notes","projectId":"notes","expectedRevision":project["result"]["project"]["revision"],"sessionId":task.session_id
    })).await;
    assert!(linked["result"].is_object(), "{linked}");
    let created = rpc(
        "symphony/project/create",
        json!({
            "commandId":"delivery","projectId":"delivery","name":"Delivery"
        }),
    )
    .await;
    assert!(created["result"].is_object(), "{created}");
    let issue = rpc("symphony/submit",json!({
        "commandId":"job","projectId":"delivery","directory":root,"title":"Check export","prompt":"Private issue description"
    })).await;
    assert!(issue["result"]["id"].is_string(), "{issue}");
    let params = json!({
        "commandId":"create","workflowId":"release","expectedRevision":0,
        "definition":{"name":"Release","goal":"Ship together","projectIds":["notes","delivery"],"targets":[
            {"type":"session","sessionId":task.session_id,"threadId":task.thread_id},
            {"type":"issue","projectId":"delivery","jobId":issue["result"]["id"]}
        ]}
    });
    let created = rpc("workflow/write", params.clone()).await;
    assert_eq!(created["result"]["revision"], 1, "{created}");
    let main: ash_protocol::WorkflowRecord =
        serde_json::from_value(created["result"].clone()).unwrap();
    let context = async |thread_id: &ash_protocol::ThreadId| {
        server
            .agent_extension_registry()
            .collect_context(
                &ash_extension_api::ContextSourceRequest {
                    session_id: &main.session_id,
                    thread_id,
                    turn_id: &ash_protocol::TurnId::new("workflow-turn").unwrap(),
                    query: "Progress",
                },
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
            .unwrap()
            .into_iter()
            .filter(|entry| entry.source == "workflows")
            .map(|entry| entry.body)
            .collect::<Vec<_>>()
    };
    let evidence = context(&main.thread_id).await;
    assert_eq!(evidence.len(), 1);
    assert!(evidence[0].contains("Ship together"));
    assert!(evidence[0].contains("previous-work"));
    assert!(evidence[0].contains("Check export"));
    assert!(!evidence[0].contains("Private issue description"));
    assert!(context(&task.thread_id).await.is_empty());
    assert_ne!(main.session_id, task.session_id);
    let session = server
        .threads
        .read_session_catalog(&main.session_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(session.access, ash_protocol::SessionAccess::Profile);
    assert!(session.execution_target.is_none());
    assert_eq!(session.threads[0].thread_id, main.thread_id);
    assert!(scheduler.jobs().unwrap()[0].session_id.is_none());
    let projects = server.projects.as_ref().unwrap();
    assert!(
        projects
            .active_for_session(&main.session_id)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        projects
            .active_for_session(&task.session_id)
            .await
            .unwrap()
            .unwrap()
            .project_id
            .as_str(),
        "notes"
    );
    let mut edit = params.clone();
    edit["commandId"] = json!("edit");
    assert_eq!(
        rpc("workflow/write", edit.clone()).await["error"]["message"],
        "CommandConflict"
    );
    edit["expectedRevision"] = json!(1);
    edit["definition"]["targets"][1]["projectId"] = json!("notes");
    assert_eq!(
        rpc("workflow/write", edit.clone()).await["error"]["message"],
        "InvalidParams"
    );
    edit["definition"]["targets"] = json!([]);
    let updated = rpc("workflow/write", edit).await;
    assert_eq!(updated["result"]["revision"], 2, "{updated}");
    assert_eq!(
        updated["result"]["sessionId"],
        created["result"]["sessionId"]
    );
    assert_eq!(
        rpc("workflow/write", params).await["result"],
        created["result"]
    );
    assert_eq!(
        rpc("workflow/list", json!({})).await["result"]["workflows"],
        json!([updated["result"]])
    );
    let changes = |connection: &mut ConnectionState| {
        server
            .drain_notifications(connection)
            .iter()
            .filter(|line| line.contains("workflow/changed"))
            .count()
    };
    assert_eq!(changes(&mut other), 2);
    assert_eq!(changes(&mut client), 0);
    assert_eq!(scheduler.jobs().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_background_tasks_require_a_live_authorized_turn() {
    use app_tools::AppToolHost;
    let fixture = Fixture::new().await;
    let root = fixture.start_root("ordinary").await;
    let server = &fixture.server;
    let catalog = server.projects.as_ref().unwrap().workflows().unwrap();
    assert_eq!(
        server
            .workflow_tool(&root.session_id, &root.thread_id)
            .await,
        Some("start_background_task")
    );
    assert_eq!(
        server
            .workflow_tool(
                &root.session_id,
                &ash_protocol::ThreadId::new("other").unwrap()
            )
            .await,
        None
    );
    let context = app_tools::AppToolContext {
        session_id: root.session_id,
        thread_id: root.thread_id,
        turn_id: ash_protocol::TurnId::new("stale").unwrap(),
        call_id: ash_protocol::ToolCallId::new("call").unwrap(),
    };
    let rejected = server
        .execute_async(
            app_tools::AppToolOperation::StartBackgroundTask {
                objective: "Verify the build".into(),
            },
            &context,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;
    assert!(matches!(rejected, Err(core_api::CoreError::Policy(_))));
    assert!(catalog.list().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_proposals_require_confirmation_and_reports_follow_the_confirmed_turn() {
    use app_tools::AppToolHost;
    use serde_json::json;
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let path = root.join("state.sqlite3");
    // Team creation registers agent identities in the shared profile database.
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        ash_state::SqliteThreadStore::open(&path).await.unwrap(),
    )));
    let server = AppServer::new(
        threads,
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_local_projects(&path)
    .await
    .unwrap()
    .with_local_teams(&path)
    .await
    .unwrap()
    .with_symphony_store(Arc::new(ash_symphony::Store::open(&path).unwrap()))
    .with_context_extensions()
    .unwrap();
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut id = 1;
    let mut rpc = async |method: &str, params| {
        id += 1;
        call(&server, &mut host, id, method, params).await
    };
    let project = rpc("symphony/project/create", json!({
        "commandId":"create-app", "projectId":"app", "name":"Desktop", "sourceFolders":[url::Url::from_directory_path(root).unwrap().to_string()]
    })).await;
    assert!(project["result"].is_object(), "{project}");
    let created = rpc(
        "workflow/write",
        json!({
            "workflowId":"release", "commandId":"main", "expectedRevision":0,
            "definition":{"name":"Launch","goal":"Prepare","projectIds":["app"],"targets":[]}
        }),
    )
    .await;
    let main: ash_protocol::WorkflowRecord =
        serde_json::from_value(created["result"].clone()).unwrap();
    assert_eq!(
        server
            .workflow_tool(&main.session_id, &main.thread_id)
            .await,
        Some("propose_workflow_task")
    );
    let mut context = app_tools::AppToolContext {
        session_id: main.session_id.clone(),
        thread_id: main.thread_id.clone(),
        turn_id: ash_protocol::TurnId::new("source").unwrap(),
        call_id: ash_protocol::ToolCallId::new("proposal").unwrap(),
    };
    let propose = async |context: &app_tools::AppToolContext| {
        server
            .execute_async(
                app_tools::AppToolOperation::ProposeWorkflowTask {
                    route: ash_protocol::WorkflowRoute::Session,
                    objective: "Review packaging".into(),
                },
                context,
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
    };
    let suggestion = propose(&context).await.unwrap();
    assert_eq!(propose(&context).await.unwrap(), suggestion);
    context.call_id = ash_protocol::ToolCallId::new("second").unwrap();
    let second = propose(&context).await.unwrap();
    let activity = json!({"workflowId":"release"});
    let before = rpc("workflow/activity", activity.clone()).await;
    assert_eq!(before["result"]["proposals"].as_array().unwrap().len(), 2);
    assert_eq!(
        rpc("workflow/list", json!({})).await["result"]["workflows"][0]["definition"]["targets"],
        json!([])
    );
    rpc(
        "workflow/dismiss",
        json!({"workflowId":"release","commandId":second["commandId"]}),
    )
    .await;
    let request = json!({
        "workflowId":"release","commandId":suggestion["commandId"],"expectedRevision":1,"objective":"Review packaging",
        "destination":{"type":"session","projectId":"app","root":null,"team":null}
    });
    let mut rejected = request.clone();
    rejected["commandId"] = second["commandId"].clone();
    assert!(rpc("workflow/dispatch", rejected).await["error"].is_object());
    let dispatch = rpc("workflow/dispatch", request.clone()).await;
    assert_eq!(dispatch["result"]["type"], "session", "{dispatch}");
    assert_eq!(
        rpc("workflow/dispatch", request.clone()).await["result"],
        dispatch["result"]
    );
    let mut changed = request;
    changed["objective"] = json!("Changed");
    assert!(rpc("workflow/dispatch", changed).await["error"].is_object());
    context.session_id = serde_json::from_value(dispatch["result"]["sessionId"].clone()).unwrap();
    context.thread_id = serde_json::from_value(dispatch["result"]["threadId"].clone()).unwrap();
    assert!(propose(&context).await.is_err());
    for _ in 0..100 {
        let report = rpc("workflow/activity", activity.clone()).await;
        if !report["result"]["reports"].as_array().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let progress = rpc("workflow/activity", activity.clone()).await;
    assert_eq!(progress["result"]["proposals"], json!([]));
    assert_eq!(progress["result"]["pending"], json!([]));
    let report = &progress["result"]["reports"][0];
    assert_eq!(report["status"], "completed", "{progress}");
    assert_eq!(report["target"], dispatch["result"]);
    assert!(
        report["excerpt"]
            .as_str()
            .unwrap()
            .contains("Review packaging"),
        "{report}"
    );
    assert!(
        server
            .threads
            .read_thread(&main.thread_id)
            .await
            .unwrap()
            .turns
            .is_empty()
    );
    let append = json!({"workflowId":"release","commandId":"continue","expectedRevision":2,"objective":"/team literal",
        "destination":{"type":"append","sessionId":context.session_id, "threadId":context.thread_id}});
    assert_eq!(
        rpc("workflow/dispatch", append.clone()).await["result"],
        dispatch["result"]
    );
    assert_eq!(
        rpc("workflow/dispatch", append).await["result"],
        dispatch["result"]
    );
    assert_eq!(
        server
            .threads
            .read_thread(&context.thread_id)
            .await
            .unwrap()
            .turns
            .len(),
        2
    );
    let team = rpc("team/command",json!({
        "commandId":"team","teamId":"eng","expectedRevision":0,"command":{"type":"create","name":"Engineering","description":"","coordinatorId":"lead",
        "members":[{"agentId":"lead","name":"Lead","responsibility":"Coordinate","role":{"type":"default"}},{"agentId":"qa","name":"QA","responsibility":"Test","role":{"type":"default"}}]}
    })).await;
    assert_eq!(team["result"]["team"]["revision"], 1, "{team}");
    let assignment = json!({"workflowId":"release","commandId":"staff","expectedRevision":2,"objective":"Verify the build",
        "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"eng","revision":1}}});
    let staffed = rpc("workflow/dispatch", assignment.clone()).await;
    assert_eq!(staffed["result"]["type"], "session", "{staffed}");
    let updated = rpc("team/command",json!({"commandId":"change","teamId":"eng","expectedRevision":1,"command":{"type":"removeMember","agentId":"qa"}})).await;
    assert_eq!(updated["result"]["team"]["revision"], 2);
    assert_eq!(
        rpc("workflow/dispatch", assignment.clone()).await["result"],
        staffed["result"]
    );
    let run_id =
        super::workflow_dispatch::step(&serde_json::from_value(assignment).unwrap(), "run");
    assert_eq!(
        rpc("team/run/read", json!({"runId":run_id})).await["result"]["run"]["members"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let issue = json!({"workflowId":"release","commandId":"board","expectedRevision":3,"objective":"Review logs",
        "destination":{"type":"issue","projectId":"app","directory":root,"template":"development","mode":"backlog"}});
    let job = rpc("workflow/dispatch", issue.clone()).await;
    assert_eq!(job["result"]["type"], "issue", "{job}");
    assert_eq!(
        rpc("workflow/dispatch", issue).await["result"],
        job["result"]
    );
    assert_eq!(server.symphony.as_ref().unwrap().jobs().unwrap().len(), 1);
    assert_eq!(
        rpc("workflow/list", json!({})).await["result"]["workflows"][0]["definition"]["targets"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_schedule_wakes_once_and_requires_product_opt_in() {
    use serde_json::json;
    let fixture = Fixture::new().await;
    let store = Arc::new(
        ash_automation::AutomationStore::open(&fixture.directory.path().join("state.sqlite3"))
            .await
            .unwrap(),
    );
    let server = fixture.server.with_automation_store(store.clone());
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut id = 1;
    let mut rpc = async |method: &str, params| {
        id += 1;
        call(&server, &mut host, id, method, params).await
    };
    let main = rpc(
        "workflow/write",
        json!({"workflowId":"release", "commandId":"make","expectedRevision":0,
        "definition":{"name":"Release","goal":"Ship","projectIds":[],"targets":[]}}),
    )
    .await["result"]
        .clone();
    let write = json!({"commandId":"write","id":"summary","expectedRevision":0,"status":"enabled",
        "definition":{"title":"Morning check","prompt":"Report progress","directory":"","schedule":{"type":"manual"},
        "session":{"type":"workflow","workflowId":"release","destination":null}}});
    let created = rpc("automation/write", write.clone()).await;
    assert_eq!(created["result"]["revision"], 1, "{created}");
    assert_eq!(
        rpc("automation/list", json!({"includeChat":true})).await["result"]["automations"],
        json!([])
    );
    assert_eq!(
        rpc(
            "automation/list",
            json!({"includeChat":true,"includeWorkflows":true})
        )
        .await["result"]["automations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        rpc("automation/run", json!({"id":"summary","commandId":"old"})).await["error"].is_object()
    );
    let next = |key: &str| json!({"id":"summary","commandId":key,"includeWorkflows":true});
    let response = rpc("automation/run", next("one")).await;
    let run: ash_protocol::AutomationRun =
        serde_json::from_value(response["result"].clone()).unwrap();
    let now = ash_automation::now().unwrap();
    let receipt = server.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(
        receipt.status,
        ash_protocol::AutomationRunStatus::Completed,
        "{receipt:?}"
    );
    assert_eq!(
        server.advance_automation_run(&run, now).await.unwrap(),
        receipt
    );
    let thread = server
        .threads
        .read_thread(receipt.thread_id.as_ref().unwrap())
        .await
        .unwrap();
    assert_eq!(thread.turns.len(), 1);
    assert_eq!(main["threadId"], thread.thread_id.as_str());
    let mut definition = main["definition"].clone();
    definition["paused"] = json!(true);
    let paused = rpc("workflow/write",json!({"workflowId":"release","commandId":"pause","expectedRevision":1,"definition":definition})).await;
    assert_eq!(paused["result"]["revision"], 2);
    // A pause racing with recovery cannot erase a previously accepted delivery.
    assert_eq!(
        server.advance_automation_run(&run, now).await.unwrap(),
        receipt
    );
    store.observe(&receipt).await.unwrap();
    let run =
        serde_json::from_value(rpc("automation/run", next("two")).await["result"].clone()).unwrap();
    let skipped = server.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(skipped.status, ash_protocol::AutomationRunStatus::Skipped);
    assert_eq!(
        server
            .threads
            .read_thread(&thread.thread_id)
            .await
            .unwrap()
            .turns
            .len(),
        1
    );
}
