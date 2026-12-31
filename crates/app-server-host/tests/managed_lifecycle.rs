#![cfg(any(unix, windows))]

use std::fs::OpenOptions;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Write;
use std::path::Path;
use std::time::Duration;

use ash_app_server_daemon::ConnectionOptions;
use ash_app_server_daemon::GrantSource;
use ash_app_server_daemon::LifecycleCommand;
use ash_app_server_daemon::LifecycleStatus;
use ash_app_server_daemon::daemon_endpoint_path;
use ash_app_server_daemon::run_lifecycle;
use ash_uds::IpcStream;
use serde_json::json;

struct StopOnDrop<'a> {
    options: ConnectionOptions,
    executable: &'a Path,
}

impl Drop for StopOnDrop<'_> {
    fn drop(&mut self) {
        let _ = run_lifecycle(
            LifecycleCommand::Stop,
            self.options.clone(),
            self.executable,
        );
    }
}

#[test]
fn lifecycle_commands_are_idempotent_and_probe_initialize() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(&profile, Some(dir), GrantSource::HostConfiguration, None);
    let executable = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable,
    };

    let started = run_lifecycle(LifecycleCommand::Start, options.clone(), executable).unwrap();
    assert_eq!(started.status, LifecycleStatus::Started);
    assert_eq!(started.app_server_name.as_deref(), Some("ash-app-server"));
    assert!(
        started
            .schema_hash
            .as_deref()
            .is_some_and(|hash| hash.starts_with("sha256:"))
    );
    assert!(started.pid.is_some());
    assert_ne!(started.pid, Some(std::process::id()));
    let record_path = daemon_endpoint_path(&profile)
        .unwrap()
        .with_extension("pid.json");
    let record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(record_path).unwrap()).unwrap();
    assert_eq!(record["pid"].as_u64(), started.pid.map(u64::from));
    assert!(
        record["processStartIdentity"]
            .as_str()
            .is_some_and(|identity| !identity.is_empty())
    );
    assert!(started.instance_id.is_some());

    let already = run_lifecycle(LifecycleCommand::Start, options.clone(), executable).unwrap();
    assert_eq!(already.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(already.pid, started.pid);
    assert_eq!(already.instance_id, started.instance_id);

    let running = run_lifecycle(LifecycleCommand::Version, options.clone(), executable).unwrap();
    assert_eq!(running.status, LifecycleStatus::Running);
    assert_eq!(running.pid, started.pid);

    let restarted = run_lifecycle(LifecycleCommand::Restart, options.clone(), executable).unwrap();
    assert_eq!(restarted.status, LifecycleStatus::Restarted);
    assert_ne!(restarted.instance_id, started.instance_id);
    assert_eq!(restarted.app_server_name.as_deref(), Some("ash-app-server"));

    let stopped = run_lifecycle(LifecycleCommand::Stop, options.clone(), executable).unwrap();
    assert_eq!(stopped.status, LifecycleStatus::Stopped);
    assert_eq!(stopped.instance_id, restarted.instance_id);

    let not_running = run_lifecycle(LifecycleCommand::Version, options, executable).unwrap();
    assert_eq!(not_running.status, LifecycleStatus::NotRunning);
    assert!(not_running.pid.is_none());
    drop(cleanup);
}

