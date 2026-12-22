//! Validate top-level MP4 boundaries independently of the demuxer's end-of-stream signal.

use super::AudioError;
use symphonia_common::mpeg::audio::AudioObjectType;
use symphonia_common::mpeg::audio::AudioSpecificConfig;

/// Fragment timestamps may omit or stretch AAC frames. Count access units instead.
pub(super) fn fragmented_aac_config(
    bytes: &[u8],
    extra: Option<&[u8]>,
) -> Result<Option<AudioSpecificConfig>, AudioError> {
    let mut offset = 0;
    let mut movie = false;
    let mut fragmented = false;
    let mut pending = false;
    while offset < bytes.len() {
        let rest = &bytes[offset..];
        let header = rest.first_chunk::<8>().ok_or(AudioError::Format)?;
        let size = u32::from_be_bytes(header[..4].try_into().unwrap());
        let header_len = if size == 1 { 16 } else { 8 };
        let length = match size {
            0 => rest.len(),
            1 => {
                let extended = rest[8..].first_chunk::<8>().ok_or(AudioError::Format)?;
                usize::try_from(u64::from_be_bytes(*extended)).map_err(|_| AudioError::Format)?
            }
            _ => size as usize,
        };
        if !(header_len..=rest.len()).contains(&length) {
            return Err(AudioError::Format);
        }
        match &header[4..] {
            b"moov" if movie => return Err(AudioError::Format),
            b"moov" => movie = true,
            b"moof" if pending || !movie => return Err(AudioError::Format),
            b"moof" => {
                fragmented = true;
                pending = true;
            }
            b"mdat" if length > header_len => pending = false,
            _ => {}
        }
        offset += length;
    }
    if pending || !movie {
        return Err(AudioError::Format);
    }
    if !fragmented {
        return Ok(None);
    }
    let config = AudioSpecificConfig::read(extra.ok_or(AudioError::Format)?)
        .map_err(|_| AudioError::Format)?;
    match config.object_type {
        AudioObjectType::Lc | AudioObjectType::Main | AudioObjectType::Ssr
            if config.samples > 0 && config.sample_rate > 0 =>
        {
            Ok(Some(config))
        }
        _ => Err(AudioError::Format),
    }
}
