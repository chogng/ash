use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;

use ash_codebase::CHUNKER_VERSION;
use ash_codebase::ChunkContentHash;
use ash_codebase::ChunkKey;
use ash_codebase::ChunkReference;
use ash_codebase::ChunkSpan;
use ash_codebase::CodebaseError;
use ash_codebase::CodebaseIndexStore;
use ash_codebase::CodebaseManifest;
use ash_codebase::CodebaseSnapshot;
use ash_codebase::CodebaseSourceManifest;
use ash_codebase::DirScan;
use ash_codebase::FileUpdate;
use ash_codebase::IndexRootId;
use ash_codebase::PreparedFile;
use ash_codebase::SearchHit;
use ash_codebase::SourceReconciliation;
use ash_codebase::SourceRevision;
use ash_codebase::StoredSource;

use crate::CodebaseStoreStorage;
use crate::source_manifest::load_manifest;
use crate::source_manifest::load_source_manifest;

const SCHEMA_VERSION: &str = "2";

pub(crate) type SourceResult<T> = Result<T, SourceStoreError>;

pub(crate) enum SourceStoreError {
    Sqlite(sqlx::Error),
    Domain(CodebaseError),
}

impl From<sqlx::Error> for SourceStoreError {
    fn from(error: sqlx::Error) -> Self {
        Self::Sqlite(error)
    }
}

impl From<CodebaseError> for SourceStoreError {
    fn from(error: CodebaseError) -> Self {
        Self::Domain(error)
    }
}

impl From<String> for SourceStoreError {
    fn from(error: String) -> Self {
        Self::Domain(CodebaseError::storage(error))
    }
}

impl From<SourceStoreError> for CodebaseError {
    fn from(error: SourceStoreError) -> Self {
        match error {
            SourceStoreError::Sqlite(error) => CodebaseError::storage(error),
            SourceStoreError::Domain(error) => error,
        }
    }
}

pub(crate) struct SqliteCodebaseIndexStore {
    connection: ash_sqlite::Database,
}

impl SqliteCodebaseIndexStore {
    pub(crate) async fn open(
        storage: &CodebaseStoreStorage,
        root_id: &IndexRootId,
    ) -> Result<Self, CodebaseError> {
        Self::open_inner(storage, root_id).await.map_err(Into::into)
    }

    async fn open_inner(
        storage: &CodebaseStoreStorage,
        root_id: &IndexRootId,
    ) -> SourceResult<Self> {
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

    async fn replace_sources(
        &self,
        root_id: &IndexRootId,
        scan: DirScan,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        sqlx::query("DELETE FROM codebase_chunks_fts")
            .execute(&mut *transaction)
            .await?;
        sqlx::query("DELETE FROM codebase_chunks")
            .execute(&mut *transaction)
            .await?;
        sqlx::query("DELETE FROM codebase_files")
            .execute(&mut *transaction)
            .await?;
        for file in &scan.files {
            insert_file(&mut transaction, file).await?;
        }
        let generation = increment_generation(&mut transaction).await?;
        set_metadata(&mut transaction, "chunking_policy", &scan.chunking_policy).await?;
        set_metadata(
            &mut transaction,
            "skipped_file_count",
            &scan.skipped_file_count.to_string(),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "file_limit_hit",
            flag_value(scan.file_limit_hit),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "source_bytes_limit_hit",
            flag_value(scan.source_bytes_limit_hit),
        )
        .await?;
        let snapshot = snapshot_from_connection(&mut transaction, root_id, generation).await?;
        transaction.commit().await?;
        Ok(snapshot)
    }

    async fn publish_updates(
        &self,
        root_id: &IndexRootId,
        updates: Vec<FileUpdate>,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        apply_updates(&mut transaction, updates).await?;
        let generation = increment_generation(&mut transaction).await?;
        let snapshot = snapshot_from_connection(&mut transaction, root_id, generation).await?;
        transaction.commit().await?;
        Ok(snapshot)
    }

    async fn snapshot(&self, root_id: &IndexRootId) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().await;
        load_snapshot(&mut connection, root_id).await
    }

