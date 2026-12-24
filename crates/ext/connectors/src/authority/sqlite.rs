use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use sqlx::Connection;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;

use crate::ConnectorAccount;
use crate::ConnectorAccountId;
use crate::ConnectorConnection;
use crate::ConnectorConnectionGeneration;
use crate::ConnectorConnectionState;
use crate::ConnectorCredentialRef;
use crate::ConnectorDefinition;
use crate::ConnectorDefinitionDigest;
use crate::ConnectorEntry;
use crate::ConnectorId;
use crate::ConnectorSnapshot;
use crate::ConnectorSnapshotGeneration;

use super::AuthorityEvent;
use super::CommandReceipt;
use super::domain_error;
use super::persistence_error;
use crate::ConnectorAuthorityError;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "connectors",
    &[ash_sqlite::Migration::sql(
        1,
        include_str!("../../migrations/0001_connector_authority.sql"),
    )],
);

pub(super) struct LoadedAuthority {
    pub authority: SqliteAuthority,
    pub snapshot: ConnectorSnapshot,
    pub receipts: BTreeMap<String, CommandReceipt>,
    pub credential_cleanup_pending: BTreeSet<ConnectorId>,
}

pub(super) struct SqliteAuthority {
    connection: Database,
}

impl SqliteAuthority {
    pub fn open(
        path: &Path,
        definitions: Vec<ConnectorDefinition>,
    ) -> Result<LoadedAuthority, ConnectorAuthorityError> {
        ash_async_utils::block_on(async {
            let db = Database::open(path, SqliteDurability::Durable)
                .await
                .map_err(persistence_error)?;
            db.migrate(&MIGRATOR).await.map_err(persistence_error)?;
            let mut connection = db.lock().await;
            let records = load_latest_records(&mut connection).await?;
            let max_generation = records
                .values()
                .map(|record| record.snapshot_generation)
                .max()
                .unwrap_or(1)
                .max(load_generation(&mut connection).await?);
            let mut entries = Vec::with_capacity(definitions.len());
            for definition in definitions {
                let connection = match records.get(definition.id()) {
                    Some(record) => record.restore(&definition)?,
                    None => ConnectorConnection::disconnected(),
                };
                entries.push(ConnectorEntry::restore(definition, connection));
            }
            let snapshot = ConnectorSnapshot::restore(
                ConnectorSnapshotGeneration::new(max_generation),
                entries,
            )
            .map_err(domain_error)?;
            let receipts = load_receipts(&mut connection).await?;
            let credential_cleanup_pending = load_credential_cleanup(&mut connection).await?;
            drop(connection);
            Ok(LoadedAuthority {
                authority: Self { connection: db },
                snapshot,
                receipts,
                credential_cleanup_pending,
            })
        })
    }

    pub fn persist(
        &self,
        event: &AuthorityEvent,
        result_generation: ConnectorSnapshotGeneration,
        command_id: &str,
        receipt: &CommandReceipt,
    ) -> Result<(), ConnectorAuthorityError> {
        ash_async_utils::block_on(async {
            let mut connection = self.connection.lock().await;
            let mut transaction = connection
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map_err(sql_error)?;
            insert_event(&mut transaction, event, result_generation).await?;
            match event {
                AuthorityEvent::Disconnect { connector_id, .. } => {
                    sqlx::query(
                        "INSERT OR IGNORE INTO connector_credential_cleanup (connector_id)
                         VALUES (?1)",
                    )
                    .bind(connector_id.as_str())
                    .execute(&mut *transaction)
                    .await
                    .map_err(sql_error)?;
                }
                AuthorityEvent::Complete { connector_id, .. } => {
                    sqlx::query("DELETE FROM connector_credential_cleanup WHERE connector_id = ?1")
                        .bind(connector_id.as_str())
                        .execute(&mut *transaction)
                        .await
                        .map_err(sql_error)?;
                }
                AuthorityEvent::Begin { .. }
                | AuthorityEvent::Unavailable { .. }
                | AuthorityEvent::Enablement { .. } => {}
            }
            sqlx::query(
                "INSERT INTO connector_command_receipts (                     command_id,
                 expected_generation, connector_id, command_digest,
                 result_generation                  ) VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(command_id)
            .bind(to_i64(receipt.expected_generation.get())?)
            .bind(receipt.connector_id.as_str())
            .bind(&receipt.command_digest)
            .bind(to_i64(receipt.result_generation.get())?)
            .execute(&mut *transaction)
            .await
            .map_err(sql_error)?;
            update_generation(&mut transaction, result_generation).await?;
            transaction.commit().await.map_err(sql_error)
        })
    }

