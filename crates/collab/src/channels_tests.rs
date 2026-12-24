use super::*;

async fn edit(
    store: &ChannelStore,
    actor: &ChannelCredential,
    snapshot: &ChannelSnapshot,
    change: ChannelChange,
) -> Result<ChannelSnapshot, ChannelError> {
    store
        .edit(
            actor,
            ChannelEditParams {
                space_id: snapshot.id.clone(),
                revision: snapshot.revision,
                change,
            },
        )
        .await
}

#[tokio::test]
async fn persistent_tree_membership_permissions_and_revocation_across_hosts() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("collab.sqlite");
    let host_a = ChannelStore::open(&path).await.unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let editor = ChannelCredential::generate().unwrap();
    let viewer = ChannelCredential::generate().unwrap();
    let mut state = host_a.create(&owner, "Ash", "Lance").await.unwrap();
    assert_eq!(state, host_a.create(&owner, "Ash", "Lance").await.unwrap());
    for (token, role, name) in [
        (&editor, ChannelRole::Editor, "Editor"),
        (&viewer, ChannelRole::Viewer, "Visitor"),
    ] {
        state = host_a
            .invite(
                &owner,
                ChannelInvite {
                    params: ChannelInviteParams {
                        space_id: state.id.clone(),
                        revision: state.revision,
                        name: name.into(),
                        role,
                    },
                    credential: token.expose().into(),
                },
            )
            .await
            .unwrap();
    }
    let host_b = ChannelStore::open(&path).await.unwrap();
    let create = || ChannelChange::Create {
        name: "rooms".into(),
        parent_id: None,
    };
    assert_eq!(
        edit(&host_b, &viewer, &state, create()).await,
        Err(ChannelError::Denied)
    );
    let stale = state.clone();
    state = edit(&host_b, &editor, &state, create()).await.unwrap();
    assert_eq!(
        edit(&host_a, &owner, &stale, create()).await,
        Err(ChannelError::Conflict)
    );
    let parent = state.channels[0].id.clone();
    state = edit(
        &host_a,
        &owner,
        &state,
        ChannelChange::Create {
            name: "design".into(),
            parent_id: Some(parent.clone()),
        },
    )
    .await
    .unwrap();
    assert_eq!(host_b.read(&viewer).await.unwrap().channels, state.channels);
    let viewer_id = host_b.read(&viewer).await.unwrap().member_id;
    let set_role = || ChannelChange::SetRole {
        member_id: viewer_id.clone(),
        role: ChannelRole::Editor,
    };
    assert_eq!(
        edit(&host_b, &editor, &state, set_role()).await,
        Err(ChannelError::Denied)
    );
    state = edit(&host_a, &owner, &state, set_role()).await.unwrap();
    state = edit(
        &host_b,
        &viewer,
        &state,
        ChannelChange::Rename {
            channel_id: parent.clone(),
            name: "meetings".into(),
        },
    )
    .await
    .unwrap();
    state = edit(
        &host_a,
        &owner,
        &state,
        ChannelChange::RemoveMember {
            member_id: viewer_id,
        },
    )
    .await
    .unwrap();
    assert_eq!(host_b.read(&viewer).await, Err(ChannelError::Denied));
    assert_eq!(
        edit(&host_b, &viewer, &state, create()).await,
        Err(ChannelError::Denied)
    );
    state = edit(
        &host_b,
        &editor,
        &state,
        ChannelChange::Remove { channel_id: parent },
    )
    .await
    .unwrap();
    assert!(state.channels.is_empty());
    let owner_id = host_a.read(&owner).await.unwrap().member_id;
    assert_eq!(
        edit(
            &host_a,
            &owner,
            &state,
            ChannelChange::SetRole {
                member_id: owner_id,
                role: ChannelRole::Viewer
            }
        )
        .await,
        Err(ChannelError::Invalid)
    );
    let stranger = ChannelCredential::generate().unwrap();
    let other = host_a
        .create(&stranger, "Private", "Someone")
        .await
        .unwrap();
    assert_eq!(
        edit(&host_b, &editor, &other, create()).await,
        Err(ChannelError::Conflict)
    );
    drop(host_a);
    drop(host_b);
    let restarted = ChannelStore::open(&path).await.unwrap();
    assert_eq!(restarted.read(&owner).await.unwrap().members.len(), 2);
    assert!(restarted.read(&editor).await.unwrap().channels.is_empty());
    assert_eq!(restarted.read(&viewer).await, Err(ChannelError::Denied));
    let database = ash_sqlite::Database::open(&path, ash_sqlite::SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    let hashes =
        sqlx::query_scalar::<_, String>("SELECT credential FROM collaboration_channel_members")
            .fetch_all(&mut *connection)
            .await
            .unwrap();
    assert!(!hashes.contains(&owner.expose().to_string()));
}

