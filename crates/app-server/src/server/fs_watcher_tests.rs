use super::*;
use ash_codebase::CodebaseLimits;
use ash_codebase::CodebaseSemanticService;
use ash_codebase::EmbeddingIndexKey;
use ash_codebase::InMemoryCodebaseVectorStore;
use ash_codebase_store::CodebaseStore;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::SemanticModelError;
use std::path::PathBuf;

#[test]
fn changed_paths_are_sorted_and_dir_relative() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let projected = project_event(
        &root,
        None,
        FileWatcherEvent::PathsChanged {
            paths: vec![
                root.requested_path().join("src/main.rs"),
                directory
                    .path()
                    .parent()
                    .unwrap()
                    .join("outside/ignored.rs"),
                root.canonical_path().join("README.md"),
                root.requested_path().join("src/main.rs"),
            ],
        },
    );

    assert_eq!(
        projected,
        Some(FsChanged::PathsChanged {
            dir_id: None,
            paths: vec![PathBuf::from("README.md"), PathBuf::from("src/main.rs")],
        }),
    );
}

#[test]
fn watcher_overflow_becomes_a_root_scoped_rescan_hint() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let projected = project_event(
        &root,
        None,
        FileWatcherEvent::RescanRequired {
            watched_paths: vec![root.requested_path().to_path_buf()],
        },
    );

    assert_eq!(projected, Some(FsChanged::RescanRequired { dir_id: None }));
}

#[test]
fn codebase_refresh_queue_coalesces_paths_and_rescan_dominates() {
    let mut pending = PendingIndexRefresh::None;
    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("b.rs"), PathBuf::from("a.rs")],
    });
    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("c.rs"), PathBuf::from("a.rs")],
    });
    assert_eq!(
        pending.take_event(),
        Some(FileWatcherEvent::PathsChanged {
            paths: vec![
                PathBuf::from("a.rs"),
                PathBuf::from("b.rs"),
                PathBuf::from("c.rs")
            ],
        })
    );

    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("before.rs")],
    });
    pending.merge(FileWatcherEvent::RescanRequired {
        watched_paths: vec![PathBuf::from("dir")],
    });
    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("after.rs")],
    });
    assert!(matches!(
        pending.take_event(),
        Some(FileWatcherEvent::RescanRequired { .. })
    ));
}

