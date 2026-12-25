//! File system calls can block indefinitely. Admit complete root snapshots on
//! the control thread, scan them in this killable process, then invalidate the baseline gap.

use super::*;
use crate::ingress::EventSender;
use std::os::unix::fs::MetadataExt;
use std::sync::Condvar;
use std::sync::Weak;

pub(super) type Roots = BTreeMap<PathBuf, (RecursiveMode, bool)>;

// Identical subscriptions can belong to independent Tokio runtimes. The native
// reader fans out to their bounded queues and never owns a runtime or a lease.
static SCANS: Mutex<Vec<Weak<ScanSlot>>> = Mutex::new(Vec::new());

struct ScanSlot {
    roots: Roots,
    interval: Duration,
    current: Mutex<Weak<SharedScan>>,
}

impl ScanSlot {
    fn get(roots: &Roots, interval: Duration) -> Arc<Self> {
        let mut scans = SCANS.lock().unwrap();
        scans.retain(|slot| slot.strong_count() > 0);
        if let Some(slot) = scans
            .iter()
            .filter_map(Weak::upgrade)
            .find(|slot| slot.interval == interval && slot.roots == *roots)
        {
            return slot;
        }
        let slot = Arc::new(Self {
            roots: roots.clone(),
            interval,
            current: Mutex::new(Weak::new()),
        });
        scans.push(Arc::downgrade(&slot));
        slot
    }
}

#[derive(Default)]
struct Listeners {
    ready: bool,
    sinks: Vec<Weak<EventSender>>,
}

impl Listeners {
    fn attach(&mut self, listener: &Arc<EventSender>) {
        self.sinks.push(Arc::downgrade(listener));
        // A late join needs one baseline hint. Before the initial scan completes,
        // wait for its real acknowledgement rather than enqueueing a duplicate.
        if self.ready {
            let _ = listener.send(Ok(Event::new(EventKind::Other).set_flag(Flag::Rescan)));
        }
    }

    fn dispatch(&mut self, event: notify::Result<Event>) {
        self.ready |= event.as_ref().is_ok_and(Event::need_rescan);
        for sink in self.sinks.iter().filter_map(Weak::upgrade) {
            let _ = sink.send(
                event
                    .as_ref()
                    .cloned()
                    .map_err(|err| notify::Error::generic(&err.to_string())),
            );
        }
    }
}

struct SharedScan {
    slot: Arc<ScanSlot>,
    listeners: Arc<Mutex<Listeners>>,
    helper: NativeWatcher,
}

pub(crate) struct PollingLease {
    scan: Arc<SharedScan>,
    listener: Arc<EventSender>,
}

impl Drop for PollingLease {
    fn drop(&mut self) {
        self.scan
            .listeners
            .lock()
            .unwrap()
            .sinks
            .retain(|entry| entry.as_ptr() != Arc::as_ptr(&self.listener));
    }
}

impl PollingLease {
    pub(crate) fn matches(&self, roots: &Roots) -> bool {
        self.scan.slot.roots == *roots && self.scan.helper.is_alive()
    }

    pub(crate) fn acquire(
        roots: &Roots,
        interval: Duration,
        events: EventSender,
    ) -> Result<Self, String> {
        let listener = Arc::new(events);
        // Only identical registrations wait for a helper startup or timeout.
        let slot = ScanSlot::get(roots, interval);
        let mut current = slot.current.lock().unwrap();
        if let Some(scan) = current.upgrade().filter(|scan| scan.helper.is_alive()) {
            scan.listeners.lock().unwrap().attach(&listener);
            return Ok(Self { scan, listener });
        }
        let listeners = Arc::new(Mutex::new(Listeners::default()));
        listeners.lock().unwrap().attach(&listener);
        let mut helper = start_helper(&listeners, || helper_command(HelperMode::Polling))?;
        helper.apply_polling(roots, &BTreeSet::new(), interval)?;
        let scan = Arc::new(SharedScan {
            slot: Arc::clone(&slot),
            listeners,
            helper,
        });
        *current = Arc::downgrade(&scan);
        Ok(Self { scan, listener })
    }
}

