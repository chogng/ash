use crate::Backend;
use crate::CaseSensitivity;
use crate::DocumentContent;
use crate::Error;
use crate::FileSummaries;
use crate::FileSummary;
use crate::Freshness;
use crate::FuzzyFileMatches;
use crate::IndexStatus;
use crate::Match;
use crate::MatchRange;
use crate::Pattern;
use crate::Query;
use crate::Search;
use crate::SearchResult;
use crate::SummaryMode;
use crate::TextSearchMode;
use crate::index_store::ClearOutcome;
use crate::index_store::DirIndexLease;
use crate::index_store::IndexStore;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_file_access::DirId;
use ash_install_context::InstallContext;
use ash_shell_command::RipgrepExecutable;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::RwLock;
use std::sync::TryLockError;
use std::sync::Weak;
use std::time::Duration;
use std::time::Instant;

/// Shared engine selection, repository storage, and independent directory registrations.
pub struct Service {
    disk: crate::ripgrep::Engine,
    storage: Option<Arc<IndexStore>>,
    state: RwLock<State>,
    configuration: Mutex<()>,
    repositories: Mutex<BTreeMap<PathBuf, Weak<IndexStorage>>>,
}
struct State {
    backend: Backend,
    executable: Option<tgrep::Executable>,
    changing: bool,
    indexes: BTreeMap<DirId, Arc<DirectoryIndex>>,
}
struct Index {
    search: tgrep::Session,
    storage: Arc<IndexStorage>,
}
struct IndexStorage {
    _lease: Option<DirIndexLease>,
    _temporary: Option<tempfile::TempDir>,
    rebuild: Mutex<()>,
}

struct DirectoryIndex {
    root: PathBuf,
    state: Mutex<DirectoryState>,
    changed: Condvar,
}
struct DirectoryState {
    admission: Admission,
    index: IndexPhase,
    active: usize,
    last_used: Instant,
}
#[derive(PartialEq)]
enum Admission {
    Open,
    Draining,
    Closed,
}
enum IndexPhase {
    Vacant,
    Opening,
    Ready(Arc<Index>),
}
struct DirectoryUse {
    directory: Arc<DirectoryIndex>,
}
struct IndexUse {
    // Release the session reference before notifying a waiting directory drain.
    index: Arc<Index>,
    _directory: DirectoryUse,
}
// Reuse the opening gate while a signalled standalone process is being
// reaped. The same drop path runs synchronously if the worker cannot start.
struct Retirement {
    index: Option<Arc<Index>>,
    directory: Arc<DirectoryIndex>,
    id: DirId,
    service: Arc<Service>,
}

impl Drop for Retirement {
    fn drop(&mut self) {
        // Release the process and storage before admitting a new opener.
        drop(self.index.take());
        let mut service = self
            .service
            .state
            .write()
            .unwrap_or_else(|e| e.into_inner());
        let mut entry = self
            .directory
            .state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        entry.index = IndexPhase::Vacant;
        entry.active -= 1;
        if entry.active == 0
            && entry.admission == Admission::Open
            && service
                .indexes
                .get(&self.id)
                .is_some_and(|current| Arc::ptr_eq(current, &self.directory))
        {
            service.indexes.remove(&self.id);
        }
        self.directory.changed.notify_all();
    }
}

struct OpeningLifetime {
    _storage: Arc<IndexStorage>,
    _directory: DirectoryUse,
}

impl Index {
    fn detach(
        index: Arc<Self>,
        cancellation: &CancellationToken,
    ) -> (Result<(), Error>, Option<Arc<Self>>) {
        let mut index = Arc::try_unwrap(index)
            .unwrap_or_else(|_| panic!("drained directory retained a search reference"));
        let result = index.search.close(cancellation).map_err(index_error);
        // Keep the storage lease and registration if detachment needs a retry.
        let retained = result.is_err().then(|| Arc::new(index));
        (result, retained)
    }
}

impl DirectoryIndex {
    fn new(root: &Dir) -> Self {
        Self {
            root: dunce::simplified(root.canonical_path()).to_path_buf(),
            state: Mutex::new(DirectoryState {
                admission: Admission::Open,
                index: IndexPhase::Vacant,
                active: 0,
                last_used: Instant::now(),
            }),
            changed: Condvar::new(),
        }
    }

