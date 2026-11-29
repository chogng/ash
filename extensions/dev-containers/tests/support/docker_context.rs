use super::*;
use std::fs;
use std::io::Read;
use std::io::Write;
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::thread;
use std::time::Duration;
use std::time::Instant;

#[test]
fn shared_observers_follow_docker_context_and_endpoint_changes() {
    let fixture = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(fixture.path()).unwrap();
    let local = root.join("a.sock");
    let replacement = root.join("c.sock");
    let first = Socket::start(&local);
    let third = Socket::start(&replacement);
    let config = root.join("config.json");
    let local_context = root.join("a");
    let other_context = root.join("b");
    let remote = "tcp://daemon.example.invalid:2376";
    fs::create_dir_all(&local_context).unwrap();
    fs::create_dir_all(&other_context).unwrap();
    write_context(&local_context, &format!("unix://{}", local.display()));
    write_context(&other_context, remote);
    select_context(&config, "a");

    let cli = tool(&root, "devcontainer", "#!/bin/sh\necho test\n");
    let docker = tool(
        &root,
        "docker",
        r#"#!/bin/sh
root="$DOCKER_CONFIG"
context=$(/usr/bin/sed -n 's/.*"currentContext":"\([^"]*\)".*/\1/p' "$root/config.json")
metadata="$root/$context/meta.json"
if [ "$1" = context ]; then
    printf 'inspect %s\n' "$context" >> "$root/commands"
    exec /bin/cat "$metadata"
fi
endpoint=$(/usr/bin/sed -n 's/.*"Host":"\([^"]*\)".*/\1/p' "$metadata")
printf 'info %s\n' "$endpoint" >> "$root/commands"
case "$endpoint" in
    unix://*) [ -S "${endpoint#unix://}" ] ;;
    *)
        # Let the test observe invalidation before the new daemon check finishes.
        exec /bin/sleep 60 ;;
esac
"#,
    );
    let policy = Arc::new(EditorExtensionPolicy::open(root.join("policy.json")).unwrap());
    let runtime = host::SessionRuntimeProvider::open(
        &root,
        policy,
        Some(host::SessionRuntimeInstallation {
            executable: env!("CARGO_BIN_EXE_ash-dev-container-provider").into(),
            environment: BTreeMap::from([
                ("DOCKER_CONFIG".into(), root.clone().into_os_string()),
                ("ASH_DOCKER_PATH".into(), docker.into_os_string()),
                ("ASH_DEVCONTAINER_CLI".into(), cli.into_os_string()),
            ]),
        }),
        readiness,
    )
    .unwrap();
    let observe = |available| {
        let source = CancellationSource::new();
        let (send, receive) = std::sync::mpsc::channel();
        thread::scope(|scope| {
            scope.spawn(|| {
                let result = runtime.invoke(
                    "ash.dev-containers",
                    SessionRuntimeRequest::ObserveEngineAvailability { available },
                    &source.token(),
                );
                send.send(result).unwrap();
            });
            let result = receive.recv_timeout(Duration::from_secs(5));
            if result.is_err() {
                source.cancel();
            }
            let result = result
                .expect("Docker observer did not receive the new state")
                .unwrap();
            match result {
                SessionRuntimeResult::Availability { available } => available,
                other => panic!("unexpected observation: {other:?}"),
            }
        })
    };
    let commands = || fs::read_to_string(root.join("commands")).unwrap();

    assert!(observe(None));
    assert!(observe(None));
    select_context(&config, "b");
    assert!(!observe(Some(true)));
    assert!(!observe(None));
    wait_for(|| commands().contains(&format!("info {remote}")));

    drop(first);
    let endpoint_change = Instant::now();
    write_context(&other_context, &format!("unix://{}", replacement.display()));
    assert!(observe(Some(false)));
    assert!(
        endpoint_change.elapsed() < Duration::from_millis(2500),
        "endpoint switch waited for the old Docker probe to time out"
    );
    let old_probe = format!("info unix://{}", local.display());
    assert_eq!(
        commands().lines().filter(|line| *line == old_probe).count(),
        1
    );

    // Switching between names for the same endpoint preserves the snapshot.
    write_context(&local_context, &format!("unix://{}", replacement.display()));
    select_context(&config, "a");
    wait_for(|| {
        commands()
            .lines()
            .filter(|line| *line == "inspect a")
            .count()
            == 2
    });
    assert!(observe(None));
    drop(third);
    assert!(!observe(Some(true)));
    let replacement_probe = format!("info unix://{}", replacement.display());
    assert_eq!(
        commands()
            .lines()
            .filter(|line| *line == replacement_probe)
            .count(),
        2
    );
}

fn select_context(config: &Path, name: &str) {
    replace(config, &serde_json::json!({ "currentContext": name }));
}

fn write_context(directory: &Path, endpoint: &str) {
    replace(
        &directory.join("meta.json"),
        &serde_json::json!({
            "Endpoints": { "docker": { "Host": endpoint } },
            "Storage": { "MetadataPath": directory },
        }),
    );
}

fn replace(path: &Path, contents: &serde_json::Value) {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents.to_string()).unwrap();
    fs::rename(temporary, path).unwrap();
}

fn wait_for(condition: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "Docker command did not start");
        thread::sleep(Duration::from_millis(20));
    }
}

struct Socket {
    path: std::path::PathBuf,
    stop: std::sync::mpsc::Sender<()>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Socket {
    fn start(path: &Path) -> Self {
        let listener = UnixListener::bind(path).unwrap();
        listener.set_nonblocking(true).unwrap();
        let (stop, receiver) = std::sync::mpsc::channel();
        let worker = thread::spawn(move || {
            loop {
                if let Ok((mut stream, _)) = listener.accept() {
                    stream
                        .set_read_timeout(Some(Duration::from_secs(1)))
                        .unwrap();
                    let _ = stream.read(&mut [0; 256]);
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
                }
                if receiver.recv_timeout(Duration::from_millis(10)).is_ok() {
                    break;
                }
            }
        });
        Self {
            path: path.into(),
            stop,
            worker: Some(worker),
        }
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        self.stop.send(()).unwrap();
        self.worker.take().unwrap().join().unwrap();
        fs::remove_file(&self.path).unwrap();
    }
}
