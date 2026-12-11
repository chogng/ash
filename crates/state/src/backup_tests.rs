use super::*;

fn workspace() -> BackupWorkspace {
    BackupWorkspace {
        id: "workspace".into(),
        folders: vec!["file:///project".into()],
        configuration: None,
        remote_authority: None,
    }
}

fn content(text: &str) -> BackupContent {
    BackupContent {
        resource: "untitled:note".into(),
        type_id: None,
        format: "text.v1".into(),
        content: text.into(),
    }
}

#[test]
fn recovery_pages_bound_escaped_payloads_and_do_not_lose_any_records() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db")).unwrap();
    // Eight individually valid records expand beyond the 320 MiB transport bound in one reply.
    let text = "\0".repeat(7 * 1024 * 1024);
    for index in 0..8 {
        let mut record = content("");
        record.resource = format!("untitled:note-{index}");
        record.content = text.clone();
        store.write("editor", &workspace(), &record, None).unwrap();
    }
    assert!(matches!(
        store.list("editor", "workspace"),
        Err(BackupError::Storage(_))
    ));
    let mut cursor = None;
    let mut resources = Vec::new();
    loop {
        let page = store
            .list_page(
                "editor",
                "workspace",
                cursor.as_deref(),
                None,
                8 * 1024 * 1024,
            )
            .unwrap();
        assert_eq!(page.backups.len(), 1);
        let record = &page.backups[0];
        assert_eq!(record.content.content, text);
        resources.push(record.content.resource.clone());
        cursor = page.next_resource;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(
        resources,
        (0..8)
            .map(|index| format!("untitled:note-{index}"))
            .collect::<Vec<_>>()
    );
    assert!(
        store
            .list_page("other-client", "workspace", None, None, 8 * 1024 * 1024)
            .unwrap()
            .backups
            .is_empty()
    );
    assert!(
        store
            .list_page("editor", "other-workspace", None, None, 8 * 1024 * 1024)
            .unwrap()
            .backups
            .is_empty()
    );
}

#[test]
fn backup_content_and_workspace_survive_restart_and_discard_together() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let first = SqliteBackupStore::open(&path).unwrap();
    let record = first
        .write("electron", &workspace(), &content("unsaved"), None)
        .unwrap();
    drop(first);
    let reopened = SqliteBackupStore::open(&path).unwrap();
    assert_eq!(reopened.workspaces("electron").unwrap(), vec![workspace()]);
    assert_eq!(
        reopened.list("electron", "workspace").unwrap(),
        vec![record.clone()]
    );
    reopened
        .discard(
            "electron",
            "workspace",
            "untitled:note",
            None,
            &record.revision,
        )
        .unwrap();
    assert!(reopened.workspaces("electron").unwrap().is_empty());
    assert!(reopened.list("electron", "workspace").unwrap().is_empty());
}

#[test]
fn concurrent_connections_reject_stale_writes_and_deletes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let first = SqliteBackupStore::open(&path).unwrap();
    let second = SqliteBackupStore::open(&path).unwrap();
    let initial = first
        .write("electron", &workspace(), &content("first"), None)
        .unwrap();
    let latest = second
        .write(
            "electron",
            &workspace(),
            &content("second"),
            Some(&initial.revision),
        )
        .unwrap();
    assert!(matches!(
        first.write(
            "electron",
            &workspace(),
            &content("stale"),
            Some(&initial.revision)
        ),
        Err(BackupError::Conflict)
    ));
    assert!(matches!(
        first.discard(
            "electron",
            "workspace",
            "untitled:note",
            None,
            &initial.revision
        ),
        Err(BackupError::Conflict)
    ));
    assert_eq!(first.list("electron", "workspace").unwrap(), vec![latest]);
}

