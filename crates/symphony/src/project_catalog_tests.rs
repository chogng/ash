use super::Catalog;
use super::Command;
use super::Error;
use super::Mutation;
use ash_protocol::CommandId;
use ash_protocol::SymphonyProjectId;

#[test]
fn catalog_persists_project_revisions_and_replays_commands_after_reopen() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("symphony-catalog.sqlite3");
    let id = SymphonyProjectId::new("delivery").unwrap();
    let create = CommandId::new("create").unwrap();
    let add_source = CommandId::new("add-source").unwrap();
    let delete = CommandId::new("delete").unwrap();
    let catalog = Catalog::open(&database).unwrap();
    assert!(catalog.list().unwrap().is_empty());
    let mutation = catalog
        .apply(
            &id,
            &create,
            0,
            Command::Create {
                name: " Delivery ".into(),
            },
        )
        .unwrap();
    let Mutation::Committed(created) = mutation else {
        panic!("a new project must commit");
    };
    assert_eq!(created.name, "Delivery");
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
    drop(catalog);

    let catalog = Catalog::open(&database).unwrap();
    let project = catalog.read(&id).unwrap();
    assert_eq!(project.source_folders, vec![folder]);
    assert_eq!(project.revision, 2);
    assert!(matches!(
        catalog.apply(&id, &delete, created.revision, Command::Delete),
        Err(Error::Conflict)
    ));
    assert!(
        matches!(catalog.apply(&id, &delete, project.revision, Command::Delete), Ok(Mutation::Committed(project)) if project.deleted)
    );
    assert!(
        matches!(catalog.apply(&id, &delete, project.revision, Command::Delete), Ok(Mutation::Replayed(project)) if project.deleted)
    );
    assert!(
        matches!(catalog.apply(&id, &create, 0, Command::Create { name: " Delivery ".into() }), Ok(Mutation::Replayed(project)) if project == created)
    );
    assert!(matches!(catalog.read(&id), Err(Error::NotFound)));
    assert!(catalog.list().unwrap().is_empty());
}
