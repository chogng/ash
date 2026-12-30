//! Low latency hardware H.264 transforms stay on their own MTA thread.
//! Only owned D3D11 textures or byte buffers cross threads. A stalled transform
//! returns control to the software encoder without blocking room shutdown.
use super::video::ScreenSurface;
use std::mem::ManuallyDrop;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::core::{GUID, Interface, Result};

enum Input {
    Memory(Vec<u8>),
    Surface(Arc<ScreenSurface>),
}

pub struct HardwareEncoder {
    size: (u32, u32),
    key: bool,
    input: mpsc::SyncSender<(Input, bool)>,
    output: mpsc::Receiver<Vec<u8>>,
}

impl HardwareEncoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate: u32) -> Option<Self> {
        Self::start(width, height, fps, bitrate, None)
    }

    pub fn for_surface(surface: &ScreenSurface, fps: u32, bitrate: u32) -> Option<Self> {
        Self::start(
            surface.width(),
            surface.height(),
            fps,
            bitrate,
            Some(surface.device.clone()),
        )
    }

    fn start(
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
        device: Option<ID3D11Device>,
    ) -> Option<Self> {
        if !(2..=1920).contains(&width)
            || !(2..=1080).contains(&height)
            || !width.is_multiple_of(2)
            || !height.is_multiple_of(2)
            || !(1..=120).contains(&fps)
        {
            return None;
        }
        let (input, frames) = mpsc::sync_channel::<(Input, bool)>(1);
        let (results, output) = mpsc::sync_channel(1);
        let (ready, started) = mpsc::sync_channel(1);
        thread::Builder::new()
            .name("screen-h264".into())
            .spawn(move || {
                let Ok(_apartment) = super::Apartment::new() else {
                    return;
                };
                let Some(_platform) = Platform::start() else {
                    return;
                };
                let open_memory = || Native::open(width, height, fps, bitrate, None);
                let Some(mut encoder) = device
                    .as_ref()
                    .and_then(|d| Native::open(width, height, fps, bitrate, Some(d)))
                    .or_else(open_memory)
                else {
                    return;
                };
                if ready.send(()).is_err() {
                    return;
                }
                for (frame, key) in frames {
                    let bytes = match encoder.encode(&frame, key) {
                        Some(bytes) => bytes,
                        None if encoder.manager.is_some() => {
                            // A driver may accept the device manager and reject its first texture.
                            // Retry the very same picture on a fresh memory-input transform.
                            drop(encoder);
                            let Some(memory) = open_memory() else {
                                break;
                            };
                            encoder = memory;
                            let Some(bytes) = encoder.encode(&frame, true) else {
                                break;
                            };
                            bytes
                        }
                        None => break,
                    };
                    if results.send(bytes).is_err() {
                        break;
                    }
                }
            })
            .ok()?;
        started.recv_timeout(Duration::from_secs(2)).ok()?;
        Some(Self {
            size: (width, height),
            key: true,
            input,
            output,
        })
    }

    pub fn force_keyframe(&mut self) {
        self.key = true;
    }

    pub fn encode_i420(&mut self, y: &[u8], u: &[u8], v: &[u8]) -> Option<Vec<u8>> {
        let pixels = (self.size.0 * self.size.1) as usize;
        if y.len() != pixels || u.len() != pixels / 4 || v.len() != pixels / 4 {
            return None;
        }
        let mut nv12 = Vec::with_capacity(pixels * 3 / 2);
        nv12.extend_from_slice(y);
        for (&cb, &cr) in u.iter().zip(v) {
            nv12.extend_from_slice(&[cb, cr]);
        }
        self.submit(Input::Memory(nv12))
    }

    pub fn encode_surface(&mut self, data: &Arc<ScreenSurface>) -> Option<Vec<u8>> {
        if (data.width(), data.height()) != self.size {
            return None;
        }
        self.submit(Input::Surface(data.clone()))
    }

    fn submit(&mut self, data: Input) -> Option<Vec<u8>> {
        self.input
            .try_send((data, std::mem::take(&mut self.key)))
            .ok()?;
        self.output.recv_timeout(Duration::from_millis(600)).ok()
    }
}

