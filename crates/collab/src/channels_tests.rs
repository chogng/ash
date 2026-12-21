use super::*;

fn edit(
    store: &ChannelStore,
    actor: &ChannelCredential,
    snapshot: &ChannelSnapshot,
    change: ChannelChange,
) -> Result<ChannelSnapshot, ChannelError> {
    store.edit(
        actor,
        ChannelEditParams {
            space_id: snapshot.id.clone(),
            revision: snapshot.revision,
            change,
        },
    )
}

#[test]
fn persistent_tree_membership_permissions_and_revocation_across_hosts() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("collab.sqlite");
    let host_a = ChannelStore::open(&path).unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let editor = ChannelCredential::generate().unwrap();
    let viewer = ChannelCredential::generate().unwrap();
    let mut state = host_a.create(&owner, "Ash", "Lance").unwrap();
    assert_eq!(state, host_a.create(&owner, "Ash", "Lance").unwrap());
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
            .unwrap();
    }
    let host_b = ChannelStore::open(&path).unwrap();
    let create = || ChannelChange::Create {
        name: "rooms".into(),
        parent_id: None,
    };
    assert_eq!(
        edit(&host_b, &viewer, &state, create()),
        Err(ChannelError::Denied)
    );
    let stale = state.clone();
    state = edit(&host_b, &editor, &state, create()).unwrap();
    assert_eq!(
        edit(&host_a, &owner, &stale, create()),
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
    .unwrap();
    assert_eq!(host_b.read(&viewer).unwrap().channels, state.channels);
    let viewer_id = host_b.read(&viewer).unwrap().member_id;
    let set_role = || ChannelChange::SetRole {
        member_id: viewer_id.clone(),
        role: ChannelRole::Editor,
    };
    assert_eq!(
        edit(&host_b, &editor, &state, set_role()),
        Err(ChannelError::Denied)
    );
    state = edit(&host_a, &owner, &state, set_role()).unwrap();
    state = edit(
        &host_b,
        &viewer,
        &state,
        ChannelChange::Rename {
            channel_id: parent.clone(),
            name: "meetings".into(),
        },
    )
    .unwrap();
    state = edit(
        &host_a,
        &owner,
        &state,
        ChannelChange::RemoveMember {
            member_id: viewer_id,
        },
    )
    .unwrap();
    assert_eq!(host_b.read(&viewer), Err(ChannelError::Denied));
    assert_eq!(
        edit(&host_b, &viewer, &state, create()),
        Err(ChannelError::Denied)
    );
    state = edit(
        &host_b,
        &editor,
        &state,
        ChannelChange::Remove { channel_id: parent },
    )
    .unwrap();
    assert!(state.channels.is_empty());
    let owner_id = host_a.read(&owner).unwrap().member_id;
    assert_eq!(
        edit(
            &host_a,
            &owner,
            &state,
            ChannelChange::SetRole {
                member_id: owner_id,
                role: ChannelRole::Viewer
            }
        ),
        Err(ChannelError::Invalid)
    );
    let stranger = ChannelCredential::generate().unwrap();
    let other = host_a.create(&stranger, "Private", "Someone").unwrap();
    assert_eq!(
        edit(&host_b, &editor, &other, create()),
        Err(ChannelError::Conflict)
    );
    drop(host_a);
    drop(host_b);
    let restarted = ChannelStore::open(&path).unwrap();
    assert_eq!(restarted.read(&owner).unwrap().members.len(), 2);
    assert!(restarted.read(&editor).unwrap().channels.is_empty());
    assert_eq!(restarted.read(&viewer), Err(ChannelError::Denied));
    let connection = Connection::open(path).unwrap();
    let hashes = connection
        .prepare("SELECT credential FROM collaboration_channel_members")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert!(!hashes.contains(&owner.expose().to_string()));
}

