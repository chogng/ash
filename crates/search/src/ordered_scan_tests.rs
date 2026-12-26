use super::WorkerSlots;
use crate::CaseSensitivity;
use crate::Pattern;
use crate::Query;
use crate::TextSearchMode;
use crate::ripgrep;
use ash_async_utils::CancellationSource;
use ash_file_access::Dir;
use ash_install_context::ExecutableCandidates;
use ash_install_context::InstallContext;
use ash_install_context::ManagedExecutable;
use ash_shell_command::RipgrepExecutable;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

fn scan(
    dir: &Dir,
    query: &Query,
    pattern: &str,
    token: &ash_async_utils::CancellationToken,
    workers: usize,
) -> Result<crate::SearchResult, crate::Error> {
    let used = AtomicUsize::new(0);
    super::scan(
        dir,
        query,
        pattern,
        token,
        WorkerSlots::reserve(&used, workers).unwrap(),
        None,
    )
}

#[test]
fn concurrent_scans_share_slots_until_they_need_more_batches() {
    let used = AtomicUsize::new(0);
    let mut first = WorkerSlots::reserve(&used, 4).unwrap();
    let mut second = WorkerSlots::reserve(&used, 4).unwrap();
    assert_eq!(used.load(Ordering::Relaxed), 2);
    first.expand();
    second.expand();
    assert_eq!((first.held, second.held), (3, 1));
    assert!(WorkerSlots::reserve(&used, 4).is_none());
    drop(first);
    second.expand();
    assert_eq!(second.held, 4);
    drop(second);
    assert_eq!(used.load(Ordering::Relaxed), 0);
}

fn executable() -> RipgrepExecutable {
    match InstallContext::current().executable_candidates(ManagedExecutable::Ripgrep) {
        ExecutableCandidates::ExplicitOverride(value) => RipgrepExecutable::from_path(value.path()),
        ExecutableCandidates::SearchPaths(paths) => RipgrepExecutable::discover_candidates(paths),
    }
    .unwrap()
}

