#![cfg(any(unix, windows))]

use std::fs;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Write;
use std::process::Child;
use std::process::Command;
use std::time::Duration;
use std::time::Instant;

use ash_app_server_daemon::daemon_endpoint_path;
use ash_remote::{RemoteDirPath, RemoteProfile, RemoteRuntime, SshHost, SshTarget};
use ash_remote_profile_store::RemoteConnectionProfileStore;
use ash_uds::IpcStream;
use serde_json::Value;
use serde_json::json;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
#[cfg(unix)]
fn workbench_ssh_connections_are_owned_by_one_local_daemon() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    fs::create_dir(&profile).unwrap();
    let dir = root.path().join("remote-files");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("file.txt"), "remote content").unwrap();
    let ssh = root.path().join("ssh");
    let runtime = root.path().join("runtime");
    let log = root.path().join("ssh-arguments");
    fs::write(&ssh, format!("#!/bin/sh\nprintf '%s\\n' \"$@\" >> '{}'\nfor argument in \"$@\"; do command=$argument; done\nexec /bin/sh -c \"$command\"\n", log.display())).unwrap();
    fs::write(&runtime, format!("#!/bin/sh\n[ \"$ASH_WORKSPACE_ROOT\" = /remote/project ] || exit 66\nexport ASH_WORKSPACE_ROOT='{}'\nexport ASH_HOME='{}'\nexec '{}' --listen stdio://\n", dir.display(), root.path().join("remote-profile").display(), env!("CARGO_BIN_EXE_ash-app-server"))).unwrap();
    for path in [&ssh, &runtime] {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let process = Command::new(env!("CARGO_BIN_EXE_ash-app-server"))
        .arg(ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT)
        .env("ASH_HOME", &profile)
        .env("ASH_SSH_PATH", &ssh)
        .env("ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS", "5000")
        .spawn()
        .unwrap();
    let pid = process.id();
    let _daemon = Daemon(process);
    let endpoint = daemon_endpoint_path(&profile).unwrap();
    let connect = || {
        let mut stream = connect_when_ready(&endpoint);
        stream.set_read_timeout(Some(CONNECT_TIMEOUT)).unwrap();
        writeln!(stream, "{}", json!({"version":2,"dirGrantSource":"hostConfiguration","ssh":{"host":"build","root":"/remote/project","runtime":runtime}})).unwrap();
        writeln!(stream, "{}", json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"remote-workbench-test","version":"1"},"capabilities":{}}})).unwrap();
        stream.flush().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        assert!(read_response(&mut reader, 1)["result"].is_object());
        (stream, reader)
    };
    let (first, _first_reader) = connect();
    let (mut second, mut second_reader) = connect();
    first.shutdown(std::net::Shutdown::Both).unwrap();
    writeln!(
        second,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"fs/readFile","params":{"path":"file.txt"}})
    )
    .unwrap();
    second.flush().unwrap();
    assert_eq!(
        read_response(&mut second_reader, 2)["result"]["content"],
        "remote content"
    );

    let local = ash_app_server_daemon::run_lifecycle(
        ash_app_server_daemon::LifecycleCommand::Version,
        ash_app_server_daemon::ConnectionOptions::new(
            &profile,
            None,
            ash_app_server_daemon::GrantSource::HostConfiguration,
            None,
        ),
        std::path::Path::new(env!("CARGO_BIN_EXE_ash-app-server")),
    )
    .unwrap();
    assert_eq!(local.pid, Some(pid));
    let arguments = fs::read_to_string(log).unwrap();
    assert_eq!(arguments.matches("BatchMode=yes").count(), 2);
    assert_eq!(
        arguments
            .matches("ASH_WORKSPACE_ROOT=/remote/project")
            .count(),
        2
    );
    second.shutdown(std::net::Shutdown::Both).unwrap();
}