    async fn reconcile_sources(
        &self,
        root_id: &IndexRootId,
        reconciliation: SourceReconciliation,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        let generation = metadata(&mut transaction, "generation")
            .await?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        if generation != reconciliation.expected_generation {
            return Err(CodebaseError::storage(
                "source projection changed while preparing reconciliation",
            )
            .into());
        }
        apply_updates(&mut transaction, reconciliation.updates).await?;
        set_metadata(
            &mut transaction,
            "chunking_policy",
            &reconciliation.chunking_policy,
        )
        .await?;
        set_metadata(
            &mut transaction,
            "skipped_file_count",
            &reconciliation.skipped_file_count.to_string(),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "file_limit_hit",
            flag_value(reconciliation.file_limit_hit),
        )
        .await?;
        set_metadata(
            &mut transaction,
            "source_bytes_limit_hit",
            flag_value(reconciliation.source_bytes_limit_hit),
        )
        .await?;
        let generation = increment_generation(&mut transaction).await?;
        let snapshot = snapshot_from_connection(&mut transaction, root_id, generation).await?;
        transaction.commit().await?;
        Ok(snapshot)
    }

    // Keep generation, files and any chunk rows in the same SQLite read snapshot.
    async fn read_manifest<T>(
        &self,
        root_id: &IndexRootId,
        read: impl AsyncFnOnce(&mut SqliteConnection, &IndexRootId) -> SourceResult<T>,
    ) -> SourceResult<T> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        let result = read(&mut transaction, root_id).await?;
        transaction.commit().await?;
        Ok(result)
    }

    async fn source_revisions(
        &self,
        paths: &BTreeSet<PathBuf>,
    ) -> SourceResult<BTreeMap<PathBuf, SourceRevision>> {
        let keys: Vec<_> = paths.iter().filter_map(|path| source_key(path)).collect();
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await?;
        let mut revisions = BTreeMap::new();
        for batch in keys.chunks(512) {
            let sql = format!(
                "SELECT path, source_revision FROM codebase_files WHERE path IN ({})",
                vec!["?"; batch.len()].join(",")
            );
            let mut query = sqlx::query(sqlx::AssertSqlSafe(sql));
            for key in batch {
                query = query.bind(key);
            }
            for row in query.fetch_all(&mut *transaction).await? {
                revisions.insert(
                    PathBuf::from(row.try_get::<String, _>(0)?),
                    SourceRevision::new(row.try_get(1)?),
                );
            }
        }
        transaction.commit().await?;
        Ok(revisions)
    }

    async fn source(&self, relative_path: &Path) -> SourceResult<Option<StoredSource>> {
        let Some(path) = source_key(relative_path) else {
            return Ok(None);
        };
        let mut connection = self.connection.lock().await;
        sqlx::query("SELECT source_revision, source_bytes FROM codebase_files WHERE path = ?1")
            .bind(&path)
            .try_map(|row: sqlx::sqlite::SqliteRow| {
                Ok(StoredSource {
                    revision: SourceRevision::new(row.try_get(0)?),
                    source_bytes: to_usize(row.try_get::<i64, _>(1)?),
                })
            })
            .fetch_optional(&mut *connection)
            .await
            .map_err(SourceStoreError::from)
    }

    async fn has_descendants(&self, relative_path: &Path) -> SourceResult<bool> {
        let mut connection = self.connection.lock().await;
        let prefix = relative_path.to_path_buf();

        let paths = sqlx::query("SELECT path FROM codebase_files")
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            .fetch_all(&mut *connection)
            .await?;
        for path in paths {
            if PathBuf::from(path).starts_with(&prefix) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    async fn search(
        &self,
        root_id: &IndexRootId,
        expression: &str,
        result_limit: usize,
    ) -> SourceResult<Vec<SearchHit>> {
        let mut connection = self.connection.lock().await;

        let rows = sqlx::query(
            "SELECT c.path, c.source_revision, c.chunk_key, c.content_hash, c.language, \
                    c.start_byte, c.end_byte, c.start_line, c.end_line_exclusive, c.content, \
                    bm25(codebase_chunks_fts) \
             FROM codebase_chunks_fts \
             JOIN codebase_chunks c ON c.rowid = codebase_chunks_fts.chunk_rowid \
             WHERE codebase_chunks_fts MATCH ?1 \
             ORDER BY bm25(codebase_chunks_fts), c.path, c.ordinal \
             LIMIT ?2",
        )
        .bind(&expression)
        .bind(to_i64(result_limit))
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            let rank = row.try_get::<f64, _>(10)?;
            Ok(SearchHit {
                reference: ChunkReference {
                    root_id: root_id.clone(),
                    relative_path: PathBuf::from(row.try_get::<String, _>(0)?),
                    source_revision: SourceRevision::new(row.try_get(1)?),
                    key: ChunkKey::new(row.try_get(2)?),
                    content_hash: ChunkContentHash::new(row.try_get(3)?),
                    span: ChunkSpan {
                        start_byte: to_usize(row.try_get::<i64, _>(5)?),
                        end_byte: to_usize(row.try_get::<i64, _>(6)?),
                        start_line: to_usize(row.try_get::<i64, _>(7)?),
                        end_line_exclusive: to_usize(row.try_get::<i64, _>(8)?),
                    },
                },
                language: crate::read_language_id(&row.try_get::<String, _>(4)?)?,
                content: row.try_get(9)?,
                score: -rank,
            })
        })
        .fetch_all(&mut *connection)
        .await?;
        Ok(rows)
    }

    async fn initialize(&self, root_id: &IndexRootId) -> SourceResult<()> {
        let mut connection = self.connection.lock().await;
        create_schema(&mut connection).await?;
        let stored_root = metadata(&mut connection, "root_id").await?;
        if stored_root
            .as_deref()
            .is_some_and(|stored| stored != root_id.as_str())
        {
            return Err(CodebaseError::StorageRootMismatch.into());
        }
        let stored_schema = metadata(&mut connection, "schema_version").await?;
        let stored_chunker = metadata(&mut connection, "chunker_version").await?;
        if stored_schema
            .as_deref()
            .is_some_and(|stored| stored != SCHEMA_VERSION)
            || stored_chunker
                .as_deref()
                .is_some_and(|stored| stored != CHUNKER_VERSION)
        {
            reset_projection(&mut connection).await?;
        }
        let mut transaction = connection.begin().await?;
        set_metadata(&mut transaction, "root_id", root_id.as_str()).await?;
        set_metadata(&mut transaction, "schema_version", SCHEMA_VERSION).await?;
        set_metadata(&mut transaction, "chunker_version", CHUNKER_VERSION).await?;
        if metadata(&mut transaction, "generation").await?.is_none() {
            set_metadata(&mut transaction, "generation", "0").await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}

#[async_trait::async_trait]
impl CodebaseIndexStore for SqliteCodebaseIndexStore {
    async fn reconcile_sources(
        &self,
        root_id: &IndexRootId,
        reconciliation: SourceReconciliation,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::reconcile_sources(self, root_id, reconciliation)
            .await
            .map_err(Into::into)
    }
    async fn replace_sources(
        &self,
        root_id: &IndexRootId,
        scan: DirScan,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::replace_sources(self, root_id, scan)
            .await
            .map_err(Into::into)
    }

    async fn publish_updates(
        &self,
        root_id: &IndexRootId,
        updates: Vec<FileUpdate>,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::publish_updates(self, root_id, updates)
            .await
            .map_err(Into::into)
    }

    async fn snapshot(&self, root_id: &IndexRootId) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::snapshot(self, root_id)
            .await
            .map_err(Into::into)
    }

    async fn source_manifest(
        &self,
        root_id: &IndexRootId,
    ) -> Result<CodebaseSourceManifest, CodebaseError> {
        self.read_manifest(root_id, load_source_manifest)
            .await
            .map_err(Into::into)
    }

    async fn manifest(&self, root_id: &IndexRootId) -> Result<CodebaseManifest, CodebaseError> {
        self.read_manifest(root_id, load_manifest)
            .await
            .map_err(Into::into)
    }

    async fn source_revisions(
        &self,
        paths: &BTreeSet<PathBuf>,
    ) -> Result<BTreeMap<PathBuf, SourceRevision>, CodebaseError> {
        SqliteCodebaseIndexStore::source_revisions(self, paths)
            .await
            .map_err(Into::into)
    }

    async fn source(&self, relative_path: &Path) -> Result<Option<StoredSource>, CodebaseError> {
        SqliteCodebaseIndexStore::source(self, relative_path)
            .await
            .map_err(Into::into)
    }

    async fn has_descendants(&self, relative_path: &Path) -> Result<bool, CodebaseError> {
        SqliteCodebaseIndexStore::has_descendants(self, relative_path)
            .await
            .map_err(Into::into)
    }

    async fn chunks_at_lines(
        &self,
        root_id: &IndexRootId,
        lines: &[(PathBuf, usize)],
    ) -> Result<Vec<SearchHit>, CodebaseError> {
        let mut connection = self.connection.lock().await;

        let mut hits = std::collections::BTreeMap::new();
        for (path, line) in lines {
            if *line == 0 {
                continue;
            }
            let rows = sqlx::query(
                    "SELECT path, source_revision, chunk_key, content_hash, language, start_byte, end_byte, start_line, end_line_exclusive, content FROM codebase_chunks WHERE path = ?1 AND start_line <= ?2 AND end_line_exclusive > ?2 ORDER BY ordinal",
                ).bind(storage_path(path)).bind(to_i64(line - 1)).try_map(|row:sqlx::sqlite::SqliteRow| {
                    Ok(SearchHit {
                        reference: ChunkReference {
                            root_id: root_id.clone(),
                            relative_path: PathBuf::from(row.try_get::<String,_>(0)?),
                            source_revision: SourceRevision::new(row.try_get(1)?),
                            key: ChunkKey::new(row.try_get(2)?),
                            content_hash: ChunkContentHash::new(row.try_get(3)?),
                            span: ChunkSpan {
                                start_byte: to_usize(row.try_get::<i64,_>(5)?),
                                end_byte: to_usize(row.try_get::<i64,_>(6)?),
                                start_line: to_usize(row.try_get::<i64,_>(7)?),
                                end_line_exclusive: to_usize(row.try_get::<i64,_>(8)?),
                            },
                        },
                        language: crate::read_language_id(&row.try_get::<String,_>(4)?)?,
                        content: row.try_get(9)?,
                        score: 1.0,
                    })
                }).fetch_all(&mut *connection).await
                .map_err(CodebaseError::storage)?;
            for hit in rows {
                hits.insert(hit.reference.clone(), hit);
            }
        }
        Ok(hits.into_values().collect())
    }

    async fn search(
        &self,
        root_id: &IndexRootId,
        expression: &str,
        result_limit: usize,
    ) -> Result<Vec<SearchHit>, CodebaseError> {
        SqliteCodebaseIndexStore::search(self, root_id, expression, result_limit)
            .await
            .map_err(Into::into)
    }
}

