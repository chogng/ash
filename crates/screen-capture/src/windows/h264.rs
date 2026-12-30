//! Low latency hardware H.264 transforms stay on their own MTA thread.
//! Only byte buffers cross threads. A missing, buffered or stalled transform
//! returns control to the software encoder without blocking room shutdown.
use std::mem::ManuallyDrop;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::core::{GUID, Interface, Result};

pub struct HardwareEncoder {
    pixels: usize,
    key: bool,
    input: mpsc::SyncSender<(Vec<u8>, bool)>,
    output: mpsc::Receiver<Vec<u8>>,
}

impl HardwareEncoder {
    pub fn new(width: u32, height: u32, fps: u32, bitrate: u32) -> Option<Self> {
        if !(2..=1920).contains(&width)
            || !(2..=1080).contains(&height)
            || width % 2 != 0
            || height % 2 != 0
            || !(1..=120).contains(&fps)
        {
            return None;
        }
        let (input, frames) = mpsc::sync_channel::<(Vec<u8>, bool)>(1);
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
                let Some(mut encoder) = Native::open(width, height, fps, bitrate) else {
                    return;
                };
                if ready.send(()).is_err() {
                    return;
                }
                for (frame, key) in frames {
                    let Some(bytes) = encoder.encode(&frame, key) else {
                        break;
                    };
                    if results.send(bytes).is_err() {
                        break;
                    }
                }
            })
            .ok()?;
        started.recv_timeout(Duration::from_secs(2)).ok()?;
        Some(Self {
            pixels: (width * height) as usize,
            key: true,
            input,
            output,
        })
    }

    pub fn force_keyframe(&mut self) {
        self.key = true;
    }

    pub fn encode_i420(&mut self, y: &[u8], u: &[u8], v: &[u8]) -> Option<Vec<u8>> {
        if y.len() != self.pixels || u.len() != self.pixels / 4 || v.len() != self.pixels / 4 {
            return None;
        }
        let mut nv12 = Vec::with_capacity(self.pixels * 3 / 2);
        nv12.extend_from_slice(y);
        for (&cb, &cr) in u.iter().zip(v) {
            nv12.extend_from_slice(&[cb, cr]);
        }
        self.input
            .try_send((nv12, std::mem::take(&mut self.key)))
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
    fn open(width: u32, height: u32, fps: u32, bitrate: u32) -> Option<Self> {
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

    fn encode(&mut self, nv12: &[u8], key: bool) -> Option<Vec<u8>> {
        self.wait(false)?;
        // SAFETY: The sample owns a fresh buffer sized exactly for this validated frame.
        // Unlock it before handing it to the transform. All times are in 100 ns units.
        unsafe {
            let len = u32::try_from(nv12.len()).ok()?;
            let buffer = MFCreateMemoryBuffer(len).ok()?;
            let mut dst = std::ptr::null_mut();
            buffer.Lock(&mut dst, None, None).ok()?;
            std::ptr::copy_nonoverlapping(nv12.as_ptr(), dst, nv12.len());
            buffer.Unlock().ok()?;
            buffer.SetCurrentLength(len).ok()?;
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
