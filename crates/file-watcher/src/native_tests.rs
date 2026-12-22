use super::*;

#[test]
#[ignore = "real native helper for live backend tests"]
fn native_process_helper() {
    run_native_watcher().unwrap();
}

fn child_command(mode: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args([
        "--exact",
        "native::tests::process_helper",
        "--ignored",
        "--nocapture",
    ]);
    command.env("ASH_WATCHER_TEST_CHILD", mode);
    command
}

#[test]
fn watcher_does_not_retain_unrelated_pipe_writers() {
    let (events, _receiver) = crate::ingress::event_channel();
    if std::env::var_os("ASH_WATCHER_PIPE_HOST").is_some() {
        let mut child = Command::new("/bin/sh");
        child.args([
            "-c",
            "if [ /dev/fd/9 -ef \"$ASH_WATCHER_PIPE\" ]; then exit 42; fi; exec \"$@\"",
            "watcher-descriptor-check",
        ]);
        child.arg(std::env::current_exe().unwrap()).args([
            "--exact",
            "native::tests::process_helper",
            "--ignored",
            "--nocapture",
        ]);
        child.env("ASH_WATCHER_TEST_CHILD", "healthy");
        let _watcher = NativeWatcher::spawn(child, events, Duration::from_secs(2)).unwrap();
        return;
    }

    // A shell deliberately leaves an inheritable FIFO writer in the host. The
    // long-lived watcher must not acquire it when the host starts its helper.
    let root = tempfile::tempdir().unwrap();
    let pipe = root.path().join("unrelated-pipe");
    assert!(
        Command::new("mkfifo")
            .arg(&pipe)
            .status()
            .unwrap()
            .success()
    );
    let status = Command::new("/bin/sh")
        .args([
            "-c",
            "exec 9<>\"$ASH_WATCHER_PIPE\"; exec \"$@\"",
            "watcher-host",
        ])
        .arg(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "native::tests::watcher_does_not_retain_unrelated_pipe_writers",
            "--nocapture",
        ])
        .env("ASH_WATCHER_PIPE_HOST", "1")
        .env("ASH_WATCHER_PIPE", pipe)
        .status()
        .unwrap();
    assert!(status.success(), "watcher retained the unrelated pipe");
}

#[test]
#[ignore = "private subprocess fixture, launched by the tests below"]
fn process_helper() {
    let mode = std::env::var("ASH_WATCHER_TEST_CHILD").expect("child fixture mode");
    let socket = UnixStream::from(std::io::stdin().as_fd().try_clone_to_owned().unwrap());
    let mut output = socket.try_clone().unwrap();
    write_frame(&mut output, &Reply::Ready { version: VERSION }).unwrap();
    let mut input = BufReader::new(socket);
    let request = read_frame::<WatchRequest>(&mut input).unwrap().unwrap();
    match mode.as_str() {
        "recover" | "exit-after-apply" => {
            assert!(!request.paths.is_empty());
            assert!(!request.probe.is_empty());
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            if mode == "exit-after-apply" {
                return;
            }
            let _ = read_frame::<WatchRequest>(&mut input);
        }
        "hang-on-second" => {
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            let _ = read_frame::<WatchRequest>(&mut input).unwrap().unwrap();
            loop {
                thread::park();
            }
        }
        "hang" => loop {
            thread::park();
        },
        "invalid" => {
            output.write_all(b"{\"type\":\"unknown\"}\n").unwrap();
            loop {
                thread::park();
            }
        }
        "event-storm" => {
            // Fill the parent's ingress before acknowledging registration. Waiting
            // for consumer capacity in its reader would deadlock this transaction.
            for _ in 0..4096 {
                write_frame(
                    &mut output,
                    &Reply::Changed {
                        kind: Change::Content,
                        paths: vec![request.paths[0].path.clone().into()],
                    },
                )
                .unwrap();
            }
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            let request = read_frame::<WatchRequest>(&mut input).unwrap().unwrap();
            write_frame(
                &mut output,
                &Reply::Changed {
                    kind: Change::Content,
                    paths: vec![request.paths[0].path.clone().into()],
                },
            )
            .unwrap();
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            let _ = read_frame::<WatchRequest>(&mut input);
        }
        "healthy" => {
            assert_eq!(request.paths.len(), 2);
            assert!(request.replace.is_empty());
            write_frame(
                &mut output,
                &Reply::Changed {
                    kind: Change::Content,
                    paths: vec![request.paths[0].path.clone().into()],
                },
            )
            .unwrap();
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            let request = read_frame::<WatchRequest>(&mut input).unwrap().unwrap();
            assert_eq!(request.paths.len(), 1);
            assert_eq!(request.replace.len(), 1);
            write_frame(
                &mut output,
                &Reply::Applied {
                    id: request.id,
                    error: None,
                },
            )
            .unwrap();
            // Remain alive until the parent disposes the helper.
            let _ = read_frame::<WatchRequest>(&mut input);
        }
        _ => panic!("unknown fixture mode"),
    }
}

