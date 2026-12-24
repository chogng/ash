use super::*;
use ash_core::CreateThreadRequest;
use ash_core::NoThreadWorktreeBinder;
use ash_core::ThreadController;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use attachment_store::MemoryAttachmentStore;
use sqlx::Row;
use std::sync::Arc;

async fn store(directory: &std::path::Path) -> Arc<SqliteThreadStore> {
    Arc::new(
        SqliteThreadStore::open(directory.join("state.sqlite3"))
            .await
            .unwrap(),
    )
}

async fn thread(
    controller: &ThreadController,
    name: &str,
    root: Option<&str>,
) -> ash_core::ThreadSnapshot {
    controller
        .create_thread(CreateThreadRequest {
            agent_id: AgentId::new(format!("agent-{name}")).unwrap(),
            origin: ThreadOrigin::Root,
            agent: None,
            session_id: SessionId::new(name).unwrap(),
            thread_id: ThreadId::new(name).unwrap(),
            title: name.into(),
            execution_target: root.map(|root| SessionExecutionTarget::Local { root: root.into() }),
        })
        .await
        .unwrap()
}

fn turn_request() -> ash_core::StartTurnRequest {
    ash_core::StartTurnRequest {
        context_policy: Default::default(),
        advisor: None,
        command_id: CommandId::new("turn").unwrap(),
        expected_sequence: core_api::SequenceExpectation::Any,
        model: None,
        reasoning_effort: None,
        kind: Default::default(),
        instructions: ash_protocol::TurnInstructions::new("test", "test", "1", "test instructions")
            .unwrap(),
        policy_revision: "policy".into(),
        approval_mode: ash_protocol::ApprovalMode::Manual,
        tool_mode: ash_protocol::ToolMode::Direct,
        tool_profile: None,
        activated_skills: vec![],
        input: vec![ash_protocol::UserInput::Text {
            text: "question".into(),
        }],
    }
}

async fn export(
    source: &SqliteThreadStore,
    target: &SqliteThreadStore,
    attachments: &dyn AttachmentStore,
) -> Vec<u8> {
    let mut archive = Vec::new();
    source
        .export_history(
            &target.history_identity().await.unwrap(),
            attachments,
            &mut archive,
        )
        .await
        .unwrap();
    archive
}

