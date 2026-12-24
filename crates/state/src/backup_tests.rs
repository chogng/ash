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

#[tokio::test]
async fn recovery_pages_bound_escaped_payloads_and_do_not_lose_any_records() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db"))
        .await
        .unwrap();
    // Eight individually valid records expand beyond the 320 MiB transport bound in one reply.
    let text = "\0".repeat(7 * 1024 * 1024);
    for index in 0..8 {
        let mut record = content("");
        record.resource = format!("untitled:note-{index}");
        record.content = text.clone();
        store
            .write("editor", &workspace(), &record, None)
            .await
            .unwrap();
    }
    assert!(matches!(
        store.list("editor", "workspace").await,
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
            .await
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
            .await
            .unwrap()
            .backups
            .is_empty()
    );
    assert!(
        store
            .list_page("editor", "other-workspace", None, None, 8 * 1024 * 1024)
            .await
            .unwrap()
            .backups
            .is_empty()
    );
}

#[tokio::test]
async fn backup_content_and_workspace_survive_restart_and_discard_together() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let first = SqliteBackupStore::open(&path).await.unwrap();
    let record = first
        .write("electron", &workspace(), &content("unsaved"), None)
        .await
        .unwrap();
    drop(first);
    let reopened = SqliteBackupStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.workspaces("electron").await.unwrap(),
        vec![workspace()]
    );
    assert_eq!(
        reopened.list("electron", "workspace").await.unwrap(),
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
        .await
        .unwrap();
    assert!(reopened.workspaces("electron").await.unwrap().is_empty());
    assert!(
        reopened
            .list("electron", "workspace")
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn concurrent_connections_reject_stale_writes_and_deletes() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let first = SqliteBackupStore::open(&path).await.unwrap();
    let second = SqliteBackupStore::open(&path).await.unwrap();
    let initial = first
        .write("electron", &workspace(), &content("first"), None)
        .await
        .unwrap();
    let latest = second
        .write(
            "electron",
            &workspace(),
            &content("second"),
            Some(&initial.revision),
        )
        .await
        .unwrap();
    assert!(matches!(
        first
            .write(
                "electron",
                &workspace(),
                &content("stale"),
                Some(&initial.revision)
            )
            .await,
        Err(BackupError::Conflict)
    ));
    assert!(matches!(
        first
            .discard(
                "electron",
                "workspace",
                "untitled:note",
                None,
                &initial.revision
            )
            .await,
        Err(BackupError::Conflict)
    ));
    assert_eq!(
        first.list("electron", "workspace").await.unwrap(),
        vec![latest]
    );
}

#[tokio::test]
async fn product_formats_and_workspaces_are_isolated_and_retries_are_idempotent() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db"))
        .await
        .unwrap();
    let electron = store
        .write("electron", &workspace(), &content("editor"), None)
        .await
        .unwrap();
    let mut draft = content("composer draft");
    draft.format = "composer.v1".into();
    let tui = store
        .write("tui", &workspace(), &draft, None)
        .await
        .unwrap();
    assert_eq!(
        store
            .write("electron", &workspace(), &content("editor"), None)
            .await
            .unwrap(),
        electron
    );
    assert_eq!(store.list("tui", "workspace").await.unwrap(), vec![tui]);
    assert!(
        store
            .list("electron", "other-workspace")
            .await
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
        .await
        .unwrap();
    let recreated = store
        .write("electron", &workspace(), &content("new editor"), None)
        .await
        .unwrap();
    assert_ne!(recreated.revision, electron.revision);
    assert!(matches!(
        store
            .discard(
                "electron",
                "workspace",
                "untitled:note",
                None,
                &electron.revision
            )
            .await,
        Err(BackupError::Conflict)
    ));
}

#[tokio::test]
async fn moving_recovery_is_atomic_and_keeps_unrelated_target_records() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).await.unwrap();
    let source = store
        .write("editor", &workspace(), &content("source draft"), None)
        .await
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    target.configuration = Some("file:///saved.ash-workspace".into());
    let mut unrelated = content("other recovery");
    unrelated.resource = "untitled:other".into();
    let other = store
        .write("editor", &target, &unrelated, None)
        .await
        .unwrap();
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
        .await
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
    let reopened = SqliteBackupStore::open(&path).await.unwrap();
    assert!(
        reopened
            .list("editor", "workspace")
            .await
            .unwrap()
            .is_empty()
    );
    let records = reopened.list("editor", "saved").await.unwrap();
    assert!(records.contains(&source));
    assert!(records.contains(&other));
    assert_eq!(reopened.workspaces("editor").await.unwrap(), vec![target]);
}

#[tokio::test]
async fn a_late_destination_conflict_rolls_back_preceding_moves() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db"))
        .await
        .unwrap();
    let first = store
        .write("editor", &workspace(), &content("first"), None)
        .await
        .unwrap();
    let mut second_content = content("second");
    second_content.resource = "untitled:second".into();
    let second = store
        .write("editor", &workspace(), &second_content, None)
        .await
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    second_content.content = "different writer".into();
    let collision = store
        .write("editor", &target, &second_content, None)
        .await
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
        store
            .move_records("editor", "workspace", &target, &expected)
            .await,
        Err(BackupError::Conflict)
    ));
    let records = store.list("editor", "workspace").await.unwrap();
    assert!(records.contains(&first));
    assert!(records.contains(&second));
    assert_eq!(
        store.list("editor", "saved").await.unwrap(),
        vec![collision]
    );
}