fn roots() -> BTreeMap<PathBuf, RecursiveMode> {
    BTreeMap::from([
        (
            PathBuf::from("/private/tmp/ash-watch-a"),
            RecursiveMode::Recursive,
        ),
        (
            PathBuf::from("/private/tmp/ash-watch-b"),
            RecursiveMode::NonRecursive,
        ),
    ])
}

#[test]
fn hung_registration_is_bounded_and_child_is_reaped() {
    let (events, _receiver) = crate::ingress::event_channel();
    let mut watcher =
        NativeWatcher::spawn(child_command("hang"), events, Duration::from_millis(100)).unwrap();
    let started = std::time::Instant::now();
    assert!(watcher.apply(&roots(), &BTreeSet::new()).is_err());
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(watcher.child.try_wait().unwrap().is_some());
    assert!(watcher.reader.is_none());
    assert!(!watcher.is_alive());
}

#[test]
fn malformed_reply_fails_the_transaction_and_reaps_the_child() {
    let (events, _receiver) = crate::ingress::event_channel();
    let mut watcher =
        NativeWatcher::spawn(child_command("invalid"), events, Duration::from_secs(1)).unwrap();
    assert!(watcher.apply(&roots(), &BTreeSet::new()).is_err());
    assert!(watcher.child.try_wait().unwrap().is_some());
    assert!(watcher.reader.is_none());
}

#[test]
fn root_snapshots_and_content_event_kinds_cross_the_process_boundary() {
    let (events, mut receiver) = crate::ingress::event_channel();
    let mut watcher =
        NativeWatcher::spawn(child_command("healthy"), events, Duration::from_secs(1)).unwrap();
    let mut roots = roots();
    watcher.apply(&roots, &BTreeSet::new()).unwrap();
    let event = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap()
        .block_on(receiver.recv())
        .unwrap()
        .unwrap();
    assert_eq!(
        event.kind,
        EventKind::Modify(ModifyKind::Data(DataChange::Any))
    );
    assert_eq!(
        event.paths,
        vec![roots.first_key_value().unwrap().0.clone()]
    );
    let removed = roots.keys().cloned().collect();
    roots.pop_last();
    watcher.apply(&roots, &removed).unwrap();
    assert!(watcher.is_alive());
    watcher.stop();
    assert!(watcher.child.try_wait().unwrap().is_some());
    assert!(watcher.reader.is_none());
}

#[test]
fn saturated_ingress_does_not_block_helper_replies_or_repeat_recovery() {
    let (events, mut receiver) = crate::ingress::event_channel();
    let mut watcher =
        NativeWatcher::spawn(child_command("event-storm"), events, Duration::from_secs(3)).unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let mut roots = roots();
    // No receiver is running until the helper's reply has crossed the full queue.
    watcher.apply(&roots, &BTreeSet::new()).unwrap();
    runtime.block_on(async {
        assert!(receiver.recv().await.unwrap().unwrap().need_rescan());
    });
    let removed = BTreeSet::from([roots.pop_last().unwrap().0]);
    watcher.apply(&roots, &removed).unwrap();
    runtime.block_on(async {
        let event = receiver.recv().await.unwrap().unwrap();
        assert!(!event.need_rescan());
        assert_eq!(
            event.paths,
            vec![roots.first_key_value().unwrap().0.clone()]
        );
        assert!(
            tokio::time::timeout(
                crate::ingress::RESCAN_INTERVAL + Duration::from_millis(25),
                receiver.recv(),
            )
            .await
            .is_err(),
            "a recovered, quiet helper must not schedule another rescan"
        );
    });
    watcher.stop();
    assert!(watcher.child.try_wait().unwrap().is_some());
    assert!(watcher.reader.is_none());
}

#[test]
fn process_protocol_rejects_invalid_paths_and_oversized_frames() {
    for path in [b"relative".to_vec(), Vec::new(), b"/tmp/bad\0path".to_vec()] {
        assert!(decode_path(path).is_err());
    }
    let path = b"/tmp/non-utf8-\xff".to_vec();
    assert_eq!(
        decode_path(path.clone()).unwrap().as_os_str().as_bytes(),
        path
    );
    assert!(read_frame::<Reply>(&mut &b"{\"type\":\"rescan\",\"extra\":true}\n"[..]).is_err());
    assert!(read_frame::<Reply>(&mut vec![b'x'; MAX_FRAME as usize + 1].as_slice()).is_err());
}

