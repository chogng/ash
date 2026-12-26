use super::*;
use crate::FuzzyQuery;
use crate::GlobQuery;
use crate::JobError;
use crate::Jobs;
use crate::Owner;
use ash_async_utils::CancellationSource;
use ash_install_context::ExecutableCandidates;
use ash_install_context::ManagedExecutable;
use std::fs;
use std::path::Path;
use std::time::Duration;
use std::time::Instant;

fn ripgrep() -> RipgrepExecutable {
    match InstallContext::current().executable_candidates(ManagedExecutable::Ripgrep) {
        ExecutableCandidates::ExplicitOverride(value) => {
            RipgrepExecutable::from_path(value.path()).unwrap()
        }
        ExecutableCandidates::SearchPaths(paths) => {
            RipgrepExecutable::discover_candidates(paths).unwrap()
        }
    }
}
fn fixture() -> (tempfile::TempDir, Dir) {
    let temporary = tempfile::tempdir().unwrap();
    fs::create_dir(temporary.path().join(".git")).unwrap();
    let root = Dir::open_local(temporary.path()).unwrap();
    (temporary, root)
}
fn query(text: &str) -> Query {
    Query {
        query: text.into(),
        pattern: Pattern::Regex,
        case_sensitivity: CaseSensitivity::Sensitive,
        scope: PathBuf::new(),
        include_patterns: Vec::new(),
        exclude_patterns: Vec::new(),
        max_results: 100,
        mode: TextSearchMode::WaitForIndex,
    }
}

