//! Pipe writers use an unknown data size when they cannot seek back to finalize a WAV.

use super::AudioError;
use symphonia::core::io::BufReader;
use symphonia::core::io::ReadBytes;

pub(super) fn streamed_duration_ms(bytes: &[u8]) -> Result<Option<u64>, AudioError> {
    if !bytes.starts_with(b"RIFF") || bytes.get(8..12) != Some(b"WAVE") {
        return Ok(None);
    }
    let mut chunks = &bytes[12..];
    let mut fmt = None;
    while let Some(header) = chunks.first_chunk::<8>() {
        let size = u32::from_le_bytes(header[4..].try_into().unwrap());
        chunks = &chunks[8..];
        if &header[..4] == b"data" {
            if size != u32::MAX {
                return Ok(None);
            }
            let riff = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
            if riff != u32::MAX && riff as usize != bytes.len() - 8 {
                return Err(AudioError::Format);
            }
            return pcm_duration(fmt.ok_or(AudioError::Format)?, chunks.len()).map(Some);
        }
        let Some((body, tail)) = chunks.split_at_checked(size as usize) else {
            break;
        };
        if &header[..4] == b"fmt " && fmt.replace(body).is_some() {
            return Err(AudioError::Format);
        }
        chunks = tail.get((size & 1) as usize..).unwrap_or_default();
    }
    Ok(None)
}

fn pcm_duration(fmt: &[u8], length: usize) -> Result<u64, AudioError> {
    let mut fields = BufReader::new(fmt);
    let mut tag = fields.read_u16().map_err(|_| AudioError::Format)?;
    let channels = fields.read_u16().map_err(|_| AudioError::Format)?;
    let rate = fields.read_u32().map_err(|_| AudioError::Format)?;
    let byte_rate = fields.read_u32().map_err(|_| AudioError::Format)?;
    let stride = fields.read_u16().map_err(|_| AudioError::Format)?;
    let bits = fields.read_u16().map_err(|_| AudioError::Format)?;
    if tag == 0xfffe {
        let guid = fmt.get(24..40).ok_or(AudioError::Format)?;
        if guid[2..] != [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71] {
            return Err(AudioError::Format);
        }
        tag = u16::from_le_bytes([guid[0], guid[1]]);
    }
    if !matches!((tag, bits), (1, 1..=32) | (3, 32 | 64))
        || stride == 0
        || byte_rate == 0
        || channels.checked_mul(bits.div_ceil(8)) != Some(stride)
        || rate.checked_mul(u32::from(stride)) != Some(byte_rate)
        || !length.is_multiple_of(usize::from(stride))
    {
        return Err(AudioError::Format);
    }
    Ok((length as u64 * 1000).div_ceil(u64::from(byte_rate)))
}
