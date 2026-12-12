use std::path::PathBuf;

use rusqlite::Connection;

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

pub(crate) fn load_source_manifest(
    connection: &Connection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseSourceManifest> {
    let snapshot = load_snapshot(connection, root_id)?;
    let mut source_statement = connection.prepare(
        "SELECT path, source_revision, language, source_bytes
         FROM codebase_files ORDER BY path",
    )?;
    let sources = source_statement
        .query_map([], |row| {
            Ok(IndexedSourceReference {
                root_id: root_id.clone(),
                relative_path: PathBuf::from(row.get::<_, String>(0)?),
                source_revision: SourceRevision::new(row.get(1)?),
                language: crate::read_language_id(&row.get::<_, String>(2)?)?,
                source_bytes: to_usize(row.get::<_, i64>(3)?),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(CodebaseSourceManifest { snapshot, sources })
}

pub(crate) fn load_manifest(
    connection: &Connection,
    root_id: &IndexRootId,
) -> SourceResult<CodebaseManifest> {
    let CodebaseSourceManifest { snapshot, sources } = load_source_manifest(connection, root_id)?;
    let mut chunk_statement = connection.prepare(
        "SELECT path, source_revision, chunk_key, content_hash, language,
                start_byte, end_byte, start_line, end_line_exclusive
         FROM codebase_chunks ORDER BY path, ordinal",
    )?;
    let chunks = chunk_statement
        .query_map([], |row| {
            Ok(IndexedChunkReference {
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
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(CodebaseManifest {
        snapshot,
        sources,
        chunks,
    })
}
