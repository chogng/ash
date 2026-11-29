use super::check_cancelled;
use super::docker_context::ContextFiles;
use super::docker_context::DockerContext;
use super::engine_availability::CANCELLATION_INTERVAL;
use super::engine_availability::Refresh;
use std::collections::BTreeSet;
use std::io;
#[cfg(unix)]
use std::os::unix::fs::FileTypeExt;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;
use std::time::Instant;
#[cfg(unix)]
use tokio::io::AsyncReadExt;
#[cfg(unix)]
use tokio::io::AsyncWriteExt;

const WATCH_DURATION: Duration = Duration::from_secs(40);
const SOCKET_CHECK_INTERVAL: Duration = Duration::from_secs(20);

/// Watch context files even when the daemon itself can only be polled.
pub(super) fn wait(
    context: Option<&DockerContext>,
    files: &ContextFiles,
    available: bool,
    cancelled: &dyn Fn() -> bool,
    probe: impl Fn() -> Refresh,
) -> Option<io::Result<Refresh>> {
    let settings: BTreeSet<_> = files
        .paths()
        .flat_map(|path| {
            watch_target(path).into_iter().chain(
                dunce::canonicalize(path)
                    .ok()
                    .and_then(|resolved| watch_target(&resolved)),
            )
        })
        .collect();
    let watched: Vec<_> = settings.iter().cloned().collect();
    #[cfg(unix)]
    let (watched, ping) = {
        let mut watched = watched;
        let socket = context
            .and_then(DockerContext::socket)
            .and_then(|socket| prepare_socket_watch(socket, &mut watched));
        let ping = move || {
            socket
                .as_ref()
                .map(|(path, runtime)| runtime.block_on(socket_reachable(path)))
        };
        (watched, ping)
    };
    #[cfg(not(unix))]
    let ping = {
        let _ = context;
        || None
    };
    if watched.is_empty() {
        return None;
    }
    let watcher =
        NativeWatch::new(watched, settings.iter().map(|(path, _)| path.as_path())).ok()?;
    Some(wait_registered(
        ping, files, available, cancelled, probe, &watcher,
    ))
}

#[cfg(unix)]
fn prepare_socket_watch<'a>(
    socket: &'a Path,
    watched: &mut Vec<(PathBuf, PathBuf)>,
) -> Option<(&'a Path, tokio::runtime::Runtime)> {
    let targets = socket_paths(socket).and_then(|paths| {
        paths
            .iter()
            .map(|path| watch_target(path))
            .collect::<Option<Vec<_>>>()
    })?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_io()
        .enable_time()
        .build()
        .ok()?;
    watched.extend(targets);
    Some((socket, runtime))
}

#[cfg(unix)]
fn socket_paths(socket: &Path) -> Option<Vec<PathBuf>> {
    // Docker Desktop can leave /var/run/docker.sock pointing at a socket that is absent.
    let mut socket = socket.to_path_buf();
    let mut paths = Vec::new();
    for _ in 0..8 {
        paths.push(socket.clone());
        match std::fs::read_link(&socket) {
            Ok(link) => socket = socket.parent()?.join(link),
            Err(_) => {
                return match std::fs::symlink_metadata(&socket) {
                    Ok(metadata) if metadata.file_type().is_socket() => Some(paths),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Some(paths),
                    _ => None,
                };
            }
        }
    }
    None
}

fn watch_target(path: &Path) -> Option<(PathBuf, PathBuf)> {
    // A parent watch survives atomic replacements. Watch the nearest existing ancestor
    // when the immediate parent is missing, and re-arm as directories are created.
    let parent = path.ancestors().skip(1).find(|parent| parent.is_dir())?;
    let directory = dunce::canonicalize(parent).ok()?;
    Some((directory.join(path.strip_prefix(parent).ok()?), directory))
}

#[cfg(not(target_os = "macos"))]
struct NativeWatch {
    _watcher: notify::RecommendedWatcher,
    receiver: std::sync::mpsc::Receiver<io::Result<()>>,
}

#[cfg(not(target_os = "macos"))]
impl NativeWatch {
    fn new<'a>(
        watched: Vec<(PathBuf, PathBuf)>,
        _settings: impl Iterator<Item = &'a Path>,
    ) -> io::Result<Self> {
        use notify::EventKind;
        use notify::RecursiveMode;
        use notify::Watcher;
        use notify::event::ModifyKind;

        let (targets, directories): (Vec<_>, BTreeSet<_>) = watched.into_iter().unzip();
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let mut watcher =
            notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
                let hint = match result {
                    Ok(event)
                        if event.need_rescan()
                            || (!matches!(
                                event.kind,
                                EventKind::Access(_) | EventKind::Modify(ModifyKind::Metadata(_))
                            ) && event.paths.iter().any(|path| {
                                targets.iter().any(|target| target.starts_with(path))
                            })) =>
                    {
                        Ok(())
                    }
                    Ok(_) => return,
                    Err(error) => Err(io::Error::other(error)),
                };
                let _ = sender.try_send(hint);
            })
            .map_err(io::Error::other)?;
        for directory in directories {
            watcher
                .watch(&directory, RecursiveMode::NonRecursive)
                .map_err(io::Error::other)?;
        }
        Ok(Self {
            _watcher: watcher,
            receiver,
        })
    }

    fn changed(&self, timeout: Duration) -> io::Result<bool> {
        use std::sync::mpsc::RecvTimeoutError;
        match self.receiver.recv_timeout(timeout) {
            Ok(hint) => hint.map(|()| true),
            Err(RecvTimeoutError::Timeout) => Ok(false),
            Err(RecvTimeoutError::Disconnected) => {
                Err(io::Error::other("Docker file watch closed"))
            }
        }
    }
}

