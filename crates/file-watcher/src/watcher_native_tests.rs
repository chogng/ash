use super::*;
use crate::FileWatcherEvent;
use std::process::Command;
use std::time::Duration;
use std::time::Instant;

fn helper(mode: &str) -> Command {
    let mut child = Command::new(std::env::current_exe().unwrap());
    child.args([
        "--exact",
        "native::tests::process_helper",
        "--ignored",
        "--nocapture",
    ]);
    child.env("ASH_WATCHER_TEST_CHILD", mode);
    child
}

fn isolated_watcher(mode: &str) -> Arc<FileWatcher> {
    let (events, raw_rx) = crate::ingress::event_channel();
    let child = helper(mode);
    let native =
        crate::native::NativeWatcher::spawn(child, events.clone(), Duration::from_millis(100))
            .unwrap();
    let watcher = Arc::new(FileWatcher {
        inner: Some(Arc::new(Mutex::new(FileWatcherInner {
            watcher: BackendWatcher::Isolated {
                watcher: native,
                added: BTreeMap::new(),
                removed: BTreeSet::new(),
                events,
            },
            watched_paths: HashMap::new(),
        }))),
        state: Arc::new(RwLock::new(WatchState::default())),
        watch_parents: true,
    });
    watcher.spawn_event_loop(raw_rx, Vec::new());
    watcher
}

#[tokio::test]
async fn exited_helper_publishes_one_polling_baseline_then_precise_changes() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let watcher = isolated_watcher("exit-after-apply");
    let (subscriber, mut receiver) = watcher.add_subscriber();
    let _lease = subscriber
        .register_paths(vec![WatchPath {
            path: root.clone(),
            recursive: true,
        }])
        .unwrap();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(3), receiver.recv())
            .await
            .unwrap(),
        Some(FileWatcherEvent::RescanRequired { .. })
    ));
    let file = root.join("first.txt");
    std::fs::write(&file, "after baseline").unwrap();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(3), receiver.recv()).await.unwrap(),
        Some(FileWatcherEvent::PathsChanged { paths }) if paths.contains(&file)
    ));
}

#[tokio::test]
async fn stalled_native_update_restores_old_and_new_scopes_and_future_edits() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let first = root.join("first");
    let second = root.join("second");
    std::fs::create_dir(&first).unwrap();
    std::fs::create_dir(&second).unwrap();
    let file = first.join("tracked.txt");
    std::fs::write(&file, "before").unwrap();
    let watcher = isolated_watcher("hang-on-second");
    let (subscriber, mut receiver) = watcher.add_subscriber();
    let _first = subscriber
        .register_paths(vec![WatchPath {
            path: first.clone(),
            recursive: true,
        }])
        .unwrap();
    let started = Instant::now();
    let second_lease = subscriber
        .register_paths(vec![WatchPath {
            path: second.clone(),
            recursive: true,
        }])
        .unwrap();
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(matches!(
        watcher.inner.as_ref().unwrap().lock().unwrap().watcher,
        BackendWatcher::Polling { .. }
    ));
    assert_eq!(watcher.backend_contents_for_test(&first), Some(true));
    assert_eq!(watcher.backend_contents_for_test(&second), Some(true));
    assert_eq!(watcher.backend_contents_for_test(&root), Some(false));
    {
        let mut inner = watcher.inner.as_ref().unwrap().lock().unwrap();
        let BackendWatcher::Polling { paths, .. } = &mut inner.watcher else {
            unreachable!()
        };
        // Native parent leases must not become polling scopes of unrelated siblings.
        assert!(!paths.contains_key(&root));
    }
    loop {
        let event = tokio::time::timeout(Duration::from_secs(2), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        if let FileWatcherEvent::RescanRequired { watched_paths } = event {
            assert_eq!(watched_paths, vec![first.clone(), second.clone()]);
            break;
        }
    }
    // A rescan alone could hide a dead replacement. Require later independent writes in
    // both the old registration and the transaction that triggered the failure.
    for (file, content) in [(file, "after"), (second.join("new.txt"), "new")] {
        std::fs::write(&file, content).unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if let Some(FileWatcherEvent::PathsChanged { paths }) = receiver.recv().await
                    && paths.contains(&file)
                {
                    break;
                }
            }
        })
        .await
        .unwrap();
    }

    // A concurrent unregistration invalidates the snapshot used by the probe.
    let weak = Arc::downgrade(watcher.inner.as_ref().unwrap());
    let recover = |events| {
        crate::native::NativeWatcher::spawn(helper("recover"), events, Duration::from_secs(2))
    };
    assert!(!FileWatcher::try_restore_native(&weak, |events| {
        drop(second_lease);
        recover(events)
    }));
    assert!(matches!(
        watcher.inner.as_ref().unwrap().lock().unwrap().watcher,
        BackendWatcher::Polling { .. }
    ));
    assert!(FileWatcher::try_restore_native(&weak, recover));
    assert!(matches!(
        watcher.inner.as_ref().unwrap().lock().unwrap().watcher,
        BackendWatcher::Isolated { .. }
    ));
    assert_eq!(watcher.backend_contents_for_test(&first), Some(true));
    assert_eq!(watcher.backend_contents_for_test(&second), None);
}

#[tokio::test]
#[ignore = "requires a live macOS FSEvents service and the full 30 second retry period"]
async fn live_fsevents_recovers_from_polling_and_delivers_the_next_edit() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let (events, raw_rx) = crate::ingress::event_channel();
    // Enter the same state as a recommended watcher started during a backend outage.
    let watcher = Arc::new(FileWatcher {
        inner: Some(Arc::new(Mutex::new(FileWatcherInner {
            watcher: BackendWatcher::polling(events, Duration::from_millis(200)).unwrap(),
            watched_paths: HashMap::new(),
        }))),
        state: Arc::new(RwLock::new(WatchState::default())),
        watch_parents: true,
    });
    watcher.spawn_event_loop(raw_rx, Vec::new());
    let (subscriber, mut receiver) = watcher.add_subscriber();
    let _lease = subscriber
        .register_paths(vec![WatchPath {
            path: root.clone(),
            recursive: true,
        }])
        .unwrap();
    let native = || {
        matches!(
            watcher.inner.as_ref().unwrap().lock().unwrap().watcher,
            BackendWatcher::Isolated { .. }
        )
    };
    let baseline = tokio::time::timeout(Duration::from_secs(3), receiver.recv())
        .await
        .unwrap();
    assert!(matches!(
        baseline,
        Some(FileWatcherEvent::RescanRequired { .. })
    ));
    assert!(!native());
    tokio::time::timeout(
        crate::native::BACKEND_RETRY_INTERVAL + Duration::from_secs(14),
        async {
            loop {
                if matches!(
                    receiver.recv().await.unwrap(),
                    FileWatcherEvent::RescanRequired { .. }
                ) && native()
                {
                    break;
                }
            }
        },
    )
    .await
    .expect("the live native helper never became ready");
    let path = root.join("after-recovery.txt");
    std::fs::write(&path, "new").unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let FileWatcherEvent::PathsChanged { paths } = receiver.recv().await.unwrap()
                && paths.contains(&path)
            {
                break;
            }
        }
    })
    .await
    .expect("native helper did not deliver the edit");
    assert!(native());
}
