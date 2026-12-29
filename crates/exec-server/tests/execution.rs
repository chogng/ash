#![cfg(any(unix, windows))]

#[path = "execution/network.rs"]
mod network;

#[cfg(windows)]
#[path = "execution/windows.rs"]
mod windows;

use exec_server::ConnectionAvailability;
use exec_server::ExecClient;
use exec_server::RemoteEndpoint;
#[cfg(unix)]
use exec_server_protocol::ExecError;
use exec_server_protocol::ProcessRead;
use exec_server_protocol::ProcessSnapshot;
#[cfg(unix)]
use exec_server_protocol::ProcessStart;
use exec_server_protocol::ProcessState;
use exec_server_protocol::Request;
use exec_server_protocol::Response;
#[cfg(unix)]
use exec_server_protocol::WriteCondition;
use std::io::BufRead;
use std::io::BufReader;
use std::process::Child;
use std::process::Command;
use std::process::Stdio;
use std::time::Duration;
use std::time::Instant;

struct Host {
    child: Child,
    root: tempfile::TempDir,
    endpoint: RemoteEndpoint,
    #[cfg(unix)]
    address: std::net::SocketAddr,
}
impl Host {
    fn start() -> Self {
        Self::with_access("read-write")
    }
    fn with_access(access: &str) -> Self {
        Self::with_environment(access, &[])
    }
    fn with_environment(access: &str, environment: &[(&str, &str)]) -> Self {
        Self::with_options(access, environment, &[])
    }
    fn with_options(access: &str, environment: &[(&str, &str)], options: &[&str]) -> Self {
        let root = tempfile::tempdir().unwrap();
        let token_file = tempfile::NamedTempFile::new().unwrap();
        let token = "a1".repeat(32);
        std::fs::write(token_file.path(), &token).unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_ash-exec-server"))
            .args(["--listen", "127.0.0.1:0", "--root"])
            .arg(root.path())
            .args(["--environment", "test", "--token-file"])
            .arg(token_file.path())
            .args(["--access", access])
            .args(options)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .envs(environment.iter().copied())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = BufReader::new(stdout).read_line(&mut line);
            let _ = tx.send(line);
        });
        let line = rx.recv_timeout(Duration::from_secs(15)).unwrap();
        let record: serde_json::Value = serde_json::from_str(&line).unwrap();
        let endpoint =
            RemoteEndpoint::new(record["address"].as_str().unwrap().parse().unwrap(), token)
                .unwrap();
        Self {
            child,
            root,
            endpoint,
            #[cfg(unix)]
            address: record["address"].as_str().unwrap().parse().unwrap(),
        }
    }
    fn client(&self) -> ExecClient {
        ExecClient::connect(self.endpoint.clone()).unwrap()
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn remote_status_reflects_a_lost_connection_across_client_clones() {
    let mut host = Host::start();
    let client = host.client();
    let observer = client.clone();
    assert_eq!(observer.availability(), ConnectionAvailability::Ready);
    host.child.kill().unwrap();
    host.child.wait().unwrap();
    assert!(matches!(
        client.request(Request::EnvironmentInfo),
        Err(exec_server::Error::Transport(_))
    ));
    assert_eq!(observer.availability(), ConnectionAvailability::Offline);
}

#[cfg(unix)]
fn command(id: &str, script: &str) -> ProcessStart {
    ProcessStart {
        operation_id: id.into(),
        program: "/bin/sh".into(),
        arguments: vec!["-c".into(), script.into()],
        cwd: ".".into(),
        input: exec_server_protocol::ProcessInput::Closed,
        timeout_millis: 10000,
    }
}
fn read(client: &ExecClient, id: &str) -> ProcessSnapshot {
    match client
        .request(Request::ProcessRead(ProcessRead {
            wait_millis: 0,
            operation_id: id.into(),
            stdout_cursor: 0,
            stderr_cursor: 0,
        }))
        .unwrap()
    {
        Response::Process(snapshot) => snapshot,
        other => panic!("unexpected response: {other:?}"),
    }
}
fn finish(client: &ExecClient, id: &str) -> ProcessSnapshot {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let snapshot = read(client, id);
        if snapshot.state != ProcessState::Running {
            return snapshot;
        }
        assert!(Instant::now() < deadline, "process did not finish");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(unix)]
#[test]
fn process_survives_connection_replacement_without_reexecution() {
    let host = Host::start();
    let client = host.client();
    let start = command(
        "once",
        "printf x >> count; printf ready; sleep 0.2; printf done",
    );
    client
        .request(Request::ProcessStart(start.clone()))
        .unwrap();
    drop(client);
    let replacement = host.client();
    replacement.request(Request::ProcessStart(start)).unwrap();
    let result = finish(&replacement, "once");
    assert_eq!(
        result.state,
        ProcessState::Exited { code: Some(0) },
        "{result:?}"
    );
    assert_eq!(result.stdout.text, "readydone");
    assert_eq!(std::fs::read(host.root.path().join("count")).unwrap(), b"x");
    assert!(matches!(
        replacement.request(Request::ProcessStart(command("once", "echo changed"))),
        Err(exec_server::Error::Remote(ExecError::Conflict))
    ));
}

#[cfg(unix)]
#[test]
fn cancellation_reaches_the_process_and_reports_a_terminal_state() {
    let host = Host::start();
    let client = host.client();
    client
        .request(Request::ProcessStart(command(
            "cancel",
            "printf started; sleep 10",
        )))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = read(&client, "cancel");
        assert_eq!(snapshot.state, ProcessState::Running, "{snapshot:?}");
        if snapshot.stdout.text.contains("started") {
            break;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(20));
    }
    client
        .request(Request::ProcessCancel {
            operation_id: "cancel".into(),
        })
        .unwrap();
    assert_eq!(finish(&client, "cancel").state, ProcessState::Cancelled);
}