    fn acquire(self: &Arc<Self>) -> Result<DirectoryUse, Error> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.admission != Admission::Open {
            return Err(Error::Failed(
                "directory search registration is being released".into(),
            ));
        }
        state.active += 1;
        Ok(DirectoryUse {
            directory: Arc::clone(self),
        })
    }

    fn suspend_if_idle(
        self: &Arc<Self>,
        cutoff: Instant,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let (usage, index) = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.admission != Admission::Open || state.active != 0 || state.last_used > cutoff {
                return Ok(());
            }
            let IndexPhase::Ready(index) = &state.index else {
                return Ok(());
            };
            let index = Arc::clone(index);
            state.active += 1;
            (
                DirectoryUse {
                    directory: Arc::clone(self),
                },
                index,
            )
        };
        // Never hold the directory lock across RPC. A search may start and
        // finish while we check for background indexing, so recheck both gates.
        let status = index.search.status(cancellation).map_err(index_error)?;
        drop(index);
        if status.indexing || !status.ready {
            return Ok(());
        }
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.admission != Admission::Open || state.active != 1 || state.last_used > cutoff {
            return Ok(());
        }
        // Reuse the opening gate: new searches wait for detach then reopen
        // lazily, and a concurrent directory drain waits for our usage guard.
        let IndexPhase::Ready(index) = std::mem::replace(&mut state.index, IndexPhase::Opening)
        else {
            unreachable!("idle check holds a live index")
        };
        drop(state);
        let (result, retained) = Index::detach(index, cancellation);
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.index = retained.map_or(IndexPhase::Vacant, IndexPhase::Ready);
        drop(state);
        drop(usage);
        result
    }

    fn close(&self, cancellation: &CancellationToken) -> Result<(), Error> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        while state.admission == Admission::Draining {
            cancelled(cancellation)?;
            state = self
                .changed
                .wait_timeout(state, Duration::from_millis(25))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        cancelled(cancellation)?;
        if state.admission == Admission::Closed {
            return Ok(());
        }
        state.admission = Admission::Draining;
        while state.active != 0 {
            if let Err(error) = cancelled(cancellation) {
                state.admission = Admission::Open;
                self.changed.notify_all();
                return Err(error);
            }
            state = self
                .changed
                .wait_timeout(state, Duration::from_millis(25))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        let index = std::mem::replace(&mut state.index, IndexPhase::Vacant);
        drop(state);
        let (result, retained) = match index {
            IndexPhase::Ready(index) => Index::detach(index, cancellation),
            IndexPhase::Vacant => (Ok(()), None),
            IndexPhase::Opening => unreachable!("opening directory has an active caller"),
        };
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(index) = retained {
            state.index = IndexPhase::Ready(index);
            state.admission = Admission::Open;
        } else {
            state.admission = Admission::Closed;
        }
        self.changed.notify_all();
        result
    }
}
impl Drop for DirectoryUse {
    fn drop(&mut self) {
        let mut state = self
            .directory
            .state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        state.active -= 1;
        state.last_used = Instant::now();
        self.directory.changed.notify_all();
    }
}
impl DirectoryUse {
    fn retain(&self) -> Self {
        let mut state = self
            .directory
            .state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        state.active += 1;
        Self {
            directory: Arc::clone(&self.directory),
        }
    }
}

fn cancelled(cancellation: &CancellationToken) -> Result<(), Error> {
    cancellation
        .check()
        .map_err(|reason| Error::Cancelled(reason.reason().to_string()))
}

impl Service {
    /// Resolves managed executables once when the host assembles the shared capability.
    pub fn installed(backend: Backend, storage: Option<Arc<IndexStore>>) -> Result<Self, Error> {
        Self::with_engine(backend, crate::ripgrep::Engine::installed()?, storage)
    }

    pub fn new(
        backend: Backend,
        ripgrep: RipgrepExecutable,
        storage: Option<Arc<IndexStore>>,
    ) -> Result<Self, Error> {
        Self::with_engine(backend, crate::ripgrep::Engine::External(ripgrep), storage)
    }

    fn with_engine(
        backend: Backend,
        disk: crate::ripgrep::Engine,
        storage: Option<Arc<IndexStore>>,
    ) -> Result<Self, Error> {
        let executable = match backend {
            Backend::Tgrep => {
                Some(tgrep::Executable::resolve(&InstallContext::current()).map_err(index_error)?)
            }
            Backend::Ripgrep => None,
        };
        Ok(Self {
            disk,
            storage,
            state: RwLock::new(State {
                backend,
                executable,
                changing: false,
                indexes: BTreeMap::new(),
            }),
            configuration: Mutex::new(()),
            repositories: Mutex::new(BTreeMap::new()),
        })
    }

    /// Applies the new backend after admitted queries finish and their registrations detach.
    /// Concurrent reconfiguration is serialized without retaining the global lookup lock during I/O.
    pub fn configure(&self, backend: Backend) -> Result<(), Error> {
        let _configuration = self.configuration.lock().unwrap_or_else(|e| e.into_inner());
        if self.state.read().unwrap_or_else(|e| e.into_inner()).backend == backend {
            return Ok(());
        }
        let executable = match backend {
            Backend::Tgrep => {
                Some(tgrep::Executable::resolve(&InstallContext::current()).map_err(index_error)?)
            }
            Backend::Ripgrep => None,
        };
        let indexes = {
            let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
            state.changing = true;
            state.indexes.values().cloned().collect::<Vec<_>>()
        };
        let cancellation = ash_async_utils::CancellationSource::new();
        let result = indexes
            .iter()
            .try_for_each(|index| index.close(&cancellation.token()));
        let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
        state.changing = false;
        // Successfully closed registrations must be reopened even if another detach failed.
        state.indexes.retain(|_, index| {
            index
                .state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .admission
                != Admission::Closed
        });
        result?;
        state.executable = executable;
        state.backend = backend;
        Ok(())
    }