#[tokio::test]
async fn freeze_blocks_every_history_writer_across_existing_connections_and_restart() {
    let directory = tempfile::tempdir().unwrap();
    let source = store(directory.path()).await;
    let controller = ThreadController::with_store(source.clone());
    let root = thread(&controller, "old", None).await;
    let mut old_connection = crate::test_connection(source.path()).await;
    let receiver = ContentDigest::sha256(b"receiver");
    source.freeze_history(&receiver).await.unwrap();
    for (table, columns) in TABLES
        .iter()
        .copied()
        .chain([("remote_history_bindings", "thread_id,source,host,root")])
    {
        let values = vec!["NULL"; columns.split(',').count()].join(",");
        let error = sqlx::query(sqlx::AssertSqlSafe(format!(
            "INSERT INTO {table} ({columns}) VALUES ({values})"
        )))
        .execute(&mut old_connection)
        .await
        .map(|result| result.rows_affected())
        .unwrap_err();
        assert!(
            error.to_string().contains("history ownership transferred"),
            "{table}: {error}"
        );
    }
    assert!(
        controller
            .start_turn(&root.thread_id, turn_request())
            .await
            .is_err()
    );
    assert_eq!(
        controller
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .sequence,
        root.sequence
    );
    assert!(source.delete_session(&root.session_id).await.is_err());
    let reopened = SqliteThreadStore::open(source.path()).await.unwrap();
    assert_eq!(
        reopened.history_receiver().await.unwrap(),
        Some(receiver.clone())
    );
    assert_eq!(
        reopened.load(&root.thread_id).await.unwrap(),
        source.load(&root.thread_id).await.unwrap()
    );
    reopened.freeze_history(&receiver).await.unwrap();
    assert!(
        reopened
            .freeze_history(&ContentDigest::sha256(b"another receiver"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn import_preserves_old_event_bytes_ids_and_excludes_configuration() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let controller = ThreadController::with_store(source.clone());
    let root = thread(&controller, "known", Some("/remote/project")).await;
    let registered = [ash_environment_id::RegisteredEnvironmentId::new("remote").unwrap()];
    let ids = controller
        .environment_ids(&root.session_id, &registered)
        .await
        .unwrap();
    let repository =
        github::Repository::new("ghe.example".into(), "team".into(), "repo".into()).unwrap();
    source
        .record_agent_pull_request(
            &root.thread_id,
            &repository,
            12,
            &root.thread_id,
            &ash_protocol::TurnId::new("artifact-origin").unwrap(),
        )
        .await
        .unwrap();
    source
        .attach_issue(&root.thread_id, &repository, 13)
        .await
        .unwrap();
    let mut connection = crate::test_connection(source.path()).await;
    sqlx::raw_sql(
        "CREATE TABLE credentials (value TEXT); INSERT INTO credentials VALUES ('outside-secret');",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    let mut record = source.load(&root.thread_id).await.unwrap().remove(0);
    record.schema_version -= 1;
    let json = format!(" {} ", serde_json::to_string(&record).unwrap());
    let digest = ContentDigest::sha256(json.as_bytes());
    sqlx::query("INSERT INTO history_records VALUES (?1, ?2)")
        .bind(digest.as_str())
        .bind(&json)
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE thread_events SET schema_version = ?1, record_digest = ?2 WHERE thread_id = ?3",
    )
    .bind(&record.schema_version)
    .bind(digest.as_str())
    .bind(root.thread_id.as_str())
    .execute(&mut connection)
    .await
    .unwrap();
    sqlx::query("DELETE FROM history_records WHERE digest != ?1")
        .bind(digest.as_str())
        .execute(&mut connection)
        .await
        .unwrap();
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    assert!(
        !archive
            .windows(b"outside-secret".len())
            .any(|bytes| bytes == b"outside-secret")
    );
    let receipt = target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    assert_eq!(receipt.threads, 1);
    assert_eq!(
        target
            .environment_ids(&root.session_id, &registered)
            .await
            .unwrap(),
        ids
    );
    assert_eq!(
        target.list_pull_requests(&root.thread_id).await.unwrap(),
        source.list_pull_requests(&root.thread_id).await.unwrap()
    );
    let origin: (String, String) = sqlx::query(
        "SELECT artifact_source_thread, artifact_source_turn FROM thread_pull_requests WHERE thread_id = ?1",
    ).bind(root.thread_id.as_str()).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?))).fetch_one(&mut *target.connection.lock().await).await.unwrap();
    assert_eq!(
        origin,
        (root.thread_id.to_string(), "artifact-origin".into())
    );
    assert_eq!(
        target.list_issues(&root.thread_id).await.unwrap(),
        vec![(repository.clone(), 13)]
    );
    assert!(
        source
            .detach_issue(&root.thread_id, &repository, 13)
            .await
            .is_err()
    );
    assert!(
        source
            .detach_pull_request(&root.thread_id, &repository, 12)
            .await
            .is_err()
    );
    assert_eq!(target.load(&root.thread_id).await.unwrap(), vec![record]);
    let preserved: String =
        sqlx::query_scalar("SELECT record_json FROM history_records WHERE digest = ?1")
            .bind(digest.as_str())
            .fetch_one(&mut crate::test_connection(target.path()).await)
            .await
            .unwrap();
    assert_eq!(preserved, json);
    let local_controller = ThreadController::with_store(target.clone());
    let imported = local_controller.read_thread(&root.thread_id).await.unwrap();
    assert_eq!(imported.session_id, root.session_id);
    assert_eq!(
        imported.execution_target,
        Some(SessionExecutionTarget::Ssh {
            host: "build-host".into(),
            root: "/remote/project".into()
        })
    );
    assert_eq!(
        target
            .read_session(&root.session_id)
            .await
            .unwrap()
            .unwrap()
            .execution_target,
        imported.execution_target
    );
    assert_eq!(
        target.list_catalog().await.unwrap()[0].execution_target,
        imported.execution_target
    );
    assert!(source.history_receiver().await.unwrap().is_some());
}

