//! The caller owns the framed pipes. A separate task drains diagnostics from
//! launch to exit, even while the caller is waiting for the first frame.

use crate::HELPER_ARGUMENT;
use crate::READY;
use crate::framing;
use ash_utils_process::OwnedChild;
use ash_utils_process::background_command;
use futures::FutureExt;
use futures::StreamExt;
use futures::future::BoxFuture;
use futures::future::Shared;
use std::collections::VecDeque;
use std::fmt;
use std::io;
use std::io::ErrorKind;
use std::path::Path;
use std::pin::pin;
use std::process::ExitStatus;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::ChildStderr;
use tokio::process::ChildStdin;
use tokio::process::ChildStdout;
use tokio::sync::oneshot;
use tokio::task::spawn_blocking;
use tokio::time::timeout;
use tokio_util::codec::FramedRead;
use tokio_util::codec::FramedWrite;
use tokio_util::codec::LengthDelimitedCodec;
use tokio_util::sync::CancellationToken;

const LOG_BYTES: usize = 16 * 1024;

type Requests = FramedWrite<ChildStdin, LengthDelimitedCodec>;
type Responses = FramedRead<ChildStdout, LengthDelimitedCodec>;
type Completion = Shared<BoxFuture<'static, Result<Arc<PluginExit>, Arc<io::Error>>>>;

pub struct PluginProcess {
    requests: Requests,
    responses: Responses,
    shutdown: Option<oneshot::Sender<()>>,
    completion: Completion,
}

impl PluginProcess {
    /// The caller sets the startup deadline. Cancellation after a successful
    /// handshake has no effect on the running plugin.
    pub async fn spawn(
        program: &Path,
        stop: &CancellationToken,
    ) -> Result<Self, PluginProcessError> {
        let mut plugin = Self::launch(program, stop)
            .await
            .map_err(PluginProcessError::Launch)?;
        let greeting = tokio::select! {
            biased;
            _ = stop.cancelled() => Err(ErrorKind::Interrupted.into()),
            frame = plugin.responses.next() => match frame {
                Some(Ok(bytes)) if bytes == READY => Ok(()),
                Some(Ok(_)) => Err(io::Error::new(ErrorKind::InvalidData, "unexpected UI plugin greeting")),
                Some(Err(error)) => Err(error),
                None => Err(ErrorKind::UnexpectedEof.into()),
            }
        };
        match greeting {
            Ok(()) => Ok(plugin),
            Err(source) => Err(PluginProcessError::Handshake {
                source,
                close_result: plugin.close().await,
            }),
        }
    }

    async fn launch(program: &Path, stop: &CancellationToken) -> io::Result<Self> {
        if !program.is_absolute() {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "UI plugin requires an absolute executable path",
            ));
        }
        if stop.is_cancelled() {
            return Err(ErrorKind::Interrupted.into());
        }

        let mut command = background_command(program);
        command
            .arg(HELPER_ARGUMENT)
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // The installed host may be outside the app bundle. Keep only the
        // Electron binding needed to locate its shared ICU data.
        #[cfg(target_os = "macos")]
        if let Some(electron) = std::env::var_os("ASH_ELECTRON_RUN_AS_NODE_PATH") {
            command.env("ASH_ELECTRON_RUN_AS_NODE_PATH", electron);
        }
        #[cfg(unix)]
        ash_utils_process::configure_command_descriptor_isolation(&mut command);

        let token = stop.clone();
        let mut child = spawn_blocking(move || {
            if token.is_cancelled() {
                return Err(ErrorKind::Interrupted.into());
            }
            OwnedChild::spawn(command)
        })
        .await
        .map_err(io::Error::other)??;

        let stdin = ChildStdin::from_std(child.take_stdin().ok_or(ErrorKind::BrokenPipe)?)?;
        let stdout = ChildStdout::from_std(child.take_stdout().ok_or(ErrorKind::BrokenPipe)?)?;
        let stderr = ChildStderr::from_std(child.take_stderr().ok_or(ErrorKind::BrokenPipe)?)?;
        let (shutdown, signal) = oneshot::channel();
        let completion = tokio::spawn(supervise(child, stderr, signal))
            .map(|joined| {
                joined
                    .unwrap_or_else(|error| Err(io::Error::other(error)))
                    .map(Arc::new)
                    .map_err(Arc::new)
            })
            .boxed()
            .shared();
        Ok(Self {
            requests: FramedWrite::new(stdin, framing::codec()),
            responses: FramedRead::new(stdout, framing::codec()),
            shutdown: Some(shutdown),
            completion,
        })
    }

    pub fn pipes(&mut self) -> (&mut Requests, &mut Responses) {
        (&mut self.requests, &mut self.responses)
    }

    /// Closing continues if the wait is cancelled. A later wait observes the same exit.
    pub async fn close(&mut self) -> io::Result<Arc<PluginExit>> {
        if let Some(sender) = self.shutdown.take() {
            let _ = sender.send(());
        }
        self.completion
            .clone()
            .await
            .map_err(|error| io::Error::new(error.kind(), error))
    }
}