    pub fn backend(&self) -> Backend {
        self.state.read().unwrap_or_else(|e| e.into_inner()).backend
    }

    /// Records writes synchronously so all consumers see Ash edits even before watcher delivery.
    pub fn paths_changed(&self, root: &Dir, paths: &[PathBuf]) {
        let directory = self
            .state
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .indexes
            .get(&root.id())
            .cloned();
        if let Some(directory) = directory {
            let state = directory.state.lock().unwrap_or_else(|e| e.into_inner());
            if let IndexPhase::Ready(index) = &state.index {
                // A cancelled drain can resume this registration, so retain writes while waiting.
                index.search.paths_changed(paths);
            }
        }
    }

    // Worktree removal must also wait for live scans. Vacant registrations
    // hold no tgrep process, watcher or storage lease.
    fn admit_scan(&self, dir: &Dir) -> Result<DirectoryUse, Error> {
        self.state
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .indexes
            .entry(dir.id())
            .or_insert_with(|| Arc::new(DirectoryIndex::new(dir)))
            .acquire()
    }

    /// Enumerates current paths in modification order without opening an index.
    pub fn glob(
        &self,
        dir: &Dir,
        query: &crate::GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<crate::GlobResult, Error> {
        cancelled(cancellation)?;
        let _directory = self.admit_scan(dir)?;
        self.disk.glob(dir, query, cancellation)
    }

    pub(crate) fn indexed_glob(
        &self,
        dir: &Dir,
        query: &crate::GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<Option<crate::GlobResult>, Error> {
        // Only the SearchFiles warmup or a content/fuzzy request may open a
        // registration. A BrowseFiles call never starts an index or waits for one.
        cancelled(cancellation)?;
        let (Backend::Tgrep, Some(index)) = self.registered_index(dir)? else {
            return Ok(None);
        };
        match index.index.search.file_glob(query, cancellation) {
            Ok(found) => Ok(found),
            Err(tgrep::Error::Cancelled(reason)) => Err(Error::Cancelled(reason)),
            Err(error) => {
                log::debug!("glob catalog unavailable, reading current files: {error}");
                Ok(None)
            }
        }
    }

    /// Keeps this directory registration alive while its engine scores the canonical catalog.
    pub(crate) fn indexed_fuzzy(
        &self,
        dir: &Dir,
        query: &str,
        max_results: usize,
        cancellation: &CancellationToken,
    ) -> Result<Option<FuzzyFileMatches>, Error> {
        cancelled(cancellation)?;
        if query.len() > 1024 || query.contains('\0') || !(1..=5000).contains(&max_results) {
            return Err(Error::InvalidInput(
                "invalid fuzzy file query or limit".into(),
            ));
        }
        let Some(index) = self.index_for(dir, cancellation)? else {
            return Ok(None);
        };
        let found = index
            .index
            .search
            .file_fuzzy(query, max_results, cancellation)
            .map_err(index_error)?;
        Ok(Some(FuzzyFileMatches {
            freshness: Freshness::Indexed,
            matches: found
                .matches
                .into_iter()
                .map(|matched| crate::PathMatch {
                    score: matched.score,
                    path: matched.path,
                    indices: matched.indices,
                })
                .collect(),
            total_match_count: found.total_match_count,
            scanned_file_count: found.scanned_file_count,
        }))
    }

    /// Releases idle search sessions while preserving directory admission.
    /// Disk indexes remain available to the next query.
    pub fn suspend_idle_indexes(
        &self,
        idle: Duration,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let Some(cutoff) = Instant::now().checked_sub(idle) else {
            return Ok(());
        };
        let directories = self
            .state
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .indexes
            .values()
            .cloned()
            .collect::<Vec<_>>();
        let mut result = Ok(());
        for directory in directories {
            cancelled(cancellation)?;
            if let Err(error) = directory.suspend_if_idle(cutoff, cancellation) {
                result = Err(error);
            }
        }
        result
    }

    /// Called after the host revokes the last workspace grant. Stop idle
    /// standalone watchers inline, then reap the batch off the RPC thread.
    /// Active and shared registrations still require a synchronous drain.
    pub fn retire_directories(self: &Arc<Self>, roots: BTreeSet<PathBuf>) {
        let mut cleanup = Vec::new();
        let token = ash_async_utils::CancellationSource::new().token();
        for root in roots {
            if let Some(retirement) = self.begin_retirement(&root) {
                cleanup.push(retirement);
            } else if let Err(error) = self.release_directory(&root, &token) {
                log::warn!("failed to release search index for a retired directory: {error}");
            }
        }
        if !cleanup.is_empty() {
            let _ = std::thread::Builder::new()
                .name("search-reap".into())
                .spawn(move || drop(cleanup));
        }
    }

    fn begin_retirement(self: &Arc<Self>, root: &std::path::Path) -> Option<Retirement> {
        let (id, directory) = self.registration(root)?;
        let mut entry = directory.state.lock().unwrap_or_else(|e| e.into_inner());
        if entry.admission != Admission::Open || entry.active != 0 {
            return None;
        }
        let IndexPhase::Ready(index) = &mut entry.index else {
            return None;
        };
        if !Arc::get_mut(index)?.search.try_retire_directory() {
            return None;
        }
        let IndexPhase::Ready(index) = std::mem::replace(&mut entry.index, IndexPhase::Opening)
        else {
            unreachable!("exclusive idle registration")
        };
        entry.active += 1;
        drop(entry);
        Some(Retirement {
            index: Some(index),
            directory,
            id,
            service: Arc::clone(self),
        })
    }

    fn registration(
        &self,
        canonical_root: &std::path::Path,
    ) -> Option<(DirId, Arc<DirectoryIndex>)> {
        self.state
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .indexes
            .iter()
            .find(|(_, index)| index.root == dunce::simplified(canonical_root))
            .map(|(id, index)| (id.clone(), Arc::clone(index)))
    }

    /// Drains only this canonical directory before filesystem removal, observing cancellation.
    /// Its retained identity permits cleanup retries after the checkout has been removed.
    pub fn release_directory(
        &self,
        canonical_root: &std::path::Path,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        cancelled(cancellation)?;
        if let Some((id, index)) = self.registration(canonical_root) {
            index.close(cancellation)?;
            let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
            if state
                .indexes
                .get(&id)
                .is_some_and(|current| Arc::ptr_eq(current, &index))
            {
                state.indexes.remove(&id);
            }
        }
        Ok(())
    }

    fn registered_index(&self, root: &Dir) -> Result<(Backend, Option<IndexUse>), Error> {
        let state = self.state.read().unwrap_or_else(|e| e.into_inner());
        let Some(directory) = state.indexes.get(&root.id()) else {
            return Ok((state.backend, None));
        };
        let usage = directory.acquire()?;
        let index = {
            let state = directory.state.lock().unwrap_or_else(|e| e.into_inner());
            match &state.index {
                IndexPhase::Ready(index) => Some(Arc::clone(index)),
                IndexPhase::Vacant | IndexPhase::Opening => None,
            }
        };
        Ok((
            state.backend,
            index.map(|index| IndexUse {
                index,
                _directory: usage,
            }),
        ))
    }

    pub fn index_status(
        &self,
        root: &Dir,
        cancellation: &CancellationToken,
    ) -> Result<IndexStatus, Error> {
        cancelled(cancellation)?;
        let (backend, index) = self.registered_index(root)?;
        match index {
            Some(index) => Ok(status(
                index
                    .index
                    .search
                    .status(cancellation)
                    .map_err(index_error)?,
            )),
            None => Ok(IndexStatus {
                enabled: backend == Backend::Tgrep,
                ..IndexStatus::default()
            }),
        }
    }

    pub fn rebuild_index(
        &self,
        root: &Dir,
        cancellation: &CancellationToken,
    ) -> Result<IndexStatus, Error> {
        let index = self
            .index_for(root, cancellation)?
            .ok_or_else(|| Error::Failed("selected grep engine does not use an index".into()))?;
        // Worktrees sharing a repository serialize rebuilds. IndexUse pins the registration
        // through backend switches, and its storage lease prevents concurrent deletion.
        let _rebuild = loop {
            cancelled(cancellation)?;
            match index.index.storage.rebuild.try_lock() {
                Ok(guard) => break guard,
                Err(TryLockError::Poisoned(error)) => break error.into_inner(),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(25)),
            }
        };
        Ok(status(
            index
                .index
                .search
                .rebuild(cancellation)
                .map_err(index_error)?,
        ))
    }

    /// Attaches the directory so the indexed backend can prepare its content in the background.
    /// Searches share this registration and wait for readiness when they need the content.
    pub fn prepare_index(&self, root: &Dir, cancellation: &CancellationToken) -> Result<(), Error> {
        cancelled(cancellation)?;
        // Rescheduling another root must not extend this session's idle deadline.
        // Still join an opening: the previous warmup may have just been cancelled.
        {
            let state = self.state.read().unwrap_or_else(|e| e.into_inner());
            if !state.changing
                && let Some(directory) = state.indexes.get(&root.id())
            {
                let entry = directory.state.lock().unwrap_or_else(|e| e.into_inner());
                if entry.admission == Admission::Open && matches!(entry.index, IndexPhase::Ready(_))
                {
                    return Ok(());
                }
            }
        }
        self.index_for(root, cancellation).map(|_| ())
    }

    /// Clears repository-owned search storage after its worktree registrations are released.
    pub fn clear_index(
        &self,
        root: &Dir,
        cancellation: &CancellationToken,
    ) -> Result<ClearOutcome, Error> {
        let Some(storage) = &self.storage else {
            return Ok(ClearOutcome::AlreadyAbsent);
        };
        let executable =
            tgrep::Executable::resolve(&InstallContext::current()).map_err(index_error)?;
        let identity = executable
            .directory_identity(root.canonical_path(), cancellation)
            .map_err(index_error)?;
        let directory = Dir::open_local(identity).map_err(|e| Error::Failed(e.to_string()))?;
        storage.clear_index(&directory.id()).map_err(Into::into)
    }

    fn index_for(
        &self,
        root: &Dir,
        cancellation: &CancellationToken,
    ) -> Result<Option<IndexUse>, Error> {
        cancelled(cancellation)?;
        let (executable, usage) = {
            let mut state = self.state.write().unwrap_or_else(|e| e.into_inner());
            if state.changing {
                return Err(Error::Failed("search backend is being reconfigured".into()));
            }
            let executable = match state.backend {
                Backend::Ripgrep => return Ok(None),
                Backend::Tgrep => state.executable.clone().expect("indexed executable"),
            };
            let directory = state
                .indexes
                .entry(root.id())
                .or_insert_with(|| Arc::new(DirectoryIndex::new(root)));
            (executable, directory.acquire()?)
        };
        let directory = &usage.directory;
        let mut state = directory.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            cancelled(cancellation)?;
            match &state.index {
                IndexPhase::Ready(index) => {
                    let index = Arc::clone(index);
                    drop(state);
                    return Ok(Some(IndexUse {
                        index,
                        _directory: usage,
                    }));
                }
                IndexPhase::Vacant => {
                    state.index = IndexPhase::Opening;
                    break;
                }
                IndexPhase::Opening => {
                    state = directory
                        .changed
                        .wait_timeout(state, Duration::from_millis(25))
                        .unwrap_or_else(|e| e.into_inner())
                        .0;
                }
            }
        }
        drop(state);
        let result = self.open_index(&executable, root, cancellation, &usage);
        let mut state = directory.state.lock().unwrap_or_else(|e| e.into_inner());
        state.index = match &result {
            Ok(index) => IndexPhase::Ready(Arc::clone(index)),
            Err(_) => IndexPhase::Vacant,
        };
        directory.changed.notify_all();
        drop(state);
        result.map(|index| {
            Some(IndexUse {
                index,
                _directory: usage,
            })
        })
    }

