//! Shared directory Git orchestration; editor extension enablement does not own this runtime.
use super::git_previews::PreviewFiles;
use super::git_previews::PreviewRead;
use super::git_previews::PreviewScope;
use super::update_broker::UpdateBroker;
use crate::git_service::GitService;
use crate::git_service::GitServiceCommit;
use crate::git_service::GitServiceError;
use ash_app_server_protocol::protocol::git::GitBranchDto;
use ash_app_server_protocol::protocol::git::GitChangeFileComparisonDto;
use ash_app_server_protocol::protocol::git::GitChangeFileResult;
use ash_app_server_protocol::protocol::git::GitChangeStatusDto;
use ash_app_server_protocol::protocol::git::GitChangesSummaryResult;
use ash_app_server_protocol::protocol::git::GitCommitChangeDto;
use ash_app_server_protocol::protocol::git::GitCommitChangesResult;
use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
use ash_app_server_protocol::protocol::git::GitCommitFileResult;
use ash_app_server_protocol::protocol::git::GitCommitSummaryDto;
use ash_app_server_protocol::protocol::git::GitCompareChangesResult;
use ash_app_server_protocol::protocol::git::GitComparisonEditDto;
use ash_app_server_protocol::protocol::git::GitComparisonOmissionDto;
use ash_app_server_protocol::protocol::git::GitComparisonTargetDto;
use ash_app_server_protocol::protocol::git::GitConflictFileResult;
use ash_app_server_protocol::protocol::git::GitConflictResolutionDto;
use ash_app_server_protocol::protocol::git::GitDiffStatisticsDto;
use ash_app_server_protocol::protocol::git::GitFetchModeDto;
use ash_app_server_protocol::protocol::git::GitGraphResult;
use ash_app_server_protocol::protocol::git::GitHeadDto;
use ash_app_server_protocol::protocol::git::GitHistoryRefsResult;
use ash_app_server_protocol::protocol::git::GitIgnoreChanged;
use ash_app_server_protocol::protocol::git::GitIntegrationDto;
use ash_app_server_protocol::protocol::git::GitIntegrationStateDto;
use ash_app_server_protocol::protocol::git::GitReferenceCommitDto;
use ash_app_server_protocol::protocol::git::GitReferenceDto;
use ash_app_server_protocol::protocol::git::GitReferenceKindDto;
use ash_app_server_protocol::protocol::git::GitRemoteDto;
use ash_app_server_protocol::protocol::git::GitRemoteProviderDto;
use ash_app_server_protocol::protocol::git::GitRepositoriesResult;
use ash_app_server_protocol::protocol::git::GitRepositoryChangeDto;
use ash_app_server_protocol::protocol::git::GitRepositoryDto;
use ash_app_server_protocol::protocol::git::GitRepositoryIdentityDto;
use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
use ash_app_server_protocol::protocol::git::GitSessionComparisonFileDto;
use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;
use ash_app_server_protocol::protocol::git::GitStagedCommitPreviewResult;
use ash_app_server_protocol::protocol::git::GitStatusResult;
use ash_app_server_protocol::protocol::git::GitSubmoduleStateDto;
use ash_app_server_protocol::protocol::git::GitTextDiffDto;
use ash_app_server_protocol::protocol::git::GitTextDiffResult;
use ash_app_server_protocol::protocol::git::GitUpstreamDto;
use ash_app_server_protocol::protocol::git::GitWorktreeChangesQuery;
use ash_app_server_protocol::protocol::git::GitWorktreeChangesResult;
use ash_app_server_protocol::protocol::git::GitWorktreeIdentityDto;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_config::ConfigStore;
use ash_config::GitAutoFetchMode;
use ash_file_access::Authorization;
use ash_file_watcher::DebouncedWatchReceiver;
use ash_file_watcher::FileWatcher;
use ash_file_watcher::FileWatcherBackend;
use ash_file_watcher::FileWatcherEvent;
use ash_file_watcher::WatchPath;
use ash_git::GitChangeFileComparison;
use ash_git::GitChangeStatus;
use ash_git::GitCommitChange;
use ash_git::GitGraph;
use ash_git::GitGraphCursor;
use ash_git::GitHead;
use ash_git::GitPathspecSet;
use ash_git::GitPullMode;
use ash_git::GitReferenceKind;
use ash_git::GitRemoteProvider;
use ash_git::GitRepository;
use ash_git::GitRepositoryChange;
use ash_git::GitRepositorySnapshot;
use ash_protocol::StreamInstanceId;
use ash_utils_path::strip_native_prefix;
use base64::Engine;
use ignore::WalkBuilder;
use sha2::Digest;
use sha2::Sha256;
use std::collections::HashMap;
use std::collections::HashSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::RwLock;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;
use tokio::runtime::Handle;
use tokio::sync::oneshot;
use tokio::task::JoinSet;

pub(crate) const SESSION_GIT_REPOSITORY_PREFIX: &str = "session_repo_";

const GIT_WATCH_INTERVAL: Duration = Duration::from_millis(100);
const ALIASED_PATH_POLL_INTERVAL: Duration = Duration::from_millis(100);

pub(crate) struct GitRuntime {
    executor: Handle,
    dirs: Vec<(Option<String>, Authorization)>,
    dir_order: HashMap<String, usize>,
    updates: Arc<UpdateBroker>,
    discovery: tokio::sync::Mutex<()>,
    discovery_interests: Mutex<HashMap<u64, Vec<GitDiscoveryOptions>>>,
    registry: RwLock<GitRepositoryRegistry>,
    registry_changed: tokio::sync::watch::Sender<()>,
}

pub(super) struct SessionGitScope {
    pub(super) folder_id: String,
    pub(super) authorization: Authorization,
    pub(super) watch_authorization: Option<Authorization>,
    pub(super) runtime: Arc<GitRuntime>,
    pub(super) watcher: GitWatcher,
}

impl std::fmt::Debug for SessionGitScope {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SessionGitScope")
            .finish_non_exhaustive()
    }
}

impl SessionGitScope {
    pub(super) fn matches(
        &self,
        folder_id: &str,
        authorization: &Authorization,
        watch_authorization: Option<&Authorization>,
    ) -> bool {
        self.folder_id == folder_id
            && self.authorization.dir() == authorization.dir()
            && self.authorization.subject() == authorization.subject()
            && self.authorization.permission() == authorization.permission()
            && self.authorization.is_active()
            && match (&self.watch_authorization, watch_authorization) {
                (None, None) => true,
                (Some(previous), Some(current)) => {
                    previous.dir() == current.dir() && previous.is_active()
                }
                _ => false,
            }
    }
}

/// Ephemeral query preferences; the frontend configuration service owns persisted values.
#[derive(Clone, Eq, Hash, PartialEq)]
pub(super) struct GitDiscoveryOptions {
    pub dir_id: Option<String>,
    pub max_depth: i32,
    pub ignored_folders: Vec<String>,
    pub scan_repositories: Vec<String>,
    pub detect_submodules: bool,
    pub submodule_limit: usize,
    pub detect_worktrees: bool,
    pub worktree_limit: usize,
}

/// Reuse physical repository probes within one discovery operation. Each policy
/// still controls which paths are visited and which repositories are admitted.
#[derive(Default)]
struct GitDiscoveryScans {
    roots_by_policy: HashMap<(PathBuf, GitDiscoveryOptions), Vec<PathBuf>>,
    opened_repositories: HashMap<PathBuf, GitRepository>,
}
impl Default for GitDiscoveryOptions {
    fn default() -> Self {
        Self {
            dir_id: None,
            max_depth: 1,
            ignored_folders: vec![
                "node_modules".into(),
                "target".into(),
                ".build".into(),
                "out".into(),
                "dist".into(),
                ".cache".into(),
            ],
            scan_repositories: vec![],
            detect_submodules: true,
            submodule_limit: 10,
            detect_worktrees: false,
            worktree_limit: 50,
        }
    }
}

#[derive(Default)]
struct GitRepositoryRegistry {
    discovered: bool,
    repositories: Vec<Arc<GitRepositoryRuntime>>,
    repositories_by_id: HashMap<String, Arc<GitRepositoryRuntime>>,
}

enum Discovery {
    Initial,
    Refresh,
}

struct GitRepositoryRuntime {
    descriptor: GitRepositoryDto,
    service: GitService,
    stream_instance_id: StreamInstanceId,
    operation: Arc<ash_git::RepositoryOperationLock>,
    common_dir: PathBuf,
    identity: GitRepository,
    ignore_watch_paths: Mutex<Vec<PathBuf>>,
    ignore_cache: Mutex<IgnoreCache>,
    status_watchers: Mutex<Vec<(CancellationToken, Authorization)>>,
    watcher_refresh: Mutex<WatcherRefresh>,
    watcher_scan: tokio::sync::RwLock<()>,
    publication: tokio::sync::Mutex<()>,
    state: Mutex<GitRuntimeState>,
    graph_sessions: Mutex<HashMap<u64, Arc<tokio::sync::Mutex<Option<GraphSession>>>>>,
    next_graph_token: AtomicU64,
    updates: Arc<UpdateBroker>,
}

#[derive(Default)]
struct WatcherRefresh {
    requested: u64,
    completed: u64,
    pending: Option<FileWatcherEvent>,
}

impl WatcherRefresh {
    fn merge(&mut self, event: FileWatcherEvent) {
        self.pending = Some(match (self.pending.take(), event) {
            (None, event) => event,
            (
                Some(FileWatcherEvent::PathsChanged { mut paths }),
                FileWatcherEvent::PathsChanged { paths: next },
            ) => {
                paths.extend(next);
                paths.sort();
                paths.dedup();
                if paths.len() <= 256 {
                    FileWatcherEvent::PathsChanged { paths }
                } else {
                    FileWatcherEvent::RescanRequired {
                        watched_paths: Vec::new(),
                    }
                }
            }
            // This accumulator belongs to status scanning, after ignore-watch handling.
            // A full scan subsumes every path; it does not need the watch registrations.
            _ => FileWatcherEvent::RescanRequired {
                watched_paths: Vec::new(),
            },
        });
    }
}

/// Only the initial native subscription can be retired without joining an active
/// discovery worker. Either the worker takes the right to scan or shutdown revokes it.
#[derive(Debug, Default)]
struct DiscoveryRegistration {
    pending: AtomicBool,
}

impl DiscoveryRegistration {
    fn register<T>(&self, subscribe: impl FnOnce() -> T) -> Option<T> {
        self.pending.store(true, Ordering::Release);
        let result = subscribe();
        self.pending.swap(false, Ordering::AcqRel).then_some(result)
    }

    fn cancel_pending(&self) -> bool {
        self.pending.swap(false, Ordering::AcqRel)
    }
}

#[derive(Debug, Default)]
pub(super) struct GitWatcher {
    discovery_registration: Option<Arc<DiscoveryRegistration>>,
    cancellation: CancellationSource,
    tasks: JoinSet<()>,
}

struct GitRuntimeState {
    revision: u64,
    history_revision: u64,
    graph_revision: u64,
    graph_roots: Vec<String>,
    repository: Option<GitRepository>,
    status: Option<GitStatusResult>,
    references: Option<ash_git::GitReferenceState>,
}

struct GraphSession {
    token: String,
    cursor: GitGraphCursor,
    revisions: Option<Vec<String>>,
}

// Derived ignore answers share the repository owner's lifetime. File/ignore/index
// hints invalidate them before consumers are notified; in-flight reads cannot
// repopulate a cache that has moved to a newer generation.
#[derive(Default)]
struct IgnoreCache {
    generation: u64,
    paths: HashMap<(PathBuf, PathBuf), bool>,
}

#[derive(Clone, Copy)]
enum StatusNotification {
    OnChange,
    Always,
    BackgroundFetch,
}

enum StatusRefresh {
    Repository,
    Paths(GitPathspecSet),
}

pub(super) struct GitRuntimeCommit {
    pub(super) object_id: String,
    pub(super) status: GitStatusResult,
}

#[derive(Debug)]
pub(crate) enum GitRuntimeError {
    Boundary,
    InvalidGraphCursor,
    RepositoryNotFound,
    Service(GitServiceError),
}

/// A request-local projection reuses Git's discovery and I/O contracts without creating
/// another repository registry, watcher, history cursor, or environment selection.
pub(super) async fn repository_contexts(
    executor: &Handle,
    authorization: &Authorization,
    binding: Option<&worktree::ManagedDirBinding>,
    cancellation: &CancellationToken,
) -> Result<Vec<ash_app_server_protocol::protocol::git::GitRepositoryContextDto>, GitRuntimeError> {
    use ash_app_server_protocol::protocol::git::GitRepositoryContextDto;
    let mut contexts = Vec::new();
    for root in session_repository_roots(authorization, cancellation).await? {
        let descriptor = repository_descriptor(None, authorization, &root)?;
        let service = GitService::new(executor, authorization.clone(), root.clone())
            .map_err(GitRuntimeError::Service)?;
        let (current_head, remotes) = service
            .repository_context_for_request(cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        cancellation
            .check()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
        let target_branch = if matches!(current_head, GitHead::Detached { .. }) {
            binding
                .and_then(|binding| {
                    binding
                        .repositories()
                        .iter()
                        .find(|repo| repo.worktree_root() == root)
                })
                .and_then(|repo| repo.target_branch())
                .map(str::to_owned)
        } else {
            None
        };
        contexts.push(GitRepositoryContextDto {
            id: descriptor.id,
            label: descriptor.label,
            path: descriptor.path,
            root_path: wire_path(&root)?,
            head: head(&current_head),
            target_branch,
            remotes: project_remotes(&remotes),
        });
    }
    Ok(contexts)
}

async fn session_repository_roots(
    authorization: &Authorization,
    cancellation: &CancellationToken,
) -> Result<Vec<PathBuf>, GitRuntimeError> {
    // Discovery directly traverses the authorized directory. Release that operation lease
    // before GitService performs its own grant checks; recursive read-locks can deadlock
    // when a revocation writer is waiting.
    if authorization.permission() != ash_file_access::Permission::InspectRepository {
        return Err(GitRuntimeError::Service(GitServiceError::Permission));
    }
    authorization
        .execute_async(|| async {
            discover_repository_roots(
                authorization,
                &GitDiscoveryOptions::default(),
                &mut GitDiscoveryScans::default(),
                cancellation,
            )
            .await
        })
        .await
        .map_err(|_| GitRuntimeError::Service(GitServiceError::Permission))?
}

/// Reads a Session worktree without registering it in the window workspace's Git runtime.
pub(super) async fn session_comparison(
    executor: &Handle,
    authorization: &Authorization,
    repository_id: &str,
    comparison: GitSessionComparisonDto,
    previews: Option<PreviewScope<'_>>,
    cancellation: &CancellationToken,
) -> Result<GitSessionComparisonResult, GitRuntimeError> {
    let mut selected = None;
    for root in session_repository_roots(authorization, cancellation).await? {
        if repository_descriptor(None, authorization, &root)?.id == repository_id {
            selected = Some(root);
            break;
        }
    }
    let root = selected.ok_or(GitRuntimeError::RepositoryNotFound)?;
    let service = GitService::new(executor, authorization.clone(), root.clone())
        .map_err(GitRuntimeError::Service)?;
    let known_baselines = previews
        .as_ref()
        .map(|scope| scope.known_baselines)
        .unwrap_or_default();
    let PreviewRead {
        repository,
        snapshot,
        files: prepared,
        preview,
    } = PreviewRead::load(
        previews.filter(|_| !matches!(comparison, GitSessionComparisonDto::Branches)),
        &service,
        authorization,
        COMPARISON_BYTES,
        cancellation,
    )
    .await
    .map_err(GitRuntimeError::Service)?;
    let prefix = strip_native_prefix(&root, repository.worktree_root())
        .map_err(|_| GitRuntimeError::Boundary)?;
    let branch = match comparison {
        GitSessionComparisonDto::Branches => {
            let state = service
                .reference_state_for_request(&repository, cancellation)
                .await
                .map_err(GitRuntimeError::Service)?;
            let mut references = project_references(&state.references);
            references.retain(|reference| {
                reference.kind != GitReferenceKindDto::Tag && !reference.current
            });
            let default_ref = state
                .base_reference
                .as_ref()
                .map(|reference| reference.name().to_owned());
            return Ok(GitSessionComparisonResult::Branches {
                references,
                default_ref,
            });
        }
        GitSessionComparisonDto::Branch { base_ref } => Some(
            service
                .branch_worktree_changes(&repository, &snapshot, &base_ref, cancellation)
                .await
                .map_err(GitRuntimeError::Service)?,
        ),
        GitSessionComparisonDto::Uncommitted => None,
    };
    let files = repository_diff(
        &service,
        &repository,
        &snapshot,
        prefix,
        branch,
        prepared,
        ComparisonContents::Display {
            store: preview.as_deref().map(|preview| &preview.store),
            known_baselines,
            cancellation,
        },
    )
    .await?;
    Ok(GitSessionComparisonResult::Changes { files })
}

/// Inspects the selected directory without registering it in the window's Git runtime.
pub(super) async fn worktree_changes(
    executor: &Handle,
    authorization: &Authorization,
    query: GitWorktreeChangesQuery,
    previews: Option<PreviewScope<'_>>,
    cancellation: &CancellationToken,
    read: Option<&Authorization>,
) -> Result<GitWorktreeChangesResult, GitRuntimeError> {
    let root = authorization.dir().canonical_path();
    let service = GitService::new(executor, authorization.clone(), root.to_path_buf())
        .map_err(GitRuntimeError::Service)?;
    let known_baselines = previews
        .as_ref()
        .map(|scope| scope.known_baselines)
        .unwrap_or_default();
    let status = PreviewRead::load(
        previews.filter(|_| matches!(query, GitWorktreeChangesQuery::Diff)),
        &service,
        authorization,
        COMPARISON_BYTES,
        cancellation,
    )
    .await;
    let PreviewRead {
        repository,
        snapshot,
        files: prepared,
        preview,
    } = match status {
        Ok(snapshot) => snapshot,
        Err(GitServiceError::Git(ash_git::GitError::NotAWorkingTree { .. })) => {
            return Ok(match query {
                GitWorktreeChangesQuery::Summary => GitWorktreeChangesResult::Summary { files: 0 },
                GitWorktreeChangesQuery::Diff => {
                    GitWorktreeChangesResult::Diff { files: Vec::new() }
                }
                GitWorktreeChangesQuery::Status => GitWorktreeChangesResult::Status {
                    identity: None,
                    changed_paths: Vec::new(),
                },
                GitWorktreeChangesQuery::Snapshot => GitWorktreeChangesResult::Snapshot {
                    identity: None,
                    files: Vec::new(),
                    unsupported_paths: Vec::new(),
                },
            });
        }
        Err(error) => return Err(GitRuntimeError::Service(error)),
    };
    // A selected subfolder may open its enclosing repository, but the grant only
    // permits showing changes inside that subfolder.
    let prefix = strip_native_prefix(root, repository.worktree_root())
        .map_err(|_| GitRuntimeError::Boundary)?;
    match query {
        GitWorktreeChangesQuery::Summary => Ok(GitWorktreeChangesResult::Summary {
            files: snapshot
                .changes()
                .iter()
                .filter(|change| change.path().starts_with(prefix))
                .count(),
        }),
        GitWorktreeChangesQuery::Diff => Ok(GitWorktreeChangesResult::Diff {
            files: repository_diff(
                &service,
                &repository,
                &snapshot,
                prefix,
                None,
                prepared,
                ComparisonContents::Display {
                    store: preview.as_deref().map(|preview| &preview.store),
                    known_baselines,
                    cancellation,
                },
            )
            .await?,
        }),
        GitWorktreeChangesQuery::Status | GitWorktreeChangesQuery::Snapshot => {
            // A handoff shares paths between linked checkouts. Only the checkout root
            // has the same path coordinate system and covers the complete change set.
            let identity = match snapshot.head() {
                GitHead::Branch { object_id, .. } | GitHead::Detached { object_id }
                    if prefix.as_os_str().is_empty() =>
                {
                    Some(GitWorktreeIdentityDto {
                        repository_id: format!(
                            "{:x}",
                            Sha256::digest(repository.common_dir().as_os_str().as_encoded_bytes())
                        ),
                        head: object_id.clone(),
                    })
                }
                _ => None,
            };
            if query == GitWorktreeChangesQuery::Status {
                let mut changed_paths = Vec::new();
                if identity.is_some() {
                    for change in snapshot.changes() {
                        changed_paths.push(wire_path(change.path())?);
                        if let Some(original_path) = change.original_path() {
                            changed_paths.push(wire_path(original_path)?);
                        }
                    }
                }
                return Ok(GitWorktreeChangesResult::Status {
                    identity,
                    changed_paths,
                });
            }
            let mut files = Vec::new();
            let mut unsupported_paths = Vec::new();
            if identity.is_some() {
                let read = read.ok_or(GitRuntimeError::Service(GitServiceError::Permission))?;
                let mut unsupported = std::collections::HashSet::new();
                for change in snapshot
                    .changes()
                    .iter()
                    .filter(|change| !is_snapshot_file(change, read))
                {
                    unsupported.insert(change.path());
                    unsupported_paths.push(wire_path(change.path())?);
                    if let Some(original_path) = change.original_path() {
                        unsupported_paths.push(wire_path(original_path)?);
                    }
                }
                files = repository_diff(
                    &service,
                    &repository,
                    &snapshot,
                    prefix,
                    None,
                    None,
                    ComparisonContents::Snapshot(&unsupported),
                )
                .await?;
            }
            cancellation
                .check()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
            Ok(GitWorktreeChangesResult::Snapshot {
                identity,
                files,
                unsupported_paths,
            })
        }
    }
}

#[derive(Clone, Copy)]
enum ComparisonContents<'a> {
    Display {
        store: Option<&'a ash_git::GitPreviewStore>,
        known_baselines: &'a [String],
        cancellation: &'a CancellationToken,
    },
    Snapshot(&'a std::collections::HashSet<&'a Path>),
}

