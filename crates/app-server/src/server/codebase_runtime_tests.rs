use super::*;
use ash_state::StateRuntime;
use std::fs;
use tempfile::TempDir;

struct GrepCandidates(std::sync::Mutex<Vec<search::Match>>);

impl search::Search for GrepCandidates {
    fn search(
        &self,
        _: &Dir,
        query: &search::Query,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<search::SearchResult, search::Error> {
        assert_eq!(query.pattern, search::Pattern::Literal);
        Ok(search::SearchResult {
            matches: self.0.lock().unwrap().clone(),
            limit_hit: false,
            freshness: search::Freshness::Indexed,
            index_stats: None,
        })
    }
}

fn grep_candidate() -> search::Match {
    search::Match {
        path: "lib.rs".into(),
        line_number: 1,
        content: "untrusted needle backend text".into(),
        ranges: vec![search::MatchRange { start: 10, end: 16 }],
    }
}

#[tokio::test]
async fn retrieval_uses_grep_candidates_when_sqlite_fts_cannot_match_the_substring() {
    let directory = dir_fixture();
    let source = "pub fn prefixneedlepost() {}\n";
    fs::write(directory.path().join("lib.rs"), source).unwrap();
    let candidates = Arc::new(GrepCandidates(std::sync::Mutex::new(
        vec![grep_candidate()],
    )));
    let runtime = CodebaseRuntime::open(
        Dir::open_local(directory.path()).unwrap(),
        Arc::new(CodebaseStore::memory()),
        Some(candidates.clone()),
    )
    .await
    .unwrap();
    runtime.rebuild().await.unwrap();
    let query = CodebaseQuery::new("needle");
    // This is the real SQLite FTS implementation. It cannot supply the positive result.
    assert!(runtime.index().search(&query).await.unwrap().is_empty());
    let hits = runtime.search(&query).await.unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].content, source);
    assert_eq!(hits[0].reference.relative_path, PathBuf::from("lib.rs"));

    let valid = grep_candidate();
    for invalid in [
        search::Match {
            ranges: Vec::new(),
            ..valid.clone()
        },
        search::Match {
            ranges: vec![search::MatchRange {
                start: 500,
                end: 506,
            }],
            ..valid.clone()
        },
        search::Match {
            content: "untrusted absent backend text".into(),
            ..valid.clone()
        },
        search::Match {
            path: "../outside.rs".into(),
            ..valid.clone()
        },
        search::Match {
            line_number: 999,
            ..valid
        },
    ] {
        *candidates.0.lock().unwrap() = vec![invalid.clone()];
        assert!(
            runtime.search(&query).await.unwrap().is_empty(),
            "accepted {invalid:?}"
        );
    }
    candidates.0.lock().unwrap().clear();
    assert!(runtime.search(&query).await.unwrap().is_empty());
}

#[tokio::test]
async fn retrieval_rejects_stale_grep_locations_and_uses_unsaved_source() {
    let directory = dir_fixture();
    let path = directory.path().join("lib.rs");
    let original = "pub fn prefixneedlepost() {}\n";
    fs::write(&path, original).unwrap();
    let runtime = CodebaseRuntime::open(
        Dir::open_local(directory.path()).unwrap(),
        Arc::new(CodebaseStore::memory()),
        Some(Arc::new(GrepCandidates(std::sync::Mutex::new(vec![
            grep_candidate(),
        ])))),
    )
    .await
    .unwrap();
    runtime.rebuild().await.unwrap();
    let query = CodebaseQuery::new("needle");
    assert!(runtime.index().search(&query).await.unwrap().is_empty());
    assert_eq!(runtime.search(&query).await.unwrap().len(), 1);

    fs::write(&path, "pub fn replaced() {}\n").unwrap();
    // Leave both indexes unchanged: the current file must invalidate the candidate.
    assert!(runtime.search(&query).await.unwrap().is_empty());
    fs::write(&path, original).unwrap();
    runtime.rebuild().await.unwrap();
    runtime
        .index()
        .synchronize_overlay(ash_codebase::CodebaseOverlayDocument {
            relative_path: "lib.rs".into(),
            editor_revision: 1,
            language: ash_language::LanguageId::RUST,
            content: "pub fn unsaved_only() {}\n".into(),
        })
        .await
        .unwrap();
    assert!(runtime.search(&query).await.unwrap().is_empty());
    let overlay = runtime
        .search(&CodebaseQuery::new("unsaved_only"))
        .await
        .unwrap();
    assert_eq!(overlay.len(), 1);
    assert_eq!(overlay[0].content, "pub fn unsaved_only() {}\n");
    runtime
        .index()
        .close_overlay(std::path::Path::new("lib.rs"))
        .unwrap();
    assert_eq!(runtime.search(&query).await.unwrap().len(), 1);
}

fn dir_fixture() -> TempDir {
    let directory = tempfile::tempdir().expect("directory");
    fs::create_dir(directory.path().join(".git")).expect("git marker");
    directory
}

