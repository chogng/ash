use livekit_client::MediaError;
use openh264::OpenH264API;
use openh264::encoder::{
    BitRate, Complexity, Encoder, EncoderConfig, FrameRate, IntraFramePeriod, Profile,
    RateControlMode, UsageType,
};
use openh264::formats::{RgbaSliceU8, YUVBuffer, YUVSource};
use oxideav_vp8::Vp8DecoderState;
use screen_capture::{CapturedFrame, VideoFrame};
use std::borrow::Cow;

pub(crate) struct Planes {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) y: Vec<u8>,
    pub(crate) u: Vec<u8>,
    pub(crate) v: Vec<u8>,
}

/// The desktop displays at most 1080p. H.264 4:2:0 requires even dimensions.
pub(crate) fn screen_size(w: u32, h: u32) -> (u32, u32) {
    let scale = (1920.0 / f64::from(w)).min(1080.0 / f64::from(h)).min(1.0);
    let even = |v| ((f64::from(v) * scale).round() as u32 & !1).max(2);
    (even(w), even(h))
}

pub(crate) fn pixels(frame: &CapturedFrame) -> Option<Cow<'_, [u8]>> {
    let CapturedFrame::Rgba {
        data,
        width,
        height,
        stride,
        ..
    } = frame;
    let (w, h, stride) = (*width as usize, *height as usize, *stride as usize);
    if w == 0
        || h == 0
        || w > 8192
        || h > 8192
        || w * h > 16_777_216
        || stride < w * 4
        || data.len() < stride.checked_mul(h)?
    {
        return None;
    }
    let (width, height) = screen_size(*width, *height);
    if width as usize == w && height as usize == h && stride == w * 4 {
        return Some(Cow::Borrowed(&data[..stride * h]));
    }
    let mut packed = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height as usize {
        let row = y * h / height as usize * stride;
        for x in 0..width as usize {
            let i = row + (x * w / width as usize) * 4;
            packed.extend_from_slice(&data[i..i + 4]);
        }
    }
    Some(Cow::Owned(packed))
}

enum EncoderBackend {
    #[cfg(target_os = "macos")]
    Hardware(screen_capture::HardwareEncoder),
    Software(Box<Encoder>),
}

pub(crate) struct VideoEncoder {
    dimensions: (u32, u32),
    backend: Option<EncoderBackend>,
    fps: u32,
}

impl VideoEncoder {
    pub(crate) fn new(fps: u32) -> Self {
        Self {
            dimensions: (0, 0),
            backend: None,
            fps: fps.clamp(1, 30),
        }
    }

    #[cfg(test)]
    pub(crate) fn software_only(width: u32, height: u32) -> Self {
        let mut encoder = Self::new(15);
        encoder.dimensions = (width, height);
        encoder.backend = Some(encoder.software(4_000_000).unwrap());
        encoder
    }

    fn software(&self, bitrate: u32) -> Result<EncoderBackend, MediaError> {
        let config = EncoderConfig::new()
            .usage_type(UsageType::ScreenContentRealTime)
            .profile(Profile::Baseline)
            .complexity(Complexity::Low)
            .rate_control_mode(RateControlMode::Bitrate)
            .bitrate(BitRate::from_bps(bitrate))
            .max_frame_rate(FrameRate::from_hz(self.fps as f32))
            .intra_frame_period(IntraFramePeriod::from_num_frames(self.fps))
            .adaptive_quantization(false)
            .background_detection(false)
            .skip_frames(true);
        Encoder::with_api_config(OpenH264API::from_source(), config)
            .map(|encoder| EncoderBackend::Software(Box::new(encoder)))
            .map_err(|_| MediaError::ScreenShare)
    }

