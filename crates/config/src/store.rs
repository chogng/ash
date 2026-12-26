use crate::{
    ConfigCommandDisposition, ConfigCommandError, ConfigCommandRequest, ConfigCommandResult,
    ConfigGeneration, ConfigRevision, ResolvedConfigSnapshot, UserConfigCommand,
    UserConfigDocument,
};
use serde::{Deserialize, Serialize};
use sqlx::Connection;
use sqlx::SqliteConnection;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc;
use std::sync::mpsc::Sender;
use std::thread::JoinHandle;
use tokio::sync::watch;

const CONFIG_DOCUMENT_SCHEMA_VERSION: u32 = crate::CONFIG_FILE_SCHEMA_VERSION as u32;
pub(crate) const OLDEST_SUPPORTED_CONFIG_DOCUMENT_SCHEMA_VERSION: u32 = 7;
const CONFIG_AUTHORITY_ID: i64 = 1;

/// Failure while loading, validating, or persisting the user configuration authority.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigError(pub String);

impl std::fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

pub(crate) type ChangeSubscribers = ash_async_utils::ChangeSubscribers<ConfigChange>;

/// TOML-backed user configuration with SQLite transaction metadata and exact command receipts.
///
/// General settings and Hooks each have one editable source. SQLite serializes API
/// writers and owns the shared revision, generation, and retry receipts.
pub struct ConfigStore {
    database_path: PathBuf,
    config_path: PathBuf,
    connection: ash_sqlite::Database,
    snapshot_cache: crate::store_file::SnapshotCache,
    subscribers: Arc<ChangeSubscribers>,
    committed: Arc<watch::Sender<ResolvedConfigSnapshot>>,
    monitor_shutdown: Option<Sender<()>>,
    monitor_thread: Option<JoinHandle<()>>,
}

struct ConfigAuthority {
    schema_version: u32,
    revision: ConfigRevision,
    generation: ConfigGeneration,
    content_digest: String,
    document: UserConfigDocument,
}

struct ObservedAuthority {
    authority: ConfigAuthority,
    content_changed: bool,
    digest_upgrade_required: bool,
    rewrite_required: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigCommandReceipt {
    expected_revision: ConfigRevision,
    command: UserConfigCommand,
    result_revision: ConfigRevision,
    result_generation: ConfigGeneration,
}

/// One observed user-configuration change published after its metadata transaction completes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ConfigChange {
    pub revision: ConfigRevision,
    pub generation: ConfigGeneration,
}

// Keep the borrow local to the retry loop. Each pending command must commit independently.
macro_rules! begin_write {
    ($connection:expr,$path:expr) => {{
        let mut discard_stage = false;
        loop {
            let mut transaction = $connection
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map_err(sql_error)?;
            match finish_pending(&mut transaction, $path).await? {
                PendingCommand::Absent => {
                    if discard_stage {
                        // The cancellation is durable. Remove the stale staging file only
                        // while no other writer owns it.
                        let _ = fs::remove_file(crate::store_file::staged_document_path($path));
                    }
                    break transaction;
                }
                PendingCommand::Published => discard_stage = false,
                PendingCommand::Superseded => discard_stage = true,
            }
            transaction.commit().await.map_err(sql_error)?;
        }
    }};
}
impl ConfigStore {
    /// Opens `database_path` and uses the same filename with a `.toml` extension as config.
    ///
    /// Composition roots should prefer [`Self::open_with_paths`] so both durability locations are
    /// explicit. This convenience form keeps tests and small embedders concise.
    pub fn open(database_path: impl Into<PathBuf>) -> Result<Self, ConfigError> {
        let database_path = database_path.into();
        let config_path = database_path.with_extension("toml");
        Self::open_with_paths(database_path, config_path)
    }

