//! The FSEvents callback produces one path at a time. Keep control replies on
//! their JSON channel, but pack mutations as tag + little-endian u16 + Unix bytes.
//! Tags cannot collide with the opening brace of a JSON reply.
use super::*;
use std::sync::Condvar;

const CONTENT: u8 = 1;
const METADATA: u8 = 2;
const TOPOLOGY: u8 = 3;
const RESCAN: u8 = 4;
const FLUSH_BYTES: usize = 16 * 1024;
const QUEUE_BYTES: usize = 1024 * 1024;
const MAX_PATH_BYTES: usize = 32 * 1024;
// Limit burst coalescing independently of registration and probe acknowledgments.
const MAX_BATCH_AGE: Duration = Duration::from_millis(2);

#[derive(Default)]
pub(super) struct Outbox {
    bytes: Mutex<Vec<u8>>,
    wake: Condvar,
}

impl Outbox {
    pub(super) fn start(output: Arc<Mutex<UnixStream>>) -> Result<Arc<Self>, String> {
        let queue = Arc::new(Self::default());
        let worker = queue.clone();
        thread::Builder::new()
            .name("ash-watch-events".into())
            .spawn(move || {
                let mut frame = Vec::new();
                let mut previous = None;
                loop {
                    worker.drain(&mut frame, previous);
                    previous = Some(Instant::now());
                    if output.lock().unwrap().write_all(&frame).is_err() {
                        // The parent observes EOF and recovers even on a blocked socket.
                        std::process::exit(1);
                    }
                    frame.clear();
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(queue)
    }

    pub(super) fn push(&self, result: notify::Result<Event>) {
        let mut bytes = self.bytes.lock().unwrap();
        let before = bytes.len();
        if let Ok(event) = result
            && !event.need_rescan()
        {
            if !is_mutation(event.kind) {
                return;
            }
            let tag = match event.kind {
                EventKind::Modify(ModifyKind::Data(_)) => CONTENT,
                EventKind::Modify(ModifyKind::Metadata(_)) => METADATA,
                _ => TOPOLOGY,
            };
            for path in event.paths {
                let raw = path.as_os_str().as_bytes();
                if raw.is_empty()
                    || raw.len() > MAX_PATH_BYTES
                    || bytes.len() + 3 + raw.len() > QUEUE_BYTES
                {
                    bytes.clear();
                    bytes.push(RESCAN);
                    break;
                }
                bytes.push(tag);
                bytes.extend_from_slice(&(raw.len() as u16).to_le_bytes());
                bytes.extend_from_slice(raw);
            }
        } else {
            bytes.clear();
            bytes.push(RESCAN);
        }
        if before == 0 || (before < FLUSH_BYTES && bytes.len() >= FLUSH_BYTES) {
            self.wake.notify_one();
        }
    }

    pub(super) fn drain(&self, frame: &mut Vec<u8>, previous: Option<Instant>) {
        let bytes = self
            .wake
            .wait_while(self.bytes.lock().unwrap(), |b| b.is_empty())
            .unwrap();
        // Send the leading event immediately. Only a continuing stream can
        // spend the remaining coalescing budget, measured from the last flush.
        let mut bytes = if let Some(remaining) =
            previous.and_then(|last| MAX_BATCH_AGE.checked_sub(last.elapsed()))
        {
            self.wake
                .wait_timeout_while(bytes, remaining, |b| b.len() < FLUSH_BYTES)
                .unwrap()
                .0
        } else {
            bytes
        };
        std::mem::swap(frame, &mut *bytes);
    }
}

pub(super) fn read_event(reader: &mut BufReader<impl Read>) -> Result<Option<Event>, String> {
    let Some(&tag) = reader.fill_buf().map_err(|e| e.to_string())?.first() else {
        return Ok(None);
    };
    let kind = match tag {
        CONTENT => ModifyKind::Data(DataChange::Any),
        METADATA => ModifyKind::Metadata(notify::event::MetadataKind::Any),
        TOPOLOGY => ModifyKind::Name(RenameMode::Any),
        RESCAN => {
            reader.consume(1);
            return Ok(Some(Event::new(EventKind::Other).set_flag(Flag::Rescan)));
        }
        b'{' => return Ok(None),
        _ => return Err("invalid native event tag".into()),
    };
    let mut event = Event::new(EventKind::Modify(kind));
    loop {
        let mut header = [0; 3];
        reader.read_exact(&mut header).map_err(|e| e.to_string())?;
        let size = u16::from_le_bytes([header[1], header[2]]) as usize;
        if size > MAX_PATH_BYTES {
            return Err("oversized native event path".into());
        }
        let mut bytes = vec![0; size];
        reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        event.paths.push(decode_path(bytes)?);
        // Never wait for the next path. Only consume bytes already buffered.
        if event.paths.len() >= 64 || reader.buffer().first() != Some(&tag) {
            break;
        }
    }
    Ok(Some(event))
}