#[tokio::test]
async fn validates_hierarchy_names_and_concurrent_writers() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("collab.sqlite");
    let store = ChannelStore::open(&path).await.unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let state = store.create(&owner, "Workspace", "Owner").await.unwrap();
    for name in ["", "invalid/name", "control\nname", &"x".repeat(81)] {
        assert_eq!(
            edit(
                &store,
                &owner,
                &state,
                ChannelChange::Create {
                    name: name.into(),
                    parent_id: None
                }
            )
            .await,
            Err(ChannelError::Invalid)
        );
    }
    assert_eq!(
        edit(
            &store,
            &owner,
            &state,
            ChannelChange::Create {
                name: "child".into(),
                parent_id: Some("missing".into())
            }
        )
        .await,
        Err(ChannelError::Invalid)
    );
    let state = edit(
        &store,
        &owner,
        &state,
        ChannelChange::Create {
            name: "General".into(),
            parent_id: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        edit(
            &store,
            &owner,
            &state,
            ChannelChange::Create {
                name: "general".into(),
                parent_id: None
            }
        )
        .await,
        Err(ChannelError::Conflict)
    );
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers: Vec<_> = (0..2)
        .map(|index| {
            let path = path.clone();
            let owner = ChannelCredential::parse(owner.expose().into()).unwrap();
            let state = state.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(async {
                        let store = ChannelStore::open(&path).await.unwrap();
                        barrier.wait();
                        edit(
                            &store,
                            &owner,
                            &state,
                            ChannelChange::Create {
                                name: format!("new-{index}"),
                                parent_id: None,
                            },
                        )
                        .await
                    })
            })
        })
        .collect();
    let results: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| **r == Err(ChannelError::Conflict))
            .count(),
        1
    );
}

