use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::collections::BTreeMap;
use std::path::Path;
use std::path::PathBuf;

use ash_codebase::IndexRootId;
use ash_codebase::IndexedSourceReference;
use ash_codebase::SourceRevision;
use ash_codebase::SourceSymbol;
use ash_codebase::SourceSymbols;
use ash_codebase::StoredSymbolManifest;
use ash_codebase::StoredSymbolProjection;
use ash_codebase::SymbolIndexError;
use ash_codebase::SymbolIndexSnapshot;
use ash_codebase::SymbolIndexStore;
use ash_codebase::SymbolKind;
use ash_codebase::SymbolProjectionUpdate;
use ash_codebase::SymbolRange;
use ash_codebase::SymbolSourceSummary;

use ash_syntax::SYNTAX_FACTS_VERSION;

use crate::CodebaseStoreStorage;

const SCHEMA_VERSION: &str = "1";

type SymbolStoreResult<T> = Result<T, SymbolStoreError>;

enum SymbolStoreError {
    Sqlite(sqlx::Error),
    Domain(SymbolIndexError),
}

impl From<sqlx::Error> for SymbolStoreError {
    fn from(error: sqlx::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<SymbolIndexError> for SymbolStoreError {
    fn from(error: SymbolIndexError) -> Self {
        Self::Domain(error)
    }
}

impl From<String> for SymbolStoreError {
    fn from(error: String) -> Self {
        Self::Domain(SymbolIndexError::storage(error))
    }
}

impl From<ash_codebase::CodebaseError> for SymbolStoreError {
    fn from(error: ash_codebase::CodebaseError) -> Self {
        Self::Domain(error.into())
    }
}

impl From<SymbolStoreError> for SymbolIndexError {
    fn from(error: SymbolStoreError) -> Self {
        match error {
            SymbolStoreError::Sqlite(error) => SymbolIndexError::storage(error),
            SymbolStoreError::Domain(error) => error,
        }
    }
}

pub(crate) struct SqliteSymbolIndexStore {
    connection: ash_sqlite::Database,
}

impl SqliteSymbolIndexStore {
    pub(crate) async fn open(
        storage: &CodebaseStoreStorage,
        root_id: &IndexRootId,
    ) -> Result<Self, SymbolIndexError> {
        Self::open_inner(storage, root_id).await.map_err(Into::into)
    }

    async fn open_inner(
        storage: &CodebaseStoreStorage,
        root_id: &IndexRootId,
    ) -> SymbolStoreResult<Self> {
        let connection = match storage {
            CodebaseStoreStorage::Memory => {
                ash_sqlite::Database::memory(ash_sqlite::SqliteDurability::Rebuildable).await?
            }
            CodebaseStoreStorage::Persistent(path) => {
                ash_sqlite::Database::open(path, ash_sqlite::SqliteDurability::Rebuildable).await?
            }
        };
        let store = Self { connection };
        store.initialize(root_id).await?;
        Ok(store)
    }

    async fn snapshot(&self, root_id: &IndexRootId) -> SymbolStoreResult<SymbolIndexSnapshot> {
        let mut connection = self.connection.lock().await;
        snapshot_from_connection(&mut connection, root_id).await
    }

    async fn load_projection(
        &self,
        root_id: &IndexRootId,
    ) -> SymbolStoreResult<StoredSymbolProjection> {
        let mut connection = self.connection.lock().await;
        let snapshot = snapshot_from_connection(&mut connection, root_id).await?;
        let mut sources = BTreeMap::new();

        let rows = sqlx::query(
            "SELECT path, source_revision, language, source_bytes, symbol_limit_hit \
             FROM symbol_index_files ORDER BY path",
        )
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((
                row.try_get::<String, _>(0)?,
                row.try_get::<String, _>(1)?,
                row.try_get::<String, _>(2)?,
                row.try_get::<i64, _>(3)?,
                row.try_get::<i64, _>(4)?,
            ))
        })
        .fetch_all(&mut *connection)
        .await?;
        for row in rows {
            let (path, revision, language, source_bytes, symbol_limit_hit) = row;
            let relative_path = PathBuf::from(path);
            let source = IndexedSourceReference {
                root_id: root_id.clone(),
                relative_path: relative_path.clone(),
                source_revision: SourceRevision::parse(revision)?,
                language: crate::read_language_id(&language)?,
                source_bytes: to_usize(source_bytes),
            };
            let symbols = load_symbols(&mut connection, &source).await?;
            sources.insert(
                relative_path,
                SourceSymbols {
                    source,
                    symbols,
                    symbol_limit_hit: symbol_limit_hit != 0,
                },
            );
        }
        Ok(StoredSymbolProjection { snapshot, sources })
    }

