//! Scale the WGC frame and convert BGRA to NV12 in one D3D11 video processor pass.
//! No borrowed WGC texture may outlive the frame that supplied it.
use super::Capture;
use std::mem::ManuallyDrop;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::core::Interface;

#[derive(Debug)]
pub struct ScreenSurface {
    pub(super) texture: ID3D11Texture2D,
    pub(super) device: ID3D11Device,
    size: (u32, u32),
}

impl ScreenSurface {
    pub fn width(&self) -> u32 {
        self.size.0
    }
    pub fn height(&self) -> u32 {
        self.size.1
    }

    /// Software-only fallback. The video processor has already scaled and converted the frame.
    pub fn i420(&self) -> Option<Vec<u8>> {
        let bytes = self.read_nv12()?;
        let (width, height) = (self.width() as usize, self.height() as usize);
        let (y, uv) = bytes.split_at_checked(width * height)?;
        crate::nv12::to_i420(width, height, y, width, uv, width)
    }

    /// For transforms that accept NV12 in system memory but cannot share a DXGI device.
    pub(super) fn read_nv12(&self) -> Option<Vec<u8>> {
        let width = self.width() as usize;
        let rows = self.height() as usize * 3 / 2;
        // SAFETY: The processor allocates an even-sized, single-subresource NV12
        // texture. Both planes use RowPitch. Keep the staging resource mapped
        // until both planes have been copied, including on invalid pitch.
        unsafe {
            let context = self.device.GetImmediateContext().ok()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            self.texture.GetDesc(&mut desc);
            desc.Usage = D3D11_USAGE_STAGING;
            desc.BindFlags = 0;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut staging = None;
            self.device
                .CreateTexture2D(&desc, None, Some(&mut staging))
                .ok()?;
            let staging = staging?;
            context.CopyResource(&staging, &self.texture);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .ok()?;
            let pitch = mapped.RowPitch as usize;
            let bytes =
                (!mapped.pData.is_null() && pitch >= width && pitch <= isize::MAX as usize / rows)
                    .then(|| {
                        let mut data = Vec::with_capacity(width * rows);
                        for i in 0..rows {
                            let row = mapped.pData.cast::<u8>().add(i * pitch);
                            data.extend_from_slice(std::slice::from_raw_parts(row, width));
                        }
                        data
                    });
            context.Unmap(&staging, 0);
            bytes
        }
    }
}

pub(super) struct Converter {
    limit: (u32, u32),
    fps: u32,
    size: Option<(u32, u32)>,
    processor: Option<Processor>,
}

impl Converter {
    pub(super) fn new(limit: (u32, u32), fps: u32) -> Self {
        Self {
            limit,
            fps,
            size: None,
            processor: None,
        }
    }

    pub(super) fn convert(
        &mut self,
        capture: &Capture,
        texture: &ID3D11Texture2D,
        desc: &D3D11_TEXTURE2D_DESC,
    ) -> Option<ScreenSurface> {
        let size = (capture.size.Width as u32, capture.size.Height as u32);
        if self.size != Some(size) {
            self.size = Some(size);
            self.processor = Processor::new(
                &capture.device,
                &capture.context,
                size,
                self.limit,
                self.fps,
            );
        }
        let processor = self.processor.as_mut()?;
        if desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM || desc.SampleDesc.Count != 1 {
            return None;
        }
        let surface = processor.blit(&capture.device, texture);
        if surface.is_none() {
            // Do not keep allocating a failed video processor on every frame.
            self.processor = None;
        }
        surface
    }
}

struct Processor {
    video: ID3D11VideoDevice,
    context: ID3D11VideoContext1,
    formats: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    output: (u32, u32),
    index: u32,
    scratch: Option<(ID3D11Texture2D, ID3D11VideoProcessorInputView)>,
}