#[test]
fn daemon_keeps_a_directory_connection_open_after_initialize() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("p");
    let dir = root.path().join("dir");
    let product_services = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/managed-product-services.json");
    fs::create_dir(&profile).unwrap();
    fs::create_dir(&dir).unwrap();
    let endpoint = daemon_endpoint_path(&profile).unwrap();
    let daemon = Command::new(env!("CARGO_BIN_EXE_ash-app-server"))
        .arg(ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT)
        .env("ASH_HOME", &profile)
        .env("ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS", "5000")
        .spawn()
        .unwrap();
    let _daemon = Daemon(daemon);
    let mut stream = connect_when_ready(&endpoint);
    stream.set_read_timeout(Some(CONNECT_TIMEOUT)).unwrap();
    writeln!(
        stream,
        "{}",
        json!({
            "version": 1,
            "dirRoot": dir,
            "dirGrantSource": "hostConfiguration",
            "productServices": product_services,
        })
    )
    .unwrap();
    writeln!(
        stream,
        r#"{{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{"clientInfo":{{"name":"daemon-test","version":"1"}},"capabilities":{{}}}}}}"#
    )
    .unwrap();
    stream.flush().unwrap();

    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let response = read_response(&mut reader, 1);
    assert_eq!(response["result"]["serverInfo"]["name"], "ash-app-server");
    assert!(response["result"]["schemaHash"].as_str().is_some());
    writeln!(
        stream,
        "{}",
        json!({"jsonrpc":"2.0","id":20,"method":"diagnostics/read","params":{}})
    )
    .unwrap();
    stream.flush().unwrap();
    assert_eq!(
        read_response(&mut reader, 20)["result"]["build"],
        serde_json::to_value(build_identity::current()).unwrap()
    );

    std::thread::sleep(Duration::from_millis(100));
    writeln!(
        stream,
        "{}",
        json!({"jsonrpc":"2.0","id":2,"method":"session/list","params":{}})
    )
    .unwrap();
    stream.flush().unwrap();

    let response = read_response(&mut reader, 2);
    assert!(response["result"].is_object());

    writeln!(
        stream,
        "{}",
        json!({
            "jsonrpc": "2.0", "id": 3, "method": "extensions/search", "params": {"query": ""}
        })
    )
    .unwrap();
    stream.flush().unwrap();
    let response = read_response(&mut reader, 3);
    assert_eq!(response["result"]["packages"], json!([]));
}

#[test]
fn daemon_releases_its_endpoint_after_idle_and_can_initialize_again() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let dir = root.path().join("dir");
    fs::create_dir(&profile).unwrap();
    fs::create_dir(&dir).unwrap();
    let endpoint = daemon_endpoint_path(&profile).unwrap();

    for cycle in 0..2 {
        if cycle == 1 {
            // The first launch has no metadata directory; the second has metadata
            // but no Skill catalog. Neither should become a recursive Skill root.
            fs::create_dir(dir.join(".ash")).unwrap();
            fs::write(dir.join(".ash/unrelated.txt"), "unrelated metadata").unwrap();
        }
        let daemon = Command::new(env!("CARGO_BIN_EXE_ash-app-server"))
            .arg(ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT)
            .env("ASH_HOME", &profile)
            .env("ZCODE_DATA_BASE_DIR", root.path().join("zcode"))
            .env("ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS", "250")
            .spawn()
            .unwrap();
        let mut daemon = Daemon(daemon);
        let mut stream = connect_when_ready(&endpoint);
        stream.set_read_timeout(Some(CONNECT_TIMEOUT)).unwrap();
        writeln!(
            stream,
            "{}",
            json!({
                "version": 1, "dirRoot": dir, "dirGrantSource": "hostConfiguration",
                "productServices": null,
            })
        )
        .unwrap();
        writeln!(stream, "{}", json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"clientInfo": {"name": "idle-restart-test", "version": "1"}, "capabilities": {}},
        })).unwrap();
        stream.flush().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        assert!(read_response(&mut reader, 1)["result"].is_object());
        writeln!(
            stream,
            "{}",
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "skills/list", "params": {"reload": "refresh"},
            })
        )
        .unwrap();
        stream.flush().unwrap();
        assert!(read_response(&mut reader, 2)["result"].is_object());
        drop(reader);
        drop(stream);

        let deadline = Instant::now() + CONNECT_TIMEOUT;
        loop {
            if let Some(status) = daemon.0.try_wait().unwrap() {
                assert!(
                    status.success(),
                    "daemon failed during idle shutdown: {status}"
                );
                break;
            }
            assert!(
                Instant::now() < deadline,
                "daemon stayed alive after idle shutdown"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!endpoint.exists());
        assert!(!endpoint.with_extension("pid.json").exists());
    }
}

