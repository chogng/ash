//! Measure audio from packet timestamps or decoded sample counts.

use super::AudioError;
use super::AudioFormat;
use super::MAX_AUDIO_DURATION_MS;
use super::mp4;
use super::wav;
use std::io::Cursor;
use std::sync::Arc;
use symphonia::core::codecs::audio::well_known::CODEC_ID_AAC;
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::formats::FormatOptions;
use symphonia::core::formats::Track;
use symphonia::core::formats::TrackType;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::well_known::FORMAT_ID_ISOMP4;
use symphonia::core::formats::well_known::FORMAT_ID_MKV;
use symphonia::core::formats::well_known::FORMAT_ID_MP3;
use symphonia::core::formats::well_known::FORMAT_ID_OGG;
use symphonia::core::formats::well_known::FORMAT_ID_WAVE;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;

const MAX_AUDIO_PACKETS: usize = 1_000_000;

pub(super) fn measure_duration_ms(
    bytes: &Arc<[u8]>,
    format: AudioFormat,
) -> Result<u64, AudioError> {
    if format == AudioFormat::Wav
        && let Some(ms) = wav::streamed_duration_ms(bytes)?
    {
        return Ok(ms);
    }
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes.clone())), Default::default());
    let mut hint = Hint::new();
    hint.mime_type(format.mime_type());
    let mut reader = symphonia::default::get_probe()
        .probe(
            &hint,
            source,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|error| AudioError::Container(error.to_string()))?;
    let expected = match format {
        AudioFormat::Wav => FORMAT_ID_WAVE,
        AudioFormat::Mp3 => FORMAT_ID_MP3,
        AudioFormat::M4a => FORMAT_ID_ISOMP4,
        AudioFormat::WebM => FORMAT_ID_MKV,
        AudioFormat::Ogg => FORMAT_ID_OGG,
    };
    if reader.format_info().format != expected {
        return Err(AudioError::Format);
    }
    if reader.tracks().len() != 1 {
        return Err(AudioError::Duration);
    }
    let track = reader
        .default_track(TrackType::Audio)
        .ok_or(AudioError::Duration)?;
    let source = duration_source(bytes, format, track)?;
    let track_id = track.id;
    let time_base = track.time_base.ok_or(AudioError::Duration)?;
    let start = i128::from(track.start_ts.get());
    let mut ticks = 0u128;
    let (scale, rate) = match source {
        DurationSource::PacketTimestamps => (time_base.numer.get(), time_base.denom.get()),
        DurationSource::Opus => (1, 48_000),
        DurationSource::Aac { rate, .. } => (1, rate),
    };
    let mut packets = 0;
    while let Some(packet) = reader
        .next_packet()
        .map_err(|error| AudioError::Container(error.to_string()))?
    {
        packets += 1;
        if packets > MAX_AUDIO_PACKETS || packet.track_id != track_id {
            return Err(AudioError::Duration);
        }
        match source {
            DurationSource::Opus => ticks += u128::from(opus_packet_samples(&packet.data)?),
            DurationSource::Aac { samples, .. } => ticks += u128::from(samples),
            DurationSource::PacketTimestamps => {
                let end = i128::from(packet.pts.get()) + i128::from(packet.dur.get());
                ticks = ticks.max((end - start).max(0) as u128);
            }
        }
        if ticks * u128::from(scale) * 1000 > u128::from(MAX_AUDIO_DURATION_MS) * u128::from(rate) {
            return Err(AudioError::Duration);
        }
    }
    let duration_ms = (ticks * u128::from(scale) * 1000).div_ceil(u128::from(rate));
    u64::try_from(duration_ms).map_err(|_| AudioError::Duration)
}

enum DurationSource {
    PacketTimestamps,
    Opus,
    Aac { samples: u64, rate: u32 },
}

fn duration_source(
    bytes: &[u8],
    format: AudioFormat,
    track: &Track,
) -> Result<DurationSource, AudioError> {
    let codec = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio());
    Ok(match (format, codec) {
        (AudioFormat::WebM, Some(params)) if params.codec == CODEC_ID_OPUS => DurationSource::Opus,
        (AudioFormat::M4a, Some(params)) if params.codec == CODEC_ID_AAC => {
            match mp4::fragmented_aac_config(bytes, params.extra_data.as_deref())? {
                Some(config) => DurationSource::Aac {
                    samples: config.samples as u64,
                    rate: config.sample_rate,
                },
                None => DurationSource::PacketTimestamps,
            }
        }
        _ => DurationSource::PacketTimestamps,
    })
}

// RFC 6716 §3.1 and §3.2.5. Opus durations use a 48 kHz clock regardless of input rate.
pub(super) fn opus_packet_samples(data: &[u8]) -> Result<u32, AudioError> {
    let (&toc, rest) = data.split_first().ok_or(AudioError::Format)?;
    let config = usize::from(toc >> 3);
    let samples = match config {
        0..=11 => [480, 960, 1920, 2880][config % 4],
        12..=15 => [480, 960][config % 2],
        _ => [120, 240, 480, 960][config % 4],
    };
    let frames = match toc & 3 {
        0 => 1,
        3 => u32::from(rest.first().ok_or(AudioError::Format)? & 63),
        _ => 2,
    };
    match frames * samples {
        total @ 1..=5760 => Ok(total),
        _ => Err(AudioError::Format),
    }
}
