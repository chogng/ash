use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

use ash_state::SqliteDurability;
use ash_state::open_in_memory_database;
use ash_state::open_sqlite_database;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::Transaction;
use rusqlite::params;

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
    Sqlite(rusqlite::Error),
    Domain(CodebaseError),
}

impl From<rusqlite::Error> for SourceStoreError {
    fn from(error: rusqlite::Error) -> Self {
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
    connection: Mutex<Connection>,
}

impl SqliteCodebaseIndexStore {
    pub(crate) fn open(
        storage: &CodebaseStoreStorage,
        root_id: &IndexRootId,
    ) -> Result<Self, CodebaseError> {
        Self::open_inner(storage, root_id).map_err(Into::into)
    }

    fn open_inner(storage: &CodebaseStoreStorage, root_id: &IndexRootId) -> SourceResult<Self> {
        let connection = match storage {
            CodebaseStoreStorage::Memory => open_in_memory_database(SqliteDurability::Rebuildable)?,
            CodebaseStoreStorage::Persistent(path) => {
                open_sqlite_database(path, SqliteDurability::Rebuildable)?
            }
        };
        let store = Self {
            connection: Mutex::new(connection),
        };
        store.initialize(root_id)?;
        Ok(store)
    }

    fn replace_sources(
        &self,
        root_id: &IndexRootId,
        scan: DirScan,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        let transaction = connection.transaction()?;
        transaction.execute("DELETE FROM codebase_chunks_fts", [])?;
        transaction.execute("DELETE FROM codebase_chunks", [])?;
        transaction.execute("DELETE FROM codebase_files", [])?;
        for file in &scan.files {
            insert_file(&transaction, file)?;
        }
        let generation = increment_generation(&transaction)?;
        set_metadata(&transaction, "chunking_policy", &scan.chunking_policy)?;
        set_metadata(
            &transaction,
            "skipped_file_count",
            &scan.skipped_file_count.to_string(),
        )?;
        set_metadata(
            &transaction,
            "file_limit_hit",
            flag_value(scan.file_limit_hit),
        )?;
        set_metadata(
            &transaction,
            "source_bytes_limit_hit",
            flag_value(scan.source_bytes_limit_hit),
        )?;
        let snapshot = snapshot_from_connection(&transaction, root_id, generation)?;
        transaction.commit()?;
        Ok(snapshot)
    }

    fn publish_updates(
        &self,
        root_id: &IndexRootId,
        updates: Vec<FileUpdate>,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        let transaction = connection.transaction()?;
        apply_updates(&transaction, updates)?;
        let generation = increment_generation(&transaction)?;
        let snapshot = snapshot_from_connection(&transaction, root_id, generation)?;
        transaction.commit()?;
        Ok(snapshot)
    }

    fn snapshot(&self, root_id: &IndexRootId) -> SourceResult<CodebaseSnapshot> {
        let connection = self.connection.lock().expect("codebase store poisoned");
        load_snapshot(&connection, root_id)
    }

    fn reconcile_sources(
        &self,
        root_id: &IndexRootId,
        reconciliation: SourceReconciliation,
    ) -> SourceResult<CodebaseSnapshot> {
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        let transaction = connection.transaction()?;
        let generation = metadata(&transaction, "generation")?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        if generation != reconciliation.expected_generation {
            return Err(CodebaseError::storage(
                "source projection changed while preparing reconciliation",
            )
            .into());
        }
        apply_updates(&transaction, reconciliation.updates)?;
        set_metadata(
            &transaction,
            "chunking_policy",
            &reconciliation.chunking_policy,
        )?;
        set_metadata(
            &transaction,
            "skipped_file_count",
            &reconciliation.skipped_file_count.to_string(),
        )?;
        set_metadata(
            &transaction,
            "file_limit_hit",
            flag_value(reconciliation.file_limit_hit),
        )?;
        set_metadata(
            &transaction,
            "source_bytes_limit_hit",
            flag_value(reconciliation.source_bytes_limit_hit),
        )?;
        let generation = increment_generation(&transaction)?;
        let snapshot = snapshot_from_connection(&transaction, root_id, generation)?;
        transaction.commit()?;
        Ok(snapshot)
    }

