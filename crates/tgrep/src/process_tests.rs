use super::*;
use ash_async_utils::CancellationSource;
use ash_install_context::InstallContext;

#[cfg(unix)]
#[test]
fn owner_retries_only_uncommitted_catalog_contention_with_the_same_claim() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let helper = root.path().join("owner");
    std::fs::write(
        &helper,
        r#"#!/bin/sh
if test -f "$4.seen"; then
    echo '{"holding":true}'
    read -r line
else
    touch "$4.seen"
    cat "$4"
    exit 2
fi
"#,
    )
    .unwrap();
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o700)).unwrap();
    let executable = Executable::from_path(helper).unwrap();
    let token = CancellationSource::new().token();
    for (reason, commitment, retryable, succeeds) in [
        ("catalog-io", "not-committed", true, true),
        ("catalog-io", "not-committed", false, false),
        ("catalog-io", "committed", true, false),
        ("catalog-io", "unknown", true, false),
        ("owner-guard-already-held", "not-committed", true, false),
    ] {
        let claim = root
            .path()
            .join(format!("{reason}-{commitment}-{retryable}"));
        let response = json!({"ok":false, "error":{
            "category":"busy", "reason_code":reason, "retryable":retryable,
            "committed_state":commitment, "detail":"fixture"
        }});
        std::fs::write(&claim, response.to_string()).unwrap();
        let result = Owner::start(&executable, &claim, &token, Instant::now() + TIMEOUT);
        if succeeds {
            result.unwrap();
        } else {
            assert!(matches!(result, Err(Error::Management(_))));
        }
    }
}

#[test]
fn failed_server_diagnostics_are_bounded_and_drained() {
    const CHILD: &str = "ASH_TGREP_TEST_STDERR_CHILD";
    if std::env::var_os(CHILD).is_some() {
        let mut stderr = std::io::stderr().lock();
        stderr.write_all(b"fixture startup failure: ").unwrap();
        stderr.write_all(&vec![b'x'; 128 * 1024]).unwrap();
        drop(stderr);
        std::process::exit(2);
    }
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "process::tests::failed_server_diagnostics_are_bounded_and_drained",
            "--nocapture",
        ])
        .env(CHILD, "1")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = OwnedChild::spawn(command).unwrap();
    child.capture_diagnostics();
    let deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        assert!(
            Instant::now() < deadline,
            "diagnostic pipe stopped draining"
        );
        thread::sleep(POLL);
    };
    assert_eq!(status.code(), Some(2));
    assert_eq!(child.stderr.len(), 4096);
    assert!(child.stderr.starts_with("fixture startup failure: "));
}

#[test]
fn exited_server_returns_an_error_instead_of_using_its_stale_index() {
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    let cancellation = CancellationSource::new();
    let server = Server::start(
        &Executable::resolve(&InstallContext::current()).unwrap(),
        root.path(),
        index.path(),
        &cancellation.token(),
    )
    .unwrap();
    {
        let mut child = server.child.lock().unwrap();
        child.stop().unwrap();
    }
    let error = server
        .rpc(
            "status",
            Value::Null,
            &cancellation.token(),
            Instant::now() + TIMEOUT,
        )
        .unwrap_err();
    assert!(error.to_string().contains("server exited"));
}

