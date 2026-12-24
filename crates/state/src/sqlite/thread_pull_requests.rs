//! Durable GitHub references follow Thread ownership, deletion and profile history transfer.

use super::thread::SqliteThreadStore;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use ash_thread_store::ThreadStoreError;
use github::Repository;
use sqlx::Row;

#[cfg(test)]
#[path = "thread_pull_requests_tests.rs"]
mod tests;

enum ReferenceKind {
    PullRequest,
    Issue,
}

impl ReferenceKind {
    fn table(&self) -> &'static str {
        match self {
            Self::PullRequest => "thread_pull_requests",
            Self::Issue => "thread_issues",
        }
    }
}

type ArtifactOrigin = (String, String);
type GitHubReference = (
    Repository,
    u64,
    bool,
    Option<String>,
    Option<ArtifactOrigin>,
);

pub(super) async fn migrate_actions(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    ash_sqlite::Migrator::new(
        "github-artifact-actions",
        &[
            ash_sqlite::Migration::sql(
                1,
                include_str!("../../migrations/github-artifact-actions/0001_manual_actions.sql"),
            ),
            ash_sqlite::Migration::sql(
                2,
                include_str!(
                    "../../migrations/github-artifact-actions/0002_pull_request_lifecycle.sql"
                ),
            ),
        ],
    )
    .run_async(connection)
    .await
    .map_err(storage)
}

pub struct ArtifactActionRequest<'a> {
    pub operation_id: &'a str,
    pub thread: &'a ThreadId,
    pub artifact: &'a str,
    pub repository: &'a Repository,
    pub number: u64,
    pub action: &'a str,
    pub method: &'a str,
    pub head: &'a str,
}

pub struct ArtifactActionRecord {
    pub action: String,
    pub method: String,
    pub head: String,
    pub state: String,
}