    /// Opens one TOML desired-document authority plus its SQLite transaction metadata.
    pub fn open_with_paths(
        database_path: impl Into<PathBuf>,
        config_path: impl Into<PathBuf>,
    ) -> Result<Self, ConfigError> {
        ash_async_utils::block_on(async {
            let database_path = database_path.into();
            let config_path = config_path.into();
            let db =
                ash_sqlite::Database::open(&database_path, ash_sqlite::SqliteDurability::Durable)
                    .await
                    .map_err(ConfigError)?;
            let mut connection = db.lock().await;
            crate::store_schema::initialize(
                &mut connection,
                CONFIG_DOCUMENT_SCHEMA_VERSION,
                |legacy| {
                    if !config_path.exists()
                        && let Some(json) = legacy
                    {
                        let document = crate::document_migration::decode_legacy_json(json)?;
                        crate::store_file::write_document(&config_path, &document)?;
                    }
                    let decoded = crate::store_file::read_authority_document(&config_path)?;
                    if !config_path.exists() {
                        crate::store_file::write_document(&config_path, &decoded.document)?;
                    }
                    crate::store_file::document_digest(&decoded.document)
                },
            )
            .await?;
            let snapshot = synchronize_snapshot(&mut connection, &config_path, None).await?;
            drop(connection);
            let subscribers = ChangeSubscribers::new();
            let (committed, _) = watch::channel(snapshot);
            let committed = Arc::new(committed);
            let (monitor_shutdown, monitor_receiver) = mpsc::channel();
            let monitor_connection =
                ash_sqlite::Database::open(&database_path, ash_sqlite::SqliteDurability::Durable)
                    .await
                    .map_err(ConfigError)?;
            let monitor_thread = crate::store_monitor::start(
                monitor_connection,
                config_path.clone(),
                monitor_receiver,
                Arc::clone(&subscribers),
                Arc::clone(&committed),
            )?;
            Ok(Self {
                database_path,
                config_path,
                connection: db,
                snapshot_cache: Default::default(),
                subscribers,
                committed,
                monitor_shutdown: Some(monitor_shutdown),
                monitor_thread: Some(monitor_thread),
            })
        })
    }

    /// Reads the current immutable snapshot, reconciling valid external TOML edits first.
    pub fn read_snapshot(&self) -> Result<ResolvedConfigSnapshot, ConfigError> {
        ash_async_utils::block_on(self.read_snapshot_async())
    }

    pub async fn read_snapshot_async(&self) -> Result<ResolvedConfigSnapshot, ConfigError> {
        let mut connection = self.connection.lock().await;
        let snapshot = synchronize_snapshot(
            &mut connection,
            &self.config_path,
            Some(&self.snapshot_cache),
        )
        .await?;
        drop(connection);
        if self.committed.borrow().generation < snapshot.generation {
            self.publish_snapshot(snapshot.clone());
        }
        Ok(snapshot)
    }

    /// Returns the accepted runtime configuration without reading an uncommitted file edit.
    ///
    /// Invalid TOML remains an error for strict reads and commands. It cannot replace this
    /// snapshot or prevent independent runtime authorities from applying their own changes.
    pub fn committed_snapshot(&self) -> ResolvedConfigSnapshot {
        self.committed.borrow().clone()
    }

    /// Observes the current committed snapshot and subsequent replacements. Intermediate
    /// snapshots can coalesce. Release the receiver's borrow before awaiting or accessing
    /// the store again.
    pub fn subscribe_committed(&self) -> watch::Receiver<ResolvedConfigSnapshot> {
        self.committed.subscribe()
    }

    /// Subscribes to committed API changes and valid external TOML edits.
    pub fn subscribe_changes(&self) -> tokio::sync::mpsc::UnboundedReceiver<ConfigChange> {
        self.subscribe_changes_cancellable().0
    }

    /// Disconnects just this receiver after all queued changes have been delivered.
    pub fn subscribe_changes_cancellable(
        &self,
    ) -> (
        tokio::sync::mpsc::UnboundedReceiver<ConfigChange>,
        impl FnOnce() + Send + Sync + use<>,
    ) {
        self.subscribers.subscribe()
    }