    pub fn persist_generation(
        &self,
        generation: ConnectorSnapshotGeneration,
    ) -> Result<(), ConnectorAuthorityError> {
        ash_async_utils::block_on(async {
            let mut connection = self.connection.lock().await;
            sqlx::query(
                "UPDATE connector_authority_meta SET snapshot_generation = ?1 WHERE
                 singleton = 1",
            )
            .bind(to_i64(generation.get())?)
            .execute(&mut *connection)
            .await
            .map_err(sql_error)?;
            Ok(())
        })
    }

    pub fn restore_connections(
        &self,
        definitions: &[ConnectorDefinition],
    ) -> Result<BTreeMap<ConnectorId, ConnectorConnection>, ConnectorAuthorityError> {
        ash_async_utils::block_on(async {
            let mut connection = self.connection.lock().await;
            let records = load_latest_records(&mut connection).await?;
            definitions
                .iter()
                .filter_map(|definition| {
                    records.get(definition.id()).map(|record| {
                        record
                            .restore(definition)
                            .map(|connection| (definition.id().clone(), connection))
                    })
                })
                .collect()
        })
    }

    pub fn clear_credential_cleanup(
        &self,
        connector_id: &ConnectorId,
    ) -> Result<(), ConnectorAuthorityError> {
        ash_async_utils::block_on(async {
            let mut connection = self.connection.lock().await;
            sqlx::query("DELETE FROM connector_credential_cleanup WHERE connector_id = ?1")
                .bind(connector_id.as_str())
                .execute(&mut *connection)
                .await
                .map_err(sql_error)?;
            Ok(())
        })
    }
}

struct PersistedRecord {
    snapshot_generation: u64,
    event: AuthorityEvent,
}

impl PersistedRecord {
    fn restore(
        &self,
        definition: &ConnectorDefinition,
    ) -> Result<ConnectorConnection, ConnectorAuthorityError> {
        let (generation, state) = match &self.event {
            AuthorityEvent::Begin { generation, .. } => (
                *generation,
                ConnectorConnectionState::Unavailable {
                    reason: "Connector authorization was interrupted".into(),
                },
            ),
            AuthorityEvent::Complete {
                account,
                definition_digest,
                ..
            }
            | AuthorityEvent::Enablement {
                account,
                definition_digest,
                ..
            } => {
                let state = if definition.digest() == *definition_digest {
                    ConnectorConnectionState::Connected(account.clone())
                } else {
                    ConnectorConnectionState::ReauthorizationRequired {
                        account: account.clone(),
                        previous_definition: definition_digest.clone(),
                    }
                };
                (account.connection_generation(), state)
            }
            AuthorityEvent::Unavailable {
                generation, reason, ..
            } => (
                *generation,
                ConnectorConnectionState::Unavailable {
                    reason: reason.clone(),
                },
            ),
            AuthorityEvent::Disconnect { generation, .. } => {
                (*generation, ConnectorConnectionState::Disconnected)
            }
        };
        let enabled = match self.event {
            AuthorityEvent::Enablement { enabled, .. } => enabled,
            AuthorityEvent::Disconnect { .. } => false,
            AuthorityEvent::Begin { .. }
            | AuthorityEvent::Complete { .. }
            | AuthorityEvent::Unavailable { .. } => true,
        };
        ConnectorConnection::restore(generation, state, enabled).map_err(domain_error)
    }
}

