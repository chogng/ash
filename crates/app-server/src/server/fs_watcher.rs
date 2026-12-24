use super::codebase_runtime::CodebaseRuntime;
use super::codebase_runtime::CodebaseRuntimeState;
use super::semantic_index_job::SemanticIndexJobController;
use super::semantic_index_job::SemanticIndexJobState;
use super::symbol_index_runtime::SymbolIndexRuntime;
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
use std::collections::BTreeSet;
use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;
use std::sync::mpsc::SyncSender;
use std::thread::JoinHandle;
use std::time::Duration;

const FILE_SYSTEM_WATCH_INITIAL: Duration = Duration::from_millis(8);
const FILE_SYSTEM_WATCH_MAXIMUM: Duration = Duration::from_millis(75);
const FILE_SYSTEM_WATCH_STARTUP_TIMEOUT: Duration = Duration::from_secs(15);
// A slow index scan must not turn an otherwise bounded watcher into an
// unbounded backlog. Overflow retains one request to rebuild the owned root.
const MAX_INDEX_REFRESH_PATHS: usize = 4096;
const MAX_INDEX_REFRESH_BYTES: usize = 1024 * 1024;
const INDEX_RESCAN_INTERVAL: Duration = Duration::from_secs(1);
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
        codebase: Arc<CodebaseRuntime>,
        symbol_index: Arc<SymbolIndexRuntime>,
        codebase_semantic: Option<Arc<SemanticIndexJobController>>,
        changes: Arc<dyn DirFileChangeSink>,
    },
    SessionDir {
        session_id: SessionId,
        root: PathBuf,
        changes: Arc<dyn SessionDirFileChangeSink>,
    },
}

#[derive(Default)]
enum PendingIndexRefresh {
    #[default]
    None,
    Paths {
        paths: BTreeSet<PathBuf>,
        bytes: usize,
    },
    Rebuild,
}

impl PendingIndexRefresh {
    fn merge(&mut self, event: FileWatcherEvent) {
        match event {
            FileWatcherEvent::RescanRequired { .. } => *self = Self::Rebuild,
            FileWatcherEvent::PathsChanged { paths: changed } => {
                if matches!(self, Self::None) {
                    *self = Self::Paths {
                        paths: BTreeSet::new(),
                        bytes: 0,
                    };
                }
                if let Self::Paths { paths, bytes } = self {
                    for path in changed {
                        if paths.contains(&path) {
                            continue;
                        }
                        let size = path.capacity();
                        if paths.len() >= MAX_INDEX_REFRESH_PATHS
                            || size > MAX_INDEX_REFRESH_BYTES.saturating_sub(*bytes)
                        {
                            *self = Self::Rebuild;
                            break;
                        }
                        paths.insert(path);
                        *bytes += size;
                    }
                }
            }
        }
    }

    fn take_event(&mut self) -> Option<FileWatcherEvent> {
        match std::mem::take(self) {
            Self::None => None,
            Self::Paths { paths, .. } => Some(FileWatcherEvent::PathsChanged {
                paths: paths.into_iter().collect(),
            }),
            Self::Rebuild => Some(FileWatcherEvent::RescanRequired {
                watched_paths: Vec::new(),
            }),
        }
    }
}

