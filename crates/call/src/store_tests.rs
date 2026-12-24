use super::*;

#[tokio::test]
async fn two_hosts_grant_one_microphone_and_switching_invalidates_old_tickets() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("calls.sqlite");
    let store = CallStore::open(&path).await.unwrap();
    let owner = MemberCredential::generate();
    let created = store.create(&owner, "create").await.unwrap();
    let ready = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    let other = CallStore::open(&path).await.unwrap();
    let (first, second) = {
        let (a, b) = tokio::join!(store.join(&owner, "laptop"), other.join(&owner, "desktop"));
        (a.unwrap(), b.unwrap())
    };
    assert_ne!(first.microphone, second.microphone);
    let changed = store
        .select_device(&owner, "device", ready.revision, "phone")
        .await
        .unwrap();
    assert!(matches!(
        other.join(&owner, "phone").await,
        Err(CallError::NotReady)
    ));
    let ready = store
        .media_completed(&changed.id, changed.revision)
        .await
        .unwrap();
    assert!(other.join(&owner, "phone").await.unwrap().microphone);
    assert!(!other.join(&owner, "laptop").await.unwrap().microphone);
    assert!(!other.join(&owner, "desktop").await.unwrap().microphone);
    assert_ne!(ready.media_room, first.call.media_room);
}

#[tokio::test]
async fn role_changes_rotate_media_and_require_current_owner_revision() {
    let directory = tempfile::tempdir().unwrap();
    let store = CallStore::open(&directory.path().join("calls.sqlite"))
        .await
        .unwrap();
    let owner = MemberCredential::generate();
    let guest = MemberCredential::generate();
    let created = store.create(&owner, "create").await.unwrap();
    let ready = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    let invited = store
        .invite(&owner, "invite", ready.revision, &guest, CallRole::Speaker)
        .await
        .unwrap();
    let old = store.join(&guest, "laptop").await.unwrap();
    assert!(matches!(
        store
            .set_role(
                &guest,
                "role",
                invited.revision,
                &old.member.id,
                CallRole::Listener
            )
            .await,
        Err(CallError::Denied)
    ));
    let rotating = store
        .set_role(
            &owner,
            "role",
            invited.revision,
            &old.member.id,
            CallRole::Listener,
        )
        .await
        .unwrap();
    assert!(matches!(
        store.join(&guest, "laptop").await,
        Err(CallError::NotReady)
    ));
    store
        .media_completed(&rotating.id, rotating.revision)
        .await
        .unwrap();
    let new = store.join(&guest, "laptop").await.unwrap();
    assert_ne!(old.call.media_room, new.call.media_room);
    assert_ne!(old.participant_id, new.participant_id);
    assert!(!new.member.role.can_publish_audio());
}

#[tokio::test]
async fn invitation_scope_revocation_and_recovery_survive_reopen() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("calls.sqlite");
    let owner = MemberCredential::generate();
    let guest = MemberCredential::generate();
    let store = CallStore::open(&path).await.unwrap();
    let created = store.create(&owner, "create").await.unwrap();
    assert!(matches!(
        store.join(&owner, "device").await,
        Err(CallError::NotReady)
    ));
    let active = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    let invited = store
        .invite(&owner, "invite", active.revision, &guest, CallRole::Speaker)
        .await
        .unwrap();
    let grant = store.join(&guest, "guest-device").await.unwrap();
    assert_eq!(grant.call.id, created.id);
    assert_eq!(grant.member.role, CallRole::Speaker);
    assert!(matches!(
        store.end(&guest, "end", invited.revision).await,
        Err(CallError::Denied)
    ));
    let pending = store
        .remove_member(&owner, "remove", invited.revision, &grant.member.id)
        .await
        .unwrap();
    assert_eq!(pending.media_epoch, 2);
    assert_ne!(pending.media_room, active.media_room);
    assert_eq!(
        pending.media_state,
        MediaState::Rotating {
            previous_room: active.media_room
        }
    );
    assert!(matches!(
        store.join(&guest, "guest-device").await,
        Err(CallError::Denied)
    ));
    assert!(matches!(
        store.join(&owner, "device").await,
        Err(CallError::NotReady)
    ));
    drop(store);
    let store = CallStore::open(&path).await.unwrap();
    assert_eq!(store.pending_media().await.unwrap(), vec![pending.clone()]);
    let ready = store
        .media_completed(&pending.id, pending.revision)
        .await
        .unwrap();
    assert_eq!(store.join(&owner, "device").await.unwrap().call, ready);
    assert!(store.pending_media().await.unwrap().is_empty());
    let closing = store.end(&owner, "end", ready.revision).await.unwrap();
    assert!(matches!(
        store.join(&owner, "device").await,
        Err(CallError::NotReady)
    ));
    let closed = store
        .media_completed(&closing.id, closing.revision)
        .await
        .unwrap();
    assert_eq!(closed.media_state, MediaState::Closed);
    assert!(matches!(
        store.join(&owner, "device").await,
        Err(CallError::NotReady)
    ));
}

