use super::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

#[test]
fn handle_streams_scored_paths_and_highlight_indices() {
    let directory = TestWorkspace::new();
    directory.write("docs/src-notes.md");
    directory.write("tests/s_r_c.rs");
    directory.write("src/lib.rs");
    let (handle, snapshots) = crate::Service
        .start(directory.path.clone(), PathSearchOptions::default())
        .unwrap();

    let revision = handle.update_query("src");
    let snapshot = wait_for_snapshot(&snapshots, "src", |snapshot| snapshot.search_complete);

    assert_eq!(snapshot.query_revision, revision);
    let contiguous = snapshot
        .matches
        .iter()
        .find(|matched| matched.path == Path::new("docs/src-notes.md"))
        .unwrap();
    let spread = snapshot
        .matches
        .iter()
        .find(|matched| matched.path == Path::new("tests/s_r_c.rs"))
        .unwrap();
    assert_eq!(contiguous.indices, vec![5, 6, 7]);
    assert!(
        contiguous.score > spread.score,
        "a contiguous basename match should outrank a spread subsequence"
    );
    assert!(
        snapshot
            .matches
            .windows(2)
            .all(|pair| pair[0].score >= pair[1].score),
        "Nucleo snapshots should already be ordered by descending score"
    );
}

#[test]
fn streaming_preserves_original_paths_across_graphemes_and_query_changes() {
    let workspace = TestWorkspace::new();
    let directory = "cafe\u{301}";
    let file = format!("{directory}/中文-👩‍💻-file.rs");
    workspace.write(&file);
    workspace.write("ascii/file.rs");
    let (handle, snapshots) = Service
        .start(
            workspace.path.clone(),
            PathSearchOptions::default().with_directories(),
        )
        .unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    for query in ["", "file", "中文", "missing", "cafe"] {
        let revision = handle.update_query(query);
        let streamed = wait_for_snapshot(&snapshots, query, |snapshot| {
            snapshot.query_revision == revision && snapshot.search_complete
        });
        let disk = Service
            .fuzzy(workspace.path.clone(), query, 50, &token)
            .unwrap();
        assert_eq!(streamed.matches, disk.matches, "{query}");
        assert_eq!(streamed.scanned_file_count, 2);
        if query == "cafe" {
            assert_eq!(streamed.directory_matches[0].path, Path::new(directory));
            assert_eq!(streamed.matches[0].path, Path::new(&file));
        }
    }
}

#[test]
fn opted_in_directory_matches_include_empty_folders() {
    let workspace = TestWorkspace::new();
    workspace.write("src/lib.rs");
    std::fs::create_dir_all(workspace.path.join("empty")).unwrap();
    let (handle, snapshots) = crate::Service
        .start(
            workspace.path.clone(),
            PathSearchOptions::default().with_directories(),
        )
        .unwrap();
    handle.update_query("");
    let result = wait_for_snapshot(&snapshots, "", |snapshot| snapshot.search_complete);
    assert!(
        result
            .directory_matches
            .iter()
            .any(|item| item.path == Path::new("empty"))
    );
    assert!(
        result
            .matches
            .iter()
            .any(|item| item.path == Path::new("src/lib.rs"))
    );
    assert_eq!(result.scanned_file_count, 1);
}

#[test]
fn query_updates_reuse_the_handle_and_publish_the_latest_query() {
    let directory = TestWorkspace::new();
    directory.write("src/alpha.rs");
    directory.write("src/beta.rs");
    let (handle, snapshots) = crate::Service
        .start(directory.path.clone(), PathSearchOptions::default())
        .unwrap();

    let first_revision = handle.update_query("alpha");
    let first = wait_for_snapshot(&snapshots, "alpha", |snapshot| snapshot.search_complete);
    let second_revision = handle.update_query("beta");
    let snapshot = wait_for_snapshot(&snapshots, "beta", |snapshot| snapshot.search_complete);

    assert_eq!(first.query_revision, first_revision);
    assert_eq!(snapshot.query_revision, second_revision);
    assert!(second_revision > first_revision);
    assert_eq!(snapshot.matches.len(), 1);
    assert_eq!(snapshot.matches[0].path, Path::new("src/beta.rs"));

    drop(handle);
    assert_eq!(
        snapshots.recv_timeout(Duration::from_secs(5)),
        Err(RecvTimeoutError::Disconnected)
    );
}