#[test]
fn closing_the_parent_socket_terminates_the_real_helper() {
    let (mut socket, child_socket) = UnixStream::pair().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let input: std::os::fd::OwnedFd = child_socket.into();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "native::tests::native_process_helper",
            "--ignored",
            "--nocapture",
        ])
        .stdin(Stdio::from(input))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut reader = BufReader::new(socket.try_clone().unwrap());
    let ready = read_frame::<Reply>(&mut reader);
    let initialized = matches!(ready, Ok(Some(Reply::Ready { version: VERSION })));
    if initialized {
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch
            .path()
            .canonicalize()
            .unwrap()
            .as_os_str()
            .as_bytes()
            .to_vec();
        let _ = write_frame(
            &mut socket,
            &WatchRequest {
                registration: Registration::Update,
                polling_interval_millis: None,
                id: 1,
                paths: vec![WireWatch {
                    path: root.clone(),
                    recursive: true,
                    contents: true,
                }],
                replace: vec![],
                probe: root,
            },
        );
    }
    drop(reader);
    drop(socket);
    let started = std::time::Instant::now();
    let exited = loop {
        if child.try_wait().unwrap().is_some() {
            break true;
        }
        if started.elapsed() > Duration::from_secs(2) {
            break false;
        }
        thread::sleep(Duration::from_millis(10));
    };
    if !exited {
        let _ = child.kill();
    }
    child.wait().unwrap();
    assert!(initialized, "real helper did not initialize");
    assert!(exited, "helper survived parent socket closure");
}

#[test]
#[ignore = "real polling helper for live backend tests"]
fn polling_process_helper() {
    run_polling_watcher().unwrap();
}

#[tokio::test]
async fn unchanged_polling_registrations_do_not_trigger_another_consumer_rescan() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let file = root.join("tracked.txt");
    std::fs::write(&file, "before").unwrap();
    let (events, mut receiver) = crate::ingress::event_channel();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args([
        "--exact",
        "native::tests::polling_process_helper",
        "--ignored",
        "--nocapture",
    ]);
    let mut watcher = NativeWatcher::spawn(command, events, REGISTER_TIMEOUT).unwrap();
    let roots = BTreeMap::from([(root, (RecursiveMode::Recursive, true))]);
    watcher
        .apply_polling(&roots, &BTreeSet::new(), Duration::from_millis(20))
        .unwrap();
    let baseline = tokio::time::timeout(Duration::from_secs(2), receiver.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(baseline.need_rescan());
    for _ in 0..20 {
        watcher
            .apply_polling(&roots, &BTreeSet::new(), Duration::from_millis(20))
            .unwrap();
    }
    // Ingress rate-limits rescans to one second. Wait beyond that deadline to
    // distinguish a suppressed duplicate from a merely delayed recovery marker.
    assert!(
        tokio::time::timeout(Duration::from_millis(1200), receiver.recv())
            .await
            .is_err()
    );
    std::fs::write(&file, "after").unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let event = receiver.recv().await.unwrap().unwrap();
            if event.paths.contains(&file) {
                break;
            }
        }
    })
    .await
    .unwrap();
    watcher.stop();
}

#[test]
#[ignore = "polling helper with a blocked baseline scan"]
fn polling_blocked_process_helper() {
    polling::run_with_scan(|_| {
        std::fs::write(
            std::env::var_os("ASH_TEST_POLL_SCAN_ENTERED").unwrap(),
            b"scanning",
        )
        .unwrap();
        loop {
            thread::park();
        }
    })
    .unwrap();
}