    fn open_index(
        &self,
        executable: &tgrep::Executable,
        root: &Dir,
        cancellation: &CancellationToken,
        usage: &DirectoryUse,
    ) -> Result<Arc<Index>, Error> {
        let prepared = executable
            .prepare_directory(root.canonical_path(), cancellation)
            .map_err(index_error)?;
        let identity = prepared.storage_root();
        let mut repositories = self.repositories.lock().unwrap_or_else(|e| e.into_inner());
        repositories.retain(|_, storage| storage.strong_count() != 0);
        let storage = if let Some(storage) = repositories.get(identity).and_then(Weak::upgrade) {
            storage
        } else {
            let directory = Dir::open_local(identity).map_err(|e| Error::Failed(e.to_string()))?;
            let lease = self
                .storage
                .as_ref()
                .map(|s| s.acquire(&directory.id()))
                .transpose()?;
            let temporary = if lease.is_none() {
                Some(tempfile::tempdir()?)
            } else {
                None
            };
            let storage = Arc::new(IndexStorage {
                _lease: lease,
                _temporary: temporary,
                rebuild: Mutex::new(()),
            });
            // Registrations own leases; this lookup must not keep an unused repository in use.
            repositories.insert(identity.to_owned(), Arc::downgrade(&storage));
            storage
        };
        drop(repositories);
        let base = storage
            ._lease
            .as_ref()
            .map(|l| l.directory())
            .or_else(|| storage._temporary.as_ref().map(|t| t.path()))
            .expect("index storage");
        let search = prepared
            .open(
                &base.join(tgrep::index_directory_name()),
                cancellation,
                OpeningLifetime {
                    _storage: Arc::clone(&storage),
                    _directory: usage.retain(),
                },
            )
            .map_err(index_error)?;
        Ok(Arc::new(Index { search, storage }))
    }
}
impl Search for Service {
    fn search(
        &self,
        dir: &Dir,
        query: &Query,
        cancellation: &CancellationToken,
    ) -> Result<SearchResult, Error> {
        self.text(dir, query, &[], cancellation)
    }