#[tokio::test]
async fn a_concurrent_source_writer_and_storage_failure_cannot_erase_recovery() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).await.unwrap();
    let old = store
        .write("editor", &workspace(), &content("old"), None)
        .await
        .unwrap();
    let peer = SqliteBackupStore::open(&path).await.unwrap();
    let latest = peer
        .write(
            "editor",
            &workspace(),
            &content("latest"),
            Some(&old.revision),
        )
        .await
        .unwrap();
    let mut target = workspace();
    target.id = "saved".into();
    assert!(matches!(
        store
            .move_records(
                "editor",
                "workspace",
                &target,
                &[(old.content.resource.clone(), None, old.revision)]
            )
            .await,
        Err(BackupError::Conflict)
    ));
    sqlx::raw_sql("CREATE TRIGGER fail_move BEFORE DELETE ON backup_contents WHEN OLD.workspace_id = 'workspace' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").execute(&mut *store.connection.lock().await).await.unwrap();
    assert!(matches!(
        store
            .move_records(
                "editor",
                "workspace",
                &target,
                &[(
                    latest.content.resource.clone(),
                    None,
                    latest.revision.clone()
                )]
            )
            .await,
        Err(BackupError::Storage(_))
    ));
    assert_eq!(
        store.list("editor", "workspace").await.unwrap(),
        vec![latest]
    );
    assert!(store.list("editor", "saved").await.unwrap().is_empty());
}

#[tokio::test]
async fn recovery_accepts_the_workspace_folder_limit() {
    let directory = tempfile::tempdir().unwrap();
    let store = SqliteBackupStore::open(&directory.path().join("state.db"))
        .await
        .unwrap();
    let mut workspace = workspace();
    workspace.folders = (0..256)
        .map(|index| format!("file:///root-{index}"))
        .collect();
    assert!(
        store
            .write("editor", &workspace, &content("many roots"), None)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn typed_records_share_a_resource_without_sharing_revisions_or_pages() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let store = SqliteBackupStore::open(&path).await.unwrap();
    let mut first = content(&"a".repeat(5 * 1024 * 1024));
    first.type_id = Some("text".into());
    let mut second = content(&"b".repeat(5 * 1024 * 1024));
    second.type_id = Some("document".into());
    let first = store
        .write("editor", &workspace(), &first, None)
        .await
        .unwrap();
    let second = store
        .write("editor", &workspace(), &second, None)
        .await
        .unwrap();
    drop(store);
    let store = SqliteBackupStore::open(&path).await.unwrap();
    let page = store
        .list_page("editor", "workspace", None, None, 8 * 1024 * 1024)
        .await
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
        .await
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
        .await
        .unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(
        store
            .read("editor", "saved", &first.content.resource, Some("text"))
            .await
            .unwrap(),
        Some(first)
    );
    assert!(matches!(
        store
            .discard(
                "editor",
                "workspace",
                &second.content.resource,
                Some("document"),
                "wrong-revision"
            )
            .await,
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
            .await
            .unwrap(),
        Some(second)
    );
}

#[tokio::test]
async fn upgrading_a_v1_backup_keeps_its_revision_and_recovers_its_working_copy_type() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.db");
    let mut connection = crate::test_connection(&path).await;
    Migrator::new(
        "backups",
        &[Migration::sql(
            1,
            include_str!("../migrations/backups/0001_backups.sql"),
        )],
    )
    .run_async(&mut connection)
    .await
    .unwrap();
    let workspace = workspace();
    sqlx::query("INSERT INTO backup_workspaces VALUES ('editor', ?1, ?2)")
        .bind(&workspace.id)
        .bind(serde_json::to_string(&workspace).unwrap())
        .execute(&mut connection)
        .await
        .unwrap();
    let typed_content = r#"{"kind":"text","typeId":"textFile","content":"draft"}"#;
    sqlx::query(
        "INSERT INTO backup_contents VALUES ('editor', 'workspace', 'file:///draft', 'ash.working-copy.v1', ?1, 'original', 123)",
    ).bind(&typed_content).execute(&mut connection).await.unwrap();
    sqlx::query(
        "INSERT INTO backup_contents VALUES ('editor', 'workspace', 'file:///opaque', 'ash.working-copy.v1', 'unreadable payload', 'opaque', 124)",
    ).execute(&mut connection).await.unwrap();
    drop(connection);

    let store = SqliteBackupStore::open(&path).await.unwrap();
    let typed = store
        .read("editor", "workspace", "file:///draft", Some("textFile"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(typed.revision, "original");
    assert_eq!(typed.updated_at, 123);
    assert_eq!(typed.content.content, typed_content);
    let legacy = store
        .read("editor", "workspace", "file:///opaque", Some(""))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(legacy.content.type_id, None);
    assert_eq!(legacy.content.content, "unreadable payload");
}