#[tokio::test]
async fn unbound_history_is_readable_but_requires_explicit_binding_even_when_cached() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let root = thread(
        &ThreadController::with_store(source.clone()),
        "unknown",
        None,
    )
    .await;
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    let controller = ThreadController::with_store(target.clone());
    assert!(
        controller
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .execution_target
            .is_none()
    );
    assert!(
        controller
            .start_turn(&root.thread_id, turn_request())
            .await
            .err()
            .expect("unbound history must reject execution")
            .to_string()
            .contains("explicit execution directory")
    );
    assert!(
        target
            .bind_imported_session(&root.session_id, "relative")
            .await
            .is_err()
    );
    target
        .bind_imported_session(&root.session_id, "/chosen/project")
        .await
        .unwrap();
    let bound = Some(SessionExecutionTarget::Ssh {
        host: "build-host".into(),
        root: "/chosen/project".into(),
    });
    assert_eq!(
        controller
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .execution_target,
        bound
    );
    assert_eq!(
        target.list_sessions().await.unwrap()[0].execution_target,
        bound
    );
    assert!(
        target
            .bind_imported_session(&root.session_id, "/different/project")
            .await
            .is_err()
    );
    controller
        .start_turn(&root.thread_id, turn_request())
        .await
        .unwrap();
}

#[tokio::test]
async fn interrupted_transfer_is_atomic_and_retry_does_not_overwrite_local_progress() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let root = thread(
        &ThreadController::with_store(source.clone()),
        "retry",
        Some("/remote/project"),
    )
    .await;
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    assert!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                &archive[..archive.len() - 1]
            )
            .await
            .is_err()
    );
    assert!(target.list_thread_ids().await.unwrap().is_empty());
    let receipt = target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    ThreadController::with_store(target.clone())
        .start_turn(&root.thread_id, turn_request())
        .await
        .unwrap();
    let advanced = target.load(&root.thread_id).await.unwrap();
    let repeated = export(&source, &target, &MemoryAttachmentStore::default()).await;
    assert_eq!(repeated, archive);
    assert_eq!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                repeated.as_slice()
            )
            .await
            .unwrap(),
        receipt
    );
    assert_eq!(target.load(&root.thread_id).await.unwrap(), advanced);
    assert!(
        target
            .import_history(
                "other-host",
                &MemoryAttachmentStore::default(),
                archive.as_slice()
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn collisions_wrong_receiver_and_corruption_never_merge_history() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let wrong_receiver = store(other.path()).await;
    thread(
        &ThreadController::with_store(source.clone()),
        "duplicate",
        None,
    )
    .await;
    let local = thread(
        &ThreadController::with_store(target.clone()),
        "duplicate",
        Some("/local/project"),
    )
    .await;
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    assert!(
        wrong_receiver
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                archive.as_slice()
            )
            .await
            .is_err()
    );
    assert!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                archive.as_slice()
            )
            .await
            .is_err()
    );
    assert_eq!(
        ThreadController::with_store(target.clone())
            .read_thread(&local.thread_id)
            .await
            .unwrap()
            .execution_target,
        local.execution_target
    );
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM history_imports")
        .fetch_one(&mut crate::test_connection(target.path()).await)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let mut corrupt = archive.clone();
    let position = corrupt
        .windows(b"duplicate".len())
        .position(|value| value == b"duplicate")
        .unwrap();
    corrupt[position] = b'X';
    assert!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                corrupt.as_slice()
            )
            .await
            .is_err()
    );
    assert!(
        target
            .import_history(
                "-oProxyCommand=x",
                &MemoryAttachmentStore::default(),
                archive.as_slice()
            )
            .await
            .is_err()
    );
    assert!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                (u32::MAX).to_be_bytes().as_slice()
            )
            .await
            .is_err()
    );
}

