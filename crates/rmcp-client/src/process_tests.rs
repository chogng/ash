use crate::RmcpClient;
use crate::RmcpClientError;
use crate::RmcpClientOptions;
use crate::RmcpTimeouts;
use crate::StdioServerCommand;
use std::io::BufRead;
use std::io::Read;
use std::io::Write;
use std::net::TcpListener;
use std::net::TcpStream;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

const FIXTURE: &str = "process_tests::stdio_fixture";
const MODE: &str = "ASH_MCP_PROCESS_TEST_MODE";
const ROOT: &str = "ASH_MCP_PROCESS_TEST_ROOT";

#[test]
fn stdio_fixture() {
    let Ok(mode) = std::env::var(MODE) else {
        return;
    };
    let root = std::path::PathBuf::from(std::env::var_os(ROOT).unwrap());
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let marker = if mode == "leaf" { "leaf" } else { "parent" };
    std::fs::write(
        root.join(marker),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    if mode == "leaf" {
        std::thread::sleep(Duration::from_secs(15));
        return;
    }
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", FIXTURE, "--nocapture"])
        .env(MODE, "leaf")
        .spawn()
        .unwrap();
    if mode == "stall" {
        // Keep inherited pipes open, like npm exec launching a server that never initializes.
        child.wait().unwrap();
        return;
    }
    for line in std::io::stdin().lock().lines() {
        let request: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        if request["method"] == "initialize" {
            let response = serde_json::json!({
                "jsonrpc": "2.0", "id": request["id"],
                "result": {"protocolVersion": request["params"]["protocolVersion"],
                    "capabilities": {}, "serverInfo": {"name": "process-fixture", "version": "0"}}
            });
            // The test harness also writes text; keep the wire response on its own line.
            writeln!(std::io::stdout(), "\n{response}").unwrap();
        }
    }
    // Exit on stdin EOF while the descendant still holds the inherited output pipes.
}

async fn probes(root: &Path) -> Vec<TcpStream> {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !root.join("parent").exists() || !root.join("leaf").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    ["parent", "leaf"]
        .into_iter()
        .map(|name| {
            let address = std::fs::read_to_string(root.join(name)).unwrap();
            let stream = TcpStream::connect(address).unwrap();
            stream.set_nonblocking(true).unwrap();
            stream
        })
        .collect()
}

async fn assert_stopped(mut probes: Vec<TcpStream>) {
    tokio::time::timeout(Duration::from_secs(5), async {
        for stream in &mut probes {
            loop {
                match stream.read(&mut [0]) {
                    Ok(0) => break,
                    Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => break,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    result => panic!("unexpected liveness probe: {result:?}"),
                }
            }
        }
    })
    .await
    .expect("MCP launcher or descendant survived cleanup");
}

fn command(root: &Path, mode: &str) -> StdioServerCommand {
    StdioServerCommand::new(std::env::current_exe().unwrap())
        .with_args(["--exact", FIXTURE, "--nocapture"])
        .with_env(MODE, mode)
        .with_env(ROOT, root)
}

fn options() -> RmcpClientOptions {
    RmcpClientOptions::new("process-test", "0").with_timeouts(RmcpTimeouts {
        initialize: Duration::from_secs(2),
        request: Duration::from_secs(2),
        shutdown: Duration::from_secs(5),
    })
}

#[tokio::test]
async fn initialize_timeout_terminates_launcher_and_descendant() {
    let root = tempfile::tempdir().unwrap();
    let task = tokio::spawn(RmcpClient::connect_stdio(
        command(root.path(), "stall"),
        options(),
    ));
    let probes = probes(root.path()).await;
    assert!(matches!(
        task.await.unwrap(),
        Err(RmcpClientError::InitializeTimeout(_))
    ));
    assert_stopped(probes).await;
}

#[tokio::test]
async fn cancelled_initialize_terminates_launcher_and_descendant() {
    let root = tempfile::tempdir().unwrap();
    let task = tokio::spawn(RmcpClient::connect_stdio(
        command(root.path(), "stall"),
        options(),
    ));
    let probes = probes(root.path()).await;
    task.abort();
    assert!(task.await.err().unwrap().is_cancelled());
    assert_stopped(probes).await;
}

#[tokio::test]
async fn repeated_shutdown_and_drop_terminate_launcher_and_descendant() {
    for shutdown in [true, false, true, false] {
        let root = tempfile::tempdir().unwrap();
        let client = RmcpClient::connect_stdio(command(root.path(), "serve"), options())
            .await
            .unwrap();
        let probes = probes(root.path()).await;
        if shutdown {
            client.shutdown().await.unwrap();
        } else {
            drop(client);
        }
        assert_stopped(probes).await;
    }
}

#[tokio::test]
async fn revoked_authority_stops_an_idle_launcher_and_its_descendant() {
    use std::sync::Arc;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    let root = tempfile::tempdir().unwrap();
    let live = Arc::new(AtomicBool::new(true));
    let check = Arc::clone(&live);
    let command =
        command(root.path(), "serve").with_authority(move || check.load(Ordering::Acquire));
    let client = RmcpClient::connect_stdio(command, options()).await.unwrap();
    let probes = probes(root.path()).await;
    live.store(false, Ordering::Release);
    assert_stopped(probes).await;
    drop(client);
}

#[tokio::test]
async fn expired_authority_and_failed_placement_never_launch_locally() {
    struct Unavailable;

    impl crate::StdioServerLauncher for Unavailable {
        fn launch(
            &self,
            _: StdioServerCommand,
        ) -> futures::future::BoxFuture<'static, std::io::Result<crate::StdioTransport>> {
            Box::pin(async {
                Err(std::io::Error::new(
                    std::io::ErrorKind::Unsupported,
                    "No sandbox",
                ))
            })
        }
    }
    let root = tempfile::tempdir().unwrap();
    let direct = command(root.path(), "serve");
    for command in [
        direct.clone().with_authority(|| false),
        direct.with_launcher(std::sync::Arc::new(Unavailable)),
    ] {
        assert!(RmcpClient::connect_stdio(command, options()).await.is_err());
        assert!(!root.path().join("parent").exists());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn sandbox_metadata_is_negotiated_per_session_and_never_taken_from_the_caller() {
    struct Isolated;

    impl crate::StdioServerLauncher for Isolated {
        fn launch(
            &self,
            command: StdioServerCommand,
        ) -> futures::future::BoxFuture<'static, std::io::Result<crate::StdioTransport>> {
            Box::pin(async move {
                let transport =
                    crate::StdioServerLauncher::launch(&crate::LocalStdioServerLauncher, command)
                        .await?;
                Ok(transport
                    .with_sandbox_state(Some(serde_json::json!({"version":1})))
                    .with_sandbox_launcher(Some(serde_json::json!({"executable":"fixture"}))))
            })
        }
    }

    for (isolated, opted_in) in [(true, true), (true, false), (false, true)] {
        let root = tempfile::tempdir().unwrap();
        let script = r#"
            IFS= read -r init
            printf '%s\n' "$REPLY"
            IFS= read -r initialized
            IFS= read -r call
            printf '%s\n' "$call" > "request"
            printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"content":[]}}'
            while IFS= read -r line; do :; done
        "#;
        let key = "io.github.chogng.ash/sandbox-state";
        let launcher = "io.github.chogng.ash/sandbox-launcher";
        let caps = if opted_in {
            serde_json::json!({"experimental":{(key):{}}})
        } else {
            serde_json::json!({})
        };
        let reply = serde_json::json!({"jsonrpc":"2.0","id":0,"result":{"protocolVersion":"2025-03-26","capabilities":caps,"serverInfo":{"name":"fixture","version":"1"}}});
        let mut command = StdioServerCommand::new("/bin/sh")
            .with_args(["-c", script])
            .with_current_dir(root.path())
            .with_env("REPLY", reply.to_string());
        if isolated {
            command = command.with_launcher(std::sync::Arc::new(Isolated));
        }
        let client = RmcpClient::connect_stdio(command, options()).await.unwrap();
        let mut request = crate::CallToolRequestParams::new("check");
        let mut meta = crate::JsonObject::new();
        for reserved in [
            key,
            launcher,
            "codex/sandbox-state",
            "codex/sandbox-launcher",
            "codex/sandbox-state-meta",
        ] {
            meta.insert(reserved.to_owned(), "spoof".into());
        }
        meta.insert("ash/document".into(), "keep".into());
        request.meta = Some(meta.into());
        client.call_tool(request).await.unwrap();
        let wire: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.path().join("request")).unwrap()).unwrap();
        let meta = &wire["params"]["_meta"];
        assert_eq!(meta["ash/document"], "keep");
        assert!(meta.get("codex/sandbox-launcher").is_none());
        assert!(meta.get("codex/sandbox-state").is_none());
        assert!(meta.get("codex/sandbox-state-meta").is_none());
        if isolated && opted_in {
            assert_eq!(meta[key], serde_json::json!({"version":1}));
            assert_eq!(meta[launcher]["executable"], "fixture");
        } else {
            assert!(meta.get(launcher).is_none());
            assert!(meta.get(key).is_none());
        }
        client.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn initialization_deadline_includes_executor_startup() {
    struct Pending;
    impl crate::StdioServerLauncher for Pending {
        fn launch(
            &self,
            _: StdioServerCommand,
        ) -> futures::future::BoxFuture<'static, std::io::Result<crate::StdioTransport>> {
            Box::pin(std::future::pending())
        }
    }
    let budget = Duration::from_millis(40);
    let command =
        StdioServerCommand::new("never-executed").with_launcher(std::sync::Arc::new(Pending));
    let options = options().with_timeouts(RmcpTimeouts {
        initialize: budget,
        ..Default::default()
    });
    let result = tokio::time::timeout(
        Duration::from_secs(2),
        RmcpClient::connect_stdio(command, options),
    )
    .await
    .expect("executor startup outlived the initialization deadline");
    assert!(matches!(result, Err(RmcpClientError::InitializeTimeout(actual)) if actual == budget));
}