fn is_snapshot_file(change: &GitRepositoryChange, read: &Authorization) -> bool {
    let supported_path = |path: &Path| {
        let dir = read.dir();
        path.to_str()
            .is_some_and(|path| cfg!(windows) || !path.contains('\\'))
            && read
                .path_policy()
                .allows(path, ash_file_access::PathOperation::Read)
            && dir.resolve_for_write(path).is_ok_and(|resolved| {
                dir.strip_canonical_prefix(&resolved)
                    .is_ok_and(|relative| relative == path)
            })
    };
    !change.is_conflicted()
        && !change.submodule().is_submodule()
        && ![change.index_status(), change.worktree_status()]
            .iter()
            .any(|status| {
                matches!(
                    status,
                    GitChangeStatus::TypeChanged | GitChangeStatus::Copied
                )
            })
        && supported_path(change.path())
        && change.original_path().is_none_or(supported_path)
}

const COMPARISON_BYTES: usize = 8 * 1024 * 1024;

async fn repository_diff(
    service: &GitService,
    repository: &GitRepository,
    snapshot: &GitRepositorySnapshot,
    prefix: &Path,
    branch: Option<(String, Vec<GitCommitChange>)>,
    prepared: Option<PreviewFiles>,
    contents: ComparisonContents<'_>,
) -> Result<Vec<GitSessionComparisonFileDto>, GitRuntimeError> {
    let mut files = Vec::new();
    let mut remaining = COMPARISON_BYTES;
    if let Some((base, changes)) = branch {
        for change in changes
            .iter()
            .filter_map(|change| dir_commit_change(change, prefix))
        {
            let change = change?;
            let deleted = change.status == GitChangeStatusDto::Deleted;
            files.push(
                repository_diff_file(
                    &mut remaining,
                    change.path,
                    change.original_path,
                    contents,
                    async |path, original| {
                        service
                            .branch_worktree_file(
                                repository,
                                &base,
                                Path::new(original.unwrap_or(path)),
                                (!deleted).then(|| Path::new(path)),
                            )
                            .await
                    },
                    |file| (file.original(), file.modified()),
                )
                .await?,
            );
        }
    } else {
        let mut previews = if let Some(files) = prepared {
            files
        } else {
            match contents {
                ComparisonContents::Display {
                    store: Some(store),
                    cancellation,
                    ..
                } => service
                    .preview_files(store, repository, snapshot, remaining, cancellation)
                    .await
                    .map_err(GitRuntimeError::Service)?,
                _ => HashMap::new(),
            }
        };
        for change in snapshot
            .changes()
            .iter()
            .filter(|change| match contents {
                ComparisonContents::Display { .. } => true,
                ComparisonContents::Snapshot(unsupported) => !unsupported.contains(change.path()),
            })
            .filter_map(|change| dir_change(change, prefix))
        {
            let change = change?;
            let file = if let Some(file) = previews.remove(Path::new(&change.path)) {
                repository_diff_file(
                    &mut remaining,
                    change.path,
                    change.original_path,
                    contents,
                    async |_, _| Ok(file),
                    |file| (file.original(), file.modified()),
                )
                .await
            } else if change.conflicted {
                repository_diff_file(
                    &mut remaining,
                    change.path,
                    change.original_path,
                    contents,
                    async |path, _| service.conflict_file(Path::new(path)).await,
                    |contents| (contents.current(), contents.result()),
                )
                .await
            } else {
                repository_diff_file(
                    &mut remaining,
                    change.path,
                    change.original_path,
                    contents,
                    async |path, original| {
                        let path = Path::new(path);
                        let original = original.map_or(path, Path::new);
                        let read = async |status, comparison| {
                            if status == GitChangeStatusDto::Unmodified {
                                return Ok(None);
                            }
                            service
                                .change_file_at_paths(
                                    repository,
                                    if matches!(
                                        status,
                                        GitChangeStatusDto::Renamed | GitChangeStatusDto::Copied
                                    ) {
                                        original
                                    } else {
                                        path
                                    },
                                    path,
                                    comparison,
                                )
                                .await
                                .map(Some)
                        };
                        Ok((
                            read(change.index_status, GitChangeFileComparison::Staged).await?,
                            read(change.worktree_status, GitChangeFileComparison::Unstaged).await?,
                        ))
                    },
                    |(staged, unstaged)| {
                        let staged = staged.as_ref();
                        let unstaged = unstaged.as_ref();
                        (
                            staged.or(unstaged).and_then(|file| file.original()),
                            unstaged.or(staged).and_then(|file| file.modified()),
                        )
                    },
                )
                .await
            };
            files.push(file?);
        }
    }
    Ok(files)
}

async fn repository_diff_file<T>(
    remaining: &mut usize,
    path: String,
    original_path: Option<String>,
    format: ComparisonContents<'_>,
    read: impl AsyncFnOnce(&str, Option<&str>) -> Result<T, GitServiceError>,
    sides: impl FnOnce(&T) -> (Option<&[u8]>, Option<&[u8]>),
) -> Result<GitSessionComparisonFileDto, GitRuntimeError> {
    let mut file = GitSessionComparisonFileDto {
        path,
        original_path,
        original: Some(GitCommitFileContentDto::Missing),
        baseline_id: None,
        modified: GitComparisonTargetDto::Full(GitCommitFileContentDto::Missing),
        omission: Some(GitComparisonOmissionDto::ComparisonSizeLimit),
    };
    if *remaining == 0 {
        return Ok(file);
    }
    if let ComparisonContents::Display { cancellation, .. } = format {
        cancellation
            .check()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
    }
    let contents = match read(&file.path, file.original_path.as_deref()).await {
        Ok(contents) => contents,
        Err(GitServiceError::Git(ash_git::GitError::OutputLimitExceeded {
            stream: "file" | "stdout",
            ..
        })) => {
            file.omission = Some(GitComparisonOmissionDto::FileSizeLimit);
            return Ok(file);
        }
        Err(error) => return Err(GitRuntimeError::Service(error)),
    };
    let (original, modified) = sides(&contents);
    let size = original.map_or(0, <[u8]>::len) + modified.map_or(0, <[u8]>::len);
    // An omitted file consumes none of the remaining budget, so a later file can still fit.
    if let Some(remaining_bytes) = remaining.checked_sub(size) {
        *remaining = remaining_bytes;
        let content = |bytes| match commit_file_content(bytes) {
            GitCommitFileContentDto::Binary { .. }
                if matches!(format, ComparisonContents::Display { .. }) =>
            {
                GitCommitFileContentDto::Binary { data: None }
            }
            content => content,
        };
        file.omission = None;
        // The byte budget always charges both sides, even on a cache hit.
        // Borrow the text until we know which sides must cross the wire.
        fn plain_text(bytes: Option<&[u8]>) -> Option<&str> {
            let bytes = bytes?;
            if bytes.contains(&0) {
                return None;
            }
            std::str::from_utf8(bytes).ok()
        }
        if let ComparisonContents::Display {
            store: Some(store),
            known_baselines,
            cancellation,
        } = format
            && let (Some(before), Some(after)) = (plain_text(original), plain_text(modified))
        {
            cancellation
                .check()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
            let delta = store.delta(before, after);
            cancellation
                .check()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
            if let Some(delta) = delta {
                file.baseline_id = Some(delta.baseline_id.clone());
                file.original = (!known_baselines.contains(&delta.baseline_id)).then(|| {
                    GitCommitFileContentDto::Text {
                        text: before.to_owned(),
                    }
                });
                file.modified = GitComparisonTargetDto::Delta {
                    line_edits: delta
                        .edits
                        .iter()
                        .map(|edit| GitComparisonEditDto {
                            start: edit.start,
                            end: edit.end,
                            replacement: edit.replacement.clone(),
                        })
                        .collect(),
                    crlf: delta.crlf,
                    trim_compatible: delta.trim_compatible,
                };
                return Ok(file);
            }
        }
        file.original = Some(content(original));
        file.modified = GitComparisonTargetDto::Full(content(modified));
    }
    Ok(file)
}

impl GitRuntime {
    #[cfg(test)]
    pub(super) async fn new(
        executor: &Handle,
        authorization: Authorization,
        updates: Arc<UpdateBroker>,
    ) -> Result<Arc<Self>, GitRuntimeError> {
        let runtime = Self::new_deferred(executor, authorization, updates);
        runtime.ensure_discovered().await?;
        Ok(runtime)
    }

    /// The Directory can serve file requests while Git discovers its repositories.
    pub(super) fn new_deferred(
        executor: &Handle,
        authorization: Authorization,
        updates: Arc<UpdateBroker>,
    ) -> Arc<Self> {
        Self::new_dirs(
            executor,
            vec![(None, authorization)],
            HashMap::new(),
            updates,
        )
    }

    pub(super) fn new_for_dirs(
        executor: &Handle,
        dirs: Vec<(String, Authorization)>,
        updates: Arc<UpdateBroker>,
    ) -> Arc<Self> {
        let dir_order = dirs
            .iter()
            .enumerate()
            .map(|(index, (id, _))| (id.clone(), index))
            .collect();
        let mut dirs = dirs
            .into_iter()
            .map(|(id, authorization)| (Some(id), authorization))
            .collect::<Vec<_>>();
        dirs.sort_by_key(|(_, authorization)| {
            std::cmp::Reverse(authorization.dir().canonical_path().components().count())
        });
        Self::new_dirs(executor, dirs, dir_order, updates)
    }

    fn new_dirs(
        executor: &Handle,
        dirs: Vec<(Option<String>, Authorization)>,
        dir_order: HashMap<String, usize>,
        updates: Arc<UpdateBroker>,
    ) -> Arc<Self> {
        Arc::new(Self {
            executor: executor.clone(),
            dirs,
            dir_order,
            updates,
            discovery: tokio::sync::Mutex::new(()),
            discovery_interests: Mutex::new(HashMap::new()),
            registry_changed: tokio::sync::watch::channel(()).0,
            registry: RwLock::new(GitRepositoryRegistry::default()),
        })
    }

    pub(super) async fn initialize(
        &self,
        root: &Path,
        branch: &str,
        cancellation: &CancellationToken,
    ) -> Result<(), GitRuntimeError> {
        let authorized = self.dirs.iter().any(|(_, authorization)| {
            authorization.dir().canonical_path() == root
                && authorization.permission() == ash_file_access::Permission::MutateRepository
                && authorization.ensure_active().is_ok()
        });
        if !authorized {
            return Err(GitRuntimeError::Service(GitServiceError::Permission));
        }
        use ash_async_utils::FutureCancellationExt;
        crate::git_service::current_client()
            .initialize_repository(root, branch)
            .with_cancellation(cancellation.clone())
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?
            .map_err(|error| GitRuntimeError::Service(GitServiceError::Git(error)))?;
        Ok(())
    }

    /// Keep unchanged repository owners alive: their streams and graph cursors belong to clients.
    pub(super) async fn reconcile(&self) -> Result<(), GitRuntimeError> {
        self.reconcile_discovery(Discovery::Refresh, &CancellationSource::new().token())
            .await
    }

    fn has_discovered(&self) -> Result<bool, GitRuntimeError> {
        Ok(self
            .registry
            .read()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?
            .discovered)
    }

    async fn ensure_discovered(&self) -> Result<(), GitRuntimeError> {
        if self.has_discovered()? {
            return Ok(());
        }
        // Every RPC embeds repository lookup in its admission future. Only the
        // first lookup needs the much larger discovery and watcher setup state.
        Box::pin(self.reconcile_discovery(Discovery::Initial, &CancellationSource::new().token()))
            .await
    }

    async fn reconcile_discovery(
        &self,
        mode: Discovery,
        cancellation: &CancellationToken,
    ) -> Result<(), GitRuntimeError> {
        self.reconcile_with_scans(mode, cancellation, &mut GitDiscoveryScans::default())
            .await
    }

