use super::Catalog;
use super::Command;
use super::Error;
use super::Mutation;
use super::ProjectDetails;
use ash_protocol::CommandId;
use ash_protocol::SymphonyProjectId;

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
    let catalog = Catalog::open(&database).unwrap();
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
    let Mutation::Committed(created) = mutation else {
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

    let catalog = Catalog::open(&database).unwrap();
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
    let Mutation::Committed(project) = catalog
        .apply(&id, &restore, project.revision, Command::Restore)
        .unwrap()
    else {
        panic!("restoring the archived project must commit");
    };
    assert!(!project.archived);
    assert_eq!(project.id, id);
    assert!(
        matches!(catalog.apply(&id, &delete, project.revision, Command::Delete), Ok(Mutation::Committed(project)) if project.deleted)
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
    let catalog = Catalog::open(std::path::Path::new(":memory:")).unwrap();
    let details = ProjectDetails {
        name: "Delivery".into(),
        issue_team_id: None,
        description: String::new(),
        repository_urls: Vec::new(),
        source_folders: Vec::new(),
    };
    let body = r#"{"id":"delivery","name":"Delivery","revision":1,"created_at_ms":0,"updated_at_ms":0,"source_folders":[],"default_team_id":null,"deleted":false}"#;
    let request = r#"["delivery",0,{"Create":{"name":"Delivery"}}]"#;
    catalog.connection.lock().unwrap().execute(
        "INSERT INTO symphony_project_commands(command_id, request, response) VALUES ('create', ?1, ?2)",
        [request, body],
    ).unwrap();

    let id = SymphonyProjectId::new("delivery").unwrap();
    let create = CommandId::new("create").unwrap();
    assert!(
        matches!(catalog.apply(&id, &create, 0, Command::Create(details.clone())),
        Ok(Mutation::Replayed(project)) if project.details == details && !project.archived)
    );
}
