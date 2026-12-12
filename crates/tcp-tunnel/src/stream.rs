//! Backpressure and half-close handling between the Tokio byte stream and HTTP/3.

use crate::ConnectionState;
use crate::Error;
use crate::Result;
use crate::client::Session;
use crate::transport::Stream;
use async_utils::CancelOnDrop;
use async_utils::CancellationToken;
use bytes::BytesMut;
use h3::error::Code;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::OnceLock;
use std::task::Context;
use std::task::Poll;
use std::task::ready;
use tokio::io::AsyncRead;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWrite;
use tokio::io::AsyncWriteExt;
use tokio::io::DuplexStream;
use tokio::io::ReadBuf;
use tokio::sync::oneshot;
use tokio::sync::watch;

/// A single accepted CONNECT. Each direction has its own bounded buffer.
/// Write shutdown waits for the outgoing FIN while reads remain available.
pub struct TunnelStream {
    socket: DuplexStream,
    failure: Arc<OnceLock<Error>>,
    fin: Option<oneshot::Receiver<()>>,
    stopped: oneshot::Receiver<()>,
    cancel: CancelOnDrop,
}

impl TunnelStream {
    pub(super) fn start(
        stream: Stream,
        session: &Session,
        caller: CancellationToken,
    ) -> Result<Self> {
        let source = caller.child_source();
        let (socket, bridge) = tokio::io::duplex(64 * 1024);
        let (sent, fin) = oneshot::channel();
        let (done, stopped) = oneshot::channel();
        let failure = Arc::new(OnceLock::new());
        let relay = Relay {
            bridge,
            sent,
            failure: Arc::clone(&failure),
            client: session.subscribe(),
            cancellation: source.token(),
        };
        session.launch(async move {
            relay.run(stream).await;
            let _ = done.send(());
        })?;
        Ok(Self {
            socket,
            failure,
            fin: Some(fin),
            stopped,
            cancel: source.cancel_on_drop(),
        })
    }

    /// Stops both directions and joins this stream's relay without affecting siblings.
    pub async fn close(self) -> Result<()> {
        drop(self.cancel);
        self.stopped.await.map_err(|_| Error::Task)
    }

    fn check(&self) -> io::Result<()> {
        match self.failure.get() {
            Some(cause) => Err(io::Error::new(
                io::ErrorKind::ConnectionAborted,
                cause.clone(),
            )),
            None => Ok(()),
        }
    }
}

struct Relay {
    bridge: DuplexStream,
    sent: oneshot::Sender<()>,
    failure: Arc<OnceLock<Error>>,
    client: watch::Receiver<ConnectionState>,
    cancellation: CancellationToken,
}

impl Relay {
    async fn run(mut self, stream: Stream) {
        let (mut send, mut receive) = stream.split();
        let (mut from_app, mut to_app) = tokio::io::split(&mut self.bridge);
        let upload = async {
            loop {
                let mut chunk = BytesMut::with_capacity(16 * 1024);
                if from_app
                    .read_buf(&mut chunk)
                    .await
                    .map_err(|_| Error::LocalIo)?
                    == 0
                {
                    send.finish().await.map_err(|_| Error::Transport)?;
                    let _ = self.sent.send(());
                    return Ok(());
                }
                send.send_data(chunk.freeze())
                    .await
                    .map_err(|_| Error::Transport)?;
            }
        };
        let download = async {
            while let Some(mut data) = receive.recv_data().await.map_err(|_| Error::Transport)? {
                to_app
                    .write_all_buf(&mut data)
                    .await
                    .map_err(|_| Error::LocalIo)?;
            }
            to_app.shutdown().await.map_err(|_| Error::LocalIo)
        };
        let result = tokio::select! {
            biased;
            closed = self.client.wait_for(|s| matches!(s, ConnectionState::Closed(_))) => {
                match closed.as_deref() {
                    Ok(ConnectionState::Closed(reason)) => Err(reason.clone()),
                    _ => Err(Error::Closed),
                }
            }
            _ = self.cancellation.cancelled() => Err(Error::Cancelled),
            result = async { tokio::try_join!(upload, download) } => result.map(|_| ()),
        };
        if let Err(error) = result {
            // Publish before dropping the bridge and waking readers. A failed
            // transport must never be mistaken for an orderly peer FIN.
            let _ = self.failure.set(error);
            send.stop_stream(Code::H3_REQUEST_CANCELLED);
            // QUIC drops the receive half together with any pending chunk read.
            // h3-quinn lends that half to the read until it completes.
            drop(receive);
        }
    }
}

impl AsyncRead for TunnelStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        ready!(Pin::new(&mut self.socket).poll_read(cx, buf))?;
        if buf.filled().len() == before {
            self.check()?;
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for TunnelStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        input: &[u8],
    ) -> Poll<io::Result<usize>> {
        self.check()?;
        Pin::new(&mut self.socket).poll_write(cx, input)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.check()?;
        Pin::new(&mut self.socket).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.check()?;
        ready!(Pin::new(&mut self.socket).poll_shutdown(cx))?;
        if let Some(fin) = self.fin.as_mut() {
            let sent = ready!(Pin::new(fin).poll(cx));
            self.fin = None;
            self.check()?;
            sent.map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, Error::Transport))?;
        }
        Poll::Ready(Ok(()))
    }
}