    fn search_stream(
        &self,
        dir: &Dir,
        query: &Query,
        cancellation: &CancellationToken,
        progress: crate::SearchProgress,
    ) -> Result<SearchResult, Error> {
        cancelled(cancellation)?;
        let regex = validate(query)?;
        self.search_disk(dir, query, &regex, cancellation, Some(progress))
    }
}

struct Overlay<'a> {
    disk: Query,
    documents: Vec<(&'a Path, &'a str)>,
    replaced_scope: bool,
}

impl<'a> Overlay<'a> {
    fn prepare(
        dir: &Dir,
        query: &Query,
        documents: &'a [DocumentContent],
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        let mut overlay = Self {
            disk: query.clone(),
            documents: Vec::new(),
            replaced_scope: false,
        };
        if documents.is_empty() {
            return Ok(overlay);
        }
        let includes = document_globs(&query.include_patterns)?;
        let excludes = document_globs(&query.exclude_patterns)?;
        for document in documents {
            cancelled(cancellation)?;
            let relative = dir
                .strip_canonical_prefix(&document.path)
                .map_err(|e| Error::InvalidInput(e.to_string()))?;
            dir.resolve_for_write(relative)
                .map_err(|e| Error::InvalidInput(e.to_string()))?;
            if !relative.starts_with(&query.scope) {
                continue;
            }
            // A named file bypasses engine globs. Never search its stale disk copy.
            overlay.replaced_scope |= relative == query.scope;
            let path = relative.to_string_lossy().replace('\\', "/");
            if (!query.include_patterns.is_empty() && !includes.is_match(&path))
                || excludes.is_match(&path)
            {
                continue;
            }
            // Anchor even a root-level basename so nested files with the same
            // name remain eligible. Exclude before the engine applies its cap.
            overlay
                .disk
                .exclude_patterns
                .push(format!("/{}", globset::escape(&path)));
            overlay.documents.push((relative, document.text.as_str()));
        }
        overlay.documents.sort_by_key(|(path, _)| *path);
        Ok(overlay)
    }
}

