use super::*;

#[test]
fn same_timestamp_directory_replacement_emits_a_root_identity_invalidation() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap().join("root");
    std::fs::create_dir(&root).unwrap();
    let modified = std::fs::metadata(&root).unwrap().modified().unwrap();
    let roots = Roots::from([(root.clone(), (RecursiveMode::Recursive, true))]);
    let previous = scan_roots(&roots);
    std::fs::rename(&root, root.with_file_name("retired")).unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::File::open(&root)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    let (output, input) = UnixStream::pair().unwrap();
    input
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    let output = Mutex::new(output);
    let current = scan_roots(&roots);
    assert!(publish_changes(&previous, &current, &output).unwrap());
    let mut input = BufReader::new(input);
    assert!(
        matches!(read_frame::<Reply>(&mut input).unwrap(), Some(Reply::Changed {
        kind: Change::Topology, paths,
    }) if paths == vec![WirePath::from(root.as_os_str().as_bytes().to_vec())])
    );
    // The same identity does not continuously force another baseline scan.
    assert!(!publish_changes(&current, &scan_roots(&roots), &output).unwrap());
    assert!(read_frame::<Reply>(&mut input).is_err());
}

#[test]
fn recursive_scan_bounds_generated_and_linked_trees_but_honors_direct_watches() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let build = root.join(".build");
    std::fs::create_dir(&build).unwrap();
    std::fs::write(build.join("binary"), b"before").unwrap();
    std::os::unix::fs::symlink(&build, root.join("link")).unwrap();
    let mut roots = Roots::from([(root.clone(), (RecursiveMode::Recursive, true))]);
    let baseline = scan_roots(&roots);
    assert_eq!(baseline.len(), 3);
    roots.insert(build.clone(), (RecursiveMode::Recursive, true));
    let file = build.join("binary");
    let previous = scan_roots(&roots);
    assert_eq!(previous.len(), 4);
    let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
    std::fs::write(&file, b"change").unwrap();
    std::fs::File::open(&file)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert!(previous[&file] != scan_roots(&roots)[&file]);
}

#[tokio::test]
async fn sharing_a_scan_notifies_early_and_late_subscribers_once_and_keeps_the_survivor() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let roots = Roots::from([(root.clone(), (RecursiveMode::Recursive, true))]);
    let acquire = || {
        let (events, receiver) = crate::ingress::event_channel();
        let lease = PollingLease::acquire(&roots, Duration::from_millis(20), events).unwrap();
        (lease, receiver)
    };
    let (first, mut a) = acquire();
    let (second, mut b) = acquire();
    let wait = |mut receiver: crate::ingress::EventReceiver| async move {
        let event = tokio::time::timeout(Duration::from_secs(3), receiver.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        (receiver, event)
    };
    assert!(Arc::ptr_eq(&first.scan, &second.scan));
    assert!(
        tokio::time::timeout(Duration::from_secs(3), a.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .need_rescan()
    );
    assert!(
        tokio::time::timeout(Duration::from_secs(3), b.recv())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
            .need_rescan()
    );
    let (third, c) = acquire();
    assert!(Arc::ptr_eq(&first.scan, &third.scan));
    let (c, initial) = wait(c).await;
    assert!(initial.need_rescan());
    drop(first);
    let file = root.join("edit");
    std::fs::write(&file, b"edit").unwrap();
    for receiver in [b, c] {
        let (_, change) = wait(receiver).await;
        assert!(change.paths.contains(&file));
    }
    let scan = Arc::downgrade(&third.scan);
    drop((third, second));
    assert!(scan.upgrade().is_none());
}

#[test]
fn stalled_launch_is_replaced_before_registering_roots() {
    let listeners = Arc::default();
    let mut launches = 0;
    let mut helper = start_helper(&listeners, || {
        launches += 1;
        if launches == 1 {
            let mut command = Command::new("/bin/sleep");
            command.arg("30");
            Ok(command)
        } else {
            helper_command(HelperMode::Polling)
        }
    })
    .unwrap();
    assert_eq!(launches, 2);
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let roots = Roots::from([(root, (RecursiveMode::Recursive, true))]);
    helper
        .apply_polling(&roots, &BTreeSet::new(), Duration::from_millis(100))
        .unwrap();
}

#[test]
fn failed_launch_without_timeout_is_not_retried() {
    let mut launches = 0;
    let result = start_helper(&Arc::default(), || {
        launches += 1;
        Ok(Command::new("/usr/bin/false"))
    });
    assert!(result.is_err());
    assert_eq!(launches, 1);
}
