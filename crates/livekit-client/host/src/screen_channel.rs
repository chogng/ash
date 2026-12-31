//! Per-room binary IPC between the media process and the local desktop renderer.
//! Only control messages and the loopback capability traverse the JSON RPCs.
use bytes::{BufMut, Bytes, BytesMut};
use futures::{SinkExt, StreamExt};
use livekit_client::protocol::ScreenChannel;
use livekit_client::{ScreenFrame, ScreenImage};
use std::net::Ipv4Addr;
use std::time::{Duration, Instant};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::{Message, protocol::WebSocketConfig};

type Packet = (Instant, Bytes);

// Tag 2 + ASCII share UUID + the low 32 bits of the capture time in microseconds.
const SESSION_END: usize = 1 + 36;
const UPLOAD_HEADER: usize = SESSION_END + 4;

// Only the media actor can subscribe, after the call has authorized publication.
// A fresh session ID keeps packets from a previous share out of its successor.
pub struct RendererStream {
    session: String,
    queue: broadcast::Receiver<Option<Packet>>,
    needs_key: bool,
}

impl RendererStream {
    pub(crate) async fn next(&mut self) -> Option<(Instant, u32, Bytes)> {
        loop {
            let (received, data) = match self.queue.recv().await {
                Ok(Some(packet)) => packet,
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    self.needs_key = true;
                    continue;
                }
                _ => return None,
            };
            if data.get(1..SESSION_END) != Some(self.session.as_bytes()) {
                continue;
            }
            let timestamp =
                u32::from_be_bytes(data.get(SESSION_END..UPLOAD_HEADER)?.try_into().ok()?);
            let chunk = data.slice(UPLOAD_HEADER..);
            if received.elapsed() > Duration::from_millis(200) {
                self.needs_key = true;
                continue;
            }
            if self.needs_key && !crate::codec::is_random_access(&chunk) {
                continue;
            }
            self.needs_key = false;
            return Some((received, timestamp, chunk));
        }
    }
}

pub struct ScreenSender {
    uploads: broadcast::Sender<Option<Packet>>,
    frames: broadcast::Sender<Packet>,
    task: JoinHandle<()>,
}

impl Drop for ScreenSender {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl ScreenSender {
    pub async fn bind() -> std::io::Result<(Self, ScreenChannel)> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        let ticket = rand::random::<[u8; 32]>()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        let protocol = format!("ash-screen.{ticket}");
        let (frames, _) = broadcast::channel(8);
        let source = frames.clone();
        let (uploads, _) = broadcast::channel(8);
        let input = uploads.clone();
        let task = tokio::spawn(async move {
            // Exactly one authenticated reader. A reconnect starts with an empty queue.
            while let Ok((socket, _)) = listener.accept().await {
                serve(socket, &protocol, &source, &input).await;
            }
        });
        Ok((
            Self {
                frames,
                uploads,
                task,
            },
            ScreenChannel { port, ticket },
        ))
    }

    pub fn renderer(&self, session: String) -> Option<RendererStream> {
        if session.len() != 36 || !session.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
            return None;
        }
        Some(RendererStream {
            session,
            queue: self.uploads.subscribe(),
            needs_key: true,
        })
    }

    pub fn push(&self, frame: ScreenFrame) {
        if self.frames.receiver_count() != 0
            && let Some(packet) = packet(&frame)
        {
            let _ = self.frames.send((frame.received_at, packet));
        }
    }
}

// Network byte order: version, format, quarter turns, reserved, sequence,
// two UTF-8 identifier lengths, track ID, participant ID, compressed bytes.
fn packet(frame: &ScreenFrame) -> Option<Bytes> {
    let (format, sequence) = match frame.image {
        ScreenImage::Jpeg(_) => (0, 0),
        ScreenImage::H264 { sequence, key, .. } => (if key { 2 } else { 1 }, sequence),
        ScreenImage::Rgba(_) => return None,
    };
    let data = frame.image.bytes();
    let track = frame.track_id.as_bytes();
    let owner = frame.participant_id.as_bytes();
    if !(1..=2 * 1024 * 1024).contains(&data.len())
        || !(1..=1024).contains(&track.len())
        || !(1..=1024).contains(&owner.len())
        || !matches!(frame.rotation, 0 | 90 | 180 | 270)
    {
        return None;
    }
    let mut out = BytesMut::with_capacity(12 + track.len() + owner.len() + data.len());
    out.extend_from_slice(&[1, format, (frame.rotation / 90) as u8, 0]);
    out.put_u32(sequence);
    out.put_u16(track.len() as u16);
    out.put_u16(owner.len() as u16);
    out.extend_from_slice(track);
    out.extend_from_slice(owner);
    out.extend_from_slice(data);
    Some(out.freeze())
}