#[test]
fn ordered_scan_matches_cli_across_batches_and_limits() {
    let temporary = tempfile::tempdir().unwrap();
    let root = temporary.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::create_dir(root.join("src/a")).unwrap();
    fs::write(root.join(".gitignore"), "ignored.rs\n").unwrap();
    fs::write(root.join("src/.rgignore"), "rgignored.rs\n").unwrap();
    for name in [
        "a/z.rs",
        "a.rs",
        "ignored.rs",
        "rgignored.rs",
        ".hidden.rs",
        "other.txt",
    ] {
        fs::write(
            root.join("src").join(name),
            "needle café needle\r\nnext\r\n",
        )
        .unwrap();
    }
    for n in 0..300 {
        fs::write(
            root.join(format!("src/b{n:03}.rs")),
            "needle café needle\r\nnext\r\n",
        )
        .unwrap();
    }
    fs::write(root.join("src/binary.rs"), b"needle\0").unwrap();
    fs::write(
        root.join("src/multiple.rs"),
        "start é\nsecond\nthird\nstart é\nsecond\nthird",
    )
    .unwrap();
    let oversized = root.join("src/oversized.rs");
    fs::write(&oversized, "needle\n").unwrap();
    fs::File::options()
        .write(true)
        .open(&oversized)
        .unwrap()
        .set_len(ripgrep::MAX_FILE_BYTES + 1)
        .unwrap();
    fs::create_dir(root.join("src/m")).unwrap();
    fs::write(root.join("src/m/z.rs"), "needle café needle\r\nnext\r\n").unwrap();
    fs::write(root.join("src/m.rs"), "needle café needle\r\nnext\r\n").unwrap();
    fs::write(root.join("src/m/.ignore"), "omitted.rs\n").unwrap();
    fs::write(root.join("src/m/omitted.rs"), "needle\n").unwrap();
    let utf16: Vec<u8> = "\u{feff}needle café\n"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    fs::write(root.join("src/utf16.rs"), utf16).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink("a.rs", root.join("src/link.rs")).unwrap();
    let dir = Dir::open_local(root).unwrap();
    let rg = executable();
    let cancel = CancellationSource::new();
    let cancellation = cancel.token();
    for (scope, pattern, limit, include) in [
        ("", "needle", 100, false),
        ("src", "needle", 5000, true),
        ("src", "needle", 160, false),
        ("src", "needle", 5000, false),
        ("src", r"café needle\r?\nnext", 35, true),
        ("src", r"^needle|needle$", 32, false),
        ("src", r"^start|é\nsecond|third$", 3, true),
        ("src", r"^start|é\nsecond|third$", 4, true),
        ("src", r"^start|é\nsecond|third$", 5, true),
        ("src", r"\Astart|third\z", 100, true),
        ("src", r"^|$", 5000, false),
        ("src", "absent", 100, false),
    ] {
        let query = Query {
            query: pattern.into(),
            pattern: Pattern::Regex,
            case_sensitivity: CaseSensitivity::Sensitive,
            scope: PathBuf::from(scope),
            include_patterns: if include {
                vec!["src/**/*.rs".into()]
            } else {
                vec![]
            },
            exclude_patterns: vec!["src/b065.rs".into()],
            max_results: limit,
            mode: TextSearchMode::Current,
        };
        let regex = crate::service::validate(&query).unwrap();
        let expected =
            ripgrep::search_cli(&rg, &dir, &query, regex.as_str(), &cancellation, None).unwrap();
        let actual = scan(&dir, &query, regex.as_str(), &cancellation, 4).unwrap();
        assert_eq!(
            actual, expected,
            "scope={scope}, pattern={pattern}, limit={limit}"
        );
        if scope.is_empty() {
            assert!(actual.limit_hit);
            assert_eq!(actual.matches[0].path, Path::new("src/a/z.rs"));
        }
    }

    // A case-insensitive filesystem can open an ignore file whose directory entry
    // has a different spelling. Match the CLI even when the parallel walker cannot
    // discover that file using its exact-name checks.
    fs::remove_file(root.join("src/m/.ignore")).unwrap();
    fs::write(root.join("src/m/.IGNORE"), "omitted.rs\n").unwrap();
    let query = Query {
        query: "needle".into(),
        pattern: Pattern::Regex,
        case_sensitivity: CaseSensitivity::Sensitive,
        scope: PathBuf::from("src"),
        include_patterns: vec![],
        exclude_patterns: vec![],
        max_results: 5000,
        mode: TextSearchMode::Current,
    };
    let regex = crate::service::validate(&query).unwrap();
    let expected =
        ripgrep::search_cli(&rg, &dir, &query, regex.as_str(), &cancellation, None).unwrap();
    assert_eq!(
        scan(&dir, &query, regex.as_str(), &cancellation, 4).unwrap(),
        expected
    );
}

