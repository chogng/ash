use sqlx::Row;
use sqlx::SqliteConnection;
use std::path::PathBuf;

use crate::source::SourceResult;
use crate::source::load_snapshot;
use crate::source::to_usize;
use ash_codebase::ChunkContentHash;
use ash_codebase::ChunkKey;
use ash_codebase::ChunkReference;
use ash_codebase::ChunkSpan;
use ash_codebase::CodebaseManifest;
use ash_codebase::CodebaseSourceManifest;
use ash_codebase::IndexRootId;
use ash_codebase::IndexedChunkReference;
use ash_codebase::IndexedSourceReference;
use ash_codebase::SourceRevision;

pub(crate) async fn load_source_manifest(
    connection: &mut SqliteConnection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseSourceManifest> {
    let snapshot = load_snapshot(connection, root_id).await?;

    let sources = sqlx::query(
        "SELECT path, source_revision, language, source_bytes
         FROM codebase_files ORDER BY path",
    )
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok(IndexedSourceReference {
            root_id: root_id.clone(),
            relative_path: PathBuf::from(row.try_get::<String, _>(0)?),
            source_revision: SourceRevision::new(row.try_get(1)?),
            language: crate::read_language_id(&row.try_get::<String, _>(2)?)?,
            source_bytes: to_usize(row.try_get::<i64, _>(3)?),
        })
    })
    .fetch_all(&mut *connection)
    .await?;
    Ok(CodebaseSourceManifest { snapshot, sources })
}

pub(crate) async fn load_manifest(
    connection: &mut SqliteConnection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseManifest> {
    let CodebaseSourceManifest { snapshot, sources } =
        load_source_manifest(connection, root_id).await?;

    let chunks = sqlx::query(
        "SELECT path, source_revision, chunk_key, content_hash, language,
                start_byte, end_byte, start_line, end_line_exclusive
         FROM codebase_chunks ORDER BY path, ordinal",
    )
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok(IndexedChunkReference {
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
        })
    })
    .fetch_all(&mut *connection)
    .await?;
    Ok(CodebaseManifest {
        snapshot,
        sources,
        chunks,
    })
}