// Polling is also the last fallback when FSEvents is unavailable. A stalled
// launch is safe to retry only before sending roots. The failed helper has
// already been killed and joined, and the slot lock keeps concurrent leases together.
fn start_helper(
    listeners: &Arc<Mutex<Listeners>>,
    mut command: impl FnMut() -> Result<Command, String>,
) -> Result<NativeWatcher, String> {
    let mut start = || {
        let sinks = Arc::clone(listeners);
        NativeWatcher::spawn_with_sink(
            command()?,
            move |event| sinks.lock().unwrap().dispatch(event),
            REGISTER_TIMEOUT,
        )
    };
    match start() {
        Err(StartupError::Timeout) => {
            log::warn!("polling watcher timed out before Ready; restarting helper once");
            start()
        }
        result => result,
    }
    .map_err(StartupError::message)
}

/// Runs the private macOS polling helper; it loads no product state or credentials.
pub fn run_polling_watcher() -> Result<(), String> {
    run_with_scan(scan_roots)
}

type Snapshot = HashMap<PathBuf, Entry>;

#[derive(PartialEq)]
pub(super) struct Entry {
    identity: (u64, u64),
    modified: (i64, i64),
    changed: (i64, i64),
    size: u64,
    directory: bool,
}

// An explicit watch inside a generated tree still works. Do not follow nested
// symlinks (notably Bazel execroots) or read file bodies to detect edits.
fn generated(path: &std::path::Path) -> bool {
    path.ends_with(".build")
        || path.ends_with("node_modules")
        || path.ends_with(".git/objects")
        || path.ends_with(".git/subtree-cache")
        || (path.ends_with("target") && path.with_file_name("Cargo.toml").is_file())
}

fn scan_roots(roots: &Roots) -> Snapshot {
    let mut entries = Snapshot::new();
    let mut traversed = std::collections::HashSet::new();
    for (root, (mode, _)) in roots {
        let recursive = *mode == RecursiveMode::Recursive;
        let mut pending = vec![root.clone()];
        while let Some(path) = pending.pop() {
            let explicit = &path == root;
            let meta = if explicit {
                std::fs::metadata(&path)
            } else {
                std::fs::symlink_metadata(&path)
            };
            let Ok(meta) = meta else { continue };
            let directory = meta.is_dir();
            entries.insert(
                path.clone(),
                Entry {
                    identity: (meta.dev(), meta.ino()),
                    modified: (meta.mtime(), meta.mtime_nsec()),
                    changed: (meta.ctime(), meta.ctime_nsec()),
                    size: meta.len(),
                    directory,
                },
            );
            if directory
                && (explicit || (recursive && !generated(&path)))
                && (!recursive || traversed.insert(path.clone()))
                && let Ok(children) = std::fs::read_dir(path)
            {
                pending.extend(children.flatten().map(|child| child.path()));
            }
        }
    }
    entries
}

fn publish_changes(
    previous: &Snapshot,
    current: &Snapshot,
    writer: &Mutex<UnixStream>,
) -> Result<bool, String> {
    let mut topology = Vec::new();
    let mut contents = Vec::new();
    let mut metadata = Vec::new();
    let mut bytes = 0;
    for (path, entry) in current {
        let target = match previous.get(path) {
            Some(old) if old == entry => continue,
            Some(old) if old.identity == entry.identity && !entry.directory => &mut contents,
            Some(old) if old.identity == entry.identity => &mut metadata,
            _ => &mut topology,
        };
        bytes += path.as_os_str().len();
        if bytes > 256 * 1024 {
            break;
        }
        target.push(path.as_os_str().as_bytes().to_vec());
    }
    for path in previous.keys().filter(|path| !current.contains_key(*path)) {
        bytes += path.as_os_str().len();
        if bytes > 256 * 1024 {
            break;
        }
        topology.push(path.as_os_str().as_bytes().to_vec());
    }
    if bytes > 256 * 1024 || topology.len() + contents.len() + metadata.len() > MAX_PATHS {
        write_frame(&mut *writer.lock().unwrap(), &Reply::Rescan {})?;
    } else {
        for (kind, paths) in [
            (Change::Topology, topology),
            (Change::Content, contents),
            (Change::Metadata, metadata),
        ] {
            if !paths.is_empty() {
                write_frame(
                    &mut *writer.lock().unwrap(),
                    &Reply::Changed {
                        kind,
                        paths: paths.into_iter().map(Into::into).collect(),
                    },
                )?;
            }
        }
    }
    Ok(bytes != 0)
}