#[test]
fn parallel_tail_matches_sorted_rg_for_sparse_hits_and_ordered_retries() {
    let tree = tempfile::tempdir().unwrap();
    let root = tree.path();
    for n in 0..super::PARALLEL_DIRECTORIES + 1 {
        let folder = root.join(format!("a{n:02}"));
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("file"), "empty\n").unwrap();
    }
    let last = root.join("z");
    fs::create_dir_all(last.join("a")).unwrap();
    fs::write(last.join("a/later"), "rare first\nrare second\n").unwrap();
    fs::write(last.join("a.rs"), "rare third\n").unwrap();
    fs::write(last.join("tail"), "rare last\n").unwrap();
    fs::write(last.join(".rgignore"), "ignored\n").unwrap();
    fs::write(last.join("ignored"), "rare ignored\n").unwrap();
    let dir = Dir::open_local(root).unwrap();
    let token = CancellationSource::new().token();
    let rg = executable();
    let compare = |pattern: &str, limit| {
        let query = Query {
            query: pattern.into(),
            pattern: Pattern::Regex,
            case_sensitivity: CaseSensitivity::Sensitive,
            scope: PathBuf::new(),
            include_patterns: vec![],
            exclude_patterns: vec![],
            max_results: limit,
            mode: TextSearchMode::Current,
        };
        let regex = crate::service::validate(&query).unwrap();
        let expected =
            ripgrep::search_cli(&rg, &dir, &query, regex.as_str(), &token, None).unwrap();
        let actual = scan(&dir, &query, regex.as_str(), &token, 4).unwrap();
        assert_eq!(actual, expected);
        actual
    };
    assert!(compare("never", 100).matches.is_empty());
    assert_eq!(compare("rare", 100).matches.len(), 4);
    assert!(!compare("rare", 4).limit_hit);
    assert!(compare("rare", 3).limit_hit);
    assert_eq!(compare("rare", 1).matches[0].content, "rare first");
    assert_eq!(compare(r"first\nrare", 100).matches.len(), 1);
    // An alias on a case-insensitive volume invalidates the parallel pass.
    fs::write(last.join(".IGNORE"), "a.rs\n").unwrap();
    compare("rare", 100);
}

#[test]
fn large_blocks_keep_all_ranges_and_only_decode_rows_within_the_limit() {
    let root = tempfile::tempdir().unwrap();
    let dense = "é".repeat(super::OUTPUT_CHUNK);
    fs::write(root.path().join("a.txt"), format!("{dense}\r\n")).unwrap();
    fs::write(root.path().join("b.txt"), b"\xc3\xa9\xff\n").unwrap();
    let dir = Dir::open_local(root.path()).unwrap();
    let token = CancellationSource::new().token();
    let mut query = Query {
        query: "é".into(),
        pattern: Pattern::Literal,
        case_sensitivity: CaseSensitivity::Sensitive,
        scope: PathBuf::new(),
        include_patterns: vec![],
        exclude_patterns: vec![],
        max_results: 1,
        mode: TextSearchMode::Current,
    };
    let regex = crate::service::validate(&query).unwrap();
    let result = scan(&dir, &query, regex.as_str(), &token, 4).unwrap();
    assert!(result.limit_hit);
    assert_eq!(result.matches.len(), 1);
    assert_eq!(result.matches[0].content, dense);
    assert_eq!(result.matches[0].ranges.len(), super::OUTPUT_CHUNK);
    assert_eq!(result.matches[0].ranges.last().unwrap().end, dense.len());
    query.max_results = 2;
    let error = scan(&dir, &query, regex.as_str(), &token, 4).unwrap_err();
    assert!(error.to_string().contains("invalid UTF-8"));
}

#[test]
#[ignore = "manual Current directory search measurement"]
fn current_search_benchmark() {
    let root = tempfile::tempdir().unwrap();
    for i in 0..1024 {
        let contents = format!("pub fn operation_{i}() {{ /* needle needle café */ }}\n");
        fs::write(
            root.path().join(format!("file_{i:04}.rs")),
            contents.repeat(64),
        )
        .unwrap();
    }
    let dir = Dir::open_local(root.path()).unwrap();
    let token = CancellationSource::new().token();
    for (pattern, limit, expected) in [
        ("needle", 100, 100),
        ("needle", 5000, 5000),
        ("operation_1023", 100, 64),
        ("absent_identifier", 100, 0),
    ] {
        let query = Query {
            query: pattern.into(),
            pattern: Pattern::Literal,
            case_sensitivity: CaseSensitivity::Sensitive,
            scope: PathBuf::new(),
            include_patterns: vec![],
            exclude_patterns: vec![],
            max_results: limit,
            mode: TextSearchMode::Current,
        };
        let regex = crate::service::validate(&query).unwrap();
        let mut times = Vec::new();
        for iteration in 0..22 {
            let start = std::time::Instant::now();
            let result = scan(&dir, &query, regex.as_str(), &token, 8).unwrap();
            let elapsed = start.elapsed().as_micros();
            assert_eq!(result.matches.len(), expected);
            assert_eq!(result.limit_hit, expected == limit);
            if pattern == "needle" {
                let last = result.matches.last().unwrap();
                assert_eq!(
                    last.path,
                    PathBuf::from(format!("file_{:04}.rs", (limit - 1) / 64))
                );
                assert_eq!(last.line_number, 1 + (limit - 1) % 64);
                assert_eq!(last.ranges.len(), 2);
            }
            if iteration >= 2 {
                times.push(elapsed);
            }
        }
        times.sort_unstable();
        eprintln!(
            "{pattern} limit={limit} median_us={} p95_us={}",
            times[10], times[18]
        );
    }
}