#[test]
fn start_reuses_a_compatible_daemon_from_another_installation() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(&profile, Some(dir), GrantSource::HostConfiguration, None);
    let packaged = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let executable_name = if cfg!(windows) {
        "ash-app-server.exe"
    } else {
        "ash-app-server"
    };
    let first_executable = root.path().join("first/bin").join(executable_name);
    let second_executable = root.path().join("second/bin").join(executable_name);
    std::fs::create_dir_all(first_executable.parent().unwrap()).unwrap();
    std::fs::create_dir_all(second_executable.parent().unwrap()).unwrap();
    std::fs::copy(packaged, &first_executable).unwrap();
    std::fs::copy(packaged, &second_executable).unwrap();
    OpenOptions::new()
        .append(true)
        .open(&second_executable)
        .unwrap()
        .write_all(&[0])
        .unwrap();
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable: &second_executable,
    };

    let first = run_lifecycle(LifecycleCommand::Start, options.clone(), &first_executable).unwrap();
    let attached =
        run_lifecycle(LifecycleCommand::Start, options.clone(), &second_executable).unwrap();
    let selected = run_lifecycle(
        LifecycleCommand::EnsureSelected,
        options.clone(),
        &second_executable,
    )
    .unwrap();
    let repeated = run_lifecycle(
        LifecycleCommand::EnsureSelected,
        options,
        &second_executable,
    )
    .unwrap();

    assert_eq!(first.status, LifecycleStatus::Started);
    assert_eq!(attached.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(attached.pid, first.pid);
    assert_eq!(attached.instance_id, first.instance_id);
    assert_eq!(selected.status, LifecycleStatus::Restarted);
    assert_ne!(selected.pid, first.pid);
    assert_ne!(selected.instance_id, first.instance_id);
    assert_eq!(repeated.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(repeated.pid, selected.pid);
    drop(cleanup);
}

#[test]
fn selected_package_replaces_a_daemon_when_only_bundled_resources_change() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(&profile, Some(dir), GrantSource::HostConfiguration, None);
    let executable_name = if cfg!(windows) {
        "ash-app-server.exe"
    } else {
        "ash-app-server"
    };
    let first_package = root.path().join("versions/first");
    let second_package = root.path().join("versions/second");
    let first_executable = first_package.join("bin").join(executable_name);
    let second_executable = second_package.join("bin").join(executable_name);
    for (package, executable, resource, digest_digit) in [
        (&first_package, &first_executable, "first", "1"),
        (&second_package, &second_executable, "second", "2"),
    ] {
        std::fs::create_dir_all(executable.parent().unwrap()).unwrap();
        std::fs::copy(env!("CARGO_BIN_EXE_ash-app-server"), executable).unwrap();
        std::fs::write(
            package.join("ash-package.json"),
            serde_json::to_vec(&json!({
                "buildId": format!("sha256:{}", digest_digit.repeat(64)),
                "buildProfile": "dev-small",
                "files": {},
                "javascriptRuntime": { "kind": "hostProvidedNode" }
            }))
            .unwrap(),
        )
        .unwrap();
        std::fs::write(package.join("resource.txt"), resource).unwrap();
    }
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable: &second_executable,
    };

    let first = run_lifecycle(LifecycleCommand::Start, options.clone(), &first_executable).unwrap();
    let selected = run_lifecycle(
        LifecycleCommand::EnsureSelected,
        options.clone(),
        &second_executable,
    )
    .unwrap();
    let repeated = run_lifecycle(
        LifecycleCommand::EnsureSelected,
        options.clone(),
        &second_executable,
    )
    .unwrap();
    let old_client = run_lifecycle(LifecycleCommand::Start, options, &first_executable).unwrap();

    assert_eq!(selected.status, LifecycleStatus::Restarted);
    assert_ne!(selected.pid, first.pid);
    assert_eq!(repeated.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(repeated.pid, selected.pid);
    assert_eq!(old_client.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(old_client.pid, selected.pid);
    drop(cleanup);
}

#[cfg(unix)]
#[test]
fn changed_source_requires_ensure_selected_to_replace_a_running_daemon() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(&profile, Some(dir), GrantSource::HostConfiguration, None);
    let packaged = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let source = root.path().join("source/bin/ash-app-server");
    std::fs::create_dir_all(source.parent().unwrap()).unwrap();
    std::fs::copy(packaged, &source).unwrap();
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable: &source,
    };

    let started = run_lifecycle(LifecycleCommand::Start, options.clone(), &source).unwrap();
    std::fs::remove_file(&source).unwrap();
    std::fs::copy(packaged, &source).unwrap();
    OpenOptions::new()
        .append(true)
        .open(&source)
        .unwrap()
        .write_all(&[0])
        .unwrap();
    let attached = run_lifecycle(LifecycleCommand::Start, options.clone(), &source).unwrap();

    assert_eq!(started.status, LifecycleStatus::Started);
    assert_eq!(attached.status, LifecycleStatus::AlreadyRunning);
    assert_eq!(started.instance_id, attached.instance_id);
    let restarted = run_lifecycle(LifecycleCommand::EnsureSelected, options, &source).unwrap();
    assert_eq!(restarted.status, LifecycleStatus::Restarted);
    assert_ne!(started.instance_id, restarted.instance_id);
    drop(cleanup);
}