impl SqliteThreadStore {
    /// Only a currently attached artifact generation may initiate an external write.
    /// Insert before contacting GitHub so loss of a response cannot erase the attempt.
    pub async fn begin_artifact_action(
        &self,
        request: ArtifactActionRequest<'_>,
    ) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let repository = normalized(request.repository, request.number)?;
        let number = super::connection::to_sql_integer(request.number).map_err(storage)?;
        let changed = sqlx::query(
                "INSERT INTO github_artifact_actions(operation_id,thread_id,host,owner,repository,number,artifact_id,action,method,head,state)
             SELECT ?1,thread_id,host,owner,repository,number,artifact_id,?8,?9,?10,'unconfirmed' FROM thread_pull_requests
             WHERE thread_id=?2 AND host=?3 AND owner=?4 AND repository=?5 AND number=?6 AND artifact_id=?7 AND is_artifact=1
               AND NOT EXISTS (SELECT 1 FROM github_artifact_actions WHERE thread_id=?2 AND artifact_id=?7
                 AND action=?8 AND head=?10 AND (state='unconfirmed' OR (action='merge' AND state='accepted')))",
            ).bind(&request.operation_id).bind(request.thread.as_str()).bind(&repository.host).bind(&repository.owner).bind(&repository.name).bind(&number).bind(&request.artifact).bind(&request.action).bind(&request.method).bind(&request.head).execute(&mut *connection).await.map(|result| result.rows_affected()).map_err(storage)?;
        if changed != 1 {
            return Err(ThreadStoreError::InvalidBatch(
                "Pull request artifact changed or its action was already submitted".into(),
            ));
        }
        Ok(())
    }

    pub async fn finish_artifact_action(
        &self,
        operation: &str,
        accepted: bool,
    ) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        sqlx::query(
                "UPDATE github_artifact_actions SET state=?2 WHERE operation_id=?1 AND state='unconfirmed'",
            ).bind(&operation).bind(if accepted { "accepted" } else { "rejected" }).execute(&mut *connection).await.map_err(storage)?;
        Ok(())
    }

    pub async fn latest_artifact_actions(
        &self,
        thread: &ThreadId,
    ) -> Result<std::collections::BTreeMap<String, ArtifactActionRecord>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;

        sqlx::query(
                "SELECT artifact_id,action,method,head,state FROM github_artifact_actions WHERE rowid IN
            (SELECT max(rowid) FROM github_artifact_actions WHERE thread_id=?1 GROUP BY artifact_id)",
            ).bind(thread.as_str()).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((
                    row.try_get(0)?,
                    ArtifactActionRecord {
                        action: row.try_get(1)?,
                        method: row.try_get(2)?,
                        head: row.try_get(3)?,
                        state: row.try_get(4)?,
                    },
                ))
            }))
            .map_err(storage)?
            .collect::<Result<_, _>>()
            .map_err(storage)
    }

    pub async fn list_pull_requests(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<GitHubReference>, ThreadStoreError> {
        self.list_github_references(thread_id, ReferenceKind::PullRequest)
            .await
    }

    pub async fn list_issues(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<(Repository, u64)>, ThreadStoreError> {
        Ok(self
            .list_github_references(thread_id, ReferenceKind::Issue)
            .await?
            .into_iter()
            .map(|(repository, number, _, _, _)| (repository, number))
            .collect())
    }

    /// Reads the identity that authorizes this generation of a PR artifact.
    pub async fn pull_request_artifact_id(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<Option<String>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;

        let repository = normalized(repository, number)?;
        let number = super::connection::to_sql_integer(number).map_err(storage)?;
        sqlx::query(
            "SELECT artifact_id FROM thread_pull_requests
             WHERE thread_id = ?1 AND host = ?2 AND owner = ?3 AND repository = ?4 AND number = ?5",
        )
        .bind(thread_id.as_str())
        .bind(&repository.host)
        .bind(&repository.owner)
        .bind(&repository.name)
        .bind(&number)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<Option<String>, _>(0))
        .fetch_optional(&mut *connection)
        .await
        .map(Option::flatten)
        .map_err(storage)
    }

    async fn list_github_references(
        &self,
        thread_id: &ThreadId,
        kind: ReferenceKind,
    ) -> Result<Vec<GitHubReference>, ThreadStoreError> {
        let artifact_column = match kind {
            ReferenceKind::PullRequest => {
                "is_artifact, artifact_id, artifact_source_thread, artifact_source_turn"
            }
            ReferenceKind::Issue => "0, NULL, NULL, NULL",
        };
        let mut connection = self.connection.lock().await;

        sqlx::query(sqlx::AssertSqlSafe(format!("SELECT host, owner, repository, number, {artifact_column} FROM {} WHERE thread_id = ?1 ORDER BY rowid", kind.table()))).bind(thread_id.as_str()).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((
                    Repository {
                        host: row.try_get(0)?,
                        owner: row.try_get(1)?,
                        name: row.try_get(2)?,
                    },
                    row.try_get::<i64,_>(3)?,
                    row.try_get::<bool,_>(4)?,
                    row.try_get::<Option<String>,_>(5)?,
                    row.try_get::<Option<String>,_>(6)?
                        .zip(row.try_get::<Option<String>,_>(7)?),
                ))
            }))
            .map_err(storage)?
            .map(|row| {
                let (repository, number, is_artifact, artifact_id, artifact_origin) =
                    row.map_err(storage)?;
                Ok((
                    repository,
                    u64::try_from(number).map_err(storage)?,
                    is_artifact,
                    artifact_id,
                    artifact_origin,
                ))
            })
            .collect()
    }

    /// Identity-based insertion is idempotent across windows and reconnects.
    pub async fn attach_pull_request(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<bool, ThreadStoreError> {
        self.save_pull_request(thread_id, repository, number, false, None)
            .await
    }

    /// Recording a produced PR promotes any existing reference to the same resource.
    pub async fn record_pull_request(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<bool, ThreadStoreError> {
        self.save_pull_request(thread_id, repository, number, true, None)
            .await
    }

    /// Records the first agent producer using identities from the executing turn.
    pub async fn record_agent_pull_request(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
        source_thread: &ThreadId,
        source_turn: &TurnId,
    ) -> Result<bool, ThreadStoreError> {
        self.save_pull_request(
            thread_id,
            repository,
            number,
            true,
            Some((source_thread, source_turn)),
        )
        .await
    }

    async fn save_pull_request(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
        is_artifact: bool,
        source: Option<(&ThreadId, &TurnId)>,
    ) -> Result<bool, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let repository = normalized(repository, number)?;
        let number = super::connection::to_sql_integer(number).map_err(storage)?;
        let (source_thread, source_turn) = source.unzip();
        let changed = sqlx::query(
                "INSERT INTO thread_pull_requests(thread_id, host, owner, repository, number, is_artifact, artifact_id, artifact_source_thread, artifact_source_turn)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?6 = 1 THEN lower(hex(randomblob(16))) END, ?7, ?8)
             ON CONFLICT(thread_id, host, owner, repository, number) DO UPDATE
             SET is_artifact = 1, artifact_id = excluded.artifact_id,
                 artifact_source_thread = excluded.artifact_source_thread,
                 artifact_source_turn = excluded.artifact_source_turn
             WHERE excluded.is_artifact = 1 AND thread_pull_requests.is_artifact = 0",
            ).bind(thread_id.as_str()).bind(&repository.host).bind(&repository.owner).bind(&repository.name).bind(&number).bind(&is_artifact).bind(source_thread.map(ThreadId::as_str)).bind(source_turn.map(TurnId::as_str)).execute(&mut *connection).await.map(|result| result.rows_affected()).map_err(storage)?;
        Ok(changed != 0)
    }

    pub async fn attach_issue(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<bool, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let repository = normalized(repository, number)?;
        let number = super::connection::to_sql_integer(number).map_err(storage)?;
        let changed = sqlx::query(
                "INSERT INTO thread_issues(thread_id, host, owner, repository, number) VALUES(?1, ?2, ?3, ?4, ?5) ON CONFLICT(thread_id, host, owner, repository, number) DO NOTHING",
            ).bind(thread_id.as_str()).bind(&repository.host).bind(&repository.owner).bind(&repository.name).bind(&number).execute(&mut *connection).await.map(|result| result.rows_affected()).map_err(storage)?;
        Ok(changed != 0)
    }

    pub async fn detach_pull_request(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<bool, ThreadStoreError> {
        self.detach_github_reference(thread_id, repository, number, ReferenceKind::PullRequest)
            .await
    }

    pub async fn detach_issue(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
    ) -> Result<bool, ThreadStoreError> {
        self.detach_github_reference(thread_id, repository, number, ReferenceKind::Issue)
            .await
    }

    async fn detach_github_reference(
        &self,
        thread_id: &ThreadId,
        repository: &Repository,
        number: u64,
        kind: ReferenceKind,
    ) -> Result<bool, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let repository = normalized(repository, number)?;
        let number = super::connection::to_sql_integer(number).map_err(storage)?;
        let changed = sqlx::query(sqlx::AssertSqlSafe(format!("DELETE FROM {} WHERE thread_id = ?1 AND host = ?2 AND owner = ?3 AND repository = ?4 AND number = ?5", kind.table()))).bind(thread_id.as_str()).bind(&repository.host).bind(&repository.owner).bind(&repository.name).bind(&number).execute(&mut *connection).await.map(|result| result.rows_affected()).map_err(storage)?;
        Ok(changed != 0)
    }
}