async fn create_schema(connection: &mut SqliteConnection) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS codebase_metadata (
             key TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS codebase_files (
             path TEXT PRIMARY KEY,
             source_revision TEXT NOT NULL,
             language TEXT NOT NULL,
             source_bytes INTEGER NOT NULL,
             chunk_count INTEGER NOT NULL,
             chunk_limit_hit INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS codebase_chunks (
             rowid INTEGER PRIMARY KEY,
             path TEXT NOT NULL REFERENCES codebase_files(path) ON DELETE CASCADE,
             ordinal INTEGER NOT NULL,
             source_revision TEXT NOT NULL,
             chunk_key TEXT NOT NULL,
             content_hash TEXT NOT NULL,
             language TEXT NOT NULL,
             start_byte INTEGER NOT NULL,
             end_byte INTEGER NOT NULL,
             start_line INTEGER NOT NULL,
             end_line_exclusive INTEGER NOT NULL,
             content TEXT NOT NULL,
             UNIQUE(path, ordinal)
         );
         CREATE INDEX IF NOT EXISTS codebase_chunks_key ON codebase_chunks(chunk_key);
         CREATE VIRTUAL TABLE IF NOT EXISTS codebase_chunks_fts USING fts5(
             path,
             content,
             chunk_rowid UNINDEXED,
             tokenize = 'unicode61'
         );",
    )
    .execute(&mut *connection)
    .await
    .map(|_| ())
}

