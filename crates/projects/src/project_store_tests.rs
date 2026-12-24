use super::SqliteProjectStore;
use crate::ProjectCommand;
use crate::ProjectCommandDisposition;
use crate::ProjectCommandRequest;
use crate::ProjectCoordinator;
use crate::ProjectMaterial;
use crate::ProjectScope;
use crate::ProjectStore;
use ash_protocol::CommandId;
use ash_protocol::ProjectId;
use ash_protocol::SessionId;

use std::sync::Arc;

#[test]
fn sqlite_projects_persist_records_and_original_command_results() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let store: Arc<dyn ProjectStore> =
        Arc::new(ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap());
    let coordinator = ProjectCoordinator::new(store);
    let mut create = create_request();
    let ProjectCommand::Create { materials, .. } = &mut create.command else {
        unreachable!()
    };
    materials.extend([
        ProjectMaterial::File {
            path: directory.path().join("sample.txt"),
            name: "sample.txt".into(),
            size_bytes: 12,
        },
        ProjectMaterial::Text {
            id: "note".into(),
            name: "Note".into(),
            content: "季节".into(),
        },
    ]);
    let created = coordinator.apply(create.clone()).unwrap();
    assert_eq!(created.project.revision, 1);
    let updated = coordinator
        .apply(ProjectCommandRequest {
            command_id: CommandId::new("rename-project").unwrap(),
            project_id: create.project_id.clone(),
            expected_revision: 1,
            command: ProjectCommand::UpdateDetails {
                repository_urls: None,
                primary_folder: None,
                name: "Renamed".into(),
                description: "still the same weak associations".into(),
                materials: None,
            },
        })
        .unwrap();
    drop(coordinator);

    let reopened = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    let persisted = reopened.read(&create.project_id).unwrap();
    assert_eq!(persisted.scope(), ProjectScope::Code);
    assert_eq!(persisted, updated.project);
    let replay = reopened.apply(create).unwrap();
    assert_eq!(replay.disposition, ProjectCommandDisposition::Replayed);
    assert_eq!(replay.project.revision, 1);
    assert_eq!(replay.project, created.project);
}

#[test]
fn sqlite_projects_reopen_and_replay_with_missing_legacy_timestamps() {
    for (missing_created, missing_updated) in [(true, true), (true, false), (false, true)] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("state.sqlite3");
        let coordinator = ProjectCoordinator::new(Arc::new(
            ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
        ));
        let create = create_request();
        let mut legacy = coordinator.apply(create.clone()).unwrap().project;
        if missing_created {
            legacy.created_at_ms = None;
        }
        if missing_updated {
            legacy.updated_at_ms = None;
        }
        let record = serde_json::to_string(&legacy).unwrap();
        drop(coordinator);
        let connection = fixture(&path);
        ash_async_utils::block_on(async {
            sqlx::query("UPDATE projects SET record_json = ?1")
                .bind(&record)
                .execute(&mut *connection.lock().await)
                .await
                .unwrap()
        });
        ash_async_utils::block_on(async {
            sqlx::query("UPDATE project_commands SET result_json = ?1")
                .bind(&record)
                .execute(&mut *connection.lock().await)
                .await
                .unwrap()
        });
        drop(connection);

        let reopened = ProjectCoordinator::new(Arc::new(
            ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
        ));
        assert_eq!(reopened.list().unwrap(), vec![legacy.clone()]);
        let updated = reopened
            .apply(ProjectCommandRequest {
                command_id: CommandId::new("archive-legacy-project").unwrap(),
                project_id: create.project_id.clone(),
                expected_revision: 1,
                command: ProjectCommand::Archive,
            })
            .unwrap();
        assert_eq!(updated.project.created_at_ms, legacy.created_at_ms);
        assert!(updated.project.updated_at_ms.is_some());
        assert_eq!(reopened.read(&create.project_id).unwrap(), updated.project);
        let replay = reopened.apply(create).unwrap();
        assert_eq!(replay.disposition, ProjectCommandDisposition::Replayed);
        assert_eq!(replay.project, legacy);
    }
}