#[tokio::test]
async fn full_rescan_keeps_sqlite_generation_for_unchanged_sources() {
    let directory = dir_fixture();
    fs::create_dir(directory.path().join("a")).unwrap();
    fs::write(directory.path().join("a/lib.rs"), "pub fn nested() {}\n").unwrap();
    fs::write(directory.path().join("a.rs"), "pub fn sibling() {}\n").unwrap();
    let runtime = CodebaseRuntime::open(
        Dir::open_local(directory.path()).unwrap(),
        Arc::new(CodebaseStore::memory()),
        None,
    )
    .await
    .unwrap();
    let initial = runtime.rebuild().await.unwrap();
    runtime
        .apply_watcher_event(
            &FileWatcherEvent::RescanRequired {
                watched_paths: vec![directory.path().to_path_buf()],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;
    assert_eq!(
        runtime.state(),
        CodebaseRuntimeState::Ready(initial.clone())
    );
    runtime
        .apply_watcher_event(
            &FileWatcherEvent::PathsChanged {
                paths: vec![directory.path().to_path_buf()],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;
    assert_eq!(
        runtime.state(),
        CodebaseRuntimeState::Ready(initial.clone())
    );

    fs::write(directory.path().join("a/lib.rs"), "pub fn changed() {}\n").unwrap();
    runtime
        .apply_watcher_event(
            &FileWatcherEvent::RescanRequired {
                watched_paths: vec![directory.path().to_path_buf()],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;
    let CodebaseRuntimeState::Ready(changed) = runtime.state() else {
        panic!("rescan must publish changed sources");
    };
    assert_eq!(changed.generation, initial.generation + 1);
    assert_eq!(
        runtime
            .search(&CodebaseQuery::new("changed"))
            .await
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn search_revalidates_content_and_marks_a_lagging_projection_stale() {
    let directory = dir_fixture();
    let source_path = directory.path().join("lib.rs");
    fs::write(&source_path, "pub fn before_watcher() {}\n").expect("source");
    let runtime = CodebaseRuntime::open(
        Dir::open_local(directory.path()).expect("root"),
        Arc::new(CodebaseStore::memory()),
        None,
    )
    .await
    .expect("runtime");
    runtime.rebuild().await.expect("rebuild");

    fs::write(&source_path, "pub fn after_watcher() {}\n").expect("changed source");
    let error = runtime
        .search(&CodebaseQuery::new("before_watcher"))
        .await
        .expect_err("stale result must be rejected");

    assert!(matches!(
        error,
        CodebaseRuntimeError::Index(CodebaseError::StaleRevision { .. })
    ));
    assert!(matches!(runtime.state(), CodebaseRuntimeState::Stale(_)));
}

#[tokio::test]
async fn reopened_index_remains_stale_until_the_dir_is_reconciled() {
    let directory = dir_fixture();
    fs::write(directory.path().join("lib.rs"), "pub fn persisted() {}\n").expect("source");
    let state = tempfile::tempdir().expect("state");
    let state = StateRuntime::open(state.path()).expect("state runtime");
    let root = Dir::open_local(directory.path()).expect("root");
    let runtime = CodebaseRuntime::open(
        root.clone(),
        Arc::new(CodebaseStore::open(&state, &root.id()).expect("store")),
        None,
    )
    .await
    .expect("runtime");
    runtime.rebuild().await.expect("rebuild");
    drop(runtime);

    let reopened = CodebaseRuntime::open(
        root.clone(),
        Arc::new(CodebaseStore::open(&state, &root.id()).expect("reopen store")),
        None,
    )
    .await
    .expect("reopen");
    assert!(matches!(reopened.state(), CodebaseRuntimeState::Stale(_)));
    reopened.rebuild().await.expect("reconcile");
    assert!(matches!(reopened.state(), CodebaseRuntimeState::Ready(_)));
}

#[tokio::test]
async fn irrelevant_watcher_hint_returns_runtime_to_ready_without_a_generation_change() {
    let directory = dir_fixture();
    fs::write(directory.path().join("lib.rs"), "pub fn current() {}\n").expect("source");
    fs::create_dir(directory.path().join(".ash")).expect("runtime directory");
    let runtime_path = directory.path().join(".ash/runtime.json");
    fs::write(&runtime_path, "{}\n").expect("runtime source");
    let runtime = CodebaseRuntime::open(
        Dir::open_local(directory.path()).expect("root"),
        Arc::new(CodebaseStore::memory()),
        None,
    )
    .await
    .expect("runtime");
    let before = runtime.rebuild().await.expect("rebuild");

    runtime
        .apply_watcher_event(
            &FileWatcherEvent::PathsChanged {
                paths: vec![runtime_path],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;

    let CodebaseRuntimeState::Ready(after) = runtime.state() else {
        panic!("irrelevant hint should restore ready state");
    };
    assert_eq!(after.generation, before.generation);
}

#[tokio::test]
async fn irrelevant_watcher_hint_does_not_clear_a_stale_projection() {
    let directory = dir_fixture();
    fs::write(directory.path().join("lib.rs"), "pub fn persisted() {}\n").expect("source");
    fs::create_dir(directory.path().join(".ash")).expect("runtime directory");
    let runtime_path = directory.path().join(".ash/runtime.json");
    fs::write(&runtime_path, "{}\n").expect("runtime source");
    let state = tempfile::tempdir().expect("state");
    let state = StateRuntime::open(state.path()).expect("state runtime");
    let root = Dir::open_local(directory.path()).expect("root");
    let runtime = CodebaseRuntime::open(
        root.clone(),
        Arc::new(CodebaseStore::open(&state, &root.id()).expect("store")),
        None,
    )
    .await
    .expect("runtime");
    runtime.rebuild().await.expect("rebuild");
    drop(runtime);

    let reopened = CodebaseRuntime::open(
        root.clone(),
        Arc::new(CodebaseStore::open(&state, &root.id()).expect("reopen store")),
        None,
    )
    .await
    .expect("reopen");
    reopened
        .apply_watcher_event(
            &FileWatcherEvent::PathsChanged {
                paths: vec![runtime_path],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;

    assert!(matches!(reopened.state(), CodebaseRuntimeState::Stale(_)));
}