struct Platform;
impl Platform {
    fn start() -> Option<Self> {
        // SAFETY: The caller has initialized a dedicated MTA for the lifetime of this guard.
        unsafe { MFStartup(MF_VERSION, MFSTARTUP_LITE) }.ok()?;
        Some(Self)
    }
}
impl Drop for Platform {
    fn drop(&mut self) {
        let _ = unsafe { MFShutdown() };
    }
}

fn hardware() -> Option<Vec<IMFActivate>> {
    let input = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_NV12,
    };
    let output = MFT_REGISTER_TYPE_INFO {
        guidMajorType: MFMediaType_Video,
        guidSubtype: MFVideoFormat_H264,
    };
    let mut array = std::ptr::null_mut();
    let mut count = 0;
    // SAFETY: MF owns the allocation until enumeration succeeds. Move out every
    // returned interface before freeing only the pointer array with CoTaskMemFree.
    unsafe {
        MFTEnumEx(
            MFT_CATEGORY_VIDEO_ENCODER,
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
            Some(&input),
            Some(&output),
            &mut array,
            &mut count,
        )
        .ok()?;
        if array.is_null() {
            return None;
        }
        let devices = (0..count as usize)
            .filter_map(|i| array.add(i).read())
            .collect();
        CoTaskMemFree(Some(array.cast()));
        Some(devices)
    }
}

fn media_type(format: &GUID, width: u32, height: u32, fps: u32) -> Result<IMFMediaType> {
    let pair = |a: u32, b: u32| (u64::from(a) << 32) | u64::from(b);
    // SAFETY: All attributes are set on a new media type within the active MTA.
    unsafe {
        let t = MFCreateMediaType()?;
        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        t.SetGUID(&MF_MT_SUBTYPE, format)?;
        t.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
        t.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
        t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
        t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        Ok(t)
    }
}

struct Native {
    device: IMFActivate,
    transform: IMFTransform,
    events: IMFMediaEventGenerator,
    codec: ICodecAPI,
    manager: Option<IMFDXGIDeviceManager>,
    credits: u32,
    duration: i64,
    pts: i64,
}

impl Drop for Native {
    fn drop(&mut self) {
        // SAFETY: Only the MTA worker uses the transform, all samples are released.
        unsafe {
            let _ = self.transform.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
            let _ = self
                .transform
                .ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
            let _ = self.device.ShutdownObject();
        }
    }
}