    /// Applies one retry-safe typed command at its expected observed revision.
    pub fn apply(
        &self,
        request: ConfigCommandRequest,
    ) -> Result<ConfigCommandResult, ConfigCommandError> {
        ash_async_utils::block_on(self.apply_async(request))
    }

    pub async fn apply_async(
        &self,
        request: ConfigCommandRequest,
    ) -> Result<ConfigCommandResult, ConfigCommandError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = begin_write!(connection, &self.config_path);

        if let Some(receipt) = read_receipt(&mut transaction, request.command_id.as_str()).await? {
            if receipt.expected_revision != request.expected_revision
                || receipt.command != request.command
            {
                return Err(ConfigCommandError::CommandConflict);
            }
            return Ok(ConfigCommandResult {
                revision: receipt.result_revision,
                generation: receipt.result_generation,
                disposition: ConfigCommandDisposition::Replayed,
            });
        }

        let (mut authority, externally_changed) =
            reconcile_authority(&mut transaction, &self.config_path).await?;
        if externally_changed {
            transaction.commit().await.map_err(sql_error)?;
            drop(connection);
            self.publish_snapshot(authority.snapshot());
            return Err(ConfigCommandError::RevisionConflict {
                expected: request.expected_revision,
                actual: authority.revision,
            });
        }
        if request.expected_revision != authority.revision {
            return Err(ConfigCommandError::RevisionConflict {
                expected: request.expected_revision,
                actual: authority.revision,
            });
        }

        let document_before = authority.document.clone();
        crate::mutation::apply_command(&mut authority.document, &request.command)?;
        authority.document.validate()?;
        let changed = authority.document != document_before;
        let previous_digest = authority.content_digest.clone();
        if changed {
            authority.content_digest = crate::store_file::document_digest(&authority.document)?;
            authority.revision = authority.revision.next();
            authority.generation = authority.generation.next();
        }
        let receipt = ConfigCommandReceipt {
            expected_revision: request.expected_revision,
            command: request.command,
            result_revision: authority.revision,
            result_generation: authority.generation,
        };
        let command_id = request.command_id.as_str();
        write_receipt(&mut transaction, command_id, &receipt).await?;
        if changed {
            sqlx::query("INSERT INTO config_pending_command VALUES (1, ?1, ?2, ?3)")
                .bind(command_id)
                .bind(previous_digest)
                .bind(&authority.content_digest)
                .execute(&mut *transaction)
                .await
                .map_err(sql_error)?;
            let staged = crate::store_file::staged_document_path(&self.config_path);
            if authority.document.hooks != document_before.hooks {
                crate::store_file::write_hooks(&staged, &authority.document.hooks)?;
            } else {
                crate::store_file::write_document(&staged, &authority.document)?;
            }
        }
        transaction.commit().await.map_err(sql_error)?;
        if changed {
            // Any writer may complete the durable intent. Recheck its receipt before
            // reporting success in case a concurrent TOML edit superseded the staging file.
            let mut transaction = begin_write!(connection, &self.config_path);
            if read_receipt(&mut transaction, command_id).await?.as_ref() != Some(&receipt) {
                let (current, _) = reconcile_authority(&mut transaction, &self.config_path).await?;
                transaction.commit().await.map_err(sql_error)?;
                drop(connection);
                self.publish_snapshot(current.snapshot());
                return Err(ConfigCommandError::RevisionConflict {
                    expected: request.expected_revision,
                    actual: current.revision,
                });
            }
        }
        let result = ConfigCommandResult {
            revision: authority.revision,
            generation: authority.generation,
            disposition: ConfigCommandDisposition::Updated,
        };
        drop(connection);
        self.publish_snapshot(authority.snapshot());
        Ok(result)
    }

    /// Returns the SQLite metadata and receipt database path.
    pub fn database_path(&self) -> &Path {
        &self.database_path
    }

    /// Returns the TOML desired-document authority path.
    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    /// Returns the editable Hook document for this User profile.
    pub fn hooks_path(&self) -> PathBuf {
        crate::hooks::document_path(&self.config_path)
    }

    fn publish_snapshot(&self, snapshot: ResolvedConfigSnapshot) {
        crate::store_monitor::publish(&self.subscribers, &self.committed, snapshot);
    }
}

