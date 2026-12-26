//! Local connection lifecycle and bounded message transport for the App Server.

mod browser;
mod deadline_stream;
mod local_socket;
mod websocket;
pub use browser::BrowserListener;
pub use browser::BrowserOptions;
pub use browser::BrowserWorkspaceFuture;
pub use browser::BrowserWorkspaceOperations;
pub use browser::browser_session_directory;
pub use browser::start_browser_listener;

pub use deadline_stream::DeadlineStream;
pub use local_socket::LocalConnectionGuard;
pub use local_socket::LocalConnections;
pub use local_socket::LocalSocketAccept;
pub use local_socket::LocalStream;
pub use local_socket::LocalStreamShutdown;
pub use local_socket::PollingLocalListener;
pub use local_socket::validate_local_peer;
pub use websocket::CapabilityTokenSha256;
pub use websocket::StartedWebSocketListener;
pub use websocket::WebSocketReader;
pub use websocket::WebSocketWriter;
pub use websocket::parse_loopback_websocket_bind;
pub use websocket::start_websocket_acceptor;

use std::io;
use std::io::BufRead;
use std::io::IoSlice;
use std::io::Read;
use std::io::Write;

/// Maximum JSONL frame size shared by both ends of the local App Server transport.
///
/// An editor file is capped at 50 MiB before serialization, while JSON escaping can
/// expand one UTF-8 byte to six wire bytes. Keep the transport bound large enough
/// to carry that validated payload without making framing unbounded.
pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 320 * 1024 * 1024;

/// Relays an open response stream without retaining bytes until connection close.
pub fn relay_output(reader: &mut impl Read, writer: &mut impl Write) -> io::Result<()> {
    let mut buffer = [0_u8; 8192];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(read) => read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if read == 0 {
            return Ok(());
        }
        writer.write_all(&buffer[..read])?;
        writer.flush()?;
    }
}

/// A JSON Lines transport whose read and write operations enforce the negotiated message limit.
pub struct JsonlTransport<R, W> {
    reader: JsonlReader<R>,
    writer: JsonlWriter<W>,
}

impl<R: BufRead, W: Write> JsonlTransport<R, W> {
    pub fn new(reader: R, writer: W, max_message_bytes: usize) -> Self {
        Self {
            reader: JsonlReader::new(reader, max_message_bytes),
            writer: JsonlWriter::new(writer, max_message_bytes),
        }
    }

    pub fn read_message(&mut self) -> io::Result<Option<String>> {
        self.reader.read_message()
    }

    pub fn write_message(&mut self, message: &str) -> io::Result<()> {
        self.writer.write_message(message)
    }
}

/// The bounded read half of a JSON Lines transport.
pub struct JsonlReader<R> {
    reader: R,
    max_message_bytes: usize,
}

impl<R: BufRead> JsonlReader<R> {
    pub fn new(reader: R, max_message_bytes: usize) -> Self {
        Self {
            reader,
            max_message_bytes,
        }
    }

    pub fn read_message(&mut self) -> io::Result<Option<String>> {
        let mut bytes = Vec::new();
        // Include CRLF without allowing a missing delimiter to grow the allocation indefinitely.
        let read = self
            .reader
            .by_ref()
            .take((self.max_message_bytes as u64).saturating_add(2))
            .read_until(b'\n', &mut bytes)?;
        if read == 0 {
            return Ok(None);
        }
        decode_message(bytes, self.max_message_bytes)
    }
}

impl<R: Read> JsonlReader<std::io::BufReader<R>> {
    /// Reads one complete buffered frame without touching the underlying stream.
    /// A partial frame stays in the buffer for the next blocking read.
    pub fn read_buffered_message(&mut self) -> io::Result<Option<String>> {
        if self.reader.buffer().contains(&b'\n') {
            self.read_message()
        } else {
            Ok(None)
        }
    }
}

fn decode_message(mut bytes: Vec<u8>, limit: usize) -> io::Result<Option<String>> {
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    if bytes.last() == Some(&b'\r') {
        bytes.pop();
    }
    if bytes.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "JSON-RPC message exceeds limit",
        ));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "JSON-RPC message is not UTF-8"))
}

/// Reads one bounded JSON line from an async pipe. Cancelling a read ends this stream.
pub async fn read_json_line(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
    limit: usize,
) -> io::Result<Option<String>> {
    use tokio::io::AsyncBufReadExt;
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::new();
    let read = reader
        .take((limit as u64).saturating_add(2))
        .read_until(b'\n', &mut bytes)
        .await?;
    if read == 0 {
        return Ok(None);
    }
    decode_message(bytes, limit)
}

/// Writes a single bounded JSON line, including its delimiter, to an async pipe.
pub async fn write_json_line(
    writer: &mut (impl tokio::io::AsyncWrite + Unpin),
    message: &str,
    limit: usize,
) -> io::Result<()> {
    use tokio::io::AsyncWriteExt;
    check_size(message, limit)?;
    writer.write_all(message.as_bytes()).await?;
    writer.write_all(b"\n").await?;
    writer.flush().await
}

fn check_size(message: &str, limit: usize) -> io::Result<()> {
    if message.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "JSON-RPC message exceeds limit",
        ));
    }
    Ok(())
}

/// The bounded single-writer half of a JSON Lines transport.
pub struct JsonlWriter<W> {
    writer: W,
    max_message_bytes: usize,
}

impl<W: Write> JsonlWriter<W> {
    pub fn new(writer: W, max_message_bytes: usize) -> Self {
        Self {
            writer,
            max_message_bytes,
        }
    }

    pub fn write_message(&mut self, message: &str) -> io::Result<()> {
        check_size(message, self.max_message_bytes)?;
        // Offer a complete frame to a pipe or socket in one operation. A
        // non-vectored writer may accept only the first nonempty slice.
        let mut frame = [IoSlice::new(message.as_bytes()), IoSlice::new(b"\n")];
        let mut pending = &mut frame[..];
        while !pending.is_empty() {
            match self.writer.write_vectored(pending) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(n) => IoSlice::advance_slices(&mut pending, n),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        self.writer.flush()
    }
}

pub struct StdioTransport;
impl StdioTransport {
    pub fn listen_uri() -> &'static str {
        "stdio://"
    }
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod relay_tests;

#[cfg(test)]
#[path = "jsonl_tests.rs"]
mod jsonl_tests;
