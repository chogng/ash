use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use assets::AssetError;
use assets::AssetStore;
use assets::AssetVersion;
use assets::Catalog;
use assets::CatalogEntry;
use assets::Collection;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "assets",
    &[
        Migration::sql(1, include_str!("../migrations/assets/0001_assets.sql")),
        Migration::sql(
            2,
            include_str!("../migrations/assets/0002_collections_and_favorites.sql"),
        ),
    ],
);

/// Profile-local asset catalog and content. One transaction publishes both the immutable version
/// and its original bytes, so recovery never exposes a version whose content was not committed.
pub struct SqliteAssetStore {
    connection: ash_sqlite::Database,
}

impl SqliteAssetStore {
    pub async fn open(path: &Path) -> Result<Self, AssetError> {
        let db = ash_sqlite::Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(AssetError::Storage)?;
        let mut connection = db.lock().await;
        MIGRATOR
            .run_async(&mut connection)
            .await
            .map_err(AssetError::Storage)?;
        drop(connection);
        Ok(Self { connection: db })
    }
}

#[async_trait::async_trait]
impl AssetStore for SqliteAssetStore {
    async fn catalog(&self) -> Result<Catalog, AssetError> {
        let mut connection = self.connection.lock().await;
        // One read transaction keeps versions and membership in the same catalog snapshot.
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let entries = {
            let rows = sqlx::query(
                    "SELECT v.version_id, v.added_at, a.favorite FROM asset_versions v JOIN assets a ON a.asset_id = v.asset_id WHERE v.rowid = (SELECT max(latest.rowid) FROM asset_versions latest WHERE latest.asset_id = v.asset_id) ORDER BY v.rowid DESC",
                ).fetch_all(&mut *transaction).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                    Ok((
                        row.try_get::<String,_>(0)?,
                        row.try_get::<i64,_>(1)?,
                        row.try_get::<bool,_>(2)?,
                    ))
                }))
                .map_err(storage_error)?;
            let mut entries = Vec::new();
            for row in rows {
                let (id, added_at, favorite) = row.map_err(storage_error)?;
                let version = find_version(&mut transaction, &id)
                    .await?
                    .ok_or(AssetError::NotFound)?;

                let collection_ids = sqlx::query(
                        "SELECT collection_id FROM asset_collection_entries WHERE asset_id = ?1 ORDER BY collection_id",
                    ).bind(&version.asset_id).fetch_all(&mut *transaction).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow|  row.try_get(0)))
                    .map_err(storage_error)?
                    .collect::<Result<Vec<String>, _>>()
                    .map_err(storage_error)?;
                entries.push(CatalogEntry {
                    version,
                    added_at,
                    favorite,
                    collection_ids,
                });
            }
            entries
        };
        let collections = {
            sqlx::query("SELECT id, name FROM asset_collections ORDER BY name COLLATE NOCASE, id")
                .fetch_all(&mut *transaction)
                .await
                .map(|rows| {
                    rows.into_iter()
                        .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                            Ok(Collection {
                                id: row.try_get(0)?,
                                name: row.try_get(1)?,
                            })
                        })
                })
                .map_err(storage_error)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(storage_error)?
        };
        transaction.commit().await.map_err(storage_error)?;
        Ok(Catalog {
            entries,
            collections,
        })
    }

    async fn update_entry(
        &self,
        asset_id: &str,
        favorite: bool,
        collection_ids: &[String],
    ) -> Result<(), AssetError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        if sqlx::query("UPDATE assets SET favorite = ?1 WHERE asset_id = ?2")
            .bind(&favorite)
            .bind(&asset_id)
            .execute(&mut *transaction)
            .await
            .map(|result| result.rows_affected())
            .map_err(storage_error)?
            == 0
        {
            return Err(AssetError::NotFound);
        }
        sqlx::query("DELETE FROM asset_collection_entries WHERE asset_id = ?1")
            .bind(&asset_id)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        for id in collection_ids {
            let exists: bool =
                sqlx::query("SELECT EXISTS(SELECT 1 FROM asset_collections WHERE id = ?1)")
                    .bind(&id)
                    .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
                    .fetch_one(&mut *transaction)
                    .await
                    .map_err(storage_error)?;
            if !exists {
                return Err(AssetError::NotFound);
            }
            sqlx::query(
                "INSERT INTO asset_collection_entries VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            )
            .bind(&asset_id)
            .bind(&id)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        }
        transaction.commit().await.map_err(storage_error)
    }

    async fn create_collection(&self, collection: &Collection) -> Result<(), AssetError> {
        let mut connection = self.connection.lock().await;
        let existing: Option<String> =
            sqlx::query("SELECT name FROM asset_collections WHERE id = ?1")
                .bind(&collection.id)
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
                .fetch_optional(&mut *connection)
                .await
                .map_err(storage_error)?;
        if let Some(name) = existing {
            return if name == collection.name {
                Ok(())
            } else {
                Err(AssetError::Conflict)
            };
        }
        sqlx::query("INSERT INTO asset_collections VALUES (?1, ?2)")
            .bind(&collection.id)
            .bind(&collection.name)
            .execute(&mut *connection)
            .await
            .map_err(storage_error)?;
        Ok(())
    }

    async fn delete_collection(&self, id: &str) -> Result<(), AssetError> {
        let mut connection = self.connection.lock().await;
        if sqlx::query("DELETE FROM asset_collections WHERE id = ?1")
            .bind(&id)
            .execute(&mut *connection)
            .await
            .map(|result| result.rows_affected())
            .map_err(storage_error)?
            == 0
        {
            return Err(AssetError::NotFound);
        }
        Ok(())
    }

    async fn publish(&self, version: &AssetVersion, bytes: &[u8]) -> Result<(), AssetError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let existing = find_version(&mut transaction, &version.version_id).await?;
        if let Some(existing) = existing {
            if existing != *version {
                return Err(AssetError::Conflict);
            }
            return Ok(());
        }
        sqlx::query(
                "INSERT INTO asset_contents (sha256, bytes) VALUES (?1, ?2) ON CONFLICT(sha256) DO NOTHING",
            ).bind(&version.sha256).bind(&bytes).execute(&mut *transaction).await.map_err(storage_error)?;
        sqlx::query("INSERT INTO assets (asset_id) VALUES (?1) ON CONFLICT(asset_id) DO NOTHING")
            .bind(&version.asset_id)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        sqlx::query(
                "INSERT INTO asset_versions (version_id, asset_id, name, source, sha256, media_type, size, width, height, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CAST(strftime('%s', 'now') AS INTEGER) * 1000)",
            ).bind(&version.version_id).bind(&version.asset_id).bind(&version.name).bind(&version.source).bind(&version.sha256).bind(version.media_type.as_str()).bind(u32::try_from(version.size).map_err(storage_error)?).bind(&version.width).bind(&version.height).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(())
    }

    async fn get(&self, asset_id: &str, version_id: &str) -> Result<AssetVersion, AssetError> {
        let mut connection = self.connection.lock().await;
        find_version(&mut connection, version_id)
            .await?
            .filter(|version| version.asset_id == asset_id)
            .ok_or(AssetError::NotFound)
    }

    async fn read(
        &self,
        asset_id: &str,
        version_id: &str,
        offset: usize,
        length: usize,
    ) -> Result<Vec<u8>, AssetError> {
        let mut connection = self.connection.lock().await;
        let version = find_version(&mut connection, version_id)
            .await?
            .filter(|version| version.asset_id == asset_id)
            .ok_or(AssetError::NotFound)?;
        if offset > version.size {
            return Err(AssetError::Invalid);
        }
        sqlx::query("SELECT substr(bytes, ?1, ?2) FROM asset_contents WHERE sha256 = ?3")
            .bind(u32::try_from(offset + 1).map_err(storage_error)?)
            .bind(u32::try_from(length).map_err(storage_error)?)
            .bind(&version.sha256)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_one(&mut *connection)
            .await
            .map_err(storage_error)
    }
}

async fn find_version(
    connection: &mut sqlx::SqliteConnection,
    version_id: &str,
) -> Result<Option<AssetVersion>, AssetError> {
    sqlx::query(
        "SELECT asset_id, version_id, name, source, sha256, media_type, size, width, height FROM asset_versions WHERE version_id = ?1",
    ).bind(&version_id).try_map(|row:sqlx::sqlite::SqliteRow| Ok(AssetVersion {
        asset_id: row.try_get(0)?, version_id: row.try_get(1)?, name: row.try_get(2)?, source: row.try_get(3)?, sha256: row.try_get(4)?, media_type: assets::ImageType::from_mime(&row.try_get::<String,_>(5)?).ok_or_else(|| sqlx::Error::Decode("invalid media type".into()))?, size: row.try_get::<u32,_>(6)? as usize, width: row.try_get(7)?, height: row.try_get(8)?,
    })).fetch_optional(&mut *connection).await.map_err(storage_error)
}

fn storage_error(error: impl std::fmt::Display) -> AssetError {
    AssetError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "assets_tests.rs"]
mod tests;