#[test]
#[ignore = "manual Current traversal measurement"]
fn current_tree_benchmark() {
    let path =
        std::env::var_os("ASH_BENCH_ROOT").expect("set ASH_BENCH_ROOT to the directory to scan");
    let dir = Dir::open_local(Path::new(&path)).unwrap();
    let token = CancellationSource::new().token();
    let mut cases = vec![(
        "absent",
        concat!("absent_ash_", "identifier_980122").to_owned(),
        None,
    )];
    // Use a real, unique line near the end of the sorted walk. Never write a marker
    // into the benchmark tree or include the search text in this source file.
    if let Some(file) = std::env::var_os("ASH_BENCH_LAST") {
        let path = PathBuf::from(file);
        let line: usize = std::env::var("ASH_BENCH_LINE").unwrap().parse().unwrap();
        let contents = fs::read_to_string(dir.canonical_path().join(&path)).unwrap();
        let text = contents.lines().nth(line - 1).unwrap().trim().to_owned();
        cases.push(("late", text, Some((path, line))));
    }
    for (case, text, expected) in cases {
        let query = Query {
            query: text,
            pattern: Pattern::Literal,
            case_sensitivity: CaseSensitivity::Sensitive,
            scope: PathBuf::new(),
            include_patterns: vec![],
            exclude_patterns: vec![],
            max_results: 100,
            mode: TextSearchMode::Current,
        };
        let regex = crate::service::validate(&query).unwrap();
        for _ in 0..6 {
            let start = std::time::Instant::now();
            let result = scan(&dir, &query, regex.as_str(), &token, 8).unwrap();
            let elapsed = start.elapsed();
            assert!(!result.limit_hit);
            match &expected {
                Some((path, line)) => {
                    assert_eq!(result.matches.len(), 1);
                    assert_eq!(&result.matches[0].path, path);
                    assert_eq!(result.matches[0].line_number, *line);
                }
                None => assert!(result.matches.is_empty()),
            }
            eprintln!("{case} elapsed_us={}", elapsed.as_micros());
        }
    }
}

#[test]
fn cancellation_discards_buffered_output_before_sending_a_chunk() {
    use std::sync::atomic::AtomicBool;
    use std::sync::mpsc;
    use std::time::Instant;

    let source = CancellationSource::new();
    let token = source.token();
    let stop = AtomicBool::new(false);
    let (send, receive) = mpsc::sync_channel(1);
    let mut output = super::ChunkOutput {
        send,
        control: super::Control {
            cancellation: &token,
            deadline: Instant::now() + ripgrep::TIMEOUT,
            stop: &stop,
        },
        buffer: Vec::new(),
        bytes: 0,
    };
    let block = |size| super::Block {
        path: "partial.rs".into(),
        number: 1,
        lines: vec![b'x'; size],
        spans: vec![ripgrep::Span { start: 0, end: 1 }],
    };
    output.push(block(10)).unwrap();
    source.cancel();
    assert!(output.flush().is_err());
    assert!(output.push(block(super::OUTPUT_CHUNK)).is_err());
    assert!(receive.try_recv().is_err());
}