#[cfg(target_os = "macos")]
struct NativeWatch {
    watcher: kqueue::Watcher,
    paths: Vec<(PathBuf, Option<PathStamp>)>,
}

#[cfg(target_os = "macos")]
#[derive(Eq, PartialEq)]
struct PathStamp {
    device: u64,
    inode: u64,
    mode: u32,
    changed_at: (i64, i64),
}

#[cfg(target_os = "macos")]
impl PathStamp {
    fn read(path: &Path) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::symlink_metadata(path).ok()?;
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            mode: metadata.mode(),
            changed_at: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

#[cfg(target_os = "macos")]
impl NativeWatch {
    fn new<'a>(
        watched: Vec<(PathBuf, PathBuf)>,
        settings: impl Iterator<Item = &'a Path>,
    ) -> io::Result<Self> {
        use kqueue::EventFilter::EVFILT_VNODE;
        use kqueue::FilterFlag;

        // FSEvents can omit Unix socket creation. kqueue only needs the few parent
        // directory descriptors here; it does not open or recurse into workspace files.
        let paths = watched
            .iter()
            .flat_map(|(target, directory)| {
                target
                    .ancestors()
                    .take_while(move |path| *path != directory)
                    .map(Path::to_path_buf)
            })
            .collect::<BTreeSet<_>>();
        let paths = paths
            .into_iter()
            .map(|path| {
                let stamp = PathStamp::read(&path);
                (path, stamp)
            })
            .collect();
        let mut watcher = kqueue::Watcher::new()?;
        let flags = FilterFlag::NOTE_WRITE
            | FilterFlag::NOTE_DELETE
            | FilterFlag::NOTE_RENAME
            | FilterFlag::NOTE_REVOKE
            | FilterFlag::NOTE_ATTRIB;
        for directory in watched
            .into_iter()
            .map(|(_, directory)| directory)
            .collect::<BTreeSet<_>>()
        {
            watcher.add_filename(directory, EVFILT_VNODE, flags)?;
        }
        for config in settings.filter(|path| path.is_file()) {
            let _ = watcher.add_filename(config, EVFILT_VNODE, flags);
        }
        watcher.watch()?;
        Ok(Self { watcher, paths })
    }

    fn changed(&self, timeout: Duration) -> io::Result<bool> {
        use kqueue::EventData;
        use kqueue::Vnode;
        match self.watcher.poll(Some(timeout)).map(|event| event.data) {
            Some(EventData::Vnode(Vnode::Delete | Vnode::Rename | Vnode::Revoke)) => Ok(true),
            Some(EventData::Error(error)) => Err(error),
            Some(_) => Ok(self
                .paths
                .iter()
                .any(|(path, stamp)| PathStamp::read(path) != *stamp)),
            None => Ok(false),
        }
    }
}

fn wait_registered(
    ping: impl Fn() -> Option<bool>,
    files: &ContextFiles,
    available: bool,
    cancelled: &dyn Fn() -> bool,
    probe: impl Fn() -> Refresh,
    watcher: &NativeWatch,
) -> io::Result<Refresh> {
    if files.changed() {
        return Ok(Refresh::ContextChanged);
    }
    // Check after registering the watch to close the gap from the previous snapshot.
    let reachable = ping();
    if reachable.is_some_and(|reachable| reachable != available) {
        let observed = probe();
        if observed != Refresh::Availability(available) {
            check_cancelled(cancelled)?;
            return Ok(observed);
        }
    }
    let deadline = Instant::now()
        + if reachable.is_some() {
            WATCH_DURATION
        } else {
            super::AVAILABILITY_FALLBACK_INTERVAL
        };
    let mut next_check = Instant::now() + SOCKET_CHECK_INTERVAL;
    loop {
        check_cancelled(cancelled)?;
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return Ok(if files.changed() {
                Refresh::ContextChanged
            } else if reachable.is_some() {
                Refresh::Idle
            } else {
                probe()
            });
        };
        if watcher.changed(remaining.min(CANCELLATION_INTERVAL))? {
            if reachable.is_none() {
                // A watched ancestor may have appeared before the file itself. Resolve
                // the endpoint and re-arm from the new parent without probing the daemon.
                return Ok(if files.changed() {
                    Refresh::ContextChanged
                } else {
                    Refresh::Idle
                });
            }
            let observed = probe();
            check_cancelled(cancelled)?;
            return Ok(observed);
        }
        // A proxy can stop answering without unlinking its socket. Check it without spawning
        // Docker or reading container inventory, and confirm only a reachability change.
        if reachable.is_some() && Instant::now() >= next_check {
            if ping() != reachable || files.changed() {
                let observed = probe();
                check_cancelled(cancelled)?;
                return Ok(observed);
            }
            next_check = Instant::now() + SOCKET_CHECK_INTERVAL;
        }
    }
}

#[cfg(unix)]
async fn socket_reachable(socket: &Path) -> bool {
    matches!(
        tokio::time::timeout(Duration::from_secs(1), async {
            let mut connection = tokio::net::UnixStream::connect(socket).await?;
            connection
                .write_all(b"GET /_ping HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .await?;
            let mut status = [0; 12];
            connection.read_exact(&mut status).await?;
            Ok::<_, io::Error>(status == *b"HTTP/1.1 200" || status == *b"HTTP/1.0 200")
        })
        .await,
        Ok(Ok(true))
    )
}

#[cfg(test)]
#[path = "docker_watch_tests.rs"]
mod tests;