#[test]
fn product_formats_and_workspaces_are_isolated_and_retries_are_idempotent() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db")).unwrap();
    let electron = store
        .write("electron", &workspace(), &content("editor"), None)
        .unwrap();
    let mut draft = content("composer draft");
    draft.format = "composer.v1".into();
    let tui = store.write("tui", &workspace(), &draft, None).unwrap();
    assert_eq!(
        store
            .write("electron", &workspace(), &content("editor"), None)
            .unwrap(),
        electron
    );
    assert_eq!(store.list("tui", "workspace").unwrap(), vec![tui]);
    assert!(
        store
            .list("electron", "other-workspace")
            .unwrap()
            .is_empty()
    );
    store
        .discard(
            "electron",
            "workspace",
            "untitled:note",
            None,
            &electron.revision,
        )
        .unwrap();
    let recreated = store
        .write("electron", &workspace(), &content("new editor"), None)
        .unwrap();
    assert_ne!(recreated.revision, electron.revision);
    assert!(matches!(
        store.discard(
            "electron",
            "workspace",
            "untitled:note",
            None,
            &electron.revision
        ),
        Err(BackupError::Conflict)
    ));
}

#[test]
fn moving_recovery_is_atomic_and_keeps_unrelated_target_records() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).unwrap();
    let source = store
        .write("editor", &workspace(), &content("source draft"), None)
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    target.configuration = Some("file:///saved.ash-workspace".into());
    let mut unrelated = content("other recovery");
    unrelated.resource = "untitled:other".into();
    let other = store.write("editor", &target, &unrelated, None).unwrap();
    let moved = store
        .move_records(
            "editor",
            "workspace",
            &target,
            &[(
                source.content.resource.clone(),
                None,
                source.revision.clone(),
            )],
        )
        .unwrap();
    assert_eq!(
        moved,
        vec![(
            source.content.resource.clone(),
            None,
            source.revision.clone()
        )]
    );
    drop(store);
    let reopened = SqliteBackupStore::open(&path).unwrap();
    assert!(reopened.list("editor", "workspace").unwrap().is_empty());
    let records = reopened.list("editor", "saved").unwrap();
    assert!(records.contains(&source));
    assert!(records.contains(&other));
    assert_eq!(reopened.workspaces("editor").unwrap(), vec![target]);
}

#[test]
fn a_late_destination_conflict_rolls_back_preceding_moves() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db")).unwrap();
    let first = store
        .write("editor", &workspace(), &content("first"), None)
        .unwrap();
    let mut second_content = content("second");
    second_content.resource = "untitled:second".into();
    let second = store
        .write("editor", &workspace(), &second_content, None)
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    second_content.content = "different writer".into();
    let collision = store
        .write("editor", &target, &second_content, None)
        .unwrap();
    let expected = vec![
        (first.content.resource.clone(), None, first.revision.clone()),
        (
            second.content.resource.clone(),
            None,
            second.revision.clone(),
        ),
    ];
    assert!(matches!(
        store.move_records("editor", "workspace", &target, &expected),
        Err(BackupError::Conflict)
    ));
    let records = store.list("editor", "workspace").unwrap();
    assert!(records.contains(&first));
    assert!(records.contains(&second));
    assert_eq!(store.list("editor", "saved").unwrap(), vec![collision]);
}

#[test]
fn a_concurrent_source_writer_and_storage_failure_cannot_erase_recovery() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).unwrap();
    let old = store
        .write("editor", &workspace(), &content("old"), None)
        .unwrap();
    let peer = SqliteBackupStore::open(&path).unwrap();
    let latest = peer
        .write(
            "editor",
            &workspace(),
            &content("latest"),
            Some(&old.revision),
        )
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    assert!(matches!(
        store.move_records(
            "editor",
            "workspace",
            &target,
            &[(old.content.resource.clone(), None, old.revision)]
        ),
        Err(BackupError::Conflict)
    ));
    store.connection.lock().unwrap().execute_batch("CREATE TRIGGER fail_move BEFORE DELETE ON backup_contents WHEN OLD.workspace_id = 'workspace' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").unwrap();
    assert!(matches!(
        store.move_records(
            "editor",
            "workspace",
            &target,
            &[(
                latest.content.resource.clone(),
                None,
                latest.revision.clone()
            )]
        ),
        Err(BackupError::Storage(_))
    ));
    assert_eq!(store.list("editor", "workspace").unwrap(), vec![latest]);
    assert!(store.list("editor", "saved").unwrap().is_empty());
}