struct CodebaseRefreshWorker {
    cancellation: ash_async_utils::CancellationSource,
    pending: Arc<Mutex<PendingIndexRefresh>>,
    wake: Option<SyncSender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl CodebaseRefreshWorker {
    fn start(
        runtime: Arc<CodebaseRuntime>,
        symbol_index: Arc<SymbolIndexRuntime>,
        semantic: Option<Arc<SemanticIndexJobController>>,
    ) -> Result<Self, String> {
        let cancellation = ash_async_utils::CancellationSource::new();
        let cancelled = cancellation.token();
        let pending = Arc::new(Mutex::new(PendingIndexRefresh::None));
        let (wake, receiver) = std::sync::mpsc::sync_channel(1);
        let worker_runtime = Arc::clone(&runtime);
        let worker_pending = Arc::clone(&pending);
        let thread = std::thread::Builder::new()
            .name("ash-codebase-refresh".into())
            .spawn(move || {
                ash_async_utils::block_on(async move {
                    let mut next_rescan = None;
                    'refresh: while receiver.recv().is_ok() {
                        if cancelled.is_cancelled() {
                            break;
                        }
                        let event = loop {
                            let mut pending = worker_pending
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            let delay = if matches!(*pending, PendingIndexRefresh::Rebuild) {
                                next_rescan.and_then(|deadline: std::time::Instant| {
                                    deadline.checked_duration_since(std::time::Instant::now())
                                })
                            } else {
                                None
                            };
                            let Some(delay) = delay else {
                                break pending.take_event();
                            };
                            // Keep the invalidation pending during cooldown. Check and take
                            // under the same lock so a path burst promoted to Rebuild cannot
                            // race past the limit. Disconnect cancels the wait on shutdown.
                            drop(pending);
                            match receiver.recv_timeout(delay) {
                                Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                                    break 'refresh;
                                }
                            }
                        };
                        if let Some(event) = event {
                            let full_rescan =
                                matches!(event, FileWatcherEvent::RescanRequired { .. });
                            let previous_generation = worker_runtime
                                .index()
                                .snapshot()
                                .await
                                .map(|snapshot| snapshot.generation)
                                .ok();
                            worker_runtime.apply_watcher_event(&event, &cancelled).await;
                            if full_rescan {
                                next_rescan =
                                    Some(std::time::Instant::now() + INDEX_RESCAN_INTERVAL);
                            }
                            if cancelled.is_cancelled() {
                                break;
                            }
                            let current_generation = worker_runtime
                                .index()
                                .snapshot()
                                .await
                                .map(|snapshot| snapshot.generation)
                                .ok();
                            let verified_rescan = full_rescan
                                && matches!(worker_runtime.state(), CodebaseRuntimeState::Ready(_));
                            if previous_generation != current_generation || verified_rescan {
                                if let Err(error) =
                                    worker_runtime.index().handoff_matching_overlays().await
                                {
                                    log::warn!("codebase overlay handoff failed: {error}");
                                }
                                if let Err(error) = symbol_index.reconcile().await {
                                    log::warn!("symbol-index reconcile failed: {error}");
                                }
                                if let Err(error) = symbol_index.reconcile_overlay() {
                                    log::warn!("symbol-index overlay reconcile failed: {error}");
                                }
                                if let Some(semantic) = &semantic {
                                    // A persisted source index can already match a startup rescan,
                                    // while the selected model still has no matching vectors. Do
                                    // not cancel a current sync or rebuild ready vectors for a
                                    // duplicate hint that leaves the source generation unchanged.
                                    if previous_generation != current_generation
                                        || matches!(
                                            semantic.snapshot().state,
                                            SemanticIndexJobState::Idle
                                                | SemanticIndexJobState::Stale
                                        )
                                    {
                                        semantic.schedule().await;
                                    }
                                }
                            }
                        }
                    }
                })
            })
            .map_err(|error| format!("failed to initialize codebase refresh worker: {error}"))?;
        Ok(Self {
            cancellation,
            pending,
            wake: Some(wake),
            thread: Some(thread),
        })
    }

    fn schedule(&self, event: FileWatcherEvent) {
        // Cancellation is owned by the semantic job; the lexical worker publishes the next exact
        // generation before asking it to resume.
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .merge(event);
        if let Some(wake) = &self.wake {
            match wake.try_send(()) {
                Ok(()) | Err(std::sync::mpsc::TrySendError::Full(())) => {}
                Err(std::sync::mpsc::TrySendError::Disconnected(())) => {
                    log::warn!("codebase refresh worker stopped unexpectedly");
                }
            }
        }
    }
}

