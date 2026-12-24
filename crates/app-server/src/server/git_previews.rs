//! Bounded, event-invalidated status for authorized local Git previews.
//! Mutable file contents and cancellation remain request-local.

use crate::git_service::GitService;
use crate::git_service::GitServiceError;
use ash_async_utils::CancellationToken;
use ash_config::ConfigStore;
use ash_file_access::Authorization;
use ash_file_access::GrantSubject;
use ash_file_access::Permission;
use ash_file_watcher::FileWatcher;
use ash_file_watcher::FileWatcherBackend;
use ash_file_watcher::FileWatcherEvent;
use ash_file_watcher::WatchPath;
use ash_git::GitChangeFile;
use ash_git::GitPreviewStore;
use ash_git::GitPreviewVersion;
use ash_git::GitRepository;
use ash_git::GitRepositorySnapshot;
use ash_utils_path::strip_native_prefix;
use std::collections::HashMap;
use std::collections::HashSet;
use std::collections::VecDeque;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

const CAPACITY: usize = 4;
const IDLE: Duration = Duration::from_secs(30);

struct Repository {
    subject: GrantSubject,
    directory: PathBuf,
    root: PathBuf,
    store: Arc<Preview>,
    expires: Instant,
}

/// Owned by the app server. One timer covers all recently used preview roots.
#[derive(Clone, Default)]
pub(super) struct GitPreviews {
    repositories: Arc<Mutex<VecDeque<Repository>>>,
}

impl GitPreviews {
    pub(super) fn scope<'a>(
        &'a self,
        watch: Option<Authorization>,
        config: Option<Arc<ConfigStore>>,
        known_baselines: Option<&'a [String]>,
    ) -> PreviewScope<'a> {
        PreviewScope {
            pool: self,
            known_baselines: known_baselines
                .filter(|ids| ids.len() <= MAX_PATHS)
                .unwrap_or_default(),
            watch,
            config,
        }
    }

    fn acquire(
        &self,
        runtime: &tokio::runtime::Handle,
        authorization: &Authorization,
        root: &Path,
    ) -> Arc<Preview> {
        let mut entries = self
            .repositories
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        let directory = authorization.dir().canonical_path();
        if entries.is_empty() {
            let weak = Arc::downgrade(&self.repositories);
            runtime.spawn(async move {
                let mut deadline = now + IDLE;
                loop {
                    tokio::time::sleep_until(deadline.into()).await;
                    let Some(repositories) = weak.upgrade() else {
                        return;
                    };
                    let mut entries = repositories
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    let Some(next) = expire(&mut entries, Instant::now()) else {
                        return;
                    };
                    deadline = next;
                }
            });
        }
        let store = entries
            .iter()
            .position(|item| {
                item.root == root
                    && item.directory == directory
                    && &item.subject == authorization.subject()
            })
            .and_then(|index| entries.remove(index))
            .filter(|entry| entry.expires > now)
            .map(|entry| entry.store)
            .unwrap_or_default();
        if entries.len() == CAPACITY {
            entries.pop_front();
        }
        entries.push_back(Repository {
            root: root.to_path_buf(),
            directory: directory.to_path_buf(),
            subject: authorization.subject().clone(),
            store: Arc::clone(&store),
            expires: now + IDLE,
        });
        store
    }
}

fn expire(entries: &mut VecDeque<Repository>, now: Instant) -> Option<Instant> {
    while entries.front().is_some_and(|entry| entry.expires <= now) {
        entries.pop_front();
    }
    entries.front().map(|entry| entry.expires)
}

pub(super) struct PreviewScope<'a> {
    pool: &'a GitPreviews,
    pub(super) known_baselines: &'a [String],
    watch: Option<Authorization>,
    config: Option<Arc<ConfigStore>>,
}

#[derive(Default)]
pub(super) struct Preview {
    pub(super) store: GitPreviewStore,
    observed: tokio::sync::Mutex<Option<Observation>>,
}

pub(super) type PreviewFiles = HashMap<PathBuf, GitChangeFile>;

pub(super) struct PreviewRead {
    pub(super) repository: GitRepository,
    pub(super) snapshot: GitRepositorySnapshot,
    pub(super) files: Option<PreviewFiles>,
    pub(super) preview: Option<Arc<Preview>>,
}