    async fn reconcile_with_scans(
        &self,
        mode: Discovery,
        cancellation: &CancellationToken,
        scans: &mut GitDiscoveryScans,
    ) -> Result<(), GitRuntimeError> {
        let _discovery = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(GitRuntimeError::Service(GitServiceError::Cancelled)),
            guard = self.discovery.lock() => guard,
        };
        // If the watcher or another query completed discovery while we waited,
        // use its registry, including an empty result for a non-Git Directory.
        if matches!(mode, Discovery::Initial) && self.has_discovered()? {
            return Ok(());
        }
        let previous = self.repository_runtimes();
        let mut repositories = Vec::new();
        let mut worktrees = Vec::<PathBuf>::new();
        let interests = self
            .discovery_interests
            .lock()
            .expect("Git discovery interests")
            .clone();
        for (dir_id, authorization) in &self.dirs {
            let mut roots = discover_repository_roots(
                authorization,
                &GitDiscoveryOptions::default(),
                scans,
                cancellation,
            )
            .await?;
            for options in interests
                .values()
                .flatten()
                .filter(|options| options.dir_id.as_ref() == dir_id.as_ref())
            {
                roots.extend(
                    discover_repository_roots(authorization, options, scans, cancellation).await?,
                );
            }
            roots.sort();
            roots.dedup();
            for root in roots {
                cancellation
                    .check()
                    .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
                if !root.is_dir() {
                    continue;
                }
                let descriptor = repository_descriptor(dir_id.clone(), authorization, &root)?;
                let existing = previous
                    .iter()
                    .find(|runtime| runtime.descriptor == descriptor);
                let runtime = if let Some(existing) = existing
                    && existing
                        .service
                        .repository_for_request(cancellation)
                        .await
                        .is_ok_and(|identity| identity == existing.identity)
                {
                    Arc::clone(existing)
                } else {
                    let Some(runtime) = GitRepositoryRuntime::new(
                        &self.executor,
                        authorization.clone(),
                        root,
                        descriptor,
                        Arc::clone(&self.updates),
                        cancellation,
                    )
                    .await?
                    else {
                        continue;
                    };
                    Arc::new(runtime)
                };
                if worktrees
                    .iter()
                    .any(|root| root == runtime.identity.worktree_root())
                {
                    continue;
                }
                worktrees.push(runtime.identity.worktree_root().to_path_buf());
                repositories.push(runtime);
            }
        }
        repositories.sort_by(|left, right| {
            let order = |runtime: &GitRepositoryRuntime| {
                runtime
                    .descriptor
                    .dir_id
                    .as_ref()
                    .and_then(|id| self.dir_order.get(id))
                    .copied()
                    .unwrap_or(usize::MAX)
            };
            order(left)
                .cmp(&order(right))
                .then(left.descriptor.path.cmp(&right.descriptor.path))
        });
        let unchanged = previous.len() == repositories.len()
            && previous
                .iter()
                .zip(&repositories)
                .all(|(left, right)| Arc::ptr_eq(left, right));
        cancellation
            .check()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
        let mut registry = self
            .registry
            .write()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        if unchanged {
            registry.discovered = true;
        } else {
            let repositories_by_id = repositories
                .iter()
                .map(|runtime| (runtime.descriptor.id.clone(), Arc::clone(runtime)))
                .collect();
            *registry = GitRepositoryRegistry {
                discovered: true,
                repositories,
                repositories_by_id,
            };
            drop(registry);
            // Discovery can be requested by a client after the watcher has gone
            // idle. Notify every authorized watcher to add/remove child watches
            // without requiring an unrelated filesystem event to wake it first.
            self.registry_changed.send_replace(());
            if matches!(mode, Discovery::Refresh) {
                self.updates.publish_git_repositories_changed();
            }
        }
        Ok(())
    }

    fn repository_runtimes(&self) -> Vec<Arc<GitRepositoryRuntime>> {
        self.registry
            .read()
            .expect("Git repository registry poisoned")
            .repositories
            .clone()
    }

    pub(super) async fn discover_for(
        &self,
        connection_id: u64,
        folders: Option<Vec<GitDiscoveryOptions>>,
    ) -> Result<GitRepositoriesResult, GitRuntimeError> {
        let mut scans = GitDiscoveryScans::default();
        if let Some(folders) = folders {
            if folders.len() > self.dirs.len()
                || folders
                    .iter()
                    .any(|options| !self.dirs.iter().any(|(id, _)| id == &options.dir_id))
            {
                return Err(GitRuntimeError::Boundary);
            }
            for options in &folders {
                let authorization = &self
                    .dirs
                    .iter()
                    .find(|(id, _)| id == &options.dir_id)
                    .expect("validated discovery directory")
                    .1;
                for path in &options.scan_repositories {
                    let path = Path::new(path);
                    let path = if path.is_absolute() {
                        path.to_path_buf()
                    } else {
                        authorization.dir().canonical_path().join(path)
                    };
                    if let Ok(path) = ash_utils_absolute_path::canonicalize_native(path) {
                        if authorization.dir().strip_canonical_prefix(&path).is_err() {
                            return Err(GitRuntimeError::Boundary);
                        }
                    }
                }
            }
            self.discovery_interests
                .lock()
                .expect("Git discovery interests")
                .insert(connection_id, folders);
            self.reconcile_with_scans(
                Discovery::Refresh,
                &CancellationSource::new().token(),
                &mut scans,
            )
            .await?;
        } else {
            self.ensure_discovered().await?;
        }
        let interests = self
            .discovery_interests
            .lock()
            .expect("Git discovery interests")
            .get(&connection_id)
            .cloned();
        let Some(interests) = interests else {
            return Ok(self.repositories());
        };
        let mut roots = Vec::new();
        for options in interests {
            if let Some((_, authorization)) = self.dirs.iter().find(|(id, _)| id == &options.dir_id)
            {
                roots.extend(
                    discover_repository_roots(
                        authorization,
                        &options,
                        &mut scans,
                        &CancellationSource::new().token(),
                    )
                    .await?,
                );
            }
        }
        let ids = self
            .repository_runtimes()
            .iter()
            .filter(|runtime| roots.iter().any(|root| root == runtime.service.dir_root()))
            .map(|runtime| runtime.descriptor.id.clone())
            .collect::<std::collections::HashSet<_>>();
        let mut result = self.repositories();
        result
            .repositories
            .retain(|repository| ids.contains(&repository.id));
        Ok(result)
    }

    pub(super) fn repositories(&self) -> GitRepositoriesResult {
        GitRepositoriesResult {
            statuses: None,
            repositories: self
                .repository_runtimes()
                .iter()
                .map(|runtime| {
                    let mut descriptor = runtime.descriptor.clone();
                    if runtime.identity.worktree_root() != runtime.service.dir_root() {
                        descriptor.parent_path =
                            runtime.identity.worktree_root().to_str().map(str::to_owned);
                    }
                    descriptor
                })
                .collect(),
        }
    }

    pub(super) async fn status_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id).await?.status().await
    }

    pub(super) async fn staged_commit_preview_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitStagedCommitPreviewResult, GitRuntimeError> {
        let runtime = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&runtime.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let (repository, snapshot) = runtime
            .service
            .snapshot()
            .await
            .map_err(GitRuntimeError::Service)?;
        let version = runtime
            .service
            .staged_commit_version(&repository, &snapshot)
            .await
            .map_err(GitRuntimeError::Service)?;
        let status = runtime.accept(repository, snapshot).await?;
        Ok(GitStagedCommitPreviewResult { status, version })
    }

    pub(super) async fn published_statuses_for(
        &self,
        repositories: &[GitRepositoryDto],
    ) -> Result<Vec<GitStatusResult>, GitRuntimeError> {
        let mut statuses = Vec::new();
        for descriptor in repositories {
            if let Some(status) = self
                .repository(Some(&descriptor.id))
                .await?
                .published_status()?
            {
                statuses.push(status);
            }
        }
        Ok(statuses)
    }

    /// Applies a caller's rename classification only to its returned view. Canonical status,
    /// event revisions and other windows retain their single shared runtime owner.
    pub(super) async fn status_view_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        let runtime = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&runtime.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        for _ in 0..2 {
            let (repository, canonical) = runtime
                .service
                .snapshot()
                .await
                .map_err(GitRuntimeError::Service)?;
            let status = runtime
                .accept(repository.clone(), canonical.clone())
                .await?;
            let (view_repository, view) = runtime
                .service
                .view_snapshot()
                .await
                .map_err(GitRuntimeError::Service)?;
            let (latest_repository, latest) = runtime
                .service
                .snapshot()
                .await
                .map_err(GitRuntimeError::Service)?;
            if repository != latest_repository
                || repository != view_repository
                || canonical != latest
            {
                continue;
            }
            let mut result = project_status(
                runtime.descriptor.id.clone(),
                runtime.stream_instance_id.clone(),
                runtime.service.dir_root(),
                &repository,
                view,
            )?;
            result.revision = status.revision;
            result.history_revision = status.history_revision;
            result.history_change_silent = status.history_change_silent;
            return Ok(result);
        }
        Err(GitRuntimeError::Service(GitServiceError::ConflictChanged))
    }

    #[cfg(test)]
    pub(super) async fn status(&self) -> Result<GitStatusResult, GitRuntimeError> {
        self.status_for(None).await
    }

    pub(super) async fn pull_upstream_was_rewritten_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<bool, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .service
            .pull_upstream_was_rewritten()
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn check_ignore_for(
        &self,
        repository_id: Option<&str>,
        paths: &[PathBuf],
        cancellation: &CancellationToken,
    ) -> Result<Vec<PathBuf>, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .check_ignore(paths, cancellation)
            .await
    }

    pub(super) async fn blame_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
        line: usize,
        ignore_whitespace: bool,
        contents: Option<&[u8]>,
    ) -> Result<ash_git::GitBlameLine, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .service
            .blame(path, line, ignore_whitespace, contents)
            .await
            .map_err(GitRuntimeError::Service)
    }
    pub(super) async fn file_history_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
        limit: std::num::NonZeroUsize,
        cursor: Option<ash_git::GitFileHistoryCursor>,
    ) -> Result<ash_git::GitFileHistoryPage, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .service
            .file_history(path, limit, cursor)
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn local_branches_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        self.repository(repository_id).await?.local_branches().await
    }

    pub(super) async fn catalog_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<ash_git::GitCatalog, GitRuntimeError> {
        let runtime = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&runtime.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        runtime
            .service
            .catalog()
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn command_for(
        &self,
        repository_id: Option<&str>,
        command: &ash_git::GitCommand,
        cancellation: &CancellationToken,
    ) -> Result<(GitStatusResult, ash_git::GitCommandOutcome), GitRuntimeError> {
        let runtime = self.repository(repository_id).await?;
        let _operation = lock_operation_for_request(&runtime.operation, cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        let outcome = runtime.service.command(command, cancellation).await;
        // A failed or cancelled Git invocation may already have written index or refs. Publish
        // its actual state before returning the failure so every renderer can inspect it.
        let (repository, snapshot) = match runtime.service.snapshot().await {
            Ok(snapshot) => snapshot,
            Err(error) => {
                let _ = runtime.invalidate_graphs();
                return Err(GitRuntimeError::Service(error));
            }
        };
        let status = runtime
            .accept_status(repository, snapshot, StatusNotification::Always)
            .await?;
        Ok((status, outcome.map_err(GitRuntimeError::Service)?))
    }

    pub(super) async fn index_diff_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
        comparison: ash_git::GitChangeFileComparison,
    ) -> Result<ash_git::GitIndexDiff, GitRuntimeError> {
        let runtime = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&runtime.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        runtime
            .service
            .index_diff(path, comparison)
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn index_edit_for(
        &self,
        repository_id: Option<&str>,
        request: &ash_git::GitIndexEdit,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .mutate_paths(async |service| service.index_edit(request).await)
            .await
    }

    pub(super) async fn create_branch_for(
        &self,
        repository_id: Option<&str>,
        name: &str,
    ) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .create_branch(name)
            .await
    }

    pub(super) async fn delete_branch_for(
        &self,
        repository_id: Option<&str>,
        name: &str,
    ) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .delete_branch(name)
            .await
    }

    pub(super) async fn mutable_source_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<PathBuf, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        repository
            .service
            .mutable_source()
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn readable_source_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<PathBuf, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        repository
            .service
            .readable_source()
            .map_err(GitRuntimeError::Service)
    }

    #[cfg(test)]
    pub(super) async fn local_branches(&self) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        self.local_branches_for(None).await
    }

    pub(super) async fn recent_commits_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<Vec<GitCommitSummaryDto>, GitRuntimeError> {
        self.repository(repository_id).await?.recent_commits().await
    }

    #[cfg(test)]
    pub(super) async fn recent_commits(&self) -> Result<Vec<GitCommitSummaryDto>, GitRuntimeError> {
        self.recent_commits_for(None).await
    }

    pub(super) async fn history_refs_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitHistoryRefsResult, GitRuntimeError> {
        self.repository(repository_id).await?.history_refs().await
    }

    pub(super) async fn graph_for(
        &self,
        repository_id: Option<&str>,
        connection_id: u64,
        limit: std::num::NonZeroUsize,
        cursor: Option<&str>,
        revisions: Option<&[String]>,
    ) -> Result<GitGraphResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .graph(connection_id, limit, cursor, revisions)
            .await
    }

    #[cfg(test)]
    pub(super) async fn graph(
        &self,
        connection_id: u64,
        limit: std::num::NonZeroUsize,
        cursor: Option<&str>,
    ) -> Result<GitGraphResult, GitRuntimeError> {
        self.graph_for(None, connection_id, limit, cursor, None)
            .await
    }

    /// Observes fresh counts without replacing the status owner's published snapshot.
    pub(super) async fn changes_summary_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitChangesSummaryResult, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        // Summary computation never publishes status/rename mappings. Like an ordinary
        // index/worktree read, it can overlap watcher observation but must exclude writes.
        let _operation = lock_repository_read(
            &repository.operation,
            crate::git_service::invocation_cancellation().as_ref(),
        )
        .await
        .map_err(GitRuntimeError::Service)?;
        let (identity, snapshot, statistics) = repository
            .service
            .text_diff_summary()
            .await
            .map_err(GitRuntimeError::Service)?;
        let prefix = strip_native_prefix(repository.service.dir_root(), identity.worktree_root())
            .map_err(|_| GitRuntimeError::Boundary)?;
        Ok(GitChangesSummaryResult {
            files: snapshot
                .changes()
                .iter()
                .filter(|change| change.path().starts_with(prefix))
                .count(),
            statistics: GitDiffStatisticsDto {
                files: statistics.files(),
                additions: statistics.additions(),
                deletions: statistics.deletions(),
            },
        })
    }

    pub(super) async fn text_diff_summary_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitTextDiffResult, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&repository.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let (identity, snapshot, statistics) = repository
            .service
            .text_diff_summary()
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok(GitTextDiffResult {
            status: repository.accept(identity, snapshot).await?,
            diffs: Vec::new(),
            statistics: GitDiffStatisticsDto {
                files: statistics.files(),
                additions: statistics.additions(),
                deletions: statistics.deletions(),
            },
        })
    }

    pub(super) async fn text_diff_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<GitTextDiffResult, GitRuntimeError> {
        self.repository(repository_id).await?.text_diff().await
    }

    #[cfg(test)]
    pub(super) async fn text_diff(&self) -> Result<GitTextDiffResult, GitRuntimeError> {
        self.text_diff_for(None).await
    }

    pub(super) async fn commit_changes_for(
        &self,
        repository_id: Option<&str>,
        object_id: &str,
    ) -> Result<GitCommitChangesResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .commit_changes(object_id)
            .await
    }

    pub(super) async fn compare_changes_for(
        &self,
        repository_id: Option<&str>,
        object_id: &str,
        base_reference: &str,
        mode: ash_git::GitComparisonMode,
    ) -> Result<GitCompareChangesResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .compare_changes(object_id, base_reference, mode)
            .await
    }

    pub(super) async fn commit_message_for(
        &self,
        repository_id: Option<&str>,
        object_id: &str,
    ) -> Result<String, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        repository
            .service
            .commit_message(object_id)
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn commit_details_for(
        &self,
        repository_id: Option<&str>,
        object_id: &str,
    ) -> Result<ash_git::GitCommitDetails, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        repository
            .service
            .commit_details(object_id)
            .await
            .map_err(GitRuntimeError::Service)
    }

    pub(super) async fn commit_file_for(
        &self,
        repository_id: Option<&str>,
        object_id: &str,
        path: &Path,
        comparison_base: Option<&str>,
    ) -> Result<GitCommitFileResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .commit_file(object_id, path, comparison_base)
            .await
    }

    pub(super) async fn change_file_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
        comparison: GitChangeFileComparisonDto,
    ) -> Result<GitChangeFileResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .change_file(path, comparison)
            .await
    }

    pub(super) async fn change_files_for(
        &self,
        repository_id: Option<&str>,
        paths: &[PathBuf],
        comparison: GitChangeFileComparisonDto,
    ) -> Result<Vec<GitChangeFileResult>, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        // One published mapping must serve the whole batch, including renames.
        let _operation = lock_current_operation(&repository.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let needs_status = paths.iter().try_fold(false, |missing, path| {
            repository
                .published_comparison_original_path(path, comparison)
                .map(|original| missing || original.is_none())
        })?;
        if needs_status {
            // A direct caller may not have watched SCM yet, or may name a new
            // path. Resolve the batch from one fresh owner snapshot in that case.
            let (identity, snapshot) = repository
                .service
                .snapshot()
                .await
                .map_err(GitRuntimeError::Service)?;
            repository.accept(identity, snapshot).await?;
        }
        let paths = paths
            .iter()
            .map(|path| {
                let original = repository
                    .published_comparison_original_path(path, comparison)?
                    .ok_or(GitRuntimeError::Service(
                        GitServiceError::CommitChangeNotFound,
                    ))?;
                Ok((original, path.clone()))
            })
            .collect::<Result<Vec<_>, GitRuntimeError>>()?;
        let comparison = match comparison {
            GitChangeFileComparisonDto::Staged => GitChangeFileComparison::Staged,
            GitChangeFileComparisonDto::Unstaged => GitChangeFileComparison::Unstaged,
        };
        let files = repository
            .service
            .change_files_at_paths(&repository.identity, &paths, comparison)
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok(files
            .iter()
            .map(|file| GitChangeFileResult {
                original: commit_file_content(file.original()),
                modified: commit_file_content(file.modified()),
            })
            .collect())
    }

    pub(super) async fn conflict_file_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
    ) -> Result<GitConflictFileResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .conflict_file(path)
            .await
    }

    pub(super) async fn complete_conflict_for(
        &self,
        repository_id: Option<&str>,
        path: &Path,
        expected_stage_ids: [Option<String>; 3],
        expected_result_object_id: Option<String>,
        resolution: GitConflictResolutionDto,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .complete_conflict(
                path,
                expected_stage_ids,
                expected_result_object_id,
                resolution,
            )
            .await
    }

    pub(super) async fn switch_branch_for(
        &self,
        repository_id: Option<&str>,
        name: &str,
        policy: ash_git::GitCheckoutPolicy,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .switch_branch(name, policy)
            .await
    }

    #[cfg(test)]
    pub(super) async fn switch_branch(
        &self,
        name: &str,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.switch_branch_for(None, name, ash_git::GitCheckoutPolicy::Keep)
            .await
    }

    pub(super) async fn stage_for(
        &self,
        repository_id: Option<&str>,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id).await?.stage(paths).await
    }

    #[cfg(test)]
    pub(super) async fn stage(
        &self,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.stage_for(None, paths).await
    }

    pub(super) async fn unstage_for(
        &self,
        repository_id: Option<&str>,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id).await?.unstage(paths).await
    }

    pub(super) async fn ai_contribution_for(
        &self,
        repository_id: Option<&str>,
        store: Option<&ash_state::SqliteTurnChangeStore>,
        scope: crate::git_service::GitCommitScope,
        editor_evidence: &[(PathBuf, String)],
    ) -> Result<(PathBuf, bool), GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&repository.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let root = repository.identity.worktree_root().to_owned();
        let records = match store {
            Some(store) => store
                .list_for_worktree(&root)
                .await
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?,
            None => Vec::new(),
        };
        let present = repository
            .service
            .has_ai_contribution(&records, scope, editor_evidence)
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok((root, present))
    }
    pub(super) async fn review_removal_for(
        &self,
        repository_id: Option<&str>,
        paths: Vec<PathBuf>,
    ) -> Result<crate::git_service::GitRemovalReview, GitRuntimeError> {
        let repository = self.repository(repository_id).await?;
        let _operation = lock_current_operation(&repository.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        repository
            .service
            .review_removal(paths)
            .await
            .map_err(GitRuntimeError::Service)
    }
    pub(super) async fn remove_files_for(
        &self,
        repository_id: Option<&str>,
        entries: Vec<ash_file_system::FileRemoval>,
        mode: ash_file_system::FileRemovalMode,
        expected_head: &ash_git::GitHead,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .mutate_paths(async |service| service.remove_files(entries, mode, expected_head).await)
            .await
    }
    pub(super) async fn discard_worktree_for(
        &self,
        repository_id: Option<&str>,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .discard_worktree(paths)
            .await
    }

    pub(super) async fn commit_for(
        &self,
        repository_id: Option<&str>,
        request: ash_git::GitCommitRequest,
    ) -> Result<GitRuntimeCommit, GitRuntimeError> {
        self.repository(repository_id).await?.commit(request).await
    }

    pub(super) async fn fetch_for(
        &self,
        repository_id: Option<&str>,
        mode: GitFetchModeDto,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        match mode {
            GitFetchModeDto::Default => {
                self.repository(repository_id)
                    .await?
                    .fetch_default(cancellation)
                    .await
            }
            GitFetchModeDto::All => {
                self.repository(repository_id)
                    .await?
                    .fetch(cancellation)
                    .await
            }
            GitFetchModeDto::Remote(name) => {
                self.repository(repository_id)
                    .await?
                    .fetch_remote(&name, cancellation)
                    .await
            }
        }
    }

    #[cfg(test)]
    pub(super) async fn fetch(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.fetch_for(None, GitFetchModeDto::All, cancellation)
            .await
    }

    pub(super) async fn pull_for(
        &self,
        repository_id: Option<&str>,
        mode: GitPullMode,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .pull(mode, cancellation)
            .await
    }

    pub(super) async fn push_for(
        &self,
        repository_id: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .push(cancellation)
            .await
    }

    pub(super) async fn transport_for(
        &self,
        repository_id: Option<&str>,
        operation: crate::git_service::GitRemoteMutation<'_>,
        options: ash_git::GitTransportOptions,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.repository(repository_id)
            .await?
            .mutate_remote(
                async |service, cancellation| {
                    service
                        .remote_with_options(operation, options, cancellation)
                        .await
                },
                StatusNotification::Always,
                cancellation,
            )
            .await
    }

    pub(super) async fn close_connection(&self, connection_id: u64) {
        if self
            .discovery_interests
            .lock()
            .expect("Git discovery interests")
            .remove(&connection_id)
            .is_some()
        {
            let _ = self.reconcile().await;
        }
        for repository in self.repository_runtimes() {
            repository.close_connection(connection_id);
        }
    }

    pub(super) fn start_watching(
        self: &Arc<Self>,
        config: Option<Arc<ConfigStore>>,
        watch_dirs: Vec<Authorization>,
    ) -> GitWatcher {
        if watch_dirs.is_empty()
            || watch_dirs.iter().any(|proof| {
                proof.permission() != ash_file_access::Permission::WatchFiles
                    || proof.ensure_active().is_err()
            })
        {
            return GitWatcher::default();
        }
        let registration = Arc::new(DiscoveryRegistration::default());
        let mut watcher = GitWatcher::default();
        watcher.discovery_registration = Some(Arc::clone(&registration));
        watcher.tasks.spawn_on(
            watch_repositories(
                Arc::downgrade(self),
                config,
                watcher.cancellation.token(),
                watch_dirs,
                registration,
            ),
            &self.executor,
        );
        watcher
    }

    #[cfg(test)]
    fn watched_paths(&self) -> Vec<WatchPath> {
        self.repository_runtimes()
            .first()
            .map(|repository| repository.watched_paths())
            .unwrap_or_default()
    }

    fn watched_repositories(&self, watch_dirs: &[Authorization]) -> Vec<Arc<GitRepositoryRuntime>> {
        self.repository_runtimes()
            .into_iter()
            .filter(|repository| {
                watch_dirs.iter().any(|proof| {
                    proof.ensure_active().is_ok()
                        && proof.dir().id() == repository.service.dir().id()
                })
            })
            .collect()
    }

    fn discovery_paths(&self, watch_dirs: &[Authorization]) -> Vec<WatchPath> {
        let mut paths = self
            .dirs
            .iter()
            .filter(|(_, authorization)| {
                watch_dirs.iter().any(|proof| {
                    proof.ensure_active().is_ok() && proof.dir().id() == authorization.dir().id()
                })
            })
            .flat_map(|(_, authorization)| {
                [
                    WatchPath {
                        path: authorization.dir().requested_path().to_path_buf(),
                        recursive: true,
                    },
                    WatchPath {
                        path: authorization.dir().canonical_path().to_path_buf(),
                        recursive: true,
                    },
                ]
            })
            .collect::<Vec<_>>();
        // A directory grant can sit inside a checkout whose metadata is outside that grant.
        for runtime in self.watched_repositories(watch_dirs) {
            paths.extend(
                [runtime.identity.git_dir(), runtime.identity.common_dir()]
                    .into_iter()
                    .map(|path| WatchPath {
                        path: path.to_path_buf(),
                        recursive: true,
                    }),
            );
        }
        minimal_watch_paths(paths)
    }

    fn discovery_invalidated(&self, event: &FileWatcherEvent) -> bool {
        let FileWatcherEvent::PathsChanged { paths } = event else {
            return true;
        };
        let repositories = self.repository_runtimes();
        paths.iter().any(|path| {
            if path.file_name().is_some_and(|name| name == ".git") {
                return true;
            }
            if repositories.iter().any(|runtime| {
                path == runtime.identity.git_dir()
                    || path == runtime.identity.common_dir()
                    || strip_native_prefix(runtime.service.dir_root(), path).is_ok()
            }) {
                return true;
            }
            if repositories.iter().any(|runtime| {
                strip_native_prefix(path, runtime.identity.git_dir()).is_ok()
                    || strip_native_prefix(path, runtime.identity.common_dir()).is_ok()
            }) {
                return false;
            }
            path.is_dir()
                || path
                    .components()
                    .any(|component| component.as_os_str() == ".git")
        })
    }

    pub(super) async fn common_dir_for(
        &self,
        repository_id: Option<&str>,
    ) -> Result<PathBuf, GitRuntimeError> {
        Ok(self.repository(repository_id).await?.common_dir.clone())
    }

    async fn repository(
        &self,
        repository_id: Option<&str>,
    ) -> Result<Arc<GitRepositoryRuntime>, GitRuntimeError> {
        self.ensure_discovered().await?;
        let registry = self
            .registry
            .read()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        match repository_id {
            Some(id) => registry.repositories_by_id.get(id),
            None => registry.repositories.first(),
        }
        .cloned()
        .ok_or(GitRuntimeError::RepositoryNotFound)
    }
}