    async fn load_manifest(
        &self,
        root_id: &IndexRootId,
    ) -> SymbolStoreResult<StoredSymbolManifest> {
        let mut connection = self.connection.lock().await;
        // File identities, counts and the generation must come from one read snapshot.
        let mut transaction = connection.begin().await?;
        let snapshot = snapshot_from_connection(&mut transaction, root_id).await?;
        let sources = {
            let rows = sqlx::query(
                    "SELECT f.path, f.source_revision, f.language, f.source_bytes, COALESCE(c.symbol_count, 0) \
                 FROM symbol_index_files AS f LEFT JOIN \
                 (SELECT path, COUNT(*) AS symbol_count FROM symbol_index_symbols GROUP BY path) AS c \
                 ON c.path = f.path ORDER BY f.path",
                ).try_map(|row:sqlx::sqlite::SqliteRow| {
                Ok((
                    row.try_get::<String,_>(0)?,
                    row.try_get::<String,_>(1)?,
                    row.try_get::<String,_>(2)?,
                    row.try_get::<i64,_>(3)?,
                    row.try_get::<i64,_>(4)?,
                ))
            }).fetch_all(&mut *transaction).await?;
            let mut sources = BTreeMap::new();
            for row in rows {
                let (path, revision, language, bytes, count) = row;
                let relative_path = PathBuf::from(path);
                sources.insert(
                    relative_path.clone(),
                    SymbolSourceSummary {
                        source: IndexedSourceReference {
                            root_id: root_id.clone(),
                            relative_path,
                            source_revision: SourceRevision::parse(revision)?,
                            language: crate::read_language_id(&language)?,
                            source_bytes: to_usize(bytes),
                        },
                        symbol_count: to_usize(count),
                    },
                );
            }
            sources
        };
        transaction.commit().await?;
        Ok(StoredSymbolManifest { snapshot, sources })
    }