impl PreviewRead {
    pub(super) async fn load(
        scope: Option<PreviewScope<'_>>,
        service: &GitService,
        authorization: &Authorization,
        budget: usize,
        cancellation: &CancellationToken,
    ) -> Result<Self, GitServiceError> {
        let Some(scope) = scope else {
            let (repository, snapshot) = service.snapshot_for_request(cancellation).await?;
            return Ok(Self {
                repository,
                snapshot,
                files: None,
                preview: None,
            });
        };
        let preview = scope
            .pool
            .acquire(service.executor(), authorization, service.dir_root());
        scope
            .read(&preview, service, authorization, budget, cancellation)
            .await
    }
}

impl PreviewScope<'_> {
    async fn read(
        self,
        preview: &Arc<Preview>,
        service: &GitService,
        authorization: &Authorization,
        budget: usize,
        cancellation: &CancellationToken,
    ) -> Result<PreviewRead, GitServiceError> {
        service.ensure_readable()?;
        cancellation
            .check()
            .map_err(|_| GitServiceError::Cancelled)?;
        let root = service.dir_root();
        let fresh = async || {
            let (repository, snapshot) = service
                .preview_snapshot_for_request(&preview.store, cancellation)
                .await?;
            Ok(PreviewRead {
                repository,
                snapshot,
                preview: Some(Arc::clone(preview)),
                files: None,
            })
        };
        // Never queue behind a concurrent scan or keep another request's cancellation token.
        let Ok(mut slot) = preview.observed.try_lock() else {
            return fresh().await;
        };
        let Some(watch) = self.watch.filter(|proof| {
            proof.permission() == Permission::WatchFiles
                && proof.subject() == authorization.subject()
                && proof.dir() == authorization.dir()
                && proof.is_active()
                && root == proof.dir().canonical_path()
        }) else {
            *slot = None;
            return fresh().await;
        };
        if slot.as_ref().is_some_and(|state| !state.active()) {
            *slot = None;
        }
        let Some(version) = GitPreviewVersion::capture(root) else {
            *slot = None;
            return fresh().await;
        };
        if slot.is_none() {
            *slot = Observation::start(service.executor(), watch, self.config);
        }
        let Some(state) = slot.as_mut() else {
            return fresh().await;
        };
        let pending = state.take_changes();
        if let Some(cached) = state.cached.as_ref()
            && cached.valid(&version, &pending)
        {
            // Mutable text never lives in this cache. Reread it even if the OS
            // hasn't delivered the write yet, including equal-size replacements.
            let files = service
                .preview_files(
                    &preview.store,
                    &cached.repository,
                    &cached.snapshot,
                    budget,
                    cancellation,
                )
                .await?;
            if cached.matches(&files) && state.quiet() {
                return Ok(PreviewRead {
                    repository: cached.repository.clone(),
                    snapshot: cached.snapshot.clone(),
                    files: Some(files),
                    preview: Some(Arc::clone(preview)),
                });
            }
        }
        state.cached = None;
        let started = Instant::now();
        let read = fresh().await?;
        if read.repository.worktree_root() != root
            || read.repository.git_dir() != root.join(".git")
            || read.repository.common_dir() != read.repository.git_dir()
            || !eligible(&read.snapshot)
        {
            *slot = None;
            return Ok(read);
        }
        if GitPreviewVersion::capture(root).as_ref() == Some(&version) && state.quiet() {
            state.cached = Some(Cached {
                repository: read.repository.clone(),
                snapshot: read.snapshot.clone(),
                version,
                started,
            });
        }
        Ok(read)
    }
}

// A visible editor already reconciles every four seconds. Expire *before*
// that refresh even under constant reads. No background status polling.
const MAX_AGE: Duration = Duration::from_secs(3);
const MAX_PATHS: usize = 32;

fn eligible(snapshot: &GitRepositorySnapshot) -> bool {
    !snapshot.is_clean()
        && snapshot.changes().len() <= MAX_PATHS
        && snapshot
            .changes()
            .iter()
            .all(|change| change.path().as_os_str().len() <= 4096 && change.can_refresh_preview())
}

struct Cached {
    repository: GitRepository,
    snapshot: GitRepositorySnapshot,
    version: GitPreviewVersion,
    started: Instant,
}

impl Cached {
    fn valid(&self, version: &GitPreviewVersion, pending: &Invalidations) -> bool {
        !pending.full
            && self.started.elapsed() < MAX_AGE
            && self.version == *version
            && pending.paths.iter().all(|path| {
                self.snapshot
                    .changes()
                    .iter()
                    .any(|change| path == change.path())
            })
    }

