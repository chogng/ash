//! Low-latency VideoToolbox encoder for native surfaces and packed RGBA frames.
use apple_cf::cm::CMTime;
use apple_cf::iosurface::IOSurface;
use videotoolbox::prelude::Codec;
use videotoolbox::prelude::CompressionSession;
use videotoolbox::prelude::FrameProperties;
use videotoolbox::prelude::HardwareAcceleration;
use videotoolbox::prelude::ProfileLevel;

/// Only exists when an actual hardware encoder was allocated.
pub struct HardwareEncoder {
    session: CompressionSession,
    scratch: Option<IOSurface>,
    size: (usize, usize),
    fps: i32,
    frame: i64,
    force_keyframe: bool,
}

impl HardwareEncoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate: u32) -> Option<Self> {
        if !(2..=1920).contains(&width)
            || !(2..=1080).contains(&height)
            || !(1..=120).contains(&fps)
        {
            return None;
        }
        let session = CompressionSession::builder(width as i32, height as i32, Codec::H264)
            .with_hardware_acceleration(HardwareAcceleration::Required)
            .with_low_latency_rate_control(true)
            .with_real_time(true)
            .with_allow_frame_reordering(false)
            .with_profile_level(ProfileLevel::H264ConstrainedBaselineAutoLevel)
            .with_expected_frame_rate(f64::from(fps))
            .with_average_bit_rate(i32::try_from(bitrate).ok()?)
            .with_max_keyframe_interval(fps as i32)
            .build()
            .ok()?;
        Some(Self {
            session,
            scratch: None,
            size: (width as usize, height as usize),
            fps: fps as i32,
            frame: 0,
            force_keyframe: false,
        })
    }

    /// Refresh a static screen for late viewers without re-encoding every tick.
    pub fn force_keyframe(&mut self) {
        self.force_keyframe = true;
    }

    pub fn encode_surface(&mut self, frame: &super::sck::ScreenSurface) -> Option<Vec<u8>> {
        let surface = frame.0.io_surface()?;
        self.submit(&surface)
    }

    pub fn encode(&mut self, rgba: &[u8]) -> Option<Vec<u8>> {
        let surface = match self.scratch.take() {
            Some(surface) => surface,
            None => IOSurface::create(self.size.0, self.size.1, u32::from_be_bytes(*b"BGRA"), 4)?,
        };
        {
            let row_bytes = surface.width() * 4;
            let stride = surface.bytes_per_row();
            let height = surface.height();
            if stride < row_bytes || rgba.len() != row_bytes * height {
                return None;
            }
            let mut guard = surface.lock_read_write().ok()?;
            // SAFETY: The private surface has a single writer. The preceding synchronous
            // encode has completed, and the lock is released before submitting it again.
            let bytes = unsafe { guard.as_slice_mut()? };
            for (src, dst) in rgba
                .chunks_exact(row_bytes)
                .zip(bytes.get_mut(..stride * height)?.chunks_exact_mut(stride))
            {
                for (pixel, out) in src.chunks_exact(4).zip(dst.chunks_exact_mut(4)) {
                    out.copy_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
                }
            }
        }
        let result = self.submit(&surface);
        self.scratch = Some(surface);
        result
    }

    /// Returns an Annex B access unit, repeating the codec configuration at each IDR.
    fn submit(&mut self, surface: &IOSurface) -> Option<Vec<u8>> {
        if (surface.width(), surface.height()) != self.size {
            return None;
        }
        let pts = CMTime::new(self.frame, self.fps);
        self.frame += 1;
        let properties =
            FrameProperties::new().with_force_key_frame(std::mem::take(&mut self.force_keyframe));
        let frame = self
            .session
            .encode_with_properties(surface, pts, properties)
            .ok()?;
        let description = frame.cm_sample_buffer()?.format_description()?;
        let config = description.video_parameter_sets().ok()?;
        let prefix = usize::try_from(config.nal_unit_header_length).ok()?;
        if !matches!(prefix, 1 | 2 | 4) {
            return None;
        }
        let mut annex = Vec::with_capacity(frame.data.len() + 128);
        let mut input = frame.data.as_slice();
        let mut needs_config = true;
        while !input.is_empty() {
            let (length, rest) = input.split_at_checked(prefix)?;
            let len = length
                .iter()
                .fold(0usize, |n, &b| (n << 8) | usize::from(b));
            let (nal, rest) = rest.split_at_checked(len)?;
            if nal.first()? & 31 == 5 && needs_config {
                for set in &config.parameter_sets {
                    annex.extend_from_slice(&[0, 0, 0, 1]);
                    annex.extend_from_slice(set);
                }
                needs_config = false;
            }
            annex.extend_from_slice(&[0, 0, 0, 1]);
            annex.extend_from_slice(nal);
            input = rest;
        }
        Some(annex)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a Mac with a hardware H.264 encoder"]
    fn hardware_encodes_hd_screen_frames_in_real_time() {
        for (width, height) in [(1280, 720), (1920, 1080)] {
            let mut encoder =
                HardwareEncoder::new(width, height, 30, 6_000_000).expect("hardware H.264");
            let mut input = vec![64; (width * height * 4) as usize];
            let start = std::time::Instant::now();
            for index in 0..32 {
                input[index * 8192..(index + 1) * 8192].fill(228);
                if index == 12 {
                    encoder.force_keyframe();
                }
                let bytes = encoder.encode(&input).expect("encode");
                assert!(!bytes.is_empty());
                if index == 0 || index == 12 {
                    for kind in [7, 8, 5] {
                        assert!(
                            bytes
                                .windows(5)
                                .any(|b| b[..4] == [0, 0, 0, 1] && b[4] & 31 == kind)
                        );
                    }
                }
            }
            let elapsed = start.elapsed();
            eprintln!("{width}x{height} VideoToolbox average {:?}", elapsed / 32);
            assert!(elapsed.as_secs_f64() < 32. / 30.);
        }
    }
}
