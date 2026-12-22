//! Bounded audio container validation and duration measurement for model attachments.

mod duration;
mod mp4;
mod wav;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::sync::Arc;
use thiserror::Error;

pub const MAX_AUDIO_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_AUDIO_DURATION_MS: u64 = 20 * 60 * 1000;

/// Container formats accepted at the audio attachment boundary.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AudioFormat {
    Wav,
    Mp3,
    M4a,
    WebM,
    Ogg,
}

impl AudioFormat {
    pub const fn mime_type(self) -> &'static str {
        match self {
            Self::Wav => "audio/wav",
            Self::Mp3 => "audio/mpeg",
            Self::M4a => "audio/mp4",
            Self::WebM => "audio/webm",
            Self::Ogg => "audio/ogg",
        }
    }

    pub fn from_mime_type(mime: &str) -> Option<Self> {
        match mime.to_ascii_lowercase().as_str() {
            "audio/wav" | "audio/wave" | "audio/x-wav" => Some(Self::Wav),
            "audio/mpeg" | "audio/mp3" => Some(Self::Mp3),
            "audio/mp4" | "audio/m4a" | "audio/x-m4a" => Some(Self::M4a),
            "audio/webm" => Some(Self::WebM),
            "audio/ogg" => Some(Self::Ogg),
            _ => None,
        }
    }
}

/// Validated, unchanged encoded audio with measured playback duration.
#[derive(Clone, Debug)]
pub struct EncodedAudio {
    bytes: Arc<[u8]>,
    format: AudioFormat,
    duration_ms: u64,
}

impl EncodedAudio {
    pub fn bytes(&self) -> &Arc<[u8]> {
        &self.bytes
    }
    pub fn format(&self) -> AudioFormat {
        self.format
    }
    pub fn duration_ms(&self) -> u64 {
        self.duration_ms
    }

    pub fn data_url(&self) -> String {
        format!(
            "data:{};base64,{}",
            self.format.mime_type(),
            STANDARD.encode(&self.bytes)
        )
    }
}

#[derive(Debug, Error)]
pub enum AudioError {
    #[error("audio must contain between 1 and {MAX_AUDIO_BYTES} encoded bytes")]
    Size,
    #[error("audio must use a supported base64 data URL")]
    DataUrl,
    #[error("audio container does not match its declared media type")]
    Format,
    #[error("audio must contain one audio track with a bounded, measurable duration")]
    Duration,
    #[error("invalid audio container: {0}")]
    Container(String),
}

pub fn load_data_url(url: &str) -> Result<EncodedAudio, AudioError> {
    let (metadata, payload) = url.split_once(',').ok_or(AudioError::DataUrl)?;
    let metadata = metadata.strip_prefix("data:").ok_or(AudioError::DataUrl)?;
    let mime = metadata
        .strip_suffix(";base64")
        .ok_or(AudioError::DataUrl)?;
    let format = AudioFormat::from_mime_type(mime).ok_or(AudioError::Format)?;
    if payload.len() > MAX_AUDIO_BYTES.div_ceil(3) * 4 {
        return Err(AudioError::Size);
    }
    let bytes = STANDARD.decode(payload).map_err(|_| AudioError::DataUrl)?;
    load_bytes(bytes.into(), format)
}

pub fn load_bytes(bytes: Arc<[u8]>, format: AudioFormat) -> Result<EncodedAudio, AudioError> {
    if bytes.is_empty() || bytes.len() > MAX_AUDIO_BYTES {
        return Err(AudioError::Size);
    }
    let duration_ms = duration::measure_duration_ms(&bytes, format)?;
    if !(1..=MAX_AUDIO_DURATION_MS).contains(&duration_ms) {
        return Err(AudioError::Duration);
    }
    Ok(EncodedAudio {
        bytes,
        format,
        duration_ms,
    })
}

#[cfg(test)]
#[path = "audio_tests.rs"]
mod tests;
