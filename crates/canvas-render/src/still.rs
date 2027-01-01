//! Native stills accept a resolved scene and immutable, decoded image versions.
//! The extension and the saved document host share these pixel operations.
use crate::{Frame, IntSize, Pixmap, Renderer, Scene, premultiply};
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use image::ImageDecoder;
use image::ImageEncoder;
use std::collections::HashMap;
use std::io::Cursor;

pub fn decode(bytes: &[u8]) -> Result<Pixmap> {
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(32768);
    limits.max_image_height = Some(32768);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder()?;
    let orientation = decoder.orientation()?;
    let mut decoded = image::DynamicImage::from_decoder(decoder)?;
    decoded.apply_orientation(orientation);
    let rgba = decoded.into_rgba8();
    let size = IntSize::from_wh(rgba.width(), rgba.height()).context("Invalid image dimensions")?;
    let mut pixels = rgba.into_raw();
    premultiply(&mut pixels);
    Pixmap::from_vec(pixels, size).context("Invalid image pixels")
}

pub fn validate_size(width: u32, height: u32) -> Result<()> {
    ensure!(
        (1..=16384).contains(&width)
            && (1..=16384).contains(&height)
            && u64::from(width) * u64::from(height) <= 32 * 1024 * 1024,
        "Invalid still size"
    );
    Ok(())
}

pub fn draw(
    scene: Scene,
    width: u32,
    height: u32,
    images: &HashMap<String, Pixmap>,
    background: Option<&str>,
) -> Result<Pixmap> {
    validate_size(width, height)?;
    let mut renderer = Renderer::new(scene, width, height)?;
    renderer.render(
        &Frame {
            time: 0.,
            images,
            videos: &HashMap::new(),
        },
        background,
    )?;
    Ok(renderer.into_target())
}

/// Consume the final surface so PNG encoding can demultiply in place. A 32 MP
/// image otherwise needs a second 128 MiB RGBA buffer before compression starts.
pub fn write_png(pixmap: Pixmap, writer: impl std::io::Write) -> Result<()> {
    let (width, height) = (pixmap.width(), pixmap.height());
    image::codecs::png::PngEncoder::new(writer).write_image(
        &pixmap.take_demultiplied(),
        width,
        height,
        image::ExtendedColorType::Rgba8,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn streamed_png_preserves_straight_alpha_pixels() {
        let mut bitmap = crate::Pixmap::new(3, 1).unwrap();
        bitmap
            .data_mut()
            .copy_from_slice(&[0, 0, 0, 0, 41, 85, 120, 128, 23, 45, 251, 255]);
        let reference = image::load_from_memory(&bitmap.encode_png().unwrap())
            .unwrap()
            .into_rgba8();
        let mut output = vec![];
        super::write_png(bitmap, &mut output).unwrap();
        assert_eq!(
            image::load_from_memory(&output).unwrap().into_rgba8(),
            reference
        );
    }
}