#[tokio::test]
async fn retries_do_not_duplicate_members_and_conflicting_operations_fail() {
    let directory = tempfile::tempdir().unwrap();
    let store = CallStore::open(&directory.path().join("calls.sqlite"))
        .await
        .unwrap();
    let owner = MemberCredential::generate();
    let guest = MemberCredential::generate();
    let created = store.create(&owner, "create").await.unwrap();
    assert_eq!(store.create(&owner, "create").await.unwrap(), created);
    let ready = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    let first = store
        .invite(&owner, "invite", ready.revision, &guest, CallRole::Listener)
        .await
        .unwrap();
    assert_eq!(
        store
            .invite(&owner, "invite", ready.revision, &guest, CallRole::Listener)
            .await
            .unwrap(),
        first
    );
    assert_eq!(first.members.len(), 2);
    assert!(matches!(
        store
            .invite(&owner, "invite", ready.revision, &guest, CallRole::Speaker)
            .await,
        Err(CallError::Conflict)
    ));
    assert!(matches!(
        store.end(&owner, "end", ready.revision).await,
        Err(CallError::Conflict)
    ));
    assert!(matches!(
        store
            .remove_member(&owner, "self", first.revision, &first.members[0].id)
            .await,
        Err(CallError::Invalid)
    ));
    assert!(matches!(
        store.read(&MemberCredential::generate()).await,
        Err(CallError::Denied)
    ));
    let mut connection = store.connection.lock().await;
    let stored: String =
        sqlx::query_scalar("SELECT credential FROM media_members WHERE member_id=?1")
            .bind(&&first.members[0].id)
            .fetch_one(&mut *connection)
            .await
            .unwrap();
    assert_ne!(stored, owner.expose());
}

fn shared_document() -> crate::CallDocument {
    crate::CallDocument {
        server_url: "https://documents.example".into(),
        room_id: "document-example".into(),
        schema_id: "stanza-sample-v1".into(),
        content_type: "application/vnd.ash.sample-document+json".into(),
        title: "Research notes".into(),
    }
}