impl GitRepositoryRuntime {
    async fn check_ignore(
        &self,
        paths: &[PathBuf],
        cancellation: &CancellationToken,
    ) -> Result<Vec<PathBuf>, GitRuntimeError> {
        cancellation
            .check()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
        // Clients may select different Git installations. Do not share an answer
        // produced by a different executable even within the same repository.
        let executable = crate::git_service::current_client()
            .executable()
            .map_err(|error| GitRuntimeError::Service(GitServiceError::Git(error)))?;
        let (generation, mut answers, missing) = {
            let cache = self
                .ignore_cache
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            let mut answers = HashMap::new();
            let mut missing = Vec::new();
            for path in paths {
                if let Some(ignored) = cache.paths.get(&(executable.clone(), path.clone())) {
                    answers.insert(path.clone(), *ignored);
                } else {
                    missing.push(path.clone());
                }
            }
            (cache.generation, answers, missing)
        };
        if !missing.is_empty() {
            let ignored = self
                .service
                .check_ignore(&self.identity, &missing, cancellation)
                .await
                .map_err(GitRuntimeError::Service)?
                .into_iter()
                .collect::<HashSet<_>>();
            let mut cache = self
                .ignore_cache
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            // Visible labels commonly ask about the same unchanged files on every
            // SCM publication. Bound this memo instead of growing with the workspace.
            if cache.generation == generation && cache.paths.len() + missing.len() > 4096 {
                cache.paths.clear();
            }
            for path in missing {
                let answer = ignored.contains(&path);
                if cache.generation == generation && cache.paths.len() < 4096 {
                    cache
                        .paths
                        .insert((executable.clone(), path.clone()), answer);
                }
                answers.insert(path, answer);
            }
        }
        Ok(paths
            .iter()
            .filter(|path| answers.get(*path) == Some(&true))
            .cloned()
            .collect())
    }

    /// An empty scope has the same repository-wide meaning as git/ignoreChanged.
    fn invalidate_ignore_cache(&self, paths: &[String]) -> Result<(), GitRuntimeError> {
        let mut cache = self
            .ignore_cache
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        cache.generation = cache
            .generation
            .checked_add(1)
            .expect("Git ignore generation overflowed");
        if paths.is_empty() {
            cache.paths.clear();
        } else {
            cache.paths.retain(|(_, path), _| {
                !paths.iter().any(|scope| path.starts_with(Path::new(scope)))
            });
        }
        Ok(())
    }

    async fn new(
        executor: &Handle,
        authorization: Authorization,
        projection_root: PathBuf,
        descriptor: GitRepositoryDto,
        updates: Arc<UpdateBroker>,
        cancellation: &CancellationToken,
    ) -> Result<Option<Self>, GitRuntimeError> {
        let service = GitService::new(executor, authorization, projection_root)
            .map_err(GitRuntimeError::Service)?;
        // Discovery needs identity, not a status that would predate watcher coverage
        // and be discarded. The watcher's first scan publishes the reusable state.
        let Ok(repository) = service.repository_for_request(cancellation).await else {
            return Ok(None);
        };
        let ignore_watch_paths = service
            .ignore_watch_paths_for_request(&repository, cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok(Some(Self {
            operation: ash_git::repository_operation_lock(&repository),
            common_dir: dunce::simplified(repository.common_dir()).to_path_buf(),
            identity: repository,
            ignore_watch_paths: Mutex::new(ignore_watch_paths),
            ignore_cache: Mutex::new(IgnoreCache::default()),
            status_watchers: Mutex::new(Vec::new()),
            watcher_refresh: Mutex::new(WatcherRefresh::default()),
            watcher_scan: tokio::sync::RwLock::new(()),
            service,
            descriptor,
            stream_instance_id: new_stream_instance_id()?,
            publication: tokio::sync::Mutex::new(()),
            state: Mutex::new(GitRuntimeState {
                revision: 0,
                history_revision: 0,
                graph_revision: 0,
                graph_roots: Vec::new(),
                repository: None,
                status: None,
                references: None,
            }),
            graph_sessions: Mutex::new(HashMap::new()),
            next_graph_token: AtomicU64::new(1),
            updates,
        }))
    }

    async fn status(&self) -> Result<GitStatusResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let (repository, snapshot) = self
            .service
            .snapshot()
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept(repository, snapshot).await
    }

    fn published_status(&self) -> Result<Option<GitStatusResult>, GitRuntimeError> {
        self.service
            .ensure_readable()
            .map_err(GitRuntimeError::Service)?;
        let mut watchers = self
            .status_watchers
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        watchers.retain(|(token, watch)| !token.is_cancelled() && watch.ensure_active().is_ok());
        if watchers.is_empty() {
            return Ok(None);
        }
        Ok(self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?
            .status
            .clone())
    }

