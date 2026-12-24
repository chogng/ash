use crate::Error;
use crate::Result;
use crate::TaskPackage;
use crate::TaskReceipt;
use ash_remote::RemoteDirPath;
use ash_remote::SshHost;
use ash_remote::SshTarget;
use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use protocol::ContentDigest;
use protocol::ThreadId;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use std::path::Path;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "task-delivery",
    &[ash_sqlite::Migration::sql(
        1,
        include_str!("../migrations/0001_task_packages.sql"),
    )],
);

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct OutgoingTask {
    pub host: String,
    pub root: String,
    /// Original arguments are retained so retries cannot send a new code snapshot.
    pub request: String,
    pub package: TaskPackage,
}

pub struct Store(Database);
impl Store {
    /// Bounded source links remain discoverable after a lost response or interrupted Turn. Read
    /// only metadata here: loading every saved object pack would make task listing unbounded.
    pub async fn outgoing_links(&self, owner: &ThreadId) -> Result<serde_json::Value> {
        let rows = sqlx::query_as::<_, (String, String, String, String)>(
            "SELECT id, json_extract(package,'$.host'),  json_extract(package,'$.root'),
             json_extract(package,'$.package.title')  FROM task_delivery_packages WHERE
             direction='out' AND owner=?1 ORDER BY rowid DESC LIMIT 50",
        )
        .bind(owner.as_str())
        .fetch_all(&mut *self.0.lock().await)
        .await
        .map_err(storage)?;
        let tasks = rows
            .into_iter()
            .map(|(id, host, root, title)| {
                serde_json::json!({
 "delivery_id":id,"host":host,"root":root,"title":title})
            })
            .collect::<Vec<_>>();
        Ok(serde_json::json!({"tasks": tasks, "limit":50}))
    }
    pub async fn open(path: &Path) -> Result<Self> {
        let db = Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(Error::Storage)?;
        db.migrate(&MIGRATOR).await.map_err(Error::Storage)?;
        Ok(Self(db))
    }
    pub async fn outgoing(&self, owner: &ThreadId, id: &ContentDigest) -> Result<OutgoingTask> {
        let json=sqlx::query_scalar::<_,String>(
 "SELECT package FROM task_delivery_packages WHERE direction='out' AND id=?1 AND owner=?2")
 .bind(id.as_str()).bind(owner.as_str()).fetch_optional(&mut *self.0.lock().await).await.map_err(storage)?.ok_or(Error::NotFound)?;
        Ok(serde_json::from_str(&json)?)
    }

    /// Progress queries need only the saved route. Do not retain a potentially large code pack
    /// for the duration of each SSH query or let concurrent reads multiply its memory cost.
    pub(crate) async fn outgoing_target(
        &self,
        owner: &ThreadId,
        id: &ContentDigest,
    ) -> Result<SshTarget> {
        let (host, root) = sqlx::query_as::<_, (String, String)>(
            "SELECT json_extract(package,'$.host'), json_extract(package,'$.root')  FROM
             task_delivery_packages WHERE direction='out' AND id=?1 AND owner=?2",
        )
        .bind(id.as_str())
        .bind(owner.as_str())
        .fetch_optional(&mut *self.0.lock().await)
        .await
        .map_err(storage)?
        .ok_or(Error::NotFound)?;
        Ok(SshTarget::new(
            SshHost::parse(&host).map_err(storage)?,
            RemoteDirPath::parse(&root).map_err(storage)?,
        ))
    }

    pub async fn save_outgoing(&self, task: &OutgoingTask) -> Result<OutgoingTask> {
        task.package.validate()?;
        self.reserve(
            "out",
            &task.package.delivery_id,
            task.package.source.thread_id.as_str(),
            &serde_json::to_string(task)?,
        )
        .await?;
        self.outgoing(&task.package.source.thread_id, &task.package.delivery_id)
            .await
    }

    /// Reserve before any filesystem or history mutation. Replaying an identical package can
    /// finish a receive interrupted between worktree provisioning, Thread creation and enqueue.
    pub async fn reserve_incoming(&self, package: &TaskPackage) -> Result<()> {
        package.validate()?;
        self.reserve(
            "in",
            &package.delivery_id,
            package.source.profile_id.as_str(),
            &serde_json::to_string(package)?,
        )
        .await
    }

    async fn reserve(
        &self,
        direction: &str,
        id: &ContentDigest,
        owner: &str,
        json: &str,
    ) -> Result<()> {
        let mut db = self.0.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await.map_err(storage)?;
        sqlx::query(
            "INSERT OR IGNORE INTO task_delivery_packages(direction,id,owner,package)
             VALUES(?1,?2,?3,?4)",
        )
        .bind(direction)
        .bind(id.as_str())
        .bind(owner)
        .bind(json)
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
        let saved = sqlx::query_scalar::<_, String>(
            "SELECT package FROM task_delivery_packages  WHERE direction=?1 AND id=?2",
        )
        .bind(direction)
        .bind(id.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(storage)?;
        if saved != json {
            return Err(Error::Conflict);
        }
        tx.commit().await.map_err(storage)
    }

    pub async fn accept(&self, receipt: &TaskReceipt) -> Result<()> {
        let mut db = self.0.lock().await;
        let json = serde_json::to_string(receipt)?;
        let updated = sqlx::query(
            "UPDATE task_delivery_packages SET receipt=?1             WHERE direction='in'
             AND id=?2 AND (receipt IS NULL OR receipt=?1)",
        )
        .bind(json)
        .bind(receipt.delivery_id.as_str())
        .execute(&mut *db)
        .await
        .map_err(storage)?;
        if updated.rows_affected() != 1 {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    pub async fn receipt(&self, id: &ContentDigest) -> Result<Option<TaskReceipt>> {
        let json = sqlx::query_scalar::<_, Option<String>>(
            "SELECT receipt FROM task_delivery_packages WHERE direction='in' AND id=?1",
        )
        .bind(id.as_str())
        .fetch_optional(&mut *self.0.lock().await)
        .await
        .map_err(storage)?
        .flatten();
        json.map(|json| serde_json::from_str(&json))
            .transpose()
            .map_err(Into::into)
    }
}
fn storage(error: impl std::fmt::Display) -> Error {
    Error::Storage(error.to_string())
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