async fn load_credential_cleanup(
    connection: &mut sqlx::SqliteConnection,
) -> Result<BTreeSet<ConnectorId>, ConnectorAuthorityError> {
    let rows = sqlx::query_scalar::<_, String>(
        "SELECT connector_id FROM connector_credential_cleanup ORDER BY connector_id",
    )
    .fetch_all(connection)
    .await
    .map_err(sql_error)?;
    rows.into_iter()
        .map(|row| {
            ConnectorId::new(row)
                .map_err(|_| persistence_error("persisted connector cleanup identity is invalid"))
        })
        .collect()
}

async fn load_generation(
    connection: &mut sqlx::SqliteConnection,
) -> Result<u64, ConnectorAuthorityError> {
    let generation = sqlx::query_scalar(
        "SELECT snapshot_generation FROM connector_authority_meta WHERE singleton = 1",
    )
    .fetch_one(connection)
    .await
    .map_err(sql_error)?;
    from_i64(generation)
}

async fn update_generation(
    transaction: &mut sqlx::SqliteConnection,
    generation: ConnectorSnapshotGeneration,
) -> Result<(), ConnectorAuthorityError> {
    sqlx::query("UPDATE connector_authority_meta SET snapshot_generation = ?1 WHERE singleton = 1")
        .bind(to_i64(generation.get())?)
        .execute(&mut *transaction)
        .await
        .map_err(sql_error)?;
    Ok(())
}

async fn insert_event(
    transaction: &mut sqlx::SqliteConnection,
    event: &AuthorityEvent,
    snapshot_generation: ConnectorSnapshotGeneration,
) -> Result<(), ConnectorAuthorityError> {
    let (kind, connection_generation, account_id, display_name, credential, digest, reason) =
        match event {
            AuthorityEvent::Enablement {
                account,
                definition_digest,
                enabled,
                ..
            } => (
                if *enabled { "enable" } else { "disable" },
                account.connection_generation(),
                Some(account.account_id().as_str()),
                Some(account.display_name()),
                Some(account.credential_reference().as_str()),
                Some(definition_digest.as_str()),
                None,
            ),
            AuthorityEvent::Begin {
                generation,
                definition_digest,
                ..
            } => (
                "begin",
                *generation,
                None,
                None,
                None,
                Some(definition_digest.as_str()),
                None,
            ),
            AuthorityEvent::Complete {
                account,
                definition_digest,
                ..
            } => (
                "complete",
                account.connection_generation(),
                Some(account.account_id().as_str()),
                Some(account.display_name()),
                Some(account.credential_reference().as_str()),
                Some(definition_digest.as_str()),
                None,
            ),
            AuthorityEvent::Unavailable {
                generation, reason, ..
            } => (
                "unavailable",
                *generation,
                None,
                None,
                None,
                None,
                Some(reason.as_str()),
            ),
            AuthorityEvent::Disconnect { generation, .. } => {
                ("disconnect", *generation, None, None, None, None, None)
            }
        };
    sqlx::query(
        "INSERT INTO connector_events (                 snapshot_generation, connector_id,
         event_kind, connection_generation,                 account_id,
         account_display_name, credential_reference, definition_digest, reason
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )
    .bind(to_i64(snapshot_generation.get())?)
    .bind(event.connector_id().as_str())
    .bind(kind)
    .bind(to_i64(connection_generation.get())?)
    .bind(account_id)
    .bind(display_name)
    .bind(credential)
    .bind(digest)
    .bind(reason)
    .execute(&mut *transaction)
    .await
    .map_err(sql_error)?;
    Ok(())
}

