//! Adapts blocking executor pipes to RMCP without occupying the async worker pool.
use ash_async_utils::CancellationSource;
use ash_rmcp_client::StdioServerCommand;
use ash_rmcp_client::StdioServerLauncher;
use ash_rmcp_client::StdioTransport;
use ash_sandboxing::ProcessHandle;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::OnceLock;
use std::sync::mpsc;
use std::time::Duration;
use tokio::io::DuplexStream;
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
    #[cfg(windows)]
    pub(crate) desktop: Option<(Arc<crate::desktop::Broker>, StdioServerCommand)>,
    pub(crate) resources: Box<dyn Send>,
    pub(crate) sandbox_state: Option<serde_json::Value>,
    pub(crate) sandbox_launcher: Option<serde_json::Value>,
}

enum Event {
    Stop,
    StdoutClosed(SyncIoBridge<DuplexStream>),
}

struct Guard {
    events: mpsc::Sender<Event>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Guard {
    fn supervise(mut child: ProcessHandle, failure: Arc<OnceLock<String>>) -> io::Result<Self> {
        let (events, rx) = mpsc::channel();
        let worker = std::thread::Builder::new()
            .name("mcp-supervisor".into())
            .spawn(move || {
                loop {
                    // Windows may close stdout just before signaling process exit.
                    // Keep the writer alive until the exit reason is available to RMCP.
                    let _output = match rx.recv_timeout(Duration::from_secs(1)) {
                        Ok(Event::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Ok(Event::StdoutClosed(output)) => {
                            if rx.recv_timeout(Duration::from_millis(50)).is_ok() {
                                break;
                            }
                            Some(output)
                        }
                    };
                    match child.try_wait() {
                        Ok(None) => continue,
                        Ok(Some(status)) => {
                            if let Some(code) = status.code().filter(|code| *code != 0) {
                                let _ = failure.set(exit_reason(code));
                            }
                            break;
                        }
                        Err(error) => {
                            log::warn!("MCP service stopped: {error}");
                            break;
                        }
                    }
                }
            })?;
        Ok(Self {
            events,
            worker: Some(worker),
        })
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = self.events.send(Event::Stop);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn exit_reason(code: i32) -> String {
    #[cfg(windows)]
    if code as u32 == 0xc0000142 {
        return "Windows DLL initialization failed (0xc0000142)".into();
    }
    format!("server exited with code {code}")
}

fn forward(
    mut input: impl io::Read + Send + 'static,
    mut stdin: Box<dyn io::Write + Send>,
    mut stderr: Box<dyn io::Read + Send>,
) -> io::Result<()> {
    std::thread::Builder::new()
        .name("mcp-stdin".into())
        .spawn(move || {
            let _ = io::copy(&mut input, &mut stdin);
        })?;
    std::thread::Builder::new()
        .name("mcp-stderr".into())
        .spawn(move || {
            let _ = io::copy(&mut stderr, &mut io::sink());
        })?;
    Ok(())
}

impl Execution {
    fn into_transport(mut self) -> io::Result<StdioTransport> {
        let missing = || io::Error::other("MCP executor did not supply stdio");
        let stdin = self.child.take_stdin().ok_or_else(missing)?;
        let mut stdout = self.child.take_stdout().ok_or_else(missing)?;
        let stderr = self.child.take_stderr().ok_or_else(missing)?;
        let failure = self.child.protection_failure().unwrap_or_default();
        let guard = Guard::supervise(self.child, failure.clone())?;
        let events = guard.events.clone();
        // Never block the MCP worker or a Tokio blocking pool for a session's
        // lifetime. Each direction needs independent EOF on drop. Dropping
        // one half of a split simplex stream leaves the other half waiting.
        let (read, output) = tokio::io::duplex(64 * 1024);
        let (input, write) = tokio::io::duplex(64 * 1024);
        let input = SyncIoBridge::new(input);
        let mut output = SyncIoBridge::new(output);
        #[cfg(windows)]
        let desktop = if let Some((broker, authority)) = self.desktop {
            Some(broker.attach(authority, input, stdin, stderr)?)
        } else {
            forward(input, stdin, stderr)?;
            None
        };
        #[cfg(not(windows))]
        forward(input, stdin, stderr)?;
        #[cfg(windows)]
        let monitor = desktop.as_ref().map(crate::desktop::Workers::monitor);
        std::thread::Builder::new()
            .name("mcp-stdout".into())
            .spawn(move || {
                #[cfg(windows)]
                if let Some(monitor) = monitor {
                    monitor(&mut stdout, &mut output);
                } else {
                    let _ = io::copy(&mut stdout, &mut output);
                }
                #[cfg(not(windows))]
                let _ = io::copy(&mut stdout, &mut output);
                let _ = events.send(Event::StdoutClosed(output));
            })?;
        #[cfg(windows)]
        let resources = (self.resources, desktop);
        #[cfg(not(windows))]
        let resources = self.resources;
        let state = self.sandbox_state.take();
        Ok(
            StdioTransport::from_executor(read, write, (guard, resources))
                .with_process_failure(failure)
                .with_sandbox_state(state)
                .with_sandbox_launcher(self.sandbox_launcher),
        )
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

#[cfg(test)]
#[path = "stdio_executor_tests.rs"]
mod tests;
