//! Per-room binary IPC from the media process to its local desktop viewer.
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

pub struct ScreenSender {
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
        let task = tokio::spawn(async move {
            // Exactly one authenticated reader. A reconnect starts with an empty queue.
            while let Ok((socket, _)) = listener.accept().await {
                serve(socket, &protocol, &source).await;
            }
        });
        Ok((Self { frames, task }, ScreenChannel { port, ticket }))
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

async fn serve(socket: TcpStream, protocol: &str, frames: &broadcast::Sender<Packet>) {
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
        .max_frame_size(Some(128))
        .max_message_size(Some(128));
    let handshake =
        tokio_tungstenite::accept_hdr_async_with_config(socket, authorize, Some(config));
    let Ok(Ok(mut ws)) = timeout(Duration::from_secs(2), handshake).await else {
        return;
    };
    let mut queue = frames.subscribe();
    loop {
        let (received, data) = tokio::select! {
            _ = ws.next() => break,
            packet = queue.recv() => match packet {
                Ok(item) => item,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        };
        if received.elapsed() > Duration::from_millis(200) {
            continue;
        }
        // One credit per consumed frame bounds Chromium's receive queue too.
        let send = async {
            ws.send(Message::Binary(data)).await.ok()?;
            match ws.next().await? {
                Ok(Message::Binary(ack)) if ack.as_ref() == [1] => Some(()),
                _ => None,
            }
        };
        if !matches!(timeout(Duration::from_secs(2), send).await, Ok(Some(()))) {
            break;
        }
    }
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
