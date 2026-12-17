//! Adapts blocking executor pipes to RMCP without occupying the async worker pool.
use ash_async_utils::CancellationSource;
use ash_rmcp_client::StdioServerCommand;
use ash_rmcp_client::StdioServerLauncher;
use ash_rmcp_client::StdioTransport;
use ash_sandboxing::ProcessHandle;
use std::future::Future;
use std::io;
use std::pin::Pin;
use tokio_util::io::SyncIoBridge;

/// Starts a process under the selected policy and transfers ownership of its resources.
pub(crate) trait StdioExecutor: Clone + Send + Sync + 'static {
    fn start(
        &self,
        command: &StdioServerCommand,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> io::Result<Execution>;
}

pub(crate) struct ExecutorStdioServerLauncher<E>(pub(crate) E);

/// The process must terminate before the proxy and private storage are dropped.
pub(crate) struct Execution {
    pub(crate) child: ProcessHandle,
    pub(crate) resources: Box<dyn Send>,
    pub(crate) sandbox_state: Option<serde_json::Value>,
    pub(crate) sandbox_launcher: Option<serde_json::Value>,
}

struct Guard {
    stop: std::sync::mpsc::Sender<()>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Guard {
    fn supervise(mut child: ProcessHandle) -> io::Result<Self> {
        let (stop, rx) = std::sync::mpsc::channel();
        let worker = std::thread::Builder::new()
            .name("mcp-supervisor".into())
            .spawn(move || {
                while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                    rx.recv_timeout(std::time::Duration::from_secs(1))
                {
                    match child.try_wait() {
                        Ok(None) => continue,
                        Ok(Some(_)) => break,
                        Err(error) => {
                            log::warn!("MCP service stopped: {error}");
                            break;
                        }
                    }
                }
            })?;
        Ok(Self {
            stop,
            worker: Some(worker),
        })
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Execution {
    fn into_transport(mut self) -> io::Result<StdioTransport> {
        let missing = || io::Error::other("MCP executor did not supply stdio");
        let mut stdin = self.child.take_stdin().ok_or_else(missing)?;
        let mut stdout = self.child.take_stdout().ok_or_else(missing)?;
        let mut stderr = self.child.take_stderr().ok_or_else(missing)?;
        // Never block the MCP worker or a Tokio blocking pool for a session's
        // lifetime. The bounded pipe applies backpressure in both directions.
        let (read, output) = tokio::io::simplex(64 * 1024);
        let (input, write) = tokio::io::simplex(64 * 1024);
        let mut input = SyncIoBridge::new(input);
        let mut output = SyncIoBridge::new(output);
        std::thread::Builder::new()
            .name("mcp-stdin".into())
            .spawn(move || {
                let _ = io::copy(&mut input, &mut stdin);
            })?;
        std::thread::Builder::new()
            .name("mcp-stdout".into())
            .spawn(move || {
                let _ = io::copy(&mut stdout, &mut output);
            })?;
        std::thread::Builder::new()
            .name("mcp-stderr".into())
            .spawn(move || {
                let _ = io::copy(&mut stderr, &mut io::sink());
            })?;
        let failure = self.child.protection_failure().unwrap_or_default();
        let state = self.sandbox_state.take();
        Ok(StdioTransport::from_executor(
            read,
            write,
            (Guard::supervise(self.child)?, self.resources),
        )
        .with_process_failure(failure)
        .with_sandbox_state(state)
        .with_sandbox_launcher(self.sandbox_launcher))
    }
}

impl<E: StdioExecutor> StdioServerLauncher for ExecutorStdioServerLauncher<E> {
    fn launch(
        &self,
        command: StdioServerCommand,
    ) -> Pin<Box<dyn Future<Output = io::Result<StdioTransport>> + Send>> {
        let executor = self.0.clone();
        Box::pin(async move {
            let cancel = CancellationSource::new();
            let guard = cancel.cancel_on_drop();
            let token = cancel.token();
            let execution = tokio::task::spawn_blocking(move || executor.start(&command, &token))
                .await
                .map_err(io::Error::other)??;
            guard.disarm();
            execution.into_transport()
        })
    }
}
