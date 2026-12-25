//! macOS's synchronous FSEvents registration/stop calls are not cancellable. Keep them in
//! a killable helper; neither an OS stall nor notify's runloop join may retain the product.

use notify::Event;
use notify::EventKind;
use notify::RecursiveMode;
use notify::Watcher;
use notify::event::DataChange;
use notify::event::Flag;
use notify::event::ModifyKind;
use notify::event::RenameMode;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::collections::HashMap;
use std::ffi::OsString;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::io::Write;
use std::net::Shutdown;
use std::os::fd::AsFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::ffi::OsStringExt;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::process::Child;
use std::process::Command;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

/// Private arg0 role implemented by products that embed this watcher.
pub const NATIVE_WATCHER_ARGUMENT: &str = "--ash-native-file-watcher";
const VERSION: u16 = 5;
mod transport;

mod polling;
pub(crate) use polling::PollingLease;
pub use polling::run_polling_watcher;
pub const POLLING_WATCHER_ARGUMENT: &str = "--ash-polling-file-watcher";
const MAX_FRAME: u64 = 4 * 1024 * 1024;
const MAX_PATHS: usize = 10_000;
const START_TIMEOUT: Duration = Duration::from_secs(2);
const REGISTER_TIMEOUT: Duration = Duration::from_secs(1);
const EVENT_TIMEOUT: Duration = Duration::from_millis(750);
// FSEvents may batch the first notification for several seconds under I/O load.
// Only asynchronous recovery can wait this long. Polling stays live until handoff.
const RECOVERY_PROBE_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
enum Registration {
    Update,
    Recover,
}
pub(crate) const BACKEND_RETRY_INTERVAL: Duration = Duration::from_secs(30);
static RETRY_AFTER: Mutex<Option<Instant>> = Mutex::new(None);

pub(crate) fn backend_available() -> bool {
    RETRY_AFTER
        .lock()
        .unwrap()
        .is_none_or(|deadline| Instant::now() >= deadline)
}