async fn reset_projection(connection: &mut SqliteConnection) -> sqlx::Result<()> {
    sqlx::raw_sql(
        "DROP TABLE IF EXISTS codebase_chunks_fts;
         DROP TABLE IF EXISTS codebase_chunks;
         DROP TABLE IF EXISTS codebase_files;
         DROP TABLE IF EXISTS codebase_metadata;",
    )
    .execute(&mut *connection)
    .await
    .map(|_| ())?;
    create_schema(connection).await
}

async fn apply_updates(
    transaction: &mut SqliteConnection,
    updates: Vec<FileUpdate>,
) -> sqlx::Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    // FTS5's chunk_rowid column is unindexed. Delete all touched paths in one pass,
    // rather than rescanning the entire virtual table for every file in a large edit.
    sqlx::raw_sql(
        "CREATE TEMP TABLE IF NOT EXISTS codebase_changed_paths(path TEXT PRIMARY KEY); \
        DELETE FROM codebase_changed_paths;",
    )
    .execute(&mut *transaction)
    .await
    .map(|_| ())?;
    {
        for update in &updates {
            let path = match update {
                FileUpdate::Remove(path) => path,
                FileUpdate::Upsert(file) => &file.relative_path,
            };
            sqlx::query("INSERT INTO codebase_changed_paths(path) VALUES (?1)")
                .bind(storage_path(path))
                .execute(&mut *transaction)
                .await?;
        }
    }
    sqlx::query(
        "DELETE FROM codebase_chunks_fts WHERE chunk_rowid IN (\
        SELECT c.rowid FROM codebase_chunks c JOIN codebase_changed_paths p ON c.path = p.path)",
    )
    .execute(&mut *transaction)
    .await?;
    sqlx::query(
        "DELETE FROM codebase_chunks WHERE path IN (SELECT path FROM codebase_changed_paths)",
    )
    .execute(&mut *transaction)
    .await?;
    sqlx::query(
        "DELETE FROM codebase_files WHERE path IN (SELECT path FROM codebase_changed_paths)",
    )
    .execute(&mut *transaction)
    .await?;
    for update in updates {
        if let FileUpdate::Upsert(file) = update {
            insert_file(transaction, &file).await?;
        }
    }
    sqlx::query("DELETE FROM codebase_changed_paths")
        .execute(&mut *transaction)
        .await?;
    Ok(())
}