    pub(crate) fn encode(&mut self, frame: &VideoFrame) -> Result<Vec<u8>, MediaError> {
        let (width, height) = match frame {
            #[cfg(target_os = "macos")]
            VideoFrame::Surface(surface) => (surface.width(), surface.height()),
            VideoFrame::Pixels(raw) => screen_size(raw.width(), raw.height()),
        };
        let bitrate = (width * height * 2).clamp(250_000, 4_500_000);
        if self.dimensions != (width, height) {
            self.dimensions = (width, height);
            self.backend = None;
            #[cfg(target_os = "macos")]
            {
                self.backend =
                    screen_capture::HardwareEncoder::new(width, height, self.fps, bitrate)
                        .map(EncoderBackend::Hardware);
            }
        }
        #[cfg(target_os = "macos")]
        if let Some(EncoderBackend::Hardware(encoder)) = &mut self.backend {
            let encoded = match frame {
                VideoFrame::Surface(data) => encoder.encode_surface(data),
                VideoFrame::Pixels(raw) => {
                    encoder.encode(&pixels(raw).ok_or(MediaError::ScreenShare)?)
                }
            };
            if let Some(encoded) = encoded {
                return Ok(encoded);
            }
            // Start a new software stream with fresh parameter sets if VT stops accepting frames.
            self.backend = None;
        }
        if self.backend.is_none() {
            self.backend = Some(self.software(bitrate)?);
        }
        let Some(EncoderBackend::Software(encoder)) = &mut self.backend else {
            return Err(MediaError::ScreenShare);
        };
        let data = match frame {
            #[cfg(target_os = "macos")]
            VideoFrame::Surface(data) => data.rgba().map(Cow::Owned),
            VideoFrame::Pixels(raw) => pixels(raw),
        }
        .ok_or(MediaError::ScreenShare)?;
        let yuv = YUVBuffer::from_rgba8_source(RgbaSliceU8::new(
            &data,
            (width as usize, height as usize),
        ));
        encoder
            .encode(&yuv)
            .map(|bits| bits.to_vec())
            .map_err(|_| MediaError::ScreenShare)
    }
}

/// Feed H.264 planes directly to JPEG. For a 1080p screen this avoids an 8 MiB
/// RGBA allocation and two full-frame color conversions per displayed frame.
struct DesktopImage<'a>(&'a openh264::decoder::DecodedYUV<'a>);

impl jpeg_encoder::ImageBuffer for DesktopImage<'_> {
    fn get_jpeg_color_type(&self) -> jpeg_encoder::JpegColorType {
        jpeg_encoder::JpegColorType::Ycbcr
    }

    fn width(&self) -> u16 {
        self.0.dimensions().0 as u16
    }
    fn height(&self) -> u16 {
        self.0.dimensions().1 as u16
    }

    fn fill_buffers(&self, row: u16, buffers: &mut [Vec<u8>; 4]) {
        // Expand video-range I420 to the full-range samples expected by JFIF.
        let row = usize::from(row);
        let w = usize::from(self.width());
        let (y_stride, u_stride, v_stride) = self.0.strides();
        let start = row * y_stride;
        buffers[0].extend(
            self.0.y()[start..start + w]
                .iter()
                .map(|&v| (((i32::from(v) - 16) * 298 + 128) >> 8).clamp(0, 255) as u8),
        );
        for (index, plane, stride) in [(1, self.0.u(), u_stride), (2, self.0.v(), v_stride)] {
            let start = row / 2 * stride;
            for &v in &plane[start..start + w / 2] {
                let sample = (128 + (((i32::from(v) - 128) * 291 + 128) >> 8)).clamp(0, 255) as u8;
                buffers[index].push(sample);
                buffers[index].push(sample);
            }
        }
    }
}

pub(crate) enum ScreenDecoder {
    H264(openh264::decoder::Decoder),
    Vp8(VideoDecoder),
}

impl ScreenDecoder {
    pub(crate) fn new(h264: bool) -> Option<Self> {
        if h264 {
            Some(Self::H264(openh264::decoder::Decoder::new().ok()?))
        } else {
            Some(Self::Vp8(VideoDecoder::new()))
        }
    }