    async fn update_projection(
        &self,
        root_id: &IndexRootId,
        update: SymbolProjectionUpdate<'_>,
    ) -> SymbolStoreResult<SymbolIndexSnapshot> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        let generation = metadata(&mut transaction, "generation")
            .await?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        if generation != update.expected_generation {
            return Err(SymbolIndexError::storage(
                "symbol projection changed while preparing an update",
            )
            .into());
        }
        for path in update.removed.iter().chain(
            update
                .changed
                .iter()
                .map(|source| &source.source.relative_path),
        ) {
            let path = storage_path(path);
            sqlx::query("DELETE FROM symbol_index_symbols WHERE path = ?1")
                .bind(&path)
                .execute(&mut *transaction)
                .await?;
            sqlx::query("DELETE FROM symbol_index_files WHERE path = ?1")
                .bind(&path)
                .execute(&mut *transaction)
                .await?;
        }
        for source in update.changed {
            insert_source(&mut transaction, source).await?;
        }
        set_metadata(
            &mut transaction,
            "generation",
            &generation.saturating_add(1).to_string(),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "source_generation",
            &update.source_generation.to_string(),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "symbol_limit_hit",
            if update.symbol_limit_hit { "1" } else { "0" },
        )
        .await?;
        transaction.commit().await?;
        snapshot_from_connection(&mut connection, root_id).await
    }

    async fn replace_projection(
        &self,
        root_id: &IndexRootId,
        source_generation: u64,
        sources: &[SourceSymbols],
        symbol_limit_hit: bool,
    ) -> SymbolStoreResult<SymbolIndexSnapshot> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        sqlx::query("DELETE FROM symbol_index_symbols")
            .execute(&mut *transaction)
            .await?;
        sqlx::query("DELETE FROM symbol_index_files")
            .execute(&mut *transaction)
            .await?;
        for source in sources {
            insert_source(&mut transaction, source).await?;
        }
        let generation = metadata(&mut transaction, "generation")
            .await?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0)
            .saturating_add(1);
        set_metadata(&mut transaction, "generation", &generation.to_string()).await?;
        set_metadata(
            &mut transaction,
            "source_generation",
            &source_generation.to_string(),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "symbol_limit_hit",
            if symbol_limit_hit { "1" } else { "0" },
        )
        .await?;
        transaction.commit().await?;
        snapshot_from_connection(&mut connection, root_id).await
    }

    async fn initialize(&self, root_id: &IndexRootId) -> SymbolStoreResult<()> {
        let mut connection = self.connection.lock().await;
        create_schema(&mut connection).await?;
        let stored_root = metadata(&mut connection, "root_id").await?;
        if stored_root
            .as_deref()
            .is_some_and(|stored| stored != root_id.as_str())
        {
            return Err(SymbolIndexError::StorageRootMismatch.into());
        }
        let incompatible = metadata(&mut connection, "schema_version")
            .await?
            .as_deref()
            .is_some_and(|stored| stored != SCHEMA_VERSION)
            || metadata(&mut connection, "syntax_facts_version")
                .await?
                .as_deref()
                .is_some_and(|stored| stored != SYNTAX_FACTS_VERSION);
        if incompatible {
            reset_projection(&mut connection).await?;
        }
        let mut transaction = connection.begin().await?;
        set_metadata(&mut transaction, "root_id", root_id.as_str()).await?;
        set_metadata(&mut transaction, "schema_version", SCHEMA_VERSION).await?;
        set_metadata(
            &mut transaction,
            "syntax_facts_version",
            SYNTAX_FACTS_VERSION,
        )
        .await?;
        for key in ["generation", "source_generation", "symbol_limit_hit"] {
            if metadata(&mut transaction, key).await?.is_none() {
                set_metadata(&mut transaction, key, "0").await?;
            }
        }
        transaction.commit().await?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl SymbolIndexStore for SqliteSymbolIndexStore {
    async fn snapshot(
        &self,
        root_id: &IndexRootId,
    ) -> Result<SymbolIndexSnapshot, SymbolIndexError> {
        SqliteSymbolIndexStore::snapshot(self, root_id)
            .await
            .map_err(Into::into)
    }

    async fn load_projection(
        &self,
        root_id: &IndexRootId,
    ) -> Result<StoredSymbolProjection, SymbolIndexError> {
        SqliteSymbolIndexStore::load_projection(self, root_id)
            .await
            .map_err(Into::into)
    }

    async fn load_manifest(
        &self,
        root_id: &IndexRootId,
    ) -> Result<StoredSymbolManifest, SymbolIndexError> {
        SqliteSymbolIndexStore::load_manifest(self, root_id)
            .await
            .map_err(Into::into)
    }

    async fn update_projection(
        &self,
        root_id: &IndexRootId,
        update: SymbolProjectionUpdate<'_>,
    ) -> Result<SymbolIndexSnapshot, SymbolIndexError> {
        SqliteSymbolIndexStore::update_projection(self, root_id, update)
            .await
            .map_err(Into::into)
    }

    async fn replace_projection(
        &self,
        root_id: &IndexRootId,
        source_generation: u64,
        sources: &[SourceSymbols],
        symbol_limit_hit: bool,
    ) -> Result<SymbolIndexSnapshot, SymbolIndexError> {
        SqliteSymbolIndexStore::replace_projection(
            self,
            root_id,
            source_generation,
            sources,
            symbol_limit_hit,
        )
        .await
        .map_err(Into::into)
    }
}

async fn create_schema(connection: &mut SqliteConnection) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS symbol_index_metadata (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS symbol_index_files (
             path TEXT PRIMARY KEY,
             source_revision TEXT NOT NULL,
             language TEXT NOT NULL,
             source_bytes INTEGER NOT NULL,
             symbol_limit_hit INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS symbol_index_symbols (
             path TEXT NOT NULL REFERENCES symbol_index_files(path) ON DELETE CASCADE,
             ordinal INTEGER NOT NULL,
             name TEXT NOT NULL,
             kind TEXT NOT NULL,
             container_name TEXT,
             declaration_start_byte INTEGER NOT NULL,
             declaration_end_byte INTEGER NOT NULL,
             declaration_start_line INTEGER NOT NULL,
             declaration_start_column INTEGER NOT NULL,
             declaration_end_line INTEGER NOT NULL,
             declaration_end_column INTEGER NOT NULL,
             selection_start_byte INTEGER NOT NULL,
             selection_end_byte INTEGER NOT NULL,
             selection_start_line INTEGER NOT NULL,
             selection_start_column INTEGER NOT NULL,
             selection_end_line INTEGER NOT NULL,
             selection_end_column INTEGER NOT NULL,
             PRIMARY KEY(path, ordinal)
         );
         CREATE INDEX IF NOT EXISTS symbol_index_symbols_name ON symbol_index_symbols(name);",
    )
    .execute(&mut *connection)
    .await
    .map(|_| ())
}

async fn reset_projection(connection: &mut SqliteConnection) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "DROP TABLE IF EXISTS symbol_index_symbols;
         DROP TABLE IF EXISTS symbol_index_files;
         DROP TABLE IF EXISTS symbol_index_metadata;",
    )
    .execute(&mut *connection)
    .await
    .map(|_| ())?;
    create_schema(connection).await
}