#[cfg(unix)]
#[test]
fn file_writes_require_the_current_revision_and_reject_escape() {
    let host = Host::start();
    let client = host.client();
    client
        .write_file(
            "write-1",
            "file",
            &(vec![0xff, 0, 1]),
            WriteCondition::MissingOrEmpty,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .unwrap();
    let Response::File(file) = client
        .request(Request::FileRead {
            path: "file".into(),
            offset: 0,
            expected_revision: None,
        })
        .unwrap()
    else {
        panic!("expected file");
    };
    assert_eq!(file.bytes, [0xff, 0, 1]);
    client
        .write_file(
            "write-2",
            "file",
            &(b"new".to_vec()),
            WriteCondition::ExpectedRevision(file.revision.clone()),
            &ash_async_utils::CancellationSource::new().token(),
        )
        .unwrap();
    assert!(matches!(
        client.write_file(
            "write-3",
            "file",
            &(b"stale".to_vec()),
            WriteCondition::ExpectedRevision(file.revision),
            &ash_async_utils::CancellationSource::new().token()
        ),
        Err(exec_server::Error::Remote(ExecError::Conflict))
    ));
    assert!(matches!(
        client.request(Request::FileRead {
            path: "../escape".into(),
            offset: 0,
            expected_revision: None
        }),
        Err(exec_server::Error::Remote(ExecError::InvalidInput))
    ));
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret"), "secret").unwrap();
    std::os::unix::fs::symlink(outside.path(), host.root.path().join("link")).unwrap();
    assert!(
        client
            .request(Request::FileRead {
                path: "link/secret".into(),
                offset: 0,
                expected_revision: None
            })
            .is_err()
    );
}

#[cfg(unix)]
#[test]
fn process_input_works_after_reconnecting() {
    let host = Host::start();
    let client = host.client();
    let mut start = command(
        "pty",
        "printf ready; read answer; printf 'answer=%s' \"$answer\"",
    );
    start.input = exec_server_protocol::ProcessInput::Open;
    client.request(Request::ProcessStart(start)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !read(&client, "pty").stdout.text.contains("ready") {
        assert!(Instant::now() < deadline, "{:?}", read(&client, "pty"));
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(client);
    let client = host.client();
    client
        .request(Request::ProcessWrite {
            operation_id: "pty".into(),
            bytes: b"hello\n".to_vec(),
        })
        .unwrap();
    let snapshot = finish(&client, "pty");
    assert_eq!(
        snapshot.state,
        ProcessState::Exited { code: Some(0) },
        "{snapshot:?}"
    );
    assert!(
        snapshot.stdout.text.contains("answer=hello"),
        "{snapshot:?}"
    );
}

#[cfg(unix)]
#[test]
fn host_ceiling_blocks_writes_even_for_authenticated_clients() {
    let host = Host::with_access("read-only");
    let client = host.client();
    assert!(matches!(
        client.write_file(
            "write-4",
            "denied",
            &(b"x".to_vec()),
            WriteCondition::MissingOrEmpty,
            &ash_async_utils::CancellationSource::new().token()
        ),
        Err(exec_server::Error::Remote(ExecError::PermissionDenied))
    ));
    client
        .request(Request::ProcessStart(command(
            "denied",
            "printf x > denied",
        )))
        .unwrap();
    assert_ne!(
        finish(&client, "denied").state,
        ProcessState::Exited { code: Some(0) }
    );
    assert!(!host.root.path().join("denied").exists());
}

#[cfg(unix)]
#[test]
fn rejects_wrong_credential_version_and_incarnation_before_mutation() {
    use std::io::Write;
    let host = Host::start();
    let info = host.client().info().clone();
    for (token, version, incarnation, expected) in [
        (
            "b2".repeat(32),
            exec_server_protocol::VERSION,
            info.incarnation.clone(),
            ExecError::Unauthorized,
        ),
        (
            "a1".repeat(32),
            exec_server_protocol::VERSION + 1,
            info.incarnation.clone(),
            ExecError::IncompatibleVersion,
        ),
        (
            "a1".repeat(32),
            exec_server_protocol::VERSION - 1,
            info.incarnation.clone(),
            ExecError::IncompatibleVersion,
        ),
        (
            "a1".repeat(32),
            exec_server_protocol::VERSION,
            "previous-instance".into(),
            ExecError::StaleEnvironment,
        ),
    ] {
        let mut stream = std::net::TcpStream::connect(host.address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let message = exec_server_protocol::Message {
            token,
            version,
            incarnation: Some(incarnation),
            request: Request::FileWriteBegin {
                operation_id: "forbidden".into(),
                path: "forbidden".into(),
                total_bytes: 1,
                content_revision: ash_file_system::file_revision(b"x"),
                condition: WriteCondition::MissingOrEmpty,
            },
        };
        let mut bytes = serde_json::to_vec(&message).unwrap();
        bytes.push(b'\n');
        stream.write_all(&bytes).unwrap();
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        assert!(
            matches!(serde_json::from_str::<Response>(&line).unwrap(), Response::Error(error) if error == expected)
        );
        assert!(!host.root.path().join("forbidden").exists());
    }
}

#[cfg(unix)]
#[test]
fn multi_range_reads_and_explicit_release_use_the_authenticated_execution_host() {
    let host = Host::start();
    let client = host.client();
    let bytes = (0..exec_server_protocol::MAX_FILE_CHUNK_BYTES * 3 + 1)
        .map(|index| (index % 251) as u8)
        .collect::<Vec<_>>();
    std::fs::write(host.root.path().join("large"), &bytes).unwrap();
    let content = client
        .read_file("large", &ash_async_utils::CancellationSource::new().token())
        .unwrap();
    assert_eq!(content.bytes, bytes);
    let Response::File(first) = client
        .request(Request::FileRead {
            path: "large".into(),
            offset: 0,
            expected_revision: None,
        })
        .unwrap()
    else {
        panic!("expected range");
    };
    for _ in 0..2 {
        assert!(matches!(
            client
                .request(Request::FileReadRelease {
                    path: "large".into(),
                    revision: first.revision.clone()
                })
                .unwrap(),
            Response::FileReadReleased
        ));
    }
    // A released snapshot can be reconstructed from the same revision without mixing bytes.
    let Response::File(next) = client
        .request(Request::FileRead {
            path: "large".into(),
            offset: first.bytes.len() as u64,
            expected_revision: Some(first.revision),
        })
        .unwrap()
    else {
        panic!("expected range");
    };
    assert_eq!(
        next.bytes,
        bytes[exec_server_protocol::MAX_FILE_CHUNK_BYTES
            ..exec_server_protocol::MAX_FILE_CHUNK_BYTES * 2]
    );
}

#[cfg(unix)]
#[test]
fn output_is_bounded_and_timeout_is_a_terminal_state() {
    let host = Host::start();
    let client = host.client();
    client
        .request(Request::ProcessStart(command(
            "output",
            "head -c 262144 /dev/zero | tr '\\0' x",
        )))
        .unwrap();
    let output = finish(&client, "output");
    assert_eq!(
        output.state,
        ProcessState::Exited { code: Some(0) },
        "{output:?}"
    );
    assert!(output.stdout.text.len() <= exec_server_protocol::MAX_OUTPUT_BYTES);
    assert!(output.stdout.gap, "truncated output must report a gap");
    let mut start = command("timeout", "sleep 10");
    start.timeout_millis = 100;
    client.request(Request::ProcessStart(start)).unwrap();
    assert_eq!(finish(&client, "timeout").state, ProcessState::TimedOut);
}

#[cfg(unix)]
#[test]
fn shutdown_reaps_active_processes() {
    let mut host = Host::start();
    let client = host.client();
    client
        .request(Request::ProcessStart(command(
            "shutdown",
            "echo $$; exec sleep 60",
        )))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let pid = loop {
        let output = read(&client, "shutdown");
        if let Ok(pid) = output.stdout.text.trim().parse::<u32>() {
            break pid;
        }
        assert!(Instant::now() < deadline, "{output:?}");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(
        Command::new("kill")
            .args(["-TERM", &host.child.id().to_string()])
            .status()
            .unwrap()
            .success()
    );
    loop {
        if let Some(status) = host.child.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        assert!(Instant::now() < deadline, "server did not shut down");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(
        !Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success(),
        "child survived server shutdown"
    );
}

#[cfg(unix)]
#[test]
fn restricted_terminal_survives_reconnect_and_resizes() {
    let host = Host::start();
    let client = host.client();
    // macOS stty also reads the line discipline, which this sandbox denies.
    #[cfg(target_os = "macos")]
    let size =
        "python3 -c 'import os; size = os.get_terminal_size(0); print(size.lines, size.columns)'";
    #[cfg(not(target_os = "macos"))]
    let size = "stty size";
    let mut start = command(
        "terminal",
        &format!(
            "test -t 0 && test -t 1 || exit 80; printf ready; read answer; {size} && printf 'answer=%s' \"$answer\""
        ),
    );
    start.input = exec_server_protocol::ProcessInput::Terminal { rows: 24, cols: 80 };
    client.request(Request::ProcessStart(start)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = read(&client, "terminal");
        if snapshot.stdout.text.contains("ready") {
            break;
        }
        assert_eq!(snapshot.state, ProcessState::Running, "{snapshot:?}");
        assert!(Instant::now() < deadline, "{snapshot:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(client);
    let client = host.client();
    assert!(matches!(
        client.request(Request::ProcessCloseInput {
            operation_id: "terminal".into(),
        }),
        Err(exec_server::Error::Remote(ExecError::InvalidInput))
    ));
    assert!(matches!(
        client.request(Request::ProcessResize {
            operation_id: "terminal".into(),
            rows: 0,
            cols: 100,
        }),
        Err(exec_server::Error::Remote(ExecError::InvalidInput))
    ));
    client
        .request(Request::ProcessResize {
            operation_id: "terminal".into(),
            rows: 40,
            cols: 100,
        })
        .unwrap();
    client
        .request(Request::ProcessWrite {
            operation_id: "terminal".into(),
            bytes: b"hello\n".to_vec(),
        })
        .unwrap();
    let snapshot = finish(&client, "terminal");
    assert_eq!(
        snapshot.state,
        ProcessState::Exited { code: Some(0) },
        "{snapshot:?}"
    );
    assert!(snapshot.stdout.text.contains("40 100"), "{snapshot:?}");
    assert!(
        snapshot.stdout.text.contains("answer=hello"),
        "{snapshot:?}"
    );
}

#[cfg(unix)]
#[test]
fn restricted_terminal_cannot_write_outside_host_ceiling() {
    let host = Host::with_access("read-only");
    let client = host.client();
    let mut start = command("terminal-denied", "test -t 0 || exit 80; printf x > denied");
    start.input = exec_server_protocol::ProcessInput::Terminal { rows: 24, cols: 80 };
    client.request(Request::ProcessStart(start)).unwrap();
    let snapshot = finish(&client, "terminal-denied");
    assert_ne!(snapshot.state, ProcessState::Exited { code: Some(0) });
    assert!(
        snapshot.stdout.text.to_lowercase().contains("permitted")
            || snapshot.stdout.text.to_lowercase().contains("denied"),
        "{snapshot:?}"
    );
    assert!(!host.root.path().join("denied").exists());
}

#[cfg(unix)]
#[test]
fn cancelling_a_restricted_terminal_reaps_its_child() {
    let host = Host::start();
    let client = host.client();
    let mut start = command("terminal-cancel", "echo $$; exec sleep 60");
    start.input = exec_server_protocol::ProcessInput::Terminal { rows: 24, cols: 80 };
    client.request(Request::ProcessStart(start)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let pid = loop {
        let snapshot = read(&client, "terminal-cancel");
        if let Ok(pid) = snapshot.stdout.text.trim().parse::<u32>() {
            break pid;
        }
        assert_eq!(snapshot.state, ProcessState::Running, "{snapshot:?}");
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(20));
    };
    client
        .request(Request::ProcessCancel {
            operation_id: "terminal-cancel".into(),
        })
        .unwrap();
    assert_eq!(
        finish(&client, "terminal-cancel").state,
        ProcessState::Cancelled
    );
    loop {
        if !Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
        {
            break;
        }
        assert!(Instant::now() < deadline, "PTY child survived cancellation");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(unix)]
#[test]
fn interrupting_a_restricted_terminal_stops_the_workload() {
    let host = Host::start();
    let client = host.client();
    let mut start = command("terminal-interrupt", "printf ready; exec sleep 60");
    start.input = exec_server_protocol::ProcessInput::Terminal { rows: 24, cols: 80 };
    client.request(Request::ProcessStart(start)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = read(&client, "terminal-interrupt");
        if snapshot.stdout.text.contains("ready") {
            break;
        }
        assert_eq!(snapshot.state, ProcessState::Running, "{snapshot:?}");
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(20));
    }
    client
        .request(Request::ProcessInterrupt {
            operation_id: "terminal-interrupt".into(),
        })
        .unwrap();
    let snapshot = finish(&client, "terminal-interrupt");
    assert!(
        matches!(snapshot.state, ProcessState::Exited { .. }),
        "{snapshot:?}"
    );
    assert_ne!(snapshot.state, ProcessState::Exited { code: Some(0) });
}

#[cfg(unix)]
#[test]
fn completed_output_remains_available_after_another_process_starts() {
    let host = Host::start();
    let client = host.client();
    client
        .request(Request::ProcessStart(command("first", "printf first")))
        .unwrap();
    let first = finish(&client, "first");
    client
        .request(Request::ProcessStart(command("second", "printf second")))
        .unwrap();
    let second = finish(&client, "second");
    assert_eq!(second.stdout.text, "second");
    let retained = read(&client, "first");
    assert_eq!(retained.state, first.state);
    assert_eq!(retained.stdout, first.stdout);
}

#[cfg(unix)]
#[test]
fn persistent_connection_preserves_buffered_request_frames() {
    use std::io::Write;
    let host = Host::start();
    let mut stream = std::net::TcpStream::connect(host.address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut frame = serde_json::to_vec(&exec_server_protocol::Message {
        version: exec_server_protocol::VERSION,
        token: "a1".repeat(32),
        incarnation: None,
        request: Request::EnvironmentInfo,
    })
    .unwrap();
    frame.push(b'\n');
    // Both frames can arrive in the first buffered read. Neither may be discarded.
    stream
        .write_all(&[frame.as_slice(), frame.as_slice()].concat())
        .unwrap();
    let mut reader = BufReader::new(stream);
    for _ in 0..2 {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(matches!(
            serde_json::from_str::<Response>(&line).unwrap(),
            Response::Environment(_)
        ));
    }
}

#[cfg(unix)]
#[test]
fn process_read_waits_for_output_and_limits_the_wait_budget() {
    let host = Host::start();
    let client = host.client();
    let mut start = command("wait", "printf ready; read answer; printf '%s' \"$answer\"");
    start.input = exec_server_protocol::ProcessInput::Open;
    client.request(Request::ProcessStart(start)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    let ready = loop {
        let snapshot = read(&client, "wait");
        if snapshot.stdout.text == "ready" {
            break snapshot;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    let request = ProcessRead {
        operation_id: "wait".into(),
        stdout_cursor: ready.stdout.next_cursor,
        stderr_cursor: ready.stderr.next_cursor,
        wait_millis: 200,
    };
    let started = Instant::now();
    let Response::Process(snapshot) = client
        .request(Request::ProcessRead(request.clone()))
        .unwrap()
    else {
        panic!("expected snapshot");
    };
    assert!(started.elapsed() >= Duration::from_millis(150));
    assert_eq!(snapshot.state, ProcessState::Running);
    assert!(snapshot.stdout.text.is_empty());
    let writer = client.clone();
    let write = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        writer
            .request(Request::ProcessWrite {
                operation_id: "wait".into(),
                bytes: b"done\n".to_vec(),
            })
            .unwrap();
    });
    let Response::Process(snapshot) = client
        .request(Request::ProcessRead(ProcessRead {
            wait_millis: 1000,
            ..request.clone()
        }))
        .unwrap()
    else {
        panic!("expected snapshot");
    };
    write.join().unwrap();
    assert_eq!(snapshot.stdout.text, "done");
    assert!(matches!(
        client.request(Request::ProcessRead(ProcessRead {
            wait_millis: exec_server_protocol::MAX_READ_WAIT_MILLIS + 1,
            ..request
        })),
        Err(exec_server::Error::Remote(ExecError::InvalidInput))
    ));
}

#[cfg(unix)]
#[test]
fn agent_commands_stamp_their_identity_in_pipes_and_ptys_without_inheriting_another_agent() {
    for inherited in ["enclosing-agent", "", "invalid agent\nidentity"] {
        let host = Host::with_environment("read-write", &[("AI_AGENT", inherited)]);
        let client = host.client();
        for (id, input) in [
            ("agent-closed", exec_server_protocol::ProcessInput::Closed),
            ("agent-open", exec_server_protocol::ProcessInput::Open),
            (
                "agent-pty",
                exec_server_protocol::ProcessInput::Terminal { rows: 24, cols: 80 },
            ),
        ] {
            let mut request = command(
                id,
                "printf 'AI_AGENT=%s\n' \"$AI_AGENT\"; /bin/sh -c 'printf \"child=%s\\n\" \"$AI_AGENT\"'",
            );
            request.input = input;
            client.request(Request::ProcessStart(request)).unwrap();
            let result = finish(&client, id);
            assert_eq!(
                result.state,
                ProcessState::Exited { code: Some(0) },
                "{result:?}"
            );
            assert_eq!(
                result.stdout.text.replace("\r\n", "\n").trim(),
                "AI_AGENT=ash\nchild=ash"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn caller_permission_snapshots_narrow_remote_file_and_process_authority() {
    let host = Host::start();
    std::fs::write(host.root.path().join("secret"), "private").unwrap();
    let client = host.client();
    let constraints = exec_server_protocol::ExecutionConstraints {
        file_access: exec_server_protocol::FileAccess::ReadOnly,
        command_access: exec_server_protocol::FileAccess::ReadOnly,
        network: exec_server_protocol::NetworkAccess::Denied,
        host_read: ash_file_access::HostReadAccess::Host,
        paths: vec![ash_file_access::PathAccessRule {
            pattern: "secret".into(),
            access: ash_file_access::PathAccess::Denied,
        }],
    };
    let environment = exec_server::ExecutionEnvironment::Remote(client)
        .constrained(constraints.clone())
        .unwrap();
    assert!(matches!(
        environment.read_file(
            "secret",
            &ash_async_utils::CancellationSource::new().token()
        ),
        Err(exec_server::Error::Remote(ExecError::PermissionDenied))
    ));
    assert!(
        environment
            .write_file(
                "constrained-write",
                "new",
                b"denied",
                WriteCondition::MissingOrEmpty,
                &ash_async_utils::CancellationSource::new().token()
            )
            .is_err()
    );
    assert!(!host.root.path().join("new").exists());
    // No path pattern is needed for this assertion; the runtime kernel must enforce read-only.
    let mut process_constraints = constraints;
    process_constraints.paths.clear();
    let process = exec_server::ExecutionEnvironment::Remote(host.client())
        .constrained(process_constraints)
        .unwrap();
    process
        .request(Request::ProcessStart(command(
            "readonly-process",
            "printf forbidden > process-file",
        )))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let Response::Process(snapshot) = process
            .request(Request::ProcessRead(ProcessRead {
                operation_id: "readonly-process".into(),
                stdout_cursor: 0,
                stderr_cursor: 0,
                wait_millis: 100,
            }))
            .unwrap()
        else {
            panic!("expected process response");
        };
        if snapshot.state != ProcessState::Running {
            assert_ne!(snapshot.state, ProcessState::Exited { code: Some(0) });
            break;
        }
        assert!(Instant::now() < deadline);
    }
    assert!(!host.root.path().join("process-file").exists());
}
