use super::Catalog;
use super::Command;
use super::Error;
use super::Mutation;
use super::ProjectDetails;
use ash_protocol::CommandId;
use ash_protocol::SymphonyProjectId;

fn open(path: &std::path::Path) -> Catalog {
    let store = ash_async_utils::block_on(ash_projects::SqliteProjectStore::open(path)).unwrap();
    Catalog(std::sync::Arc::new(ash_projects::ProjectCoordinator::new(
        std::sync::Arc::new(store),
    )))
}

#[test]
fn catalog_persists_project_revisions_and_replays_commands_after_reopen() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("symphony-catalog.sqlite3");
    let id = SymphonyProjectId::new("delivery").unwrap();
    let create = CommandId::new("create").unwrap();
    let add_source = CommandId::new("add-source").unwrap();
    let archive = CommandId::new("archive").unwrap();
    let restore = CommandId::new("restore").unwrap();
    let delete = CommandId::new("delete").unwrap();
    let catalog = open(&database);
    assert!(catalog.list().unwrap().is_empty());
    let folders = vec![root.path().join("one"), root.path().join("two")];
    let repositories = vec![
        "https://example.test/team/one.git".into(),
        "git@example.test:team/two.git".into(),
    ];
    let details = ProjectDetails {
        name: " Delivery ".into(),
        issue_team_id: Some(ash_protocol::TeamId::new("software").unwrap()),
        description: " Coordinate deliveries. ".into(),
        repository_urls: repositories.clone(),
        source_folders: folders.clone(),
    };
    let mutation = catalog
        .apply(&id, &create, 0, Command::Create(details.clone()))
        .unwrap();
    let Mutation::Committed(created, _) = mutation else {
        panic!("a new project must commit");
    };
    assert_eq!(created.details.name, "Delivery");
    let folder = root.path().to_path_buf();
    catalog
        .apply(
            &id,
            &add_source,
            created.revision,
            Command::AddSourceFolder {
                folder: folder.clone(),
            },
        )
        .unwrap();
    let revision = catalog.read(&id).unwrap().revision;
    catalog
        .apply(&id, &archive, revision, Command::Archive)
        .unwrap();
    drop(catalog);

    let catalog = open(&database);
    let project = catalog.read(&id).unwrap();
    assert_eq!(project.details.description, "Coordinate deliveries.");
    assert_eq!(
        project.details.issue_team_id.as_ref().unwrap().as_str(),
        "software"
    );
    assert_eq!(project.details.repository_urls, repositories);
    assert_eq!(
        project.details.source_folders,
        [folders, vec![folder]].concat()
    );
    assert_eq!(project.revision, 3);
    assert!(project.archived);
    assert!(
        matches!(catalog.apply(&id, &archive, revision, Command::Archive), Ok(Mutation::Replayed(replay)) if replay == project)
    );
    assert!(matches!(
        catalog.apply(&id, &delete, created.revision, Command::Delete),
        Err(Error::Conflict)
    ));
    let Mutation::Committed(project, _) = catalog
        .apply(&id, &restore, project.revision, Command::Restore)
        .unwrap()
    else {
        panic!("restoring the archived project must commit");
    };
    assert!(!project.archived);
    assert_eq!(project.id, id);
    assert!(
        matches!(catalog.apply(&id, &delete, project.revision, Command::Delete), Ok(Mutation::Committed(project, _)) if project.deleted)
    );
    assert!(
        matches!(catalog.apply(&id, &delete, project.revision, Command::Delete), Ok(Mutation::Replayed(project)) if project.deleted)
    );
    assert!(
        matches!(catalog.apply(&id, &create, 0, Command::Create(details)), Ok(Mutation::Replayed(project)) if project == created)
    );
    assert!(matches!(catalog.read(&id), Err(Error::NotFound)));
    assert!(catalog.list().unwrap().is_empty());
}