impl Service {
    /// Searches a single view of the directory. Supplied editor snapshots shadow
    /// the corresponding disk files and never enter the shared index.
    pub fn text(
        &self,
        dir: &Dir,
        query: &Query,
        documents: &[DocumentContent],
        cancellation: &CancellationToken,
    ) -> Result<SearchResult, Error> {
        cancelled(cancellation)?;
        let regex = validate(query)?;
        if documents.is_empty() {
            return self.search_disk(dir, query, &regex, cancellation, None);
        }
        let overlay = Overlay::prepare(dir, query, documents, cancellation)?;
        if overlay.documents.is_empty() && !overlay.replaced_scope {
            return self.search_disk(dir, query, &regex, cancellation, None);
        }
        let mut matches: Vec<Match> = Vec::new();
        let mut limit_hit = false;
        for (relative, text) in overlay.documents {
            cancelled(cancellation)?;
            let starts: Vec<usize> = std::iter::once(0)
                .chain(text.match_indices('\n').map(|(index, _)| index + 1))
                .collect();
            for found in regex.find_iter(text) {
                if found.is_empty() {
                    continue;
                }
                let first = starts.partition_point(|start| *start <= found.start()) - 1;
                let last = starts.partition_point(|start| *start < found.end()) - 1;
                let end = starts.get(last + 1).copied().unwrap_or(text.len());
                let preview = text[starts[first]..end].trim_end_matches(['\r', '\n']);
                let end = if found.end() > starts[first] + preview.len() {
                    end
                } else {
                    starts[first] + preview.len()
                };
                let content = &text[starts[first]..end];
                let range = MatchRange {
                    start: found.start() - starts[first],
                    end: found.end() - starts[first],
                };
                if let Some(previous) = matches.last_mut()
                    && previous.path == relative
                    && previous.line_number == first + 1
                    && previous.content == content
                {
                    previous.ranges.push(range);
                    continue;
                }
                if matches.len() == query.max_results {
                    limit_hit = true;
                    break;
                }
                matches.push(Match {
                    path: relative.to_path_buf(),
                    line_number: first + 1,
                    content: content.into(),
                    ranges: vec![range],
                });
            }
        }
        let mut result = if overlay.replaced_scope {
            SearchResult {
                matches: Vec::new(),
                limit_hit: false,
                freshness: Freshness::Current,
                index_stats: None,
            }
        } else {
            self.search_disk(dir, &overlay.disk, &regex, cancellation, None)?
        };
        result.matches.extend(matches);
        result.matches.sort_by(|left, right| {
            (&left.path, left.line_number).cmp(&(&right.path, right.line_number))
        });
        result.limit_hit |= limit_hit || result.matches.len() > query.max_results;
        result.matches.truncate(query.max_results);
        Ok(result)
    }