async fn insert_file(transaction: &mut SqliteConnection, file: &PreparedFile) -> sqlx::Result<()> {
    let path = storage_path(&file.relative_path);

    sqlx::query(
        "INSERT INTO codebase_files(
             path, source_revision, language, source_bytes, chunk_count, chunk_limit_hit
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(&path)
    .bind(file.source_revision.as_str())
    .bind(file.language.as_str())
    .bind(to_i64(file.source_bytes))
    .bind(to_i64(file.chunks.len()))
    .bind(flag_value(file.chunk_limit_hit))
    .execute(&mut *transaction)
    .await?;
    // A projection contains many rows with the same statement shape. Retain one prepared
    // statement per shape across both chunk iterations and successive source files.

    for (ordinal, chunk) in file.chunks.iter().enumerate() {
        let rowid = sqlx::query(
            "INSERT INTO codebase_chunks(
                 path, ordinal, source_revision, chunk_key, content_hash, language,
                 start_byte, end_byte, start_line, end_line_exclusive, content
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        )
        .bind(&path)
        .bind(to_i64(ordinal))
        .bind(file.source_revision.as_str())
        .bind(chunk.key.as_str())
        .bind(chunk.content_hash.as_str())
        .bind(file.language.as_str())
        .bind(to_i64(chunk.span.start_byte))
        .bind(to_i64(chunk.span.end_byte))
        .bind(to_i64(chunk.span.start_line))
        .bind(to_i64(chunk.span.end_line_exclusive))
        .bind(&chunk.content)
        .execute(&mut *transaction)
        .await?
        .last_insert_rowid();

        sqlx::query(
            "INSERT INTO codebase_chunks_fts(path, content, chunk_rowid) VALUES (?1, ?2, ?3)",
        )
        .bind(&path)
        .bind(&chunk.content)
        .bind(&rowid)
        .execute(&mut *transaction)
        .await?;
    }
    Ok(())
}

pub(crate) async fn load_snapshot(
    connection: &mut SqliteConnection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseSnapshot> {
    let generation = metadata(connection, "generation")
        .await?
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    snapshot_from_connection(connection, root_id, generation).await
}

async fn snapshot_from_connection(
    connection: &mut SqliteConnection,
    root_id: &IndexRootId,
    generation: u64,
) -> SourceResult<CodebaseSnapshot> {
    let (file_count, source_bytes) =
        sqlx::query("SELECT COUNT(*), COALESCE(SUM(source_bytes), 0) FROM codebase_files")
            .try_map(|row: sqlx::sqlite::SqliteRow| {
                Ok((row.try_get::<i64, _>(0)?, row.try_get::<i64, _>(1)?))
            })
            .fetch_one(&mut *connection)
            .await?;
    let chunk_count = sqlx::query("SELECT COUNT(*) FROM codebase_chunks")
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
        .fetch_one(&mut *connection)
        .await?;
    let truncated_file_count =
        sqlx::query("SELECT COUNT(*) FROM codebase_files WHERE chunk_limit_hit = 1")
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_one(&mut *connection)
            .await?;
    Ok(CodebaseSnapshot {
        chunking_policy: metadata(connection, "chunking_policy").await?,
        root_id: root_id.clone(),
        generation,
        indexed_file_count: to_usize(file_count),
        indexed_chunk_count: to_usize(chunk_count),
        indexed_source_bytes: to_usize(source_bytes),
        skipped_file_count: metadata(connection, "skipped_file_count")
            .await?
            .and_then(|value| value.parse().ok())
            .unwrap_or(0),
        truncated_file_count: to_usize(truncated_file_count),
        file_limit_hit: metadata_flag(connection, "file_limit_hit").await?,
        source_bytes_limit_hit: metadata_flag(connection, "source_bytes_limit_hit").await?,
    })
}

async fn increment_generation(transaction: &mut SqliteConnection) -> sqlx::Result<u64> {
    let generation = metadata(transaction, "generation")
        .await?
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0)
        .saturating_add(1);
    set_metadata(transaction, "generation", &generation.to_string()).await?;
    Ok(generation)
}

async fn metadata(connection: &mut SqliteConnection, key: &str) -> sqlx::Result<Option<String>> {
    sqlx::query("SELECT value FROM codebase_metadata WHERE key = ?1")
        .bind(&key)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_optional(&mut *connection)
        .await
}

async fn set_metadata(
    connection: &mut SqliteConnection,
    key: &str,
    value: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO codebase_metadata(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(&key)
    .bind(&value)
    .execute(&mut *connection)
    .await?;
    Ok(())
}

async fn metadata_flag(connection: &mut SqliteConnection, key: &str) -> sqlx::Result<bool> {
    metadata(connection, key)
        .await
        .map(|value| value.as_deref() == Some("1"))
}

fn flag_value(value: bool) -> &'static str {
    if value { "1" } else { "0" }
}

// Scans only admit UTF-8 paths. Avoid lossy matches and normalize redundant separators
// so SQL lookups have the same equality semantics as Path.
fn source_key(relative_path: &Path) -> Option<String> {
    relative_path.to_str()?;
    let normalized: PathBuf = relative_path.components().collect();
    Some(storage_path(&normalized))
}

fn storage_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace(std::path::MAIN_SEPARATOR, "/")
}

fn to_i64(value: usize) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

pub(crate) fn to_usize(value: i64) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

#[cfg(test)]
#[path = "source_store_tests.rs"]
mod tests;