impl Drop for ConfigStore {
    fn drop(&mut self) {
        if let Some(shutdown) = self.monitor_shutdown.take() {
            let _ = shutdown.send(());
        }
        if let Some(thread) = self.monitor_thread.take() {
            let _ = ash_async_utils::runtime::blocking(|| thread.join());
        }
    }
}

impl ConfigAuthority {
    fn snapshot(&self) -> ResolvedConfigSnapshot {
        ResolvedConfigSnapshot::from_document(self.revision, self.generation, &self.document)
    }
}

pub(crate) async fn reconcile_external_snapshot(
    connection: &mut SqliteConnection,
    config_path: &Path,
) -> Result<ResolvedConfigSnapshot, ConfigError> {
    synchronize_snapshot(connection, config_path, None).await
}

async fn synchronize_snapshot(
    connection: &mut SqliteConnection,
    config_path: &Path,
    cache: Option<&crate::store_file::SnapshotCache>,
) -> Result<ResolvedConfigSnapshot, ConfigError> {
    if let Some(version) = read_version(connection).await?
        && let Some(snapshot) = crate::store_file::current_snapshot(
            config_path,
            version.revision,
            version.generation,
            &version.stored_digest,
            cache,
        )?
    {
        return Ok(snapshot);
    }
    // Re-read under the same writer lock as commands. The optimistic read may have
    // decoded a legacy file that another writer has since replaced.
    let mut transaction = begin_write!(connection, config_path);
    let (authority, _) = reconcile_authority(&mut transaction, config_path).await?;
    transaction.commit().await.map_err(sql_error)?;
    Ok(authority.snapshot())
}

async fn reconcile_authority(
    transaction: &mut SqliteConnection,
    config_path: &Path,
) -> Result<(ConfigAuthority, bool), ConfigError> {
    let ObservedAuthority {
        mut authority,
        content_changed,
        digest_upgrade_required,
        rewrite_required,
    } = read_authority(transaction, config_path)
        .await?
        .ok_or_else(|| ConfigError("pending config command after recovery".into()))?;
    if rewrite_required {
        crate::store_file::write_document(config_path, &authority.document)?;
    }
    if content_changed {
        authority.revision = authority.revision.next();
        authority.generation = authority.generation.next();
    }
    if content_changed || digest_upgrade_required {
        write_metadata(transaction, &authority).await?;
    }
    Ok((authority, content_changed))
}

enum PendingCommand {
    Absent,
    Published,
    Superseded,
}