#[cfg(unix)]
#[test]
fn cancellation_of_an_active_scan_reaps_its_child() {
    let temporary = tempfile::tempdir().unwrap();
    let pid_file = temporary.path().join("pid");
    let mut command = Command::new("/bin/sh");
    command
        .arg("-c")
        .arg("echo $$ > \"$1\"; exec sleep 60")
        .arg("scan-test")
        .arg(&pid_file);
    let cancellation = CancellationSource::new();
    thread::scope(|scope| {
        let worker = scope.spawn(|| {
            capture(
                command,
                &cancellation.token(),
                Instant::now() + TIMEOUT,
                101,
            )
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while !pid_file.exists() && Instant::now() < deadline {
            thread::sleep(POLL);
        }
        cancellation.cancel();
        let result = worker.join().unwrap();
        assert!(matches!(result, Err(Error::Cancelled(_))));
    });
    let pid = std::fs::read_to_string(pid_file).unwrap();
    assert!(
        !Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn normal_host_exit_reaps_servers_even_when_sessions_are_retained() {
    const CHILD_INDEX: &str = "ASH_TGREP_TEST_EXIT_INDEX";
    if let Some(index) = std::env::var_os(CHILD_INDEX) {
        let index = PathBuf::from(index);
        let server = Server::start(
            &Executable::resolve(&InstallContext::current()).unwrap(),
            &index.join("root"),
            &index.join("index"),
            &CancellationSource::new().token(),
        )
        .unwrap();
        std::fs::write(index.join("address"), server.address.to_string()).unwrap();
        // Mirrors managed hosts that exit without dropping all background runtime references.
        std::mem::forget(server);
        std::process::exit(0);
    }
    let temporary = tempfile::tempdir().unwrap();
    std::fs::create_dir(temporary.path().join("root")).unwrap();
    let status = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "process::tests::normal_host_exit_reaps_servers_even_when_sessions_are_retained",
        ])
        .env(CHILD_INDEX, temporary.path())
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success());
    let address = std::fs::read_to_string(temporary.path().join("address")).unwrap();
    // EOF supervision is asynchronous; the server must observe the pipe closure and exit.
    let deadline = Instant::now() + Duration::from_secs(5);
    while TcpStream::connect(&address).is_ok() {
        assert!(Instant::now() < deadline, "server survived its host's exit");
        thread::sleep(POLL);
    }
}

#[test]
fn directory_rpc_requires_the_launch_credential_and_verifies_the_reply_instance() {
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    let token = CancellationSource::new().token();
    let mut server = Server::start(
        &Executable::resolve(&InstallContext::current()).unwrap(),
        root.path(),
        index.path(),
        &token,
    )
    .unwrap();
    let status =
        |server: &Server| server.rpc("status", json!({}), &token, Instant::now() + TIMEOUT);
    assert!(status(&server).is_ok());
    let Protocol::Directory(info) = &mut server.protocol else {
        panic!("expected directory")
    };
    let credential = std::mem::take(&mut info.authorization);
    let error = status(&server).unwrap_err().to_string();
    assert!(!error.contains(&credential));
    let Protocol::Directory(info) = &mut server.protocol else {
        unreachable!()
    };
    info.authorization = credential;
    info.instance = "different launch".into();
    assert!(
        status(&server)
            .unwrap_err()
            .to_string()
            .contains("stale or incompatible")
    );
}

#[test]
fn shared_rpc_validates_response_instances_ids_and_null_id_errors() {
    use std::net::TcpListener;
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    let token = CancellationSource::new().token();
    let mut server = Server::start(
        &Executable::resolve(&InstallContext::current()).unwrap(),
        root.path(),
        index.path(),
        &token,
    )
    .unwrap();
    server.protocol = Protocol::Shared(Discovery {
        pid: 0,
        port: 1,
        protocol: 1,
        instance: "current".into(),
        repository: "repository".into(),
        storage: index.path().into(),
    });
    for (response, expected) in [
        (
            json!({"jsonrpc":"2.0","id":1,"result":{"protocol":1,"instance":"current","repository":"repository"}}),
            None,
        ),
        (
            json!({"jsonrpc":"2.0","id":1,"result":{"protocol":1,"instance":"old","repository":"repository"}}),
            Some("stale or incompatible"),
        ),
        (
            json!({"jsonrpc":"2.0","id":2,"result":{"protocol":1,"instance":"current","repository":"repository"}}),
            Some("invalid tgrep response identity"),
        ),
        (
            json!({"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"queue full"}}),
            Some("queue full"),
        ),
        (
            json!({"jsonrpc":"2.0","id":null,"error":{"code":"wrong","message":"queue full"}}),
            Some("invalid tgrep error response"),
        ),
    ] {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        server.address = listener.local_addr().unwrap();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (socket, _) = listener.accept().unwrap();
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let request: Value = serde_json::from_str(&request).unwrap();
                assert_eq!(request["instance"], "current");
                writeln!(reader.get_mut(), "{response}").unwrap();
            });
            let result = server.rpc("hello", json!({}), &token, Instant::now() + TIMEOUT);
            match expected {
                Some(message) => assert!(result.unwrap_err().to_string().contains(message)),
                None => assert!(result.is_ok()),
            }
        });
    }
}