async fn supervise(
    mut child: OwnedChild,
    stderr: ChildStderr,
    signal: oneshot::Receiver<()>,
) -> io::Result<PluginExit> {
    let mut tail = VecDeque::with_capacity(LOG_BYTES);
    let ((status, group_termination_error), read) = {
        let mut drain = pin!(read_log(stderr, &mut tail));
        let mut finish = pin!(async move {
            // Dropping the process handle also disconnects this channel.
            let _ = signal.await;
            spawn_blocking(move || {
                let error = child.close().err();
                let status = child
                    .try_wait()?
                    .ok_or_else(|| io::Error::other("UI plugin did not exit"))?;
                Ok::<_, io::Error>((status, error))
            })
            .await
            .map_err(io::Error::other)?
        });
        tokio::select! {
            result = &mut drain => (finish.await?, result),
            result = &mut finish => {
                // A leaked writer must not hold the caller past process cleanup.
                let read = timeout(Duration::from_secs(1), drain).await
                    .unwrap_or_else(|_| Err(ErrorKind::TimedOut.into()));
                (result?, read)
            }
        }
    };
    Ok(PluginExit {
        status,
        group_termination_error,
        stderr_tail: tail.into(),
        stderr_read_error: read.err().map(|error| error.kind()),
    })
}

async fn read_log(mut pipe: ChildStderr, tail: &mut VecDeque<u8>) -> io::Result<()> {
    let mut scratch = [0; 4096];
    loop {
        let count = pipe.read(&mut scratch).await?;
        if count == 0 {
            return Ok(());
        }
        let discard = (tail.len() + count).saturating_sub(LOG_BYTES);
        tail.drain(..discard);
        tail.extend(&scratch[..count]);
    }
}

pub struct PluginExit {
    pub status: ExitStatus,
    pub group_termination_error: Option<io::Error>,
    /// Raw, untrusted bytes. Escape control characters before displaying them.
    pub stderr_tail: Vec<u8>,
    pub stderr_read_error: Option<ErrorKind>,
}

impl fmt::Debug for PluginExit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PluginExit")
            .field("status", &self.status)
            .field("group_termination_error", &self.group_termination_error)
            .field("stderr_read_error", &self.stderr_read_error)
            .field("stderr_bytes", &self.stderr_tail.len())
            .finish()
    }
}

#[derive(Debug)]
pub enum PluginProcessError {
    Launch(io::Error),
    Handshake {
        source: io::Error,
        close_result: io::Result<Arc<PluginExit>>,
    },
}

impl std::error::Error for PluginProcessError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(match self {
            Self::Launch(error) => error,
            Self::Handshake { source, .. } => source,
        })
    }
}

impl fmt::Display for PluginProcessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Launch(error) => write!(f, "UI plugin launch failed: {error}"),
            Self::Handshake { source, .. } => write!(f, "UI plugin handshake failed: {source}"),
        }
    }
}