#[test]
fn idle_suspend_protects_active_searches_and_reopens_after_offline_edits() {
    let (_temporary, root) = fixture();
    let path = root.canonical_path().join("source.rs");
    fs::write(&path, "before\n").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    assert_eq!(
        service
            .search(&root, &query("before"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    let active = service.index_for(&root, &token).unwrap().unwrap();
    service
        .suspend_idle_indexes(Duration::ZERO, &token)
        .unwrap();
    assert!(service.index_status(&root, &token).unwrap().active);
    drop(active);
    service
        .suspend_idle_indexes(Duration::from_secs(30), &token)
        .unwrap();
    assert!(service.index_status(&root, &token).unwrap().active);

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        service
            .suspend_idle_indexes(Duration::ZERO, &token)
            .unwrap();
        if !service.index_status(&root, &token).unwrap().active {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "idle search process did not suspend"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    fs::write(&path, "after\n").unwrap();
    let result = service.search(&root, &query("after"), &token).unwrap();
    assert_eq!(result.matches.len(), 1);
    assert_eq!(result.freshness, Freshness::Indexed);
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
}

#[test]
fn current_and_explicit_file_queries_do_not_open_index_sessions() {
    let (_temporary, root) = fixture();
    fs::write(root.canonical_path().join("source.rs"), "needle\n").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let mut request = query("needle");
    request.mode = TextSearchMode::Current;
    let current = service.search(&root, &request, &token).unwrap();
    assert_eq!(current.matches.len(), 1);
    assert_eq!(current.freshness, Freshness::Current);
    assert!(current.index_stats.is_none());
    assert!(!service.index_status(&root, &token).unwrap().active);
    assert!(service.repositories.lock().unwrap().is_empty());

    request.mode = TextSearchMode::WaitForIndex;
    request.scope = "source.rs".into();
    let file = service.search(&root, &request, &token).unwrap();
    assert_eq!(file.matches, current.matches);
    assert_eq!(file.freshness, Freshness::Current);
    assert!(file.index_stats.is_none());
    assert!(!service.index_status(&root, &token).unwrap().active);
    assert!(service.repositories.lock().unwrap().is_empty());

    request.scope = PathBuf::new();
    let indexed = service.search(&root, &request, &token).unwrap();
    assert_eq!(indexed.matches, current.matches);
    assert_eq!(indexed.freshness, Freshness::Indexed);
    assert!(indexed.index_stats.is_some());
    assert_eq!(service.state.read().unwrap().indexes.len(), 1);
}

#[test]
fn smart_case_uses_literals_instead_of_regex_syntax() {
    for (pattern, text, expected) in [
        (r"foo\S", "FOOa", true),
        (r"foo\S", "Foo ", false),
        (r"\p{Greek}foo", "ΩFOO", true),
        (r"(?P<Upper>foo)", "FOO", true),
        (r"(?x)foo # UPPER comment", "FOO", true),
        (r"[a-z]foo", "AFOO", true),
        (r"[A-Z]foo", "AFOO", false),
        (r"\x{41}foo", "afoo", false),
        (r"\p{Lu}", "a", false),
        (r"\p{Lu}", "A", true),
        ("éfoo", "ÉFOO", true),
        ("Éfoo", "éfoo", false),
        ("Foo", "foo", false),
        (r"(?i:FOO)", "foo", true),
    ] {
        let mut request = query(pattern);
        request.case_sensitivity = CaseSensitivity::Smart;
        assert_eq!(
            validate(&request).unwrap().is_match(text),
            expected,
            "{pattern}: {text}"
        );
    }
    let mut request = query(r"foo\S");
    request.pattern = Pattern::Literal;
    request.case_sensitivity = CaseSensitivity::Smart;
    assert!(!validate(&request).unwrap().is_match(r"FOO\S"));
    request.query = "foo.s".into();
    assert!(validate(&request).unwrap().is_match("FOO.S"));
}

#[test]
fn smart_case_agrees_for_indexed_current_and_unsaved_content() {
    let (_temporary, root) = fixture();
    fs::write(
        root.canonical_path().join("source.rs"),
        "FOOa\nΩFOO\nÉFOO\n",
    )
    .unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    for (pattern, line) in [(r"foo\S", 1), (r"\p{Greek}foo", 2), ("éfoo", 3)] {
        let mut request = query(pattern);
        request.case_sensitivity = CaseSensitivity::Smart;
        let indexed = service.search(&root, &request, &token).unwrap();
        assert_eq!(indexed.matches.len(), 1, "{pattern}");
        assert_eq!(indexed.matches[0].line_number, line);
        assert_eq!(indexed.freshness, Freshness::Indexed);
        request.mode = TextSearchMode::Current;
        let current = service.search(&root, &request, &token).unwrap();
        assert_eq!(current.matches, indexed.matches, "{pattern}");
        let document = DocumentContent {
            path: root.canonical_path().join("source.rs"),
            text: "FOOa\nΩFOO\nÉFOO\n".into(),
        };
        let unsaved = service.text(&root, &request, &[document], &token).unwrap();
        assert_eq!(unsaved.matches, indexed.matches, "{pattern}");
    }
}

fn fuzzy_query(query: &str, max_results: usize) -> FuzzyQuery {
    FuzzyQuery {
        query: query.into(),
        filters: Default::default(),
        max_results,
    }
}

#[test]
fn filtered_paths_rank_only_eligible_files_and_glob_keeps_its_own_ignore_rules() {
    let (_temporary, root) = fixture();
    let path = root.canonical_path();
    fs::create_dir(path.join("src")).unwrap();
    fs::write(path.join(".gitignore"), "ignored.rs\n").unwrap();
    for file in ["a.txt", "src/a.rs", "src/b.rs", ".hidden.rs", "ignored.rs"] {
        fs::write(path.join(file), "").unwrap();
    }
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let cancel = CancellationSource::new();
    let token = cancel.token();

    let mut fuzzy = fuzzy_query("", 1);
    fuzzy.filters.include_patterns = vec!["src/**".into()];
    fuzzy.filters.exclude_patterns = vec!["src/a.rs".into()];
    let files = service.fuzzy(&root, &fuzzy, &token).unwrap();
    assert_eq!(files.freshness, Freshness::Current);
    assert_eq!(files.total_match_count, 1);
    assert_eq!(files.matches[0].path, Path::new("src/b.rs"));

    let mut glob = GlobQuery {
        scope: PathBuf::new(),
        include_patterns: vec![],
        exclude_patterns: vec!["src/a.rs".into()],
        required_pattern: Some("**/*.rs".into()),
        max_results: 10,
    };
    assert_eq!(
        service.glob(&root, &glob, &token).unwrap().paths,
        [Path::new("src/b.rs")]
    );
    glob.include_patterns = vec!["ignored.rs".into()];
    assert_eq!(
        service.glob(&root, &glob, &token).unwrap().paths,
        [Path::new("ignored.rs")]
    );
    assert!(!service.index_status(&root, &token).unwrap().active);
    assert!(matches!(
        service.fuzzy(&root, &fuzzy_query("", 0), &token),
        Err(Error::InvalidInput(_))
    ));
    cancel.cancel();
    assert!(matches!(
        service.fuzzy(&root, &fuzzy, &token),
        Err(Error::Cancelled(_))
    ));
    assert!(matches!(
        service.glob(&root, &glob, &token),
        Err(Error::Cancelled(_))
    ));
}

#[test]
fn preferred_index_uses_ready_content_but_never_masks_unsaved_text() {
    let (_temporary, root) = fixture();
    let path = root.canonical_path().join("source.rs");
    fs::write(&path, "disk").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    service.search(&root, &query("disk"), &token).unwrap();
    let mut request = query("disk");
    request.mode = TextSearchMode::PreferIndexed;
    let disk = service.text(&root, &request, &[], &token).unwrap();
    assert_eq!(disk.freshness, Freshness::Indexed);
    assert_eq!(disk.matches.len(), 1);
    let document = DocumentContent {
        path,
        text: "unsaved".into(),
    };
    let edited = service.text(&root, &request, &[document], &token).unwrap();
    assert_eq!(edited.freshness, Freshness::Indexed);
    assert!(edited.matches.is_empty());
    assert_eq!(
        service.search(&root, &request, &token).unwrap().matches,
        disk.matches
    );
}

#[test]
fn file_and_content_queries_share_a_registration_and_disabled_index_is_explicit() {
    let (_temporary, root) = fixture();
    fs::write(root.canonical_path().join("image.png"), [0, 255, 0]).unwrap();
    fs::write(root.canonical_path().join("source.rs"), "needle\n").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let all = fuzzy_query("", 100);
    let found = service.fuzzy(&root, &all, &token).unwrap();
    assert_eq!(found.freshness, Freshness::Indexed);
    let empty = service
        .fuzzy(&root, &fuzzy_query("absent", 1), &token)
        .unwrap();
    assert!(empty.matches.is_empty());
    assert_eq!(empty.freshness, Freshness::Indexed);
    let paths = found
        .matches
        .into_iter()
        .map(|matched| matched.path)
        .collect::<Vec<_>>();
    assert_eq!(
        paths,
        [PathBuf::from("image.png"), PathBuf::from("source.rs")]
    );
    assert_eq!(
        service
            .search(&root, &query("needle"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    let count = || service.state.read().unwrap().indexes.len();
    assert_eq!(count(), 1);
    service.configure(Backend::Ripgrep).unwrap();
    let disk = service.fuzzy(&root, &all, &token).unwrap();
    assert_eq!(disk.freshness, Freshness::Current);
    assert_eq!(disk.total_match_count, paths.len());
    assert_eq!(count(), 0);
}

#[test]
fn both_engines_share_literals_unicode_filters_limits_and_current_reads() {
    let (_tmp, root) = fixture();
    fs::write(
        root.canonical_path().join("a.rs"),
        "let 搜索 = \"Kelvin\";\na.b\naxb\n",
    )
    .unwrap();
    fs::write(root.canonical_path().join("b.rs"), "Kelvin\n").unwrap();
    fs::write(root.canonical_path().join("c.txt"), "Kelvin\n").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let cancellation = CancellationSource::new();
    service.rebuild_index(&root, &cancellation.token()).unwrap();
    for backend in [Backend::Tgrep, Backend::Ripgrep] {
        service.configure(backend).unwrap();
        let mut q = query("kelvin");
        q.case_sensitivity = CaseSensitivity::Insensitive;
        q.include_patterns = vec!["a.rs".into(), "b.rs".into()];
        q.exclude_patterns = vec!["b.rs".into()];
        let result = service.search(&root, &q, &cancellation.token()).unwrap();
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].path, Path::new("a.rs"));
        match backend {
            Backend::Tgrep => {
                assert_eq!(result.freshness, Freshness::Indexed);
                assert_eq!(result.index_stats.as_ref().unwrap().candidates, 1);
            }
            Backend::Ripgrep => assert!(result.index_stats.is_none()),
        }
        assert_eq!(
            result.matches[0].ranges,
            [MatchRange { start: 14, end: 22 }]
        );
        let mut q = query("a.b");
        q.pattern = Pattern::Literal;
        q.mode = TextSearchMode::Current;
        let result = service.search(&root, &q, &cancellation.token()).unwrap();
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].line_number, 2);
        assert_eq!(result.freshness, Freshness::Current);
        assert!(result.index_stats.is_none());
        let mut q = query(".");
        q.max_results = 2;
        let result = service.search(&root, &q, &cancellation.token()).unwrap();
        assert_eq!(result.matches.len(), 2);
        assert!(result.limit_hit);
        q.scope = "b.rs".into();
        q.max_results = 1;
        assert!(
            !service
                .search(&root, &q, &cancellation.token())
                .unwrap()
                .limit_hit
        );
    }
}

#[test]
fn current_engines_return_complete_multiline_ranges_with_unicode_and_crlf() {
    let (_temporary, root) = fixture();
    fs::write(
        root.canonical_path().join("main.txt"),
        "中文😀 first\r\nsecond end\r\nfirst\nsecond\n",
    )
    .unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    for backend in [Backend::Tgrep, Backend::Ripgrep] {
        service.configure(backend).unwrap();
        let mut q = query("first\nsecond");
        q.pattern = Pattern::Literal;
        q.mode = TextSearchMode::Current;
        let result = service.search(&root, &q, &token).unwrap();
        assert_eq!(result.matches.len(), 2, "{backend:?}");
        assert_eq!(result.matches[0].line_number, 1);
        assert_eq!(result.matches[0].content, "中文😀 first\r\nsecond end");
        let range = result.matches[0].ranges[0];
        assert_eq!(
            &result.matches[0].content[range.start..range.end],
            "first\r\nsecond"
        );
        assert_eq!(result.matches[1].line_number, 3);
        q.pattern = Pattern::Regex;
        q.query = "(first)\n(second)".into();
        assert_eq!(service.search(&root, &q, &token).unwrap().matches.len(), 2);
        q.query = r"^first\s+second$".into();
        let result = service.search(&root, &q, &token).unwrap();
        assert_eq!(result.matches.len(), 1, "{backend:?}");
        assert_eq!(result.matches[0].line_number, 3);
        q.query = r"^second end$".into();
        let result = service.search(&root, &q, &token).unwrap();
        assert_eq!(result.matches.len(), 1, "{backend:?}");
        assert_eq!(result.matches[0].line_number, 2);
        assert_eq!(result.matches[0].content, "second end");
        q.query = "first\nsecond".into();
        q.pattern = Pattern::Literal;
        let result = service
            .text(
                &root,
                &q,
                &[DocumentContent {
                    path: root.canonical_path().join("main.txt"),
                    text: "中文😀 first\r\nsecond unsaved\r\n".into(),
                }],
                &token,
            )
            .unwrap();
        assert_eq!(result.matches.len(), 1);
        assert_eq!(result.matches[0].content, "中文😀 first\r\nsecond unsaved");
    }
}

#[test]
fn empty_editor_view_retains_indexed_globs_and_paged_statistics() {
    let (_temporary, dir) = fixture();
    fs::write(
        dir.canonical_path().join("source.rs"),
        "indexed_glob_marker\n".repeat(3),
    )
    .unwrap();
    fs::write(
        dir.canonical_path().join("other.txt"),
        "indexed_glob_marker\n",
    )
    .unwrap();
    let service = Arc::new(Service::new(Backend::Tgrep, ripgrep(), None).unwrap());
    let token = CancellationSource::new().token();
    service.rebuild_index(&dir, &token).unwrap();
    let mut q = query("indexed_glob_marker");
    q.include_patterns = vec!["*.rs".into()];
    let result = service.text(&dir, &q, &[], &token).unwrap();
    assert_eq!(result.freshness, Freshness::Indexed);
    assert_eq!(result.matches.len(), 3);
    let expected = result.index_stats.unwrap();
    assert_eq!(expected.candidates, 1);
    let jobs = Jobs::new(dir, service);
    let id = jobs.start(Owner::new(1), q).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let first = jobs.read(Owner::new(1), &id, 0, 1).unwrap();
        if first.index_stats.is_some() {
            assert!(!first.completed);
            assert_eq!(first.index_stats, Some(expected.clone()));
            let last = jobs
                .read(Owner::new(1), &id, first.next_match, 100)
                .unwrap();
            assert!(last.completed);
            assert_eq!(last.index_stats, Some(expected));
            break;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn consumers_share_one_session_and_observed_writes_across_backend_changes() {
    let (_tmp, root) = fixture();
    let profile = tempfile::tempdir().unwrap();
    let storage = Arc::new(IndexStore::open(profile.path()).unwrap());
    let path = root.canonical_path().join("source.rs");
    fs::write(&path, "before_marker\n").unwrap();
    let service = Arc::new(Service::new(Backend::Tgrep, ripgrep(), Some(storage.clone())).unwrap());
    let caller_a: Arc<dyn Search> = service.clone();
    let caller_b: Arc<dyn Search> = service.clone();
    let token = CancellationSource::new().token();
    assert!(!service.index_status(&root, &token).unwrap().active);
    service.rebuild_index(&root, &token).unwrap();
    assert_eq!(
        caller_a
            .search(&root, &query("before_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    service.configure(Backend::Ripgrep).unwrap();
    fs::write(&path, "latest_marker\n").unwrap();
    service.paths_changed(&root, &[path]);
    service.configure(Backend::Tgrep).unwrap();
    assert_eq!(
        caller_b
            .search(&root, &query("latest_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    assert!(
        caller_a
            .search(&root, &query("before_marker"), &token)
            .unwrap()
            .matches
            .is_empty()
    );
    service.configure(Backend::Ripgrep).unwrap();
    assert_eq!(
        service.index_status(&root, &token).unwrap(),
        IndexStatus::default()
    );
    assert_eq!(
        service.clear_index(&root, &token).unwrap(),
        ClearOutcome::Cleared
    );
}

#[test]
fn concurrent_first_consumers_publish_one_registration_and_release_extra_references() {
    let (_temporary, root) = fixture();
    let path = root.canonical_path().join("source.rs");
    fs::write(&path, "before_marker\n").unwrap();
    let profile = tempfile::tempdir().unwrap();
    let storage = Arc::new(IndexStore::open(profile.path()).unwrap());
    let service = Service::new(Backend::Tgrep, ripgrep(), Some(storage)).unwrap();
    let token = CancellationSource::new().token();
    let barrier = std::sync::Barrier::new(3);
    let (first, second) = std::thread::scope(|scope| {
        let register = || {
            barrier.wait();
            service.index_for(&root, &token).unwrap().unwrap()
        };
        let first = scope.spawn(register);
        let second = scope.spawn(register);
        barrier.wait();
        (first.join().unwrap(), second.join().unwrap())
    });
    assert!(Arc::ptr_eq(&first.index, &second.index));
    fs::write(&path, "after_marker\n").unwrap();
    service.paths_changed(&root, &[path]);
    assert_eq!(
        service
            .search(&root, &query("after_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    drop(first);
    drop(second);
    service.configure(Backend::Ripgrep).unwrap();
    assert_eq!(
        service.clear_index(&root, &token).unwrap(),
        ClearOutcome::Cleared
    );
}

#[test]
fn rejects_invalid_scopes_patterns_and_honors_cancellation_before_starting() {
    let (_tmp, root) = fixture();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    for q in [
        query("("),
        Query {
            scope: "../outside".into(),
            ..query("needle")
        },
        Query {
            include_patterns: vec!["!src".into()],
            ..query("needle")
        },
    ] {
        assert!(matches!(
            service.search(&root, &q, &token),
            Err(Error::InvalidInput(_))
        ));
    }
    let cancelled = CancellationSource::new();
    cancelled.cancel();
    assert!(matches!(
        service.search(&root, &query("needle"), &cancelled.token()),
        Err(Error::Cancelled(_))
    ));
    assert!(!service.index_status(&root, &token).unwrap().active);
}

#[test]
fn jobs_page_more_than_agent_limit_and_enforce_ownership() {
    let (_tmp, root) = fixture();
    fs::write(
        root.canonical_path().join("source.rs"),
        "needle\n".repeat(151),
    )
    .unwrap();
    let service = Arc::new(Service::new(Backend::Tgrep, ripgrep(), None).unwrap());
    let jobs = Jobs::new(root, service);
    let id = jobs
        .start(
            Owner::new(1),
            Query {
                max_results: 150,
                mode: TextSearchMode::Current,
                ..query("needle")
            },
        )
        .unwrap();
    assert_eq!(
        jobs.read(Owner::new(2), &id, 0, 100),
        Err(JobError::NotOwner)
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let page = jobs.read(Owner::new(1), &id, 0, 100).unwrap();
        assert_eq!(page.error, None);
        assert!(
            !page.completed,
            "unread pages must remain available to clients"
        );
        if page.matches.len() == 100 {
            let last = jobs.read(Owner::new(1), &id, page.next_match, 100).unwrap();
            if last.completed {
                assert_eq!(last.error, None);
                assert_eq!(last.matches.len(), 50);
                assert!(last.limit_hit);
                assert_eq!(last.freshness, Some(Freshness::Current));
                break;
            }
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    jobs.cancel(Owner::new(1), &id).unwrap();
    assert_eq!(
        jobs.read(Owner::new(1), &id, 0, 100),
        Err(JobError::NotFound)
    );
}

#[cfg(unix)]
#[test]
fn current_ripgrep_queries_are_cancelled_and_drained_before_directory_release() {
    use std::os::unix::fs::PermissionsExt;
    for (backend, glob) in [
        (Backend::Tgrep, false),
        (Backend::Ripgrep, false),
        (Backend::Tgrep, true),
    ] {
        let (_temporary, root) = fixture();
        let executable = root.canonical_path().join("slow-search");
        let marker = root.canonical_path().join("pid");
        fs::write(&executable, "#!/bin/sh\necho $$ > pid\nexec sleep 30\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        let service = Service::new(
            backend,
            RipgrepExecutable::from_path(&executable).unwrap(),
            None,
        )
        .unwrap();
        let cancellation = CancellationSource::new();
        let token = cancellation.token();
        let mut request = query("needle");
        request.mode = TextSearchMode::Current;
        let drain = CancellationSource::new();
        let run = || {
            if glob {
                let query = GlobQuery {
                    scope: PathBuf::new(),
                    include_patterns: Vec::new(),
                    exclude_patterns: Vec::new(),
                    required_pattern: None,
                    max_results: 1,
                };
                service.glob_snapshot(&root, &query, &token).map(|_| ())
            } else {
                service.search(&root, &request, &token).map(|_| ())
            }
        };
        std::thread::scope(|threads| {
            let worker = threads.spawn(run);
            let deadline = Instant::now() + Duration::from_secs(5);
            let pid = loop {
                if let Some(pid) = fs::read_to_string(&marker)
                    .ok()
                    .and_then(|value| value.trim().parse::<u32>().ok())
                {
                    break pid;
                }
                assert!(Instant::now() < deadline, "rg did not start: {backend:?}");
                std::thread::sleep(Duration::from_millis(5));
            };
            let release =
                threads.spawn(|| service.release_directory(root.canonical_path(), &drain.token()));
            loop {
                let state = service.state.read().unwrap();
                let directory = state.indexes.get(&root.id()).unwrap();
                let draining = directory.state.lock().unwrap().admission == Admission::Draining;
                drop(state);
                if draining {
                    break;
                }
                assert!(Instant::now() < deadline, "release did not wait for rg");
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(!release.is_finished());
            assert!(run().is_err());
            cancellation.cancel();
            assert!(matches!(worker.join().unwrap(), Err(Error::Cancelled(_))));
            release.join().unwrap().unwrap();
            assert!(
                !std::process::Command::new("kill")
                    .args(["-0", &pid.to_string()])
                    .stderr(std::process::Stdio::null())
                    .status()
                    .unwrap()
                    .success()
            );
        });
        assert!(service.state.read().unwrap().indexes.is_empty());
        assert!(service.repositories.lock().unwrap().is_empty());
    }
}

#[cfg(unix)]
#[test]
fn cancelling_a_running_ripgrep_query_reaps_its_process() {
    use std::os::unix::fs::PermissionsExt;
    let (_tmp, root) = fixture();
    let executable = root.canonical_path().join("slow-search");
    let marker = root.canonical_path().join("pid");
    fs::write(&executable, "#!/bin/sh\necho $$ > pid\nexec sleep 30\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let service = Service::new(
        Backend::Ripgrep,
        RipgrepExecutable::from_path(&executable).unwrap(),
        None,
    )
    .unwrap();
    let cancellation = CancellationSource::new();
    let token = cancellation.token();
    let worker = std::thread::spawn(move || service.search(&root, &query("needle"), &token));
    let deadline = Instant::now() + Duration::from_secs(5);
    let pid = loop {
        if let Some(pid) = fs::read_to_string(&marker)
            .ok()
            .and_then(|value| value.trim().parse::<u32>().ok())
        {
            break pid;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    cancellation.cancel();
    assert!(matches!(worker.join().unwrap(), Err(Error::Cancelled(_))));
    assert!(
        !std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn cancelling_one_owner_does_not_cancel_another_owners_running_query() {
    use std::sync::Mutex;
    use std::sync::mpsc;

    struct ControlledSearch {
        started: mpsc::Sender<String>,
        stopped: mpsc::Sender<String>,
        release: Mutex<mpsc::Receiver<()>>,
    }
    impl Search for ControlledSearch {
        fn search(&self, _: &Dir, _: &Query, _: &CancellationToken) -> Result<SearchResult, Error> {
            unreachable!("jobs should subscribe to progress")
        }
        fn search_stream(
            &self,
            _: &Dir,
            query: &Query,
            cancellation: &CancellationToken,
            mut progress: crate::SearchProgress,
        ) -> Result<SearchResult, Error> {
            let row = Match {
                path: "source.rs".into(),
                line_number: 1,
                content: query.query.clone(),
                ranges: vec![MatchRange {
                    start: 0,
                    end: query.query.len(),
                }],
            };
            progress(vec![row.clone()])?;
            self.started.send(query.query.clone()).unwrap();
            if query.query == "cancel-me" {
                let deadline = Instant::now() + Duration::from_secs(5);
                while !cancellation.is_cancelled() && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(1));
                }
                assert!(
                    cancellation.is_cancelled(),
                    "job cancellation was not forwarded"
                );
                self.stopped.send(query.query.clone()).unwrap();
                return Err(Error::Cancelled("caller cancelled".into()));
            }
            self.release
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            assert!(
                !cancellation.is_cancelled(),
                "another caller cancelled this query"
            );
            Ok(SearchResult {
                matches: vec![Match {
                    line_number: 2,
                    ..row
                }],
                limit_hit: false,
                freshness: Freshness::Current,
                index_stats: None,
            })
        }
    }
    let (_temporary, root) = fixture();
    let (started_tx, started_rx) = mpsc::channel();
    let (stopped_tx, stopped_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let jobs = Jobs::new(
        root,
        Arc::new(ControlledSearch {
            started: started_tx,
            stopped: stopped_tx,
            release: Mutex::new(release_rx),
        }),
    );
    let first = jobs.start(Owner::new(1), query("cancel-me")).unwrap();
    let second = jobs.start(Owner::new(2), query("keep-me")).unwrap();
    let mut started = (0..2)
        .map(|_| started_rx.recv_timeout(Duration::from_secs(5)).unwrap())
        .collect::<Vec<_>>();
    started.sort();
    assert_eq!(started, ["cancel-me", "keep-me"]);
    assert_eq!(jobs.cancel(Owner::new(2), &first), Err(JobError::NotOwner));
    assert_eq!(
        jobs.read(Owner::new(1), &second, 0, 100),
        Err(JobError::NotOwner)
    );
    jobs.cancel(Owner::new(1), &first).unwrap();
    assert_eq!(
        stopped_rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        "cancel-me"
    );
    assert_eq!(
        jobs.read(Owner::new(1), &first, 0, 100),
        Err(JobError::NotFound)
    );
    let first_page = jobs.read(Owner::new(2), &second, 0, 100).unwrap();
    assert!(!first_page.completed);
    assert_eq!(first_page.freshness, None);
    assert_eq!(first_page.matches.len(), 1);
    assert_eq!(first_page.matches[0].line_number, 1);
    assert_eq!(first_page.matches[0].content, "keep-me");
    release_tx.send(()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let page = jobs
            .read(Owner::new(2), &second, first_page.next_match, 100)
            .unwrap();
        if page.completed {
            assert_eq!(page.error, None);
            assert_eq!(page.matches.len(), 1);
            assert_eq!(page.matches[0].line_number, 2);
            assert_eq!(page.matches[0].content, "keep-me");
            break;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    }
    jobs.cancel(Owner::new(2), &second).unwrap();
}

#[test]
fn revoking_directory_authorization_cancels_jobs_and_blocks_further_reads() {
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    struct Blocking {
        started: AtomicBool,
        stopped: AtomicBool,
    }
    impl Search for Blocking {
        fn search(
            &self,
            _: &Dir,
            _: &Query,
            cancellation: &CancellationToken,
        ) -> Result<SearchResult, Error> {
            self.started.store(true, Ordering::Release);
            while !cancellation.is_cancelled() {
                std::thread::sleep(Duration::from_millis(1));
            }
            self.stopped.store(true, Ordering::Release);
            Err(Error::Cancelled("revoked".into()))
        }
    }
    let (_temporary, root) = fixture();
    let grant = Grant::for_environment(
        root,
        GrantSource::HostConfiguration,
        Permissions::new([Permission::SearchFiles]),
    );
    let search = Arc::new(Blocking {
        started: AtomicBool::new(false),
        stopped: AtomicBool::new(false),
    });
    let jobs = Jobs::new_authorized(
        grant.authorize(Permission::SearchFiles).unwrap(),
        search.clone(),
    )
    .unwrap();
    let id = jobs.start(Owner::new(1), query("needle")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !search.started.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    }
    grant.revoke();
    while !search.stopped.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(
        jobs.read(Owner::new(1), &id, 0, 100),
        Err(JobError::Unavailable)
    );
    assert_eq!(
        jobs.start(Owner::new(1), query("needle")),
        Err(JobError::Unavailable)
    );
}

#[test]
fn unsaved_documents_replace_disk_matches_without_starving_search_limits() {
    let (_temporary, dir) = fixture();
    fs::write(dir.canonical_path().join("a.rs"), "needle\n".repeat(110)).unwrap();
    fs::write(dir.canonical_path().join("b.rs"), "needle on disk\n").unwrap();
    fs::write(dir.canonical_path().join("c.txt"), "needle excluded\n").unwrap();
    let service = Service::new(Backend::Ripgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let documents = vec![
        DocumentContent {
            path: dir.canonical_path().join("a.rs"),
            text: "removed matches\n".into(),
        },
        DocumentContent {
            path: dir.canonical_path().join("c.txt"),
            text: "needle unsaved\n".into(),
        },
    ];
    for backend in [Backend::Ripgrep, Backend::Tgrep] {
        service.configure(backend).unwrap();
        let mut q = query("needle");
        q.max_results = 1;
        q.include_patterns = vec!["*.rs".into()];
        let result = service.text(&dir, &q, &documents, &token).unwrap();
        assert_eq!(
            result
                .matches
                .iter()
                .map(|found| (found.path.as_path(), found.content.as_str()))
                .collect::<Vec<_>>(),
            [(Path::new("b.rs"), "needle on disk")]
        );
        assert!(!result.limit_hit);
        q.include_patterns.clear();
        q.scope = "c.txt".into();
        let result = service.text(&dir, &q, &documents, &token).unwrap();
        assert_eq!(result.matches[0].content, "needle unsaved");
        q.exclude_patterns = vec!["c.txt".into()];
        assert!(
            service
                .text(&dir, &q, &documents, &token)
                .unwrap()
                .matches
                .is_empty()
        );
    }
}

#[test]
fn linked_worktrees_share_storage_until_the_last_registration_is_released() {
    use std::process::Command;
    let temporary = tempfile::tempdir().unwrap();
    let git = |root: &Path, args: &[&str]| {
        let output = Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(temporary.path(), &["init", "-b", "main"]);
    git(temporary.path(), &["config", "user.name", "Search Test"]);
    git(
        temporary.path(),
        &["config", "user.email", "search@example.test"],
    );
    fs::write(temporary.path().join("source.rs"), "base_marker\n").unwrap();
    git(temporary.path(), &["add", "."]);
    git(temporary.path(), &["commit", "-m", "base"]);
    let linked = tempfile::tempdir().unwrap();
    let path = linked.path().join("worktree");
    git(
        temporary.path(),
        &["worktree", "add", "-b", "agent", path.to_str().unwrap()],
    );
    let root = Dir::open_local(temporary.path()).unwrap();
    let worktree = Dir::open_local(path).unwrap();
    let profile = tempfile::tempdir().unwrap();
    let storage = Arc::new(IndexStore::open(profile.path()).unwrap());
    let service = Service::new(Backend::Tgrep, ripgrep(), Some(Arc::clone(&storage))).unwrap();
    let token = CancellationSource::new().token();
    assert_eq!(
        service
            .search(&root, &query("base_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    assert_eq!(
        service
            .search(&worktree, &query("base_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    let common = Dir::open_local(root.canonical_path().join(".git")).unwrap();
    let directory = storage.index_directory(&common.id());
    let namespaces = fs::read_dir(
        directory
            .join(tgrep::index_directory_name())
            .join("tgrep-managed-v2"),
    )
    .unwrap()
    .map(|entry| entry.unwrap().path())
    .collect::<Vec<_>>();
    assert_eq!(namespaces.len(), 1);
    let bases = fs::read_dir(namespaces[0].join("objects"))
        .unwrap()
        .filter(|entry| {
            entry
                .as_ref()
                .unwrap()
                .path()
                .join("generation.tgm")
                .is_file()
        })
        .count();
    assert_eq!(bases, 1);
    assert_eq!(
        service.clear_index(&worktree, &token).unwrap(),
        ClearOutcome::InUse
    );
    service
        .release_directory(worktree.canonical_path(), &token)
        .unwrap();
    assert!(!service.index_status(&worktree, &token).unwrap().active);
    assert_eq!(
        service.clear_index(&root, &token).unwrap(),
        ClearOutcome::InUse
    );
    assert!(!worktree.canonical_path().join(".git").is_dir());
    // The test's directory capability also pins the Windows checkout independently of tgrep.
    let checkout_root = worktree.canonical_path().to_path_buf();
    drop(worktree);
    git(
        temporary.path(),
        &["worktree", "remove", checkout_root.to_str().unwrap()],
    );
    // Cleanup retries must not reopen a checkout already removed by the preceding attempt.
    service.release_directory(&checkout_root, &token).unwrap();
    assert_eq!(
        service
            .search(&root, &query("base_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
    assert_eq!(
        service.clear_index(&root, &token).unwrap(),
        ClearOutcome::Cleared
    );
    assert!(!directory.exists());
}

#[test]
fn rebuilds_wait_for_the_same_repository_without_blocking_other_repositories() {
    let (_first_tmp, first) = fixture();
    let (_second_tmp, second) = fixture();
    fs::write(first.canonical_path().join("first.txt"), "first").unwrap();
    fs::write(second.canonical_path().join("second.txt"), "second").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    service
        .indexed_fuzzy(&first, "first", 1, &token)
        .unwrap()
        .unwrap();
    service
        .indexed_fuzzy(&second, "second", 1, &token)
        .unwrap()
        .unwrap();
    let second_index = service.index_for(&second, &token).unwrap().unwrap();
    let second_rebuild = second_index.index.storage.rebuild.lock().unwrap();
    service
        .release_directory(first.canonical_path(), &token)
        .unwrap();
    assert!(service.rebuild_index(&first, &token).unwrap().ready);
    let cancel = CancellationSource::new();
    std::thread::scope(|scope| {
        let (tx, rx) = std::sync::mpsc::channel();
        let service = &service;
        let second = &second;
        let waiting = cancel.token();
        scope.spawn(move || {
            tx.send(service.rebuild_index(second, &waiting)).unwrap();
        });
        let deadline = Instant::now() + Duration::from_secs(2);
        let directory = &second_index._directory.directory;
        let admitted = loop {
            if directory.state.lock().unwrap().active == 2 {
                break true;
            }
            if Instant::now() >= deadline {
                break false;
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        let pending = matches!(rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty));
        cancel.cancel();
        let result = rx.recv_timeout(Duration::from_secs(2));
        drop(second_rebuild);
        assert!(
            admitted && pending,
            "second rebuild must wait for the same index"
        );
        assert!(matches!(result.unwrap(), Err(Error::Cancelled(_))));
    });
    assert_eq!(
        service
            .indexed_fuzzy(&second, "second", 1, &token)
            .unwrap()
            .unwrap()
            .matches[0]
            .path,
        Path::new("second.txt")
    );
}

#[test]
fn directory_drain_observes_cancellation_and_keeps_its_registration_usable() {
    let (_temporary, root) = fixture();
    fs::write(root.canonical_path().join("source.rs"), "needle").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let active_query = service.index_for(&root, &token).unwrap().unwrap();
    let cancel = CancellationSource::new();
    std::thread::scope(|scope| {
        let _active_query = active_query;
        let service = &service;
        let root = &root;
        let token = &token;
        let cancel = &cancel;
        let (tx, rx) = std::sync::mpsc::channel();
        scope.spawn(move || {
            tx.send(service.release_directory(root.canonical_path(), &cancel.token()))
                .unwrap();
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let state = service.state.read().unwrap();
            let directory = state.indexes.get(&root.id()).unwrap();
            let draining = directory.state.lock().unwrap().admission == Admission::Draining;
            drop(state);
            if draining {
                break;
            }
            assert!(Instant::now() < deadline, "release did not start draining");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(
            service.indexed_fuzzy(&root, "source", 1, &token).is_err(),
            "draining roots must reject new queries"
        );
        assert!(matches!(
            rx.try_recv(),
            Err(std::sync::mpsc::TryRecvError::Empty)
        ));
        let changed = root.canonical_path().join("source.rs");
        fs::write(&changed, "after_drain_marker").unwrap();
        service.paths_changed(root, &[changed]);
        cancel.cancel();
        assert!(matches!(
            rx.recv_timeout(Duration::from_secs(2)).unwrap(),
            Err(Error::Cancelled(_))
        ));
    });
    assert_eq!(
        service
            .search(&root, &query("after_drain_marker"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
    assert!(!service.index_status(&root, &token).unwrap().active);
}

#[test]
fn releasing_the_last_directory_returns_its_storage_lease_without_disabling_search() {
    let (_temporary, root) = fixture();
    fs::write(root.canonical_path().join("source.rs"), "needle").unwrap();
    let profile = tempfile::tempdir().unwrap();
    let storage = Arc::new(IndexStore::open(profile.path()).unwrap());
    let service = Service::new(Backend::Tgrep, ripgrep(), Some(storage)).unwrap();
    let token = CancellationSource::new().token();
    service
        .indexed_fuzzy(&root, "source", 1, &token)
        .unwrap()
        .unwrap();
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
    let status = service.index_status(&root, &token).unwrap();
    assert!(status.enabled);
    assert!(!status.active);
    assert_eq!(
        service.clear_index(&root, &token).unwrap(),
        ClearOutcome::Cleared
    );
    assert_eq!(
        service
            .search(&root, &query("needle"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
}

#[test]
fn rescheduling_warmup_does_not_reset_a_retained_roots_idle_deadline() {
    let tmp = tempfile::tempdir().unwrap();
    let root = Dir::open_local(tmp.path()).unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    service.prepare_index(&root, &token).unwrap();
    let directory = service.state.read().unwrap().indexes[&root.id()].clone();
    let last_used = Instant::now() - Duration::from_secs(60);
    directory.state.lock().unwrap().last_used = last_used;
    service.prepare_index(&root, &token).unwrap();
    assert_eq!(directory.state.lock().unwrap().last_used, last_used);
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
    assert!(!service.index_status(&root, &token).unwrap().active);
}

#[test]
fn retirement_holds_the_opening_gate_until_the_old_session_and_lease_are_gone() {
    let tmp = tempfile::tempdir().unwrap();
    let root = Dir::open_local(tmp.path()).unwrap();
    let service = Arc::new(Service::new(Backend::Tgrep, ripgrep(), None).unwrap());
    let token = CancellationSource::new().token();
    let path = tmp.path().join("source.rs");
    fs::write(&path, "before_retirement").unwrap();
    assert_eq!(
        service
            .search(&root, &query("before_retirement"), &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    let active = service.index_for(&root, &token).unwrap().unwrap();
    assert!(service.begin_retirement(root.canonical_path()).is_none());
    drop(active);
    let pending = service.begin_retirement(root.canonical_path()).unwrap();
    assert!(!service.index_status(&root, &token).unwrap().active);
    fs::write(&path, "after_retirement").unwrap();
    std::thread::scope(|scope| {
        let next = scope.spawn(|| service.search(&root, &query("after_retirement"), &token));
        let deadline = Instant::now() + Duration::from_secs(5);
        while pending.directory.state.lock().unwrap().active < 2 {
            assert!(
                Instant::now() < deadline,
                "new search did not enter the opening gate"
            );
            std::thread::yield_now();
        }
        assert!(!next.is_finished());
        drop(pending);
        assert_eq!(next.join().unwrap().unwrap().matches.len(), 1);
    });
    assert!(service.index_status(&root, &token).unwrap().active);
    service.retire_directories(BTreeSet::from([root.canonical_path().to_owned()]));
    service
        .release_directory(root.canonical_path(), &token)
        .unwrap();
    assert!(service.registration(root.canonical_path()).is_none());
}

#[test]
fn strong_drain_and_backend_change_wait_for_retiring_processes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = Dir::open_local(tmp.path()).unwrap();
    let service = Arc::new(Service::new(Backend::Tgrep, ripgrep(), None).unwrap());
    let token = CancellationSource::new().token();
    for configure in [false, true] {
        service.prepare_index(&root, &token).unwrap();
        let pending = service.begin_retirement(root.canonical_path()).unwrap();
        std::thread::scope(|scope| {
            let drain = scope.spawn(|| {
                if configure {
                    service.configure(Backend::Ripgrep)
                } else {
                    service.release_directory(root.canonical_path(), &token)
                }
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            while pending.directory.state.lock().unwrap().admission != Admission::Draining {
                assert!(Instant::now() < deadline, "expected a synchronous drain");
                std::thread::yield_now();
            }
            assert!(!drain.is_finished());
            drop(pending);
            drain.join().unwrap().unwrap();
        });
        assert!(service.registration(root.canonical_path()).is_none());
    }
    assert_eq!(service.backend(), Backend::Ripgrep);
}

#[test]
fn glob_validates_external_edits_even_without_a_content_index() {
    let (_temp, dir) = fixture();
    let service = Service::new(Backend::Ripgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let query = GlobQuery {
        scope: PathBuf::new(),
        include_patterns: vec!["**/*.rs".into()],
        exclude_patterns: Vec::new(),
        required_pattern: None,
        max_results: 1,
    };
    let read = || service.glob(&dir, &query, &token).unwrap();
    let a = dir.canonical_path().join("before.rs");
    let b = dir.canonical_path().join("after.rs");
    fs::write(&a, "a").unwrap();
    assert_eq!(read().paths, [PathBuf::from("before.rs")]);
    fs::rename(&a, &b).unwrap();
    assert_eq!(read().paths, [PathBuf::from("after.rs")]);
    fs::remove_file(&b).unwrap();
    service.paths_changed(&dir, &[b]);
    assert_eq!(read().total_matches, 0);
    assert!(!service.index_status(&dir, &token).unwrap().active);
    service
        .release_directory(dir.canonical_path(), &token)
        .unwrap();
    fs::write(&a, "b").unwrap();
    assert_eq!(read().paths, [PathBuf::from("before.rs")]);
}

#[test]
fn glob_catalog_matches_the_live_walk_and_falls_back_for_pruned_directories() {
    let (_temp, dir) = fixture();
    let root = dir.canonical_path();
    for folder in ["src", ".private", "target", "node_modules"] {
        fs::create_dir(root.join(folder)).unwrap();
        fs::write(root.join(folder).join("main.rs"), "marker").unwrap();
    }
    fs::write(root.join("src/ignored.rs"), "ignored").unwrap();
    fs::write(root.join(".gitignore"), "ignored.rs\n").unwrap();
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let mut query = GlobQuery {
        scope: PathBuf::new(),
        include_patterns: vec!["**/*.rs".into()],
        exclude_patterns: vec![],
        required_pattern: None,
        max_results: 100,
    };
    let compare = |query: &GlobQuery, indexed: bool| {
        let expected = service.glob(&dir, query, &token).unwrap();
        let result = service.indexed_glob(&dir, query, &token).unwrap();
        assert_eq!(result.is_some(), indexed);
        if let Some(found) = result {
            assert_eq!(found, expected);
        }
        assert_eq!(
            service.glob_snapshot(&dir, query, &token).unwrap(),
            expected
        );
    };
    compare(&query, false);
    assert!(!service.index_status(&dir, &token).unwrap().active);
    service.prepare_index(&dir, &token).unwrap();
    compare(&query, true);
    query.include_patterns.clear();
    compare(&query, true);
    query.exclude_patterns = vec!["src".into(), "node_modules".into()];
    compare(&query, true);
    query.include_patterns.push(".private".into());
    query.include_patterns.push("**/*.rs".into());
    compare(&query, false);
    query.scope = ".private".into();
    compare(&query, false);
    service.configure(Backend::Ripgrep).unwrap();
    compare(&query, false);
}

#[test]
fn unrelated_editor_documents_keep_the_index_and_do_not_expose_ignored_files() {
    let (_temporary, dir) = fixture();
    let root = dir.canonical_path();
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join(".gitignore"), "ignored.rs\n").unwrap();
    for file in [
        "src/visible.rs",
        "src/ignored.rs",
        "src/.hidden.rs",
        "notes.rs",
        "src/notes.md",
    ] {
        fs::write(root.join(file), "needle").unwrap();
    }
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    let token = CancellationSource::new().token();
    let mut q = query("needle");
    q.scope = "src".into();
    q.include_patterns.push("*.rs".into());
    let clean = service.search(&dir, &q, &token).unwrap();
    assert_eq!(clean.freshness, Freshness::Indexed);
    assert_eq!(clean.matches.len(), 1);
    q.mode = TextSearchMode::PreferIndexed;
    let docs = ["notes.rs", "src/notes.md"].map(|name| DocumentContent {
        path: root.join(name),
        text: "needle".into(),
    });
    let edited = service.text(&dir, &q, &docs, &token).unwrap();
    assert_eq!(edited.matches, clean.matches);
    assert_eq!(edited.freshness, Freshness::Indexed);
    let (files, freshness) = service
        .summaries(&dir, &q, &docs, SummaryMode::Files, &token)
        .unwrap();
    assert_eq!(freshness, Freshness::Indexed);
    assert_eq!(
        files.files,
        [FileSummary {
            path: "src/visible.rs".into(),
            lines: None
        }]
    );
}

#[test]
fn projected_results_count_lines_before_limiting_files_and_shadow_only_the_named_path() {
    let (_temporary, dir) = fixture();
    let root = dir.canonical_path();
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join("a.rs"), "needle stale\n").unwrap();
    fs::write(root.join("src/a.rs"), "needle needle\n".repeat(135)).unwrap();
    fs::write(root.join("src/b.rs"), "needle\n").unwrap();
    let token = CancellationSource::new().token();
    let docs = [
        DocumentContent {
            path: root.join("a.rs"),
            text: "edited".into(),
        },
        DocumentContent {
            path: root.join("src/b.rs"),
            text: "needle needle\nneedle\n".into(),
        },
    ];
    let service = Service::new(Backend::Tgrep, ripgrep(), None).unwrap();
    for (mode, expected) in [
        (TextSearchMode::WaitForIndex, Freshness::Indexed),
        (TextSearchMode::Current, Freshness::Current),
    ] {
        let mut q = query("needle");
        q.mode = mode;
        q.max_results = 1;
        let (counts, freshness) = service
            .summaries(&dir, &q, &docs, SummaryMode::Count, &token)
            .unwrap();
        assert_eq!(freshness, expected);
        assert!(counts.limit_hit);
        assert_eq!(
            counts.files,
            [FileSummary {
                path: "src/a.rs".into(),
                lines: Some(135)
            }]
        );
        q.max_results = 2;
        let (counts, _) = service
            .summaries(&dir, &q, &docs, SummaryMode::Count, &token)
            .unwrap();
        assert!(!counts.limit_hit);
        assert_eq!(
            counts.files[1],
            FileSummary {
                path: "src/b.rs".into(),
                lines: Some(2)
            }
        );
        let (paths, _) = service
            .summaries(&dir, &q, &docs, SummaryMode::Files, &token)
            .unwrap();
        assert!(!paths.limit_hit);
        assert_eq!(
            paths
                .files
                .iter()
                .map(|f| f.path.as_path())
                .collect::<Vec<_>>(),
            [Path::new("src/a.rs"), Path::new("src/b.rs")]
        );
        q.scope = "src/b.rs".into();
        let (counts, freshness) = service
            .summaries(&dir, &q, &docs, SummaryMode::Count, &token)
            .unwrap();
        assert_eq!(freshness, Freshness::Current);
        assert_eq!(counts.files[0].lines, Some(2));
    }
}

#[test]
fn streamed_rows_are_ordered_complete_and_never_repeated_in_the_tail() {
    let (_temporary, dir) = fixture();
    for name in ["a.rs", "b.rs"] {
        fs::write(
            dir.canonical_path().join(name),
            "needle needle\r\n".repeat(101),
        )
        .unwrap();
    }
    let token = CancellationSource::new().token();
    let q = Query {
        max_results: 151,
        mode: TextSearchMode::Current,
        ..query("needle")
    };
    for engine in [
        crate::ripgrep::Engine::Automatic(ripgrep()),
        crate::ripgrep::Engine::External(ripgrep()),
    ] {
        let regex = validate(&q).unwrap();
        let expected = engine
            .search(&dir, &q, regex.as_str(), &token, None)
            .unwrap();
        let (send, recv) = std::sync::mpsc::channel();
        let tail = engine
            .search(
                &dir,
                &q,
                regex.as_str(),
                &token,
                Some(Box::new(move |batch| {
                    send.send(batch).unwrap();
                    Ok(())
                })),
            )
            .unwrap();
        let mut rows = recv.into_iter().flatten().collect::<Vec<_>>();
        assert_eq!(rows.len(), 100);
        assert!(tail.limit_hit);
        rows.extend(tail.matches);
        assert_eq!(rows, expected.matches);
        assert!(rows.iter().all(|row| row.ranges.len() == 2));
    }
}