fn backend_failed() {
    *RETRY_AFTER.lock().unwrap() = Some(Instant::now() + BACKEND_RETRY_INTERVAL);
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WatchRequest {
    registration: Registration,
    id: u64,
    paths: Vec<WireWatch>,
    replace: Vec<Vec<u8>>,
    probe: Vec<u8>,
    polling_interval_millis: Option<u64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WireWatch {
    path: Vec<u8>,
    recursive: bool,
    contents: bool,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
enum Change {
    Content,
    Metadata,
    Topology,
}

// Most paths fit a single JSON string. Preserve arbitrary Unix names losslessly.
#[derive(Deserialize, PartialEq, Serialize)]
#[serde(untagged)]
enum WirePath {
    Text(String),
    Bytes(Vec<u8>),
}

impl From<Vec<u8>> for WirePath {
    fn from(bytes: Vec<u8>) -> Self {
        match String::from_utf8(bytes) {
            Ok(text) => Self::Text(text),
            Err(error) => Self::Bytes(error.into_bytes()),
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Reply {
    Ready {
        version: u16,
    },
    Applied {
        id: u64,
        error: Option<ApplyFailure>,
    },
    Changed {
        kind: Change,
        paths: Vec<WirePath>,
    },
    Rescan {},
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", content = "message", deny_unknown_fields)]
enum ApplyFailure {
    Backend(String),
    Path(String),
}

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<(), String>>>>>;

/// One helper and its private duplex socket. Reader shutdown follows socket shutdown and
/// child termination; no thread is detached and the helper never spawns descendants.
pub(crate) struct NativeWatcher {
    child: Child,
    socket: UnixStream,
    reader: Option<thread::JoinHandle<()>>,
    pending: Pending,
    alive: Arc<AtomicBool>,
    paths: BTreeMap<PathBuf, RecursiveMode>,
    next_id: u64,
    timeout: Duration,
    probe: tempfile::TempDir,
}

#[derive(Debug)]
enum StartupError {
    Timeout,
    Failed(String),
}

impl From<String> for StartupError {
    fn from(message: String) -> Self {
        Self::Failed(message)
    }
}

impl StartupError {
    fn message(self) -> String {
        match self {
            Self::Timeout => "file watcher helper timed out before Ready".into(),
            Self::Failed(message) => message,
        }
    }
}

enum HelperMode {
    Native,
    Polling,
}

impl HelperMode {
    fn argument(&self) -> &'static str {
        match self {
            Self::Native => NATIVE_WATCHER_ARGUMENT,
            Self::Polling => POLLING_WATCHER_ARGUMENT,
        }
    }
}

fn helper_command(mode: HelperMode) -> Result<Command, String> {
    let mut command = if let Some(host) = std::env::var_os("ASH_FILE_WATCHER_TEST_HOST") {
        let mut host = PathBuf::from(host);
        if !host.is_absolute()
            && let (Some(root), Some(workspace)) = (
                std::env::var_os("TEST_SRCDIR"),
                std::env::var_os("TEST_WORKSPACE"),
            )
        {
            host = PathBuf::from(root).join(workspace).join(host);
        }
        if !host.is_absolute() || !host.is_file() {
            return Err("file watcher test host must be an existing absolute executable".into());
        }
        let mut command = Command::new(host);
        command.arg(mode.argument());
        command
    } else {
        let mut command = Command::new(std::env::current_exe().map_err(|error| error.to_string())?);
        #[cfg(not(test))]
        command.arg(mode.argument());
        #[cfg(test)]
        command.args([
            "--exact",
            match mode {
                HelperMode::Native => "native::tests::native_process_helper",
                HelperMode::Polling => "native::tests::polling_process_helper",
            },
            "--ignored",
            "--nocapture",
        ]);
        command
    };
    command.env_clear();
    Ok(command)
}

impl NativeWatcher {
    pub(crate) fn new(events: crate::ingress::EventSender) -> Result<Self, String> {
        let command = helper_command(HelperMode::Native)?;
        Self::spawn(command, events, REGISTER_TIMEOUT).inspect_err(|_| backend_failed())
    }

    pub(crate) fn spawn(
        command: Command,
        events: crate::ingress::EventSender,
        timeout: Duration,
    ) -> Result<Self, String> {
        Self::spawn_with_sink(
            command,
            move |event| {
                let _ = events.send(event);
            },
            timeout,
        )
        .map_err(StartupError::message)
    }

    fn spawn_with_sink(
        mut command: Command,
        send: impl Fn(notify::Result<Event>) + Send + 'static,
        timeout: Duration,
    ) -> Result<Self, StartupError> {
        // The parent owns probe cleanup even when the helper must be killed inside an OS call.
        let probe = tempfile::Builder::new()
            .prefix("ash-native-watch-")
            .tempdir()
            .map_err(|error| error.to_string())?;
        let (socket, child_socket) = UnixStream::pair().map_err(|error| error.to_string())?;
        socket
            .set_write_timeout(Some(timeout))
            .map_err(|error| error.to_string())?;
        let input: std::os::fd::OwnedFd = child_socket.into();
        // A watcher outlives individual searches. Retaining another child's pipe
        // writer would prevent EOF and block search retirement and directory setup.
        ash_utils_process::configure_command_descriptor_isolation(&mut command);
        let child = command
            .stdin(Stdio::from(input))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| error.to_string())?;
        // Command retains its configured stdin for reuse. Close that copy of
        // the peer now so an early helper exit produces EOF before Ready.
        drop(command);
        let pending: Pending = Arc::default();
        let (ready, started) = mpsc::channel();
        pending.lock().unwrap().insert(0, ready);
        let alive = Arc::new(AtomicBool::new(true));
        let mut watcher = Self {
            child,
            socket,
            reader: None,
            pending,
            alive,
            paths: BTreeMap::new(),
            next_id: 1,
            timeout,
            probe,
        };
        let reader = watcher
            .socket
            .try_clone()
            .map_err(|error| error.to_string())?;
        let waiting = Arc::clone(&watcher.pending);
        let live = Arc::clone(&watcher.alive);
        watcher.reader = Some(
            thread::Builder::new()
                .name("ash-native-watcher-reader".into())
                .spawn(move || {
                    let result = read_replies(reader, &waiting, &send);
                    let message = result
                        .err()
                        .unwrap_or_else(|| "native watcher exited".into());
                    for (_, sender) in waiting.lock().unwrap().drain() {
                        let _ = sender.send(Err(message.clone()));
                    }
                    if live.swap(false, Ordering::AcqRel) {
                        send(Err(notify::Error::generic(&message)));
                    }
                })
                .map_err(|error| error.to_string())?,
        );
        started
            .recv_timeout(START_TIMEOUT)
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => StartupError::Timeout,
                mpsc::RecvTimeoutError::Disconnected => {
                    StartupError::Failed("file watcher reader exited before Ready".into())
                }
            })??;
        Ok(watcher)
    }

    pub(crate) fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub(crate) fn apply_polling(
        &mut self,
        paths: &BTreeMap<PathBuf, (RecursiveMode, bool)>,
        replaced: &BTreeSet<PathBuf>,
        interval: Duration,
    ) -> Result<(), String> {
        let id = self.next_id;
        self.next_id = id
            .checked_add(1)
            .ok_or("polling watcher request IDs exhausted")?;
        let request = WatchRequest {
            registration: Registration::Update,
            id,
            paths: paths
                .iter()
                .map(|(path, (mode, contents))| WireWatch {
                    path: path.as_os_str().as_bytes().to_vec(),
                    recursive: *mode == RecursiveMode::Recursive,
                    contents: *contents,
                })
                .collect(),
            replace: replaced
                .iter()
                .map(|path| path.as_os_str().as_bytes().to_vec())
                .collect(),
            probe: Vec::new(),
            polling_interval_millis: Some(interval.as_millis().clamp(1, 60_000) as u64),
        };
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, sender);
        let result = write_frame(&mut self.socket, &request).and_then(|()| {
            receiver
                .recv_timeout(self.timeout)
                .map_err(|_| "polling watcher registration deadline elapsed".to_string())?
        });
        if result.is_err() {
            self.stop();
        }
        result
    }

    pub(crate) fn apply(
        &mut self,
        added: &BTreeMap<PathBuf, RecursiveMode>,
        removed: &BTreeSet<PathBuf>,
    ) -> Result<(), String> {
        self.register(added, removed, Registration::Update)
    }

    pub(crate) fn restore(
        &mut self,
        paths: &BTreeMap<PathBuf, RecursiveMode>,
    ) -> Result<(), String> {
        self.register(paths, &BTreeSet::new(), Registration::Recover)
    }

    fn register(
        &mut self,
        added: &BTreeMap<PathBuf, RecursiveMode>,
        removed: &BTreeSet<PathBuf>,
        registration: Registration,
    ) -> Result<(), String> {
        let timeout = match registration {
            Registration::Update => self.timeout,
            Registration::Recover => self.timeout + RECOVERY_PROBE_TIMEOUT,
        };
        if !self.is_alive() {
            return Err("native watcher is unavailable".into());
        }
        let previous = self.paths.clone();
        for path in removed {
            self.paths.remove(path);
        }
        self.paths
            .extend(added.iter().map(|(path, mode)| (path.clone(), *mode)));
        let id = self.next_id;
        self.next_id = id
            .checked_add(1)
            .ok_or("native watcher request IDs exhausted")?;
        let request = WatchRequest {
            registration,
            id,
            polling_interval_millis: None,
            probe: self
                .probe
                .path()
                .canonicalize()
                .map_err(|error| error.to_string())?
                .as_os_str()
                .as_bytes()
                .to_vec(),
            paths: self
                .paths
                .iter()
                .map(|(path, mode)| WireWatch {
                    path: path.as_os_str().as_bytes().to_vec(),
                    recursive: *mode == RecursiveMode::Recursive,
                    contents: true,
                })
                .collect(),
            replace: removed
                .iter()
                .filter(|path| self.paths.contains_key(*path))
                .map(|path| path.as_os_str().as_bytes().to_vec())
                .collect(),
        };
        let (sender, receiver) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, sender);
        let result = write_frame(&mut self.socket, &request).and_then(|()| {
            receiver
                .recv_timeout(timeout)
                .map_err(|_| "native watcher registration deadline elapsed".to_string())?
        });
        if result.is_err() {
            self.paths = previous;
            self.stop();
        }
        result
    }

    fn stop(&mut self) {
        self.alive.store(false, Ordering::Release);
        let _ = self.socket.shutdown(Shutdown::Both);
        // notify::drop can itself block in FSEvents stop/join. Reap the OS process instead.
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

impl Drop for NativeWatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

fn read_replies(
    socket: UnixStream,
    pending: &Pending,
    send: &impl Fn(notify::Result<Event>),
) -> Result<(), String> {
    let mut reader = BufReader::new(socket);
    loop {
        if let Some(event) = transport::read_event(&mut reader)? {
            send(Ok(event));
            continue;
        }
        let Some(reply) = read_frame::<Reply>(&mut reader)? else {
            break;
        };
        match reply {
            Reply::Ready { version } => {
                if version != VERSION {
                    return Err("native watcher protocol mismatch".into());
                }
                acknowledge(pending, 0, Ok(()))?;
            }
            Reply::Applied { id, error } => {
                let result = match error {
                    None => Ok(()),
                    Some(ApplyFailure::Backend(message) | ApplyFailure::Path(message)) => {
                        Err(message)
                    }
                };
                acknowledge(pending, id, result)?;
            }
            Reply::Changed { kind, paths } => {
                if paths.len() > MAX_PATHS {
                    return Err("native watcher event limit exceeded".into());
                }
                let mut event = Event::new(EventKind::Modify(match kind {
                    Change::Content => ModifyKind::Data(DataChange::Any),
                    Change::Metadata => ModifyKind::Metadata(notify::event::MetadataKind::Any),
                    Change::Topology => ModifyKind::Name(RenameMode::Any),
                }));
                event.paths = paths
                    .into_iter()
                    .map(|path| {
                        decode_path(match path {
                            WirePath::Text(text) => text.into_bytes(),
                            WirePath::Bytes(bytes) => bytes,
                        })
                    })
                    .collect::<Result<_, _>>()?;
                send(Ok(event));
            }
            Reply::Rescan {} => {
                send(Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan)));
            }
        }
    }
    Ok(())
}

fn acknowledge(pending: &Pending, id: u64, result: Result<(), String>) -> Result<(), String> {
    let sender = pending
        .lock()
        .unwrap()
        .remove(&id)
        .ok_or("unknown native watcher response")?;
    sender
        .send(result)
        .map_err(|_| "native watcher response was retired".into())
}

fn read_frame<T: serde::de::DeserializeOwned>(
    reader: &mut impl BufRead,
) -> Result<Option<T>, String> {
    let mut bytes = Vec::new();
    if reader
        .take(MAX_FRAME + 1)
        .read_until(b'\n', &mut bytes)
        .map_err(|error| error.to_string())?
        == 0
    {
        return Ok(None);
    }
    if bytes.len() as u64 > MAX_FRAME || bytes.last() != Some(&b'\n') {
        return Err("invalid native watcher frame".into());
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "invalid native watcher message".into())
}

fn write_frame(writer: &mut impl Write, value: &impl Serialize) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(value).map_err(|_| "invalid native watcher message")?;
    bytes.push(b'\n');
    if bytes.len() as u64 > MAX_FRAME {
        return Err("native watcher frame limit exceeded".into());
    }
    writer.write_all(&bytes).map_err(|error| error.to_string())
}