struct StartupEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for StartupEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|_| EmbeddingVector::new(vec![1.0]))
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn codebase_rescan_initializes_missing_vectors_without_republishing_cached_sources() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("lib.rs"),
        "pub fn cached_source() {}\n",
    )
    .unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let store = Arc::new(CodebaseStore::memory());
    let cached = store
        .open_codebase(root.clone(), CodebaseLimits::default())
        .await
        .unwrap();
    let initial = cached.rebuild().await.unwrap();
    let runtime = CodebaseRuntime::open(root, Arc::clone(&store), None)
        .await
        .unwrap();
    let symbols = SymbolIndexRuntime::open(runtime.index(), store)
        .await
        .unwrap();
    let semantic = CodebaseSemanticService::new(
        runtime.index(),
        EmbeddingIndexKey::new("startup-test").unwrap(),
        Arc::new(StartupEmbedding),
        Arc::new(InMemoryCodebaseVectorStore::default()),
    );
    let job =
        SemanticIndexJobController::start(&tokio::runtime::Handle::current(), Arc::new(semantic))
            .await;
    assert_eq!(job.snapshot().state, SemanticIndexJobState::Idle);
    let worker = CodebaseRefreshWorker::start(
        &tokio::runtime::Handle::current(),
        Arc::clone(&runtime),
        Arc::clone(&symbols),
        Some(Arc::clone(&job)),
    );
    worker.schedule(FileWatcherEvent::RescanRequired {
        watched_paths: vec![],
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while job.snapshot().state != SemanticIndexJobState::Ready {
        assert!(
            std::time::Instant::now() < deadline,
            "startup vector sync did not finish: {:?}",
            job.snapshot()
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert_eq!(
        runtime.state(),
        CodebaseRuntimeState::Ready(initial.clone())
    );
    assert_eq!(
        job.snapshot().published_generation,
        Some(initial.generation)
    );
    assert_eq!(
        symbols.index().snapshot().unwrap().source_generation,
        initial.generation
    );
}

#[test]
fn browser_workspace_exact_configuration_watcher_never_publishes_sibling_names_or_directory_rescans()
 {
    let path = PathBuf::from("team.ash-workspace");
    let dir_id = Some("configuration".into());
    assert_eq!(
        project_exact_file_event(
            &path,
            FsChanged::PathsChanged {
                dir_id: dir_id.clone(),
                paths: vec!["secret.txt".into()]
            }
        ),
        None
    );
    let expected = Some(FsChanged::PathsChanged {
        dir_id: dir_id.clone(),
        paths: vec![path.clone()],
    });
    assert_eq!(
        project_exact_file_event(
            &path,
            FsChanged::PathsChanged {
                dir_id: dir_id.clone(),
                paths: vec!["secret.txt".into(), path.clone()]
            }
        ),
        expected
    );
    assert_eq!(
        project_exact_file_event(&path, FsChanged::RescanRequired { dir_id }),
        expected
    );
}

#[test]
fn codebase_refresh_backlog_is_bounded_for_a_stalled_scanner() {
    let mut pending = PendingIndexRefresh::None;
    for index in 0..100_000 {
        pending.merge(FileWatcherEvent::PathsChanged {
            paths: vec![PathBuf::from(format!("generated/{index}.rs"))],
        });
        if let PendingIndexRefresh::Paths { paths, bytes } = &pending {
            assert!(paths.len() <= MAX_INDEX_REFRESH_PATHS);
            assert!(*bytes <= MAX_INDEX_REFRESH_BYTES);
        }
    }
    assert!(matches!(
        pending.take_event(),
        Some(FileWatcherEvent::RescanRequired { .. })
    ));
    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("last.rs")],
    });
    assert_eq!(
        pending.take_event(),
        Some(FileWatcherEvent::PathsChanged {
            paths: vec![PathBuf::from("last.rs")]
        })
    );
    pending.merge(FileWatcherEvent::PathsChanged {
        paths: vec![PathBuf::from("x".repeat(MAX_INDEX_REFRESH_BYTES + 1))],
    });
    assert!(matches!(
        pending.take_event(),
        Some(FileWatcherEvent::RescanRequired { .. })
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn codebase_rescan_storm_cools_down_and_publishes_final_disk_state() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("first.rs");
    let second = directory.path().join("second.rs");
    std::fs::write(&first, "pub fn first() {}\n").unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let store = Arc::new(CodebaseStore::memory());
    let runtime = CodebaseRuntime::open(root, Arc::clone(&store), None)
        .await
        .unwrap();
    let symbols = SymbolIndexRuntime::open(runtime.index(), store)
        .await
        .unwrap();
    let worker = CodebaseRefreshWorker::start(
        &tokio::runtime::Handle::current(),
        Arc::clone(&runtime),
        symbols,
        None,
    );
    let rescan = || FileWatcherEvent::RescanRequired {
        watched_paths: vec![directory.path().to_path_buf()],
    };
    worker.schedule(rescan());
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !matches!(runtime.state(), CodebaseRuntimeState::Ready(_)) {
        assert!(std::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let initial = runtime.index().snapshot().await.unwrap();
    assert_eq!(initial.indexed_file_count, 1);
    std::fs::write(&second, "pub fn intermediate() {}\n").unwrap();
    for _ in 0..1000 {
        worker.schedule(rescan());
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(
        runtime.index().snapshot().await.unwrap().generation,
        initial.generation,
        "full rescans must wait for the completion-based cooldown"
    );
    // Mutations during the cooldown are covered by the one pending scan.
    std::fs::remove_file(&first).unwrap();
    let final_content = "pub fn final_disk_state() {}\n";
    std::fs::write(&second, final_content).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let snapshot = runtime.index().snapshot().await.unwrap();
        if snapshot.generation > initial.generation {
            assert_eq!(snapshot.indexed_file_count, 1);
            assert_eq!(snapshot.indexed_source_bytes, final_content.len());
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "pending rescan never converged"
        );
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    worker.schedule(rescan());
    let stopping = std::time::Instant::now();
    drop(worker);
    assert!(
        stopping.elapsed() < Duration::from_millis(500),
        "shutdown must interrupt the cooldown"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_failure_tries_polling_before_delaying() {
    let shutdown = ash_async_utils::CancellationSource::new();
    let watch = recover_watch(
        FileWatcherBackend::Recommended,
        "native unavailable".into(),
        |backend| match backend {
            FileWatcherBackend::Recommended => panic!("native retry before delay"),
            FileWatcherBackend::Polling { .. } => Ok(()),
        },
        &shutdown.token(),
        &[],
    )
    .await;
    assert_eq!(watch, Some(()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn polling_retries_are_bounded_and_cancel_on_shutdown() {
    for cancel in [false, true] {
        let shutdown = ash_async_utils::CancellationSource::new();
        if cancel {
            shutdown.cancel();
        }
        let mut attempts = 0;
        let watch = recover_watch(
            FileWatcherBackend::Polling {
                interval: ALIASED_PATH_POLL_INTERVAL,
            },
            "polling unavailable".into(),
            |_| {
                attempts += 1;
                Err::<(), _>("backend unavailable".into())
            },
            &shutdown.token(),
            &[Duration::ZERO; 2],
        )
        .await;
        assert!(watch.is_none());
        assert_eq!(attempts, if cancel { 0 } else { 2 });
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_watch_failure_is_reported_to_the_caller() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    FAIL_NEXT_WATCH
        .lock()
        .unwrap()
        .insert(root.canonical_path().into());
    let result =
        FileSystemWatcher::start(test_host.handle(), root, Arc::new(UpdateBroker::default()));
    assert!(
        matches!(result, Err(error) if error.to_string().contains("injected watcher registration failure"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "measures live multi-workspace watchers with an external resource sampler"]
async fn multi_workspace_watch_benchmark() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::time::Instant;

    struct Sink(std::sync::mpsc::Sender<(SessionId, PathBuf, PathBuf)>);
    impl SessionDirFileChangeSink for Sink {
        fn session_files_changed(&self, id: &SessionId, root: &std::path::Path, event: &FsChanged) {
            if let FsChanged::PathsChanged { paths, .. } = event {
                for path in paths {
                    self.0
                        .send((id.clone(), root.to_owned(), path.clone()))
                        .unwrap();
                }
            }
        }
    }

    let count = std::env::var("ASH_BENCH_SESSIONS")
        .unwrap_or_else(|_| "3".into())
        .parse::<usize>()
        .unwrap();
    let roots = (0..4)
        .map(|_| tempfile::tempdir().unwrap())
        .collect::<Vec<_>>();
    let updates = Arc::new(UpdateBroker::default());
    let (tx, rx) = std::sync::mpsc::channel();
    let sink = Arc::new(Sink(tx));
    let mut watches = Vec::new();
    let mut expected = BTreeSet::new();
    let start = Instant::now();
    for (i, root) in roots.iter().enumerate() {
        let dir = Dir::open_local(root.path().canonicalize().unwrap()).unwrap();
        if std::env::var_os("ASH_TEST_NATIVE_FS_WATCHER").is_some() {
            assert_eq!(watcher_backend(&dir), FileWatcherBackend::Recommended);
        }
        watches.push(
            FileSystemWatcher::start_for_workspace(
                test_host.handle(),
                dir.clone(),
                updates.clone(),
                Some(i.to_string()),
            )
            .unwrap(),
        );
        for j in 0..count {
            let id = SessionId::new(format!("session-{i}-{j}")).unwrap();
            expected.insert((id.clone(), dir.canonical_path().to_owned()));
            watches.push(
                FileSystemWatcher::start_for_session_directory(
                    test_host.handle(),
                    dir.clone(),
                    updates.clone(),
                    id,
                    sink.clone(),
                )
                .unwrap(),
            );
        }
    }
    println!("ready {}", start.elapsed().as_micros());
    std::thread::sleep(Duration::from_secs(1));
    for round in 0..6 {
        let path = PathBuf::from(format!("change-{round}.rs"));
        let mut remaining = expected.clone();
        let start = Instant::now();
        for root in &roots {
            std::fs::write(root.path().join(&path), "changed").unwrap();
        }
        while !remaining.is_empty() {
            let (id, root, changed) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(expected.contains(&(id.clone(), root.clone())));
            if changed == path {
                if std::env::var_os("ASH_BENCH_TRACE").is_some() {
                    println!("arrival {round} {} {id:?}", start.elapsed().as_micros());
                }
                remaining.remove(&(id, root));
            }
        }
        println!("delivery {}", start.elapsed().as_micros());
    }
    let start = Instant::now();
    drop(watches);
    println!("shutdown {}", start.elapsed().as_micros());
}

#[test]
fn identical_scopes_share_only_the_backend_until_the_last_subscription_drops() {
    let root = tempfile::tempdir().unwrap();
    let paths = [WatchPath {
        path: root.path().to_owned(),
        recursive: true,
    }];
    let backend = FileWatcherBackend::Polling {
        interval: ALIASED_PATH_POLL_INTERVAL,
    };
    let runtime = crate::host_runtime::build().unwrap();
    let _entered = runtime.enter();
    let first = register(backend, &paths).unwrap();
    let second = register(backend, &paths).unwrap();
    let group = Arc::downgrade(&first._group);
    assert!(Arc::ptr_eq(&first._group, &second._group));
    let shallow = [WatchPath {
        path: root.path().to_owned(),
        recursive: false,
    }];
    assert!(!Arc::ptr_eq(
        &first._group,
        &WatchGroup::acquire(backend, &shallow)
    ));
    assert!(!Arc::ptr_eq(
        &first._group,
        &WatchGroup::acquire(FileWatcherBackend::Recommended, &paths)
    ));
    drop(first);
    assert!(group.upgrade().is_some());
    drop(second);
    assert!(group.upgrade().is_none());
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires the native watch_probe host and live FSEvents"]
fn native_roots_isolate_siblings_and_route_nested_changes_after_parent_release() {
    let scratch = tempfile::tempdir().unwrap();
    let base = scratch.path().canonicalize().unwrap();
    let parent = base.join("root");
    let child = parent.join("nested");
    let other = base.join("root-other");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::create_dir(&other).unwrap();
    let runtime = crate::host_runtime::build().unwrap();
    let _entered = runtime.enter();
    let watch = |path: &std::path::Path| {
        register(
            FileWatcherBackend::Recommended,
            &[WatchPath {
                path: path.to_owned(),
                recursive: true,
            }],
        )
        .unwrap()
    };
    let mut nested = watch(&child);
    let mut sibling = watch(&other);
    let mut outer = watch(&parent);
    assert!(Arc::ptr_eq(&outer._group.watcher, &nested._group.watcher));
    assert!(!Arc::ptr_eq(&outer._group.watcher, &sibling._group.watcher));
    let receive = |watch: &mut ActiveWatch, scope: &std::path::Path, expected: &std::path::Path| {
        runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    match watch.receiver.recv().await.unwrap() {
                        FileWatcherEvent::PathsChanged { paths } => {
                            assert!(paths.iter().all(|p| p.starts_with(scope)));
                            if paths.iter().any(|p| p == expected) {
                                break;
                            }
                        }
                        FileWatcherEvent::RescanRequired { .. } => panic!("unexpected rescan"),
                    }
                }
            })
            .await
            .unwrap();
        });
    };
    let file = child.join("before");
    std::fs::write(&file, "one").unwrap();
    receive(&mut nested, &child, &file);
    receive(&mut outer, &parent, &file);
    drop(outer);
    let next = child.join("after");
    let unrelated = other.join("separate");
    std::fs::write(&next, "two").unwrap();
    std::fs::write(&unrelated, "three").unwrap();
    receive(&mut nested, &child, &next);
    receive(&mut sibling, &other, &unrelated);
}

#[cfg(target_os = "macos")]
#[test]
fn released_ancestors_do_not_join_independent_native_scopes() {
    let runtime = crate::host_runtime::build().unwrap();
    let _entered = runtime.enter();
    let base = tempfile::tempdir().unwrap();
    let acquire = |path: &str| {
        WatchGroup::acquire(
            FileWatcherBackend::Recommended,
            &[WatchPath {
                path: base.path().join(path),
                recursive: true,
            }],
        )
    };
    let outer = acquire("root");
    let nested = acquire("root/a");
    assert!(Arc::ptr_eq(&outer.watcher, &nested.watcher));
    drop(outer);
    assert!(!Arc::ptr_eq(&nested.watcher, &acquire("root/b").watcher));
    assert!(Arc::ptr_eq(&nested, &acquire("root/a")));
}

#[test]
fn managed_threads_share_only_the_runtime_backend_until_last_release() {
    let managed = ManagedWatchers::default();
    let backend = FileWatcherBackend::Polling {
        interval: Duration::from_millis(50),
    };
    let a = managed.acquire(backend);
    let b = managed.acquire(backend);
    assert!(Arc::ptr_eq(&a, &b));
    assert!(!Arc::ptr_eq(
        &a,
        &ManagedWatchers::default().acquire(backend)
    ));
    assert!(!Arc::ptr_eq(
        &a,
        &managed.acquire(FileWatcherBackend::Recommended)
    ));
    let weak = Arc::downgrade(&a);
    drop(a);
    assert!(weak.upgrade().is_some());
    drop(b);
    assert!(weak.upgrade().is_none());
}

#[test]
fn managed_siblings_receive_only_their_own_changes_after_a_peer_drops() {
    let scratch = tempfile::tempdir().unwrap();
    let base = scratch.path().canonicalize().unwrap();
    let runtime = crate::host_runtime::build().unwrap();
    let _entered = runtime.enter();
    let managed = ManagedWatchers::default();
    let watch = |name: &str| {
        let path = base.join(name);
        std::fs::create_dir(&path).unwrap();
        let group = managed.acquire(FileWatcherBackend::Polling {
            interval: Duration::from_millis(50),
        });
        register_group(
            group,
            &[WatchPath {
                path,
                recursive: true,
            }],
        )
        .unwrap()
    };
    // On macOS a changed root set starts a new polling scan. Its baseline
    // rescan covers earlier writes, which need not get individual path events.
    #[cfg(target_os = "macos")]
    let baseline = |watch: &mut ActiveWatch, name: &str| {
        runtime.block_on(async {
            let root = base.join(name);
            // A queued path update from the previous scan can precede the new baseline.
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    match watch.receiver.recv().await.unwrap() {
                        FileWatcherEvent::PathsChanged { paths } => {
                            assert!(paths.iter().all(|path| path.starts_with(&root)));
                        }
                        FileWatcherEvent::RescanRequired { watched_paths } => {
                            assert_eq!(watched_paths, vec![root]);
                            break;
                        }
                    }
                }
            })
            .await
            .unwrap();
        });
    };
    let mut a = watch("a");
    #[cfg(target_os = "macos")]
    baseline(&mut a, "a");
    let mut b = watch("b");
    #[cfg(target_os = "macos")]
    {
        baseline(&mut a, "a");
        baseline(&mut b, "b");
    }
    let check = |watch: &mut ActiveWatch, name: &str, file: &str| {
        let root = base.join(name);
        runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if let FileWatcherEvent::PathsChanged { paths } =
                        watch.receiver.recv().await.unwrap()
                    {
                        assert!(paths.iter().all(|p| p.starts_with(&root)));
                        if paths.contains(&root.join(file)) {
                            break;
                        }
                    }
                }
            })
            .await
            .unwrap();
        });
    };
    std::fs::write(base.join("a/first"), "a").unwrap();
    std::fs::write(base.join("b/first"), "b").unwrap();
    check(&mut a, "a", "first");
    check(&mut b, "b", "first");
    drop(a);
    #[cfg(target_os = "macos")]
    baseline(&mut b, "b");
    std::fs::write(base.join("b/second"), "b").unwrap();
    check(&mut b, "b", "second");
}
