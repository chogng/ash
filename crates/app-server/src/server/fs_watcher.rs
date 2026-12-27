use super::update_broker::UpdateBroker;
use ash_app_server_protocol::protocol::fs::FsChanged;
use ash_file_access::Dir;
use ash_file_watcher::DebouncedWatchReceiver;
use ash_file_watcher::FileWatcher;
use ash_file_watcher::FileWatcherBackend;
use ash_file_watcher::FileWatcherEvent;
use ash_file_watcher::FileWatcherSubscriber;
use ash_file_watcher::Receiver;
use ash_file_watcher::WatchPath;
use ash_file_watcher::WatchRegistration;
use ash_protocol::SessionId;
#[cfg(test)]
use std::collections::BTreeSet;
use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;
use std::time::Duration;
use tokio::runtime::Handle;

const FILE_SYSTEM_WATCH_INITIAL: Duration = Duration::from_millis(8);
const FILE_SYSTEM_WATCH_MAXIMUM: Duration = Duration::from_millis(75);
const FILE_SYSTEM_WATCH_STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
const ALIASED_PATH_POLL_INTERVAL: Duration = Duration::from_millis(100);

/// Receives projected Directory filesystem invalidations before client publication.
///
/// Implementations must keep the callback bounded because each subscriber processes one event at a time.
pub(crate) trait DirFileChangeSink: Send + Sync {
    fn files_changed(&self, changed: &FsChanged);
}

pub(crate) trait SessionDirFileChangeSink: Send + Sync {
    fn session_files_changed(
        &self,
        session_id: &SessionId,
        root: &std::path::Path,
        changed: &FsChanged,
    );
}

enum FileSystemWatcherObservers {
    Required,
    Managed(Arc<WatchGroup>),
    Workspace,
    ExactFile {
        relative: PathBuf,
        grant: ash_file_access::Grant,
        authority: Option<Arc<ash_config::ConfigStore>>,
    },
    EnvironmentRuntime {
        changes: Arc<dyn DirFileChangeSink>,
    },
    SessionDir {
        session_id: SessionId,
        root: PathBuf,
        changes: Arc<dyn SessionDirFileChangeSink>,
    },
}

pub(super) struct FileSystemWatcher {
    worker: crate::host_runtime::Worker,
}

impl FileSystemWatcher {
    pub(super) async fn shutdown(self) {
        self.worker.shutdown().await;
    }

    pub(super) fn start(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
    ) -> Result<Self, FileSystemWatcherError> {
        Self::start_inner(
            executor,
            dir,
            updates,
            None,
            FileSystemWatcherObservers::Required,
        )
    }

    pub(super) fn start_for_dir(
        executor: &Handle,
        managed: &ManagedWatchers,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: String,
    ) -> Result<Self, FileSystemWatcherError> {
        let group = managed.acquire(watcher_backend(&dir));
        Self::start_inner(
            executor,
            dir,
            updates,
            Some(dir_id),
            FileSystemWatcherObservers::Managed(group),
        )
    }

    /// Observes atomic replacement of one authorized metadata file without publishing siblings.
    pub(super) fn start_for_file(
        executor: &Handle,
        grant: ash_file_access::Grant,
        updates: Arc<UpdateBroker>,
        dir_id: String,
        relative: PathBuf,
        authority: Option<Arc<ash_config::ConfigStore>>,
    ) -> Result<Self, FileSystemWatcherError> {
        Self::start_inner(
            executor,
            grant.dir().clone(),
            updates,
            Some(dir_id),
            FileSystemWatcherObservers::ExactFile {
                relative,
                grant,
                authority,
            },
        )
    }

    pub(super) fn start_for_workspace(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
    ) -> Option<Self> {
        Self::start_optional(
            executor,
            dir,
            updates,
            dir_id,
            FileSystemWatcherObservers::Workspace,
        )
    }

    pub(super) fn start_with_observers(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        changes: Arc<dyn DirFileChangeSink>,
    ) -> Option<Self> {
        Self::start_optional(
            executor,
            dir,
            updates,
            None,
            FileSystemWatcherObservers::EnvironmentRuntime { changes },
        )
    }

    pub(super) fn start_for_session_directory(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        session_id: SessionId,
        changes: Arc<dyn SessionDirFileChangeSink>,
    ) -> Option<Self> {
        let root = dir.canonical_path().to_path_buf();
        Self::start_optional(
            executor,
            dir,
            updates,
            None,
            FileSystemWatcherObservers::SessionDir {
                session_id,
                root,
                changes,
            },
        )
    }

    fn start_optional(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
        observers: FileSystemWatcherObservers,
    ) -> Option<Self> {
        Self::start_inner(executor, dir, updates, dir_id, observers)
            .inspect_err(|error| {
                eprintln!("App Server directory auto-refresh unavailable: {error}")
            })
            .ok()
    }