    fn matches(&self, files: &PreviewFiles) -> bool {
        self.snapshot.changes().iter().all(|change| {
            files
                .get(change.path())
                .is_some_and(|file| change.preview_still_matches(&self.repository, file))
        })
    }
}

#[derive(Default)]
struct Invalidations {
    paths: HashSet<PathBuf>,
    full: bool,
}

impl Invalidations {
    fn record(&mut self, root: &Path, event: FileWatcherEvent) {
        if self.full {
            return;
        }
        if let FileWatcherEvent::PathsChanged { paths } = event {
            for path in paths {
                let Ok(relative) = strip_native_prefix(&path, root) else {
                    self.full = true;
                    break;
                };
                // Search creates these markers on directory grant. Neither is
                // a Git input, even if it arrives during the initial scan.
                if relative == Path::new(".git/tgrep-view-v1.json")
                    || relative == Path::new(".git/tgrep-view-v2.json")
                {
                    continue;
                }
                if !relative.as_os_str().is_empty()
                    && !relative.starts_with(".git")
                    && relative.as_os_str().len() <= 4096
                    && self.paths.len() < MAX_PATHS
                {
                    self.paths.insert(relative.to_owned());
                } else {
                    self.full = true;
                    break;
                }
            }
        } else {
            self.full = true;
        }
        if self.full {
            self.paths.clear();
        }
    }
}

struct Observation {
    cached: Option<Cached>,
    pending: Arc<Mutex<Invalidations>>,
    task: tokio::task::JoinHandle<()>,
    authorization: Authorization,
}

impl Drop for Observation {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Observation {
    fn start(
        runtime: &tokio::runtime::Handle,
        authorization: Authorization,
        config: Option<Arc<ConfigStore>>,
    ) -> Option<Self> {
        let _context = runtime.enter();
        let root = authorization.dir().canonical_path().to_owned();
        let mut config = config.as_ref().map(|store| store.subscribe_committed());
        let proof = authorization.clone();
        let authorized = move |config: &Option<
            tokio::sync::watch::Receiver<ash_config::ResolvedConfigSnapshot>,
        >| {
            proof.is_active()
                && config.as_ref().is_none_or(|changes| {
                    changes
                        .borrow()
                        .values
                        .directory_grants
                        .explicit_permissions_for(&proof.dir().id())
                        .is_some_and(|permissions| {
                            permissions.allows(Permission::WatchFiles)
                                && permissions.allows(Permission::InspectRepository)
                        })
                })
        };
        if !authorized(&config) {
            return None;
        }
        let watcher = Arc::new(
            FileWatcher::new_with_backend_ignoring_directory_metadata(
                FileWatcherBackend::Recommended,
                vec![root.join(".git")],
            )
            .ok()?,
        );
        let (subscriber, mut receiver) = watcher.add_subscriber();
        let registration = authorization
            .execute(
                authorization.subject(),
                authorization.dir(),
                Permission::WatchFiles,
                || {
                    subscriber.register_paths(vec![WatchPath {
                        path: root.clone(),
                        recursive: true,
                    }])
                },
            )
            .ok()?
            .ok()?;
        let pending = Arc::new(Mutex::new(Invalidations::default()));
        let queue = Arc::clone(&pending);
        let task = runtime.spawn(async move {
            let (_subscriber, _registration) = (subscriber, registration);
            loop {
                tokio::select! {
                    changed = async { config.as_mut().expect("configured watcher").changed().await }, if config.is_some() => {
                        if changed.is_err() || !authorized(&config) { break; }
                    }
                    event = receiver.recv() => {
                        let Some(event) = event else { break };
                        if !authorized(&config) { break; }
                        queue.lock().unwrap_or_else(std::sync::PoisonError::into_inner).record(&root, event);
                    }
                }
            }
        });
        Some(Self {
            cached: None,
            task,
            pending,
            authorization,
        })
    }

    fn active(&self) -> bool {
        !self.task.is_finished() && self.authorization.is_active()
    }

    fn take_changes(&self) -> Invalidations {
        std::mem::take(
            &mut *self
                .pending
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    fn quiet(&self) -> bool {
        let pending = self
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        !pending.full && pending.paths.is_empty() && self.active()
    }
}

#[cfg(test)]
#[path = "git_previews_tests.rs"]
mod tests;
