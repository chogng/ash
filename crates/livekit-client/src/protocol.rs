//! Closed, versioned data channel shared only by the provider and its domain adapters.

use crate::AudioPublication;
use crate::MediaEvent;
use crate::MediaStats;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Copy, Default)]
pub struct VideoOptions {
    pub h264: bool,
    pub binary: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ScreenChannel {
    pub port: u16,
    pub ticket: String,
}

impl std::fmt::Debug for ScreenChannel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ScreenChannel")
            .field("port", &self.port)
            .finish_non_exhaustive()
    }
}

pub const EXTENSION_ID: &str = "ash.livekit";
pub const CHANNEL_ID: &str = "livekit.v1";
/// The highest screen frame rate accepted by the media host.
pub const MAX_SCREEN_FPS: u32 = 120;
pub const SOFTWARE_SCREEN_FPS: u32 = 30;
/// High refresh rates are opt-in on platforms with native H.264 encoders.
pub const DEFAULT_SCREEN_FPS: u32 = if cfg!(any(target_os = "macos", windows)) {
    60
} else {
    SOFTWARE_SCREEN_FPS
};
pub const MAX_PAYLOAD_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_FRAME_BYTES: usize = MAX_PAYLOAD_BYTES + 64 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "type", content = "id", rename_all = "camelCase")]
pub enum ScreenTarget {
    Display(String),
    Window(String),
    Renderer {
        session: String,
        width: u32,
        height: u32,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScreenSource {
    pub target: ScreenTarget,
    pub title: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Connect {
        server_url: String,
        token: String,
        publication: AudioPublication,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        screen_h264: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        screen_binary: bool,
    },
    SendAudio {
        samples: Vec<i16>,
    },
    Mute {
        muted: bool,
    },
    Poll,
    Stats,
    ShareScreen {
        target: ScreenTarget,
        fps: u32,
    },
    StopScreen,
    Close,
    ScreenSources,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Done,
    ScreenChannel(ScreenChannel),
    Event(Option<MediaEvent>),
    Stats(MediaStats),
    ScreenSources(Vec<ScreenSource>),
}