#[test]
fn concurrent_starts_publish_one_process_generation() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(&profile, Some(dir), GrantSource::HostConfiguration, None);
    let executable = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable,
    };
    let first_options = options.clone();
    let second_options = options.clone();
    let first = std::thread::spawn(move || {
        run_lifecycle(LifecycleCommand::Start, first_options, executable).unwrap()
    });
    let second = std::thread::spawn(move || {
        run_lifecycle(LifecycleCommand::Start, second_options, executable).unwrap()
    });
    let first = first.join().unwrap();
    let second = second.join().unwrap();

    assert_eq!(first.pid, second.pid);
    assert_eq!(first.instance_id, second.instance_id);
    assert_eq!(
        [first.status, second.status]
            .into_iter()
            .filter(|status| *status == LifecycleStatus::Started)
            .count(),
        1
    );
    assert_eq!(
        [first.status, second.status]
            .into_iter()
            .filter(|status| *status == LifecycleStatus::AlreadyRunning)
            .count(),
        1
    );
    drop(cleanup);
}

#[test]
fn stop_closes_active_connections_after_its_bounded_grace_window() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(
        &profile,
        Some(dir.clone()),
        GrantSource::HostConfiguration,
        None,
    );
    let executable = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable,
    };
    run_lifecycle(LifecycleCommand::Start, options.clone(), executable).unwrap();
    let mut stream = IpcStream::connect(daemon_endpoint_path(&profile).unwrap()).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(8)))
        .unwrap();
    writeln!(
        stream,
        "{}",
        json!({
            "version": 1,
            "dirRoot": dir,
            "dirGrantSource": "hostConfiguration",
            "productServices": null,
        })
    )
    .unwrap();
    writeln!(
        stream,
        "{}",
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "clientInfo": {"name": "active-stop-test", "version": "1"},
                "capabilities": {},
            },
        })
    )
    .unwrap();
    stream.flush().unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut initialize = String::new();
    reader.read_line(&mut initialize).unwrap();
    assert!(initialize.contains("\"result\""));

    // Request stop directly so the lifecycle lock stays available during the grace period.
    let mut control = IpcStream::connect(daemon_endpoint_path(&profile).unwrap()).unwrap();
    control
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    writeln!(
        control,
        "{}",
        json!({"version": 1, "kind": "control", "command": "stop"})
    )
    .unwrap();
    control.flush().unwrap();
    let mut acknowledged = String::new();
    BufReader::new(control)
        .read_line(&mut acknowledged)
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&acknowledged).unwrap()["state"],
        "stopping"
    );
    for command in [LifecycleCommand::Start, LifecycleCommand::Version] {
        assert_eq!(
            run_lifecycle(command, options.clone(), executable),
            Err(ash_app_server_daemon::LifecycleError::ServerShuttingDown)
        );
    }
    let stopped = run_lifecycle(LifecycleCommand::Stop, options.clone(), executable).unwrap();
    assert_eq!(stopped.status, LifecycleStatus::Stopped);
    // Notifications already queued before stop may still be readable from the socket buffer.
    let mut closed = false;
    for _ in 0..32 {
        let mut after_stop = String::new();
        match reader.read_line(&mut after_stop) {
            Ok(0) => {
                closed = true;
                break;
            }
            Ok(_) => continue,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::ConnectionReset
                        | std::io::ErrorKind::ConnectionAborted
                        | std::io::ErrorKind::BrokenPipe
                ) =>
            {
                closed = true;
                break;
            }
            result => panic!("active connection remained readable after stop: {result:?}"),
        }
    }
    assert!(closed, "active connection stayed open after stop");
    drop(stream);
    drop(cleanup);
}