    pub(super) async fn local_branches(&self) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        self.local_branches_locked().await
    }

    async fn local_branches_locked(&self) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        self.service
            .local_branches()
            .await
            .map(|result| {
                let occupied = result.checked_out_elsewhere;
                let branches = result.branches;
                branches
                    .into_iter()
                    .map(|branch| GitBranchDto {
                        name: branch.name().into(),
                        object_id: branch.object_id().into(),
                        current: branch.is_current(),
                        upstream: branch.upstream().map(Into::into),
                        checked_out_elsewhere: Some(occupied.contains(branch.name())),
                    })
                    .collect()
            })
            .map_err(GitRuntimeError::Service)
    }

    async fn create_branch(&self, name: &str) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        self.service
            .create_branch(name)
            .await
            .map_err(GitRuntimeError::Service)?;
        // Ref changes must refresh history in every connection even when HEAD and files are unchanged.
        let (repository, snapshot) = self
            .service
            .snapshot()
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept_status(repository, snapshot, StatusNotification::Always)
            .await?;
        self.local_branches_locked().await
    }

    async fn delete_branch(&self, name: &str) -> Result<Vec<GitBranchDto>, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        self.service
            .delete_branch(name)
            .await
            .map_err(GitRuntimeError::Service)?;
        let (repository, snapshot) = self
            .service
            .snapshot()
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept_status(repository, snapshot, StatusNotification::Always)
            .await?;
        self.local_branches_locked().await
    }

    pub(super) async fn recent_commits(&self) -> Result<Vec<GitCommitSummaryDto>, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        self.service
            .recent_commits()
            .await
            .map(|commits| {
                commits
                    .into_iter()
                    .map(|commit| GitCommitSummaryDto {
                        object_id: commit.object_id().into(),
                        parent_object_ids: commit.parent_object_ids().into(),
                        timestamp_seconds: commit.timestamp_seconds(),
                        subject: commit.subject().into(),
                    })
                    .collect()
            })
            .map_err(GitRuntimeError::Service)
    }

    async fn history_refs(&self) -> Result<GitHistoryRefsResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let status = self.accept_history().await?;
        let branches = self.local_branches_locked().await?;
        let state = self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let references = state.references.as_ref().expect("accepted ref snapshot");
        Ok(GitHistoryRefsResult {
            status,
            graph_revision: state.graph_revision,
            references: project_references(&references.references),
            base_reference: references.base_reference.as_ref().map(project_reference),
            remotes: project_remotes(&references.remotes),
            branches,
        })
    }

    pub(super) async fn graph(
        &self,
        connection_id: u64,
        limit: std::num::NonZeroUsize,
        cursor: Option<&str>,
        revisions: Option<&[String]>,
    ) -> Result<GitGraphResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        if cursor.is_none() {
            // A new traversal observes current refs and remotes. Accept that state
            // before saving its cursor so a delayed watcher cannot invalidate it
            // merely for reporting changes this traversal has already observed.
            self.accept_history().await?;
        }
        // Closing a connection or invalidating all graphs removes the slot. A late
        // page can only update its detached slot and cannot restore a retired cursor.
        let slot = {
            let mut sessions = self
                .graph_sessions
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            if cursor.is_some() {
                sessions
                    .get(&connection_id)
                    .cloned()
                    .ok_or(GitRuntimeError::InvalidGraphCursor)?
            } else {
                let slot = Arc::new(tokio::sync::Mutex::new(None));
                sessions.insert(connection_id, Arc::clone(&slot));
                slot
            }
        };
        let mut traversal = slot.lock().await;
        if let Some(cursor) = cursor {
            if !traversal.as_ref().is_some_and(|session| {
                session.token == cursor && session.revisions.as_deref() == revisions
            }) {
                return Err(GitRuntimeError::InvalidGraphCursor);
            }
        } else {
            *traversal = Some(GraphSession {
                token: self.new_graph_token(),
                cursor: self
                    .service
                    .open_graph(revisions)
                    .await
                    .map_err(GitRuntimeError::Service)?,
                revisions: revisions.map(<[String]>::to_vec),
            });
        }
        let session = traversal
            .as_mut()
            .ok_or(GitRuntimeError::InvalidGraphCursor)?;
        let graph = self
            .service
            .graph_page(&mut session.cursor, limit)
            .await
            .map_err(GitRuntimeError::Service)?;
        let next_cursor = graph.has_more().then(|| session.token.clone());
        if next_cursor.is_none() {
            traversal.take();
            let mut sessions = self
                .graph_sessions
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            if sessions
                .get(&connection_id)
                .is_some_and(|current| Arc::ptr_eq(current, &slot))
            {
                sessions.remove(&connection_id);
            }
        }
        let state = self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let status = state.status.as_ref().expect("accepted graph status");
        let references = state.references.as_ref().expect("accepted graph refs");
        let mut result = project_graph(graph, next_cursor, status, state.graph_revision);
        // A retained traversal owns commits, while decorations always come from the current snapshot.
        result.references = project_references(&references.references);
        result.remotes = project_remotes(&references.remotes);
        Ok(result)
    }

    pub(super) fn close_connection(&self, connection_id: u64) {
        if let Ok(mut sessions) = self.graph_sessions.lock() {
            sessions.remove(&connection_id);
        }
    }

    pub(super) async fn text_diff(&self) -> Result<GitTextDiffResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let (repository, snapshot) = self
            .service
            .text_diff_snapshot()
            .await
            .map_err(GitRuntimeError::Service)?;
        let dir_prefix = strip_native_prefix(self.service.dir_root(), repository.worktree_root())
            .map_err(|_| GitRuntimeError::Boundary)?;
        let diffs = snapshot
            .diffs()
            .iter()
            .map(|diff| {
                let path = diff
                    .path()
                    .strip_prefix(dir_prefix)
                    .map_err(|_| GitRuntimeError::Boundary)?;
                let statistics = diff.statistics();
                Ok(GitTextDiffDto {
                    path: wire_path(path)?,
                    original: diff.original().into(),
                    modified: diff.modified().into(),
                    additions: statistics.additions(),
                    deletions: statistics.deletions(),
                })
            })
            .collect::<Result<Vec<_>, GitRuntimeError>>()?;
        let statistics = snapshot.statistics();
        let repository_snapshot = snapshot.repository().clone();
        let status = self.accept(repository, repository_snapshot).await?;
        Ok(GitTextDiffResult {
            status,
            diffs,
            statistics: GitDiffStatisticsDto {
                files: statistics.files(),
                additions: statistics.additions(),
                deletions: statistics.deletions(),
            },
        })
    }

    // These history reads use immutable object IDs, resolve any comparison ref
    // once, and never accept/publish a worktree snapshot. Repository mutation
    // leases would unnecessarily make them wait for fetch or status publication.
    pub(super) async fn commit_changes(
        &self,
        object_id: &str,
    ) -> Result<GitCommitChangesResult, GitRuntimeError> {
        let projected = self
            .service
            .commit_changes(&self.identity, object_id)
            .await
            .map_err(GitRuntimeError::Service)?;
        self.project_commit_changes(projected)
    }

    async fn compare_changes(
        &self,
        object_id: &str,
        base_reference: &str,
        mode: ash_git::GitComparisonMode,
    ) -> Result<GitCompareChangesResult, GitRuntimeError> {
        let projected = self
            .service
            .compare_changes(object_id, base_reference, mode)
            .await
            .map_err(GitRuntimeError::Service)?;
        let result = self.project_commit_changes(projected)?;
        Ok(GitCompareChangesResult {
            base_object_id: result
                .parent_object_id
                .expect("explicit comparisons always resolve a base"),
            changes: result.changes,
        })
    }

    fn project_commit_changes(
        &self,
        projected: crate::git_service::GitServiceCommitChanges,
    ) -> Result<GitCommitChangesResult, GitRuntimeError> {
        let dir_prefix = strip_native_prefix(
            self.service.dir_root(),
            projected.repository.worktree_root(),
        )
        .map_err(|_| GitRuntimeError::Boundary)?;
        let changes = projected
            .changes
            .iter()
            .filter_map(|change| dir_commit_change(change, dir_prefix))
            .collect::<Result<Vec<_>, GitRuntimeError>>()?;
        Ok(GitCommitChangesResult {
            parent_object_id: projected.parent_object_id,
            changes,
        })
    }

    pub(super) async fn commit_file(
        &self,
        object_id: &str,
        path: &Path,
        comparison_base: Option<&str>,
    ) -> Result<GitCommitFileResult, GitRuntimeError> {
        let file = self
            .service
            .commit_file(&self.identity, object_id, path, comparison_base)
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok(GitCommitFileResult {
            original: commit_file_content(file.original()),
            modified: commit_file_content(file.modified()),
        })
    }

    pub(super) async fn change_file(
        &self,
        path: &Path,
        comparison: GitChangeFileComparisonDto,
    ) -> Result<GitChangeFileResult, GitRuntimeError> {
        // Take the gates in watcher order. HEAD paths must follow an in-flight
        // rename publication, but a summary or another preview cannot publish.
        let cancellation = crate::git_service::invocation_cancellation();
        if comparison == GitChangeFileComparisonDto::Staged {
            let _scan = acquire_repository_lock(
                async { Ok(self.watcher_scan.read().await) },
                cancellation.as_ref(),
            )
            .await
            .map_err(GitRuntimeError::Service)?;
            let _operation = lock_repository_read(&self.operation, cancellation.as_ref())
                .await
                .map_err(GitRuntimeError::Service)?;
            return self
                .change_file_using_published_status(path, comparison)
                .await;
        }
        let operation = lock_repository_read(&self.operation, cancellation.as_ref())
            .await
            .map_err(GitRuntimeError::Service)?;
        let renamed = {
            let state = self
                .state
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            let wire_path = wire_path(path)?;
            state.status.as_ref().is_some_and(|status| {
                status.changes.iter().any(|change| {
                    change.path == wire_path
                        && matches!(
                            change.worktree_status,
                            GitChangeStatusDto::Renamed | GitChangeStatusDto::Copied
                        )
                })
            })
        };
        if renamed {
            // Drop before acquiring the writer lease, then reread the published
            // paths. Ordinary index/worktree reads can overlap metadata refreshes.
            drop(operation);
            let _operation = lock_current_operation(&self.operation)
                .await
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            return self
                .change_file_using_published_status(path, comparison)
                .await;
        }
        self.change_file_using_published_status(path, comparison)
            .await
    }

    fn published_comparison_original_path(
        &self,
        path: &Path,
        comparison: GitChangeFileComparisonDto,
    ) -> Result<Option<PathBuf>, GitRuntimeError> {
        let state = self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let wire_path = wire_path(path)?;
        let change = state.status.as_ref().and_then(|status| {
            status
                .changes
                .iter()
                .find(|change| change.path == wire_path)
        });
        change
            .map(|change| {
                let status = match comparison {
                    GitChangeFileComparisonDto::Staged => change.index_status,
                    GitChangeFileComparisonDto::Unstaged => change.worktree_status,
                };
                match status {
                    GitChangeStatusDto::Unmodified => Ok(None),
                    GitChangeStatusDto::Renamed | GitChangeStatusDto::Copied => change
                        .original_path
                        .as_ref()
                        .map(|path| Some(PathBuf::from(path)))
                        .ok_or(GitRuntimeError::Boundary),
                    GitChangeStatusDto::Modified
                    | GitChangeStatusDto::Added
                    | GitChangeStatusDto::Deleted
                    | GitChangeStatusDto::TypeChanged
                    | GitChangeStatusDto::Unmerged
                    | GitChangeStatusDto::Untracked
                    | GitChangeStatusDto::Ignored => Ok(Some(path.to_path_buf())),
                }
            })
            .transpose()
            .map(Option::flatten)
    }

    async fn change_file_using_published_status(
        &self,
        path: &Path,
        comparison: GitChangeFileComparisonDto,
    ) -> Result<GitChangeFileResult, GitRuntimeError> {
        let original_path = self.published_comparison_original_path(path, comparison)?;
        let comparison = match comparison {
            GitChangeFileComparisonDto::Staged => GitChangeFileComparison::Staged,
            GitChangeFileComparisonDto::Unstaged => GitChangeFileComparison::Unstaged,
        };
        // The published resource already identifies its comparison paths. Read fresh
        // contents without rescanning the repository on every preview selection.
        let file = match original_path {
            Some(original_path) => {
                self.service
                    .change_file_at_paths(&self.identity, &original_path, path, comparison)
                    .await
            }
            None => self.service.change_file(path, comparison).await,
        }
        .map_err(GitRuntimeError::Service)?;
        Ok(GitChangeFileResult {
            original: commit_file_content(file.original()),
            modified: commit_file_content(file.modified()),
        })
    }

    pub(super) async fn conflict_file(
        &self,
        path: &Path,
    ) -> Result<GitConflictFileResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let file = self
            .service
            .conflict_file(path)
            .await
            .map_err(GitRuntimeError::Service)?;
        Ok(GitConflictFileResult {
            stage_ids: file.stage_ids().clone(),
            result_object_id: file.result_object_id().map(str::to_owned),
            base: commit_file_content(file.base()),
            current: commit_file_content(file.current()),
            incoming: commit_file_content(file.incoming()),
            result: commit_file_content(file.result()),
        })
    }

    pub(super) async fn complete_conflict(
        &self,
        path: &Path,
        expected_stage_ids: [Option<String>; 3],
        expected_result_object_id: Option<String>,
        resolution: GitConflictResolutionDto,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let resolution = match resolution {
            GitConflictResolutionDto::Edited { text } => {
                crate::git_service::GitConflictResolution::Edited(text)
            }
            GitConflictResolutionDto::Current => crate::git_service::GitConflictResolution::Current,
            GitConflictResolutionDto::Incoming => {
                crate::git_service::GitConflictResolution::Incoming
            }
        };
        let (repository, snapshot) = self
            .service
            .complete_conflict(
                path,
                expected_stage_ids,
                expected_result_object_id,
                resolution,
            )
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept(repository, snapshot).await
    }

    pub(super) async fn switch_branch(
        &self,
        name: &str,
        policy: ash_git::GitCheckoutPolicy,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_paths(async |service| service.switch_branch(name, policy).await)
            .await
    }

    pub(super) async fn stage(
        &self,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_paths(async |service| service.stage(paths).await)
            .await
    }

    pub(super) async fn unstage(
        &self,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_paths(async |service| service.unstage(paths).await)
            .await
    }

    pub(super) async fn discard_worktree(
        &self,
        paths: Vec<PathBuf>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_paths(async |service| service.discard_worktree(paths).await)
            .await
    }

    pub(super) async fn commit(
        &self,
        request: ash_git::GitCommitRequest,
    ) -> Result<GitRuntimeCommit, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let committed = self.service.commit(request).await;
        let GitServiceCommit {
            object_id,
            repository,
            snapshot,
        } = match committed {
            Ok(committed) => committed,
            Err(error) => {
                // Staging can succeed before commit creation fails. Publish its state
                // without discarding history unless refs changed or cannot be observed.
                match self.service.snapshot().await {
                    Ok((repository, snapshot)) => {
                        let _ = self.accept(repository, snapshot).await;
                    }
                    Err(_) => {
                        let _ = self.invalidate_graphs();
                    }
                }
                return Err(GitRuntimeError::Service(error));
            }
        };
        Ok(GitRuntimeCommit {
            object_id,
            status: self.accept(repository, snapshot).await?,
        })
    }

    pub(super) async fn fetch(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_remote(GitService::fetch, StatusNotification::Always, cancellation)
            .await
    }

    pub(super) async fn fetch_default(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_remote(
            GitService::fetch_default,
            StatusNotification::Always,
            cancellation,
        )
        .await
    }

    pub(super) async fn fetch_remote(
        &self,
        name: &str,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_remote(
            async |service, cancellation| service.fetch_remote(name, cancellation).await,
            StatusNotification::Always,
            cancellation,
        )
        .await
    }

    pub(super) async fn pull(
        &self,
        mode: GitPullMode,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_remote(
            async |service, cancellation| service.pull(mode, cancellation).await,
            StatusNotification::Always,
            cancellation,
        )
        .await
    }

    pub(super) async fn push(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.mutate_remote(GitService::push, StatusNotification::Always, cancellation)
            .await
    }

    async fn start_watching(
        self: &Arc<Self>,
        parent: &CancellationToken,
        watch_authorization: Authorization,
        config: Option<&ConfigStore>,
    ) -> GitWatcher {
        let mut watcher = GitWatcher {
            cancellation: parent.child_source(),
            discovery_registration: None,
            tasks: JoinSet::new(),
        };
        let refresh = watcher.cancellation.token().child_source();
        let (ready, started) = oneshot::channel();
        watcher.tasks.spawn(watch_git(
            Arc::downgrade(self),
            refresh.token(),
            watch_authorization,
            ready,
        ));
        tokio::select! {
            biased;
            _ = parent.cancelled() => return watcher,
            result = tokio::time::timeout(Duration::from_secs(10), started) => {
                if !matches!(result, Ok(Ok(()))) {
                    log::warn!("Git repository subscription did not become ready");
                    // A failed native subscription must not disable scheduled fetches.
                    refresh.cancel();
                }
            }
        }
        if !parent.is_cancelled()
            && self.service.can_mutate()
            && let Some(config) = config
        {
            watcher.tasks.spawn(run_autofetch(
                Arc::downgrade(self),
                config.subscribe_committed(),
                watcher.cancellation.token(),
            ));
        }
        watcher
    }

    async fn mutate_paths(
        &self,
        operation: impl AsyncFnOnce(
            &GitService,
        )
            -> Result<(GitRepository, GitRepositorySnapshot), GitServiceError>,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        let _operation = lock_current_operation(&self.operation)
            .await
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let (repository, snapshot) = operation(&self.service)
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept(repository, snapshot).await
    }

    async fn mutate_remote(
        &self,
        operation: impl AsyncFnOnce(
            &GitService,
            &CancellationToken,
        )
            -> Result<(GitRepository, GitRepositorySnapshot), GitServiceError>,
        notification: StatusNotification,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        let _operation = lock_operation_for_request(&self.operation, cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        let outcome = operation(&self.service, cancellation).await;
        let (repository, snapshot) = match outcome {
            Ok(snapshot) => snapshot,
            Err(error) => {
                // Failure can leave updated refs. Recovery shares the request's cancellation;
                // a cancelled fetch must not begin fresh queries while its watcher is stopping.
                match self.service.snapshot_for_request(cancellation).await {
                    Ok((repository, snapshot)) => {
                        let _ = self
                            .accept_status_for_request(
                                repository,
                                snapshot,
                                notification,
                                cancellation,
                            )
                            .await;
                    }
                    Err(_) => {
                        let _ = self.invalidate_graphs();
                    }
                }
                return Err(GitRuntimeError::Service(error));
            }
        };
        self.accept_status_for_request(repository, snapshot, notification, cancellation)
            .await
    }

    async fn accept(
        &self,
        repository: GitRepository,
        snapshot: GitRepositorySnapshot,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.accept_status(repository, snapshot, StatusNotification::OnChange)
            .await
    }

    async fn accept_status(
        &self,
        repository: GitRepository,
        snapshot: GitRepositorySnapshot,
        notification: StatusNotification,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.accept_status_for_request(
            repository,
            snapshot,
            notification,
            &CancellationSource::new().token(),
        )
        .await
    }

    async fn accept_status_for_request(
        &self,
        repository: GitRepository,
        snapshot: GitRepositorySnapshot,
        notification: StatusNotification,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        self.accept_status_for_refresh(
            repository,
            snapshot,
            notification,
            &StatusRefresh::Repository,
            cancellation,
        )
        .await
    }

    async fn accept_status_for_refresh(
        &self,
        repository: GitRepository,
        snapshot: GitRepositorySnapshot,
        notification: StatusNotification,
        refresh: &StatusRefresh,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        // Explicit queries and mutation recovery must not depend on a watcher hint
        // having arrived, especially when index membership changed externally.
        if matches!(refresh, StatusRefresh::Repository) {
            self.invalidate_ignore_cache(&[])?;
        }
        let mut projected = project_status(
            self.descriptor.id.clone(),
            self.stream_instance_id.clone(),
            self.service.dir_root(),
            &repository,
            snapshot,
        )?;
        let cached_references = match refresh {
            StatusRefresh::Repository => None,
            StatusRefresh::Paths(paths) => {
                let state = self
                    .state
                    .lock()
                    .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
                let previous = state.status.as_ref().ok_or(GitRuntimeError::Boundary)?;
                let prefix =
                    strip_native_prefix(self.service.dir_root(), repository.worktree_root())
                        .map_err(|_| GitRuntimeError::Boundary)?;
                // Only the queried prefixes may replace entries. An empty scoped result
                // means these paths became clean, not that the repository became clean.
                projected.changes.extend(
                    previous
                        .changes
                        .iter()
                        .filter(|change| !change_in_paths(change, prefix, paths))
                        .cloned(),
                );
                sort_status_changes(&mut projected.changes);
                state.references.clone()
            }
        };
        let references = match cached_references {
            Some(references) => references,
            None => self
                .service
                .reference_state_for_request(&repository, cancellation)
                .await
                .map_err(GitRuntimeError::Service)?,
        };
        self.accept_state(
            repository,
            projected,
            references,
            notification,
            cancellation,
        )
        .await
    }

    /// History reads advance metadata on the existing owner while retaining its
    /// last working-tree snapshot. File watchers and explicit status reads own paths.
    async fn accept_history(&self) -> Result<GitStatusResult, GitRuntimeError> {
        let cancellation = CancellationSource::new().token();
        let previous = self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?
            .status
            .clone();
        let Some(mut projected) = previous else {
            // Initialize the shared repository once; an unknown worktree is not clean.
            let (repository, snapshot) = self
                .service
                .snapshot()
                .await
                .map_err(GitRuntimeError::Service)?;
            return self.accept(repository, snapshot).await;
        };
        let repository = self
            .service
            .repository_for_request(&cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        projected.head = head(
            &self
                .service
                .head_for_request(&repository, &cancellation)
                .await
                .map_err(GitRuntimeError::Service)?,
        );
        let references = self
            .service
            .reference_state_for_request(&repository, &cancellation)
            .await
            .map_err(GitRuntimeError::Service)?;
        self.accept_state(
            repository,
            projected,
            references,
            StatusNotification::OnChange,
            &cancellation,
        )
        .await
    }

    async fn accept_state(
        &self,
        repository: GitRepository,
        mut projected: GitStatusResult,
        references: ash_git::GitReferenceState,
        notification: StatusNotification,
        cancellation: &CancellationToken,
    ) -> Result<GitStatusResult, GitRuntimeError> {
        if projected.path.is_empty() {
            projected.integration =
                references
                    .integration
                    .as_ref()
                    .map(|state| GitIntegrationStateDto {
                        operation: integration_dto(state.operation),
                        version: state.version.clone(),
                    });
        }
        if let GitHeadDto::Branch {
            upstream: Some(upstream),
            ..
        } = &mut projected.head
        {
            // This publication already owns the ref snapshot. Carry its captured tip
            // so history consumers need no second catalog read to resolve the upstream.
            upstream.object_id = references
                .references
                .iter()
                .find(|reference| {
                    reference.kind() == GitReferenceKind::RemoteBranch
                        && reference.name() == upstream.name
                })
                .map(|reference| reference.object_id().to_owned());
        }
        let mut graph_roots = references
            .references
            .iter()
            .map(|reference| reference.object_id().to_owned())
            .collect::<Vec<_>>();
        match &projected.head {
            GitHeadDto::Branch { object_id, .. } | GitHeadDto::Detached { object_id } => {
                graph_roots.push(object_id.clone())
            }
            GitHeadDto::Unborn { .. } => {}
        }
        graph_roots.sort();
        graph_roots.dedup();
        // Serialize publishers while allowing status readers to use the last
        // complete revision during the Git comparison.
        let _publisher = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(GitRuntimeError::Service(GitServiceError::Cancelled)),
            guard = self.publication.lock() => guard,
        };
        let previous = {
            let state = self
                .state
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
            (state.repository.as_ref() == Some(&repository)).then(|| state.graph_roots.clone())
        };
        // Pruned or non-commit objects cannot prove equivalence. Invalidate conservatively.
        let graph_changed = match previous {
            Some(previous) => !self
                .service
                .same_graph_roots_for_request(&repository, &previous, &graph_roots, cancellation)
                .await
                .unwrap_or(false),
            None => true,
        };
        cancellation
            .check()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Cancelled))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
        let had_state = state.repository.is_some();
        let history_changed = state.repository.as_ref() != Some(&repository)
            || state.references.as_ref() != Some(&references)
            || state
                .status
                .as_ref()
                .is_none_or(|current| current.head != projected.head);
        let unchanged = !history_changed
            && state
                .status
                .as_ref()
                .is_some_and(|current| current.changes == projected.changes);
        if unchanged && matches!(notification, StatusNotification::OnChange) {
            projected.revision = state.revision;
            projected.history_revision = state.history_revision;
            projected.history_change_silent = state
                .status
                .as_ref()
                .is_some_and(|status| status.history_change_silent);
            return Ok(projected);
        }
        state.revision = state
            .revision
            .checked_add(1)
            .expect("Git status revision overflowed");
        projected.revision = state.revision;
        if history_changed {
            state.history_revision = state
                .history_revision
                .checked_add(1)
                .expect("Git history revision overflowed");
        }
        projected.history_change_silent = if history_changed {
            matches!(notification, StatusNotification::BackgroundFetch)
        } else {
            state
                .status
                .as_ref()
                .is_some_and(|status| status.history_change_silent)
        };
        projected.history_revision = state.history_revision;
        if graph_changed {
            state.graph_revision = state
                .graph_revision
                .checked_add(1)
                .expect("Git graph revision overflowed");
        }
        state.graph_roots = graph_roots;
        state.repository = Some(repository);
        state.references = Some(references);
        state.status = Some(projected.clone());
        drop(state);
        if had_state && graph_changed {
            self.invalidate_graphs()?
        }
        self.updates.publish_git_status_changed(projected.clone());
        Ok(projected)
    }

    fn new_graph_token(&self) -> String {
        format!(
            "g{:x}",
            self.next_graph_token.fetch_add(1, Ordering::Relaxed)
        )
    }

    #[cfg(test)]
    async fn refresh_from_watcher(&self) {
        let _ = self
            .refresh_from_watcher_for_request(
                &FileWatcherEvent::RescanRequired {
                    watched_paths: Vec::new(),
                },
                &CancellationSource::new().token(),
            )
            .await;
    }

    async fn refresh_from_watcher_for_request(
        &self,
        event: &FileWatcherEvent,
        cancellation: &CancellationToken,
    ) -> Result<(), GitRuntimeError> {
        let generation = {
            let mut refresh = self
                .watcher_refresh
                .lock()
                .map_err(|_| GitRuntimeError::Boundary)?;
            refresh.requested = refresh
                .requested
                .checked_add(1)
                .ok_or(GitRuntimeError::Boundary)?;
            refresh.merge(event.clone());
            refresh.requested
        };
        // Multiple client watchers share this repository owner. Keep one running scan
        // and one union of pending paths, rather than queuing a scan per subscriber.
        let _scan = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(GitRuntimeError::Service(GitServiceError::Cancelled)),
            guard = self.watcher_scan.write() => guard,
        };
        let (through, event) = {
            let mut refresh = self
                .watcher_refresh
                .lock()
                .map_err(|_| GitRuntimeError::Boundary)?;
            if refresh.completed >= generation {
                return Ok(());
            }
            (
                refresh.requested,
                refresh.pending.take().ok_or(GitRuntimeError::Boundary)?,
            )
        };
        let result = self.refresh_watcher_status(&event, cancellation).await;
        let mut refresh = self
            .watcher_refresh
            .lock()
            .map_err(|_| GitRuntimeError::Boundary)?;
        if result.is_ok() {
            refresh.completed = through;
        } else {
            // Cancellation or failure cannot acknowledge another watcher's hints.
            refresh.merge(event);
        }
        result
    }

    async fn refresh_watcher_status(
        &self,
        event: &FileWatcherEvent,
        cancellation: &CancellationToken,
    ) -> Result<(), GitRuntimeError> {
        let _operation = lock_repository_read(&self.operation, Some(cancellation))
            .await
            .map_err(GitRuntimeError::Service)?;
        let mut refresh = self.status_refresh_for_event(event);
        let result = match &refresh {
            StatusRefresh::Repository => self.service.snapshot_for_request(cancellation).await,
            StatusRefresh::Paths(paths) => {
                self.service
                    .snapshot_paths_for_request(&self.identity, paths, cancellation)
                    .await
            }
        };
        let (mut repository, mut snapshot) = result.map_err(GitRuntimeError::Service)?;
        if let StatusRefresh::Paths(paths) = &refresh
            && !self.can_merge_status(&repository, &snapshot, paths)
        {
            let full = self
                .service
                .snapshot_for_request(cancellation)
                .await
                .map_err(GitRuntimeError::Service)?;
            (repository, snapshot) = full;
            refresh = StatusRefresh::Repository;
        }
        self.accept_status_for_refresh(
            repository,
            snapshot,
            StatusNotification::OnChange,
            &refresh,
            cancellation,
        )
        .await?;
        Ok(())
    }

    fn can_merge_status(
        &self,
        repository: &GitRepository,
        snapshot: &GitRepositorySnapshot,
        paths: &GitPathspecSet,
    ) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        let Some(previous) = state.status.as_ref() else {
            return false;
        };
        let Ok(prefix) = strip_native_prefix(self.service.dir_root(), repository.worktree_root())
        else {
            return false;
        };
        // Both endpoints of known renames are in the query. Retain the fast path
        // only when Git reports the same structural index changes; a new pairing,
        // addition or deletion may depend on paths outside the query.
        let current = snapshot
            .changes()
            .iter()
            .filter(|change| structural_index_status(change.index_status()))
            .filter_map(|change| dir_change(change, prefix))
            .collect::<Result<Vec<_>, _>>();
        let Ok(mut current) = current else {
            return false;
        };
        let mut expected = previous
            .changes
            .iter()
            .filter(|change| {
                change_in_paths(change, prefix, paths)
                    && structural_index_status_dto(change.index_status)
            })
            .cloned()
            .collect::<Vec<_>>();
        sort_status_changes(&mut current);
        sort_status_changes(&mut expected);
        state.repository.as_ref() == Some(repository)
            && state.references.is_some()
            && previous.head == head(snapshot.head())
            && current.len() == expected.len()
            && current.iter().zip(&expected).all(|(current, expected)| {
                current.path == expected.path
                    && current.original_path == expected.original_path
                    && current.index_status == expected.index_status
            })
    }

    /// Private refs, temporary indexes, and object writes alone cannot change
    /// the working copy status. HEAD, the real index, and public ref hints still
    /// trigger refreshes, as do explicit queries and watcher rescans.
    fn relevant_status_hints(&self, mut event: FileWatcherEvent) -> Option<FileWatcherEvent> {
        if let FileWatcherEvent::PathsChanged { paths } = &mut event {
            let sources = self
                .ignore_watch_paths
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            paths.retain(|path| {
                let canonical;
                let path = if let Ok(relative) =
                    strip_native_prefix(path, self.service.dir().requested_path())
                {
                    canonical = self.service.dir().canonical_path().join(relative);
                    &canonical
                } else {
                    path
                };
                let common_dir = self.identity.common_dir();
                let private = ash_git::is_private_checkpoint_path(common_dir, path)
                    || strip_native_prefix(path, common_dir).is_ok_and(|relative| {
                        relative.starts_with("objects") && !relative.starts_with("objects/info")
                    });
                !private
                    || sources
                        .iter()
                        .any(|source| strip_native_prefix(source, path).is_ok())
            });
            if paths.is_empty() {
                return None;
            }
        }
        Some(event)
    }

    fn status_refresh_for_event(&self, event: &FileWatcherEvent) -> StatusRefresh {
        let FileWatcherEvent::PathsChanged { paths } = event else {
            return StatusRefresh::Repository;
        };
        let Ok(sources) = self.ignore_watch_paths.lock() else {
            return StatusRefresh::Repository;
        };
        if paths.is_empty() || paths.len() > 256 {
            return StatusRefresh::Repository;
        }
        let mut prefixes = Vec::new();
        for path in paths {
            let path = strip_native_prefix(path, self.service.dir().requested_path())
                .map(|relative| self.service.dir().canonical_path().join(relative))
                .unwrap_or_else(|_| path.clone());
            if strip_native_prefix(&path, self.service.dir_root()).is_err()
                || path == self.service.dir_root()
                || strip_native_prefix(&path, self.identity.git_dir()).is_ok()
                || strip_native_prefix(&path, self.identity.common_dir()).is_ok()
                || strip_native_prefix(&path, &self.identity.worktree_root().join(".git")).is_ok()
                || strip_native_prefix(&path, self.identity.worktree_root()).is_ok_and(|relative| {
                    relative
                        .components()
                        .any(|component| component.as_os_str() == ".git")
                })
                || path
                    .file_name()
                    .is_some_and(|name| name == ".gitignore" || name == ".gitmodules")
                || sources
                    .iter()
                    .any(|source| strip_native_prefix(source, &path).is_ok())
            {
                return StatusRefresh::Repository;
            }
            // A submodule is represented by its root, not its nested file paths.
            // Querying that prefix also handles independent nested worktrees without
            // forcing an unrelated full scan of their parent repository.
            let scope = path
                .ancestors()
                .take_while(|ancestor| *ancestor != self.identity.worktree_root())
                .find(|ancestor| ancestor.join(".git").exists())
                .unwrap_or(&path);
            let Ok(relative) = strip_native_prefix(scope, self.identity.worktree_root()) else {
                return StatusRefresh::Repository;
            };
            prefixes.push(relative.to_path_buf());
        }
        // A path-filtered status must include the other endpoint of every cached
        // rename it touches. Otherwise Git reports a deletion/addition instead.
        let Ok(state) = self.state.lock() else {
            return StatusRefresh::Repository;
        };
        if let Some(status) = &state.status {
            let Ok(prefix) =
                strip_native_prefix(self.service.dir_root(), self.identity.worktree_root())
            else {
                return StatusRefresh::Repository;
            };
            for change in &status.changes {
                let Some(original) = &change.original_path else {
                    continue;
                };
                let destination = prefix.join(&change.path);
                let original = prefix.join(original);
                if prefixes
                    .iter()
                    .any(|path| destination.starts_with(path) || original.starts_with(path))
                {
                    prefixes.extend([destination, original]);
                }
            }
        }
        drop(state);
        prefixes.sort();
        let mut coalesced: Vec<PathBuf> = Vec::new();
        for path in prefixes {
            if !coalesced.iter().any(|parent| path.starts_with(parent)) {
                coalesced.push(path);
            }
        }
        if coalesced.len() > 256
            || coalesced
                .iter()
                .map(|path| path.as_os_str().as_encoded_bytes().len())
                .sum::<usize>()
                > 32 * 1024
        {
            return StatusRefresh::Repository;
        }
        match GitPathspecSet::new(coalesced) {
            Ok(paths) => StatusRefresh::Paths(paths),
            Err(_) => StatusRefresh::Repository,
        }
    }

    #[cfg(test)]
    async fn ignore_change(
        &self,
        event: &FileWatcherEvent,
    ) -> Result<Option<GitIgnoreChanged>, GitRuntimeError> {
        self.ignore_change_for_request(event, &CancellationSource::new().token())
            .await
    }

    async fn ignore_change_for_request(
        &self,
        event: &FileWatcherEvent,
        cancellation: &CancellationToken,
    ) -> Result<Option<GitIgnoreChanged>, GitRuntimeError> {
        let root = self.service.dir_root();
        let mut affected = Vec::new();
        let mut all = matches!(event, FileWatcherEvent::RescanRequired { .. });
        let sources = self
            .ignore_watch_paths
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?
            .clone();
        if let FileWatcherEvent::PathsChanged { paths } = event {
            for path in paths {
                // File events can use the user's workspace alias; query paths use its canonical root.
                let path = match strip_native_prefix(path, self.service.dir().requested_path()) {
                    Ok(relative) => self.service.dir().canonical_path().join(relative),
                    Err(_) => path.clone(),
                };
                if sources
                    .iter()
                    .any(|source| strip_native_prefix(source, &path).is_ok())
                {
                    all = true;
                    break;
                }
                if strip_native_prefix(&path, self.identity.git_dir()).is_ok()
                    || strip_native_prefix(&path, self.identity.common_dir()).is_ok()
                {
                    continue;
                }
                let scope = if path.file_name().is_some_and(|name| name == ".gitignore") {
                    path.parent().expect("ignore file has a parent")
                } else {
                    path.as_path()
                };
                if strip_native_prefix(&root, scope).is_ok() {
                    all = true;
                    break;
                }
                if let Ok(relative) = strip_native_prefix(scope, &root) {
                    affected.push(
                        relative
                            .to_str()
                            .ok_or(GitRuntimeError::Boundary)?
                            .replace('\\', "/"),
                    );
                }
            }
        }
        if all {
            let updated = self
                .service
                .ignore_watch_paths_for_request(&self.identity, cancellation)
                .await
                .map_err(GitRuntimeError::Service)?;
            *self
                .ignore_watch_paths
                .lock()
                .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))? = updated;
            affected.clear();
        } else if affected.is_empty() {
            return Ok(None);
        }
        affected.sort();
        affected.dedup();
        self.invalidate_ignore_cache(&affected)?;
        Ok(Some(GitIgnoreChanged {
            repository_id: self.descriptor.id.clone(),
            paths: affected,
        }))
    }

    fn invalidate_graphs(&self) -> Result<(), GitRuntimeError> {
        self.graph_sessions
            .lock()
            .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?
            .clear();
        Ok(())
    }

    fn watched_paths(&self) -> Vec<WatchPath> {
        let relative = self
            .service
            .dir()
            .strip_canonical_prefix(self.service.dir_root())
            .expect("repository scope is inside its authorized directory");
        let mut paths = vec![
            WatchPath {
                path: self.service.dir().requested_path().join(relative),
                recursive: true,
            },
            WatchPath {
                path: self.service.dir_root().to_path_buf(),
                recursive: true,
            },
        ];
        {
            let repository = &self.identity;
            paths.push(WatchPath {
                path: repository.git_dir().to_path_buf(),
                recursive: true,
            });
            paths.push(WatchPath {
                path: repository.common_dir().to_path_buf(),
                recursive: true,
            });
            let mut ancestor = self.service.dir_root().parent();
            while let Some(directory) = ancestor {
                if strip_native_prefix(directory, repository.worktree_root()).is_err() {
                    break;
                }
                paths.push(WatchPath {
                    path: directory.join(".gitignore"),
                    recursive: false,
                });
                if directory == repository.worktree_root() {
                    break;
                }
                ancestor = directory.parent();
            }
        }
        paths.extend(
            self.ignore_watch_paths
                .lock()
                .expect("ignore watch paths poisoned")
                .iter()
                .cloned()
                .map(|path| WatchPath {
                    path,
                    recursive: false,
                }),
        );
        minimal_watch_paths(paths)
    }
}

