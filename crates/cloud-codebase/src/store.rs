use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use sqlx::SqliteConnection;

use crate::CloudCodebaseDestination;
use crate::CloudCodebaseError;
use crate::CloudCodebaseGrant;
use crate::CloudCodebaseGrantId;
use crate::CloudCodebaseId;
use crate::CloudCodebaseSelection;
use crate::CloudCodebaseState;
use crate::CloudCodebaseStorage;

const BASELINE_VERSION: u32 = 3;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DurableCloudState {
    pub phase: CloudCodebaseState,
    pub grant: Option<CloudCodebaseGrant>,
    pub synced_local_generation: Option<u64>,
    pub remote_generation: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
enum LegacyCloudCodebaseMode {
    Projection,
    Managed,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
struct LegacyCloudCodebaseGrant {
    id: CloudCodebaseGrantId,
    root_id: String,
    mode: LegacyCloudCodebaseMode,
    destination: CloudCodebaseDestination,
    selection: CloudCodebaseSelection,
    max_egress_bytes: std::num::NonZeroU64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
struct LegacyDurableCloudState {
    phase: CloudCodebaseState,
    grant: Option<LegacyCloudCodebaseGrant>,
    synced_local_generation: Option<u64>,
    remote_generation: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
struct LegacyGrantWithoutCloudId {
    id: CloudCodebaseGrantId,
    root_id: String,
    destination: CloudCodebaseDestination,
    selection: CloudCodebaseSelection,
    max_egress_bytes: std::num::NonZeroU64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
struct LegacyStateWithoutCloudId {
    phase: CloudCodebaseState,
    grant: Option<LegacyGrantWithoutCloudId>,
    synced_local_generation: Option<u64>,
    remote_generation: Option<String>,
}

impl Default for DurableCloudState {
    fn default() -> Self {
        Self {
            phase: CloudCodebaseState::LocalOnly,
            grant: None,
            synced_local_generation: None,
            remote_generation: None,
        }
    }
}

pub(crate) struct CloudStateStore {
    connection: Database,
}
impl CloudStateStore {
    pub async fn open(
        storage: &CloudCodebaseStorage,
        root_id: &str,
    ) -> Result<Self, CloudCodebaseError> {
        {
            let connection = match storage {
                CloudCodebaseStorage::Memory => Database::memory(SqliteDurability::Durable).await,
                CloudCodebaseStorage::Persistent(path) => {
                    Database::open(path, SqliteDurability::Durable).await
                }
            }
            .map_err(CloudCodebaseError::DatabaseRuntime)?;
            initialize(&mut *connection.lock().await, root_id).await?;
            Ok(Self { connection })
        }
    }
    pub async fn load(&self) -> Result<DurableCloudState, CloudCodebaseError> {
        let state = { metadata(&mut *self.connection.lock().await, "state").await }?
            .ok_or(CloudCodebaseError::IncompatibleStorage)?;
        Ok(serde_json::from_str(&state)?)
    }
    pub async fn save(&self, state: &DurableCloudState) -> Result<(), CloudCodebaseError> {
        let json = serde_json::to_string(state)?;
        { set_metadata(&mut *self.connection.lock().await, "state", &json).await }?;
        Ok(())
    }
}
async fn initialize(
    connection: &mut SqliteConnection,
    root_id: &str,
) -> Result<(), CloudCodebaseError> {
    let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::raw_sql(include_str!("../migrations/0003_metadata.sql"))
        .execute(&mut *transaction)
        .await?;
    match metadata(&mut transaction, "root_id").await? {
        Some(stored) if stored != root_id => return Err(CloudCodebaseError::StorageRootMismatch),
        Some(_) => {}
        None => set_metadata(&mut transaction, "root_id", root_id).await?,
    }
    let latest = BASELINE_VERSION;
    let version = metadata(&mut transaction, "schema_version")
        .await?
        .map(|stored| {
            stored
                .parse::<u32>()
                .ok()
                .filter(|version| (1..=latest).contains(version) && version.to_string() == stored)
                .ok_or(CloudCodebaseError::IncompatibleStorage)
        })
        .transpose()?;
    if version != Some(latest) {
        adopt_v3(&mut transaction, version).await?;
        set_metadata(&mut transaction, "schema_version", &latest.to_string()).await?;
    }
    if metadata(&mut transaction, "state").await?.is_none() {
        set_metadata(
            &mut transaction,
            "state",
            &serde_json::to_string(&DurableCloudState::default())?,
        )
        .await?;
    }
    transaction.commit().await?;
    Ok(())
}

async fn adopt_v3(
    transaction: &mut SqliteConnection,
    version: Option<u32>,
) -> Result<(), CloudCodebaseError> {
    let Some(version) = version else {
        return Ok(());
    };
    let state = metadata(transaction, "state")
        .await?
        .ok_or(CloudCodebaseError::IncompatibleStorage)?;
    let current = if version == 1 {
        let legacy = serde_json::from_str::<LegacyDurableCloudState>(&state)?;
        let managed_grant = legacy
            .grant
            .as_ref()
            .is_some_and(|grant| grant.mode == LegacyCloudCodebaseMode::Managed);
        DurableCloudState {
            phase: if managed_grant {
                CloudCodebaseState::Revoking
            } else {
                legacy.phase
            },
            grant: legacy
                .grant
                .map(|grant| -> Result<_, CloudCodebaseError> {
                    let codebase_id = CloudCodebaseId::new(grant.destination.collection.clone())?;
                    Ok(CloudCodebaseGrant {
                        id: grant.id,
                        codebase_id,
                        root_id: grant.root_id,
                        destination: grant.destination,
                        selection: grant.selection,
                        max_egress_bytes: grant.max_egress_bytes,
                    })
                })
                .transpose()?,
            synced_local_generation: legacy.synced_local_generation,
            remote_generation: legacy.remote_generation,
        }
    } else {
        let legacy = serde_json::from_str::<LegacyStateWithoutCloudId>(&state)?;
        DurableCloudState {
            phase: legacy.phase,
            grant: legacy
                .grant
                .map(|grant| -> Result<_, CloudCodebaseError> {
                    let codebase_id = CloudCodebaseId::new(grant.destination.collection.clone())?;
                    Ok(CloudCodebaseGrant {
                        id: grant.id,
                        codebase_id,
                        root_id: grant.root_id,
                        destination: grant.destination,
                        selection: grant.selection,
                        max_egress_bytes: grant.max_egress_bytes,
                    })
                })
                .transpose()?,
            synced_local_generation: legacy.synced_local_generation,
            remote_generation: legacy.remote_generation,
        }
    };
    set_metadata(transaction, "state", &serde_json::to_string(&current)?).await?;
    Ok(())
}

async fn metadata(
    connection: &mut SqliteConnection,
    key: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT value FROM cloud_codebase_metadata WHERE key = ?1")
        .bind(key)
        .fetch_optional(connection)
        .await
}
async fn set_metadata(
    connection: &mut SqliteConnection,
    key: &str,
    value: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO cloud_codebase_metadata(key, value) VALUES (?1, ?2)
 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(connection)
    .await?;
    Ok(())
}
