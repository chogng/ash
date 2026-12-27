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
use ash_sqlite::Database;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_sqlite::SqliteDurability;
use sqlx::Connection;
use sqlx::SqliteConnection;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;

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

type DeleteHook = for<'a> fn(
    &'a mut SqliteConnection,
    &'a ProjectId,
) -> std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>,
>;

/// SQLite implementation of complete Project records and retry-safe command receipts.
pub struct SqliteProjectStore {
    path: PathBuf,
    on_delete: Option<DeleteHook>,
    connection: std::sync::Arc<Database>,
    workflows: crate::WorkflowCatalog,
}

impl SqliteProjectStore {
    pub async fn open(path: impl Into<PathBuf>) -> Result<Self, ProjectStoreError> {
        let path = path.into();
        let db = Database::open(&path, SqliteDurability::Durable)
            .await
            .map_err(ProjectStoreError::Storage)?;
        db.migrate(&MIGRATOR)
            .await
            .map_err(ProjectStoreError::Storage)?;
        let mut connection = db.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        repair_legacy_memberships(&mut transaction).await?;
        SESSION_OWNERS
            .run_in_transaction_async(&mut transaction)
            .await
            .map_err(ProjectStoreError::Storage)?;
        transaction.commit().await.map_err(storage_error)?;
        drop(connection);
        db.migrate(&crate::workflows::MIGRATOR)
            .await
            .map_err(ProjectStoreError::Storage)?;
        let db = std::sync::Arc::new(db);
        Ok(Self {
            workflows: crate::WorkflowCatalog(db.clone()),
            path,
            on_delete: None,
            connection: db,
        })
    }

    /// Run dependent cleanup before committing the tombstone and command receipt.
    pub fn with_delete_hook(mut self, hook: DeleteHook) -> Self {
        self.on_delete = Some(hook);
        self
    }

    /// Import a retired catalog and its receipts exactly once, under the same lock as project writes.
    pub async fn import_once(
        &self,
        source: &str,
        load: impl AsyncFnOnce(
            &mut SqliteConnection,
            &[Project],
        ) -> Result<(Vec<Project>, Vec<ProjectCommit>), String>,
    ) -> Result<(), ProjectStoreError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        sqlx::query("CREATE TABLE IF NOT EXISTS project_imports (source TEXT PRIMARY KEY)")
            .execute(&mut *tx)
            .await
            .map_err(storage_error)?;
        if sqlx::query("INSERT OR IGNORE INTO project_imports VALUES (?1)")
            .bind(source)
            .execute(&mut *tx)
            .await
            .map_err(storage_error)?
            .rows_affected()
            == 0
        {
            return Ok(());
        }
        let (projects, receipts) = {
            let existing = read_projects(&mut tx).await?;
            load(&mut tx, &existing).await
        }
        .map_err(ProjectStoreError::Storage)?;
        for project in projects {
            validate_project(&project)?;
            sqlx::query("INSERT INTO projects (project_id,revision,record_json) VALUES (?1,?2,?3)")
                .bind(project.project_id.as_str())
                .bind(to_sql_integer(project.revision).map_err(ProjectStoreError::Storage)?)
                .bind(serialize(&project)?)
                .execute(&mut *tx)
                .await
                .map_err(storage_error)?;
        }
        for receipt in receipts {
            validate_commit(&receipt)?;
            save_receipt(&mut tx, &receipt).await?;
        }
        tx.commit().await.map_err(storage_error)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

#[async_trait::async_trait]
impl ProjectStore for SqliteProjectStore {
    fn workflows(&self) -> Option<&crate::WorkflowCatalog> {
        Some(&self.workflows)
    }

    async fn list(&self) -> Result<Vec<Project>, ProjectStoreError> {
        let mut connection = self.connection.lock().await;
        read_projects(&mut connection).await
    }

