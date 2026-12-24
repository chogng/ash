use std::num::NonZeroUsize;
use std::sync::Arc;

use ash_codebase::{
    CodebaseLimits, CodebaseQuery, EmbeddedCodeChunk, EmbeddingIndexKey, SymbolIndexLimits,
    SymbolIndexQuery, SymbolIndexRefreshOutcome,
};
use ash_file_access::Dir;
use ash_semantic_model::EmbeddingVector;
use ash_state::StateRuntime;
use tempfile::TempDir;

use crate::CodebaseStore;

fn dir() -> TempDir {
    let directory = tempfile::tempdir().expect("dir");
    std::fs::create_dir(directory.path().join(".git")).expect("git marker");
    std::fs::write(
        directory.path().join("lib.rs"),
        "pub fn persisted_codebase_symbol() {}\n",
    )
    .expect("source");
    directory
}

#[tokio::test]
async fn incremental_symbol_generation_survives_closing_the_database() {
    let dir = dir();
    let profile = tempfile::tempdir().unwrap();
    let state = StateRuntime::open(profile.path()).unwrap();
    let root = Dir::open_local(dir.path()).unwrap();
    let store = CodebaseStore::open(&state, &root.id()).unwrap();
    let codebase = Arc::new(
        store
            .open_codebase(root.clone(), CodebaseLimits::default())
            .await
            .unwrap(),
    );
    codebase.rebuild().await.unwrap();
    let symbols = store
        .open_symbol_index(Arc::clone(&codebase), SymbolIndexLimits::default())
        .await
        .unwrap();
    symbols.reconcile().await.unwrap();
    let path = dir.path().join("lib.rs");
    std::fs::write(&path, "pub fn persisted_after_delta() {}\n").unwrap();
    codebase
        .refresh_observed_paths(std::slice::from_ref(&path))
        .await
        .unwrap();
    symbols.reconcile().await.unwrap();
    let snapshot = symbols.snapshot().unwrap();
    assert_eq!(snapshot.generation, 2);
    drop(symbols);
    drop(codebase);
    drop(store);

    let reopened = CodebaseStore::open(&state, &root.id()).unwrap();
    let codebase = Arc::new(
        reopened
            .open_codebase(root, CodebaseLimits::default())
            .await
            .unwrap(),
    );
    let symbols = reopened
        .open_symbol_index(codebase, SymbolIndexLimits::default())
        .await
        .unwrap();
    assert_eq!(symbols.snapshot().unwrap(), snapshot);
    assert!(matches!(
        symbols.reconcile().await.unwrap(),
        SymbolIndexRefreshOutcome::NoChange
    ));
    assert_eq!(
        symbols
            .search(&SymbolIndexQuery::new("persisted_after_delta"))
            .unwrap()[0]
            .symbol
            .name,
        "persisted_after_delta"
    );
    assert!(
        symbols
            .search(&SymbolIndexQuery::new("persisted_codebase_symbol"))
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn one_database_reopens_source_symbol_and_vector_generations() {
    let dir = dir();
    let profile = tempfile::tempdir().expect("profile");
    let state = StateRuntime::open(profile.path()).expect("state");
    let root = Dir::open_local(dir.path()).expect("root");

    let store = Arc::new(CodebaseStore::open(&state, &root.id()).expect("store"));
    let codebase = Arc::new(
        store
            .open_codebase(root.clone(), CodebaseLimits::default())
            .await
            .expect("codebase"),
    );
    codebase.rebuild().await.expect("source generation");
    let symbols = store
        .open_symbol_index(Arc::clone(&codebase), SymbolIndexLimits::default())
        .await
        .expect("symbols");
    assert!(matches!(
        symbols.reconcile().await.expect("symbol generation"),
        SymbolIndexRefreshOutcome::Published(_)
    ));
    let source_hit = codebase
        .search(&CodebaseQuery::new("persisted_codebase_symbol"))
        .await
        .expect("source search")
        .pop()
        .expect("source hit");
    let model = EmbeddingIndexKey::new("store-test-v1").expect("model key");
    let vector = EmbeddingVector::new(vec![1.0, 0.0]).expect("embedding");
    let vector_store = store.open_vector_store().await.expect("vector store");
    vector_store
        .replace_generation(
            codebase.root_id(),
            1,
            &model,
            vec![EmbeddedCodeChunk {
                reference: source_hit.reference,
                language: source_hit.language,
                content: source_hit.content,
                embedding: vector.clone(),
            }],
        )
        .await
        .expect("vector generation");
    #[cfg(unix)]
    let database = store.database_path().expect("database").to_path_buf();
    drop(vector_store);
    drop(symbols);
    drop(codebase);
    drop(store);

    let reopened_store =
        Arc::new(CodebaseStore::open(&state, &root.id()).expect("reopened Codebase store"));
    let reopened = Arc::new(
        reopened_store
            .open_codebase(root, CodebaseLimits::default())
            .await
            .expect("reopened Codebase"),
    );
    assert_eq!(reopened.snapshot().await.expect("snapshot").generation, 1);
    assert!(reopened.snapshot().await.unwrap().chunking_policy.is_some());
    assert_eq!(reopened.reconcile().await.unwrap().generation, 1);
    assert_eq!(
        reopened
            .search(&CodebaseQuery::new("persisted_codebase_symbol"))
            .await
            .expect("source search")
            .len(),
        1
    );
    let reopened_symbols = reopened_store
        .open_symbol_index(Arc::clone(&reopened), SymbolIndexLimits::default())
        .await
        .expect("reopened symbols");
    assert_eq!(
        reopened_symbols.reconcile().await.expect("same generation"),
        SymbolIndexRefreshOutcome::NoChange
    );
    assert_eq!(
        reopened_symbols
            .search(&SymbolIndexQuery::new("persisted_codebase_symbol"))
            .expect("symbol search")[0]
            .symbol
            .name,
        "persisted_codebase_symbol"
    );
    let reopened_vectors = reopened_store
        .open_vector_store()
        .await
        .expect("reopened vectors");
    assert_eq!(
        reopened_vectors
            .published_generation(reopened.root_id(), &model)
            .await
            .expect("vector generation"),
        Some(1)
    );
    assert_eq!(
        reopened_vectors
            .search(
                reopened.root_id(),
                1,
                &model,
                &vector,
                NonZeroUsize::new(1).expect("limit"),
            )
            .await
            .expect("vector search")[0]
            .chunk
            .reference
            .relative_path,
        std::path::PathBuf::from("lib.rs")
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(database)
                .expect("database metadata")
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
}