impl Drop for CodebaseRefreshWorker {
    fn drop(&mut self) {
        self.cancellation.cancel();
        self.wake.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

// Registration and teardown can wait on OS helpers. Keep them off the
// application runtime and let Tokio replace a blocked watcher worker.
fn watch_runtime() -> Result<&'static tokio::runtime::Runtime, FileSystemWatcherError> {
    static RUNTIME: OnceLock<Result<tokio::runtime::Runtime, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .thread_name("ash-file-system-watcher")
                .thread_keep_alive(Duration::from_millis(250))
                .enable_time()
                .build()
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(|error| FileSystemWatcherError(error.clone()))
}

#[derive(Default)]
pub(super) struct FileSystemWatcher {
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    stopped: Option<Mutex<std::sync::mpsc::Receiver<()>>>,
}

impl FileSystemWatcher {
    pub(super) fn start(
        dir: Dir,
        updates: Arc<UpdateBroker>,
    ) -> Result<Self, FileSystemWatcherError> {
        Self::start_inner(dir, updates, None, FileSystemWatcherObservers::Required)
    }

    pub(super) fn start_for_dir(
        managed: &ManagedWatchers,
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: String,
    ) -> Result<Self, FileSystemWatcherError> {
        let group = managed.acquire(watcher_backend(&dir));
        Self::start_inner(
            dir,
            updates,
            Some(dir_id),
            FileSystemWatcherObservers::Managed(group),
        )
    }