#[tokio::test]
async fn supervisor_failure_survives_pipe_closure_and_is_not_replayed() {
    use std::sync::Arc;
    use std::sync::OnceLock;

    struct Supervised(Arc<OnceLock<String>>);
    impl crate::StdioServerLauncher for Supervised {
        fn launch(
            &self,
            command: StdioServerCommand,
        ) -> futures::future::BoxFuture<'static, std::io::Result<crate::StdioTransport>> {
            let failure = self.0.clone();
            Box::pin(async move {
                let transport =
                    crate::StdioServerLauncher::launch(&crate::LocalStdioServerLauncher, command)
                        .await?;
                Ok(transport.with_process_failure(failure))
            })
        }
    }
    let root = tempfile::tempdir().unwrap();
    let failure = Arc::<OnceLock<String>>::default();
    let command =
        command(root.path(), "serve").with_launcher(Arc::new(Supervised(failure.clone())));
    let client = RmcpClient::connect_stdio(command, options()).await.unwrap();
    let connections = probes(root.path()).await;
    let pending = client.list_tools();
    let stop = async {
        tokio::time::sleep(Duration::from_millis(20)).await;
        failure
            .set("Incomplete. Do not retry automatically.".into())
            .unwrap();
    };
    let (result, _) = tokio::join!(pending, stop);
    assert!(
        matches!(result, Err(RmcpClientError::ProcessStopped(reason)) if reason.contains("Do not retry"))
    );
    assert_stopped(connections).await;
    assert!(matches!(
        client.list_tools().await,
        Err(RmcpClientError::ProcessStopped(_))
    ));
}
