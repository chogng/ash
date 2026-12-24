use crate::ConfigError;
use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;

const BASELINE_VERSION: u32 = 2;
const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/0002_config_metadata.sql"),
    include_str!("../migrations/0003_pending_command.sql"),
];

struct LegacyDocument {
    schema_version: u32,
    revision: i64,
    generation: i64,
    json: String,
}

pub(crate) async fn initialize(
    connection: &mut SqliteConnection,
    document_schema_version: u32,
    prepare_document: impl FnOnce(Option<&str>) -> Result<String, ConfigError>,
) -> Result<(), ConfigError> {
    let mut transaction = connection
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(sql_error)?;
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS ash_schema_migrations (
                 component TEXT PRIMARY KEY,
                 version INTEGER NOT NULL
             );",
    )
    .execute(&mut *transaction)
    .await
    .map_err(sql_error)?;
    let stored_version: Option<u32> =
        sqlx::query_scalar("SELECT version FROM ash_schema_migrations WHERE component = 'config'")
            .fetch_optional(&mut *transaction)
            .await
            .map_err(sql_error)?;
    let latest = BASELINE_VERSION + MIGRATIONS.len() as u32 - 1;
    if let Some(version) = stored_version
        && !(1..=latest).contains(&version)
    {
        return Err(ConfigError(format!(
            "unsupported config SQLite schema version {version}"
        )));
    }
    let legacy = if stored_version == Some(1) {
        Some(read_legacy(&mut transaction, document_schema_version).await?)
    } else {
        None
    };
    let stored_document_version =
        if stored_version.is_some_and(|version| version >= BASELINE_VERSION) {
            let version = sqlx::query_scalar::<_, u32>(
                "SELECT document_schema_version FROM config_metadata WHERE authority_id = 1",
            )
            .fetch_one(&mut *transaction)
            .await
            .map_err(sql_error)?;
            validate_document_schema_version(version, document_schema_version)?;
            Some(version)
        } else {
            None
        };

    // Publish the TOML before deleting its legacy SQLite source. Other openers wait
    // here, and a failed file write leaves the old database available for retry.
    let digest = prepare_document(legacy.as_ref().map(|legacy| legacy.json.as_str()))?;
    for (version, sql) in (BASELINE_VERSION..)
        .zip(MIGRATIONS)
        .filter(|(version, _)| stored_version.is_none_or(|stored| *version > stored))
    {
        sqlx::raw_sql(*sql)
            .execute(&mut *transaction)
            .await
            .map_err(sql_error)?;
        if version == BASELINE_VERSION {
            install_metadata(
                &mut transaction,
                document_schema_version,
                &digest,
                legacy.as_ref(),
            )
            .await?;
        }
        sqlx::query(
            "INSERT INTO ash_schema_migrations (component, version) VALUES ('config', ?1)
                 ON CONFLICT(component) DO UPDATE SET version = excluded.version",
        )
        .bind(version)
        .execute(&mut *transaction)
        .await
        .map_err(sql_error)?;
    }
    if let Some(stored_version) = stored_document_version {
        upgrade_document_schema(
            &mut transaction,
            stored_version,
            document_schema_version,
            &digest,
        )
        .await?;
    }
    transaction.commit().await.map_err(sql_error)
}

async fn install_metadata(
    transaction: &mut SqliteConnection,
    document_schema_version: u32,
    digest: &str,
    legacy: Option<&LegacyDocument>,
) -> Result<(), ConfigError> {
    let (revision, generation) =
        legacy.map_or((0, 0), |legacy| (legacy.revision, legacy.generation));
    sqlx::query(
        "INSERT INTO config_metadata
             (authority_id, document_schema_version, revision, generation, content_digest)
             VALUES (1, ?1, ?2, ?3, ?4)",
    )
    .bind(document_schema_version)
    .bind(revision)
    .bind(generation)
    .bind(digest)
    .execute(&mut *transaction)
    .await
    .map_err(sql_error)?;
    if let Some(legacy) = legacy {
        if legacy.schema_version < 11 {
            migrate_directory_grant_receipts(transaction).await?;
        }
        sqlx::raw_sql(include_str!(
            "../migrations/legacy/remove_config_authority.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map_err(sql_error)?;
    }
    Ok(())
}

async fn upgrade_document_schema(
    connection: &mut SqliteConnection,
    stored_version: u32,
    document_schema_version: u32,
    initial_digest: &str,
) -> Result<(), ConfigError> {
    if stored_version == document_schema_version {
        return Ok(());
    }
    if stored_version < 11 {
        migrate_directory_grant_receipts(connection).await?;
    }
    sqlx::query(
        "UPDATE config_metadata
             SET document_schema_version = ?1, content_digest = ?2
             WHERE authority_id = 1",
    )
    .bind(document_schema_version)
    .bind(initial_digest)
    .execute(&mut *connection)
    .await
    .map_err(sql_error)?;
    Ok(())
}

async fn read_legacy(
    transaction: &mut SqliteConnection,
    document_schema_version: u32,
) -> Result<LegacyDocument, ConfigError> {
    let legacy = sqlx::query(
        "SELECT schema_version, revision, generation, document_json
             FROM config_authority WHERE authority_id = 1",
    )
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok(LegacyDocument {
            schema_version: row.try_get(0)?,
            revision: row.try_get(1)?,
            generation: row.try_get(2)?,
            json: row.try_get(3)?,
        })
    })
    .fetch_one(&mut *transaction)
    .await
    .map_err(sql_error)?;
    validate_document_schema_version(legacy.schema_version, document_schema_version)?;
    Ok(legacy)
}

fn validate_document_schema_version(version: u32, current: u32) -> Result<(), ConfigError> {
    if !(crate::store::OLDEST_SUPPORTED_CONFIG_DOCUMENT_SCHEMA_VERSION..=current).contains(&version)
    {
        return Err(ConfigError(format!(
            "unsupported config document schema version {version}"
        )));
    }
    Ok(())
}

// Receipts keep their exact command identity and revisions while using current tags.
async fn migrate_directory_grant_receipts(
    connection: &mut SqliteConnection,
) -> Result<(), ConfigError> {
    sqlx::raw_sql(include_str!(
        "../migrations/legacy/directory_grant_receipts.sql"
    ))
    .execute(&mut *connection)
    .await
    .map(|_| ())
    .map_err(sql_error)
}

fn sql_error(error: impl std::fmt::Display) -> ConfigError {
    ConfigError(format!("config SQLite schema error: {error}"))
}