#[test]
fn polling_scan_cannot_block_registration_updates_or_helper_shutdown() {
    let scratch = tempfile::tempdir().unwrap();
    let entered = scratch.path().join("entered");
    let mut child = Command::new(std::env::current_exe().unwrap());
    child.args([
        "--exact",
        "native::tests::polling_blocked_process_helper",
        "--ignored",
        "--nocapture",
    ]);
    child.env("ASH_TEST_POLL_SCAN_ENTERED", &entered);
    let (events, _receiver) = crate::ingress::event_channel();
    let mut watcher = NativeWatcher::spawn(child, events, Duration::from_millis(500)).unwrap();
    let root = scratch.path().canonicalize().unwrap();
    watcher
        .apply_polling(
            &BTreeMap::from([(root, (RecursiveMode::Recursive, true))]),
            &BTreeSet::new(),
            Duration::from_millis(20),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while !entered.exists() {
        assert!(Instant::now() < deadline);
        thread::yield_now();
    }
    let started = Instant::now();
    watcher
        .apply_polling(
            &BTreeMap::new(),
            &BTreeSet::new(),
            Duration::from_millis(20),
        )
        .unwrap();
    watcher.stop();
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(watcher.child.try_wait().unwrap().is_some());
    assert!(watcher.reader.is_none());
}

#[test]
fn changed_paths_preserve_utf8_and_non_utf8_names() {
    let paths = [b"/root/a\nb".to_vec(), b"/root/\xff".to_vec()];
    let mut bytes = Vec::new();
    write_frame(
        &mut bytes,
        &Reply::Changed {
            kind: Change::Content,
            paths: paths.iter().cloned().map(Into::into).collect(),
        },
    )
    .unwrap();
    assert!(bytes.windows(6).any(|w| w == b"/root/"));
    let Some(Reply::Changed { paths: decoded, .. }) = read_frame(&mut bytes.as_slice()).unwrap()
    else {
        panic!("missing change");
    };
    assert!(matches!(&decoded[0], WirePath::Text(path) if path.as_bytes() == paths[0]));
    assert!(matches!(&decoded[1], WirePath::Bytes(path) if path == &paths[1]));
}

#[test]
fn native_batches_preserve_paths_and_control_boundaries() {
    let queue = transport::Outbox::default();
    let paths = vec![
        PathBuf::from("/a\nb"),
        PathBuf::from(OsString::from_vec(b"/\xff".to_vec())),
    ];
    for path in &paths {
        queue.push(Ok(Event::new(EventKind::Modify(ModifyKind::Data(
            DataChange::Any,
        )))
        .add_path(path.clone())));
    }
    let mut frame = Vec::new();
    queue.drain(&mut frame, None);
    write_frame(&mut frame, &Reply::Ready { version: VERSION }).unwrap();
    let mut input = BufReader::new(frame.as_slice());
    assert_eq!(
        transport::read_event(&mut input).unwrap().unwrap().paths,
        paths
    );
    assert!(transport::read_event(&mut input).unwrap().is_none());
    assert!(matches!(
        read_frame::<Reply>(&mut input).unwrap(),
        Some(Reply::Ready { version: VERSION })
    ));
    for bytes in [
        &[1, 5, 0, b'/'][..],
        &[2, 1, 0, b'a'],
        &[3, 255, 255],
        &[99],
    ] {
        assert!(transport::read_event(&mut BufReader::new(bytes)).is_err());
    }
}

#[test]
fn native_outbox_overflow_requests_rescan_and_accepts_later_writes() {
    let queue = transport::Outbox::default();
    let path = PathBuf::from(format!("/{}", "p".repeat(32767)));
    for _ in 0..32 {
        queue.push(Ok(
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(path.clone())
        ));
    }
    queue.push(Ok(
        Event::new(EventKind::Modify(ModifyKind::Any)).add_path("/later".into())
    ));
    let mut frame = Vec::new();
    queue.drain(&mut frame, None);
    let mut input = BufReader::with_capacity(1, frame.as_slice());
    assert!(
        transport::read_event(&mut input)
            .unwrap()
            .unwrap()
            .need_rescan()
    );
    assert_eq!(
        transport::read_event(&mut input).unwrap().unwrap().paths,
        vec![PathBuf::from("/later")]
    );
}

#[test]
fn physical_roots_preserve_aliases_and_restore_uncovered_descendants() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let parent = root.join("workspace");
    let child = parent.join("nested");
    let sibling = root.join("workspace-other");
    let alias = parent.join("alias");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::create_dir(&sibling).unwrap();
    std::os::unix::fs::symlink(&sibling, &alias).unwrap();
    let mut leases = BTreeMap::from([
        (parent.clone(), RecursiveMode::Recursive),
        (child.clone(), RecursiveMode::Recursive),
        (sibling.clone(), RecursiveMode::Recursive),
        (alias.clone(), RecursiveMode::NonRecursive),
    ]);
    let mut physical = leases.clone();
    physical_roots(&mut physical);
    assert!(!physical.contains_key(&child));
    assert!(physical.contains_key(&alias));
    assert!(physical.contains_key(&sibling));
    leases.insert(parent, RecursiveMode::NonRecursive);
    physical_roots(&mut leases);
    assert!(leases.contains_key(&child));
}

#[test]
#[ignore = "requires live macOS FSEvents"]
fn initial_registration_delivers_an_immediate_write_without_a_second_edit() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let (tx, rx) = mpsc::channel();
    let mut watcher = NativeWatcher::spawn_with_sink(
        helper_command(HelperMode::Native).unwrap(),
        move |event| {
            let _ = tx.send(event);
        },
        REGISTER_TIMEOUT,
    )
    .unwrap();
    let file = root.join("first");
    watcher
        .apply(
            &BTreeMap::from([(root, RecursiveMode::Recursive)]),
            &BTreeSet::new(),
        )
        .unwrap();
    std::fs::write(&file, "first").unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let event = rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
            .unwrap();
        if event.paths.contains(&file) {
            break;
        }
    }
}