async fn finish_pending(
    transaction: &mut SqliteConnection,
    config_path: &Path,
) -> Result<PendingCommand, ConfigError> {
    let pending = sqlx::query_as::<_, (String, String, String, i64, i64)>(
        "SELECT command_id, previous_digest, result_digest, result_revision, result_generation
         FROM config_pending_command JOIN config_command_receipts USING (command_id)
         WHERE singleton = 1",
    )
    .fetch_optional(&mut *transaction)
    .await
    .map_err(sql_error)?;
    let Some((command_id, previous_digest, mut result_digest, revision, generation)) = pending
    else {
        return Ok(PendingCommand::Absent);
    };
    let staged = crate::store_file::staged_document_path(config_path);
    if staged.try_exists().map_err(io_error)? {
        let observed = crate::store_file::read_authority_document(config_path)?.document;
        if !crate::store_file::document_matches_digest(&observed, &previous_digest)? {
            sqlx::query("DELETE FROM config_pending_command WHERE singleton = 1")
                .execute(&mut *transaction)
                .await
                .map_err(sql_error)?;
            sqlx::query("DELETE FROM config_command_receipts WHERE command_id = ?1")
                .bind(&command_id)
                .execute(&mut *transaction)
                .await
                .map_err(sql_error)?;
            return Ok(PendingCommand::Superseded);
        }
        let hooks_path = crate::hooks::document_path(config_path);
        let (prepared, target) = match crate::store_file::read_staged_document(&staged)? {
            crate::store_file::StagedDocument::Config(mut document) => {
                document.hooks = observed.hooks.clone();
                (*document, config_path)
            }
            crate::store_file::StagedDocument::Hooks(hooks) => {
                let mut document = observed.clone();
                document.hooks = hooks;
                (document, hooks_path.as_path())
            }
        };
        let matches = if crate::store_file::is_legacy_digest(&result_digest) {
            // Legacy hashes depended on JSON insertion order and may no longer
            // match after TOML encoding. Recover only the exact recorded command
            // applied to its verified predecessor, never arbitrary staged content.
            let receipt = read_receipt(transaction, &command_id)
                .await?
                .ok_or_else(|| ConfigError("pending config command has no receipt".into()))?;
            let mut expected = observed;
            crate::mutation::apply_command(&mut expected, &receipt.command)?;
            expected.validate()?;
            expected == prepared
        } else {
            crate::store_file::document_matches_digest(&prepared, &result_digest)?
        };
        if !matches {
            return Err(ConfigError(
                "staged config document digest does not match its command".into(),
            ));
        }
        result_digest = crate::store_file::document_digest(&prepared)?;
        crate::store_file::publish_staged_document(target, &staged)?;
    } else {
        // The rename consumes the staging file. A rollback after rename must finish
        // the original receipt, even if another editor has since changed the TOML.
        crate::store_file::sync_document_directory(config_path)?;
    }
    sqlx::query(
        "UPDATE config_metadata SET revision = ?1, generation = ?2, content_digest = ?3
         WHERE authority_id = ?4",
    )
    .bind(revision)
    .bind(generation)
    .bind(result_digest)
    .bind(CONFIG_AUTHORITY_ID)
    .execute(&mut *transaction)
    .await
    .map_err(sql_error)?;
    sqlx::query("DELETE FROM config_pending_command WHERE singleton = 1")
        .execute(&mut *transaction)
        .await
        .map_err(sql_error)?;
    Ok(PendingCommand::Published)
}

struct ConfigVersion {
    revision: ConfigRevision,
    generation: ConfigGeneration,
    stored_digest: String,
}

/// Read pending publication and its revision from one SQLite snapshot.
/// A pending command must be recovered under the writer lock before the
/// document can be interpreted against the stored metadata.
async fn read_version(
    connection: &mut SqliteConnection,
) -> Result<Option<ConfigVersion>, ConfigError> {
    let (schema_version, revision, generation, stored_digest, pending) =
        sqlx::query_as::<_, (u32, i64, i64, String, bool)>(
            "SELECT document_schema_version, revision, generation, content_digest,
                EXISTS(SELECT 1 FROM config_pending_command)
             FROM config_metadata WHERE authority_id = ?1",
        )
        .bind(CONFIG_AUTHORITY_ID)
        .fetch_one(&mut *connection)
        .await
        .map_err(sql_error)?;
    if pending {
        return Ok(None);
    }
    if schema_version != CONFIG_DOCUMENT_SCHEMA_VERSION {
        return Err(ConfigError(format!(
            "unsupported config document schema version {schema_version}"
        )));
    }
    Ok(Some(ConfigVersion {
        revision: ConfigRevision::new(from_sql_integer(revision)?),
        generation: ConfigGeneration::new(from_sql_integer(generation)?),
        stored_digest,
    }))
}