async fn insert_source(
    transaction: &mut SqliteConnection,
    source: &SourceSymbols,
) -> SymbolStoreResult<()> {
    let path = storage_path(&source.source.relative_path);

    sqlx::query(
        "INSERT INTO symbol_index_files(
             path, source_revision, language, source_bytes, symbol_limit_hit
         ) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(&path)
    .bind(source.source.source_revision.as_str())
    .bind(source.source.language.as_str())
    .bind(to_i64(source.source.source_bytes))
    .bind(flag_value(source.symbol_limit_hit))
    .execute(&mut *transaction)
    .await?;
    // Reuse the prepared statement across rows and source files in this transaction,
    // so large projections do not compile the same SQL once per symbol.

    for symbol in &source.symbols {
        sqlx::query(
            "INSERT INTO symbol_index_symbols(
                 path, ordinal, name, kind, container_name,
                 declaration_start_byte, declaration_end_byte,
                 declaration_start_line, declaration_start_column,
                 declaration_end_line, declaration_end_column,
                 selection_start_byte, selection_end_byte,
                 selection_start_line, selection_start_column,
                 selection_end_line, selection_end_column
             ) VALUES (
                 ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
             )",
        )
        .bind(&path)
        .bind(to_i64(symbol.ordinal))
        .bind(&symbol.name)
        .bind(symbol.kind.id())
        .bind(&symbol.container_name)
        .bind(to_i64(symbol.declaration_range.start_byte))
        .bind(to_i64(symbol.declaration_range.end_byte))
        .bind(to_i64(symbol.declaration_range.start_line))
        .bind(to_i64(symbol.declaration_range.start_column))
        .bind(to_i64(symbol.declaration_range.end_line))
        .bind(to_i64(symbol.declaration_range.end_column))
        .bind(to_i64(symbol.selection_range.start_byte))
        .bind(to_i64(symbol.selection_range.end_byte))
        .bind(to_i64(symbol.selection_range.start_line))
        .bind(to_i64(symbol.selection_range.start_column))
        .bind(to_i64(symbol.selection_range.end_line))
        .bind(to_i64(symbol.selection_range.end_column))
        .execute(&mut *transaction)
        .await?;
    }
    Ok(())
}

