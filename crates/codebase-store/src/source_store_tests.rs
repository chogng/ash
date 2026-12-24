use std::fs;
use std::num::NonZeroUsize;
use std::sync::Arc;

use ash_codebase::Codebase;
use ash_codebase::CodebaseLimits;
use ash_codebase::CodebaseOverlayDocument;
use ash_codebase::CodebaseQuery;
use ash_file_access::Dir;
use tempfile::TempDir;

use super::*;

async fn fixture() -> (TempDir, Arc<SqliteCodebaseIndexStore>, Codebase) {
    let directory = tempfile::tempdir().unwrap();
    for (path, text) in [
        ("keep.rs", "fn keep() {}\n"),
        ("change.rs", "fn before() {}\n"),
        ("remove.rs", "fn removed() {}\n"),
    ] {
        fs::write(directory.path().join(path), text).unwrap();
    }
    let root = Dir::open_local(directory.path()).unwrap();
    let root_id = IndexRootId::from_root(&root);
    let store = Arc::new(
        SqliteCodebaseIndexStore::open(&CodebaseStoreStorage::Memory, &root_id)
            .await
            .unwrap(),
    );
    let index = Codebase::open(root, store.clone(), CodebaseLimits::default()).unwrap();
    index.rebuild().await.unwrap();
    (directory, store, index)
}

#[tokio::test]
async fn rescan_preserves_unchanged_rows_and_searches_changed_chunks() {
    let (directory, store, index) = fixture().await;
    let original = index.manifest().await.unwrap();
    sqlx::raw_sql("CREATE TRIGGER keep_chunk_delete BEFORE DELETE ON codebase_chunks WHEN OLD.path = 'keep.rs' \
         BEGIN SELECT RAISE(ABORT, 'unchanged chunks deleted'); END; \
         CREATE TRIGGER keep_chunk_insert BEFORE INSERT ON codebase_chunks WHEN NEW.path = 'keep.rs' \
         BEGIN SELECT RAISE(ABORT, 'unchanged chunks inserted'); END; \
         CREATE TRIGGER keep_file_delete BEFORE DELETE ON codebase_files WHEN OLD.path = 'keep.rs' \
         BEGIN SELECT RAISE(ABORT, 'unchanged file deleted'); END;").execute(&mut *store.connection.lock().await).await.unwrap();
    fs::write(directory.path().join("change.rs"), "fn afterx() {}\n").unwrap();
    fs::write(directory.path().join("added.rs"), "fn added() {}\n").unwrap();
    fs::remove_file(directory.path().join("remove.rs")).unwrap();
    let snapshot = index.reconcile().await.unwrap();
    assert_eq!(snapshot.generation, original.snapshot.generation + 1);
    assert_eq!(snapshot.indexed_file_count, 3);
    for (query, count) in [
        ("keep", 1),
        ("afterx", 1),
        ("added", 1),
        ("before", 0),
        ("removed", 0),
    ] {
        assert_eq!(
            index
                .search(&CodebaseQuery::new(query))
                .await
                .unwrap()
                .len(),
            count,
            "{query}"
        );
    }
    assert_eq!(index.reconcile().await.unwrap(), snapshot);
    let reopened = Codebase::open(index.root().clone(), store, CodebaseLimits::default()).unwrap();
    assert_eq!(reopened.reconcile().await.unwrap(), snapshot);
    assert_eq!(
        reopened.manifest().await.unwrap(),
        index.manifest().await.unwrap()
    );
}

