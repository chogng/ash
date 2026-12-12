//! A single nonblocking master serves independent read and write tasks.
//! Neither a full channel nor a process holding a slave open occupies a
//! blocking thread when the terminal is released.

use portable_pty::MasterPty;
use rustix::fs;
use rustix::termios;
use std::fs::File;
use std::io;
use std::io::Read;
use std::io::Write;
use std::os::fd::BorrowedFd;
use std::sync::Arc;
use tokio::io::Interest;
use tokio::io::unix::AsyncFd;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

pub(super) struct TerminalIo(AsyncFd<File>);

impl TerminalIo {
    pub(super) fn prepare(master: &dyn MasterPty) -> anyhow::Result<Self> {
        let raw = master
            .as_raw_fd()
            .ok_or_else(|| anyhow::anyhow!("missing PTY descriptor"))?;
        // SAFETY: the borrowed master stays alive through duplication. The
        // Tokio registration owns its own close-on-exec descriptor.
        let copy = unsafe { BorrowedFd::borrow_raw(raw) }.try_clone_to_owned()?;
        fs::fcntl_setfl(&copy, fs::fcntl_getfl(&copy)? | fs::OFlags::NONBLOCK)?;
        // Tokio panics on registration when the runtime lacks a reactor.
        let registered = std::panic::catch_unwind(|| {
            // SAFETY: File exclusively owns the duplicate for the entire
            // registration. Neither stream can replace or close that file.
            unsafe { AsyncFd::register(File::from(copy)) }
        })
        .map_err(|_| anyhow::anyhow!("PTY I/O requires a Tokio runtime with I/O enabled"))??;
        Ok(Self(registered))
    }

    pub(super) fn run(
        self,
        input: mpsc::Receiver<Vec<u8>>,
        output: mpsc::Sender<Vec<u8>>,
    ) -> [AbortHandle; 2] {
        let io = Arc::new(self);
        let reader = tokio::spawn(io.clone().read(output));
        let writer = tokio::spawn(io.write(input));
        [reader.abort_handle(), writer.abort_handle()]
    }

    async fn read(self: Arc<Self>, output: mpsc::Sender<Vec<u8>>) {
        let mut block = [0; 8192];
        loop {
            match self
                .0
                .async_io(Interest::READABLE, |mut file| file.read(&mut block))
                .await
            {
                Ok(0) => break,
                Ok(len) => {
                    // Losing the observer must not stall the process on its next write.
                    if !output.is_closed() {
                        let _ = output.send(block[..len].to_vec()).await;
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break, // Linux reports EIO when the final slave closes.
            }
        }
    }

    async fn write(self: Arc<Self>, mut input: mpsc::Receiver<Vec<u8>>) -> io::Result<()> {
        while let Some(bytes) = input.recv().await {
            self.send(&bytes).await?;
        }
        // Read the current line discipline only after all queued bytes are
        // delivered. A child may remap VEOF between startup and close.
        let settings = termios::tcgetattr(self.0.get_ref())?;
        let eof = settings.special_codes[termios::SpecialCodeIndex::VEOF];
        self.send(&[b'\n', eof]).await
    }

    async fn send(&self, mut pending: &[u8]) -> io::Result<()> {
        while !pending.is_empty() {
            match self
                .0
                .async_io(Interest::WRITABLE, |mut file| file.write(pending))
                .await
            {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(count) => pending = &pending[count..],
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }
}
