use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use guardian_environment::EnvironmentEntry;
use guardian_environment::EnvironmentError;
use guardian_environment::EnvironmentProfile;
use guardian_environment::EnvironmentStore;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "approval_environment",
    &[Migration::sql(
        1,
        include_str!("../../migrations/approval_environment/0001_approval_environment.sql"),
    )],
);

pub struct SqliteEnvironmentStore {
    connection: ash_sqlite::Database,
}

impl SqliteEnvironmentStore {
    pub async fn open(path: &Path) -> Result<Self, EnvironmentError> {
        let db = ash_sqlite::Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(EnvironmentError::Storage)?;
        let mut connection = db.lock().await;
        MIGRATOR
            .run_async(&mut connection)
            .await
            .map_err(EnvironmentError::Storage)?;
        drop(connection);
        Ok(Self { connection: db })
    }
}

#[async_trait::async_trait]
impl EnvironmentStore for SqliteEnvironmentStore {
    async fn read(&self, project: &str) -> Result<EnvironmentProfile, EnvironmentError> {
        let mut connection = self.connection.lock().await;
        load(&mut connection, project).await
    }

    async fn refresh(
        &self,
        project: &str,
        expected_revision: u64,
        observations: &[EnvironmentEntry],
    ) -> Result<EnvironmentProfile, EnvironmentError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let mut profile = load(&mut transaction, project).await?;
        if profile.revision != expected_revision {
            return Err(EnvironmentError::Conflict);
        }
        if profile.revision == 0 || profile.observations == observations {
            return Ok(profile);
        }
        profile.observations = observations.to_vec();
        profile.revision = profile
            .revision
            .checked_add(1)
            .ok_or_else(|| EnvironmentError::Storage("revision exhausted".into()))?;
        let json = serde_json::to_string(&profile)
            .map_err(|error| EnvironmentError::Storage(error.to_string()))?;
        sqlx::query("UPDATE approval_environments SET revision=?2,profile=?3 WHERE project=?1")
            .bind(&project)
            .bind(
                i64::try_from(profile.revision)
                    .map_err(|error| EnvironmentError::Storage(error.to_string()))?,
            )
            .bind(&json)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(profile)
    }

    async fn save(
        &self,
        project: &str,
        command_id: &str,
        request_digest: &str,
        expected_revision: u64,
        profile: &EnvironmentProfile,
    ) -> Result<EnvironmentProfile, EnvironmentError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        if let Some(receipt) =
            receipt(&mut transaction, project, command_id, request_digest).await?
        {
            return Ok(receipt);
        }
        if load(&mut transaction, project).await?.revision != expected_revision {
            return Err(EnvironmentError::Conflict);
        }
        let mut saved = profile.clone();
        saved.revision = expected_revision
            .checked_add(1)
            .ok_or_else(|| EnvironmentError::Storage("revision exhausted".into()))?;
        let response = serde_json::to_string(&saved)
            .map_err(|error| EnvironmentError::Storage(error.to_string()))?;
        sqlx::query(
                "INSERT INTO approval_environments(project,revision,profile) VALUES(?1,?2,?3) ON CONFLICT(project) DO UPDATE SET revision=excluded.revision,profile=excluded.profile",
            ).bind(&project).bind(i64::try_from(saved.revision).map_err(|error| EnvironmentError::Storage(error.to_string()))?).bind(&response).execute(&mut *transaction).await.map_err(storage_error)?;
        sqlx::query(
                "INSERT INTO approval_environment_commands(project,command_id,request,response) VALUES(?1,?2,?3,?4)",
            ).bind(&project).bind(&command_id).bind(&request_digest).bind(&response).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(saved)
    }

    async fn receipt(
        &self,
        project: &str,
        command_id: &str,
        request_digest: &str,
    ) -> Result<Option<EnvironmentProfile>, EnvironmentError> {
        let mut connection = self.connection.lock().await;
        receipt(&mut connection, project, command_id, request_digest).await
    }
}

async fn receipt(
    connection: &mut sqlx::SqliteConnection,
    project: &str,
    command_id: &str,
    request_digest: &str,
) -> Result<Option<EnvironmentProfile>, EnvironmentError> {
    let receipt: Option<(String, String)> = sqlx::query(
        "SELECT request,response FROM approval_environment_commands WHERE project=?1 AND command_id=?2",
    ).bind(&project).bind(&command_id).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?))).fetch_optional(&mut *connection).await.map_err(storage_error)?;
    receipt
        .map(|(original, response)| {
            if original != request_digest {
                return Err(EnvironmentError::Conflict);
            }
            serde_json::from_str(&response)
                .map_err(|error| EnvironmentError::Storage(error.to_string()))
        })
        .transpose()
}

async fn load(
    connection: &mut sqlx::SqliteConnection,
    project: &str,
) -> Result<EnvironmentProfile, EnvironmentError> {
    let json: Option<String> =
        sqlx::query("SELECT profile FROM approval_environments WHERE project=?1")
            .bind(&project)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(storage_error)?;
    json.map(|json| {
        serde_json::from_str(&json).map_err(|error| EnvironmentError::Storage(error.to_string()))
    })
    .transpose()
    .map(Option::unwrap_or_default)
}

fn storage_error(error: sqlx::Error) -> EnvironmentError {
    EnvironmentError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "approval_environment_tests.rs"]
mod tests;