pub(super) fn run_with_scan(mut scan: impl FnMut(&Roots) -> Snapshot) -> Result<(), String> {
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
    let desired: Arc<(Mutex<Option<(Roots, BTreeSet<PathBuf>, u64)>>, Condvar)> =
        Arc::new((Mutex::new(None), Condvar::new()));
    write_frame(
        &mut *writer.lock().unwrap(),
        &Reply::Ready { version: VERSION },
    )?;
    let pending = Arc::clone(&desired);
    let replies = Arc::clone(&writer);
    thread::Builder::new()
        .name("ash-polling-watcher-control".into())
        .spawn(move || {
            let mut reader = BufReader::new(socket);
            let mut last_id = 0;
            let mut interval = None;
            loop {
                let request = match read_frame::<WatchRequest>(&mut reader) {
                    Ok(Some(request)) => request,
                    Ok(None) => std::process::exit(0),
                    Err(_) => std::process::exit(1),
                };
                let id = request.id;
                let result = decode_roots(request, last_id, interval);
                let error = match result {
                    Ok((roots, mut replaced, next_interval)) => {
                        last_id = id;
                        interval = Some(next_interval);
                        // Only the latest complete snapshot is retained while a scan is busy.
                        let mut latest = pending.0.lock().unwrap();
                        if let Some((_, previous_replaced, _)) = latest.take() {
                            replaced.extend(previous_replaced);
                        }
                        // Re-added roots carry their own replacement marker. Retain only
                        // current roots so a blocked scan cannot accumulate removed-path tombstones.
                        replaced.retain(|path| roots.contains_key(path));
                        *latest = Some((roots, replaced, next_interval));
                        drop(latest);
                        pending.1.notify_one();
                        None
                    }
                    Err(error) => Some(ApplyFailure::Path(error)),
                };
                if write_frame(&mut *replies.lock().unwrap(), &Reply::Applied { id, error })
                    .is_err()
                {
                    std::process::exit(1);
                }
            }
        })
        .map_err(|error| error.to_string())?;
    let mut active = Roots::new();
    let mut previous = Snapshot::new();
    let mut interval = Duration::ZERO;
    let mut delay = Duration::ZERO;
    loop {
        let baseline = {
            let mut next = desired.0.lock().unwrap();
            if active.is_empty() {
                next = desired.1.wait_while(next, |next| next.is_none()).unwrap();
            } else if next.is_none() {
                next = desired
                    .1
                    .wait_timeout_while(next, delay, |next| next.is_none())
                    .unwrap()
                    .0;
            }
            if let Some((roots, replaced, millis)) = next.take() {
                if roots == active && replaced.is_empty() {
                    continue;
                }
                active = roots;
                interval = Duration::from_millis(millis);
                true
            } else {
                false
            }
        };
        if active.is_empty() {
            previous = Snapshot::new();
            continue;
        }
        let start = Instant::now();
        let current = scan(&active);
        let changed = if baseline {
            write_frame(&mut *writer.lock().unwrap(), &Reply::Rescan {})?;
            true
        } else {
            publish_changes(&previous, &current, &writer)?
        };
        // Bound scanning duty on large worktrees. Small subscriptions retain
        // their configured latency.
        delay = if current.len() < 1024 {
            interval
        } else {
            let ceiling = interval.max(Duration::from_secs(5));
            let next = if changed { interval } else { delay * 2 };
            next.max(start.elapsed() * 10).min(ceiling)
        };
        previous = current;
    }
}

fn decode_roots(
    request: WatchRequest,
    last_id: u64,
    interval: Option<u64>,
) -> Result<(Roots, BTreeSet<PathBuf>, u64), String> {
    let millis = request
        .polling_interval_millis
        .ok_or("missing polling interval")?;
    if request.registration != Registration::Update
        || request.id <= last_id
        || !(1..=60_000).contains(&millis)
        || interval.is_some_and(|interval| interval != millis)
        || request.paths.len() > MAX_PATHS
        || request.replace.len() > MAX_PATHS
        || !request.probe.is_empty()
    {
        return Err("invalid polling watcher snapshot".into());
    }
    let mut roots = Roots::new();
    for path in request.paths {
        if roots
            .insert(
                decode_path(path.path)?,
                (
                    if path.recursive {
                        RecursiveMode::Recursive
                    } else {
                        RecursiveMode::NonRecursive
                    },
                    path.contents,
                ),
            )
            .is_some()
        {
            return Err("duplicate polling watcher root".into());
        }
    }
    let replaced = request
        .replace
        .into_iter()
        .map(decode_path)
        .collect::<Result<BTreeSet<_>, _>>()?;
    Ok((roots, replaced, millis))
}

#[cfg(test)]
#[path = "polling_tests.rs"]
mod tests;
