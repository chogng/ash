use super::*;
use ash_rmcp_client::RmcpClient;
use ash_rmcp_client::RmcpClientError;
use ash_rmcp_client::RmcpClientOptions;
use ash_sandboxing::SandboxProcess;
use ash_sandboxing::SandboxProcessExitStatus;

#[derive(Clone)]
struct ClosedStdout(Option<i32>);

impl SandboxProcess for ClosedStdout {
    fn take_stdin(&mut self) -> Option<Box<dyn io::Write + Send>> {
        Some(Box::new(io::sink()))
    }

    fn take_stdout(&mut self) -> Option<Box<dyn io::Read + Send>> {
        Some(Box::new(io::empty()))
    }

    fn take_stderr(&mut self) -> Option<Box<dyn io::Read + Send>> {
        Some(Box::new(io::empty()))
    }

    fn try_wait(&mut self) -> io::Result<Option<SandboxProcessExitStatus>> {
        Ok(self.0.map(SandboxProcessExitStatus::Code))
    }

    fn close(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl StdioExecutor for ClosedStdout {
    fn start(
        &self,
        _: &StdioServerCommand,
        _: &ash_async_utils::CancellationToken,
    ) -> io::Result<Execution> {
        Ok(Execution {
            child: ProcessHandle::new(self.clone()),
            resources: Box::new(()),
            #[cfg(windows)]
            desktop: None,
            sandbox_state: None,
            sandbox_launcher: None,
        })
    }
}

async fn startup_error(code: Option<i32>) -> RmcpClientError {
    let launcher = ExecutorStdioServerLauncher(ClosedStdout(code));
    let command = StdioServerCommand::new("fixture").with_launcher(Arc::new(launcher));
    tokio::time::timeout(
        Duration::from_secs(2),
        RmcpClient::connect_stdio(command, RmcpClientOptions::new("test", "1")),
    )
    .await
    .expect("stdout EOF did not reach the client")
    .err()
    .expect("a closed pipe cannot complete initialization")
}

#[tokio::test]
async fn startup_exit_reason_reaches_the_client_before_eof() {
    let error = startup_error(Some(17)).await;
    assert!(matches!(error, RmcpClientError::ProcessStopped(reason) if reason.contains("17")));
    #[cfg(windows)]
    {
        let error = startup_error(Some(0xc0000142_u32 as i32)).await;
        assert!(matches!(error, RmcpClientError::ProcessStopped(reason)
            if reason.contains("DLL") && reason.contains("0xc0000142")));
    }
}

#[tokio::test]
async fn closed_stdout_ends_initialization_even_if_the_process_is_still_running() {
    assert!(matches!(
        startup_error(None).await,
        RmcpClientError::Initialize(_)
    ));
}