fn decode_path(bytes: Vec<u8>) -> Result<PathBuf, String> {
    if bytes.is_empty() || bytes.len() > 32 * 1024 || bytes.contains(&0) {
        return Err("invalid native watcher path".into());
    }
    let path = PathBuf::from(OsString::from_vec(bytes));
    if !path.is_absolute() {
        return Err("native watcher path must be absolute".into());
    }
    Ok(path)
}

// Keep every logical lease in the parent. Only omit a physical watch when
// a recursive ancestor covers the same namespace, including its parent hints.
// Symlinks can point outside that tree and must keep their own registrations.
fn physical_roots(paths: &mut BTreeMap<PathBuf, RecursiveMode>) {
    let mut recursive = BTreeSet::new();
    paths.retain(|path, mode| {
        // Path ordering visits an ancestor before any of its descendants.
        if path
            .ancestors()
            .skip(1)
            .any(|parent| recursive.contains(parent))
            && path.canonicalize().is_ok_and(|actual| actual == *path)
        {
            return false;
        }
        if *mode == RecursiveMode::Recursive {
            recursive.insert(path.clone());
        }
        true
    });
}

// notify stops a stream before changing its paths. Keep unaffected streams
// running and verify replacements before retiring their predecessors.
struct NativeStream {
    paths: BTreeMap<PathBuf, RecursiveMode>,
    _watcher: notify::RecommendedWatcher,
}