#[test]
fn agents_connection_keeps_sessions_in_two_local_directories() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let first = root.path().join("first");
    let second = root.path().join("second");
    fs::create_dir(&profile).unwrap();
    fs::create_dir(&first).unwrap();
    fs::create_dir(&second).unwrap();
    let endpoint = daemon_endpoint_path(&profile).unwrap();
    let daemon = Command::new(env!("CARGO_BIN_EXE_ash-app-server"))
        .arg(ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT)
        .env("ASH_HOME", &profile)
        .env("ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS", "5000")
        .spawn()
        .unwrap();
    let _daemon = Daemon(daemon);
    let mut stream = connect_when_ready(&endpoint);
    stream.set_read_timeout(Some(CONNECT_TIMEOUT)).unwrap();
    writeln!(
        stream,
        "{}",
        json!({"version":1,"role":"agents","dirGrantSource":"hostConfiguration"})
    )
    .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    for (id, method, params) in [
        (
            1,
            "initialize",
            json!({"clientInfo":{"name":"agents-test","version":"1"},"capabilities":{}}),
        ),
        (
            2,
            "session/create",
            json!({"commandId":"agents-first","title":"First","access":"workspace", "executionTarget":{"type":"local","root":first}}),
        ),
        (
            3,
            "session/create",
            json!({"commandId":"agents-second","title":"Second","access":"workspace", "executionTarget":{"type":"local","root":second}}),
        ),
        (4, "session/list", json!({})),
    ] {
        writeln!(
            stream,
            "{}",
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        )
        .unwrap();
        stream.flush().unwrap();
        let response = read_response(&mut reader, id);
        assert!(response.get("error").is_none(), "{response}");
        if id == 4 {
            let sessions = response["result"]["sessions"].as_array().unwrap();
            assert_eq!(sessions.len(), 2, "{response}");
            assert!(sessions.iter().any(|session| {
                session["title"] == "First"
                    && session["executionTarget"]["root"]
                        == dunce::canonicalize(&first)
                            .unwrap()
                            .to_string_lossy()
                            .as_ref()
            }));
            assert!(sessions.iter().any(|session| {
                session["title"] == "Second"
                    && session["executionTarget"]["root"]
                        == dunce::canonicalize(&second)
                            .unwrap()
                            .to_string_lossy()
                            .as_ref()
            }));
        }
    }
}