#[test]
fn failed_initialize_cleans_the_published_backend_before_retry() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let services = root.path().join("services.json");
    std::fs::write(&services, r#"{"schemaVersion":1}"#).unwrap();
    let options = ConnectionOptions::new(
        &profile,
        None,
        GrantSource::HostConfiguration,
        Some(services.clone()),
    );
    let executable = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let error = run_lifecycle(LifecycleCommand::Start, options.clone(), executable).unwrap_err();
    assert!(
        error
            .to_string()
            .contains("product services configuration is invalid"),
        "{error}"
    );
    let endpoint = daemon_endpoint_path(&profile).unwrap();
    assert!(!endpoint.with_extension("pid.json").exists());
    assert!(!endpoint.exists());

    std::fs::write(&services, r#"{"schemaVersion":3}"#).unwrap();
    let cleanup = StopOnDrop {
        options: options.clone(),
        executable,
    };
    let started = run_lifecycle(LifecycleCommand::Start, options, executable).unwrap();
    assert_eq!(started.status, LifecycleStatus::Started);
    drop(cleanup);
}

#[test]
fn web_launch_reuses_the_managed_process_and_releases_its_listener() {
    exercise_web_lease(false);
}

#[test]
fn web_attach_only_borrows_the_current_desktop_generation() {
    exercise_web_lease(true);
}

fn exercise_web_lease(attach_only: bool) {
    use std::io::Read;
    use std::process::Command;
    use std::process::Stdio;
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("p");
    let dir = root.path().join("d");
    std::fs::create_dir(&profile).unwrap();
    std::fs::create_dir(&dir).unwrap();
    let options = ConnectionOptions::new(
        &profile,
        Some(dir.clone()),
        GrantSource::HostConfiguration,
        None,
    );
    let executable = Path::new(env!("CARGO_BIN_EXE_ash-app-server"));
    let _cleanup = StopOnDrop {
        options: options.clone(),
        executable,
    };
    struct Launcher(std::process::Child);
    impl Drop for Launcher {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let mut command = Command::new(executable);
    command.arg("--web");
    if attach_only {
        command.arg("--attach");
    }
    command
        .args(["--port", "0"])
        .env("ASH_HOME", &profile)
        .env("ASH_WORKSPACE_ROOT", &dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let wait_for_exit = |launch: &mut Launcher| {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = launch.0.try_wait().unwrap() {
                return status;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "Web launcher did not exit"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    if attach_only {
        // With stdin still open, a missing desktop must fail instead of booting a daemon.
        let mut absent = Launcher(command.spawn().unwrap());
        assert!(!wait_for_exit(&mut absent).success());
    }
    let started = run_lifecycle(LifecycleCommand::Start, options.clone(), executable).unwrap();
    let mut launch = Launcher(command.spawn().unwrap());
    let stdout = launch.0.stdout.take().unwrap();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = BufReader::new(stdout).read_line(&mut line).map(|_| line);
        let _ = sender.send(result);
    });
    let line = receiver
        .recv_timeout(Duration::from_secs(20))
        .unwrap()
        .unwrap();
    let info: ash_app_server_protocol::WebListenInfo = serde_json::from_str(&line).unwrap();
    assert_eq!(Some(info.pid), started.pid);
    let authority = info
        .endpoint
        .trim_start_matches("http://")
        .trim_end_matches('/');
    let mut http = std::net::TcpStream::connect(authority).unwrap();
    http.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    write!(http, "POST /ash/session HTTP/1.1\r\nHost: {authority}\r\nOrigin: http://{authority}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}", info.ticket.len(), info.ticket).unwrap();
    let mut response = String::new();
    http.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    let session: ash_app_server_protocol::WebSessionInfo =
        serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    assert!(session.workspace_id.starts_with("sha256:"));

    // Exercise repeated real replacements with the original launch and browser token.
    let mut latest_pid = started.pid;
    for _ in 0..3 {
        latest_pid = run_lifecycle(LifecycleCommand::Restart, options.clone(), executable)
            .unwrap()
            .pid;
        if attach_only {
            // Restart must retire the old phone invite even with stdin open.
            break;
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            assert!(
                launch.0.try_wait().unwrap().is_none(),
                "Web launch exited during restart"
            );
            if let Ok(mut http) = std::net::TcpStream::connect(authority) {
                http.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                if write!(http, "POST /ash/session HTTP/1.1\r\nHost: {authority}\r\nOrigin: http://{authority}\r\nAuthorization: Bearer {}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", session.token).is_ok() {
                    let mut response = String::new();
                    if http.read_to_string(&mut response).is_ok() && response.starts_with("HTTP/1.1 200") {
                        break;
                    }
                }
            }
            assert!(
                std::time::Instant::now() < deadline,
                "Web listener did not restore browser authorization"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    if !attach_only {
        drop(launch.0.stdin.take());
    }
    assert!(wait_for_exit(&mut launch).success());
    assert!(std::net::TcpStream::connect(authority).is_err());
    let still_running = run_lifecycle(LifecycleCommand::Version, options, executable).unwrap();
    assert_eq!(still_running.pid, latest_pid);
}
