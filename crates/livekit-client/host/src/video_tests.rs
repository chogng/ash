use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;

use screen_capture::ScreenCaptureSource;
use screen_capture::mock::MockCaptureSource;

use crate::codec::VideoDecoder;
use crate::codec::VideoEncoder;
use crate::codec::{ScreenDecoder, pixels, screen_size};

#[tokio::test]
async fn test_screen_capture_frame_conversion() {
    let source = MockCaptureSource::new("test_display", 320, 240);
    let converted_count = Arc::new(AtomicUsize::new(0));
    let converted_count_clone = Arc::clone(&converted_count);

    let mut stream = source
        .start_stream(
            30,
            Box::new(move |frame| {
                assert_eq!(pixels(&frame).unwrap().len(), 320 * 240 * 4);
                converted_count_clone.fetch_add(1, Ordering::SeqCst);
            }),
        )
        .expect("mock stream should start");

    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(converted_count.load(Ordering::SeqCst) >= 2);
    stream.stop();
}

#[test]
fn invalid_capture_dimensions_and_truncated_rows_are_rejected() {
    for (width, height, stride, bytes) in [
        (0, 1, 4, 4),
        (2, 2, 4, 8),
        (2, 2, 8, 15),
        (u32::MAX, 2, 8, 16),
    ] {
        let frame = screen_capture::CapturedFrame::Rgba {
            data: vec![0; bytes].into(),
            width,
            height,
            stride,
            timestamp: Duration::ZERO,
        };
        assert!(pixels(&frame).is_none());
    }
}

#[test]
fn capture_scales_retina_and_packs_odd_padded_rows() {
    assert_eq!(screen_size(3840, 2160), (1920, 1080));
    assert_eq!(screen_size(2560, 1600), (1728, 1080));
    let frame = screen_capture::CapturedFrame::Rgba {
        data: vec![42; 16 * 3].into(),
        width: 3,
        height: 3,
        stride: 16,
        timestamp: Duration::ZERO,
    };
    assert_eq!(pixels(&frame).unwrap().len(), 16);
}

#[test]
fn software_h264_fallback_round_trips_screen_pixels_and_rotation() {
    let mut decoder = ScreenDecoder::new(true).unwrap();
    for width in [320, 640] {
        let mut encoder = VideoEncoder::software_only(width as u32, 180);
        let frame = screen_capture::CapturedFrame::Rgba {
            data: vec![48; width * 180 * 4].into(),
            width: width as u32,
            height: 180,
            stride: (width * 4) as u32,
            timestamp: Duration::ZERO,
        };
        let encoded = encoder
            .encode(&screen_capture::VideoFrame::Pixels(frame))
            .unwrap();
        let (w, h, jpeg) = decoder.decode(&encoded, 90).unwrap();
        assert_eq!((w, h), (180, width as u32));
        assert!(jpeg.starts_with(&[0xff, 0xd8]));
    }
}

#[test]
fn oversized_vp8_keyframe_is_rejected_before_decode() {
    let mut header = [0, 0, 0, 0x9d, 0x01, 0x2a, 0, 0, 0, 0];
    header[6..8].copy_from_slice(&8192u16.to_le_bytes());
    header[8..10].copy_from_slice(&8192u16.to_le_bytes());
    assert!(VideoDecoder::new().decode(&header).is_none());
}

#[test]
fn legacy_vp8_screen_frames_still_decode() {
    use oxideav_vp8::{I420Frame, KeyframeParams, Vp8InterStreamEncoder};
    let mut encoder = Vp8InterStreamEncoder::new(KeyframeParams::default(), 15).unwrap();
    let mut decoder = ScreenDecoder::new(false).unwrap();
    for value in [90, 128] {
        let luma = [value; 32 * 16];
        let frame = I420Frame::packed(32, 16, &luma, &[128; 128], &[128; 128]);
        let encoded = encoder.encode_frame(&frame).unwrap();
        let (w, h, jpeg) = decoder.decode(&encoded.bytes, 0).unwrap();
        assert_eq!((w, h), (32, 16));
        assert!(image::load_from_memory(&jpeg).is_ok());
    }
}

#[test]
fn h264_desktop_uses_chroma_and_padded_decoder_strides() {
    let mut encoder = VideoEncoder::software_only(322, 182);
    assert_eq!(encoder.fps(), 30);
    let mut decoder = ScreenDecoder::new(true).unwrap();
    let frame = screen_capture::VideoFrame::Pixels(screen_capture::CapturedFrame::Rgba {
        data: [218, 81, 34, 255].repeat(322 * 182).into(),
        width: 322,
        height: 182,
        stride: 322 * 4,
        timestamp: Duration::ZERO,
    });
    let encoded = encoder.encode(&frame).unwrap();
    let (width, height, jpeg) = decoder.decode(&encoded, 0).unwrap();
    assert_eq!((width, height), (322, 182));
    let image = image::load_from_memory(&jpeg).unwrap().into_rgb8();
    // Compare patches after both lossy codecs, including the partial bottom-right block.
    for (x, y) in [(0, 0), (160, 90), (314, 174)] {
        for (channel, expected) in [218, 81, 34].into_iter().enumerate() {
            let mut error = 0;
            for row in y..y + 8 {
                for col in x..x + 8 {
                    error += u32::from(image.get_pixel(col, row)[channel].abs_diff(expected));
                }
            }
            assert!(
                error < 8 * 8 * 10,
                "incorrect channel {channel} at ({x},{y})"
            );
        }
    }
}

#[test]
fn annex_b_recovery_requires_parameter_sets_and_an_idr() {
    use crate::codec::is_random_access;
    let mut unit = vec![0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x2a, 0, 0, 1, 0x68, 1];
    assert!(!is_random_access(&unit));
    assert!(!is_random_access(&[0, 0, 0, 1, 0x65, 1]));
    unit.extend([0, 0, 0, 1, 0x65, 1]);
    assert!(is_random_access(&unit));
}