#[tokio::test]
async fn archive_with_valid_transport_digest_and_invalid_agent_binding_is_rejected_atomically() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    thread(
        &ThreadController::with_store(source.clone()),
        "invalid-binding",
        None,
    )
    .await;
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    let bindings_table = TABLES
        .iter()
        .position(|(name, _)| *name == "agent_threads")
        .unwrap();
    for index in [3, 4, 5] {
        let mut changed = false;
        let output = rewrite_archive(&archive, |frame| {
            if let Frame::Row { table, cells } = frame
                && *table == bindings_table
            {
                cells[index] = if index == 5 {
                    Cell::Text("{}".into())
                } else {
                    let Cell::Text(thread) = &cells[0] else {
                        panic!("Thread ID")
                    };
                    Cell::Text(thread.clone())
                };
                changed = true;
            }
        });
        assert!(changed);
        assert!(
            target
                .import_history(
                    "build-host",
                    &MemoryAttachmentStore::default(),
                    output.as_slice()
                )
                .await
                .is_err()
        );
        assert!(target.list_thread_ids().await.unwrap().is_empty());
    }
    assert!(
        target
            .import_history(
                "build-host",
                &MemoryAttachmentStore::default(),
                archive.as_slice()
            )
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn version_2_archives_restore_existing_prs_without_issue_rows() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let controller = ThreadController::with_store(source.clone());
    let root = thread(&controller, "legacy-root", None).await;
    source
        .attach_pull_request(
            &root.thread_id,
            &github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap(),
            7,
        )
        .await
        .unwrap();
    let attachments = MemoryAttachmentStore::default();
    let archive = export(&source, &target, &attachments).await;
    let legacy = rewrite_archive(&archive, |frame| match frame {
        Frame::Header { version, .. } => *version = 2,
        Frame::Row { table, cells } if TABLES[*table].0 == "thread_pull_requests" => {
            cells.truncate(5);
        }
        _ => {}
    });
    target
        .import_history("build-host", &attachments, legacy.as_slice())
        .await
        .unwrap();
    assert_eq!(
        target
            .list_pull_requests(&root.thread_id)
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(
        target
            .list_issues(&root.thread_id)
            .await
            .unwrap()
            .is_empty()
    );
}

fn rewrite_archive(archive: &[u8], mut mutate: impl FnMut(&mut Frame)) -> Vec<u8> {
    let mut input = archive;
    let mut input_hash = Sha256::new();
    let mut input_count = 0;
    let mut output = Vec::new();
    let mut output_hash = Sha256::new();
    let mut output_count = 0;
    loop {
        let mut frame = read_frame(&mut input, &mut input_hash, &mut input_count).unwrap();
        if matches!(frame, Frame::End { .. }) {
            let frame = Frame::End {
                digest: hash_digest(output_hash.clone()),
            };
            write_frame(&mut output, &frame, &mut output_hash, &mut output_count).unwrap();
            break;
        }
        mutate(&mut frame);
        write_frame(&mut output, &frame, &mut output_hash, &mut output_count).unwrap();
        if matches!(frame, Frame::Attachment { .. }) {
            let bytes = read_bytes(&mut input, &mut input_hash, &mut input_count).unwrap();
            write_bytes(&mut output, &bytes, &mut output_hash, &mut output_count).unwrap();
        }
    }
    output
}

#[tokio::test]
async fn archive_retention_indexes_must_match_original_prefix_events() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let controller = ThreadController::with_store(source.clone());
    let mut branch = thread(&controller, "prefix-root", Some("/remote/project")).await;
    for name in ["first-prefix", "second-prefix"] {
        branch = controller
            .fork_thread(
                &NoThreadWorktreeBinder,
                core_api::ForkThreadRequest {
                    command_id: CommandId::new(name).unwrap(),
                    source_thread_id: branch.thread_id.clone(),
                    title: name.into(),
                },
            )
            .await
            .unwrap();
    }
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    for name in ["history_prefix_records", "history_prefix_links"] {
        let table = TABLES
            .iter()
            .position(|(table_name, _)| *table_name == name)
            .unwrap();
        let mut changed = false;
        let output = rewrite_archive(&archive, |frame| {
            if let Frame::Row {
                table: selected,
                cells,
            } = frame
                && *selected == table
                && !changed
            {
                cells[1] = if name == "history_prefix_records" {
                    let Cell::Integer(sequence) = &cells[1] else {
                        panic!("prefix sequence")
                    };
                    Cell::Integer(sequence + 1000)
                } else {
                    let Cell::Text(digest) = &cells[0] else {
                        panic!("prefix digest")
                    };
                    Cell::Text(digest.clone())
                };
                changed = true;
            }
        });
        assert!(changed, "archive must contain retention table {table}");
        assert!(
            target
                .import_history(
                    "build-host",
                    &MemoryAttachmentStore::default(),
                    output.as_slice()
                )
                .await
                .is_err()
        );
        assert!(target.list_thread_ids().await.unwrap().is_empty());
    }
    target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    assert_eq!(
        ThreadController::with_store(target)
            .read_thread(&branch.thread_id)
            .await
            .unwrap()
            .origin,
        branch.origin
    );
}

