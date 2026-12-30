//! Pass native ScreenCaptureKit buffers to the encoder without a CPU readback.
use crate::{CaptureError, CaptureTarget, ScreenCaptureStream, VideoFrame};
use apple_cf::cv::CVPixelBuffer;
use screencapturekit::cm::SCFrameStatus;
use screencapturekit::error::SCStreamErrorCode;
use screencapturekit::prelude::*;
use screencapturekit::stream::ErrorHandler;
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

    /// Only used if hardware compression is unavailable.
    pub fn rgba(&self) -> Option<Vec<u8>> {
        let guard = self.0.lock_read_only().ok()?;
        let stride = self.0.bytes_per_row();
        let width = self.0.width();
        let height = self.0.height();
        // SAFETY: ScreenCaptureKit delivered a complete BGRA frame. We retain the
        // pixel buffer and keep its read lock for the entire lifetime of the slice.
        let data = unsafe { guard.as_slice()? }.get(..stride.checked_mul(height)?)?;
        let mut rgba = Vec::with_capacity(width * height * 4);
        for row in data.chunks_exact(stride) {
            for px in row.get(..width * 4)?.chunks_exact(4) {
                rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
            }
        }
        Some(rgba)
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
        || width % 2 != 0
        || height % 2 != 0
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
        .with_pixel_format(PixelFormat::BGRA)
        .with_queue_depth(4)
        // This is a minimum interval, not a clock. Allow up to two updates per
        // output slot so display jitter cannot discard the next useful frame.
        // The publisher retains only the latest surface and limits the send rate.
        .with_fps(fps.clamp(1, 60) * 2)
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