async fn serve(
    socket: TcpStream,
    protocol: &str,
    frames: &broadcast::Sender<Packet>,
    uploads: &broadcast::Sender<Option<Packet>>,
) {
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
    let Ok(local) = socket.local_addr() else {
        return;
    };
    let _ = socket.set_nodelay(true);
    let authorize = |req: &Request, mut reply: Response| {
        let headers = req.headers();
        if req.uri().path() != "/screen"
            || req.uri().query().is_some()
            || headers.get("host").and_then(|v| v.to_str().ok()) != Some(local.to_string().as_str())
            || headers.get("sec-websocket-protocol").map(|v| v.as_bytes())
                != Some(protocol.as_bytes())
        {
            let mut rejected = ErrorResponse::new(None);
            *rejected.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
            return Err(rejected);
        }
        reply.headers_mut().insert(
            "sec-websocket-protocol",
            headers["sec-websocket-protocol"].clone(),
        );
        Ok(reply)
    };
    let config = WebSocketConfig::default()
        .max_frame_size(Some(2 * 1024 * 1024 + UPLOAD_HEADER))
        .max_message_size(Some(2 * 1024 * 1024 + UPLOAD_HEADER));
    let handshake =
        tokio_tungstenite::accept_hdr_async_with_config(socket, authorize, Some(config));
    let Ok(Ok(mut ws)) = timeout(Duration::from_secs(2), handshake).await else {
        return;
    };
    let mut queue = frames.subscribe();
    let mut outstanding = false;
    let mut deadline = tokio::time::Instant::now();
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline), if outstanding => break,
            message = ws.next() => match message {
                Some(Ok(Message::Binary(data))) if outstanding && data.as_ref() == [1] => {
                    outstanding = false;
                }
                // A renderer upload contains exactly one Annex B access unit.
                Some(Ok(Message::Binary(data))) if data.first() == Some(&2)
                    && data.len() > UPLOAD_HEADER
                    && (data[UPLOAD_HEADER..].starts_with(&[0, 0, 1]) || data[UPLOAD_HEADER..].starts_with(&[0, 0, 0, 1])) => {
                    let _ = uploads.send(Some((Instant::now(), data)));
                }
                _ => break,
            },
            packet = queue.recv(), if !outstanding => {
                let (received, data) = match packet {
                    Ok(item) => item,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                };
                if received.elapsed() > Duration::from_millis(200) {
                    continue;
                }
                // One credit per displayed frame. Keep accepting uploads while
                // waiting for that credit when both parties share simultaneously.
                deadline = tokio::time::Instant::now() + Duration::from_secs(2);
                if !matches!(tokio::time::timeout_at(deadline, ws.send(Message::Binary(data))).await, Ok(Ok(()))) {
                    break;
                }
                outstanding = true;
            }
        }
    }
    let _ = uploads.send(None);
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    fn frame() -> ScreenFrame {
        ScreenFrame {
            track_id: "screen".into(),
            participant_id: "viewer".into(),
            received_at: Instant::now(),
            width: 1920,
            height: 1080,
            rotation: 90,
            image: ScreenImage::H264 {
                sequence: 0x01020304,
                key: true,
                data: vec![0, 0, 0, 1, 0x65, 0xff, 10],
            },
        }
    }

    #[tokio::test]
    async fn only_the_room_ticket_can_read_raw_frames_and_drop_retires_the_socket() {
        let (sender, endpoint) = ScreenSender::bind().await.unwrap();
        let address = (Ipv4Addr::LOCALHOST, endpoint.port);
        let request = |ticket: &str| {
            let mut request = format!("ws://127.0.0.1:{}/screen", endpoint.port)
                .into_client_request()
                .unwrap();
            request.headers_mut().insert(
                "sec-websocket-protocol",
                format!("ash-screen.{ticket}").parse().unwrap(),
            );
            request
        };
        let peer = TcpStream::connect(address).await.unwrap();
        assert!(
            tokio_tungstenite::client_async(request("wrong"), peer)
                .await
                .is_err()
        );
        let peer = TcpStream::connect(address).await.unwrap();
        let (mut ws, _) = tokio_tungstenite::client_async(request(&endpoint.ticket), peer)
            .await
            .unwrap();
        sender.push(frame());
        let next = timeout(Duration::from_secs(2), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let Message::Binary(bytes) = next else {
            panic!("expected binary frame")
        };
        assert_eq!(&bytes[..12], &[1, 2, 1, 0, 1, 2, 3, 4, 0, 6, 0, 6]);
        assert_eq!(&bytes[24..], frame().image.bytes());
        // Incoming renderer frames do not spend the outbound viewer credit.
        let session = "01234567-1234-1234-1234-123456789abc";
        assert!(sender.renderer("short".to_owned()).is_none());
        let mut renderer = sender.renderer(session.into()).unwrap();
        let key = &[
            0, 0, 1, 0x67, 0x42, 0xc0, 0x2a, 0, 0, 1, 0x68, 1, 0, 0, 1, 0x65, 1,
        ];
        let delta = &[0, 0, 1, 0x41, 1];
        for (id, data) in [
            ("aaaaaaaa-1234-1234-1234-123456789abc", key.as_slice()),
            (session, delta.as_slice()),
            (session, key.as_slice()),
            (session, delta.as_slice()),
        ] {
            let packet = [&[2][..], id.as_bytes(), &12345u32.to_be_bytes(), data].concat();
            ws.send(Message::Binary(packet.into())).await.unwrap();
        }
        for expected in [key.as_slice(), delta.as_slice()] {
            let (_, timestamp, chunk) = timeout(Duration::from_secs(2), renderer.next())
                .await
                .unwrap()
                .unwrap();
            assert_eq!(timestamp, 12345);
            assert_eq!(chunk.as_ref(), expected);
        }

        // Another update is held back until the first one has been consumed.
        sender.push(frame());
        assert!(timeout(Duration::from_millis(20), ws.next()).await.is_err());
        ws.send(Message::Binary(Bytes::from_static(&[1])))
            .await
            .unwrap();
        assert!(matches!(
            timeout(Duration::from_secs(2), ws.next()).await.unwrap(),
            Some(Ok(Message::Binary(_)))
        ));
        // A malformed acknowledgement retires this reader without affecting the room.
        ws.send(Message::Binary(Bytes::from_static(&[0])))
            .await
            .unwrap();
        assert!(!matches!(
            timeout(Duration::from_secs(2), ws.next()).await.unwrap(),
            Some(Ok(Message::Binary(_)))
        ));
        assert!(
            timeout(Duration::from_secs(2), renderer.next())
                .await
                .unwrap()
                .is_none()
        );
        let peer = TcpStream::connect(address).await.unwrap();
        let (mut ws, _) = tokio_tungstenite::client_async(request(&endpoint.ticket), peer)
            .await
            .unwrap();
        let mut stale = frame();
        stale.received_at -= Duration::from_secs(1);
        sender.push(stale);
        let mut fresh = frame();
        fresh.image = ScreenImage::Jpeg(vec![0xff, 0xd8, 0xff, 0xd9]);
        sender.push(fresh);
        let Some(Ok(Message::Binary(bytes))) =
            timeout(Duration::from_secs(2), ws.next()).await.unwrap()
        else {
            panic!("missing fresh frame")
        };
        assert_eq!(bytes[1], 0);
        assert_eq!(&bytes[24..], &[0xff, 0xd8, 0xff, 0xd9]);
        drop(sender);
        assert!(!matches!(
            timeout(Duration::from_secs(2), ws.next()).await.unwrap(),
            Some(Ok(Message::Binary(_)))
        ));
    }
}
