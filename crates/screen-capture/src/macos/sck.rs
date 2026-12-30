//! Pass native ScreenCaptureKit buffers to the encoder without a CPU readback.
use crate::{CaptureError, CaptureTarget, ScreenCaptureStream, VideoFrame};
use apple_cf::cv::CVPixelBuffer;
use screencapturekit::cm::SCFrameStatus;
use screencapturekit::error::SCStreamErrorCode;
use screencapturekit::prelude::*;
use screencapturekit::stream::ErrorHandler;
use screencapturekit::stream::configuration::color_matrix;
use std::sync::{Arc, Mutex};

pub struct ScreenSurface(pub(super) CVPixelBuffer);

impl std::fmt::Debug for ScreenSurface {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ScreenSurface")
            .field("width", &self.width())
            .field("height", &self.height())
            .finish()
    }
}

impl ScreenSurface {
    pub fn width(&self) -> u32 {
        self.0.width() as u32
    }
    pub fn height(&self) -> u32 {
        self.0.height() as u32
    }

    /// Only read back the two planes when the hardware encoder is unavailable.
    pub fn i420(&self) -> Option<Vec<u8>> {
        if self.0.pixel_format() != u32::from_be_bytes(*b"420v") || self.0.plane_count() != 2 {
            return None;
        }
        let guard = self.0.lock_read_only().ok()?;
        // SAFETY: ScreenCaptureKit has finished writing this retained surface.
        // Both plane slices are copied while the buffer's read lock is held.
        unsafe {
            crate::nv12::to_i420(
                self.0.width(),
                self.0.height(),
                guard.plane_data(0)?,
                guard.bytes_per_row_of_plane(0),
                guard.plane_data(1)?,
                guard.bytes_per_row_of_plane(1),
            )
        }
    }
}

struct Stream {
    stream: Option<SCStream>,
    failure: Arc<Mutex<Option<SCError>>>,
}

impl ScreenCaptureStream for Stream {
    fn stop(&mut self) {
        if let Some(stream) = self.stream.take() {
            let _ = stream.stop_capture();
        }
    }

    fn is_active(&self) -> bool {
        self.stream.is_some() && self.failure.lock().is_ok_and(|err| err.is_none())
    }

    fn error(&self) -> Option<String> {
        match self.failure.lock().ok()?.as_ref()? {
            SCError::SCStreamError {
                code: SCStreamErrorCode::NoCaptureSource | SCStreamErrorCode::UserStopped,
                ..
            } => None,
            error => Some(error.to_string()),
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.stop();
    }
}

pub(super) fn start(
    target: CaptureTarget,
    fps: u32,
    (width, height): (u32, u32),
    on_frame: Box<dyn Fn(VideoFrame) + Send + Sync>,
) -> Result<Box<dyn ScreenCaptureStream>, CaptureError> {
    if !(2..=1920).contains(&width)
        || !(2..=1080).contains(&height)
        || !width.is_multiple_of(2)
        || !height.is_multiple_of(2)
    {
        return Err(CaptureError::Backend("Invalid video size".to_owned()));
    }
    let backend = |e: SCError| CaptureError::Backend(e.to_string());
    let content = SCShareableContent::get().map_err(backend)?;
    let filter = match target {
        CaptureTarget::Display(info) => {
            let display = content
                .displays()
                .into_iter()
                .find(|d| d.display_id().to_string() == info.id)
                .ok_or(CaptureError::NotFound(info.id))?;
            SCContentFilter::create()
                .with_display(&display)
                .with_excluding_windows(&[])
                .build()
        }
        CaptureTarget::Window(info) => {
            let window = content
                .windows()
                .into_iter()
                .find(|w| w.window_id().to_string() == info.id)
                .ok_or(CaptureError::NotFound(info.id))?;
            SCContentFilter::create().with_window(&window).build()
        }
    }
    .map_err(backend)?;
    let config = SCStreamConfiguration::new()
        .with_width(width)
        .with_height(height)
        // Capture directly in the bi-planar format consumed by the H.264 encoder.
        .with_pixel_format(PixelFormat::YCbCr_420v)
        .with_color_matrix(color_matrix::ITU_R_709_2)
        .map_err(|e| CaptureError::Backend(e.to_string()))?
        .with_queue_depth(4)
        // Above 60 fps let WindowServer deliver every new surface. The sender
        // samples the latest one on its own clock, without a second 120 Hz timer.
        .with_fps(if fps > 60 { 0 } else { fps.max(1) * 2 })
        .with_shows_cursor(true);
    let failure = Arc::new(Mutex::new(None));
    let error = failure.clone();
    let delegate = ErrorHandler::new(move |e| {
        if let Ok(mut message) = error.lock() {
            *message = Some(e);
        }
    });
    let mut stream = SCStream::new_with_delegate(&filter, &config, delegate).map_err(backend)?;

    stream
        .add_output_handler(
            move |sample: CMSampleBuffer, _| {
                if sample
                    .frame_status()
                    .is_some_and(SCFrameStatus::has_content)
                    && let Some(buffer) = sample.pixel_buffer()
                    && buffer.width() == width as usize
                    && buffer.height() == height as usize
                {
                    on_frame(VideoFrame::Surface(Arc::new(ScreenSurface(buffer))));
                }
            },
            SCStreamOutputType::Screen,
        )
        .map_err(backend)?;
    stream.start_capture().map_err(backend)?;
    Ok(Box::new(Stream {
        stream: Some(stream),
        failure,
    }))
}