struct ReadinessProbe {
    file: PathBuf,
    receiver: mpsc::Receiver<()>,
    deadline: Instant,
}

impl ReadinessProbe {
    fn verify(self) -> Result<(), ApplyFailure> {
        let ready = self
            .receiver
            .recv_timeout(self.deadline.saturating_duration_since(Instant::now()))
            .is_ok();
        let _ = std::fs::remove_file(self.file);
        if !ready {
            return Err(ApplyFailure::Backend(
                "native watcher did not deliver its readiness event".into(),
            ));
        }
        Ok(())
    }
}

fn start_stream(
    paths: BTreeMap<PathBuf, RecursiveMode>,
    probe_root: PathBuf,
    id: u64,
    registration: Registration,
    output: Arc<transport::Outbox>,
) -> Result<(NativeStream, ReadinessProbe), ApplyFailure> {
    // Start the whole transaction on one run loop, including parent leases.
    let probe = probe_root.join(format!("event-{id}"));
    let observed = probe.clone();
    let (sender, receiver) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        if let Ok(event) = &result
            && !event.paths.is_empty()
            && event
                .paths
                .iter()
                .all(|path| path.starts_with(observed.parent().unwrap()))
        {
            if event.paths.contains(&observed) && is_mutation(event.kind) && !event.need_rescan() {
                let _ = sender.send(());
            }
            return;
        }
        output.push(result);
    })
    .map_err(|error| ApplyFailure::Backend(error.to_string()))?;
    let mut batch = watcher.paths_mut();
    for (path, mode) in &paths {
        batch
            .add(path, *mode)
            .map_err(|error| ApplyFailure::Path(error.to_string()))?;
    }
    batch
        .add(&probe_root, RecursiveMode::NonRecursive)
        .map_err(|error| ApplyFailure::Backend(error.to_string()))?;
    batch
        .commit()
        .map_err(|error| ApplyFailure::Backend(error.to_string()))?;

    let timeout = match registration {
        Registration::Update => EVENT_TIMEOUT,
        Registration::Recover => RECOVERY_PROBE_TIMEOUT,
    };
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|error| ApplyFailure::Backend(error.to_string()))?;
    Ok((
        NativeStream {
            paths,
            _watcher: watcher,
        },
        ReadinessProbe {
            file: probe,
            receiver,
            deadline: Instant::now() + timeout,
        },
    ))
}