#[test]
fn glob_refreshes_intervening_path_hints_before_one_snapshot_retry() {
    use std::net::TcpListener;
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    let token = CancellationSource::new().token();
    let executable = Executable::resolve(&InstallContext::current()).unwrap();
    let mut server = Server::start(&executable, root.path(), index.path(), &token).unwrap();
    let Protocol::Directory(info) = &server.protocol else {
        panic!("expected a standalone directory");
    };
    let instance = info.instance.clone();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    server.address = listener.local_addr().unwrap();
    let session = crate::Session {
        executable,
        root: dunce::simplified(root.path()).to_owned(),
        process: Arc::new(server),
        registration: crate::Registration::Directory,
        changed: Mutex::default(),
        initial_content_ready: false.into(),
    };
    let query = ash_file_search::GlobQuery {
        scope: Default::default(),
        include_patterns: vec!["**/*.rs".into()],
        exclude_patterns: vec![],
        required_pattern: None,
        max_results: 1,
    };
    let changed = json!({"error":{"code":-32002,"message":"snapshot invalidated"}});
    // The first read races a write. The next pair never gets a stable snapshot.
    let replies = [
        ("files/glob", changed.clone()),
        (
            "files/refresh",
            json!({"result":{"files_ready":true,"processed_epoch":1}}),
        ),
        (
            "files/glob",
            json!({"result":{"result":{"paths":["late.rs"],"total_matches":1}}}),
        ),
        ("files/glob", changed.clone()),
        ("files/glob", changed),
    ];
    thread::scope(|scope| {
        let reader = scope.spawn(|| {
            let result = session.file_glob(&query, &token).unwrap().unwrap();
            assert_eq!(result.paths, [Path::new("late.rs")]);
            assert!(matches!(
                session.file_glob(&query, &token),
                Err(Error::NotReady(_))
            ));
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        for (index, (method, mut reply)) in replies.into_iter().enumerate() {
            let (socket, _) = loop {
                match listener.accept() {
                    Ok(pair) => break pair,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        assert!(
                            !reader.is_finished() && Instant::now() < deadline,
                            "missing {method}"
                        );
                        thread::sleep(Duration::from_millis(1));
                    }
                    Err(error) => panic!("{error}"),
                }
            };
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut stream = BufReader::new(socket);
            let mut line = String::new();
            stream.read_line(&mut line).unwrap();
            let request: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(request["method"], method);
            if index == 0 {
                session.paths_changed(&[session.root.join("late.rs")]);
            } else if method == "files/refresh" {
                assert_eq!(request["params"]["changed"], json!(["late.rs"]));
            }
            reply["jsonrpc"] = json!("2.0");
            reply["id"] = json!(1);
            reply["instance"] = json!(instance);
            writeln!(stream.get_mut(), "{reply}").unwrap();
        }
        drop(listener);
    });
}

#[test]
fn managed_protocol_authenticates_and_rejects_wrong_identity_and_untyped_errors() {
    use std::net::TcpListener;
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    let token = CancellationSource::new().token();
    let mut server = Server::start(
        &Executable::resolve(&InstallContext::current()).unwrap(),
        root.path(),
        index.path(),
        &token,
    )
    .unwrap();
    server.protocol = Protocol::Managed(ManagedIdentity {
        registration: ManagedDiscovery {
            pid: 0,
            port: 1,
            protocol: 2,
            namespace: "namespace".into(),
            instance: "instance".into(),
            repository: "repository".into(),
            storage: index.path().into(),
        },
        authorization: "test-private-token".into(),
    });
    let success = json!({"jsonrpc":"2.0","id":1,"result":{"protocol":2,"namespace":"namespace","instance":"instance","repository":"repository","data":{"verified":true}}});
    let mut wrong_identity = success.clone();
    wrong_identity["result"]["namespace"] = json!("another-namespace");
    let failure = |category: &str, reason: &str| json!({"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"test failure","data":{"category":category,"reason_code":reason,"retryable":true,"committed_state":"not-committed","detail":"test failure"}}});
    for (response, expected) in [
        (success, "success"),
        (wrong_identity, "identity"),
        (failure("busy", "view-not-ready"), "readiness"),
        (failure("busy", "query-input-changed"), "readiness"),
        (failure("busy", "query-snapshot-changed"), "readiness"),
        (failure("busy", "query-limit"), "typed"),
        (failure("corrupt-metadata", "view-not-ready"), "typed"),
        (
            json!({"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"view not ready"}}),
            "untyped",
        ),
    ] {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        server.address = listener.local_addr().unwrap();
        thread::scope(|scope| {
            scope.spawn(|| {
                let (socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(socket);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                let request: Value = serde_json::from_str(&request).unwrap();
                assert_eq!(request["protocol"], 2);
                assert_eq!(request["namespace"], "namespace");
                assert_eq!(request["instance"], "instance");
                assert_eq!(request["repository"], "repository");
                assert_eq!(request["authorization"], "test-private-token");
                writeln!(reader.get_mut(), "{response}").unwrap();
            });
            let result = server.rpc("hello", json!({}), &token, Instant::now() + TIMEOUT);
            match expected {
                "success" => assert_eq!(result.unwrap()["verified"], true),
                "identity" => assert!(
                    result
                        .unwrap_err()
                        .to_string()
                        .contains("stale or incompatible")
                ),
                "readiness" => assert!(matches!(result, Err(Error::NotReady(_)))),
                "typed" => assert!(matches!(result, Err(Error::Management(_)))),
                "untyped" => assert!(matches!(result, Err(Error::Failed(_)))),
                _ => unreachable!(),
            }
        });
    }
}

#[test]
fn supervised_shutdown_keeps_an_unbound_live_owner_until_its_guard_ends() {
    let root = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    crate::tests::git(root.path(), &["init", "-b", "main"]);
    std::fs::write(root.path().join("source.rs"), "marker\n").unwrap();
    crate::tests::git(root.path(), &["add", "."]);
    crate::tests::git(
        root.path(),
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.test",
            "commit",
            "-m",
            "fixture",
        ],
    );
    let executable = Executable::resolve(&InstallContext::current()).unwrap();
    let token = CancellationSource::new().token();
    let server = Server::start(
        &executable,
        &dunce::canonicalize(root.path()).unwrap(),
        index.path(),
        &token,
    )
    .unwrap();
    let deadline = Instant::now() + TIMEOUT;
    let owner = server
        .rpc(
            "owners.prepare",
            json!({"token":"unbound-owner"}),
            &token,
            deadline,
        )
        .unwrap();
    let path = index.path().join("external-claim.json");
    std::fs::write(&path, serde_json::to_vec(&owner["claim"]).unwrap()).unwrap();
    let guard = Owner::start(&executable, &path, &token, deadline).unwrap();
    server
        .rpc(
            "owners.register",
            json!({"claim":owner["claim"]}),
            &token,
            deadline,
        )
        .unwrap();
    drop(server.child.lock().unwrap().child.take_stdin());
    thread::sleep(Duration::from_millis(250));
    assert!(!server.is_stopped().unwrap());
    server.rpc("hello", json!({}), &token, deadline).unwrap();
    drop(guard);
    while !server.is_stopped().unwrap() {
        assert!(
            Instant::now() < deadline,
            "ended external owner was not reaped"
        );
        thread::sleep(POLL);
    }
}

#[test]
fn process_tree_fixture() {
    let Ok(mode) = std::env::var("ASH_TGREP_TREE_MODE") else {
        return;
    };
    let root = PathBuf::from(std::env::var_os("ASH_TGREP_TREE_ROOT").unwrap());
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    std::fs::write(root.join(&mode), listener.local_addr().unwrap().to_string()).unwrap();
    if mode == "leaf" {
        thread::sleep(Duration::from_secs(15));
        return;
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "process::tests::process_tree_fixture",
            "--nocapture",
        ])
        .env("ASH_TGREP_TREE_MODE", "leaf")
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !root.join("leaf").exists() {
        assert!(Instant::now() < deadline);
        thread::sleep(POLL);
    }
    if mode == "limit" {
        writeln!(std::io::stdout(), "\ndone").unwrap();
    }
    if mode == "exit" {
        // No newline: EOF must release the reader's buffered final record after
        // the exited launcher is observed and its pipe-holding descendant ends.
        write!(std::io::stdout(), "\ndone").unwrap();
        std::io::stdout().flush().unwrap();
        std::process::exit(0);
    }
    if mode != "exit" {
        child.wait().unwrap();
    }
}

#[test]
fn scans_reap_descendants_on_cancellation_limit_and_launcher_exit() {
    for mode in ["cancel", "limit", "exit"] {
        let root = tempfile::tempdir().unwrap();
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "process::tests::process_tree_fixture",
                "--nocapture",
            ])
            .env("ASH_TGREP_TREE_MODE", mode)
            .env("ASH_TGREP_TREE_ROOT", root.path());
        let cancellation = CancellationSource::new();
        let start = Instant::now();
        thread::scope(|scope| {
            let worker = scope.spawn(|| {
                capture_selected(
                    command,
                    &cancellation.token(),
                    Instant::now() + Duration::from_secs(5),
                    1,
                    &|line| Ok(line == "done"),
                )
            });
            let deadline = Instant::now() + Duration::from_secs(5);
            while !root.path().join("leaf").exists() {
                assert!(Instant::now() < deadline);
                thread::sleep(POLL);
            }
            if mode == "cancel" {
                cancellation.cancel();
            }
            let result = worker.join().unwrap();
            match mode {
                "cancel" => assert!(matches!(result, Err(Error::Cancelled(_)))),
                "limit" => assert_eq!(result.unwrap(), vec!["done"]),
                "exit" => assert_eq!(result.unwrap(), vec!["done"]),
                _ => unreachable!(),
            }
        });
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "scan cleanup stalled"
        );
        let address = std::fs::read_to_string(root.path().join("leaf")).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while TcpStream::connect(&address).is_ok() {
            assert!(
                Instant::now() < deadline,
                "scan descendant survived cleanup"
            );
            thread::sleep(POLL);
        }
    }
}

#[cfg(unix)]
#[test]
fn version_check_is_shared_across_clones_until_the_binary_changes() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let helper = directory.path().join("helper");
    let checks = directory.path().join("helper.checks");
    let script = |version: &str| {
        std::fs::write(
            &helper,
            format!("#!/bin/sh\necho checked >> \"$0.checks\"\necho 'tgrep {version}'\n"),
        )
        .unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o700)).unwrap();
    };
    script(RUNTIME.version);
    let executable = Executable::from_path(&helper).unwrap();
    let token = CancellationSource::new().token();
    let check = |exe: &Executable| exe.verify_version(&token, Instant::now() + TIMEOUT);
    check(&executable).unwrap();
    check(&executable.clone()).unwrap();
    assert_eq!(std::fs::read_to_string(&checks).unwrap().lines().count(), 1);
    script("wrong");
    assert!(check(&executable).is_err());
    assert!(check(&executable).is_err());
    script(RUNTIME.version);
    check(&executable).unwrap();
    assert_eq!(std::fs::read_to_string(checks).unwrap().lines().count(), 4);
}