    /// Project one row per file. The limit applies to files, never to lines counted within them.
    pub fn summaries(
        &self,
        dir: &Dir,
        query: &Query,
        documents: &[DocumentContent],
        mode: SummaryMode,
        cancellation: &CancellationToken,
    ) -> Result<(FileSummaries, Freshness), Error> {
        cancelled(cancellation)?;
        let regex = validate(query)?;
        let overlay = Overlay::prepare(dir, query, documents, cancellation)?;
        let (mut result, freshness) = if overlay.replaced_scope {
            (
                FileSummaries {
                    files: Vec::new(),
                    limit_hit: false,
                },
                Freshness::Current,
            )
        } else {
            self.with_disk(
                dir,
                &overlay.disk,
                &regex,
                cancellation,
                || {
                    self.disk
                        .summaries(dir, &overlay.disk, regex.as_str(), mode, cancellation)
                        .map(|result| (result, Freshness::Current))
                },
                |index, request, wait| {
                    index
                        .search_files(request, mode, wait, cancellation)
                        .map(|result| result.map(|files| (files, Freshness::Indexed)))
                },
            )?
        };
        if overlay.documents.is_empty() {
            return Ok((result, freshness));
        }
        for (path, text) in overlay.documents {
            cancelled(cancellation)?;
            let mut lines = 0;
            let mut next_line = 0;
            for hit in regex.find_iter(text) {
                if hit.is_empty() || hit.start() < next_line {
                    continue;
                }
                lines += 1;
                if mode == SummaryMode::Files {
                    break;
                }
                cancelled(cancellation)?;
                let Some(end) = text[hit.start()..].find('\n') else {
                    break;
                };
                next_line = hit.start() + end + 1;
            }
            if lines != 0 {
                result.files.push(FileSummary {
                    path: path.to_owned(),
                    lines: (mode == SummaryMode::Count).then_some(lines),
                });
            }
        }
        result.files.sort_by(|a, b| a.path.cmp(&b.path));
        result.limit_hit |= result.files.len() > query.max_results;
        result.files.truncate(query.max_results);
        Ok((result, freshness))
    }

    fn search_disk(
        &self,
        dir: &Dir,
        query: &Query,
        regex: &regex::Regex,
        cancellation: &CancellationToken,
        progress: Option<crate::SearchProgress>,
    ) -> Result<SearchResult, Error> {
        self.with_disk(
            dir,
            query,
            regex,
            cancellation,
            || {
                self.disk
                    .search(dir, query, regex.as_str(), cancellation, progress)
            },
            |index, request, wait| {
                let result = if wait {
                    index.search(request, cancellation)?
                } else if let Some(result) = index.search_if_ready(request, cancellation)? {
                    result
                } else {
                    return Ok(None);
                };
                Ok(Some(SearchResult {
                    matches: result
                        .matches
                        .into_iter()
                        .map(|m| {
                            let mut content = m.content;
                            content.truncate(content.trim_end_matches('\r').len());
                            let ranges = regex
                                .find_iter(&content)
                                .map(|m| MatchRange {
                                    start: m.start(),
                                    end: m.end(),
                                })
                                .collect();
                            Match {
                                path: m.path,
                                line_number: m.line_number,
                                content,
                                ranges,
                            }
                        })
                        .collect(),
                    limit_hit: result.limit_hit,
                    index_stats: result.index_stats.map(|stats| crate::IndexStats {
                        query_plan: stats.query_plan,
                        raw_candidates: stats.raw_candidates,
                        candidates: stats.candidates,
                        total_files: stats.total_files,
                    }),
                    freshness: if result.indexed {
                        Freshness::Indexed
                    } else {
                        Freshness::Current
                    },
                }))
            },
        )
    }

