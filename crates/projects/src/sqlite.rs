use crate::Project;
use crate::ProjectCommand;
use crate::ProjectCommandRequest;
use crate::ProjectCommit;
use crate::ProjectStore;
use crate::ProjectStoreError;
use crate::ProjectStoreOutcome;
use ash_protocol::CommandId;
use ash_protocol::ProjectId;
use ash_protocol::SessionId;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_sqlite::SqliteDurability;
use ash_sqlite::open_sqlite_database;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "projects",
    &[Migration::sql(
        1,
        include_str!("../migrations/0001_projects.sql"),
    )],
);

// Catalog versions 2 and 3 were retired. Track the derived index separately.
const SESSION_OWNERS: Migrator<'_> = Migrator::new(
    "project-session-owners",
    &[Migration::sql(
        1,
        include_str!("../migrations/session-owners/0001_session_owners.sql"),
    )],
);

fn to_sql_integer(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "Project revision exceeds SQLite integer range".into())
}

fn from_sql_integer(value: i64) -> Result<u64, String> {
    u64::try_from(value).map_err(|_| "Negative project revision".into())
}

type DeleteHook = fn(&Connection, &ProjectId) -> Result<(), String>;

/// SQLite implementation of complete Project records and retry-safe command receipts.
pub struct SqliteProjectStore {
    path: PathBuf,
    on_delete: Option<DeleteHook>,
    connection: Mutex<Connection>,
}

impl SqliteProjectStore {
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, ProjectStoreError> {
        let path = path.into();
        let mut connection = open_sqlite_database(&path, SqliteDurability::Durable)
            .map_err(ProjectStoreError::Storage)?;
        MIGRATOR
            .run(&mut connection)
            .map_err(ProjectStoreError::Storage)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        repair_legacy_memberships(&transaction)?;
        SESSION_OWNERS
            .run_in_transaction(&transaction)
            .map_err(ProjectStoreError::Storage)?;
        transaction.commit().map_err(storage_error)?;
        Ok(Self {
            path,
            on_delete: None,
            connection: Mutex::new(connection),
        })
    }

    /// Run dependent cleanup before committing the tombstone and command receipt.
    pub fn with_delete_hook(mut self, hook: DeleteHook) -> Self {
        self.on_delete = Some(hook);
        self
    }

    /// Import a retired catalog and its receipts exactly once, under the same lock as project writes.
    pub fn import_once(
        &self,
        source: &str,
        load: impl FnOnce(&Connection, &[Project]) -> Result<(Vec<Project>, Vec<ProjectCommit>), String>,
    ) -> Result<(), ProjectStoreError> {
        let mut connection = self.connection()?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        tx.execute(
            "CREATE TABLE IF NOT EXISTS project_imports (source TEXT PRIMARY KEY)",
            [],
        )
        .map_err(storage_error)?;
        if tx
            .execute(
                "INSERT OR IGNORE INTO project_imports VALUES (?1)",
                [source],
            )
            .map_err(storage_error)?
            == 0
        {
            return Ok(());
        }
        let (projects, receipts) =
            load(&tx, &read_projects(&tx)?).map_err(ProjectStoreError::Storage)?;
        for project in projects {
            validate_project(&project)?;
            tx.execute(
                "INSERT INTO projects (project_id,revision,record_json) VALUES (?1,?2,?3)",
                params![
                    project.project_id.as_str(),
                    to_sql_integer(project.revision).map_err(ProjectStoreError::Storage)?,
                    serialize(&project)?
                ],
            )
            .map_err(storage_error)?;
        }
        for receipt in receipts {
            validate_commit(&receipt)?;
            save_receipt(&tx, &receipt)?;
        }
        tx.commit().map_err(storage_error)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn connection(&self) -> Result<std::sync::MutexGuard<'_, Connection>, ProjectStoreError> {
        self.connection
            .lock()
            .map_err(|_| ProjectStoreError::Storage("Project SQLite lock poisoned".into()))
    }
}

impl ProjectStore for SqliteProjectStore {
    fn list(&self) -> Result<Vec<Project>, ProjectStoreError> {
        let connection = self.connection()?;
        read_projects(&connection)
    }