#[tokio::test]
async fn fork_retains_unbound_remote_authority_and_deleted_import_does_not_return_on_retry() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let root = thread(
        &ThreadController::with_store(source.clone()),
        "unknown-fork",
        None,
    )
    .await;
    let archive = export(&source, &target, &MemoryAttachmentStore::default()).await;
    target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    let controller = ThreadController::with_store(target.clone());
    let branch = controller
        .fork_thread(
            &NoThreadWorktreeBinder,
            core_api::ForkThreadRequest {
                command_id: CommandId::new("local-fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        target.execution_binding(&branch.thread_id).await.unwrap(),
        ash_thread_store::ThreadExecutionBinding::Remote {
            host: "build-host".into(),
            root: None
        }
    );
    assert!(
        controller
            .start_turn(&branch.thread_id, turn_request())
            .await
            .is_err()
    );
    target
        .bind_imported_session(&branch.session_id, "/chosen/project")
        .await
        .unwrap();
    assert_eq!(
        controller
            .read_thread(&branch.thread_id)
            .await
            .unwrap()
            .execution_target,
        Some(SessionExecutionTarget::Ssh {
            host: "build-host".into(),
            root: "/chosen/project".into()
        })
    );
    target.delete_session(&root.session_id).await.unwrap();
    let remaining = target.list_thread_ids().await.unwrap();
    target
        .import_history(
            "build-host",
            &MemoryAttachmentStore::default(),
            archive.as_slice(),
        )
        .await
        .unwrap();
    assert_eq!(target.list_thread_ids().await.unwrap(), remaining);
}

#[tokio::test]
async fn retained_prefix_and_its_attachment_survive_source_thread_removal() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = store(from.path()).await;
    let target = store(to.path()).await;
    let attachments = MemoryAttachmentStore::default();
    let bytes: Arc<[u8]> = Arc::from(b"encoded-image".as_slice());
    let digest = attachments.put(bytes.clone()).unwrap();
    let controller = ThreadController::with_store(source.clone());
    let root = thread(&controller, "with-image", Some("/remote/project")).await;
    controller
        .start_turn(&root.thread_id, turn_request())
        .await
        .unwrap();
    let records = source.load(&root.thread_id).await.unwrap();
    let original = records
        .iter()
        .find(|record| {
            matches!(
                &record.event,
                ThreadEvent::ItemCompleted {
                    item: ThreadItem::UserMessage { .. },
                    ..
                }
            )
        })
        .unwrap();
    let mut record = original.clone();
    if let ThreadEvent::ItemCompleted { item, .. } = &mut record.event {
        *item = ThreadItem::UserImageAttachment {
            client_id: None,
            item_id: item.item_id().clone(),
            turn_id: item.turn_id().clone(),
            attachment: ash_protocol::ImageAttachmentRef {
                content_digest: digest.clone(),
                media_type: ash_protocol::ImageMediaType::Png,
                encoded_bytes: bytes.len() as u64,
                width: 1,
                height: 1,
            },
        };
    }
    let json = serde_json::to_string(&record).unwrap();
    let record_digest = ContentDigest::sha256(json.as_bytes());
    let mut sql = crate::test_connection(source.path()).await;
    sqlx::query("INSERT INTO history_records VALUES (?1, ?2)")
        .bind(record_digest.as_str())
        .bind(&json)
        .execute(&mut sql)
        .await
        .unwrap();
    sqlx::query("UPDATE thread_events SET record_digest = ?1 WHERE event_id = ?2")
        .bind(record_digest.as_str())
        .bind(&record.event_id.0)
        .execute(&mut sql)
        .await
        .unwrap();
    // Reload so the real fork path retains the immutable image record rather than cached text.
    let controller = ThreadController::with_store(source.clone());
    let branch = controller
        .fork_thread(
            &NoThreadWorktreeBinder,
            core_api::ForkThreadRequest {
                command_id: CommandId::new("fork-image").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "branch".into(),
            },
        )
        .await
        .unwrap();
    for table in [
        "agent_threads",
        "thread_history_prefixes",
        "thread_catalog",
        "thread_events",
        "thread_batches",
        "thread_streams",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE thread_id = ?1"
        )))
        .bind(root.thread_id.as_str())
        .execute(&mut sql)
        .await
        .unwrap();
    }
    source.rebuild_session(&root.session_id).await.unwrap();
    let archive = export(&source, &target, &attachments).await;
    let local_attachments = MemoryAttachmentStore::default();
    target
        .import_history("build-host", &local_attachments, archive.as_slice())
        .await
        .unwrap();
    assert_eq!(
        local_attachments.read(&digest, bytes.len() as u64).unwrap(),
        bytes
    );
    let snapshot = ThreadController::with_store(target)
        .read_thread(&branch.thread_id)
        .await
        .unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::UserImageAttachment { attachment, .. } if attachment.content_digest == digest)));
}