#[test]
fn replays_name_only_creation_from_a_legacy_receipt() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("legacy.sqlite3");
    let db = fixture(&path);
    ash_async_utils::block_on(async {
        sqlx::raw_sql("CREATE TABLE symphony_projects (project_id TEXT PRIMARY KEY, body TEXT);
        CREATE TABLE symphony_project_commands(command_id TEXT PRIMARY KEY, request TEXT, response TEXT);").execute(&mut *db.lock().await).await.unwrap()
    });
    let details = ProjectDetails {
        name: "Delivery".into(),
        issue_team_id: None,
        description: String::new(),
        repository_urls: Vec::new(),
        source_folders: Vec::new(),
    };
    let body = r#"{"id":"delivery","name":"Delivery","revision":1,"created_at_ms":0,"updated_at_ms":0,"source_folders":[],"default_team_id":null,"deleted":false}"#;
    let request = r#"["delivery",0,{"Create":{"name":"Delivery"}}]"#;
    ash_async_utils::block_on(async {
        sqlx::query("INSERT INTO symphony_projects VALUES ('delivery',?1)")
            .bind(body)
            .execute(&mut *db.lock().await)
            .await
            .unwrap()
    });
    ash_async_utils::block_on(async {
        sqlx::query(
"INSERT INTO symphony_project_commands(command_id, request, response) VALUES ('create', ?1, ?2)",
).bind(request).bind(body).execute(&mut *db.lock().await).await.unwrap()
    });

    let database = root.path().join("projects.db");
    let store =
        ash_async_utils::block_on(ash_projects::SqliteProjectStore::open(&database)).unwrap();
    for _ in 0..2 {
        ash_async_utils::block_on(store.import_once("symphony", async |tx, existing| {
            super::import_legacy(&path, tx, existing)
                .await
                .map_err(|e| e.to_string())
        }))
        .unwrap();
    }
    let catalog = open(&database);
    assert_eq!(catalog.list().unwrap().len(), 1);
    let id = SymphonyProjectId::new("delivery").unwrap();
    let create = CommandId::new("create").unwrap();
    assert!(
        matches!(catalog.apply(&id, &create, 0, Command::Create(details.clone())),
        Ok(Mutation::Replayed(project)) if project.details == details && !project.archived)
    );
}

#[test]
fn import_preserves_both_projects_and_moves_jobs_on_id_collision() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("profile.db");
    let catalog = open(&database);
    let scheduler = crate::Store::open(&database).unwrap();
    let id = SymphonyProjectId::new("delivery").unwrap();
    let job = scheduler
        .submit(
            "queued",
            Some(&id),
            root.path(),
            ash_protocol::SymphonyTemplate::Maintenance,
            "Task",
            "",
            ash_protocol::SymphonySubmitMode::Queue,
        )
        .unwrap();
    catalog
        .apply(
            &id,
            &CommandId::new("original").unwrap(),
            0,
            Command::Create(ProjectDetails {
                name: "Original".into(),
                description: String::new(),
                issue_team_id: None,
                repository_urls: vec![],
                source_folders: vec![],
            }),
        )
        .unwrap();
    let path = root.path().join("legacy.db");
    let db = fixture(&path);
    ash_async_utils::block_on(async {
        sqlx::raw_sql("CREATE TABLE symphony_projects (project_id TEXT PRIMARY KEY, body TEXT);
        CREATE TABLE symphony_project_commands(command_id TEXT PRIMARY KEY, request TEXT, response TEXT);").execute(&mut *db.lock().await).await.unwrap()
    });
    let body = r#"{"id":"delivery","name":"Imported","revision":3,"created_at_ms":1,"updated_at_ms":2,"source_folders":[],"default_team_id":"legacy","deleted":false}"#;
    ash_async_utils::block_on(async {
        sqlx::query("INSERT INTO symphony_projects VALUES ('delivery',?1)")
            .bind(body)
            .execute(&mut *db.lock().await)
            .await
            .unwrap()
    });
    let store =
        ash_async_utils::block_on(ash_projects::SqliteProjectStore::open(&database)).unwrap();
    ash_async_utils::block_on(store.import_once("symphony", async |tx, existing| {
        super::import_legacy(&path, tx, existing)
            .await
            .map_err(|e| e.to_string())
    }))
    .unwrap();
    assert_eq!(catalog.list().unwrap().len(), 2);
    assert_eq!(catalog.read(&id).unwrap().details.name, "Original");
    let owner = scheduler.job(&job).unwrap().project_id.unwrap();
    assert_ne!(owner, id);
    let migrated = catalog.read(&owner).unwrap();
    assert_eq!(migrated.revision, 3);
    assert_eq!(migrated.default_team_id.unwrap().as_str(), "legacy");
    assert_eq!(
        scheduler.project_scope().unwrap(),
        [owner.to_string()].into()
    );
}
fn fixture(path: &std::path::Path) -> ash_sqlite::Database {
    ash_async_utils::block_on(ash_sqlite::Database::open(
        path,
        ash_sqlite::SqliteDurability::Durable,
    ))
    .unwrap()
}