#[tokio::test]
async fn failed_reconciliation_rolls_back_and_stale_generation_is_rejected() {
    let (directory, store, index) = fixture().await;
    let original = index.manifest().await.unwrap();
    fs::write(directory.path().join("change.rs"), "fn afterx() {}\n").unwrap();
    fs::write(directory.path().join("zz.rs"), "fn added() {}\n").unwrap();
    sqlx::raw_sql(
        "CREATE TRIGGER fail_insert BEFORE INSERT ON codebase_files WHEN NEW.path = 'zz.rs' \
         BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;",
    )
    .execute(&mut *store.connection.lock().await)
    .await
    .unwrap();
    assert!(index.reconcile().await.is_err());
    assert_eq!(index.manifest().await.unwrap(), original);
    assert_eq!(
        index
            .search(&CodebaseQuery::new("before"))
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(
        index
            .search(&CodebaseQuery::new("afterx"))
            .await
            .unwrap()
            .is_empty()
    );
    sqlx::raw_sql("DROP TRIGGER fail_insert")
        .execute(&mut *store.connection.lock().await)
        .await
        .unwrap();
    let snapshot = index.reconcile().await.unwrap();
    assert_eq!(snapshot.generation, original.snapshot.generation + 1);
    let committed = index.manifest().await.unwrap();
    let stale = SourceReconciliation {
        expected_generation: original.snapshot.generation,
        chunking_policy: committed.snapshot.chunking_policy.clone().unwrap(),
        updates: vec![FileUpdate::Remove("keep.rs".into())],
        skipped_file_count: 0,
        file_limit_hit: false,
        source_bytes_limit_hit: false,
    };
    assert!(
        CodebaseIndexStore::reconcile_sources(store.as_ref(), index.root_id(), stale)
            .await
            .is_err()
    );
    assert_eq!(index.manifest().await.unwrap(), committed);
}

#[tokio::test]
async fn legacy_missing_policy_rebuilds_once_then_reuses_the_projection() {
    let (_directory, store, index) = fixture().await;
    let original = index.manifest().await.unwrap();
    sqlx::query("DELETE FROM codebase_metadata WHERE key = 'chunking_policy'")
        .execute(&mut *store.connection.lock().await)
        .await
        .unwrap();
    assert!(index.snapshot().await.unwrap().chunking_policy.is_none());
    let updated = index.reconcile().await.unwrap();
    assert_eq!(updated.generation, original.snapshot.generation + 1);
    assert_eq!(index.manifest().await.unwrap().chunks, original.chunks);
    assert_eq!(
        index.snapshot().await.unwrap().chunking_policy,
        original.snapshot.chunking_policy
    );
    assert_eq!(index.reconcile().await.unwrap(), updated);
}

#[tokio::test]
async fn overlays_revert_existing_files_and_handoff_new_files_without_persisting_edits() {
    let (directory, _store, index) = fixture().await;
    let snapshot = index.snapshot().await.unwrap();
    let original = fs::read_to_string(directory.path().join("keep.rs")).unwrap();
    let document = |path: &str, editor_revision, content: &str| CodebaseOverlayDocument {
        relative_path: path.into(),
        editor_revision,
        language: ash_language::LanguageId::RUST,
        content: content.into(),
    };
    assert!(
        index
            .synchronize_overlay(document("keep.rs", 1, &original))
            .await
            .unwrap()
            .documents
            .is_empty()
    );
    assert_eq!(
        index
            .synchronize_overlay(document("keep.rs", 2, "fn unsaved_keep() {}\n"))
            .await
            .unwrap()
            .documents
            .len(),
        1
    );
    assert_eq!(
        index
            .search(&CodebaseQuery::new("unsaved_keep"))
            .await
            .unwrap()
            .len(),
        1
    );
    let added = "fn virtual_new() {}\n";
    assert_eq!(
        index
            .synchronize_overlay(document("new.rs", 1, added))
            .await
            .unwrap()
            .documents
            .len(),
        2
    );
    assert!(!directory.path().join("new.rs").exists());
    assert_eq!(
        fs::read_to_string(directory.path().join("keep.rs")).unwrap(),
        original
    );
    let reverted = index
        .synchronize_overlay(document("keep.rs", 3, &original))
        .await
        .unwrap();
    assert_eq!(reverted.documents.len(), 1);
    assert_eq!(
        reverted.documents[0].source.reference.relative_path,
        Path::new("new.rs")
    );
    assert_eq!(index.snapshot().await.unwrap(), snapshot);
    fs::write(directory.path().join("new.rs"), added).unwrap();
    index.reconcile().await.unwrap();
    assert!(
        index
            .handoff_matching_overlays()
            .await
            .unwrap()
            .documents
            .is_empty()
    );
    assert_eq!(
        index
            .search(&CodebaseQuery::new("virtual_new"))
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn equivalent_overlay_paths_find_the_same_persistent_revision() {
    let (directory, store, index) = fixture().await;
    fs::create_dir(directory.path().join("nested")).unwrap();
    let content = "fn nested_file() {}\n";
    fs::write(directory.path().join("nested/file.rs"), content).unwrap();
    index.rebuild().await.unwrap();
    for path in ["nested/file.rs", "nested//file.rs", "nested/file.rs/"] {
        assert!(
            CodebaseIndexStore::source(store.as_ref(), Path::new(path))
                .await
                .unwrap()
                .is_some()
        );
        let overlay = index
            .synchronize_overlay(CodebaseOverlayDocument {
                relative_path: path.into(),
                editor_revision: 1,
                language: ash_language::LanguageId::RUST,
                content: content.into(),
            })
            .await
            .unwrap();
        assert!(overlay.documents.is_empty(), "{path}");
    }
}

#[tokio::test]
async fn cached_inserts_keep_chunk_contents_and_rowids_bound_to_each_source() {
    let directory = tempfile::tempdir().unwrap();
    for name in ["alpha", "beta", "gamma"] {
        let content: String = (0..24).map(|i| format!("marker_{name}_{i}\n")).collect();
        fs::write(directory.path().join(format!("{name}.txt")), content).unwrap();
    }
    let root = Dir::open_local(directory.path()).unwrap();
    let store = Arc::new(
        SqliteCodebaseIndexStore::open(
            &CodebaseStoreStorage::Memory,
            &IndexRootId::from_root(&root),
        )
        .await
        .unwrap(),
    );
    let limits = CodebaseLimits::default()
        .with_target_chunk_bytes(NonZeroUsize::new(32).unwrap())
        .with_max_chunk_bytes(NonZeroUsize::new(64).unwrap());
    let index = Codebase::open(root, store, limits).unwrap();
    let first = index.rebuild().await.unwrap();
    assert!(first.indexed_chunk_count > first.indexed_file_count);
    for name in ["alpha", "beta", "gamma"] {
        for ordinal in [0, 7, 23] {
            let query = format!("marker_{name}_{ordinal}");
            let hits = index.search(&CodebaseQuery::new(&query)).await.unwrap();
            assert!(!hits.is_empty(), "{query}");
            assert!(hits.iter().all(|hit| hit.reference.relative_path
                == Path::new(&format!("{name}.txt"))
                && hit.content.contains(&query)));
        }
    }
    fs::write(
        directory.path().join("beta.txt"),
        "replacement_beta\n".repeat(24),
    )
    .unwrap();
    index.reconcile().await.unwrap();
    assert!(
        index
            .search(&CodebaseQuery::new("marker_beta_0"))
            .await
            .unwrap()
            .is_empty()
    );
    let replaced = index
        .search(&CodebaseQuery::new("replacement_beta"))
        .await
        .unwrap();
    assert!(!replaced.is_empty());
    assert!(
        replaced
            .iter()
            .all(|hit| hit.reference.relative_path == Path::new("beta.txt"))
    );
    assert!(
        !index
            .search(&CodebaseQuery::new("marker_gamma_23"))
            .await
            .unwrap()
            .is_empty()
    );
}

#[cfg(any(windows, unix))]
#[tokio::test]
async fn non_utf8_overlay_paths_do_not_alias_a_lossy_persistent_key() {
    use std::ffi::OsString;
    #[cfg(unix)]
    use std::os::unix::ffi::OsStringExt;
    #[cfg(windows)]
    use std::os::windows::ffi::OsStringExt;

    let (directory, store, index) = fixture().await;
    let content = "fn replacement_named_file() {}\n";
    fs::write(directory.path().join("\u{fffd}.rs"), content).unwrap();
    index.rebuild().await.unwrap();
    #[cfg(unix)]
    let mut invalid = OsString::from_vec(vec![0xff]);
    #[cfg(windows)]
    let mut invalid = OsString::from_wide(&[0xd800]);
    invalid.push(".rs");
    let relative_path = PathBuf::from(invalid);
    assert_eq!(relative_path.to_string_lossy(), "\u{fffd}.rs");
    assert!(
        CodebaseIndexStore::source(store.as_ref(), &relative_path)
            .await
            .unwrap()
            .is_none()
    );
    let overlay = index
        .synchronize_overlay(CodebaseOverlayDocument {
            relative_path: relative_path.clone(),
            editor_revision: 1,
            language: ash_language::LanguageId::RUST,
            content: content.into(),
        })
        .await
        .unwrap();
    assert_eq!(overlay.documents.len(), 1);
    assert_eq!(
        overlay.documents[0].source.reference.relative_path,
        relative_path
    );
}

#[tokio::test]
async fn unchanged_reconciliation_and_overlay_handoff_do_not_decode_chunk_rows() {
    let (_directory, store, index) = fixture().await;
    let snapshot = index.snapshot().await.unwrap();
    // A malformed chunk must be observable by full readers only.
    sqlx::query("UPDATE codebase_chunks SET start_byte = 'invalid'")
        .execute(&mut *store.connection.lock().await)
        .await
        .unwrap();
    assert!(index.manifest().await.is_err());
    assert_eq!(index.reconcile().await.unwrap(), snapshot);
    assert!(
        index
            .handoff_matching_overlays()
            .await
            .unwrap()
            .documents
            .is_empty()
    );
    index
        .synchronize_overlay(CodebaseOverlayDocument {
            relative_path: "keep.rs".into(),
            editor_revision: 1,
            language: ash_language::LanguageId::RUST,
            content: "fn new_text() {}".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        index
            .handoff_matching_overlays()
            .await
            .unwrap()
            .documents
            .len(),
        1
    );
}

#[tokio::test]
async fn batch_revisions_match_point_reads_across_parameter_windows() {
    let (_directory, store, _index) = fixture().await;
    let store: &dyn CodebaseIndexStore = store.as_ref();
    let mut paths: BTreeSet<_> = (0..520)
        .map(|i| PathBuf::from(format!("file-{i}")))
        .collect();
    paths.insert("change.rs".into());
    paths.insert("keep.rs".into());
    let revisions = store.source_revisions(&paths).await.unwrap();
    assert_eq!(revisions.len(), 2);
    for path in ["change.rs", "keep.rs"].map(PathBuf::from) {
        assert_eq!(
            revisions[&path],
            store.source(&path).await.unwrap().unwrap().revision
        );
    }
}