#[test]
fn recovery_accepts_the_workspace_folder_limit() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db")).unwrap();
    let mut workspace = workspace();
    workspace.folders = (0..256)
        .map(|index| format!("file:///root-{index}"))
        .collect();
    assert!(
        store
            .write("editor", &workspace, &content("many roots"), None)
            .is_ok()
    );
}

#[test]
fn typed_records_share_a_resource_without_sharing_revisions_or_pages() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).unwrap();
    let mut first = content(&"a".repeat(5 * 1024 * 1024));
    first.type_id = Some("text".into());
    let mut second = content(&"b".repeat(5 * 1024 * 1024));
    second.type_id = Some("document".into());
    let first = store.write("editor", &workspace(), &first, None).unwrap();
    let second = store.write("editor", &workspace(), &second, None).unwrap();
    drop(store);
    let store = SqliteBackupStore::open(&path).unwrap();
    let page = store
        .list_page("editor", "workspace", None, None, 8 * 1024 * 1024)
        .unwrap();
    assert_eq!(page.backups, vec![second.clone()]);
    let next = store
        .list_page(
            "editor",
            "workspace",
            page.next_resource.as_deref(),
            page.next_type_id.as_deref(),
            8 * 1024 * 1024,
        )
        .unwrap();
    assert_eq!(next.backups, vec![first.clone()]);
    let mut target = workspace();
    target.id = "saved".into();
    let moved = store
        .move_records(
            "editor",
            "workspace",
            &target,
            &[(
                first.content.resource.clone(),
                first.content.type_id.clone(),
                first.revision.clone(),
            )],
        )
        .unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(
        store
            .read("editor", "saved", &first.content.resource, Some("text"))
            .unwrap(),
        Some(first)
    );
    assert!(matches!(
        store.discard(
            "editor",
            "workspace",
            &second.content.resource,
            Some("document"),
            "wrong-revision"
        ),
        Err(BackupError::Conflict)
    ));
    assert_eq!(
        store
            .read(
                "editor",
                "workspace",
                &second.content.resource,
                Some("document")
            )
            .unwrap(),
        Some(second)
    );
}

#[test]
fn upgrading_a_v1_backup_keeps_its_revision_and_recovers_its_working_copy_type() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let mut connection = open_sqlite_database(&path, SqliteDurability::Durable).unwrap();
    Migrator::new(
        "backups",
        &[Migration::sql(
            1,
            include_str!("../migrations/backups/0001_backups.sql"),
        )],
    )
    .run(&mut connection)
    .unwrap();
    let workspace = workspace();
    connection
        .execute(
            "INSERT INTO backup_workspaces VALUES ('editor', ?1, ?2)",
            params![workspace.id, serde_json::to_string(&workspace).unwrap()],
        )
        .unwrap();
    let typed_content = r#"{"kind":"text","typeId":"textFile","content":"draft"}"#;
    connection.execute(
        "INSERT INTO backup_contents VALUES ('editor', 'workspace', 'file:///draft', 'ash.working-copy.v1', ?1, 'original', 123)",
        [typed_content],
    ).unwrap();
    connection.execute(
        "INSERT INTO backup_contents VALUES ('editor', 'workspace', 'file:///opaque', 'ash.working-copy.v1', 'unreadable payload', 'opaque', 124)",
        [],
    ).unwrap();
    drop(connection);

    let store = SqliteBackupStore::open(&path).unwrap();
    let typed = store
        .read("editor", "workspace", "file:///draft", Some("textFile"))
        .unwrap()
        .unwrap();
    assert_eq!(typed.revision, "original");
    assert_eq!(typed.updated_at, 123);
    assert_eq!(typed.content.content, typed_content);
    let legacy = store
        .read("editor", "workspace", "file:///opaque", Some(""))
        .unwrap()
        .unwrap();
    assert_eq!(legacy.content.type_id, None);
    assert_eq!(legacy.content.content, "unreadable payload");
}