    /// Observes atomic replacement of one authorized metadata file without publishing siblings.
    pub(super) fn start_for_file(
        grant: ash_file_access::Grant,
        updates: Arc<UpdateBroker>,
        dir_id: String,
        relative: PathBuf,
        authority: Option<Arc<ash_config::ConfigStore>>,
    ) -> Result<Self, FileSystemWatcherError> {
        Self::start_inner(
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
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
    ) -> Option<Self> {
        Self::start_optional(dir, updates, dir_id, FileSystemWatcherObservers::Workspace)
    }

    pub(super) fn start_with_observers(
        dir: Dir,
        updates: Arc<UpdateBroker>,
        codebase: Arc<CodebaseRuntime>,
        symbol_index: Arc<SymbolIndexRuntime>,
        codebase_semantic: Option<Arc<SemanticIndexJobController>>,
        changes: Arc<dyn DirFileChangeSink>,
    ) -> Option<Self> {
        Self::start_optional(
            dir,
            updates,
            None,
            FileSystemWatcherObservers::EnvironmentRuntime {
                codebase,
                symbol_index,
                codebase_semantic,
                changes,
            },
        )
    }

    pub(super) fn start_for_session_directory(
        dir: Dir,
        updates: Arc<UpdateBroker>,
        session_id: SessionId,
        changes: Arc<dyn SessionDirFileChangeSink>,
    ) -> Option<Self> {
        let root = dir.canonical_path().to_path_buf();
        Self::start_optional(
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
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
        observers: FileSystemWatcherObservers,
    ) -> Option<Self> {
        Self::start_inner(dir, updates, dir_id, observers)
            .inspect_err(|error| {
                eprintln!("App Server directory auto-refresh unavailable: {error}")
            })
            .ok()
    }

    fn start_inner(
        dir: Dir,
        updates: Arc<UpdateBroker>,
        dir_id: Option<String>,
        observers: FileSystemWatcherObservers,
    ) -> Result<Self, FileSystemWatcherError> {
        let (shutdown, shutdown_rx) = tokio::sync::oneshot::channel();
        let (startup, startup_rx) = std::sync::mpsc::sync_channel(1);
        let (done, stopped) = std::sync::mpsc::channel();
        watch_runtime()?.spawn(async move {
            watch_dir(dir, updates, dir_id, observers, shutdown_rx, startup).await;
            // Disconnect on both normal completion and unwind.
            drop(done);
        });
        let watcher = Self {
            shutdown: Some(shutdown),
            stopped: Some(Mutex::new(stopped)),
        };
        startup_rx
            .recv_timeout(FILE_SYSTEM_WATCH_STARTUP_TIMEOUT)
            .map_err(|error| {
                FileSystemWatcherError(format!("filesystem watcher did not become ready: {error}"))
            })?
            .map_err(FileSystemWatcherError)?;
        Ok(watcher)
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

impl Drop for FileSystemWatcher {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        // Callers may release grants immediately after drop. Wait for any
        // in-flight callback and unsubscribe before returning.
        if let Some(stopped) = self.stopped.take() {
            let _ = stopped.into_inner().unwrap().recv();
        }
    }
}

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

    pub(super) fn git_backend(&self) -> Result<Arc<FileWatcher>, String> {
        let _entered = watch_runtime().map_err(|error| error.to_string())?.enter();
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
        static GROUPS: Mutex<Vec<Weak<WatchGroup>>> = Mutex::new(Vec::new());
        let mut groups = GROUPS.lock().unwrap();
        groups.retain(|group| group.strong_count() > 0);
        if let Some(group) = groups
            .iter()
            .filter_map(Weak::upgrade)
            .find(|group| group.backend == backend && group.paths == paths)
        {
            return group;
        }
        let watcher = if cfg!(target_os = "macos") && backend == FileWatcherBackend::Recommended {
            groups
                .iter()
                .filter_map(Weak::upgrade)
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
        groups.push(Arc::downgrade(&group));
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
    shutdown: &mut tokio::sync::oneshot::Receiver<()>,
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
            _ = &mut *shutdown => return None,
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
    mut shutdown: tokio::sync::oneshot::Receiver<()>,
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
    let (codebase, symbol_index, codebase_semantic, changes, session_changes) = match observers {
        FileSystemWatcherObservers::Required
        | FileSystemWatcherObservers::Managed(_)
        | FileSystemWatcherObservers::Workspace
        | FileSystemWatcherObservers::ExactFile { .. } => (None, None, None, None, None),
        FileSystemWatcherObservers::EnvironmentRuntime {
            codebase,
            symbol_index,
            codebase_semantic,
            changes,
        } => (
            Some(codebase),
            Some(symbol_index),
            codebase_semantic,
            Some(changes),
            None,
        ),
        FileSystemWatcherObservers::SessionDir {
            session_id,
            root,
            changes,
        } => (None, None, None, None, Some((session_id, root, changes))),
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
    let codebase_worker = match (codebase, symbol_index) {
        (Some(codebase), Some(symbol_index)) => {
            CodebaseRefreshWorker::start(codebase, symbol_index, codebase_semantic)
                .inspect_err(|error| log::warn!("{error}"))
                .ok()
        }
        (None, None) => None,
        _ => unreachable!("codebase and symbol-index observers are installed together"),
    };
    // A directory can be used without auto-refresh. Release the binding
    // before fallback polling or retries, and initialize indexes even offline.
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
            if let Some(codebase_worker) = &codebase_worker {
                codebase_worker.schedule(FileWatcherEvent::RescanRequired {
                    watched_paths: vec![dir.canonical_path().to_path_buf()],
                });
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
                recover_watch(backend, error, register_backend, &mut shutdown, &delays).await
            else {
                return;
            };
            if !matches!(
                shutdown.try_recv(),
                Err(tokio::sync::oneshot::error::TryRecvError::Empty)
            ) {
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
            _ = &mut shutdown => break,
            event = receiver.recv() => event,
        };
        let Some(event) = event else { break };
        // Grant checks and session sinks may synchronously read configuration.
        tokio::task::block_in_place(|| {
            if let Some(codebase_worker) = &codebase_worker {
                codebase_worker.schedule(event.clone());
            }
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
    tokio::task::block_in_place(|| drop((_registration, _subscriber, _group, codebase_worker)));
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