#[tokio::test]
async fn undo_redo_prefixes_survive_collection_and_history_handoff() {
    let source_dir = tempfile::tempdir().unwrap();
    let source = store(source_dir.path()).await;
    let controller = ThreadController::with_store(source.clone());
    let root = thread(&controller, "history", None).await;
    for name in ["first", "second"] {
        let mut request = turn_request();
        request.command_id = CommandId::new(name).unwrap();
        let turn = controller
            .start_turn(&root.thread_id, request)
            .await
            .unwrap();
        controller
            .complete_turn(&root.thread_id, &turn.turn_id, name.into())
            .await
            .unwrap();
    }
    let original = controller.read_thread(&root.thread_id).await.unwrap();
    for name in ["undo-first", "undo-second"] {
        let state = controller
            .thread_history_state(&root.thread_id)
            .await
            .unwrap();
        controller
            .move_thread_history(core_api::MoveThreadHistoryRequest {
                thread_id: root.thread_id.clone(),
                command_id: CommandId::new(name).unwrap(),
                direction: ash_protocol::HistoryDirection::Undo,
                expected_sequence: state.sequence,
            })
            .await
            .unwrap();
    }
    assert!(
        controller
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .items
            .is_empty()
    );
    let unrelated = thread(&controller, "unrelated", None).await;
    source.delete_session(&unrelated.session_id).await.unwrap();
    let mut connection = crate::test_connection(source.path()).await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM thread_history_prefixes WHERE thread_id = ?1"
        )
        .bind(root.thread_id.as_str())
        .fetch_one(&mut connection)
        .await
        .unwrap(),
        4
    );
    let target_dir = tempfile::tempdir().unwrap();
    let target = store(target_dir.path()).await;
    let attachments = MemoryAttachmentStore::default();
    let archive = export(&source, &target, &attachments).await;
    target
        .import_history("build-host", &attachments, archive.as_slice())
        .await
        .unwrap();
    let imported = ThreadController::with_store(target.clone());
    for name in ["redo-first", "redo-second"] {
        let state = imported
            .thread_history_state(&root.thread_id)
            .await
            .unwrap();
        imported
            .move_thread_history(core_api::MoveThreadHistoryRequest {
                thread_id: root.thread_id.clone(),
                command_id: CommandId::new(name).unwrap(),
                direction: ash_protocol::HistoryDirection::Redo,
                expected_sequence: state.sequence,
            })
            .await
            .unwrap();
    }
    assert_eq!(
        imported.read_thread(&root.thread_id).await.unwrap().items,
        original.items
    );
}