#[test]
fn sqlite_projects_reject_removed_schema_versions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    drop(ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap());
    let connection = fixture(&path);
    for version in [2, 3] {
        ash_async_utils::block_on(async {
            sqlx::query(
                "UPDATE ash_schema_migrations SET version = ?1 WHERE component = 'projects'",
            )
            .bind(version)
            .execute(&mut *connection.lock().await)
            .await
            .unwrap()
        });
        let Err(error) = ash_async_utils::block_on(SqliteProjectStore::open(&path)) else {
            panic!("removed projects schema version {version} was accepted");
        };
        assert_eq!(
            error.to_string(),
            format!("Project storage failed: unsupported projects SQLite schema version {version}")
        );
    }
}

#[test]
fn sqlite_projects_reject_row_metadata_corruption() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let coordinator = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    let create = create_request();
    coordinator.apply(create.clone()).unwrap();
    drop(coordinator);
    ash_async_utils::block_on(async {
        sqlx::query("UPDATE projects SET revision = 99 WHERE project_id = ?1")
            .bind(create.project_id.as_str())
            .execute(&mut *fixture(&path).lock().await)
            .await
            .unwrap()
    });
    assert!(ash_async_utils::block_on(SqliteProjectStore::open(&path)).is_err());
}

fn create_request() -> ProjectCommandRequest {
    ProjectCommandRequest {
        command_id: CommandId::new("create-project").unwrap(),
        project_id: ProjectId::new("project-a").unwrap(),
        expected_revision: 0,
        command: ProjectCommand::Create {
            repository_urls: Vec::new(),
            issue_team_id: None,
            icon: None,
            color: None,
            scope: Some(ProjectScope::Code),
            name: "Ash".into(),
            description: "multi-root project".into(),
            materials: Vec::new(),
        },
    }
}