    // Keep generation, files and any chunk rows in the same SQLite read snapshot.
    fn read_manifest<T>(
        &self,
        root_id: &IndexRootId,
        read: fn(&Connection, &IndexRootId) -> SourceResult<T>,
    ) -> SourceResult<T> {
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        let transaction = connection.transaction()?;
        let result = read(&transaction, root_id)?;
        transaction.commit()?;
        Ok(result)
    }

    fn source_revisions(
        &self,
        paths: &BTreeSet<PathBuf>,
    ) -> SourceResult<BTreeMap<PathBuf, SourceRevision>> {
        let keys: Vec<_> = paths.iter().filter_map(|path| source_key(path)).collect();
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        let transaction = connection.transaction()?;
        let mut revisions = BTreeMap::new();
        for batch in keys.chunks(512) {
            let sql = format!(
                "SELECT path, source_revision FROM codebase_files WHERE path IN ({})",
                vec!["?"; batch.len()].join(",")
            );
            let mut statement = transaction.prepare_cached(&sql)?;
            let mut rows = statement.query(rusqlite::params_from_iter(batch))?;
            while let Some(row) = rows.next()? {
                revisions.insert(
                    PathBuf::from(row.get::<_, String>(0)?),
                    SourceRevision::new(row.get(1)?),
                );
            }
        }
        transaction.commit()?;
        Ok(revisions)
    }

    fn source(&self, relative_path: &Path) -> SourceResult<Option<StoredSource>> {
        let Some(path) = source_key(relative_path) else {
            return Ok(None);
        };
        let connection = self.connection.lock().expect("codebase store poisoned");
        connection
            .prepare_cached(
                "SELECT source_revision, source_bytes FROM codebase_files WHERE path = ?1",
            )?
            .query_row([path], |row| {
                Ok(StoredSource {
                    revision: SourceRevision::new(row.get(0)?),
                    source_bytes: to_usize(row.get::<_, i64>(1)?),
                })
            })
            .optional()
            .map_err(SourceStoreError::from)
    }