#[tokio::test]
async fn shared_documents_are_durable_owner_managed_references_without_media_rotation() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("calls.sqlite");
    let store = CallStore::open(&path).await.unwrap();
    let owner = MemberCredential::generate();
    let guest = MemberCredential::generate();
    let created = store.create(&owner, "create").await.unwrap();
    let ready = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    let invited = store
        .invite(&owner, "invite", ready.revision, &guest, CallRole::Listener)
        .await
        .unwrap();
    let share = crate::CallDocumentChange::Share {
        document: shared_document(),
    };
    assert!(matches!(
        store
            .update_document(&guest, "share", invited.revision, &share)
            .await,
        Err(CallError::Denied)
    ));
    let linked = store
        .update_document(&owner, "share", invited.revision, &share)
        .await
        .unwrap();
    assert_eq!(linked.documents, vec![shared_document()]);
    assert_eq!(linked.media_epoch, invited.media_epoch);
    assert_eq!(linked.media_room, invited.media_room);
    assert_eq!(linked.members, invited.members);
    assert_eq!(
        store
            .update_document(&owner, "share", invited.revision, &share)
            .await
            .unwrap(),
        linked
    );
    let mut changed = shared_document();
    changed.title = "Changed".into();
    assert!(matches!(
        store
            .update_document(
                &owner,
                "share",
                invited.revision,
                &crate::CallDocumentChange::Share { document: changed }
            )
            .await,
        Err(CallError::Conflict)
    ));
    assert!(matches!(
        store
            .update_document(&owner, "stale", invited.revision, &share)
            .await,
        Err(CallError::Conflict)
    ));
    drop(store);
    let reopened = CallStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.read(&guest).await.unwrap().documents,
        linked.documents
    );
    let removed = reopened
        .update_document(
            &owner,
            "unshare",
            linked.revision,
            &crate::CallDocumentChange::Unshare {
                server_url: shared_document().server_url,
                room_id: shared_document().room_id,
            },
        )
        .await
        .unwrap();
    assert!(removed.documents.is_empty());
    let closing = reopened.end(&owner, "end", removed.revision).await.unwrap();
    assert!(matches!(
        reopened
            .update_document(&owner, "closed", closing.revision, &share)
            .await,
        Err(CallError::NotReady)
    ));
}

#[tokio::test]
async fn document_references_reject_unsafe_origins_and_unbounded_metadata() {
    let directory = tempfile::tempdir().unwrap();
    let store = CallStore::open(&directory.path().join("calls.sqlite"))
        .await
        .unwrap();
    let owner = MemberCredential::generate();
    let created = store.create(&owner, "create").await.unwrap();
    let ready = store
        .media_completed(&created.id, created.revision)
        .await
        .unwrap();
    for endpoint in [
        "http://documents.example",
        "https://secret@documents.example",
        "https://documents.example/?token=secret",
        "file:///tmp/doc",
        "https://documents.example/subpath",
        "https://documents.example/",
    ] {
        let mut document = shared_document();
        document.server_url = endpoint.into();
        assert!(
            matches!(
                store
                    .update_document(
                        &owner,
                        "invalid",
                        ready.revision,
                        &crate::CallDocumentChange::Share { document }
                    )
                    .await,
                Err(CallError::Invalid)
            ),
            "{endpoint}"
        );
    }
    let mut document = shared_document();
    document.title = "x".repeat(257);
    assert!(matches!(
        store
            .update_document(
                &owner,
                "invalid",
                ready.revision,
                &crate::CallDocumentChange::Share { document }
            )
            .await,
        Err(CallError::Invalid)
    ));
    assert!(store.read(&owner).await.unwrap().documents.is_empty());
}

#[tokio::test]
async fn existing_stored_calls_open_with_no_shared_documents() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("calls.sqlite");
    let owner = MemberCredential::generate();
    open_calls_concurrently(&path);
    let store = CallStore::open(&path).await.unwrap();
    let call = store.create(&owner, "create").await.unwrap();
    let mut old = serde_json::to_value(&call).unwrap();
    old.as_object_mut().unwrap().remove("documents");
    let database = ash_sqlite::Database::open(&path, ash_sqlite::SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    sqlx::query("UPDATE media_calls SET snapshot=?1 WHERE id=?2")
        .bind(&old.to_string())
        .bind(&&call.id)
        .execute(&mut *connection)
        .await
        .unwrap();
    drop(store);
    let database = ash_sqlite::Database::open(&path, ash_sqlite::SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    sqlx::query("DELETE FROM ash_schema_migrations WHERE component = 'calls'")
        .execute(&mut *connection)
        .await
        .unwrap();
    open_calls_concurrently(&path);

    assert!(
        CallStore::open(&path)
            .await
            .unwrap()
            .read(&owner)
            .await
            .unwrap()
            .documents
            .is_empty()
    );
}

fn open_calls_concurrently(path: &Path) {
    let barrier = std::sync::Barrier::new(4);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(async {
                        barrier.wait();
                        CallStore::open(path).await.unwrap();
                    })
            });
        }
    });
}