fn minimal_watch_paths(mut paths: Vec<WatchPath>) -> Vec<WatchPath> {
    paths.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then(right.recursive.cmp(&left.recursive))
    });
    let mut watches: Vec<WatchPath> = Vec::new();
    for path in paths {
        // A recursive root already delivers descendant changes. Opening extra watches inside
        // a nested checkout keeps its child directories open and prevents Windows renames.
        if watches.iter().any(|parent| {
            parent == &path
                || (parent.recursive && strip_native_prefix(&path.path, &parent.path).is_ok())
        }) {
            continue;
        }
        watches.push(path);
    }
    watches
}

impl GitWatcher {
    /// Watches just the repository metadata needed by the worktree picker.
    pub(super) async fn start_worktree_watch(
        executor: &Handle,
        repository: GitRepository,
        authorization: Authorization,
        config: Option<Arc<ConfigStore>>,
        notify: impl Fn(bool) + Send + 'static,
    ) -> Option<Self> {
        let (ready, started) = oneshot::channel();
        let mut watcher = Self::default();
        let token = watcher.cancellation.token();
        watcher.tasks.spawn_on(
            watch_worktree_metadata(repository, authorization, config, notify, token, ready),
            executor,
        );
        if matches!(
            tokio::time::timeout(Duration::from_secs(10), started).await,
            Ok(Ok(()))
        ) {
            Some(watcher)
        } else {
            watcher.shutdown().await;
            None
        }
    }