impl Native {
    fn open(
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
        gpu: Option<&ID3D11Device>,
    ) -> Option<Self> {
        let input = media_type(&MFVideoFormat_NV12, width, height, fps).ok()?;
        let output = media_type(&MFVideoFormat_H264, width, height, fps).ok()?;
        // SAFETY: These types and activations are owned by this MTA.
        unsafe {
            output.SetUINT32(&MF_MT_AVG_BITRATE, bitrate).ok()?;
            output
                .SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Base.0 as u32)
                .ok()?;
            for device in hardware()? {
                let try_device = || -> Result<Self> {
                    let transform = device.ActivateObject::<IMFTransform>()?;
                    let attributes = transform.GetAttributes()?;
                    attributes.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
                    let _ = attributes.SetUINT32(&MF_LOW_LATENCY, 1);
                    let manager = if let Some(gpu) = gpu {
                        if attributes.GetUINT32(&MF_SA_D3D11_AWARE)? == 0 {
                            return Err(windows::Win32::Foundation::E_NOINTERFACE.into());
                        }
                        let mut token = 0;
                        let mut manager = None;
                        MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
                        let manager = manager.ok_or(windows::Win32::Foundation::E_POINTER)?;
                        manager.ResetDevice(gpu, token)?;
                        transform.ProcessMessage(
                            MFT_MESSAGE_SET_D3D_MANAGER,
                            manager.as_raw() as usize,
                        )?;
                        Some(manager)
                    } else {
                        None
                    };
                    let codec = transform.cast::<ICodecAPI>()?;
                    let _ = codec.SetValue(&CODECAPI_AVLowLatencyMode, &true.into());
                    let _ = codec.SetValue(&CODECAPI_AVEncMPVGOPSize, &fps.into());
                    transform.SetOutputType(0, &output, 0)?;
                    transform.SetInputType(0, &input, 0)?;
                    let events = transform.cast()?;
                    transform.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
                    transform.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
                    Ok(Self {
                        device: device.clone(),
                        transform,
                        events,
                        codec,
                        manager,
                        credits: 0,
                        duration: 10_000_000 / i64::from(fps),
                        pts: 0,
                    })
                };
                if let Ok(encoder) = try_device() {
                    return Some(encoder);
                }
                let _ = device.ShutdownObject();
            }
        }
        None
    }

    fn wait(&mut self, output: bool) -> Option<()> {
        let until = Instant::now() + Duration::from_millis(250);
        while Instant::now() < until {
            if !output && self.credits > 0 {
                self.credits -= 1;
                return Some(());
            }
            // SAFETY: GetEvent transfers one event to this MTA and never blocks.
            unsafe {
                let event = match self.events.GetEvent(MF_EVENT_FLAG_NO_WAIT) {
                    Ok(event) => event,
                    Err(e) if e.code() == MF_E_NO_EVENTS_AVAILABLE => {
                        thread::sleep(Duration::from_micros(250));
                        continue;
                    }
                    _ => return None,
                };
                event.GetStatus().ok()?.ok().ok()?;
                let kind = MF_EVENT_TYPE(event.GetType().ok()? as i32);
                if kind == METransformNeedInput {
                    self.credits = self.credits.checked_add(1)?;
                } else if kind == METransformHaveOutput {
                    return output.then_some(());
                } else if kind == MEError {
                    return None;
                }
            }
        }
        None
    }

    fn memory_buffer(nv12: &[u8]) -> Option<IMFMediaBuffer> {
        // SAFETY: The buffer is sized exactly for this frame and unlocked before use.
        unsafe {
            let len = u32::try_from(nv12.len()).ok()?;
            let buffer = MFCreateMemoryBuffer(len).ok()?;
            let mut dst = std::ptr::null_mut();
            buffer.Lock(&mut dst, None, None).ok()?;
            std::ptr::copy_nonoverlapping(nv12.as_ptr(), dst, nv12.len());
            buffer.Unlock().ok()?;
            buffer.SetCurrentLength(len).ok()?;
            Some(buffer)
        }
    }

    fn encode(&mut self, frame: &Input, key: bool) -> Option<Vec<u8>> {
        self.wait(false)?;
        // SAFETY: The device manager stays alive for the session. MF holds a
        // reference to the submitted texture. Its sole subresource is NV12.
        unsafe {
            let buffer = match frame {
                Input::Memory(bytes) => Self::memory_buffer(bytes)?,
                Input::Surface(data) if self.manager.is_some() => {
                    let buffer =
                        MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, &data.texture, 0, false)
                            .ok()?;
                    buffer
                        .SetCurrentLength(data.width() * data.height() * 3 / 2)
                        .ok()?;
                    buffer
                }
                Input::Surface(data) => Self::memory_buffer(&data.read_nv12()?)?,
            };
            let sample = MFCreateSample().ok()?;
            sample.AddBuffer(&buffer).ok()?;
            sample.SetSampleTime(self.pts).ok()?;
            sample.SetSampleDuration(self.duration).ok()?;
            if key && self.pts != 0 {
                self.codec
                    .SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &1u32.into())
                    .ok()?;
            }
            self.transform.ProcessInput(0, &sample, 0).ok()?;
            self.pts += self.duration;
        }
        self.wait(true)?;
        let mut data = self.read_output()?;
        if !data.starts_with(&[0, 0, 0, 1]) && !data.starts_with(&[0, 0, 1]) {
            return None;
        }
        let idr = has_nal(&data, 5);
        if key && !idr {
            return None;
        }
        if idr && !(has_nal(&data, 7) && has_nal(&data, 8)) {
            // Some drivers send parameter sets only through the negotiated output type.
            // SAFETY: GetBlob receives a bounded buffer matching the reported size.
            let mut header = unsafe {
                let ty = self.transform.GetOutputCurrentType(0).ok()?;
                let len = ty.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER).ok()?;
                if len == 0 || len > 65536 {
                    return None;
                }
                let mut header = vec![0; len as usize];
                ty.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut header, None)
                    .ok()?;
                header
            };
            if !has_nal(&header, 7) || !has_nal(&header, 8) {
                return None;
            }
            header.append(&mut data);
            return Some(header);
        }
        Some(data)
    }

    fn read_output(&self) -> Option<Vec<u8>> {
        // SAFETY: The transform chooses the output allocation strategy. Release
        // both manually managed COM references even when ProcessOutput fails.
        unsafe {
            let info = self.transform.GetOutputStreamInfo(0).ok()?;
            let mut out = MFT_OUTPUT_DATA_BUFFER::default();
            if info.dwFlags
                & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0)
                    as u32
                == 0
            {
                if info.cbSize > 16 * 1024 * 1024 {
                    return None;
                }
                let sample = MFCreateSample().ok()?;
                let buffer = MFCreateMemoryBuffer(info.cbSize.max(2 * 1024 * 1024)).ok()?;
                sample.AddBuffer(&buffer).ok()?;
                out.pSample = ManuallyDrop::new(Some(sample));
            }
            let result = self
                .transform
                .ProcessOutput(0, std::slice::from_mut(&mut out), &mut 0);
            let sample = ManuallyDrop::take(&mut out.pSample);
            ManuallyDrop::drop(&mut out.pEvents);
            result.ok()?;
            let buffer = sample?.ConvertToContiguousBuffer().ok()?;
            let mut src = std::ptr::null_mut();
            let mut len = 0;
            buffer.Lock(&mut src, None, Some(&mut len)).ok()?;
            let bytes = (!src.is_null() && (1..=2 * 1024 * 1024).contains(&len))
                .then(|| std::slice::from_raw_parts(src, len as usize).to_vec());
            buffer.Unlock().ok()?;
            bytes
        }
    }
}