#[test]
fn agents_connection_routes_ssh_sessions_and_merges_the_catalog() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let remote_home = root.path().join("remote-profile");
    let remote_dir = root.path().join("remote-project");
    fs::create_dir(&profile).unwrap();
    fs::create_dir(&remote_home).unwrap();
    fs::create_dir(&remote_dir).unwrap();
    // The SSH identity belongs to the remote host; the stub stores its data in a
    // local temporary directory, which can have a Windows path.
    let remote_root = if cfg!(windows) {
        "/remote/project".to_owned()
    } else {
        dunce::canonicalize(&remote_dir)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    };
    let remote_profile = RemoteProfile::new(
        SshTarget::new(
            SshHost::parse("test-host").unwrap(),
            RemoteDirPath::parse(&remote_root).unwrap(),
        ),
        RemoteRuntime::new("ash-app-server").unwrap(),
    );
    RemoteConnectionProfileStore::from_profile_root(&profile)
        .activate(&remote_profile)
        .unwrap();
    let ssh_stub = root.path().join(if cfg!(windows) {
        "ssh-stub.exe"
    } else {
        "ssh-stub.sh"
    });
    let executable = env!("CARGO_BIN_EXE_ash-app-server");
    if cfg!(windows) {
        let source = root.path().join("ssh-stub.rs");
        fs::write(&source, include_str!("support/ssh_stub.rs")).unwrap();
        assert!(
            Command::new("rustc")
                .args(["--edition=2024", "-Dwarnings"])
                .arg(&source)
                .arg("-o")
                .arg(&ssh_stub)
                .status()
                .unwrap()
                .success()
        );
    } else {
        fs::write(&ssh_stub, format!("#!/bin/sh\nexport ASH_HOME='{}'\nexport ASH_WORKSPACE_ROOT='{}'\nprintf '%s\\n' '{{\"jsonrpc\":\"2.0\",\"method\":\"queue/changed\",\"params\":{{}}}}'\nexec '{}' --listen stdio://\n", remote_home.display(), remote_dir.display(), executable)).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&ssh_stub, fs::Permissions::from_mode(0o700)).unwrap();
        }
    }
    let endpoint = daemon_endpoint_path(&profile).unwrap();
    let daemon = Command::new(executable)
        .arg(ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT)
        .env("ASH_HOME", &profile)
        .env("ASH_SSH_PATH", &ssh_stub)
        .env("ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS", "5000")
        .env("ASH_TEST_SERVER", executable)
        .env(
            "ASH_TEST_LOCAL_ROOT_JSON",
            serde_json::to_string(&dunce::canonicalize(&remote_dir).unwrap()).unwrap(),
        )
        .env("ASH_TEST_REMOTE_HOME", &remote_home)
        .env("ASH_TEST_REMOTE_DIR", &remote_dir)
        .spawn()
        .unwrap();
    let _daemon = Daemon(daemon);
    let mut stream = connect_when_ready(&endpoint);
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    writeln!(
        stream,
        "{}",
        json!({"version":1,"role":"agents","dirGrantSource":"hostConfiguration"})
    )
    .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut call = |id: u64, method: &str, params: Value| -> Value {
        writeln!(
            stream,
            "{}",
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        )
        .unwrap();
        stream.flush().unwrap();
        read_response(&mut reader, id)
    };
    assert!(
        call(
            1,
            "initialize",
            json!({"clientInfo":{"name":"agents-ssh-test","version":"1"},"capabilities":{}})
        )
        .get("result")
        .is_some()
    );
    let created = call(
        2,
        "session/create",
        json!({"commandId":"remote-task","title":"Remote task","access":"workspace", "executionTarget":{"type":"ssh","host":"test-host","root":remote_root}}),
    );
    assert!(created.get("error").is_none(), "{created}");
    assert_eq!(
        created["result"]["session"]["executionTarget"],
        json!({"type":"ssh","host":"test-host","root":remote_root})
    );
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = call(
        3,
        "session/request",
        json!({"commandId":"remote-thread","sessionId":session_id,"expectedSequence":1,"request":{"type":"createThread","title":"Main"}}),
    );
    assert!(thread.get("error").is_none(), "{thread}");
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let listed = call(4, "session/list", json!({}));
    assert!(listed.get("error").is_none(), "{listed}");
    assert!(
        listed["result"]["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|session| session["sessionId"] == session_id)
    );
    let read = call(5, "session/read", json!({"sessionId":session_id}));
    assert!(read.get("error").is_none(), "{read}");
    assert_eq!(
        read["result"]["session"]["executionTarget"]["host"],
        "test-host"
    );
    // The session may also contain its initial thread.
    assert!(
        read["result"]["session"]["threads"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["threadId"] == thread_id && entry["title"] == "Main"),
        "{read}"
    );
}

fn read_response(reader: &mut impl BufRead, id: u64) -> Value {
    // The socket carries subscription notifications as well as request responses.
    loop {
        let mut line = String::new();
        assert!(
            reader.read_line(&mut line).unwrap() > 0,
            "connection closed before response {id}"
        );
        let response: Value = serde_json::from_str(&line).unwrap();
        if response.get("id").is_some() {
            assert_eq!(response["id"], id, "{response}");
            return response;
        }
        assert!(response["method"].is_string(), "{response}");
    }
}

fn connect_when_ready(endpoint: &std::path::Path) -> IpcStream {
    let deadline = Instant::now() + CONNECT_TIMEOUT;
    loop {
        match IpcStream::connect(endpoint) {
            Ok(stream) => return stream,
            Err(error) if Instant::now() < deadline => {
                let _ = error;
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(error) => panic!("daemon endpoint did not become ready: {error}"),
        }
    }
}