    fn has_descendants(&self, relative_path: &Path) -> SourceResult<bool> {
        let connection = self.connection.lock().expect("codebase store poisoned");
        let prefix = relative_path.to_path_buf();
        let mut statement = connection.prepare("SELECT path FROM codebase_files")?;
        let paths = statement.query_map([], |row| row.get::<_, String>(0))?;
        for path in paths {
            if PathBuf::from(path?).starts_with(&prefix) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn search(
        &self,
        root_id: &IndexRootId,
        expression: &str,
        result_limit: usize,
    ) -> SourceResult<Vec<SearchHit>> {
        let connection = self.connection.lock().expect("codebase store poisoned");
        let mut statement = connection.prepare(
            "SELECT c.path, c.source_revision, c.chunk_key, c.content_hash, c.language, \
                    c.start_byte, c.end_byte, c.start_line, c.end_line_exclusive, c.content, \
                    bm25(codebase_chunks_fts) \
             FROM codebase_chunks_fts \
             JOIN codebase_chunks c ON c.rowid = codebase_chunks_fts.chunk_rowid \
             WHERE codebase_chunks_fts MATCH ?1 \
             ORDER BY bm25(codebase_chunks_fts), c.path, c.ordinal \
             LIMIT ?2",
        )?;
        let rows = statement.query_map(params![expression, to_i64(result_limit)], |row| {
            let rank = row.get::<_, f64>(10)?;
            Ok(SearchHit {
                reference: ChunkReference {
                    root_id: root_id.clone(),
                    relative_path: PathBuf::from(row.get::<_, String>(0)?),
                    source_revision: SourceRevision::new(row.get(1)?),
                    key: ChunkKey::new(row.get(2)?),
                    content_hash: ChunkContentHash::new(row.get(3)?),
                    span: ChunkSpan {
                        start_byte: to_usize(row.get::<_, i64>(5)?),
                        end_byte: to_usize(row.get::<_, i64>(6)?),
                        start_line: to_usize(row.get::<_, i64>(7)?),
                        end_line_exclusive: to_usize(row.get::<_, i64>(8)?),
                    },
                },
                language: crate::read_language_id(&row.get::<_, String>(4)?)?,
                content: row.get(9)?,
                score: -rank,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(SourceStoreError::from)
    }

    fn initialize(&self, root_id: &IndexRootId) -> SourceResult<()> {
        let mut connection = self.connection.lock().expect("codebase store poisoned");
        create_schema(&connection)?;
        let stored_root = metadata(&connection, "root_id")?;
        if stored_root
            .as_deref()
            .is_some_and(|stored| stored != root_id.as_str())
        {
            return Err(CodebaseError::StorageRootMismatch.into());
        }
        let stored_schema = metadata(&connection, "schema_version")?;
        let stored_chunker = metadata(&connection, "chunker_version")?;
        if stored_schema
            .as_deref()
            .is_some_and(|stored| stored != SCHEMA_VERSION)
            || stored_chunker
                .as_deref()
                .is_some_and(|stored| stored != CHUNKER_VERSION)
        {
            reset_projection(&mut connection)?;
        }
        let transaction = connection.transaction()?;
        set_metadata(&transaction, "root_id", root_id.as_str())?;
        set_metadata(&transaction, "schema_version", SCHEMA_VERSION)?;
        set_metadata(&transaction, "chunker_version", CHUNKER_VERSION)?;
        if metadata(&transaction, "generation")?.is_none() {
            set_metadata(&transaction, "generation", "0")?;
        }
        transaction.commit()?;
        Ok(())
    }
}

impl CodebaseIndexStore for SqliteCodebaseIndexStore {
    fn reconcile_sources(
        &self,
        root_id: &IndexRootId,
        reconciliation: SourceReconciliation,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::reconcile_sources(self, root_id, reconciliation)
            .map_err(Into::into)
    }
    fn replace_sources(
        &self,
        root_id: &IndexRootId,
        scan: DirScan,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::replace_sources(self, root_id, scan).map_err(Into::into)
    }

    fn publish_updates(
        &self,
        root_id: &IndexRootId,
        updates: Vec<FileUpdate>,
    ) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::publish_updates(self, root_id, updates).map_err(Into::into)
    }

    fn snapshot(&self, root_id: &IndexRootId) -> Result<CodebaseSnapshot, CodebaseError> {
        SqliteCodebaseIndexStore::snapshot(self, root_id).map_err(Into::into)
    }

    fn source_manifest(
        &self,
        root_id: &IndexRootId,
    ) -> Result<CodebaseSourceManifest, CodebaseError> {
        self.read_manifest(root_id, load_source_manifest)
            .map_err(Into::into)
    }

    fn manifest(&self, root_id: &IndexRootId) -> Result<CodebaseManifest, CodebaseError> {
        self.read_manifest(root_id, load_manifest)
            .map_err(Into::into)
    }

    fn source_revisions(
        &self,
        paths: &BTreeSet<PathBuf>,
    ) -> Result<BTreeMap<PathBuf, SourceRevision>, CodebaseError> {
        SqliteCodebaseIndexStore::source_revisions(self, paths).map_err(Into::into)
    }

    fn source(&self, relative_path: &Path) -> Result<Option<StoredSource>, CodebaseError> {
        SqliteCodebaseIndexStore::source(self, relative_path).map_err(Into::into)
    }

    fn has_descendants(&self, relative_path: &Path) -> Result<bool, CodebaseError> {
        SqliteCodebaseIndexStore::has_descendants(self, relative_path).map_err(Into::into)
    }

    fn chunks_at_lines(
        &self,
        root_id: &IndexRootId,
        lines: &[(PathBuf, usize)],
    ) -> Result<Vec<SearchHit>, CodebaseError> {
        let connection = self.connection.lock().expect("codebase store poisoned");
        let mut statement = connection.prepare_cached(
            "SELECT path, source_revision, chunk_key, content_hash, language, start_byte, end_byte, start_line, end_line_exclusive, content FROM codebase_chunks WHERE path = ?1 AND start_line <= ?2 AND end_line_exclusive > ?2 ORDER BY ordinal"
        ).map_err(CodebaseError::storage)?;
        let mut hits = std::collections::BTreeMap::new();
        for (path, line) in lines {
            if *line == 0 {
                continue;
            }
            let rows = statement
                .query_map(params![storage_path(path), to_i64(line - 1)], |row| {
                    Ok(SearchHit {
                        reference: ChunkReference {
                            root_id: root_id.clone(),
                            relative_path: PathBuf::from(row.get::<_, String>(0)?),
                            source_revision: SourceRevision::new(row.get(1)?),
                            key: ChunkKey::new(row.get(2)?),
                            content_hash: ChunkContentHash::new(row.get(3)?),
                            span: ChunkSpan {
                                start_byte: to_usize(row.get::<_, i64>(5)?),
                                end_byte: to_usize(row.get::<_, i64>(6)?),
                                start_line: to_usize(row.get::<_, i64>(7)?),
                                end_line_exclusive: to_usize(row.get::<_, i64>(8)?),
                            },
                        },
                        language: crate::read_language_id(&row.get::<_, String>(4)?)?,
                        content: row.get(9)?,
                        score: 1.0,
                    })
                })
                .map_err(CodebaseError::storage)?;
            for hit in rows {
                let hit = hit.map_err(CodebaseError::storage)?;
                hits.insert(hit.reference.clone(), hit);
            }
        }
        Ok(hits.into_values().collect())
    }

    fn search(
        &self,
        root_id: &IndexRootId,
        expression: &str,
        result_limit: usize,
    ) -> Result<Vec<SearchHit>, CodebaseError> {
        SqliteCodebaseIndexStore::search(self, root_id, expression, result_limit)
            .map_err(Into::into)
    }
}

fn create_schema(connection: &Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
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
}

fn reset_projection(connection: &mut Connection) -> rusqlite::Result<()> {
    connection.execute_batch(
        "DROP TABLE IF EXISTS codebase_chunks_fts;
         DROP TABLE IF EXISTS codebase_chunks;
         DROP TABLE IF EXISTS codebase_files;
         DROP TABLE IF EXISTS codebase_metadata;",
    )?;
    create_schema(connection)
}

fn apply_updates(transaction: &Transaction<'_>, updates: Vec<FileUpdate>) -> rusqlite::Result<()> {
    if updates.is_empty() {
        return Ok(());
    }
    // FTS5's chunk_rowid column is unindexed. Delete all touched paths in one pass,
    // rather than rescanning the entire virtual table for every file in a large edit.
    transaction.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS codebase_changed_paths(path TEXT PRIMARY KEY); \
        DELETE FROM codebase_changed_paths;",
    )?;
    {
        let mut statement =
            transaction.prepare_cached("INSERT INTO codebase_changed_paths(path) VALUES (?1)")?;
        for update in &updates {
            let path = match update {
                FileUpdate::Remove(path) => path,
                FileUpdate::Upsert(file) => &file.relative_path,
            };
            statement.execute([storage_path(path)])?;
        }
    }
    transaction.execute(
        "DELETE FROM codebase_chunks_fts WHERE chunk_rowid IN (\
        SELECT c.rowid FROM codebase_chunks c JOIN codebase_changed_paths p ON c.path = p.path)",
        [],
    )?;
    transaction.execute(
        "DELETE FROM codebase_chunks WHERE path IN (SELECT path FROM codebase_changed_paths)",
        [],
    )?;
    transaction.execute(
        "DELETE FROM codebase_files WHERE path IN (SELECT path FROM codebase_changed_paths)",
        [],
    )?;
    for update in updates {
        if let FileUpdate::Upsert(file) = update {
            insert_file(transaction, &file)?;
        }
    }
    transaction.execute("DELETE FROM codebase_changed_paths", [])?;
    Ok(())
}

fn insert_file(transaction: &Transaction<'_>, file: &PreparedFile) -> rusqlite::Result<()> {
    let path = storage_path(&file.relative_path);
    let mut file_insert = transaction.prepare_cached(
        "INSERT INTO codebase_files(
             path, source_revision, language, source_bytes, chunk_count, chunk_limit_hit
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    file_insert.execute(params![
        path,
        file.source_revision.as_str(),
        file.language.as_str(),
        to_i64(file.source_bytes),
        to_i64(file.chunks.len()),
        flag_value(file.chunk_limit_hit),
    ])?;
    // A projection contains many rows with the same statement shape. Retain one prepared
    // statement per shape across both chunk iterations and successive source files.
    let mut chunk_insert = transaction.prepare_cached(
        "INSERT INTO codebase_chunks(
                 path, ordinal, source_revision, chunk_key, content_hash, language,
                 start_byte, end_byte, start_line, end_line_exclusive, content
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
    )?;
    let mut fts_insert = transaction.prepare_cached(
        "INSERT INTO codebase_chunks_fts(path, content, chunk_rowid) VALUES (?1, ?2, ?3)",
    )?;
    for (ordinal, chunk) in file.chunks.iter().enumerate() {
        chunk_insert.execute(params![
            path,
            to_i64(ordinal),
            file.source_revision.as_str(),
            chunk.key.as_str(),
            chunk.content_hash.as_str(),
            file.language.as_str(),
            to_i64(chunk.span.start_byte),
            to_i64(chunk.span.end_byte),
            to_i64(chunk.span.start_line),
            to_i64(chunk.span.end_line_exclusive),
            chunk.content,
        ])?;
        let rowid = transaction.last_insert_rowid();
        fts_insert.execute(params![path, chunk.content, rowid])?;
    }
    Ok(())
}

pub(crate) fn load_snapshot(
    connection: &Connection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseSnapshot> {
    let generation = metadata(connection, "generation")?
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);
    snapshot_from_connection(connection, root_id, generation)
}

fn snapshot_from_connection(
    connection: &Connection,
    root_id: &IndexRootId,
    generation: u64,
) -> SourceResult<CodebaseSnapshot> {
    let (file_count, source_bytes) = connection.query_row(
        "SELECT COUNT(*), COALESCE(SUM(source_bytes), 0) FROM codebase_files",
        [],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
    )?;
    let chunk_count = connection.query_row("SELECT COUNT(*) FROM codebase_chunks", [], |row| {
        row.get::<_, i64>(0)
    })?;
    let truncated_file_count = connection.query_row(
        "SELECT COUNT(*) FROM codebase_files WHERE chunk_limit_hit = 1",
        [],
        |row| row.get::<_, i64>(0),
    )?;
    Ok(CodebaseSnapshot {
        chunking_policy: metadata(connection, "chunking_policy")?,
        root_id: root_id.clone(),
        generation,
        indexed_file_count: to_usize(file_count),
        indexed_chunk_count: to_usize(chunk_count),
        indexed_source_bytes: to_usize(source_bytes),
        skipped_file_count: metadata(connection, "skipped_file_count")?
            .and_then(|value| value.parse().ok())
            .unwrap_or(0),
        truncated_file_count: to_usize(truncated_file_count),
        file_limit_hit: metadata_flag(connection, "file_limit_hit")?,
        source_bytes_limit_hit: metadata_flag(connection, "source_bytes_limit_hit")?,
    })
}

fn increment_generation(transaction: &Transaction<'_>) -> rusqlite::Result<u64> {
    let generation = metadata(transaction, "generation")?
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0)
        .saturating_add(1);
    set_metadata(transaction, "generation", &generation.to_string())?;
    Ok(generation)
}

fn metadata(connection: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    connection
        .query_row(
            "SELECT value FROM codebase_metadata WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()
}

fn set_metadata(connection: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO codebase_metadata(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

fn metadata_flag(connection: &Connection, key: &str) -> rusqlite::Result<bool> {
    metadata(connection, key).map(|value| value.as_deref() == Some("1"))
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