#[test]
fn sqlite_project_deletion_survives_reopen_and_replays_its_receipt() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let coordinator = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    let create = create_request();
    coordinator.apply(create.clone()).unwrap();
    let deletion = ProjectCommandRequest {
        command_id: CommandId::new("delete-project").unwrap(),
        project_id: create.project_id.clone(),
        expected_revision: 1,
        command: ProjectCommand::Delete,
    };
    coordinator.apply(deletion.clone()).unwrap();
    drop(coordinator);
    let reopened = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    assert!(reopened.list().unwrap().is_empty());
    assert!(matches!(
        reopened.read(&create.project_id),
        Err(crate::ProjectError::NotFound(_))
    ));
    assert_eq!(
        reopened.apply(deletion).unwrap().disposition,
        ProjectCommandDisposition::Replayed
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_links_transfer_atomically_and_replay_without_stealing_ownership() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("projects.sqlite3");
    let projects = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    let a = create_request();
    let b = ProjectCommandRequest {
        project_id: ProjectId::new("project-b").unwrap(),
        command_id: CommandId::new("create-b").unwrap(),
        ..create_request()
    };
    projects.apply(a.clone()).unwrap();
    projects.apply(b.clone()).unwrap();
    let session = SessionId::new("session").unwrap();
    assert!(
        projects
            .active_for_session(&session)
            .await
            .unwrap()
            .is_none()
    );
    for (index, command) in [
        ProjectCommand::LinkSession {
            session_id: SessionId::new("session").unwrap(),
        },
        ProjectCommand::LinkExternalConversation {
            conversation_id: "external".into(),
        },
    ]
    .into_iter()
    .enumerate()
    {
        let link =
            |id: &str, project: &ProjectCommandRequest, expected_revision| ProjectCommandRequest {
                command_id: CommandId::new(format!("{id}-{index}")).unwrap(),
                project_id: project.project_id.clone(),
                expected_revision,
                command: command.clone(),
            };
        let original = link("first", &a, 1 + 2 * index as u64);
        projects.apply(original.clone()).unwrap();
        let before = projects.read(&a.project_id).unwrap();
        assert!(projects.apply(link("stale", &b, 0)).is_err());
        assert_eq!(projects.read(&a.project_id).unwrap(), before);
        if index == 0 {
            assert_eq!(
                projects
                    .active_for_session(&session)
                    .await
                    .unwrap()
                    .as_ref(),
                Some(&before)
            );
        }
        let moved = projects.apply(link("move", &b, 1 + index as u64)).unwrap();
        let previous = projects.read(&a.project_id).unwrap();
        assert_eq!(previous.revision, before.revision + 1);
        assert!(previous.session_ids.is_empty() && previous.external_conversation_ids.is_empty());
        assert_eq!(moved.previous_owners, vec![previous.clone()]);
        assert!(projects.apply(original).unwrap().previous_owners.is_empty());
        assert_eq!(projects.read(&a.project_id).unwrap(), previous);
        assert_eq!(
            projects.active_for_session(&session).await.unwrap(),
            Some(moved.project)
        );
    }
    let reopened = ProjectCoordinator::new(Arc::new(
        ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
    ));
    let destination = reopened.read(&b.project_id).unwrap();
    assert_eq!(
        reopened
            .active_for_session(&session)
            .await
            .unwrap()
            .as_ref(),
        Some(&destination)
    );
    assert_eq!(destination.session_ids.len(), 1);
    assert_eq!(destination.external_conversation_ids.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn legacy_duplicate_memberships_are_repaired_once() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let a = create_request();
    let b = ProjectCommandRequest {
        project_id: ProjectId::new("project-b").unwrap(),
        command_id: CommandId::new("create-b").unwrap(),
        ..create_request()
    };
    // Build a pre-index catalog, where duplicate links were possible.
    let connection = fixture(&path);
    ash_async_utils::block_on(connection.migrate(&ash_sqlite::Migrator::new(
        "projects",
        &[ash_sqlite::Migration::sql(
            1,
            include_str!("../migrations/0001_projects.sql"),
        )],
    )))
    .unwrap();
    for request in [a.clone(), b.clone()] {
        let mut project = crate::reducer::apply(None, &request, 1).unwrap();
        project.session_ids.insert(SessionId::new("same").unwrap());
        project.external_conversation_ids.insert("external".into());
        ash_async_utils::block_on(async {
            sqlx::query("INSERT INTO projects VALUES (?1, 1, ?2)")
                .bind(project.project_id.as_str())
                .bind(serde_json::to_string(&project).unwrap())
                .execute(&mut *connection.lock().await)
                .await
                .unwrap()
        });
    }
    drop(connection);
    for _ in 0..2 {
        let reopened = ProjectCoordinator::new(Arc::new(
            ash_async_utils::block_on(SqliteProjectStore::open(&path)).unwrap(),
        ));
        let owner = reopened.read(&a.project_id).unwrap();
        let other = reopened.read(&b.project_id).unwrap();
        assert_eq!(
            reopened
                .active_for_session(&SessionId::new("same").unwrap())
                .await
                .unwrap()
                .as_ref(),
            Some(&owner)
        );
        assert_eq!(owner.revision, 1);
        assert_eq!(owner.session_ids.len(), 1);
        assert_eq!(owner.external_conversation_ids.len(), 1);
        assert_eq!(other.revision, 2);
        assert!(other.session_ids.is_empty());
        assert!(other.external_conversation_ids.is_empty());
    }
}
fn fixture(path: &std::path::Path) -> ash_sqlite::Database {
    ash_async_utils::block_on(ash_sqlite::Database::open(
        path,
        ash_sqlite::SqliteDurability::Durable,
    ))
    .unwrap()
}