impl Processor {
    fn new(
        device: &ID3D11Device,
        context: &ID3D11DeviceContext,
        input: (u32, u32),
        limit: (u32, u32),
        fps: u32,
    ) -> Option<Self> {
        let (w, h) = input;
        if w == 0 || h == 0 || !(2..=1920).contains(&limit.0) || !(2..=1080).contains(&limit.1) {
            return None;
        }
        let scale = (limit.0 as f64 / w as f64)
            .min(limit.1 as f64 / h as f64)
            .min(1.);
        let even = |v: u32| ((f64::from(v) * scale).round() as u32 & !1).max(2);
        let output = (even(w), even(h));
        let video: ID3D11VideoDevice = device.cast().ok()?;
        let guard: ID3D11Multithread = context.cast().ok()?;
        let context: ID3D11VideoContext1 = context.cast().ok()?;
        let rate = DXGI_RATIONAL {
            Numerator: fps,
            Denominator: 1,
        };
        // SAFETY: All interfaces belong to the WGC device. Enable runtime
        // synchronization before sharing the device with the encoder's MTA.
        unsafe {
            let _ = guard.SetMultithreadProtected(true);
            if !guard.GetMultithreadProtected().as_bool() {
                return None;
            }
            let formats = video
                .CreateVideoProcessorEnumerator(&D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                    InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                    InputFrameRate: rate,
                    InputWidth: w,
                    InputHeight: h,
                    OutputFrameRate: rate,
                    OutputWidth: output.0,
                    OutputHeight: output.1,
                    Usage: D3D11_VIDEO_USAGE_OPTIMAL_SPEED,
                })
                .ok()?;
            if formats
                .CheckVideoProcessorFormat(DXGI_FORMAT_B8G8R8A8_UNORM)
                .ok()?
                & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT.0 as u32
                == 0
                || formats.CheckVideoProcessorFormat(DXGI_FORMAT_NV12).ok()?
                    & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0 as u32
                    == 0
            {
                return None;
            }
            let processor = video.CreateVideoProcessor(&formats, 0).ok()?;
            let rect = RECT {
                left: 0,
                top: 0,
                right: w as i32,
                bottom: h as i32,
            };
            context.VideoProcessorSetStreamSourceRect(&processor, 0, true, Some(&rect));
            let destination = RECT {
                left: 0,
                top: 0,
                right: output.0 as i32,
                bottom: output.1 as i32,
            };
            context.VideoProcessorSetStreamDestRect(&processor, 0, true, Some(&destination));
            context.VideoProcessorSetOutputTargetRect(&processor, true, Some(&destination));
            context.VideoProcessorSetStreamFrameFormat(
                &processor,
                0,
                D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            );
            context.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            context.VideoProcessorSetStreamColorSpace1(
                &processor,
                0,
                DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            );
            context.VideoProcessorSetOutputColorSpace1(
                &processor,
                DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709,
            );
            Some(Self {
                video,
                context,
                formats,
                processor,
                output,
                index: 0,
                scratch: None,
            })
        }
    }

    fn blit(&mut self, device: &ID3D11Device, texture: &ID3D11Texture2D) -> Option<ScreenSurface> {
        // SAFETY: The source is live until the blit has been submitted. Every
        // output owns its storage because the MFT can retain an input sample.
        unsafe {
            let view = |source: &ID3D11Texture2D| {
                let mut input = None;
                self.video
                    .CreateVideoProcessorInputView(
                        source,
                        &self.formats,
                        &D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                            ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                            ..Default::default()
                        },
                        Some(&mut input),
                    )
                    .ok()?;
                input
            };
            let direct = if self.scratch.is_none() {
                view(texture)
            } else {
                None
            };
            let input = if let Some(input) = direct {
                input
            } else {
                // Some WGC drivers only expose shader-resource textures. Stay
                // on the GPU and reuse a video-compatible copy in that case.
                if self.scratch.is_none() {
                    let mut desc = D3D11_TEXTURE2D_DESC::default();
                    texture.GetDesc(&mut desc);
                    desc.BindFlags = D3D11_BIND_RENDER_TARGET.0 as u32;
                    desc.MiscFlags = 0;
                    desc.Usage = D3D11_USAGE_DEFAULT;
                    desc.CPUAccessFlags = 0;
                    let mut copy = None;
                    device.CreateTexture2D(&desc, None, Some(&mut copy)).ok()?;
                    let copy = copy?;
                    let input = view(&copy)?;
                    self.scratch = Some((copy, input));
                }
                let (copy, input) = self.scratch.as_ref()?;
                device
                    .GetImmediateContext()
                    .ok()?
                    .CopyResource(copy, texture);
                input.clone()
            };
            let mut target = None;
            device
                .CreateTexture2D(
                    &D3D11_TEXTURE2D_DESC {
                        Width: self.output.0,
                        Height: self.output.1,
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: DXGI_FORMAT_NV12,
                        SampleDesc: DXGI_SAMPLE_DESC {
                            Count: 1,
                            Quality: 0,
                        },
                        Usage: D3D11_USAGE_DEFAULT,
                        BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                        ..Default::default()
                    },
                    None,
                    Some(&mut target),
                )
                .ok()?;
            let target = target?;
            let mut output = None;
            self.video
                .CreateVideoProcessorOutputView(
                    &target,
                    &self.formats,
                    &D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                        ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                        ..Default::default()
                    },
                    Some(&mut output),
                )
                .ok()?;
            let output = output?;
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: ManuallyDrop::new(Some(input)),
                ..Default::default()
            };
            let result = self.context.VideoProcessorBlt(
                &self.processor,
                &output,
                self.index,
                std::slice::from_ref(&stream),
            );
            ManuallyDrop::drop(&mut stream.pInputSurface);
            result.ok()?;
            self.index = self.index.wrapping_add(1);
            Some(ScreenSurface {
                texture: target,
                device: device.clone(),
                size: self.output,
            })
        }
    }
}

#[cfg(test)]
pub(super) fn test_surface() -> ScreenSurface {
    let (device, context) = super::create_device().expect("D3D11 device");
    let mut processor = Processor::new(&device, &context, (1920, 1080), (1280, 720), 60)
        .expect("D3D11 video processor");
    let mut source = None;
    let red = [0u8, 0, 255, 255].repeat(1920 * 1080);
    // SAFETY: A single BGRA mip is supplied in full, with exactly 1920 pixels per row.
    unsafe {
        device
            .CreateTexture2D(
                &D3D11_TEXTURE2D_DESC {
                    Width: 1920,
                    Height: 1080,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC {
                        Count: 1,
                        Quality: 0,
                    },
                    Usage: D3D11_USAGE_DEFAULT,
                    BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                    ..Default::default()
                },
                Some(&D3D11_SUBRESOURCE_DATA {
                    pSysMem: red.as_ptr().cast(),
                    SysMemPitch: 1920 * 4,
                    SysMemSlicePitch: 0,
                }),
                Some(&mut source),
            )
            .unwrap();
    }
    processor
        .blit(&device, &source.unwrap())
        .expect("BGRA to NV12")
}
