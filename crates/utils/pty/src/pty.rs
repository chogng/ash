use crate::ProcessHandle;
use crate::SpawnedProcess;
#[cfg(unix)]
use crate::unix_io::TerminalIo;
#[cfg(windows)]
use crate::windows_io::TerminalIo;
use anyhow::ensure;
use portable_pty::CommandBuilder;
use portable_pty::PtySize;
#[cfg(windows)]
use portable_pty::PtySystem;
use std::collections::HashMap;
use std::path::Path;
use tokio::sync::mpsc;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct TerminalSize {
    pub rows: u16,
    pub cols: u16,
}

impl Default for TerminalSize {
    fn default() -> Self {
        Self { rows: 24, cols: 80 }
    }
}

impl From<TerminalSize> for PtySize {
    fn from(size: TerminalSize) -> Self {
        Self {
            rows: size.rows,
            cols: size.cols,
            pixel_height: 0,
            pixel_width: 0,
        }
    }
}

/// The Windows shell profile can supply an already quoted command tail.
#[derive(Clone, Copy, Debug)]
pub enum PtyArguments<'a> {
    Argv(&'a [String]),
    WindowsCommandLine(&'a str),
}

impl<'a, A: AsRef<[String]> + ?Sized> From<&'a A> for PtyArguments<'a> {
    fn from(value: &'a A) -> Self {
        Self::Argv(value.as_ref())
    }
}

impl PtyArguments<'_> {
    fn command(self, executable: &str) -> anyhow::Result<CommandBuilder> {
        ensure!(!executable.is_empty(), "empty PTY executable");
        let mut command = CommandBuilder::new(executable);
        match self {
            Self::Argv(values) => command.args(values),
            #[cfg(windows)]
            Self::WindowsCommandLine(tail) => {
                ensure!(!tail.contains('\0'), "NUL in Windows command line");
                ensure!(
                    tail.encode_utf16().count() < 32_767,
                    "Windows command line too long"
                );
                command.set_raw_args(tail);
            }
            #[cfg(unix)]
            Self::WindowsCommandLine(_) => anyhow::bail!("raw command lines require Windows"),
        }
        Ok(command)
    }
}

/// Allocate and register the terminal before starting the child so a missing
/// I/O driver or an unusable console cannot strand a subprocess.
pub async fn spawn_pty_process<'a>(
    program: &str,
    arguments: impl Into<PtyArguments<'a>>,
    cwd: &Path,
    environment: &HashMap<String, String>,
    arg0: &Option<String>,
    size: TerminalSize,
) -> anyhow::Result<SpawnedProcess> {
    ensure!(!program.is_empty(), "empty PTY program");
    let mut command = arguments
        .into()
        .command(arg0.as_deref().unwrap_or(program))?;
    command.cwd(cwd);
    command.env_clear();
    for (key, value) in environment {
        command.env(key, value);
    }

    #[cfg(unix)]
    let terminal = portable_pty::native_pty_system().openpty(size.into())?;
    #[cfg(windows)]
    let terminal = crate::conpty::ConPtySystem::default().openpty(size.into())?;
    let streams = TerminalIo::prepare(terminal.master.as_ref())?;
    let child = terminal.slave.spawn_command(command)?;
    // A slave held in the host would prevent EOF on the master.
    drop(terminal.slave);

    let (input, input_rx) = mpsc::channel(64);
    let (output, stdout_rx) = mpsc::channel(128);
    let tasks = streams.run(input_rx, output);
    let (session, exit_rx) = ProcessHandle::supervise(child, terminal.master, input, tasks);
    Ok(SpawnedProcess {
        session,
        stdout_rx,
        // Both child descriptors point at the slave.
        stderr_rx: mpsc::channel(1).1,
        exit_rx,
    })
}