    // Content and summaries must make the same scope, admission and fallback decisions.
    fn with_disk<T>(
        &self,
        dir: &Dir,
        query: &Query,
        regex: &regex::Regex,
        cancellation: &CancellationToken,
        scan: impl FnOnce() -> Result<T, Error>,
        indexed: impl FnOnce(
            &tgrep::Session,
            &tgrep::Query<'_>,
            bool,
        ) -> Result<Option<T>, tgrep::Error>,
    ) -> Result<T, Error> {
        let scope = if query.scope.as_os_str().is_empty() {
            dir.canonical_path().to_path_buf()
        } else {
            dir.resolve_existing(&query.scope)
                .map_err(|e| Error::InvalidInput(e.to_string()))?
        };
        if dir.strip_canonical_prefix(&scope).is_err() {
            return Err(Error::InvalidInput(
                "search scope escapes its directory".into(),
            ));
        }
        let _directory = self.admit_scan(dir)?;
        // Current and explicit-file reads must not start watchers or wait for index preparation.
        if scope.is_file() {
            return scan();
        }
        let wait_for_index = match query.mode {
            TextSearchMode::Current => return scan(),
            TextSearchMode::PreferIndexed => false,
            TextSearchMode::WaitForIndex => true,
        };
        match self.index_for(dir, cancellation)? {
            None => scan(),
            Some(index) => {
                let request = tgrep::Query {
                    pattern: regex.as_str(),
                    scope: &query.scope,
                    case_insensitive: false,
                    include: &query
                        .include_patterns
                        .iter()
                        .map(String::as_str)
                        .collect::<Vec<_>>(),
                    exclude: &query
                        .exclude_patterns
                        .iter()
                        .map(String::as_str)
                        .collect::<Vec<_>>(),
                    max_results: query.max_results,
                    current: false,
                };
                match indexed(&index.index.search, &request, wait_for_index).map_err(index_error)? {
                    Some(result) => Ok(result),
                    None => scan(),
                }
            }
        }
    }
}
fn index_error(error: tgrep::Error) -> Error {
    match error {
        tgrep::Error::Cancelled(reason) => Error::Cancelled(reason),
        tgrep::Error::Management(error) => Error::Failed(error.to_string()),
        tgrep::Error::Failed(message) | tgrep::Error::NotReady(message) => Error::Failed(message),
    }
}

fn status(s: tgrep::Status) -> IndexStatus {
    IndexStatus {
        enabled: true,
        active: true,
        indexing: s.indexing,
        ready: s.ready,
        indexed_file_count: s.indexed_file_count,
        watcher_active: s.watcher_active,
    }
}
pub(crate) fn validate(query: &Query) -> Result<regex::Regex, Error> {
    query.validate()?;
    let pattern = match query.pattern {
        Pattern::Literal => regex::escape(&query.query.replace("\r\n", "\n").replace('\r', "\n"))
            .replace('\n', r"\r?\n"),
        Pattern::Regex => query
            .query
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\n', r"\r?\n"),
    };
    let insensitive = match query.case_sensitivity {
        CaseSensitivity::Insensitive => true,
        CaseSensitivity::Sensitive => false,
        CaseSensitivity::Smart => {
            let ast = regex_syntax::ast::parse::Parser::new()
                .parse(&pattern)
                .map_err(|e| Error::InvalidInput(e.to_string()))?;
            regex_syntax::ast::visit(&ast, SmartCase::default())
                .expect("smart case traversal is infallible")
        }
    };
    let pattern = if insensitive {
        format!("(?mRi){pattern}")
    } else {
        format!("(?mR){pattern}")
    };
    regex::Regex::new(&pattern).map_err(|e| Error::InvalidInput(e.to_string()))
}

// Inspect parsed literals before case folding; escape names, properties and flags are syntax.
#[derive(Default)]
struct SmartCase {
    has_literal: bool,
    has_uppercase: bool,
}

impl SmartCase {
    fn literal(&mut self, value: char) {
        self.has_literal = true;
        self.has_uppercase |= value.is_uppercase();
    }
}

impl regex_syntax::ast::Visitor for SmartCase {
    type Output = bool;
    type Err = std::convert::Infallible;

    fn finish(self) -> Result<bool, Self::Err> {
        Ok(self.has_literal && !self.has_uppercase)
    }

    fn visit_pre(&mut self, ast: &regex_syntax::ast::Ast) -> Result<(), Self::Err> {
        if let regex_syntax::ast::Ast::Literal(literal) = ast {
            self.literal(literal.c);
        }
        Ok(())
    }

    fn visit_class_set_item_pre(
        &mut self,
        item: &regex_syntax::ast::ClassSetItem,
    ) -> Result<(), Self::Err> {
        match item {
            regex_syntax::ast::ClassSetItem::Literal(literal) => self.literal(literal.c),
            regex_syntax::ast::ClassSetItem::Range(range) => {
                self.literal(range.start.c);
                self.literal(range.end.c);
            }
            regex_syntax::ast::ClassSetItem::Empty(_)
            | regex_syntax::ast::ClassSetItem::Ascii(_)
            | regex_syntax::ast::ClassSetItem::Unicode(_)
            | regex_syntax::ast::ClassSetItem::Perl(_)
            | regex_syntax::ast::ClassSetItem::Bracketed(_)
            | regex_syntax::ast::ClassSetItem::Union(_) => {}
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;

fn document_globs(patterns: &[String]) -> Result<globset::GlobSet, Error> {
    let mut builder = globset::GlobSetBuilder::new();
    for pattern in patterns {
        let path = pattern.replace('\\', "/");
        let path = if path.contains('/') {
            path
        } else {
            format!("**/{path}")
        };
        builder.add(
            globset::GlobBuilder::new(&path)
                .literal_separator(true)
                .build()
                .map_err(|e| Error::InvalidInput(e.to_string()))?,
        );
    }
    builder
        .build()
        .map_err(|e| Error::InvalidInput(e.to_string()))
}
