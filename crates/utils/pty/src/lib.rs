//! Interactive terminal sessions for Ash's execution and sandbox services.
//! The child status and the end of terminal output are independent events.

#[cfg(windows)]
mod conpty;
#[cfg(windows)]
mod pipe;
mod process;
mod pty;
#[cfg(unix)]
mod unix_io;
#[cfg(windows)]
mod windows_input;
#[cfg(windows)]
mod windows_io;

pub use process::ProcessHandle;
pub use process::ProcessSignal;
pub use process::SpawnedProcess;
pub use pty::PtyArguments;
pub use pty::TerminalSize;
pub use pty::spawn_pty_process;

#[cfg(windows)]
pub use conpty::PreparedConPty;
#[cfg(windows)]
pub use conpty::conpty_supported;
#[cfg(windows)]
pub use pipe::CancellablePipeReader;
#[cfg(windows)]
pub use windows_input::WindowsTtyInputNormalizer;

#[cfg(test)]
mod tests;
#[cfg(all(test, windows))]
mod windows_console_tests;