    /// A cancelled subscription cannot reach discovery, start workers or publish updates.
    /// All other watchers must still join before the directory switch returns.
    pub(super) fn cancel_pending_registration(&mut self) -> bool {
        if self
            .discovery_registration
            .as_ref()
            .is_some_and(|registration| registration.cancel_pending())
        {
            self.signal_shutdown();
            return true;
        }
        false
    }

    fn signal_shutdown(&self) {
        // Refresh and fetch share repository locks. Wake both before awaiting either.
        self.cancellation.cancel();
    }

    async fn join(&mut self) {
        while let Some(result) = self.tasks.join_next().await {
            if let Err(error) = result
                && !error.is_cancelled()
            {
                log::warn!("Git watcher failed: {error}");
            }
        }
    }

    pub(super) async fn shutdown(mut self) {
        self.signal_shutdown();
        self.join().await;
    }
}

impl Drop for GitWatcher {
    fn drop(&mut self) {
        self.signal_shutdown();
        self.tasks.abort_all();
    }
}

async fn watch_worktree_metadata(
    repository: GitRepository,
    authorization: Authorization,
    config: Option<Arc<ConfigStore>>,
    notify: impl Fn(bool),
    token: CancellationToken,
    ready: oneshot::Sender<()>,
) {
    let mut changes = config.as_ref().map(|config| config.subscribe_committed());
    let authorized = |changes: &Option<
        tokio::sync::watch::Receiver<ash_config::ResolvedConfigSnapshot>,
    >| {
        !token.is_cancelled()
            && authorization.is_active()
            && changes.as_ref().is_none_or(|changes| {
                changes
                    .borrow()
                    .values
                    .directory_grants
                    .explicit_permissions_for(&authorization.dir().id())
                    .is_some_and(|permissions| {
                        permissions.allows(ash_file_access::Permission::WatchFiles)
                            && permissions.allows(ash_file_access::Permission::InspectRepository)
                    })
            })
    };
    if !authorized(&changes) {
        return;
    }
    let linked_worktrees = repository.common_dir().join("worktrees");
    let paths = [
        (repository.git_dir().join("HEAD"), false),
        (repository.common_dir().join("HEAD"), false),
        (repository.common_dir().join("packed-refs"), false),
        (repository.common_dir().join("refs/heads"), true),
        (repository.common_dir().join("reftable"), true),
        (linked_worktrees.clone(), true),
    ]
    .into_iter()
    .map(|(path, recursive)| WatchPath { path, recursive })
    .collect();
    let Some((watcher, subscriber, registration, receiver)) = tokio::task::block_in_place(|| {
        let watcher = FileWatcher::new()
            .inspect_err(|error| log::warn!("Git worktree watcher failed: {error}"))
            .ok()?;
        let watcher = Arc::new(watcher);
        let (subscriber, receiver) = watcher.add_subscriber();
        let registration = subscriber
            .register_paths(paths)
            .inspect_err(|error| log::warn!("Git worktree subscription failed: {error}"))
            .ok()?;
        Some((watcher, subscriber, registration, receiver))
    }) else {
        return;
    };
    if authorized(&changes) && ready.send(()).is_ok() {
        let mut receiver = DebouncedWatchReceiver::new(receiver, GIT_WATCH_INTERVAL);
        loop {
            tokio::select! {
                biased;
                _ = token.cancelled() => break,
                changed = async { changes.as_mut().expect("configured watcher").changed().await }, if changes.is_some() => {
                    if changed.is_err() || !authorized(&changes) {
                        break;
                    }
                }
                event = receiver.recv() => {
                    let Some(event) = event else { break; };
                    if !authorized(&changes) {
                        break;
                    }
                    // Index writes alone do not change a linked checkout's branch or membership.
                    let index_only = matches!(event, FileWatcherEvent::PathsChanged { paths }
                        if paths.iter().all(|path| {
                            strip_native_prefix(path, &linked_worktrees).is_ok()
                                && path.file_name().is_some_and(|name| name == "index" || name == "index.lock")
                        }));
                    if !index_only {
                        notify(true);
                    }
                }
            }
        }
        if !token.is_cancelled() {
            notify(false);
        }
    }
    tokio::task::block_in_place(|| drop((registration, subscriber, watcher)));
}

async fn run_autofetch(
    runtime: std::sync::Weak<GitRepositoryRuntime>,
    mut changes: tokio::sync::watch::Receiver<ash_config::ResolvedConfigSnapshot>,
    cancellation: CancellationToken,
) {
    let mut policy = changes.borrow_and_update().values.git;
    let mut due = Instant::now();
    loop {
        if cancellation.is_cancelled() {
            return;
        }
        let updated = changes.borrow_and_update().values.git;
        if updated != policy {
            policy = updated;
            due = Instant::now();
        }
        if policy.autofetch != GitAutoFetchMode::Off && Instant::now() >= due {
            let Some(repository) = runtime.upgrade() else {
                return;
            };
            let operation = match policy.autofetch {
                GitAutoFetchMode::Default => crate::git_service::GitRemoteMutation::FetchDefault,
                GitAutoFetchMode::All => crate::git_service::GitRemoteMutation::Fetch,
                GitAutoFetchMode::Off => unreachable!(),
            };
            let result = repository
                .mutate_remote(
                    async |service, token| {
                        service
                            .remote_with_options(
                                operation,
                                ash_git::GitTransportOptions::default(),
                                token,
                            )
                            .await
                    },
                    StatusNotification::BackgroundFetch,
                    &cancellation,
                )
                .await;
            if cancellation.is_cancelled() {
                return;
            }
            if let Err(error) = result {
                log::warn!("Git automatic fetch failed: {error:?}");
            }
            due = Instant::now() + Duration::from_secs(u64::from(policy.autofetch_period));
        }
        let running = tokio::select! {
            biased;
            _ = cancellation.cancelled() => false,
            changed = changes.changed() => changed.is_ok(),
            _ = tokio::time::sleep_until(due.into()), if policy.autofetch != GitAutoFetchMode::Off => true,
        };
        if !running {
            return;
        }
    }
}

async fn watch_repositories(
    runtime: std::sync::Weak<GitRuntime>,
    config: Option<Arc<ConfigStore>>,
    cancellation: CancellationToken,
    watch_dirs: Vec<Authorization>,
    startup: Arc<DiscoveryRegistration>,
) {
    if cancellation.is_cancelled() {
        return;
    }
    let Some(runtime) = runtime.upgrade() else {
        return;
    };
    let backend = if runtime.dirs.iter().all(|(_, authorization)| {
        authorization.dir().requested_path() == authorization.dir().canonical_path()
    }) {
        FileWatcherBackend::Recommended
    } else {
        FileWatcherBackend::Polling {
            interval: ALIASED_PATH_POLL_INTERVAL,
        }
    };
    let watcher = {
        match tokio::task::block_in_place(|| FileWatcher::new_with_backend(backend)) {
            Ok(watcher) => Arc::new(watcher),
            Err(error) => {
                log::warn!("Git discovery watcher failed: {error}");
                return;
            }
        }
    };
    let (subscriber, receiver) = watcher.add_subscriber();
    let mut paths = runtime.discovery_paths(&watch_dirs);
    let Some(subscription) = startup
        .register(|| tokio::task::block_in_place(|| subscriber.register_paths(paths.clone())))
    else {
        return;
    };
    let mut registration = match subscription {
        Ok(registration) => registration,
        Err(error) => {
            log::warn!("Git discovery subscription failed: {error}");
            return;
        }
    };
    let mut receiver = DebouncedWatchReceiver::new(receiver, GIT_WATCH_INTERVAL);
    let mut children = HashMap::<String, (Arc<GitRepositoryRuntime>, GitWatcher)>::new();
    let mut registry_changes = runtime.registry_changed.subscribe();
    // Arm the root subscription before the initial scan, so Git changes during
    // startup are reconciled without holding up authorized file operations.
    enum DiscoveryWake {
        RegistryChanged,
        Files(FileWatcherEvent),
        Stopped,
    }
    loop {
        if cancellation.is_cancelled() {
            break;
        }
        let scan = runtime
            .reconcile_discovery(Discovery::Refresh, &cancellation)
            .await;
        if cancellation.is_cancelled() {
            break;
        }
        if let Err(error) = scan {
            log::warn!("Git repository discovery failed: {error:?}");
        }
        // A later replacement remains pending even if it occurs between reading
        // the current owners and entering the wait below.
        registry_changes.borrow_and_update();
        let repositories = runtime.watched_repositories(&watch_dirs);
        let retired = children
            .extract_if(|id, (owner, _)| {
                !repositories.iter().any(|repository| {
                    &repository.descriptor.id == id && Arc::ptr_eq(owner, repository)
                })
            })
            .map(|(_, (_, watcher))| watcher.shutdown());
        futures::future::join_all(retired).await;
        for repository in repositories {
            if cancellation.is_cancelled() {
                break;
            }
            if children.contains_key(&repository.descriptor.id) {
                continue;
            }
            let watch_authorization = watch_dirs
                .iter()
                .find(|proof| proof.dir().id() == repository.service.dir().id())
                .expect("watched repository has a matching authorization")
                .clone();
            let watcher = repository
                .start_watching(&cancellation, watch_authorization, config.as_deref())
                .await;
            children.insert(repository.descriptor.id.clone(), (repository, watcher));
        }
        if cancellation.is_cancelled() {
            break;
        }
        let next_paths = runtime.discovery_paths(&watch_dirs);
        if next_paths != paths {
            match tokio::task::block_in_place(|| subscriber.register_paths(next_paths.clone())) {
                Ok(next) => {
                    tokio::task::block_in_place(|| registration = next);
                    paths = next_paths;
                }
                Err(error) => {
                    log::warn!("Git discovery watch registration failed: {error}");
                    break;
                }
            }
        }
        let changed = loop {
            let event = tokio::select! {
                biased;
                _ = cancellation.cancelled() => DiscoveryWake::Stopped,
                _ = registry_changes.changed() => DiscoveryWake::RegistryChanged,
                event = receiver.recv() => match event {
                    Some(event) => DiscoveryWake::Files(event),
                    None => DiscoveryWake::Stopped,
                },
            };
            match event {
                DiscoveryWake::RegistryChanged => break true,
                DiscoveryWake::Files(event) if runtime.discovery_invalidated(&event) => break true,
                DiscoveryWake::Files(_) => {}
                DiscoveryWake::Stopped => break false,
            }
        };
        if !changed {
            break;
        }
    }
    tokio::task::block_in_place(|| drop((registration, subscriber, watcher)));
    futures::future::join_all(
        children
            .into_values()
            .map(|(_, watcher)| watcher.shutdown()),
    )
    .await;
}

async fn watch_git(
    runtime: std::sync::Weak<GitRepositoryRuntime>,
    cancellation: CancellationToken,
    watch_authorization: Authorization,
    ready: oneshot::Sender<()>,
) {
    if cancellation.is_cancelled() || !watch_authorization.is_active() {
        return;
    }
    let Some(git_runtime) = runtime.upgrade() else {
        return;
    };
    let backend = if git_runtime.service.dir().requested_path()
        == git_runtime.service.dir().canonical_path()
    {
        FileWatcherBackend::Recommended
    } else {
        FileWatcherBackend::Polling {
            interval: ALIASED_PATH_POLL_INTERVAL,
        }
    };
    let Ok(file_watcher) = tokio::task::block_in_place(|| {
        FileWatcher::new_with_backend_ignoring_directory_metadata(
            backend,
            vec![
                git_runtime.identity.git_dir().to_path_buf(),
                git_runtime.identity.common_dir().to_path_buf(),
            ],
        )
    })
    .inspect_err(|error| log::warn!("Git status watcher failed: {error}")) else {
        return;
    };
    let file_watcher = Arc::new(file_watcher);
    let (subscriber, receiver) = file_watcher.add_subscriber();
    let mut watched_paths = git_runtime.watched_paths();
    let Ok(mut registration) =
        tokio::task::block_in_place(|| subscriber.register_paths(watched_paths.clone()))
            .inspect_err(|error| log::warn!("Git status subscription failed: {error}"))
    else {
        return;
    };
    if cancellation.is_cancelled() || !watch_authorization.is_active() || ready.send(()).is_err() {
        tokio::task::block_in_place(|| drop((registration, subscriber, file_watcher)));
        return;
    }
    // Re-read sources after registering so startup config changes cannot leave missing watches.
    let mut initial = Some(FileWatcherEvent::RescanRequired {
        watched_paths: watched_paths
            .iter()
            .map(|watch| watch.path.clone())
            .collect(),
    });
    drop(git_runtime);
    // Git replaces HEAD and the index separately during a checkout. Collect
    // the burst into one refresh, with a fixed deadline for isolated edits.
    let mut receiver = DebouncedWatchReceiver::new(receiver, GIT_WATCH_INTERVAL);
    // This lease is admitted only after the first scan with registered watches.
    // Cancellation, a failed refresh, or any worker exit retires cached reads.
    let mut coverage = None;
    loop {
        if cancellation.is_cancelled() {
            break;
        }
        let event = if let Some(event) = initial.take() {
            event
        } else {
            tokio::select! {
                biased;
                _ = cancellation.cancelled() => break,
                event = receiver.recv() => {
                    let Some(event) = event else {
                        break;
                    };
                    event
                }
            }
        };
        let Some(git_runtime) = runtime.upgrade() else {
            break;
        };
        let Some(event) = git_runtime.relevant_status_hints(event) else {
            continue;
        };
        let change = match git_runtime
            .ignore_change_for_request(&event, &cancellation)
            .await
        {
            Ok(change) => change,
            error => {
                log::warn!("Unable to refresh Git ignore rules: {error:?}");
                coverage = None;
                continue;
            }
        };
        if cancellation.is_cancelled() || !watch_authorization.is_active() {
            break;
        }
        let next_paths = git_runtime.watched_paths();
        if next_paths != watched_paths {
            match tokio::task::block_in_place(|| subscriber.register_paths(next_paths.clone())) {
                Ok(next_registration) => {
                    tokio::task::block_in_place(|| registration = next_registration);
                    watched_paths = next_paths;
                }
                Err(error) => {
                    log::warn!("Unable to register Git ignore watches: {error}");
                    break;
                }
            }
        }
        if cancellation.is_cancelled() || !watch_authorization.is_active() {
            break;
        }
        // Consumers can edit a newly selected excludesFile as soon as they receive this hint.
        if let Some(change) = change {
            git_runtime.updates.publish_git_ignore_changed(change);
        }
        let refreshed = git_runtime
            .refresh_from_watcher_for_request(&event, &cancellation)
            .await;
        if cancellation.is_cancelled() || !watch_authorization.is_active() {
            break;
        }
        if refreshed.is_ok() {
            if coverage.is_none() {
                let source = cancellation.child_source();
                coverage = Some(source.cancel_on_drop());
                let mut watchers = git_runtime
                    .status_watchers
                    .lock()
                    .expect("Git status watchers");
                watchers.retain(|(token, watch)| {
                    !token.is_cancelled() && watch.ensure_active().is_ok()
                });
                watchers.push((source.token(), watch_authorization.clone()));
            }
        } else {
            coverage = None;
        }
    }
    tokio::task::block_in_place(|| drop((registration, subscriber, file_watcher)));
}

