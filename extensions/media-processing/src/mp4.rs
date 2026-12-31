use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde::Serialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    width: u16,
    height: u16,
    frame_rate: u16,
    video: Track,
    sync_count: u32,
    audio: Option<Audio>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Track {
    count: u32,
    byte_length: u64,
    description: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Audio {
    track: Track,
    sample_rate: u16,
    packet_length: u16,
    bitrate: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Layout {
    prefix: String,
    // The client interleaves these slices with its local big-endian tables,
    // in order: sync frame numbers, video sizes, then optional audio sizes.
    movie: Vec<String>,
}

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    omitted: u64,
    cuts: Vec<usize>,
}

impl Writer {
    fn put(&mut self, data: &[u8]) {
        self.bytes.extend_from_slice(data);
    }
    fn words(&mut self, values: &[u32]) {
        for value in values {
            self.put(&value.to_be_bytes());
        }
    }
    fn shorts(&mut self, values: &[u16]) {
        for value in values {
            self.put(&value.to_be_bytes());
        }
    }
    fn matrix(&mut self) {
        self.words(&[65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30]);
    }
    fn atom(&mut self, tag: &[u8; 4], write: impl FnOnce(&mut Self)) {
        let start = self.bytes.len();
        let before = self.omitted;
        self.words(&[0]);
        self.put(tag);
        write(self);
        let size = (self.bytes.len() - start) as u64 + (self.omitted - before);
        self.bytes[start..start + 4].copy_from_slice(&size.to_be_bytes()[4..]);
    }
    fn table(&mut self, count: u32) {
        self.words(&[count]);
        self.cuts.push(self.bytes.len());
        self.omitted += 4 * u64::from(count);
    }
    fn offset(&mut self, offset: u64) {
        if let Ok(short) = u32::try_from(offset) {
            self.atom(b"stco", |w| w.words(&[0, 1, short]));
        } else {
            self.atom(b"co64", |w| {
                w.words(&[0, 1]);
                w.put(&offset.to_be_bytes());
            });
        }
    }
    fn avc(&mut self, width: u16, height: u16, config: &[u8]) {
        self.atom(b"avc1", |w| {
            w.words(&[0, 1, 0, 0, 0, 0]);
            w.shorts(&[width, height]);
            w.words(&[72 << 16, 72 << 16, 0]);
            w.shorts(&[1]);
            w.put(&[0; 32]);
            w.shorts(&[24, u16::MAX]);
            w.atom(b"avcC", |w| w.put(config));
        });
    }
    fn descriptor(&mut self, tag: u8, size: u16) {
        self.put(&[
            tag,
            0x80,
            0x80,
            0x80 | (size >> 7) as u8,
            (size & 127) as u8,
        ]);
    }
    fn aac(&mut self, audio: &Audio, config: &[u8]) {
        self.atom(b"mp4a", |w| {
            w.words(&[0, 1, 0, 0]);
            w.shorts(&[2, 16, 0, 0, audio.sample_rate, 0]);
            w.atom(b"esds", |w| {
                w.words(&[0]);
                let length = config.len() as u16;
                w.descriptor(3, 32 + length);
                w.shorts(&[2]);
                w.put(&[0]);
                w.descriptor(4, 18 + length);
                w.put(&[0x40, 0x15, 0, 0, 0]);
                w.words(&[audio.bitrate, audio.bitrate]);
                w.descriptor(5, length);
                w.put(config);
                w.descriptor(6, 1);
                w.put(&[2]);
            });
        });
    }

    fn track(
        &mut self,
        request: &Request,
        audio: Option<&Audio>,
        offset: u64,
        config: &[u8],
        priming: u32,
    ) {
        let duration = request.video.count * 1000;
        let (id, count, timescale, delta) = match audio {
            Some(sound) => (
                2,
                sound.track.count,
                u32::from(sound.sample_rate),
                u32::from(sound.packet_length),
            ),
            None => (
                1,
                request.video.count,
                u32::from(request.frame_rate) * 1000,
                1000,
            ),
        };
        self.atom(b"trak", |w| {
            w.atom(b"tkhd", |w| {
                w.words(&[
                    7,
                    0,
                    0,
                    id,
                    0,
                    duration,
                    0,
                    0,
                    0,
                    if audio.is_some() { 256 << 16 } else { 0 },
                ]);
                w.matrix();
                if audio.is_some() {
                    w.words(&[0, 0]);
                } else {
                    w.shorts(&[request.width, 0, request.height, 0]);
                }
            });
            if audio.is_some() {
                w.atom(b"edts", |w| {
                    w.atom(b"elst", |w| w.words(&[0, 1, duration, priming, 65536]))
                });
            }
            w.atom(b"mdia", |w| {
                w.atom(b"mdhd", |w| {
                    w.words(&[0, 0, 0, timescale, count * delta, 21956 << 16])
                });
                w.atom(b"hdlr", |w| {
                    w.words(&[0, 0]);
                    w.put(if audio.is_some() { b"soun" } else { b"vide" });
                    w.put(&[0; 12]);
                    w.put(if audio.is_some() {
                        b"SoundHandler\0"
                    } else {
                        b"VideoHandler\0"
                    });
                });
                w.atom(b"minf", |w| {
                    if audio.is_some() {
                        w.atom(b"smhd", |w| w.words(&[0, 0]));
                    } else {
                        w.atom(b"vmhd", |w| w.words(&[1, 0, 0]));
                    }
                    w.atom(b"dinf", |w| {
                        w.atom(b"dref", |w| {
                            w.words(&[0, 1]);
                            w.atom(b"url ", |w| w.words(&[1]));
                        })
                    });
                    w.atom(b"stbl", |w| {
                        w.atom(b"stsd", |w| {
                            w.words(&[0, 1]);
                            match audio {
                                Some(sound) => w.aac(sound, config),
                                None => w.avc(request.width, request.height, config),
                            }
                        });
                        w.atom(b"stts", |w| w.words(&[0, 1, count, delta]));
                        if audio.is_none() {
                            w.atom(b"stss", |w| {
                                w.words(&[0]);
                                w.table(request.sync_count);
                            });
                        }
                        w.atom(b"stsc", |w| w.words(&[0, 1, 1, count, 1]));
                        w.atom(b"stsz", |w| {
                            w.words(&[0, 0]);
                            w.table(count);
                        });
                        w.offset(offset);
                        if audio.is_some() {
                            // AAC random access needs the preceding packet.
                            w.atom(b"sgpd", |w| {
                                w.words(&[1 << 24]);
                                w.put(b"roll");
                                w.words(&[2, 1]);
                                w.shorts(&[u16::MAX]);
                            });
                            w.atom(b"sbgp", |w| {
                                w.words(&[0]);
                                w.put(b"roll");
                                w.words(&[1, count, 1]);
                            });
                        }
                    });
                });
            });
        });
    }
}

fn description(track: &Track) -> Option<Vec<u8>> {
    if track.count == 0
        || track.byte_length < u64::from(track.count)
        || track.byte_length > u64::from(track.count) * u64::from(u32::MAX)
    {
        return None;
    }
    STANDARD.decode(&track.description).ok()
}

pub(super) fn layout(request: Request) -> Option<Layout> {
    let video = &request.video;
    if request.width == 0
        || request.height == 0
        || request.frame_rate == 0
        || request.sync_count == 0
        || request.sync_count > video.count
    {
        return None;
    }
    let duration = video.count.checked_mul(1000)?;
    let avc = description(video)?;
    if avc.first() != Some(&1) || avc.len() < 7 {
        return None;
    }
    let media = video
        .byte_length
        .checked_add(request.audio.as_ref().map_or(0, |a| a.track.byte_length))?;
    let mut header = Writer::default();
    header.atom(b"ftyp", |w| {
        w.put(b"isom");
        w.words(&[512]);
        w.put(b"isomiso2avc1mp41");
    });
    if let Ok(size) = u32::try_from(media.checked_add(8)?) {
        header.words(&[size]);
        header.put(b"mdat");
    } else {
        header.words(&[1]);
        header.put(b"mdat");
        header.put(&media.checked_add(16)?.to_be_bytes());
    }
    let offset = header.bytes.len() as u64;
    let mut sound = None;
    if let Some(audio) = &request.audio {
        let config = description(&audio.track)?;
        let packet = u32::from(audio.packet_length);
        if config.len() < 2
            || config.len() > 0x3fff - 32
            || audio.sample_rate == 0
            || packet == 0
            || audio.bitrate == 0
        {
            return None;
        }
        audio.track.count.checked_mul(packet)?;
        let expected = (u64::from(video.count) * u64::from(audio.sample_rate))
            .div_ceil(u64::from(request.frame_rate) * u64::from(packet));
        let extra = audio
            .track
            .count
            .checked_sub(u32::try_from(expected).ok()?)?;
        // AudioToolbox adds three AAC-LC packets, including 2112 leading samples.
        let priming = if extra == 3 && packet == 1024 {
            2112
        } else {
            extra * packet
        };
        if priming > i32::MAX as u32 {
            return None;
        }
        sound = Some((audio, config, priming));
    }
    let mut movie = Writer::default();
    movie.atom(b"moov", |w| {
        w.atom(b"mvhd", |w| {
            w.words(&[
                0,
                0,
                0,
                u32::from(request.frame_rate) * 1000,
                duration,
                65536,
                256 << 16,
                0,
                0,
            ]);
            w.matrix();
            w.put(&[0; 24]);
            w.words(&[if sound.is_some() { 3 } else { 2 }]);
        });
        w.track(&request, None, offset, &avc, 0);
        if let Some((audio, config, priming)) = sound {
            w.track(
                &request,
                Some(audio),
                offset + video.byte_length,
                &config,
                priming,
            );
        }
    });
    // Enclosing box sizes must include the missing tables, even though IPC does not.
    u32::try_from(movie.bytes.len() as u64 + movie.omitted).ok()?;
    movie.cuts.push(movie.bytes.len());
    let mut start = 0;
    let slices = movie
        .cuts
        .into_iter()
        .map(|end| {
            let data = STANDARD.encode(&movie.bytes[start..end]);
            start = end;
            data
        })
        .collect();
    Some(Layout {
        prefix: STANDARD.encode(header.bytes),
        movie: slices,
    })
}

#[cfg(test)]
mod tests;