#[test]
fn pending_pattern_cannot_relabel_the_previous_snapshot() {
    let directory = TestWorkspace::new();
    let (handle, _snapshots) = crate::Service
        .start(directory.path.clone(), PathSearchOptions::default())
        .unwrap();
    let revision = handle.update_query("beta");
    let mut nucleo = Nucleo::new(Config::DEFAULT.match_paths(), Arc::new(|| {}), Some(1), 1);
    nucleo
        .pattern
        .reparse(0, "beta", CaseMatching::Ignore, Normalization::Smart, false);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    assert!(
        build_snapshot(
            &handle.inner,
            &nucleo,
            &mut matcher,
            revision,
            "beta",
            true,
            false
        )
        .is_none()
    );
}

#[test]
fn rapid_updates_and_late_signals_preserve_the_latest_revision() {
    let directory = TestWorkspace::new();
    directory.write("src/alpha.rs");
    directory.write("src/beta.rs");
    let (handle, snapshots) = crate::Service
        .start(directory.path.clone(), PathSearchOptions::default())
        .unwrap();

    for _ in 0..64 {
        handle.update_query("alpha");
        handle.update_query("beta");
    }
    let latest = handle.update_query("alpha");
    let completed = wait_for_snapshot(&snapshots, "alpha", |snapshot| {
        snapshot.query_revision == latest && snapshot.search_complete
    });
    assert_eq!(completed.matches.len(), 1);
    assert_eq!(completed.matches[0].path, Path::new("src/alpha.rs"));

    // Simulate a concurrent sender delayed between allocating its revision and sending it.
    let work = &handle.inner.work_tx;
    work.send(crate::WorkSignal::QueryChanged {
        query_revision: latest - 1,
        query: "beta".into(),
    })
    .unwrap();
    work.send(crate::WorkSignal::WalkComplete).unwrap();
    let next = snapshots.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(next.query_revision, latest);
    assert_eq!(next.query, "alpha");
}

#[test]
fn walker_respects_gitignore_and_skips_generated_directories() {
    let directory = TestWorkspace::new();
    fs::create_dir(directory.path.join(".git")).unwrap();
    fs::write(directory.path.join(".gitignore"), "ignored.rs\n").unwrap();
    directory.write("src/lib.rs");
    directory.write("ignored.rs");
    directory.write("target/debug/ash");
    directory.write("node_modules/package/index.js");
    let (handle, snapshots) = crate::Service
        .start(directory.path.clone(), PathSearchOptions::default())
        .unwrap();

    handle.update_query("");
    let snapshot = wait_for_snapshot(&snapshots, "", |snapshot| snapshot.search_complete);
    let paths = snapshot
        .matches
        .iter()
        .map(|matched| matched.path.as_path())
        .collect::<Vec<_>>();

    assert!(paths.contains(&Path::new(".gitignore")));
    assert!(paths.contains(&Path::new("src/lib.rs")));
    assert!(!paths.contains(&Path::new("ignored.rs")));
    assert!(!paths.iter().any(|path| path.starts_with("target")));
    assert!(!paths.iter().any(|path| path.starts_with("node_modules")));
}

fn wait_for_snapshot(
    snapshots: &Receiver<PathSearchSnapshot>,
    query: &str,
    predicate: impl Fn(&PathSearchSnapshot) -> bool,
) -> PathSearchSnapshot {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let snapshot = snapshots
            .recv_timeout(remaining)
            .unwrap_or_else(|error| panic!("timed out waiting for path-search snapshot: {error}"));
        if snapshot.query == query && predicate(&snapshot) {
            return snapshot;
        }
    }
}

static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

