use ash_app_server_protocol::protocol::call::CallScreenFrame;
use base64::Engine;
use livekit_client::ScreenFrame;
use livekit_client::ScreenImage;
pub(super) fn encode(frame: ScreenFrame) -> Result<CallScreenFrame, String> {
    let jpeg = match frame.image {
        ScreenImage::H264 {
            data,
            sequence,
            key,
        } => {
            if data.len() > 2 * 1024 * 1024
                || !matches!(frame.rotation, 0 | 90 | 180 | 270)
                || !(data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1]))
            {
                return Err("Invalid H.264 access unit".into());
            }
            return Ok(CallScreenFrame::H264 {
                track_id: frame.track_id,
                participant_id: frame.participant_id,
                h264: base64::engine::general_purpose::STANDARD.encode(data),
                sequence,
                key,
                rotation: frame.rotation,
            });
        }
        ScreenImage::Jpeg(bytes) => {
            if frame.rotation != 0
                || !(1..=1920).contains(&frame.width)
                || !(1..=1080).contains(&frame.height)
                || !bytes.starts_with(&[0xff, 0xd8])
            {
                return Err("Invalid display JPEG".into());
            }
            bytes
        }
        ScreenImage::Rgba(data) => encode_pixels(frame.width, frame.height, frame.rotation, data)?,
    };
    if jpeg.len() > 2 * 1024 * 1024 {
        return Err("Video frame exceeds transport limit".into());
    }
    Ok(CallScreenFrame::Jpeg {
        track_id: frame.track_id,
        participant_id: frame.participant_id,
        jpeg: base64::engine::general_purpose::STANDARD.encode(jpeg),
    })
}

fn encode_pixels(width: u32, height: u32, rotation: u16, data: Vec<u8>) -> Result<Vec<u8>, String> {
    let rgba = image::RgbaImage::from_raw(width, height, data).ok_or("Invalid video dimensions")?;
    let image = image::DynamicImage::ImageRgba8(rgba);
    let image = match rotation {
        90 => image.rotate90(),
        180 => image.rotate180(),
        270 => image.rotate270(),
        _ => image,
    };
    let image = if image.width() > 1920 || image.height() > 1080 {
        image.thumbnail(1920, 1080)
    } else {
        image
    };
    let image = image.to_rgb8();
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80)
        .encode_image(&image)
        .map_err(|error| error.to_string())?;
    Ok(jpeg)
}

#[cfg(test)]
#[path = "call_video_tests.rs"]
mod tests;