async fn read_authority(
    connection: &mut SqliteConnection,
    config_path: &Path,
) -> Result<Option<ObservedAuthority>, ConfigError> {
    let Some(ConfigVersion {
        revision,
        generation,
        stored_digest,
    }) = read_version(connection).await?
    else {
        return Ok(None);
    };
    let decoded = crate::store_file::read_authority_document(config_path)?;
    let content_digest = crate::store_file::document_digest(&decoded.document)?;
    let digest_upgrade_required = crate::store_file::is_legacy_digest(&stored_digest);
    let content_changed = if digest_upgrade_required {
        !crate::store_file::document_matches_digest(&decoded.document, &stored_digest)?
    } else {
        content_digest != stored_digest
    };
    Ok(Some(ObservedAuthority {
        content_changed,
        digest_upgrade_required,
        rewrite_required: decoded.rewrite_required,
        authority: ConfigAuthority {
            schema_version: CONFIG_DOCUMENT_SCHEMA_VERSION,
            revision,
            generation,
            content_digest,
            document: decoded.document,
        },
    }))
}

async fn write_metadata(
    connection: &mut SqliteConnection,
    authority: &ConfigAuthority,
) -> Result<(), ConfigError> {
    sqlx::query(
        "UPDATE config_metadata
             SET document_schema_version = ?2, revision = ?3, generation = ?4,
                 content_digest = ?5
             WHERE authority_id = ?1",
    )
    .bind(CONFIG_AUTHORITY_ID)
    .bind(authority.schema_version)
    .bind(to_sql_integer(authority.revision.get())?)
    .bind(to_sql_integer(authority.generation.get())?)
    .bind(&authority.content_digest)
    .execute(&mut *connection)
    .await
    .map_err(sql_error)?;
    Ok(())
}

async fn read_receipt(
    connection: &mut SqliteConnection,
    command_id: &str,
) -> Result<Option<ConfigCommandReceipt>, ConfigError> {
    let receipt = sqlx::query_as::<_, (i64, String, i64, i64)>(
        "SELECT expected_revision, command_json, result_revision, result_generation
             FROM config_command_receipts WHERE command_id = ?1",
    )
    .bind(command_id)
    .fetch_optional(&mut *connection)
    .await
    .map_err(sql_error)?;
    receipt
        .map(
            |(expected_revision, command, result_revision, result_generation)| {
                Ok(ConfigCommandReceipt {
                    expected_revision: ConfigRevision::new(from_sql_integer(expected_revision)?),
                    command: serde_json::from_str(&command).map_err(|error| {
                        ConfigError(format!("invalid config command receipt: {error}"))
                    })?,
                    result_revision: ConfigRevision::new(from_sql_integer(result_revision)?),
                    result_generation: ConfigGeneration::new(from_sql_integer(result_generation)?),
                })
            },
        )
        .transpose()
}

async fn write_receipt(
    connection: &mut SqliteConnection,
    command_id: &str,
    receipt: &ConfigCommandReceipt,
) -> Result<(), ConfigError> {
    sqlx::query(
        "INSERT INTO config_command_receipts
             (command_id, expected_revision, command_json, result_revision, result_generation)
             VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(command_id)
    .bind(to_sql_integer(receipt.expected_revision.get())?)
    .bind(serde_json::to_string(&receipt.command).map_err(|error| ConfigError(error.to_string()))?)
    .bind(to_sql_integer(receipt.result_revision.get())?)
    .bind(to_sql_integer(receipt.result_generation.get())?)
    .execute(&mut *connection)
    .await
    .map_err(sql_error)?;
    Ok(())
}

fn to_sql_integer(value: u64) -> Result<i64, ConfigError> {
    i64::try_from(value).map_err(|_| ConfigError("configuration revision overflow".into()))
}

fn from_sql_integer(value: i64) -> Result<u64, ConfigError> {
    u64::try_from(value).map_err(|_| ConfigError("negative configuration revision".into()))
}

fn io_error(error: impl std::fmt::Display) -> ConfigError {
    ConfigError(error.to_string())
}

fn sql_error(error: impl std::fmt::Display) -> ConfigError {
    ConfigError(format!("config SQLite error: {error}"))
}