struct TestWorkspace {
    path: PathBuf,
}

impl TestWorkspace {
    fn new() -> Self {
        let sequence = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ash-path-search-tests-{}-{}-{sequence}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn write(&self, relative: impl AsRef<Path>) {
        let target = self.path.join(relative);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(target, "contents").unwrap();
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn disk_and_streaming_queries_select_stable_prefixes_before_truncation() {
    let root = TestWorkspace::new();
    for path in [
        "aa.rs",
        "z.rs",
        "b.rs",
        "src/main.rs",
        "node_modules/main.rs",
        "target/main.rs",
    ] {
        root.write(path);
    }
    let token = ash_async_utils::CancellationSource::new().token();
    for query in ["", "rs", "main"] {
        let all = Service
            .fuzzy(root.path.clone(), query, 100, &token)
            .unwrap();
        for limit in [1, 2] {
            let disk = Service
                .fuzzy(root.path.clone(), query, limit, &token)
                .unwrap();
            let (handle, snapshots) = Service
                .start(
                    root.path.clone(),
                    PathSearchOptions::default()
                        .with_result_limit(NonZeroUsize::new(limit).unwrap()),
                )
                .unwrap();
            handle.update_query(query);
            let streamed =
                wait_for_snapshot(&snapshots, query, |snapshot| snapshot.search_complete);
            let end = limit.min(all.matches.len());
            assert_eq!(disk.matches, all.matches[..end], "{query}");
            assert_eq!(streamed.matches, disk.matches, "{query}");
            assert_eq!(streamed.scanned_file_count, disk.scanned_file_count);
            assert_eq!(streamed.total_match_count, disk.total_match_count);
        }
    }
    assert_eq!(
        Service
            .fuzzy(root.path.clone(), "", 1, &token)
            .unwrap()
            .matches[0]
            .path,
        Path::new("aa.rs")
    );
}

#[test]
fn disk_query_validates_input_and_cancellation_before_discovery() {
    let token = ash_async_utils::CancellationSource::new().token();
    for (query, limit) in [("query", 0), ("query", 5001), ("\0", 1)] {
        assert!(matches!(
            Service.fuzzy(PathBuf::from("missing-directory"), query, limit, &token),
            Err(Error::InvalidInput(_))
        ));
    }
    let cancel = ash_async_utils::CancellationSource::new();
    cancel.cancel();
    assert!(matches!(
        Service.fuzzy(
            PathBuf::from("missing-directory"),
            "query",
            1,
            &cancel.token()
        ),
        Err(Error::Cancelled(_))
    ));
}

#[test]
fn disk_and_streaming_walks_apply_gitignore_outside_a_repository() {
    let root = TestWorkspace::new();
    root.write("source.rs");
    root.write("ignored.rs");
    fs::write(root.path.join(".gitignore"), "ignored.rs\n").unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let disk = Service.fuzzy(root.path.clone(), "rs", 100, &token).unwrap();
    let (handle, snapshots) = Service
        .start(root.path.clone(), PathSearchOptions::default())
        .unwrap();
    handle.update_query("rs");
    let streamed = wait_for_snapshot(&snapshots, "rs", |snapshot| snapshot.search_complete);
    assert_eq!(disk.matches, streamed.matches);
    assert_eq!(
        disk.matches
            .iter()
            .map(|matched| matched.path.as_path())
            .collect::<Vec<_>>(),
        [Path::new("source.rs")]
    );
}

#[test]
fn fuzzy_filters_select_eligible_paths_before_ranking_and_truncation() {
    let root = TestWorkspace::new();
    root.write("needle.rs");
    root.write("src/needle_skip.rs");
    root.write("src/long_needle_path.rs");
    root.write("src/long_needle_path.md");
    let token = ash_async_utils::CancellationSource::new().token();
    let found = Service
        .fuzzy_filtered(
            root.path.clone(),
            "needle",
            1,
            &PathFilters {
                include_patterns: vec!["src/**".into()],
                exclude_patterns: vec!["**/*skip*".into(), "**/*.md".into()],
            },
            &token,
        )
        .unwrap();
    assert_eq!(
        found
            .matches
            .iter()
            .map(|matched| matched.path.clone())
            .collect::<Vec<_>>(),
        vec![PathBuf::from("src/long_needle_path.rs")]
    );
    assert_eq!(found.total_match_count, 1);
    assert!(matches!(
        Service.fuzzy_filtered(
            root.path.clone(),
            "needle",
            1,
            &PathFilters {
                include_patterns: vec!["../outside".into()],
                exclude_patterns: vec![],
            },
            &token
        ),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
#[ignore = "measures concurrent search handles on prepared directory trees"]
fn multi_workspace_search_benchmark() {
    let root = PathBuf::from(std::env::var_os("ASH_BENCH_ROOT").unwrap());
    let sessions = std::env::var("ASH_BENCH_SESSIONS")
        .unwrap_or_else(|_| "3".into())
        .parse::<usize>()
        .unwrap();
    let start = Instant::now();
    let handles = (0..sessions * 4)
        .map(|i| {
            let (handle, snapshots) = Service
                .start(root.join((i % 4).to_string()), PathSearchOptions::default())
                .unwrap();
            handle.update_query("file123");
            (handle, snapshots)
        })
        .collect::<Vec<_>>();
    for (_, snapshots) in &handles {
        let result = wait_for_snapshot(snapshots, "file123", |s| s.search_complete);
        assert_eq!(result.scanned_file_count, 4096);
        assert!(!result.matches.is_empty());
    }
    println!("ready {}", start.elapsed().as_micros());
    std::thread::sleep(Duration::from_millis(200));
    for query in ["file12", "file1", "file1234"] {
        let start = Instant::now();
        for (handle, _) in &handles {
            handle.update_query(query);
        }
        for (_, snapshots) in &handles {
            wait_for_snapshot(snapshots, query, |s| s.search_complete);
        }
        println!("delivery {}", start.elapsed().as_micros());
    }
}

#[test]
#[ignore = "measures concurrent disk queries on prepared directory trees"]
fn multi_workspace_disk_benchmark() {
    let root = PathBuf::from(std::env::var_os("ASH_BENCH_ROOT").unwrap());
    let sessions = std::env::var("ASH_BENCH_SESSIONS")
        .unwrap_or_else(|_| "3".into())
        .parse::<usize>()
        .unwrap();
    let start = Instant::now();
    std::thread::scope(|scope| {
        for i in 0..sessions * 4 {
            let root = root.join((i % 4).to_string());
            scope.spawn(move || {
                let source = ash_async_utils::CancellationSource::new();
                let result = Service.fuzzy(root, "file123", 50, &source.token()).unwrap();
                assert_eq!(result.scanned_file_count, 4096);
                assert!(!result.matches.is_empty());
            });
        }
    });
    println!("ready {}", start.elapsed().as_micros());
    std::thread::sleep(Duration::from_millis(30));
}

#[test]
fn serial_fallback_and_explicit_parallel_walks_return_the_same_snapshot() {
    let workspace = TestWorkspace::new();
    for path in [
        "src/file.rs",
        "src/other/file.rs",
        "src/文/file.rs",
        "target/file.rs",
        "node_modules/file.rs",
    ] {
        workspace.write(path);
    }
    let search = |options: PathSearchOptions| {
        let (handle, snapshots) = Service
            .start(workspace.path.clone(), options.with_directories())
            .unwrap();
        handle.update_query("src");
        wait_for_snapshot(&snapshots, "src", |s| s.search_complete)
    };
    let serial = search(PathSearchOptions::default().with_worker_threads(NonZeroUsize::MIN));
    assert_eq!(serial.scanned_file_count, 3);
    assert_eq!(serial.directory_matches.len(), 3);
    let parallel =
        search(PathSearchOptions::default().with_worker_threads(NonZeroUsize::new(4).unwrap()));
    assert_eq!(serial, parallel);
    assert_eq!(serial, search(PathSearchOptions::default()));
}
