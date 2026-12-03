use ash_app_server_protocol::protocol::call::CallScreenFrame;
use base64::Engine;
use livekit_client::ScreenFrame;
pub(super) fn encode(frame: ScreenFrame) -> Result<CallScreenFrame, String> {
    let rgba = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba)
        .ok_or("Invalid video dimensions")?;
    let image = image::DynamicImage::ImageRgba8(rgba);
    let image = match frame.rotation {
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
    if jpeg.len() > 2 * 1024 * 1024 {
        return Err("Video frame exceeds transport limit".into());
    }
    Ok(CallScreenFrame {
        track_id: frame.track_id,
        participant_id: frame.participant_id,
        jpeg: base64::engine::general_purpose::STANDARD.encode(jpeg),
    })
}

#[cfg(test)]
#[path = "call_video_tests.rs"]
mod tests;
