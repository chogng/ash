use std::num::NonZeroUsize;
use std::path::PathBuf;

use ash_codebase::ChunkContentHash;
use ash_codebase::ChunkKey;
use ash_codebase::ChunkReference;
use ash_codebase::ChunkSpan;
use ash_codebase::Codebase;
use ash_codebase::CodebaseLimits;
use ash_codebase::SourceRevision;
use ash_file_access::Dir;
use ash_language::LanguageId;
use ash_semantic_model::EmbeddingVector;

use super::ANN_MIN_CHUNKS;
use super::ANN_REVISION;
use super::SqliteCodebaseVectorStore;
use super::metadata;
use super::set_metadata;
use crate::CodebaseStoreStorage;
use ash_codebase::CodebaseVectorStore;
use ash_codebase::EmbeddedCodeChunk;
use ash_codebase::EmbeddingIndexKey;

#[tokio::test]
async fn large_projection_uses_ann_candidates_and_falls_back_when_projection_is_unavailable() {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::create_dir(dir.path().join(".git")).expect("git marker");
    std::fs::write(dir.path().join("seed.rs"), "fn seed() {}\n").expect("source");
    let index = Codebase::open_memory(
        Dir::open_local(dir.path()).expect("root"),
        CodebaseLimits::default(),
    )
    .expect("index");
    let root_id = index.root_id().clone();
    let model = EmbeddingIndexKey::new("ann-test-v1").expect("model");
    let target = 777usize;
    let chunks = (0..ANN_MIN_CHUNKS)
        .map(|index| embedded_chunk(&root_id, index))
        .collect::<Vec<_>>();
    let query = chunks[target].embedding.clone();
    let store = SqliteCodebaseVectorStore::open(&CodebaseStoreStorage::Memory)
        .await
        .expect("store");
    store
        .replace_generation(&root_id, 1, &model, chunks)
        .await
        .expect("publish");

    {
        let mut connection = store.connection.lock().await;
        assert_eq!(
            metadata(&mut connection, "ann_revision")
                .await
                .expect("metadata")
                .as_deref(),
            Some(ANN_REVISION)
        );
        assert!(
            super::ann_candidate_rowids(&mut connection, &query, NonZeroUsize::new(5).unwrap())
                .await
                .expect("ANN candidates")
                .is_some()
        );
    }
    let approximate = store
        .search(&root_id, 1, &model, &query, NonZeroUsize::new(5).unwrap())
        .await
        .expect("ANN search");
    assert_eq!(approximate[0].chunk.reference.relative_path, path(target));

    {
        let mut connection = store.connection.lock().await;
        set_metadata(&mut connection, "ann_revision", "unavailable")
            .await
            .expect("invalidate ANN");
    }
    let fallback = store
        .search(&root_id, 1, &model, &query, NonZeroUsize::new(5).unwrap())
        .await
        .expect("brute-force fallback");
    assert_eq!(fallback[0].chunk.reference.relative_path, path(target));
}

fn embedded_chunk(root_id: &ash_codebase::IndexRootId, index: usize) -> EmbeddedCodeChunk {
    EmbeddedCodeChunk {
        reference: ChunkReference {
            root_id: root_id.clone(),
            relative_path: path(index),
            source_revision: digest(index),
            key: ChunkKey::parse(digest_text(index.saturating_add(10_000))).expect("key"),
            content_hash: ChunkContentHash::parse(digest_text(index.saturating_add(20_000)))
                .expect("hash"),
            span: ChunkSpan {
                start_byte: 0,
                end_byte: 1,
                start_line: 0,
                end_line_exclusive: 1,
            },
        },
        language: LanguageId::RUST,
        content: format!("fn item_{index}() {{}}"),
        embedding: vector(index),
    }
}

fn vector(index: usize) -> EmbeddingVector {
    let values = (0..32usize)
        .map(|dimension| {
            let seed = super::mix64(
                (index as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
                    ^ (dimension as u64).wrapping_mul(0xbf58_476d_1ce4_e5b9),
            );
            ((seed >> 40) as i32 - (1 << 23)) as f32 / (1 << 23) as f32
        })
        .collect();
    EmbeddingVector::new(values).expect("vector")
}

fn path(index: usize) -> PathBuf {
    PathBuf::from(format!("item-{index}.rs"))
}

fn digest(index: usize) -> SourceRevision {
    SourceRevision::parse(digest_text(index)).expect("revision")
}

fn digest_text(index: usize) -> String {
    format!("sha256:{index:064x}")
}
