use super::{AssetError, ImageType, decode_image};
use image::ImageEncoder;
use std::io::Cursor;

#[test]
fn image_grants_and_uploads_decode_the_same_oriented_pixels() {
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new(&mut jpeg);
    // Little-endian TIFF with a single Orientation=6 (90 degrees clockwise).
    encoder
        .set_exif_metadata(
            b"II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0".to_vec(),
        )
        .unwrap();
    encoder
        .encode(&[0; 18], 3, 2, image::ExtendedColorType::Rgb8)
        .unwrap();
    let (kind, decoded) = decode_image(&jpeg).unwrap();
    assert_eq!(kind, ImageType::Jpeg);
    assert_eq!((decoded.width(), decoded.height()), (2, 3));

    let mut png = Cursor::new(Vec::new());
    let pixel = image::Rgba([10, 20, 30, 64]);
    image::RgbaImage::from_pixel(2, 1, pixel)
        .write_to(&mut png, image::ImageFormat::Png)
        .unwrap();
    let (kind, decoded) = decode_image(png.get_ref()).unwrap();
    assert_eq!(kind, ImageType::Png);
    assert_eq!(*decoded.to_rgba8().get_pixel(1, 0), pixel);
}

#[test]
fn a_signature_alone_or_an_unsupported_format_cannot_authorize_an_image() {
    for bytes in [
        b"".as_slice(),
        b"GIF89a",
        b"\x89PNG\r\n\x1a\n",
        b"RIFF....WEBP",
        b"\xff\xd8\xff",
    ] {
        assert!(matches!(decode_image(bytes), Err(AssetError::InvalidImage)));
    }
}