async fn discover_repository_roots(
    authorization: &Authorization,
    options: &GitDiscoveryOptions,
    scans: &mut GitDiscoveryScans,
    cancellation: &CancellationToken,
) -> Result<Vec<PathBuf>, GitRuntimeError> {
    use ash_async_utils::FutureCancellationExt;

    let cancelled = |_| GitRuntimeError::Service(GitServiceError::Cancelled);
    cancellation.check().map_err(cancelled)?;
    const MAX_REPOSITORIES: usize = 512;
    let dir_root = authorization.dir().canonical_path();
    let mut policy = options.clone();
    // The authorized root identifies the scan; dir_id only routes the client's
    // policy to it and must not make an otherwise identical default scan distinct.
    policy.dir_id = None;
    let scan_key = (dir_root.to_path_buf(), policy);
    if let Some(roots) = scans.roots_by_policy.get(&scan_key) {
        return Ok(roots.clone());
    }
    let mut candidates = vec![dir_root.to_path_buf()];
    let mut builder = WalkBuilder::new(dir_root);
    let ignored = options.ignored_folders.clone();
    builder
        .hidden(false)
        .follow_links(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .parents(false)
        .max_depth(if options.max_depth < 0 {
            None
        } else {
            Some(options.max_depth as usize)
        })
        .filter_entry(move |entry| {
            entry.depth() == 0
                || entry.file_name() != ".git"
                    && !ignored
                        .iter()
                        .any(|name| entry.file_name() == name.as_str())
        });
    for entry in builder.build().filter_map(Result::ok) {
        cancellation.check().map_err(cancelled)?;
        if entry.file_type().is_some_and(|kind| kind.is_dir()) && entry.path().join(".git").exists()
        {
            candidates.push(entry.path().to_path_buf());
        }
        if candidates.len() >= MAX_REPOSITORIES {
            break;
        }
    }
    let mut explicit_roots = std::collections::BTreeSet::new();
    for path in &options.scan_repositories {
        cancellation.check().map_err(cancelled)?;
        let path = Path::new(path);
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            dir_root.join(path)
        };
        if let Ok(path) = ash_utils_absolute_path::canonicalize_native(path) {
            if strip_native_prefix(&path, dir_root).is_ok() && path.is_dir() {
                explicit_roots.insert(path.clone());
                candidates.push(path);
            }
        }
    }
    crate::git_service::cancellable(async {
        let client = crate::git_service::current_client();
        let mut candidates = std::collections::VecDeque::from(candidates);
        let mut roots = vec![];
        let mut submodules = 0;
        let mut worktrees = 0;
        while let Some(candidate) = candidates.pop_front() {
            cancellation.check().map_err(cancelled)?;
            let repository = match scans.opened_repositories.entry(candidate.clone()) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    // Dropping an in-flight probe releases its Git process tree on shutdown.
                    let repository = client
                        .open_repository(&candidate)
                        .with_cancellation(cancellation.clone())
                        .await
                        .map_err(cancelled)?;
                    let Ok(repository) = repository else {
                        continue;
                    };
                    entry.insert(repository)
                }
            };
            let root = if strip_native_prefix(repository.worktree_root(), dir_root).is_ok() {
                repository.worktree_root().to_path_buf()
            } else {
                candidate.clone()
            };
            if roots.contains(&root) {
                continue;
            }
            if root != dir_root
                && !explicit_roots.contains(&root)
                && repository.kind() == ash_git::GitRepositoryKind::LinkedWorktree
            {
                if !options.detect_worktrees || worktrees >= options.worktree_limit {
                    continue;
                }
                worktrees += 1;
            }
            if root != dir_root
                && repository.worktree_root().join(".git").is_file()
                && repository.kind() == ash_git::GitRepositoryKind::Standard
                && client
                    .is_submodule(repository)
                    .with_cancellation(cancellation.clone())
                    .await
                    .map_err(cancelled)?
                    .unwrap_or(false)
            {
                if !options.detect_submodules || submodules >= options.submodule_limit {
                    continue;
                }
                submodules += 1;
            }
            roots.push(root);
            if options.detect_submodules {
                for path in client
                    .submodule_paths(repository)
                    .with_cancellation(cancellation.clone())
                    .await
                    .map_err(cancelled)?
                    .unwrap_or_default()
                {
                    if submodules >= options.submodule_limit {
                        break;
                    }
                    if let Ok(path) = ash_utils_absolute_path::canonicalize_native(
                        repository.worktree_root().join(path),
                    ) {
                        if strip_native_prefix(&path, dir_root).is_ok()
                            && path.join(".git").exists()
                        {
                            candidates.push_back(path);
                        }
                    }
                }
            }
            if options.detect_worktrees {
                for worktree in client
                    .worktrees(repository)
                    .with_cancellation(cancellation.clone())
                    .await
                    .map_err(cancelled)?
                    .unwrap_or_default()
                {
                    if worktrees >= options.worktree_limit {
                        break;
                    }
                    if strip_native_prefix(worktree.checkout_root(), dir_root).is_ok()
                        && worktree.checkout_root() != repository.worktree_root()
                    {
                        candidates.push_back(worktree.checkout_root().to_path_buf());
                    }
                }
            }
            if roots.len() >= MAX_REPOSITORIES {
                break;
            }
        }
        roots.sort();
        roots.dedup();
        roots.truncate(MAX_REPOSITORIES);
        cancellation.check().map_err(cancelled)?;
        scans.roots_by_policy.insert(scan_key, roots.clone());
        Ok(roots)
    })
    .await
}

impl crate::git_service::InvocationCancelled for GitRuntimeError {
    fn cancelled() -> Self {
        Self::Service(GitServiceError::Cancelled)
    }
}

fn repository_descriptor(
    dir_id: Option<String>,
    authorization: &Authorization,
    projection_root: &Path,
) -> Result<GitRepositoryDto, GitRuntimeError> {
    let relative = authorization
        .dir()
        .strip_canonical_prefix(projection_root)
        .map_err(|_| GitRuntimeError::Boundary)?;
    let path = wire_path(relative)?;
    let label = projection_root
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Repository")
        .to_string();
    let mut identity = authorization
        .dir()
        .canonical_path()
        .as_os_str()
        .as_encoded_bytes()
        .to_vec();
    identity.push(0);
    identity.extend_from_slice(if path.is_empty() {
        b"."
    } else {
        path.as_bytes()
    });
    let prefix = if let Some(folder_id) = dir_id.as_deref().filter(|id| id.starts_with("session:"))
    {
        identity.push(0);
        identity.extend_from_slice(folder_id.as_bytes());
        SESSION_GIT_REPOSITORY_PREFIX
    } else {
        "repo_"
    };
    let id = format!("{prefix}{:x}", Sha256::digest(identity));
    Ok(GitRepositoryDto {
        parent_path: None,
        id,
        label,
        path,
        dir_id,
    })
}

fn project_graph(
    graph: GitGraph,
    next_cursor: Option<String>,
    status: &GitStatusResult,
    graph_revision: u64,
) -> GitGraphResult {
    GitGraphResult {
        stream_instance_id: status.stream_instance_id.clone(),
        history_revision: status.history_revision,
        graph_revision,
        commits: graph
            .commits()
            .iter()
            .map(|commit| GitCommitSummaryDto {
                object_id: commit.object_id().into(),
                parent_object_ids: commit.parent_object_ids().into(),
                timestamp_seconds: commit.timestamp_seconds(),
                subject: commit.subject().into(),
            })
            .collect(),
        references: project_references(graph.references()),
        remotes: project_remotes(graph.remotes()),
        has_more: graph.has_more(),
        next_cursor,
    }
}

fn project_reference(reference: &ash_git::GitReference) -> GitReferenceDto {
    GitReferenceDto {
        name: reference.name().into(),
        object_id: reference.object_id().into(),
        kind: match reference.kind() {
            GitReferenceKind::LocalBranch => GitReferenceKindDto::LocalBranch,
            GitReferenceKind::RemoteBranch => GitReferenceKindDto::RemoteBranch,
            GitReferenceKind::Tag => GitReferenceKindDto::Tag,
        },
        remote_name: reference.remote_name().map(Into::into),
        current: reference.is_current(),
        commit_details: reference
            .commit_details()
            .map(|commit| GitReferenceCommitDto {
                author_name: commit.author_name.clone(),
                timestamp_seconds: commit.timestamp_seconds,
                subject: commit.subject.clone(),
            }),
    }
}

fn project_references(references: &[ash_git::GitReference]) -> Vec<GitReferenceDto> {
    references.iter().map(project_reference).collect()
}

fn project_remotes(remotes: &[ash_git::GitRemote]) -> Vec<GitRemoteDto> {
    remotes
        .iter()
        .map(|remote| GitRemoteDto {
            name: remote.name().into(),
            identity: remote.identity().map(|identity| GitRepositoryIdentityDto {
                provider: match identity.provider() {
                    GitRemoteProvider::Github => GitRemoteProviderDto::Github,
                    GitRemoteProvider::Gitlab => GitRemoteProviderDto::Gitlab,
                    GitRemoteProvider::Bitbucket => GitRemoteProviderDto::Bitbucket,
                    GitRemoteProvider::Other => GitRemoteProviderDto::Other,
                },
                host: identity.host().into(),
                owner: identity.owner().into(),
                repository: identity.repository().into(),
            }),
        })
        .collect()
}

fn project_status(
    repository_id: String,
    stream_instance_id: StreamInstanceId,
    dir_root: &Path,
    repository: &GitRepository,
    snapshot: GitRepositorySnapshot,
) -> Result<GitStatusResult, GitRuntimeError> {
    let dir_prefix = strip_native_prefix(dir_root, repository.worktree_root())
        .map_err(|_| GitRuntimeError::Boundary)?;
    let mut changes = snapshot
        .changes()
        .iter()
        .filter_map(|change| dir_change(change, dir_prefix))
        .collect::<Result<Vec<_>, _>>()?;
    sort_status_changes(&mut changes);
    Ok(GitStatusResult {
        repository_id,
        stream_instance_id,
        revision: 0,
        history_revision: 0,
        history_change_silent: false,
        path: wire_path(dir_prefix)?,
        head: head(snapshot.head()),
        changes,
        integration: None,
    })
}

pub(super) fn integration_dto(operation: ash_git::GitIntegration) -> GitIntegrationDto {
    match operation {
        ash_git::GitIntegration::Merge => GitIntegrationDto::Merge,
        ash_git::GitIntegration::Rebase => GitIntegrationDto::Rebase,
        ash_git::GitIntegration::CherryPick => GitIntegrationDto::CherryPick,
    }
}

fn structural_index_status(status: GitChangeStatus) -> bool {
    matches!(
        status,
        GitChangeStatus::Added
            | GitChangeStatus::Deleted
            | GitChangeStatus::Renamed
            | GitChangeStatus::Copied
    )
}

fn structural_index_status_dto(status: GitChangeStatusDto) -> bool {
    matches!(
        status,
        GitChangeStatusDto::Added
            | GitChangeStatusDto::Deleted
            | GitChangeStatusDto::Renamed
            | GitChangeStatusDto::Copied
    )
}

fn change_in_paths(change: &GitRepositoryChangeDto, prefix: &Path, paths: &GitPathspecSet) -> bool {
    [Some(change.path.as_str()), change.original_path.as_deref()]
        .into_iter()
        .flatten()
        .any(|path| {
            paths
                .paths()
                .iter()
                .any(|scope| prefix.join(path).starts_with(scope))
        })
}

fn sort_status_changes(changes: &mut [GitRepositoryChangeDto]) {
    // Keep a stable repository order after merging a delta, including Git's
    // separate untracked section, so equivalent full/scoped reads do not notify.
    changes.sort_by(|left, right| {
        let untracked = |change: &GitRepositoryChangeDto| {
            change.worktree_status == GitChangeStatusDto::Untracked
        };
        (untracked(left), &left.path).cmp(&(untracked(right), &right.path))
    });
}

fn new_stream_instance_id() -> Result<StreamInstanceId, GitRuntimeError> {
    use std::fmt::Write as _;

    let mut random = [0_u8; 16];
    getrandom::getrandom(&mut random)
        .map_err(|_| GitRuntimeError::Service(GitServiceError::Runtime))?;
    let mut value = String::with_capacity("git_".len() + random.len() * 2);
    value.push_str("git_");
    for byte in random {
        write!(value, "{byte:02x}").expect("writing to a String cannot fail");
    }
    Ok(StreamInstanceId::new(value).expect("generated Git stream instance ID is non-empty"))
}

pub(super) fn head(head: &GitHead) -> GitHeadDto {
    match head {
        GitHead::Branch {
            name,
            object_id,
            upstream,
        } => GitHeadDto::Branch {
            name: name.clone(),
            object_id: object_id.clone(),
            upstream: upstream.as_ref().map(|upstream| GitUpstreamDto {
                name: upstream.name().into(),
                object_id: None,
                ahead: upstream.ahead(),
                behind: upstream.behind(),
            }),
        },
        GitHead::Detached { object_id } => GitHeadDto::Detached {
            object_id: object_id.clone(),
        },
        GitHead::Unborn { name } => GitHeadDto::Unborn { name: name.clone() },
    }
}

fn dir_change(
    change: &GitRepositoryChange,
    dir_prefix: &Path,
) -> Option<Result<GitRepositoryChangeDto, GitRuntimeError>> {
    let path = change.path().strip_prefix(dir_prefix).ok()?;
    Some((|| {
        Ok(GitRepositoryChangeDto {
            path: wire_path(path)?,
            original_path: change
                .original_path()
                .and_then(|path| path.strip_prefix(dir_prefix).ok())
                .map(wire_path)
                .transpose()?,
            index_status: change_status(change.index_status()),
            worktree_status: change_status(change.worktree_status()),
            conflicted: change.is_conflicted(),
            submodule: submodule(change.submodule()),
        })
    })())
}

fn dir_commit_change(
    change: &GitCommitChange,
    dir_prefix: &Path,
) -> Option<Result<GitCommitChangeDto, GitRuntimeError>> {
    let path = change.path().strip_prefix(dir_prefix).ok()?;
    Some((|| {
        Ok(GitCommitChangeDto {
            path: wire_path(path)?,
            original_path: change
                .original_path()
                .and_then(|path| path.strip_prefix(dir_prefix).ok())
                .map(wire_path)
                .transpose()?,
            status: change_status(change.status()),
        })
    })())
}

fn change_status(status: GitChangeStatus) -> GitChangeStatusDto {
    match status {
        GitChangeStatus::Unmodified => GitChangeStatusDto::Unmodified,
        GitChangeStatus::Modified => GitChangeStatusDto::Modified,
        GitChangeStatus::Added => GitChangeStatusDto::Added,
        GitChangeStatus::Deleted => GitChangeStatusDto::Deleted,
        GitChangeStatus::Renamed => GitChangeStatusDto::Renamed,
        GitChangeStatus::Copied => GitChangeStatusDto::Copied,
        GitChangeStatus::TypeChanged => GitChangeStatusDto::TypeChanged,
        GitChangeStatus::Unmerged => GitChangeStatusDto::Unmerged,
        GitChangeStatus::Untracked => GitChangeStatusDto::Untracked,
        GitChangeStatus::Ignored => GitChangeStatusDto::Ignored,
    }
}

fn commit_file_content(content: Option<&[u8]>) -> GitCommitFileContentDto {
    match content {
        None => GitCommitFileContentDto::Missing,
        Some(content) if content.contains(&0) => GitCommitFileContentDto::Binary {
            data: Some(base64::engine::general_purpose::STANDARD.encode(content)),
        },
        Some(content) => match std::str::from_utf8(content) {
            Ok(text) => GitCommitFileContentDto::Text { text: text.into() },
            Err(_) => GitCommitFileContentDto::Binary {
                data: Some(base64::engine::general_purpose::STANDARD.encode(content)),
            },
        },
    }
}

fn submodule(state: ash_git::GitSubmoduleState) -> GitSubmoduleStateDto {
    GitSubmoduleStateDto {
        is_submodule: state.is_submodule(),
        commit_changed: state.commit_changed(),
        tracked_changes: state.tracked_changes(),
        untracked_changes: state.untracked_changes(),
    }
}

fn wire_path(path: &Path) -> Result<String, GitRuntimeError> {
    path.to_str()
        .map(|path| path.replace('\\', "/"))
        .ok_or(GitRuntimeError::Boundary)
}

#[cfg(test)]
#[path = "git_runtime_tests.rs"]
mod tests;

// Watcher publication and single-file observations use this lease.
// Both disable optional index writes; explicit refreshes and mutations retain the exclusive lease,
// so two independently captured status snapshots cannot publish out of order.
async fn lock_repository_read<'a>(
    lock: &'a ash_git::RepositoryOperationLock,
    cancellation: Option<&CancellationToken>,
) -> Result<ash_git::RepositoryReadGuard<'a>, GitServiceError> {
    acquire_repository_lock(lock.read(), cancellation).await
}

async fn lock_operation_for_request<'a>(
    lock: &'a ash_git::RepositoryOperationLock,
    cancellation: &CancellationToken,
) -> Result<ash_git::RepositoryOperationGuard<'a>, GitServiceError> {
    acquire_repository_lock(lock.lock(), Some(cancellation)).await
}

async fn lock_current_operation(
    lock: &ash_git::RepositoryOperationLock,
) -> Result<ash_git::RepositoryOperationGuard<'_>, GitServiceError> {
    acquire_repository_lock(
        lock.lock(),
        crate::git_service::invocation_cancellation().as_ref(),
    )
    .await
}

async fn acquire_repository_lock<G>(
    lock: impl Future<Output = std::io::Result<G>>,
    cancellation: Option<&CancellationToken>,
) -> Result<G, GitServiceError> {
    ash_otel::measure_current_async("git.repository_lock", async {
        let acquired = match cancellation {
            Some(token) => tokio::select! {
                biased;
                _ = token.cancelled() => return Err(GitServiceError::Cancelled),
                result = lock => result,
            },
            None => lock.await,
        };
        acquired.map_err(|_| GitServiceError::Runtime)
    })
    .await
}