    pub(crate) fn decode(&mut self, encoded: &[u8], rotation: u16) -> Option<(u32, u32, Vec<u8>)> {
        let (width, height, pixels) = match self {
            Self::H264(decoder) => {
                let decoded = decoder.decode(encoded).ok()??;
                let (w, h) = decoded.dimensions();
                if w == 0 || h == 0 || w > 8192 || h > 8192 || w * h > 16_777_216 {
                    return None;
                }
                if rotation == 0 && w <= 1920 && h <= 1080 && w % 2 == 0 && h % 2 == 0 {
                    let mut jpeg = Vec::new();
                    jpeg_encoder::Encoder::new(&mut jpeg, 80)
                        .encode_image(DesktopImage(&decoded))
                        .ok()?;
                    return (jpeg.len() <= 2 * 1024 * 1024).then_some((w as u32, h as u32, jpeg));
                }
                let mut pixels = vec![0; w * h * 4];
                decoded.write_rgba8(&mut pixels);
                (w as u32, h as u32, pixels)
            }
            Self::Vp8(decoder) => {
                let planes = decoder.decode(encoded)?;
                (planes.width, planes.height, rgba(&planes))
            }
        };
        // The webview consumes JPEG. Compress once here so IPC never carries raw HD pixels.
        let image = image::RgbaImage::from_raw(width, height, pixels)?;
        let image = match rotation {
            90 => image::imageops::rotate90(&image),
            180 => image::imageops::rotate180(&image),
            270 => image::imageops::rotate270(&image),
            _ => image,
        };
        let (w, h) = image.dimensions();
        let image = if w > 1920 || h > 1080 {
            let (w, h) = screen_size(w, h);
            image::imageops::thumbnail(&image, w, h)
        } else {
            image
        };
        let (w, h) = image.dimensions();
        let mut jpeg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpeg, 80)
            .encode(&image, w as u16, h as u16, jpeg_encoder::ColorType::Rgba)
            .ok()?;
        (jpeg.len() <= 2 * 1024 * 1024).then_some((w, h, jpeg))
    }
}

pub(crate) struct VideoDecoder(Vp8DecoderState);

impl VideoDecoder {
    pub(crate) fn new() -> Self {
        Self(Vp8DecoderState::new())
    }

    pub(crate) fn decode(&mut self, encoded: &[u8]) -> Option<Planes> {
        // VP8 keyframe dimensions are untrusted and must be bounded before the decoder allocates planes.
        if encoded.first().is_some_and(|tag| tag & 1 == 0) {
            if encoded.len() < 10 || encoded[3..6] != [0x9d, 0x01, 0x2a] {
                return None;
            }
            let width = u16::from_le_bytes([encoded[6], encoded[7]]) & 0x3fff;
            let height = u16::from_le_bytes([encoded[8], encoded[9]]) & 0x3fff;
            if width == 0
                || height == 0
                || width > 8192
                || height > 8192
                || u32::from(width) * u32::from(height) > 16_777_216
            {
                return None;
            }
        }
        let decoded = self.0.decode_frame(encoded).ok()?;
        let pixels = u64::from(decoded.width) * u64::from(decoded.height);
        if decoded.width == 0
            || decoded.height == 0
            || decoded.width > 8192
            || decoded.height > 8192
            || pixels > 16_777_216
        {
            return None;
        }
        Some(Planes {
            width: decoded.width,
            height: decoded.height,
            y: decoded.y,
            u: decoded.u,
            v: decoded.v,
        })
    }
}

pub(crate) fn rgba(planes: &Planes) -> Vec<u8> {
    let width = planes.width as usize;
    let height = planes.height as usize;
    let chroma_width = width.div_ceil(2);
    let mut pixels = vec![0; width * height * 4];
    for row in 0..height {
        for col in 0..width {
            let luma = planes.y[row * width + col] as i32 - 16;
            let chroma = row / 2 * chroma_width + col / 2;
            let u = planes.u[chroma] as i32 - 128;
            let v = planes.v[chroma] as i32 - 128;
            let pixel = (row * width + col) * 4;
            pixels[pixel] = ((298 * luma + 409 * v + 128) >> 8).clamp(0, 255) as u8;
            pixels[pixel + 1] = ((298 * luma - 100 * u - 208 * v + 128) >> 8).clamp(0, 255) as u8;
            pixels[pixel + 2] = ((298 * luma + 516 * u + 128) >> 8).clamp(0, 255) as u8;
            pixels[pixel + 3] = 255;
        }
    }
    pixels
}
