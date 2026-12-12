use crate::TerminalSize;
#[cfg(unix)]
use ash_utils_process::process_group;
use portable_pty::Child;
use portable_pty::MasterPty;
use std::fmt;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use sysinfo::Pid;
use sysinfo::ProcessRefreshKind;
use sysinfo::ProcessesToUpdate;
use sysinfo::System;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
use tokio::task::AbortHandle;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProcessSignal {
    Interrupt,
    Terminate,
    Kill,
    Hangup,
}

/// A PTY delivers merged output on stdout_rx. The status channel may complete
/// before the last bytes become visible to the reader.
#[derive(Debug)]
pub struct SpawnedProcess {
    pub session: ProcessHandle,
    pub stdout_rx: mpsc::Receiver<Vec<u8>>,
    pub stderr_rx: mpsc::Receiver<Vec<u8>>,
    pub exit_rx: oneshot::Receiver<i32>,
}

enum State {
    #[cfg(unix)]
    Running(u32),
    #[cfg(windows)]
    Running(Box<dyn portable_pty::ChildKiller + Send + Sync>),
    Terminating,
    Exited(i32),
}

impl State {
    fn stop(&mut self) {
        if let Self::Running(target) = self {
            #[cfg(unix)]
            let _ = process_group::kill_process_session(*target);
            #[cfg(windows)]
            let _ = target.kill();
            *self = Self::Terminating;
        }
    }
}

pub struct ProcessHandle {
    pid: Option<u32>,
    state: Arc<Mutex<State>>,
    console: Mutex<Option<Box<dyn MasterPty + Send>>>,
    input: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    streams: [AbortHandle; 2],
}

impl fmt::Debug for ProcessHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProcessHandle")
            .field("pid", &self.pid)
            .finish_non_exhaustive()
    }
}

impl ProcessHandle {
    pub(super) fn supervise(
        mut child: Box<dyn Child + Send + Sync>,
        console: Box<dyn MasterPty + Send>,
        input: mpsc::Sender<Vec<u8>>,
        streams: [AbortHandle; 2],
    ) -> (Self, oneshot::Receiver<i32>) {
        let pid = child.process_id();
        #[cfg(unix)]
        let running = State::Running(pid.expect("Unix PTY child has a session leader"));
        #[cfg(windows)]
        let running = State::Running(child.clone_killer());

        let state = Arc::new(Mutex::new(running));
        let terminal = Self {
            pid,
            state: state.clone(),
            console: Mutex::new(Some(console)),
            input: Mutex::new(Some(input)),
            streams,
        };

        // Only the waiter owns the child. Cancelling stream tasks, including
        // while the waiter is still queued, must never cancel reaping.
        let (notify, exit) = oneshot::channel();
        tokio::task::spawn_blocking(move || {
            #[cfg(unix)]
            if process_group::wait_for_child_exit(pid.unwrap()).is_ok() {
                // The leader is still waitable. No other process can take its
                // session ID until this sweep finishes and wait() reaps it.
                state.lock().unwrap().stop();
            }
            let status = child.wait().map_or(-1, |status| status.exit_code() as i32);
            *state.lock().unwrap() = State::Exited(status);
            let _ = notify.send(status);
        });
        (terminal, exit)
    }

    pub fn process_id(&self) -> Option<u32> {
        self.pid
    }

    pub fn exit_code(&self) -> Option<i32> {
        match *self.state.lock().unwrap() {
            State::Running(_) | State::Terminating => None,
            State::Exited(code) => Some(code),
        }
    }

    pub fn has_exited(&self) -> bool {
        self.exit_code().is_some()
    }

    /// Consult the live process table only when the terminal service asks
    /// for close protection. Do not track an independent child registry.
    pub fn has_child_processes(&self) -> Option<bool> {
        let pid = Pid::from_u32(self.pid?);
        if self.has_exited() {
            return None;
        }
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().without_tasks(),
        );
        system.process(pid)?;
        let has_children = system
            .processes()
            .values()
            .any(|entry| entry.parent() == Some(pid));
        (!self.has_exited()).then_some(has_children)
    }

    pub fn current_working_directory(&self) -> io::Result<Option<PathBuf>> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if let Some(id) = self.pid
            && !self.has_exited()
        {
            let pid = Pid::from_u32(id);
            let mut system = System::new();
            system.refresh_processes_specifics(
                ProcessesToUpdate::Some(&[pid]),
                true,
                ProcessRefreshKind::nothing()
                    .without_tasks()
                    .with_cwd(sysinfo::UpdateKind::Always),
            );
            if !self.has_exited() {
                return Ok(system
                    .process(pid)
                    .and_then(|process| process.cwd())
                    .map(PathBuf::from));
            }
        }
        Ok(None)
    }

    pub fn writer_sender(&self) -> mpsc::Sender<Vec<u8>> {
        self.input
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| mpsc::channel(1).0)
    }

    /// Closing the last writer drains already accepted input before EOF.
    pub fn close_stdin(&self) {
        self.input.lock().unwrap().take();
    }

    pub fn resize(&self, size: TerminalSize) -> anyhow::Result<()> {
        let console = self.console.lock().unwrap();
        let master = console
            .as_ref()
            .ok_or_else(|| io::Error::from(io::ErrorKind::BrokenPipe))?;
        master.resize(size.into())
    }

    #[cfg(unix)]
    pub fn signal(&self, signal: ProcessSignal) -> io::Result<()> {
        let number = match signal {
            ProcessSignal::Interrupt => libc::SIGINT,
            ProcessSignal::Terminate => libc::SIGTERM,
            ProcessSignal::Kill => libc::SIGKILL,
            ProcessSignal::Hangup => libc::SIGHUP,
        };
        let state = self.state.lock().unwrap();
        if !matches!(*state, State::Running(_)) {
            return Err(io::ErrorKind::NotFound.into());
        }
        // A shell changes the controlling group on every foreground job.
        let group = self
            .console
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|console| console.process_group_leader())
            .filter(|group| *group > 1)
            .ok_or(io::ErrorKind::NotFound)?;
        if !process_group::signal_process_group_id(group, number)? {
            return Err(io::ErrorKind::NotFound.into());
        }
        Ok(())
    }

    #[cfg(windows)]
    pub fn signal(&self, signal: ProcessSignal) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!("ConPTY does not support {signal:?}"),
        ))
    }

    /// Stop the process tree without losing buffered output.
    pub fn request_terminate(&self) {
        self.state.lock().unwrap().stop();
    }

    /// Older pseudoconsoles need explicit closure after their root exits.
    /// Newer consoles may still be serving attached descendant clients.
    pub fn release_pty_handles_after_exit(&self) {
        #[cfg(windows)]
        if self.has_exited() && !crate::conpty::supports_client_lifetime() {
            self.console.lock().unwrap().take();
        }
    }

    /// Abandon both directions, including blocked writes and backpressured
    /// output. Use request_terminate when the caller intends to keep reading.
    pub fn terminate(&self) {
        self.request_terminate();
        for stream in &self.streams {
            stream.abort();
        }
        self.close_stdin();
        self.console.lock().unwrap().take();
    }
}

impl Drop for ProcessHandle {
    fn drop(&mut self) {
        self.terminate();
    }
}
