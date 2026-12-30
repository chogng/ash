use crate::AudioFrame;
use crate::AudioPublication;
use crate::MediaError;
use crate::MediaEvent;
use crate::MediaStats;
use crate::ScreenFrame;
use crate::ScreenSource;
use crate::ScreenTarget;
use crate::protocol;
use crate::protocol::Request;
use crate::protocol::Response;
use ash_external_ext::ExtensionHostSupervisor;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

/// One media resource in one provider incarnation. Dropping it releases the process;
/// an async consumer cancelling `next_event` never steals a pending control event.
pub struct MediaRoom {
    channel: Option<protocol::ScreenChannel>,
    worker: Arc<ExtensionHostSupervisor>,
    incarnation: u64,
    events: mpsc::Receiver<MediaEvent>,
    audio: mpsc::Receiver<AudioFrame>,
    video: mpsc::Receiver<ScreenFrame>,
    cleanup: Option<tokio::runtime::Handle>,
    pump: tokio::task::JoinHandle<()>,
}

impl MediaRoom {
    pub fn screen_channel(&self) -> Option<&protocol::ScreenChannel> {
        self.channel.as_ref()
    }

    pub async fn connect(
        executable: &Path,
        server_url: &str,
        token: &str,
        publication: AudioPublication,
    ) -> Result<Self, MediaError> {
        Self::connect_with_video(
            executable,
            server_url,
            token,
            publication,
            protocol::VideoOptions::default(),
        )
        .await
    }

    pub async fn connect_with_video(
        executable: &Path,
        server_url: &str,
        token: &str,
        publication: AudioPublication,
        video_options: protocol::VideoOptions,
    ) -> Result<Self, MediaError> {
        crate::validate_url(server_url)?;
        let worker = open(executable).await?;
        let incarnation = worker.snapshot().incarnation;
        let channel = match request(
            &worker,
            Request::Connect {
                server_url: server_url.into(),
                token: token.into(),
                publication,
                screen_h264: video_options.h264,
                screen_binary: video_options.binary,
            },
        )
        .await?
        {
            Response::ScreenChannel(endpoint) if video_options.binary => Some(endpoint),
            Response::Done => None,
            _ => return Err(MediaError::Protocol),
        };
        let (event_tx, events) = mpsc::channel(64);
        let (audio_tx, audio) = mpsc::channel(128);
        let (video_tx, video) = mpsc::channel(if video_options.h264 { 8 } else { 2 });
        let source = Arc::clone(&worker);
        let pump = tokio::spawn(async move {
            while !event_tx.is_closed() {
                match request(&source, Request::Poll).await {
                    Ok(Response::Event(Some(MediaEvent::Audio(frame)))) => {
                        let _ = audio_tx.try_send(frame);
                    }
                    Ok(Response::Event(Some(MediaEvent::Video(frame)))) => {
                        let _ = video_tx.try_send(frame);
                    }
                    Ok(Response::Event(Some(event))) => {
                        let closed = matches!(event, MediaEvent::Disconnected);
                        if event_tx.send(event).await.is_err() || closed {
                            break;
                        }
                    }
                    Ok(Response::Event(None)) => {}
                    Ok(
                        Response::Done
                        | Response::ScreenChannel(_)
                        | Response::Stats(_)
                        | Response::ScreenSources(_),
                    )
                    | Err(_) => {
                        let _ = event_tx.send(MediaEvent::Disconnected).await;
                        break;
                    }
                }
            }
        });
        Ok(Self {
            channel,
            worker,
            incarnation,
            events,
            audio,
            video,
            pump,
            cleanup: Some(tokio::runtime::Handle::current()),
        })
    }