async fn load_symbols(
    connection: &mut SqliteConnection,
    source: &IndexedSourceReference,
) -> SymbolStoreResult<Vec<SourceSymbol>> {
    let path = storage_path(&source.relative_path);

    let rows = sqlx::query(
        "SELECT ordinal, name, kind, container_name,
                declaration_start_byte, declaration_end_byte,
                declaration_start_line, declaration_start_column,
                declaration_end_line, declaration_end_column,
                selection_start_byte, selection_end_byte,
                selection_start_line, selection_start_column,
                selection_end_line, selection_end_column
         FROM symbol_index_symbols WHERE path = ?1 ORDER BY ordinal",
    )
    .bind(&path)
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        let kind = row.try_get::<String, _>(2)?;
        Ok((
            to_usize(row.try_get::<i64, _>(0)?),
            row.try_get::<String, _>(1)?,
            kind,
            row.try_get::<Option<String>, _>(3)?,
            symbol_range_from_row(&row, 4)?,
            symbol_range_from_row(&row, 10)?,
        ))
    })
    .fetch_all(&mut *connection)
    .await?;
    rows.into_iter()
        .map(|row| {
            let (ordinal, name, kind, container_name, declaration_range, selection_range) = row;
            let kind = SymbolKind::from_id(&kind)
                .ok_or_else(|| SymbolIndexError::InvalidStoredSymbolKind(kind.clone()))?;
            Ok(SourceSymbol {
                ordinal,
                declaration_range,
                selection_range,
                name,
                kind,
                container_name,
            })
        })
        .collect()
}

fn symbol_range_from_row(row: &sqlx::sqlite::SqliteRow, start: usize) -> sqlx::Result<SymbolRange> {
    Ok(SymbolRange {
        start_byte: to_usize(row.try_get::<i64, _>(start)?),
        end_byte: to_usize(row.try_get::<i64, _>(start + 1)?),
        start_line: to_usize(row.try_get::<i64, _>(start + 2)?),
        start_column: to_usize(row.try_get::<i64, _>(start + 3)?),
        end_line: to_usize(row.try_get::<i64, _>(start + 4)?),
        end_column: to_usize(row.try_get::<i64, _>(start + 5)?),
    })
}

async fn snapshot_from_connection(
    connection: &mut SqliteConnection,
    root_id: &IndexRootId,
) -> SymbolStoreResult<SymbolIndexSnapshot> {
    Ok(SymbolIndexSnapshot {
        root_id: root_id.clone(),
        generation: metadata(connection, "generation")
            .await?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0),
        source_generation: metadata(connection, "source_generation")
            .await?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0),
        indexed_source_count: count(connection, "symbol_index_files").await?,
        indexed_symbol_count: count(connection, "symbol_index_symbols").await?,
        symbol_limit_hit: metadata(connection, "symbol_limit_hit").await?.as_deref() == Some("1"),
    })
}

async fn count(connection: &mut SqliteConnection, table: &str) -> SymbolStoreResult<usize> {
    let query = match table {
        "symbol_index_files" => "SELECT COUNT(*) FROM symbol_index_files",
        "symbol_index_symbols" => "SELECT COUNT(*) FROM symbol_index_symbols",
        _ => {
            return Err(SymbolIndexError::InvalidLimits("unknown symbol-index table").into());
        }
    };
    Ok(to_usize(
        sqlx::query(query)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_one(&mut *connection)
            .await?,
    ))
}

async fn metadata(
    connection: &mut SqliteConnection,
    key: &str,
) -> Result<Option<String>, sqlx::Error> {
    sqlx::query("SELECT value FROM symbol_index_metadata WHERE key = ?1")
        .bind(&key)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_optional(&mut *connection)
        .await
}

async fn set_metadata(
    transaction: &mut SqliteConnection,
    key: &str,
    value: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO symbol_index_metadata(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&key)
    .bind(&value)
    .execute(&mut *transaction)
    .await?;
    Ok(())
}

fn storage_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "/")
}

#[cfg(test)]
#[path = "symbol_store_tests.rs"]
mod tests;

fn to_i64(value: usize) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn to_usize(value: i64) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

fn flag_value(value: bool) -> i64 {
    i64::from(value)
}