    fn find_by_session(&self, session: &SessionId) -> Result<Option<Project>, ProjectStoreError> {
        let connection = self.connection()?;
        let row = connection
            .query_row(
                "SELECT project_id, revision, record_json FROM project_session_owners
                 JOIN projects USING (project_id) WHERE session_id = ?1",
                [session.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?;
        row.map(|(id, revision, record)| {
            deserialize_project(
                &ProjectId::new(id).map_err(storage_error)?,
                revision,
                &record,
            )
        })
        .transpose()
    }

    fn load(&self, project_id: &ProjectId) -> Result<Project, ProjectStoreError> {
        let connection = self.connection()?;
        let row = connection
            .query_row(
                "SELECT revision, record_json FROM projects WHERE project_id = ?1",
                [project_id.as_str()],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(storage_error)?
            .ok_or_else(|| ProjectStoreError::NotFound(project_id.to_string()))?;
        deserialize_project(project_id, row.0, &row.1)
    }

    fn load_command(
        &self,
        command_id: &CommandId,
    ) -> Result<Option<ProjectCommit>, ProjectStoreError> {
        let connection = self.connection()?;
        load_command(&connection, command_id)
    }

    fn commit(&self, commit: &ProjectCommit) -> Result<ProjectStoreOutcome, ProjectStoreError> {
        validate_commit(commit)?;
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        if let Some(existing) = load_command(&transaction, &commit.request.command_id)? {
            if existing.request != commit.request {
                return Err(ProjectStoreError::CommandConflict);
            }
            transaction.commit().map_err(storage_error)?;
            return Ok(ProjectStoreOutcome::Replayed(existing.result));
        }
        let actual = transaction
            .query_row(
                "SELECT revision FROM projects WHERE project_id = ?1",
                [commit.request.project_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(storage_error)?
            .map(from_sql_integer)
            .transpose()
            .map_err(ProjectStoreError::Storage)?
            .unwrap_or(0);
        if actual != commit.request.expected_revision {
            return Err(ProjectStoreError::RevisionConflict {
                expected: commit.request.expected_revision,
                actual,
            });
        }
        let previous_owners = transfer_membership(&transaction, commit)?;
        let record = serialize(&commit.result)?;
        if actual == 0 {
            transaction
                .execute(
                    "INSERT INTO projects (project_id, revision, record_json)
                     VALUES (?1, ?2, ?3)",
                    params![
                        commit.result.project_id.as_str(),
                        to_sql_integer(commit.result.revision)
                            .map_err(ProjectStoreError::Storage)?,
                        record,
                    ],
                )
                .map_err(storage_error)?;
        } else {
            let updated = transaction
                .execute(
                    "UPDATE projects SET revision = ?1, record_json = ?2
                     WHERE project_id = ?3 AND revision = ?4",
                    params![
                        to_sql_integer(commit.result.revision)
                            .map_err(ProjectStoreError::Storage)?,
                        record,
                        commit.result.project_id.as_str(),
                        to_sql_integer(actual).map_err(ProjectStoreError::Storage)?,
                    ],
                )
                .map_err(storage_error)?;
            if updated != 1 {
                return Err(ProjectStoreError::RevisionConflict {
                    expected: commit.request.expected_revision,
                    actual,
                });
            }
        }
        if matches!(commit.request.command, ProjectCommand::Delete)
            && let Some(hook) = self.on_delete
        {
            hook(&transaction, &commit.request.project_id).map_err(ProjectStoreError::Storage)?;
        }
        save_receipt(&transaction, commit)?;
        transaction.commit().map_err(storage_error)?;
        Ok(ProjectStoreOutcome::Applied(previous_owners))
    }
}

fn save_receipt(transaction: &Connection, commit: &ProjectCommit) -> Result<(), ProjectStoreError> {
    transaction
        .execute(
            "INSERT INTO project_commands
                 (command_id, project_id, expected_revision, request_json,
                  result_revision, result_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                commit.request.command_id.as_str(),
                commit.request.project_id.as_str(),
                to_sql_integer(commit.request.expected_revision)
                    .map_err(ProjectStoreError::Storage)?,
                serialize(&commit.request)?,
                to_sql_integer(commit.result.revision).map_err(ProjectStoreError::Storage)?,
                serialize(&commit.result)?,
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

fn read_projects(connection: &Connection) -> Result<Vec<Project>, ProjectStoreError> {
    let mut statement = connection
        .prepare(
            "SELECT project_id, revision, record_json FROM projects
                 ORDER BY project_id",
        )
        .map_err(storage_error)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    let mut projects = Vec::new();
    for row in rows {
        let (project_id, revision, record) = row.map_err(storage_error)?;
        let project_id = ProjectId::new(project_id)
            .map_err(|error| ProjectStoreError::Storage(error.to_string()))?;
        projects.push(deserialize_project(&project_id, revision, &record)?);
    }
    Ok(projects)
}

// Older project copies shared links. Keep the oldest active owner, using the
// stable project ID order to break ties. Conversation data and receipts stay intact.
fn repair_legacy_memberships(connection: &Connection) -> Result<(), ProjectStoreError> {
    let mut projects = read_projects(connection)?;
    projects.sort_by_key(|project| (!project.is_active(), project.created_at_ms));
    let mut sessions = BTreeSet::new();
    let mut external = BTreeSet::new();
    for mut project in projects {
        let before = project.session_ids.len() + project.external_conversation_ids.len();
        project.session_ids.retain(|id| sessions.insert(id.clone()));
        project
            .external_conversation_ids
            .retain(|id| external.insert(id.clone()));
        if before != project.session_ids.len() + project.external_conversation_ids.len() {
            save_previous_owner(connection, &mut project, None)?;
        }
    }
    Ok(())
}

fn transfer_membership(
    connection: &Connection,
    commit: &ProjectCommit,
) -> Result<Vec<Project>, ProjectStoreError> {
    let (query, id) = match &commit.request.command {
        ProjectCommand::LinkSession { session_id } => (
            "SELECT project_id, revision, record_json FROM project_session_owners
             JOIN projects USING (project_id) WHERE project_id <> ?1 AND session_id = ?2",
            session_id.as_str(),
        ),
        ProjectCommand::LinkExternalConversation { conversation_id } => (
            "SELECT project_id, revision, record_json FROM projects
             WHERE project_id <> ?1 AND EXISTS
             (SELECT 1 FROM json_each(record_json, '$.externalConversationIds') WHERE value = ?2)",
            conversation_id.as_str(),
        ),
        _ => return Ok(Vec::new()),
    };
    let mut statement = connection.prepare(query).map_err(storage_error)?;
    let rows = statement
        .query_map(params![commit.result.project_id.as_str(), id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(storage_error)?;
    let mut owners = Vec::new();
    for row in rows {
        let (project_id, revision, record) = row.map_err(storage_error)?;
        let project_id = ProjectId::new(project_id).map_err(storage_error)?;
        let mut project = deserialize_project(&project_id, revision, &record)?;
        match &commit.request.command {
            ProjectCommand::LinkSession { session_id } => {
                project.session_ids.remove(session_id);
            }
            ProjectCommand::LinkExternalConversation { conversation_id } => {
                project.external_conversation_ids.remove(conversation_id);
            }
            _ => unreachable!(),
        }
        owners.push(project);
    }
    for project in &mut owners {
        save_previous_owner(connection, project, commit.result.updated_at_ms)?;
    }
    Ok(owners)
}

fn save_previous_owner(
    connection: &Connection,
    project: &mut Project,
    timestamp: Option<u64>,
) -> Result<(), ProjectStoreError> {
    project.revision = project
        .revision
        .checked_add(1)
        .ok_or_else(|| ProjectStoreError::Storage("Project revision overflow".into()))?;
    project.updated_at_ms = project.updated_at_ms.max(timestamp);
    validate_project(project)?;
    connection
        .execute(
            "UPDATE projects SET revision = ?1, record_json = ?2 WHERE project_id = ?3",
            params![
                to_sql_integer(project.revision).map_err(ProjectStoreError::Storage)?,
                serialize(project)?,
                project.project_id.as_str()
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

fn load_command(
    connection: &Connection,
    command_id: &CommandId,
) -> Result<Option<ProjectCommit>, ProjectStoreError> {
    let row = connection
        .query_row(
            "SELECT project_id, expected_revision, request_json,
                    result_revision, result_json
             FROM project_commands WHERE command_id = ?1",
            [command_id.as_str()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?;
    row.map(
        |(project_id, expected_revision, request_json, result_revision, result_json)| {
            let request = serde_json::from_str::<ProjectCommandRequest>(&request_json)
                .map_err(|error| ProjectStoreError::Storage(error.to_string()))?;
            let result = serde_json::from_str::<Project>(&result_json)
                .map_err(|error| ProjectStoreError::Storage(error.to_string()))?;
            let expected_revision =
                from_sql_integer(expected_revision).map_err(ProjectStoreError::Storage)?;
            let result_revision =
                from_sql_integer(result_revision).map_err(ProjectStoreError::Storage)?;
            if request.command_id != *command_id
                || request.project_id.as_str() != project_id
                || request.expected_revision != expected_revision
                || result.project_id != request.project_id
                || result.revision != result_revision
            {
                return Err(ProjectStoreError::Storage(
                    "Project command row metadata disagrees with its record".into(),
                ));
            }
            validate_project(&result)?;
            Ok(ProjectCommit { request, result })
        },
    )
    .transpose()
}

fn validate_commit(commit: &ProjectCommit) -> Result<(), ProjectStoreError> {
    let next_revision = commit
        .request
        .expected_revision
        .checked_add(1)
        .ok_or_else(|| ProjectStoreError::Storage("Project revision overflow".into()))?;
    if commit.result.project_id != commit.request.project_id
        || commit.result.revision != next_revision
    {
        return Err(ProjectStoreError::Storage(
            "Project commit does not contain the requested next aggregate revision".into(),
        ));
    }
    validate_project(&commit.result)
}

fn serialize(value: &impl serde::Serialize) -> Result<String, ProjectStoreError> {
    serde_json::to_string(value).map_err(|error| ProjectStoreError::Storage(error.to_string()))
}

fn deserialize_project(
    project_id: &ProjectId,
    revision: i64,
    record: &str,
) -> Result<Project, ProjectStoreError> {
    let project = serde_json::from_str::<Project>(record)
        .map_err(|error| ProjectStoreError::Storage(error.to_string()))?;
    let revision = from_sql_integer(revision).map_err(ProjectStoreError::Storage)?;
    if &project.project_id != project_id || project.revision != revision {
        return Err(ProjectStoreError::Storage(
            "Project row metadata disagrees with its record".into(),
        ));
    }
    validate_project(&project)?;
    Ok(project)
}

fn validate_project(project: &Project) -> Result<(), ProjectStoreError> {
    project
        .validate()
        .map_err(|error| ProjectStoreError::Storage(format!("invalid Project record: {error}")))
}

fn storage_error(error: impl std::fmt::Display) -> ProjectStoreError {
    ProjectStoreError::Storage(format!("Project SQLite error: {error}"))
}
