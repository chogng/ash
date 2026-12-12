//! Synchronous Windows stdio for App Server Client. A remote process may
//! retain a writer long after the client has closed the connection.

use std::io;
use std::io::Read;
use std::os::windows::io::AsRawHandle;
use std::process::ChildStdout;
use std::ptr::null_mut;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use winapi::shared::winerror::ERROR_BROKEN_PIPE;
use winapi::shared::winerror::ERROR_NO_DATA;
use winapi::shared::winerror::ERROR_PIPE_NOT_CONNECTED;
use winapi::um::namedpipeapi::PeekNamedPipe;

pub struct CancellablePipeReader {
    source: ChildStdout,
    disconnected: Arc<AtomicBool>,
}

impl CancellablePipeReader {
    /// This must be the sole reader. Otherwise another consumer could take
    /// the available bytes between the readiness query and the actual read.
    pub fn new(source: ChildStdout, disconnected: Arc<AtomicBool>) -> Self {
        Self {
            source,
            disconnected,
        }
    }

    fn next_chunk(&self) -> io::Result<usize> {
        let mut delay = Duration::from_millis(1);
        while !self.disconnected.load(Ordering::Acquire) {
            let mut queued = 0;
            // SAFETY: source owns this handle. Only the DWORD output is
            // requested and no data buffer is provided to the kernel.
            let success = unsafe {
                PeekNamedPipe(
                    self.source.as_raw_handle().cast(),
                    null_mut(),
                    0,
                    null_mut(),
                    &mut queued,
                    null_mut(),
                )
            };
            if success == 0 {
                let error = io::Error::last_os_error();
                return match error.raw_os_error().map(|value| value as u32) {
                    Some(ERROR_BROKEN_PIPE | ERROR_NO_DATA | ERROR_PIPE_NOT_CONNECTED) => Ok(0),
                    _ => Err(error),
                };
            }
            if queued != 0 {
                return Ok(queued as usize);
            }
            std::thread::sleep(delay);
            delay = (delay * 2).min(Duration::from_millis(10));
        }
        Ok(0)
    }
}

impl Read for CancellablePipeReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        let limit = self.next_chunk()?.min(buffer.len());
        if limit == 0 {
            return Ok(0);
        }
        self.source.read(&mut buffer[..limit])
    }
}

#[cfg(test)]
#[path = "pipe_tests.rs"]
mod tests;