#[tokio::test]
async fn restricted_discussions_enforce_membership_for_history_edits_notes_and_calls() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("discussions.sqlite");
    let store = ChannelStore::open(&path).await.unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let guest = ChannelCredential::generate().unwrap();
    let state = store.create(&owner, "Team", "Alice").await.unwrap();
    let state = store
        .invite(
            &owner,
            ChannelInvite {
                params: ChannelInviteParams {
                    space_id: state.id,
                    revision: state.revision,
                    name: "Bob".into(),
                    role: ChannelRole::Editor,
                },
                credential: guest.expose().into(),
            },
        )
        .await
        .unwrap();
    let alice = state.member_id.clone();
    let bob = store.read(&guest).await.unwrap().member_id;
    let state = edit(
        &store,
        &owner,
        &state,
        ChannelChange::StartDiscussion {
            name: "Design".into(),
            member_ids: vec![alice.clone()],
            bots: vec!["reviewer".into()],
        },
    )
    .await
    .unwrap();
    let id = state.channels[0].id.clone();
    let request = |member: &str, action| ChannelMessagesParams {
        server_url: "https://example.test".into(),
        space_id: state.id.clone(),
        member_id: member.into(),
        channel_id: id.clone(),
        action,
    };
    let send = |n: i32, name: &str| ChannelMessageAction::Send {
        request_id: n.to_string(),
        text: format!("Message {n}"),
        bot: Some(name.into()),
    };
    assert!(store.read(&guest).await.unwrap().channels.is_empty());
    assert_eq!(
        store
            .messages(&guest, request(&alice, send(1, "reviewer")))
            .await,
        Err(ChannelError::Denied)
    );
    assert_eq!(
        store
            .messages(&guest, request(&bob, ChannelMessageAction::Latest))
            .await,
        Err(ChannelError::Denied)
    );
    assert_eq!(
        store
            .messages(&owner, request(&alice, send(1, "unknown")))
            .await,
        Err(ChannelError::Denied)
    );
    assert_eq!(
        edit(
            &store,
            &guest,
            &state,
            ChannelChange::Remove {
                channel_id: id.clone()
            }
        )
        .await,
        Err(ChannelError::Denied)
    );
    let resource = ChannelResourceParams {
        space_id: state.id.clone(),
        channel_id: id.clone(),
    };
    for kind in [ChannelResourceKind::Notes, ChannelResourceKind::Call] {
        assert!(matches!(
            store.resource(&guest, resource.clone(), kind).await,
            Err(ChannelError::Denied)
        ));
    }
    for n in 1..=42 {
        let receipt = store
            .messages(&owner, request(&alice, send(n, "reviewer")))
            .await
            .unwrap();
        assert_eq!(receipt.messages[0].author, "Alice");
    }
    let participants = |ids| ChannelChange::SetParticipants {
        channel_id: id.clone(),
        member_ids: Some(ids),
        bots: vec!["reviewer".into()],
    };
    let shared = edit(
        &store,
        &owner,
        &state,
        participants(vec![alice.clone(), bob.clone()]),
    )
    .await
    .unwrap();
    assert_eq!(
        shared.channels[0].latest.as_ref().unwrap().text,
        "Message 42"
    );
    let second_host = ChannelStore::open(&path).await.unwrap();
    let page = second_host
        .messages(&guest, request(&bob, ChannelMessageAction::Latest))
        .await
        .unwrap();
    assert!(page.has_more);
    assert_eq!(page.messages.len(), 40);
    let older = second_host
        .messages(
            &guest,
            request(
                &bob,
                ChannelMessageAction::Before {
                    sequence: page.messages[0].sequence,
                },
            ),
        )
        .await
        .unwrap();
    assert_eq!(older.messages.len(), 2);
    assert!(!older.has_more);
    assert_eq!(
        second_host
            .messages(
                &guest,
                request(
                    &bob,
                    ChannelMessageAction::After {
                        sequence: older.messages[1].sequence
                    }
                )
            )
            .await
            .unwrap()
            .messages,
        page.messages
    );
    let grant = store
        .resource(&guest, resource, ChannelResourceKind::Notes)
        .await
        .unwrap();
    let revoked = edit(&store, &owner, &shared, participants(vec![alice.clone()]))
        .await
        .unwrap();
    assert_eq!(
        second_host
            .messages(&guest, request(&bob, ChannelMessageAction::Latest))
            .await,
        Err(ChannelError::Denied)
    );
    let database = ash_sqlite::Database::open(&path, ash_sqlite::SqliteDurability::Durable)
        .await
        .unwrap();
    let mut connection = database.lock().await;
    assert_eq!(
        resource_members(&mut connection, &grant.resource_id)
            .await
            .unwrap()
            .unwrap()
            .len(),
        1
    );
    edit(
        &store,
        &owner,
        &revoked,
        ChannelChange::Remove { channel_id: id },
    )
    .await
    .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM collaboration_channel_messages")
            .fetch_one(&mut *connection)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn direct_discussions_are_unique_private_and_named_for_the_other_member() {
    let temp = tempfile::tempdir().unwrap();
    let store = ChannelStore::open(temp.path().join("direct.sqlite"))
        .await
        .unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let guest = ChannelCredential::generate().unwrap();
    let third = ChannelCredential::generate().unwrap();
    let mut state = store.create(&owner, "Team", "Alice").await.unwrap();
    for (name, key) in [("Bob", &guest), ("Eve", &third)] {
        state = store
            .invite(
                &owner,
                ChannelInvite {
                    params: ChannelInviteParams {
                        space_id: state.id,
                        revision: state.revision,
                        name: name.into(),
                        role: ChannelRole::Editor,
                    },
                    credential: key.expose().into(),
                },
            )
            .await
            .unwrap();
    }
    let bob = store.read(&guest).await.unwrap().member_id;
    let created = edit(
        &store,
        &owner,
        &state,
        ChannelChange::StartDirect {
            member_id: bob.clone(),
        },
    )
    .await
    .unwrap();
    let id = created.channels[0].id.clone();
    assert_eq!(created.channels[0].name, "Bob");
    let from_bob = edit(
        &store,
        &guest,
        &created,
        ChannelChange::StartDirect {
            member_id: state.member_id.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(from_bob.channels.len(), 1);
    assert_eq!(from_bob.channels[0].id, id);
    assert_eq!(from_bob.channels[0].name, "Alice");
    store
        .messages(
            &guest,
            ChannelMessagesParams {
                server_url: "https://example.test".into(),
                space_id: state.id,
                member_id: bob.clone(),
                channel_id: id.clone(),
                action: ChannelMessageAction::Send {
                    request_id: "one".into(),
                    text: "好".repeat(400),
                    bot: None,
                },
            },
        )
        .await
        .unwrap();
    let snapshot = store.read(&owner).await.unwrap();
    assert_eq!(snapshot.revision, created.revision);
    assert_eq!(
        snapshot.channels[0].latest.as_ref().unwrap().text,
        "好".repeat(120)
    );
    assert!(store.read(&third).await.unwrap().channels.is_empty());
    assert_eq!(
        edit(
            &store,
            &owner,
            &snapshot,
            ChannelChange::SetParticipants {
                channel_id: id,
                member_ids: None,
                bots: vec![]
            }
        )
        .await,
        Err(ChannelError::Denied)
    );
    let after = edit(
        &store,
        &owner,
        &snapshot,
        ChannelChange::RemoveMember { member_id: bob },
    )
    .await
    .unwrap();
    assert_eq!(after.channels[0].name, "Bob");
    assert_eq!(
        after.channels[0].member_ids.as_deref(),
        Some(std::slice::from_ref(&after.member_id))
    );
    assert_eq!(store.read(&guest).await, Err(ChannelError::Denied));
    assert!(store.read(&third).await.unwrap().channels.is_empty());
    let mut request = ChannelMessagesParams {
        server_url: "https://example.test".into(),
        space_id: after.id,
        member_id: after.member_id,
        channel_id: after.channels[0].id.clone(),
        action: ChannelMessageAction::Latest,
    };
    assert_eq!(
        store
            .messages(&owner, request.clone())
            .await
            .unwrap()
            .messages[0]
            .text,
        "好".repeat(400)
    );
    request.action = ChannelMessageAction::Send {
        request_id: "two".into(),
        text: "Archived".into(),
        bot: None,
    };
    assert_eq!(
        store.messages(&owner, request).await,
        Err(ChannelError::Denied)
    );
}