    pub async fn send_audio(&self, samples: &[i16]) -> Result<(), MediaError> {
        if !matches!(samples.len(), 480 | 960) {
            return Err(MediaError::AudioFrame);
        }
        done(
            request(
                &self.worker,
                Request::SendAudio {
                    samples: samples.into(),
                },
            )
            .await?,
        )
    }
    pub async fn mute(&self) -> Result<(), MediaError> {
        done(request(&self.worker, Request::Mute { muted: true }).await?)
    }
    pub async fn unmute(&self) -> Result<(), MediaError> {
        done(request(&self.worker, Request::Mute { muted: false }).await?)
    }
    pub async fn stats(&self) -> Result<MediaStats, MediaError> {
        match request(&self.worker, Request::Stats).await? {
            Response::Stats(stats) => Ok(stats),
            Response::Done
            | Response::ScreenChannel(_)
            | Response::Event(_)
            | Response::ScreenSources(_) => Err(MediaError::Protocol),
        }
    }
    pub async fn next_event(&mut self) -> Option<MediaEvent> {
        tokio::select! {
            biased;
            event = self.events.recv() => {
                // Control messages take priority over buffered media. Never let a late
                // frame revive a screen that was just unpublished or disconnected.
                if matches!(event, Some(MediaEvent::TrackRemoved { .. }
                    | MediaEvent::TrackMuted { .. }
                    | MediaEvent::ParticipantLeft { .. }
                    | MediaEvent::Reconnecting
                    | MediaEvent::Disconnected)) {
                    while self.video.try_recv().is_ok() {}
                }
                event
            },
            frame = self.audio.recv() => frame.map(MediaEvent::Audio),
            frame = self.video.recv() => frame.map(MediaEvent::Video),
        }
    }
    pub async fn next_audio(&mut self) -> Option<AudioFrame> {
        loop {
            if let MediaEvent::Audio(frame) = self.next_event().await? {
                return Some(frame);
            }
        }
    }
    pub async fn start_screen_share(
        &mut self,
        target: ScreenTarget,
        fps: u32,
    ) -> Result<(), MediaError> {
        done(request(&self.worker, Request::ShareScreen { target, fps }).await?)?;
        Ok(())
    }
    pub async fn stop_screen_share(&mut self) -> Result<(), MediaError> {
        done(request(&self.worker, Request::StopScreen).await?)?;
        Ok(())
    }
    pub async fn close(mut self) -> Result<(), MediaError> {
        // Dropping a pending IPC invocation terminates the provider. Stop polling
        // after the current reply and unblock a pending event send before Close.
        self.events.close();
        let pump = (&mut self.pump).await.map_err(|_| MediaError::Connection);
        // The supervisor may have replaced a crashed provider while polling.
        // A replacement has no room to close. Still shut down the supervisor.
        let result = if self.worker.snapshot().incarnation == self.incarnation {
            request(&self.worker, Request::Close).await.and_then(done)
        } else {
            Ok(())
        };
        let shutdown = self
            .worker
            .shutdown()
            .await
            .map_err(|_| MediaError::Connection);
        self.cleanup = None;
        pump.and(result).and(shutdown)
    }
}
impl Drop for MediaRoom {
    fn drop(&mut self) {
        self.pump.abort();
        if let Some(host) = self.cleanup.take() {
            let worker = Arc::clone(&self.worker);
            host.spawn(async move {
                let _ = worker.shutdown().await;
            });
        }
    }
}

pub async fn screen_sources(executable: &Path) -> Result<Vec<ScreenSource>, MediaError> {
    let worker = open(executable).await?;
    let response = request(&worker, Request::ScreenSources).await;
    let _ = worker.shutdown().await;
    match response? {
        Response::ScreenSources(sources) => Ok(sources),
        Response::Done | Response::ScreenChannel(_) | Response::Event(_) | Response::Stats(_) => {
            Err(MediaError::Protocol)
        }
    }
}

pub(crate) fn done(response: Response) -> Result<(), MediaError> {
    match response {
        Response::Done => Ok(()),
        Response::ScreenChannel(_)
        | Response::Event(_)
        | Response::Stats(_)
        | Response::ScreenSources(_) => Err(MediaError::Protocol),
    }
}

async fn open(executable: &Path) -> Result<Arc<ExtensionHostSupervisor>, MediaError> {
    ExtensionHostSupervisor::start_product_resource(
        executable,
        protocol::EXTENSION_ID,
        protocol::MAX_PAYLOAD_BYTES,
    )
    .await
    .map(Arc::new)
    .map_err(|_| MediaError::Unavailable)
}
async fn request(worker: &ExtensionHostSupervisor, value: Request) -> Result<Response, MediaError> {
    let audio_command = matches!(value, Request::SendAudio { .. } | Request::Mute { .. });
    let handle = worker
        .begin_data_channel(
            protocol::CHANNEL_ID,
            serde_json::to_value(value).map_err(|_| MediaError::Protocol)?,
            Duration::from_secs(30),
        )
        .await
        .map_err(|_| MediaError::Connection)?;
    // Leave can interrupt the caller mid-frame. Once dispatched, finish the
    // invocation even if its caller is cancelled so Close still owns a live host.
    let result = if audio_command {
        tokio::spawn(async move { handle.wait().await })
            .await
            .map_err(|_| MediaError::Connection)?
    } else {
        handle.wait().await
    }
    .map_err(|_| MediaError::Connection)?;
    serde_json::from_value(result.payload).map_err(|_| MediaError::Protocol)?
}