    async fn find_by_session(
        &self,
        session: &SessionId,
    ) -> Result<Option<Project>, ProjectStoreError> {
        let mut connection = self.connection.lock().await;
        let row = sqlx::query_as::<_, (String, i64, String)>(
            "SELECT project_id, revision, record_json FROM project_session_owners JOIN
             projects USING (project_id) WHERE session_id = ?1",
        )
        .bind(session.as_str())
        .fetch_optional(&mut *connection)
        .await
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

    async fn load(&self, project_id: &ProjectId) -> Result<Project, ProjectStoreError> {
        let mut connection = self.connection.lock().await;
        let row = sqlx::query_as::<_, (i64, String)>(
            "SELECT revision, record_json FROM projects WHERE project_id = ?1",
        )
        .bind(project_id.as_str())
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?
        .ok_or_else(|| ProjectStoreError::NotFound(project_id.to_string()))?;
        deserialize_project(project_id, row.0, &row.1)
    }

    async fn load_command(
        &self,
        command_id: &CommandId,
    ) -> Result<Option<ProjectCommit>, ProjectStoreError> {
        let mut connection = self.connection.lock().await;
        load_command(&mut connection, command_id).await
    }

    async fn commit(
        &self,
        commit: &ProjectCommit,
    ) -> Result<ProjectStoreOutcome, ProjectStoreError> {
        validate_commit(commit)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        if let Some(existing) = load_command(&mut transaction, &commit.request.command_id).await? {
            if existing.request != commit.request {
                return Err(ProjectStoreError::CommandConflict);
            }
            transaction.commit().await.map_err(storage_error)?;
            return Ok(ProjectStoreOutcome::Replayed(existing.result));
        }
        let actual = sqlx::query_scalar("SELECT revision FROM projects WHERE project_id = ?1")
            .bind(commit.request.project_id.as_str())
            .fetch_optional(&mut *transaction)
            .await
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
        let previous_owners = transfer_membership(&mut transaction, commit).await?;
        let record = serialize(&commit.result)?;
        if actual == 0 {
            sqlx::query(
                "INSERT INTO projects (project_id, revision, record_json) VALUES (?1, ?2,
                 ?3)",
            )
            .bind(commit.result.project_id.as_str())
            .bind(to_sql_integer(commit.result.revision).map_err(ProjectStoreError::Storage)?)
            .bind(record)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        } else {
            let updated = sqlx::query(
                "UPDATE projects SET revision = ?1, record_json = ?2 WHERE project_id = ?3
                 AND revision = ?4",
            )
            .bind(to_sql_integer(commit.result.revision).map_err(ProjectStoreError::Storage)?)
            .bind(record)
            .bind(commit.result.project_id.as_str())
            .bind(to_sql_integer(actual).map_err(ProjectStoreError::Storage)?)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
            if updated.rows_affected() != 1 {
                return Err(ProjectStoreError::RevisionConflict {
                    expected: commit.request.expected_revision,
                    actual,
                });
            }
        }
        if matches!(commit.request.command, ProjectCommand::Delete)
            && let Some(hook) = self.on_delete
        {
            hook(&mut transaction, &commit.request.project_id)
                .await
                .map_err(ProjectStoreError::Storage)?;
        }
        save_receipt(&mut transaction, commit).await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(ProjectStoreOutcome::Applied(previous_owners))
    }
}

async fn save_receipt(
    transaction: &mut SqliteConnection,
    commit: &ProjectCommit,
) -> Result<(), ProjectStoreError> {
    sqlx::query(
        "INSERT INTO project_commands (command_id, project_id, expected_revision,
         request_json, result_revision, result_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(commit.request.command_id.as_str())
    .bind(commit.request.project_id.as_str())
    .bind(to_sql_integer(commit.request.expected_revision).map_err(ProjectStoreError::Storage)?)
    .bind(serialize(&commit.request)?)
    .bind(to_sql_integer(commit.result.revision).map_err(ProjectStoreError::Storage)?)
    .bind(serialize(&commit.result)?)
    .execute(&mut *transaction)
    .await
    .map_err(storage_error)?;
    Ok(())
}

async fn read_projects(
    connection: &mut SqliteConnection,
) -> Result<Vec<Project>, ProjectStoreError> {
    let rows = sqlx::query_as::<_, (String, i64, String)>(
        "SELECT project_id, revision, record_json FROM projects ORDER BY project_id",
    )
    .fetch_all(&mut *connection)
    .await
    .map_err(storage_error)?;
    let mut projects = Vec::new();
    for row in rows {
        let (project_id, revision, record) = row;
        let project_id = ProjectId::new(project_id)
            .map_err(|error| ProjectStoreError::Storage(error.to_string()))?;
        projects.push(deserialize_project(&project_id, revision, &record)?);
    }
    Ok(projects)
}

// Older project copies shared links. Keep the oldest active owner, using the
// stable project ID order to break ties. Conversation data and receipts stay intact.
async fn repair_legacy_memberships(
    connection: &mut SqliteConnection,
) -> Result<(), ProjectStoreError> {
    let mut projects = read_projects(connection).await?;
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
            save_previous_owner(connection, &mut project, None).await?;
        }
    }
    Ok(())
}

async fn transfer_membership(
    connection: &mut SqliteConnection,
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
    let rows = sqlx::query_as::<_, (String, i64, String)>(query)
        .bind(commit.result.project_id.as_str())
        .bind(id)
        .fetch_all(&mut *connection)
        .await
        .map_err(storage_error)?;
    let mut owners = Vec::new();
    for row in rows {
        let (project_id, revision, record) = row;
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
        save_previous_owner(connection, project, commit.result.updated_at_ms).await?;
    }
    Ok(owners)
}

async fn save_previous_owner(
    connection: &mut SqliteConnection,
    project: &mut Project,
    timestamp: Option<u64>,
) -> Result<(), ProjectStoreError> {
    project.revision = project
        .revision
        .checked_add(1)
        .ok_or_else(|| ProjectStoreError::Storage("Project revision overflow".into()))?;
    project.updated_at_ms = project.updated_at_ms.max(timestamp);
    validate_project(project)?;
    sqlx::query("UPDATE projects SET revision = ?1, record_json = ?2 WHERE project_id = ?3")
        .bind(to_sql_integer(project.revision).map_err(ProjectStoreError::Storage)?)
        .bind(serialize(project)?)
        .bind(project.project_id.as_str())
        .execute(&mut *connection)
        .await
        .map_err(storage_error)?;
    Ok(())
}

async fn load_command(
    connection: &mut SqliteConnection,
    command_id: &CommandId,
) -> Result<Option<ProjectCommit>, ProjectStoreError> {
    let row = sqlx::query_as::<_, (String, i64, String, i64, String)>(
        "SELECT project_id, expected_revision, request_json, result_revision, result_json
         FROM project_commands WHERE command_id = ?1",
    )
    .bind(command_id.as_str())
    .fetch_optional(&mut *connection)
    .await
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