fn normalized(repository: &Repository, number: u64) -> Result<Repository, ThreadStoreError> {
    if number == 0 || number > 9_007_199_254_740_991 {
        return Err(ThreadStoreError::InvalidBatch(
            "invalid GitHub reference number".into(),
        ));
    }
    Repository::new(
        repository.host.to_lowercase(),
        repository.owner.to_lowercase(),
        repository.name.to_lowercase(),
    )
    .map_err(storage)
}

fn storage(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(error.to_string())
}

/// Runs inside the same immediate transaction as Turn acceptance. DELETE and append
/// therefore have one durable order across independent connections and processes.
pub(super) async fn validate_admission(
    transaction: &mut sqlx::SqliteConnection,
    batch: &ash_thread_store::ThreadEventBatch,
    precondition: &ash_thread_store::ThreadEventPrecondition,
) -> Result<(), ThreadStoreError> {
    match precondition {
        ash_thread_store::ThreadEventPrecondition::PullRequestArtifact {
            source_thread_id,
            artifact_id,
        } => {
            let current: bool = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(
                    SELECT 1 FROM thread_pull_requests AS pr
                    JOIN thread_catalog AS source ON source.thread_id = pr.thread_id
                    WHERE pr.thread_id = ?1 AND pr.artifact_id = ?2 AND pr.is_artifact = 1
                    AND source.session_id = ?3
                )",
            )
            .bind(source_thread_id.as_str())
            .bind(artifact_id)
            .bind(batch.catalog.session_id.as_str())
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage)?;
            if !current {
                return Err(ThreadStoreError::AuthorizationRevoked);
            }
        }
    }
    Ok(())
}