fn has_nal(data: &[u8], kind: u8) -> bool {
    data.windows(4)
        .any(|unit| unit[..3] == [0, 0, 1] && unit[3] & 31 == kind)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires a Windows D3D11 video processor and a DXGI-aware hardware encoder"]
    fn gpu_surface_encodes_without_memory_input() {
        let _apartment = super::super::Apartment::new().unwrap();
        let _platform = Platform::start().unwrap();
        let surface = Arc::new(super::super::video::test_surface());
        assert_eq!((surface.width(), surface.height()), (1280, 720));
        // Go directly to the native path so the retry with system memory cannot hide a failure.
        let mut encoder = Native::open(1280, 720, 60, 4_000_000, Some(&surface.device))
            .expect("DXGI-aware hardware");
        let bytes = encoder
            .encode(&Input::Surface(surface.clone()), true)
            .expect("texture input");
        for kind in [5, 7, 8] {
            assert!(has_nal(&bytes, kind));
        }
        // Verify scaled limited-range Rec.709 red and the CPU fallback's plane order.
        let yuv = surface.i420().unwrap();
        let n = 1280 * 720;
        for (offset, value) in [(n / 2, 63), (n + n / 8, 102), (n + n / 4 + n / 8, 240)] {
            assert!(yuv[offset].abs_diff(value) <= 4);
        }
    }

    #[test]
    #[ignore = "requires Windows with a low-latency hardware H.264 transform"]
    fn hardware_encodes_annex_b_and_refreshes_the_stream() {
        let mut encoder =
            HardwareEncoder::new(1920, 1080, 60, 8_000_000).expect("hardware encoder");
        let mut luma = vec![32; 1920 * 1080];
        let chroma = vec![128; 960 * 540];
        for i in 0..32 {
            if i == 16 {
                encoder.force_keyframe();
            }
            luma[i * 1920..(i + 1) * 1920].fill(230);
            let frame = encoder
                .encode_i420(&luma, &chroma, &chroma)
                .expect("encode");
            if i == 0 || i == 16 {
                for kind in [5, 7, 8] {
                    assert!(has_nal(&frame, kind));
                }
            }
        }
    }
}