/// Runs only the internal arg0 watcher role over an inherited private duplex stdin socket.
/// No workspace, installation state, credentials or product RPC is loaded in this process.
pub fn run_native_watcher() -> Result<(), String> {
    let socket = UnixStream::from(
        std::io::stdin()
            .as_fd()
            .try_clone_to_owned()
            .map_err(|error| error.to_string())?,
    );
    socket
        .set_write_timeout(Some(REGISTER_TIMEOUT))
        .map_err(|error| error.to_string())?;
    let writer = Arc::new(Mutex::new(
        socket.try_clone().map_err(|error| error.to_string())?,
    ));
    let output = transport::Outbox::start(Arc::clone(&writer))?;
    write_frame(
        &mut *writer.lock().unwrap(),
        &Reply::Ready { version: VERSION },
    )?;
    // Observe parent death independently of synchronous native calls. EOF must terminate
    // this helper even while the control thread is stuck in FSEvents or notify::drop.
    let (requests, incoming) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("ash-native-watcher-control".into())
        .spawn(move || {
            let mut reader = BufReader::new(socket);
            loop {
                match read_frame::<WatchRequest>(&mut reader) {
                    Ok(Some(request)) => {
                        if requests.try_send(request).is_err() {
                            std::process::exit(1);
                        }
                    }
                    Ok(None) => std::process::exit(0),
                    Err(_) => std::process::exit(1),
                }
            }
        })
        .map_err(|error| error.to_string())?;
    let mut streams = Vec::<NativeStream>::new();
    let mut last_id = 0;
    while let Ok(request) = incoming.recv() {
        if request.polling_interval_millis.is_some()
            || request.id <= last_id
            || request.paths.len() > MAX_PATHS
            || request.replace.len() > MAX_PATHS
        {
            return Err("invalid native watcher request".into());
        }
        last_id = request.id;
        let mut next = BTreeMap::new();
        for path in request.paths {
            if next
                .insert(
                    decode_path(path.path)?,
                    if path.recursive {
                        RecursiveMode::Recursive
                    } else {
                        RecursiveMode::NonRecursive
                    },
                )
                .is_some()
            {
                return Err("duplicate native watcher path".into());
            }
        }
        let replace = request
            .replace
            .into_iter()
            .map(decode_path)
            .collect::<Result<BTreeSet<_>, _>>()?;
        let probe_root = decode_path(request.probe)?;
        physical_roots(&mut next);
        // Bound run-loop threads even when workspaces arrive one at a time.
        const MAX_STREAMS: usize = 8;
        let unchanged = |stream: &NativeStream| {
            stream
                .paths
                .iter()
                .all(|(path, mode)| next.get(path) == Some(mode) && !replace.contains(path))
        };
        let mut missing = next.clone();
        let mut retained = 0;
        for stream in streams.iter().filter(|stream| unchanged(stream)) {
            retained += 1;
            for path in stream.paths.keys() {
                missing.remove(path);
            }
        }
        let compact = retained >= MAX_STREAMS && !missing.is_empty();
        if compact {
            missing = next.clone();
        }
        let mut initial_probe = None;
        let replacement = if missing.is_empty() {
            Ok(None)
        } else {
            start_stream(
                missing,
                probe_root,
                request.id,
                request.registration,
                output.clone(),
            )
            .and_then(|(stream, probe)| {
                // notify's commit waits for FSEventStreamStart. Only the first
                // install has no old stream or polling lease to hand off.
                if streams.is_empty() && request.registration == Registration::Update {
                    initial_probe = Some(probe);
                } else {
                    probe.verify()?;
                }
                Ok(Some(stream))
            })
        };
        let error = match replacement {
            Ok(new_stream) => {
                streams.retain(|old| !compact && unchanged(old));
                streams.extend(new_stream);
                None
            }
            Err(error) => Some(error),
        };
        write_frame(
            &mut *writer.lock().unwrap(),
            &Reply::Applied {
                id: request.id,
                error,
            },
        )?;
        // Let the caller open the next workspace while this helper checks
        // delivery. EOF triggers scoped polling and a baseline rescan.
        if let Some(probe) = initial_probe
            && probe.verify().is_err()
        {
            std::process::exit(1);
        }
    }
    Ok(())
}

fn is_mutation(kind: EventKind) -> bool {
    matches!(
        kind,
        EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
    )
}

#[cfg(test)]
#[path = "native_tests.rs"]
mod tests;