    fn start_inner(
        executor: &Handle,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
        observers: FileSystemWatcherObservers,
    ) -> Result<Self, FileSystemWatcherError> {
        let (startup, startup_rx) = std::sync::mpsc::sync_channel(1);
        let worker = crate::host_runtime::spawn_worker(executor, |stop| {
            watch_dir(dir, updates, dir_id, observers, stop, startup)
        });
        crate::host_runtime::blocking(|| {
            startup_rx.recv_timeout(FILE_SYSTEM_WATCH_STARTUP_TIMEOUT)
        })
        .map_err(|error| {
            FileSystemWatcherError(format!("filesystem watcher did not become ready: {error}"))
        })?
        .map_err(FileSystemWatcherError)?;
        Ok(Self { worker })
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct FileSystemWatcherError(String);

impl fmt::Display for FileSystemWatcherError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for FileSystemWatcherError {}

// Only server-managed thread directories share this failure domain. Each subscriber
// still registers its own paths. The last lease releases the helper and event loop.
#[derive(Default)]
pub(super) struct ManagedWatchers(Mutex<Vec<Weak<WatchGroup>>>);

impl ManagedWatchers {
    fn acquire(&self, backend: FileWatcherBackend) -> Arc<WatchGroup> {
        let mut groups = self.0.lock().unwrap();
        groups.retain(|group| group.strong_count() > 0);
        if let Some(group) = groups
            .iter()
            .filter_map(Weak::upgrade)
            .find(|group| group.backend == backend)
        {
            return group;
        }
        let group = Arc::new(WatchGroup {
            backend,
            paths: Vec::new(),
            watcher: Arc::default(),
        });
        groups.push(Arc::downgrade(&group));
        group
    }

    pub(super) fn git_backend(&self, executor: &Handle) -> Result<Arc<FileWatcher>, String> {
        let _entered = executor.enter();
        self.acquire(FileWatcherBackend::Recommended)
            .backend_watcher()
    }
}

// Track live scopes separately from the helper. A released ancestor
// must not attract unrelated sibling roots to the same failure domain.
struct WatchGroup {
    backend: FileWatcherBackend,
    paths: Vec<WatchPath>,
    watcher: Arc<OnceLock<Result<Arc<FileWatcher>, String>>>,
}

impl WatchGroup {
    fn overlaps(&self, paths: &[WatchPath]) -> bool {
        self.paths.iter().any(|a| {
            paths.iter().any(|b| {
                (a.recursive && b.path.starts_with(&a.path))
                    || (b.recursive && a.path.starts_with(&b.path))
            })
        })
    }

    fn acquire(backend: FileWatcherBackend, paths: &[WatchPath]) -> Arc<Self> {
        // The native backend publishes through its creating runtime's event loop.
        // A watch owned by another host must survive this host shutting down.
        let runtime = Handle::current().id();
        static GROUPS: Mutex<Vec<(tokio::runtime::Id, Weak<WatchGroup>)>> = Mutex::new(Vec::new());
        let mut groups = GROUPS.lock().unwrap();
        groups.retain(|(_, group)| group.strong_count() > 0);
        if let Some(group) = groups
            .iter()
            .filter(|(id, _)| *id == runtime)
            .filter_map(|(_, group)| group.upgrade())
            .find(|group| group.backend == backend && group.paths == paths)
        {
            return group;
        }
        let watcher = if cfg!(target_os = "macos") && backend == FileWatcherBackend::Recommended {
            groups
                .iter()
                .filter(|(id, _)| *id == runtime)
                .filter_map(|(_, group)| group.upgrade())
                .find(|group| group.backend == backend && group.overlaps(paths))
                .map(|group| group.watcher.clone())
                .unwrap_or_default()
        } else {
            Arc::default()
        };
        let group = Arc::new(Self {
            backend,
            paths: paths.to_vec(),
            watcher,
        });
        groups.push((runtime, Arc::downgrade(&group)));
        group
    }
}

struct ActiveWatch {
    _group: Arc<WatchGroup>,
    _registration: WatchRegistration,
    _subscriber: FileWatcherSubscriber,
    receiver: Receiver,
}

#[cfg(test)]
pub(super) static FAIL_NEXT_WATCH: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());

fn register(backend: FileWatcherBackend, paths: &[WatchPath]) -> Result<ActiveWatch, String> {
    register_group(WatchGroup::acquire(backend, paths), paths)
}

impl WatchGroup {
    fn backend_watcher(&self) -> Result<Arc<FileWatcher>, String> {
        let backend = self.backend;
        self.watcher
            .get_or_init(|| {
                FileWatcher::new_with_backend(backend)
                    .map(Arc::new)
                    .map_err(|error| format!("failed to initialize {backend:?} watcher: {error}"))
            })
            .clone()
    }
}

fn register_group(group: Arc<WatchGroup>, paths: &[WatchPath]) -> Result<ActiveWatch, String> {
    #[cfg(test)]
    if paths
        .iter()
        .any(|path| FAIL_NEXT_WATCH.lock().unwrap().remove(&path.path))
    {
        return Err("injected watcher registration failure".into());
    }
    let backend = group.backend;
    let watcher = group.backend_watcher()?;
    let (subscriber, receiver) = watcher.add_subscriber();
    let registration = subscriber
        .register_paths(paths.to_vec())
        .map_err(|error| format!("failed to register {backend:?} watcher: {error}"))?;
    Ok(ActiveWatch {
        _group: group,
        _registration: registration,
        _subscriber: subscriber,
        receiver,
    })
}

// The first registration already failed. Try polling immediately for a native
// watch, then retry the preferred backend with bounded, interruptible backoff.
async fn recover_watch<T>(
    backend: FileWatcherBackend,
    mut error: String,
    mut register: impl FnMut(FileWatcherBackend) -> Result<T, String>,
    shutdown: &ash_async_utils::CancellationToken,
    delays: &[Duration],
) -> Option<T> {
    let mut delays = delays.iter();
    loop {
        if backend == FileWatcherBackend::Recommended {
            log::warn!("{error}; falling back to polling");
            match register(FileWatcherBackend::Polling {
                interval: Duration::from_secs(1),
            }) {
                Ok(watch) => return Some(watch),
                Err(failure) => error = failure,
            }
        }
        let Some(delay) = delays.next() else {
            eprintln!("App Server directory auto-refresh disabled after retries: {error}");
            return None;
        };
        log::warn!("{error}; retrying directory watch in {delay:?}");
        tokio::select! {
            biased;
            _ = shutdown.cancelled() => return None,
            _ = tokio::time::sleep(*delay) => {}
        }
        match register(backend) {
            Ok(watch) => return Some(watch),
            Err(failure) => error = failure,
        }
    }
}

async fn watch_dir(
    dir: Dir,
    updates: Arc<UpdateBroker>,
    dir_id: Option<String>,
    observers: FileSystemWatcherObservers,
    shutdown: ash_async_utils::CancellationToken,
    startup: std::sync::mpsc::SyncSender<Result<(), String>>,
) {
    let optional = !matches!(
        observers,
        FileSystemWatcherObservers::Required
            | FileSystemWatcherObservers::Managed(_)
            | FileSystemWatcherObservers::ExactFile { .. }
    );
    let managed = match &observers {
        FileSystemWatcherObservers::Managed(group) => Some(group.clone()),
        _ => None,
    };
    let exact_file = match &observers {
        FileSystemWatcherObservers::ExactFile {
            relative,
            grant,
            authority,
        } => Some((relative.clone(), grant.clone(), authority.clone())),
        _ => None,
    };
    let (changes, session_changes) = match observers {
        FileSystemWatcherObservers::Required
        | FileSystemWatcherObservers::Managed(_)
        | FileSystemWatcherObservers::Workspace
        | FileSystemWatcherObservers::ExactFile { .. } => (None, None),
        FileSystemWatcherObservers::EnvironmentRuntime { changes } => (Some(changes), None),
        FileSystemWatcherObservers::SessionDir {
            session_id,
            root,
            changes,
        } => (None, Some((session_id, root, changes))),
    };
    let paths = if let Some((relative, _, _)) = &exact_file {
        vec![WatchPath {
            path: dir
                .canonical_path()
                .join(relative)
                .parent()
                .expect("relative file has a parent")
                .to_path_buf(),
            recursive: false,
        }]
    } else {
        vec![
            WatchPath {
                path: dir.requested_path().to_path_buf(),
                recursive: true,
            },
            WatchPath {
                path: dir.canonical_path().to_path_buf(),
                recursive: true,
            },
        ]
    };
    let backend = watcher_backend(&dir);
    let register_backend = |backend| {
        tokio::task::block_in_place(|| match &managed {
            Some(group) => register_group(group.clone(), &paths),
            None => register(backend, &paths),
        })
    };
    let watch = match register_backend(backend) {
        Err(error) if !optional => {
            let _ = startup.send(Err(error));
            return;
        }
        result => result,
    };
    if startup.send(Ok(())).is_err() {
        return;
    }
    let rescan = || {
        tokio::task::block_in_place(|| {
            if let Some(changes) = &changes {
                changes.files_changed(&FsChanged::RescanRequired {
                    dir_id: dir_id.clone(),
                });
            }
            if let Some((session_id, root, changes)) = &session_changes {
                changes.session_files_changed(
                    session_id,
                    root,
                    &FsChanged::RescanRequired { dir_id: None },
                );
            }
        })
    };
    rescan();
    let watch = match watch {
        Ok(watch) => watch,
        Err(error) => {
            eprintln!("App Server directory auto-refresh interrupted: {error}");
            let delays = [
                Duration::from_secs(1),
                Duration::from_secs(2),
                Duration::from_secs(4),
            ];
            let Some(watch) =
                recover_watch(backend, error, register_backend, &shutdown, &delays).await
            else {
                return;
            };
            if shutdown.is_cancelled() {
                return;
            }
            eprintln!("App Server directory auto-refresh restored");
            rescan();
            // Session directories have a private sink, not a workspace route.
            if session_changes.is_none() {
                updates.publish_fs_changed(FsChanged::RescanRequired {
                    dir_id: dir_id.clone(),
                });
            }
            watch
        }
    };
    let ActiveWatch {
        _group,
        _registration,
        _subscriber,
        receiver,
    } = watch;
    let mut receiver = DebouncedWatchReceiver::adaptive(
        receiver,
        FILE_SYSTEM_WATCH_INITIAL,
        FILE_SYSTEM_WATCH_MAXIMUM,
    );
    loop {
        let event = tokio::select! {
            biased;
            _ = shutdown.cancelled() => break,
            event = receiver.recv() => event,
        };
        let Some(event) = event else { break };
        // Grant checks and session sinks may synchronously read configuration.
        tokio::task::block_in_place(|| {
            if let Some(mut changed) = project_event(&dir, dir_id.as_deref(), event) {
                if let Some((relative, grant, authority)) = &exact_file {
                    let allowed = match grant.source() {
                        ash_file_access::GrantSource::OrganizationPolicy => true,
                        ash_file_access::GrantSource::ExplicitUser
                        | ash_file_access::GrantSource::HostConfiguration => {
                            authority.as_ref().is_none_or(|store| {
                                store.read_snapshot().is_ok_and(|snapshot| {
                                    snapshot
                                        .values
                                        .directory_grants
                                        .restrict_issued_grant(grant)
                                        .allows(ash_file_access::Permission::WatchFiles)
                                })
                            })
                        }
                    };
                    if !allowed {
                        grant.revoke();
                    }
                    if !grant.is_active() {
                        return;
                    }
                    let Some(filtered) = project_exact_file_event(relative, changed) else {
                        return;
                    };
                    changed = filtered;
                }
                if let Some(changes) = &changes {
                    changes.files_changed(&changed);
                }
                if let Some((session_id, root, changes)) = &session_changes {
                    changes.session_files_changed(session_id, root, &changed);
                } else {
                    updates.publish_fs_changed(changed);
                }
            }
        });
    }
    tokio::task::block_in_place(|| drop((_registration, _subscriber, _group)));
}

fn project_exact_file_event(relative: &std::path::Path, changed: FsChanged) -> Option<FsChanged> {
    match changed {
        FsChanged::PathsChanged { dir_id, paths } if paths.iter().any(|path| path == relative) => {
            Some(FsChanged::PathsChanged {
                dir_id,
                paths: vec![relative.to_path_buf()],
            })
        }
        FsChanged::RescanRequired { dir_id } => Some(FsChanged::PathsChanged {
            dir_id,
            paths: vec![relative.to_path_buf()],
        }),
        FsChanged::PathsChanged { .. } => None,
    }
}

fn watcher_backend(dir: &Dir) -> FileWatcherBackend {
    #[cfg(test)]
    if std::env::var_os("ASH_TEST_NATIVE_FS_WATCHER").is_none() {
        // The App Server suite opens many independent environment runtimes concurrently. Polling
        // preserves real invalidation behavior without exhausting platform watcher handles.
        return FileWatcherBackend::Polling {
            interval: ALIASED_PATH_POLL_INTERVAL,
        };
    }
    if dir.requested_path() == dir.canonical_path() {
        FileWatcherBackend::Recommended
    } else {
        FileWatcherBackend::Polling {
            interval: ALIASED_PATH_POLL_INTERVAL,
        }
    }
}

fn project_event(dir: &Dir, dir_id: Option<&str>, event: FileWatcherEvent) -> Option<FsChanged> {
    match event {
        FileWatcherEvent::PathsChanged { paths } => {
            let mut paths = paths
                .into_iter()
                .filter_map(|path| dir.project_observed_path(path))
                .collect::<Vec<_>>();
            paths.sort();
            paths.dedup();
            (!paths.is_empty()).then_some(FsChanged::PathsChanged {
                dir_id: dir_id.map(str::to_owned),
                paths,
            })
        }
        FileWatcherEvent::RescanRequired { .. } => Some(FsChanged::RescanRequired {
            dir_id: dir_id.map(str::to_owned),
        }),
    }
}

#[cfg(test)]
#[path = "fs_watcher_tests.rs"]
mod tests;