#[test]
fn validates_hierarchy_names_and_concurrent_writers() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("collab.sqlite");
    let store = ChannelStore::open(&path).unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let state = store.create(&owner, "Workspace", "Owner").unwrap();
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
            ),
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
        ),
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
        ),
        Err(ChannelError::Conflict)
    );
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers: Vec<_> = (0..2)
        .map(|index| {
            let store = ChannelStore::open(&path).unwrap();
            let owner = ChannelCredential::parse(owner.expose().into()).unwrap();
            let state = state.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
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

#[test]
fn restricted_discussions_enforce_membership_for_history_edits_notes_and_calls() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("discussions.sqlite");
    let store = ChannelStore::open(&path).unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let guest = ChannelCredential::generate().unwrap();
    let state = store.create(&owner, "Team", "Alice").unwrap();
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
        .unwrap();
    let alice = state.member_id.clone();
    let bob = store.read(&guest).unwrap().member_id;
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
    assert!(store.read(&guest).unwrap().channels.is_empty());
    assert_eq!(
        store.messages(&guest, request(&alice, send(1, "reviewer"))),
        Err(ChannelError::Denied)
    );
    assert_eq!(
        store.messages(&guest, request(&bob, ChannelMessageAction::Latest)),
        Err(ChannelError::Denied)
    );
    assert_eq!(
        store.messages(&owner, request(&alice, send(1, "unknown"))),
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
        ),
        Err(ChannelError::Denied)
    );
    let resource = ChannelResourceParams {
        space_id: state.id.clone(),
        channel_id: id.clone(),
    };
    for kind in [ChannelResourceKind::Notes, ChannelResourceKind::Call] {
        assert!(matches!(
            store.resource(&guest, resource.clone(), kind),
            Err(ChannelError::Denied)
        ));
    }
    for n in 1..=42 {
        let receipt = store
            .messages(&owner, request(&alice, send(n, "reviewer")))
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
    .unwrap();
    assert_eq!(
        shared.channels[0].latest.as_ref().unwrap().text,
        "Message 42"
    );
    let second_host = ChannelStore::open(&path).unwrap();
    let page = second_host
        .messages(&guest, request(&bob, ChannelMessageAction::Latest))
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
            .unwrap()
            .messages,
        page.messages
    );
    let grant = store
        .resource(&guest, resource, ChannelResourceKind::Notes)
        .unwrap();
    let revoked = edit(&store, &owner, &shared, participants(vec![alice.clone()])).unwrap();
    assert_eq!(
        second_host.messages(&guest, request(&bob, ChannelMessageAction::Latest)),
        Err(ChannelError::Denied)
    );
    let connection = Connection::open(&path).unwrap();
    assert_eq!(
        resource_members(&connection, &grant.resource_id)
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
    .unwrap();
    assert_eq!(
        connection
            .query_row(
                "SELECT count(*) FROM collaboration_channel_messages",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[test]
fn direct_discussions_are_unique_private_and_named_for_the_other_member() {
    let temp = tempfile::tempdir().unwrap();
    let store = ChannelStore::open(temp.path().join("direct.sqlite")).unwrap();
    let owner = ChannelCredential::generate().unwrap();
    let guest = ChannelCredential::generate().unwrap();
    let third = ChannelCredential::generate().unwrap();
    let mut state = store.create(&owner, "Team", "Alice").unwrap();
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
            .unwrap();
    }
    let bob = store.read(&guest).unwrap().member_id;
    let created = edit(
        &store,
        &owner,
        &state,
        ChannelChange::StartDirect {
            member_id: bob.clone(),
        },
    )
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
        .unwrap();
    let snapshot = store.read(&owner).unwrap();
    assert_eq!(snapshot.revision, created.revision);
    assert_eq!(
        snapshot.channels[0].latest.as_ref().unwrap().text,
        "好".repeat(120)
    );
    assert!(store.read(&third).unwrap().channels.is_empty());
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
        ),
        Err(ChannelError::Denied)
    );
    let after = edit(
        &store,
        &owner,
        &snapshot,
        ChannelChange::RemoveMember { member_id: bob },
    )
    .unwrap();
    assert_eq!(after.channels[0].name, "Bob");
    assert_eq!(
        after.channels[0].member_ids.as_deref(),
        Some(std::slice::from_ref(&after.member_id))
    );
    assert_eq!(store.read(&guest), Err(ChannelError::Denied));
    assert!(store.read(&third).unwrap().channels.is_empty());
    let mut request = ChannelMessagesParams {
        server_url: "https://example.test".into(),
        space_id: after.id,
        member_id: after.member_id,
        channel_id: after.channels[0].id.clone(),
        action: ChannelMessageAction::Latest,
    };
    assert_eq!(
        store.messages(&owner, request.clone()).unwrap().messages[0].text,
        "好".repeat(400)
    );
    request.action = ChannelMessageAction::Send {
        request_id: "two".into(),
        text: "Archived".into(),
        bot: None,
    };
    assert_eq!(store.messages(&owner, request), Err(ChannelError::Denied));
}