async fn load_latest_records(
    connection: &mut sqlx::SqliteConnection,
) -> Result<BTreeMap<ConnectorId, PersistedRecord>, ConnectorAuthorityError> {
    let rows = sqlx::query_as::<
        _,
        (
            i64,
            String,
            String,
            i64,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        ),
    >(
        "SELECT snapshot_generation, connector_id, event_kind, connection_generation,
                    account_id, account_display_name, credential_reference, definition_digest,
                    reason
             FROM connector_events ORDER BY sequence",
    )
    .fetch_all(connection)
    .await
    .map_err(sql_error)?;
    let mut records = BTreeMap::new();
    for row in rows {
        let (snapshot, connector, kind, generation, account, display, credential, digest, reason) =
            row;
        let connector_id = ConnectorId::new(connector).map_err(domain_error)?;
        let generation = ConnectorConnectionGeneration::new(from_i64(generation)?);
        let event = match kind.as_str() {
            "begin" => AuthorityEvent::Begin {
                connector_id: connector_id.clone(),
                generation,
                definition_digest: ConnectorDefinitionDigest::new(required(
                    digest,
                    "definition digest",
                )?)
                .map_err(domain_error)?,
            },
            "complete" | "enable" | "disable" => {
                let account = ConnectorAccount::new(
                    ConnectorAccountId::new(required(account, "account ID")?)
                        .map_err(domain_error)?,
                    required(display, "account display name")?,
                    ConnectorCredentialRef::new(required(credential, "credential reference")?)
                        .map_err(domain_error)?,
                    generation,
                )
                .map_err(domain_error)?;
                let definition_digest =
                    ConnectorDefinitionDigest::new(required(digest, "definition digest")?)
                        .map_err(domain_error)?;
                if kind == "complete" {
                    AuthorityEvent::Complete {
                        connector_id: connector_id.clone(),
                        account,
                        definition_digest,
                    }
                } else {
                    AuthorityEvent::Enablement {
                        connector_id: connector_id.clone(),
                        account,
                        definition_digest,
                        enabled: kind == "enable",
                    }
                }
            }
            "unavailable" => AuthorityEvent::Unavailable {
                connector_id: connector_id.clone(),
                generation,
                reason: required(reason, "unavailable reason")?,
            },
            "disconnect" => AuthorityEvent::Disconnect {
                connector_id: connector_id.clone(),
                generation,
            },
            _ => return Err(persistence_error("unknown Connector event kind")),
        };
        records.insert(
            connector_id,
            PersistedRecord {
                snapshot_generation: from_i64(snapshot)?,
                event,
            },
        );
    }
    Ok(records)
}

async fn load_receipts(
    connection: &mut sqlx::SqliteConnection,
) -> Result<BTreeMap<String, CommandReceipt>, ConnectorAuthorityError> {
    let rows = sqlx::query_as::<_, (String, i64, String, String, i64)>(
        "SELECT command_id, expected_generation, connector_id, command_digest,
         result_generation FROM connector_command_receipts",
    )
    .fetch_all(connection)
    .await
    .map_err(sql_error)?;
    let mut receipts = BTreeMap::new();
    for row in rows {
        let (command_id, expected, connector_id, command_digest, result) = row;
        receipts.insert(
            command_id,
            CommandReceipt {
                expected_generation: ConnectorSnapshotGeneration::new(from_i64(expected)?),
                connector_id: ConnectorId::new(connector_id).map_err(domain_error)?,
                command_digest,
                result_generation: ConnectorSnapshotGeneration::new(from_i64(result)?),
            },
        );
    }
    Ok(receipts)
}

fn required(value: Option<String>, label: &str) -> Result<String, ConnectorAuthorityError> {
    value.ok_or_else(|| persistence_error(format!("Connector event is missing {label}")))
}

fn to_i64(value: u64) -> Result<i64, ConnectorAuthorityError> {
    i64::try_from(value).map_err(|_| persistence_error("Connector generation exceeds SQLite"))
}

fn from_i64(value: i64) -> Result<u64, ConnectorAuthorityError> {
    u64::try_from(value).map_err(|_| persistence_error("Connector generation is negative"))
}

fn sql_error(error: sqlx::Error) -> ConnectorAuthorityError {
    persistence_error(format!("Connector authority database failure: {error}"))
}
