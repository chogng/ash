use super::AppServer;
use super::ConnectionState;
use super::RpcError;
use super::core_error;
use super::git_turn_changes_runtime::GitTurnChangesRuntime;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::storage::ManagedWorktreeDto;
use ash_app_server_protocol::protocol::storage::StorageOverview;
use ash_app_server_protocol::protocol::storage::StorageOverviewParams;
use ash_app_server_protocol::protocol::storage::StorageWorktree;
use ash_app_server_protocol::protocol::storage::StorageWorktreeCleanupParams;
use ash_app_server_protocol::protocol::storage::StorageWorktreeConfigureParams;
use ash_app_server_protocol::protocol::storage::StorageWorktrees;
use ash_app_server_protocol::protocol::storage::WorktreePreferencesDto;
use ash_app_server_protocol::protocol::storage::{
    StorageDiscardDirectoryParams, StorageRetainedDirectories, StorageRetainedDirectoriesParams,
};
use ash_async_utils::CancellationToken;
use ash_config::{
    ConfigCommandRequest, ConfigRevision, PreferencesUpdate, UserConfigCommand, WorktreePreferences,
};
use ash_file_access::Dir;
use ash_protocol::HookEvent;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionStatus;
use ash_protocol::ThreadStatus;
use ash_utils_path::strip_native_prefix;
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use worktree::ManagedDirOwner;
use worktree::WorktreeManager;

#[cfg(test)]
#[path = "storage_overview_tests.rs"]
mod tests;

impl AppServer {
    pub(super) async fn storage_overview(
        &self,
        connection: &ConnectionState,
        params: StorageOverviewParams,
        cancellation: &CancellationToken,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        if [
            &params.project_files_root,
            &params.desktop_root,
            &params.workbench_state_path,
            &params.artifact_root,
        ]
        .into_iter()
        .flatten()
        .any(|root| {
            let path = Path::new(root);
            let value = path.as_os_str().as_encoded_bytes();
            !path.is_absolute() || value.len() > 32_768 || value.contains(&0)
        }) {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let state = self
            .environment_state
            .runtime()
            .ok_or_else(storage_unavailable)?;
        let (_, _, manager) = self.worktree_storage_settings(state.profile_root())?;
        let watching = match params.workbench_state_path.as_deref() {
            Some(ignored) => {
                super::storage_watch::subscribe(
                    self.executor(),
                    connection,
                    state.profile_root(),
                    &manager.settings().root,
                    &params,
                    Path::new(ignored),
                    cancellation,
                )
                .await
            }
            None => false,
        };
        let candidates = self
            .managed_storage_worktrees(&manager, cancellation)
            .await?
            .into_iter()
            .filter_map(|item| {
                Some(StorageWorktree {
                    title: item.title,
                    identity: item.cleanup?,
                    size_bytes: None,
                })
            })
            .collect();
        let mut overview = measure(
            state.profile_root(),
            state.database_path(),
            &manager.settings().root,
            &params,
            candidates,
            cancellation,
        )?;
        overview.watching = watching;
        overview.worktrees.sort_by(|left, right| {
            right
                .size_bytes
                .cmp(&left.size_bytes)
                .then_with(|| left.title.cmp(&right.title))
        });
        result(&overview)
    }

    pub(super) fn worktree_storage_settings(
        &self,
        profile: &Path,
    ) -> Result<(ConfigRevision, WorktreePreferences, WorktreeManager), RpcError> {
        let snapshot = self
            .config
            .as_ref()
            .ok_or_else(storage_unavailable)?
            .read_snapshot()?;
        let preferences = WorktreePreferences::from_desktop(&snapshot.values.desktop)?;
        let mut settings = worktree::WorktreeSettings::defaults(profile);
        if let Some(root) = &preferences.root {
            settings.root.clone_from(root);
        }
        Ok((
            snapshot.revision,
            preferences,
            WorktreeManager::new(settings),
        ))
    }

    pub(super) async fn storage_worktrees(
        &self,
        connection: &ConnectionState,
        cancellation: &CancellationToken,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        let state = self
            .environment_state
            .runtime()
            .ok_or_else(storage_unavailable)?;
        let profile = state.profile_root();
        let (revision, preferences, manager) = self.worktree_storage_settings(profile)?;
        result(&StorageWorktrees {
            revision: revision.get(),
            default_root: worktree::WorktreeSettings::defaults(profile)
                .root
                .to_string_lossy()
                .into_owned(),
            preferences: WorktreePreferencesDto {
                root: preferences
                    .root
                    .map(|path| path.to_string_lossy().into_owned()),
                fetch_before_create: preferences.fetch_before_create,
                auto_cleanup_enabled: preferences.auto_cleanup_enabled,
                keep_count: preferences.keep_count,
                confirm_delete: preferences.confirm_delete,
            },
            items: self
                .managed_storage_worktrees(&manager, cancellation)
                .await?,
        })
    }

    pub(super) fn configure_storage_worktrees(
        &self,
        connection: &ConnectionState,
        params: StorageWorktreeConfigureParams,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        let state = self
            .environment_state
            .runtime()
            .ok_or_else(storage_unavailable)?;
        let profile = state.profile_root();
        let _lease = worktree::lock_worktree_root_change(profile).map_err(storage_error)?;
        let (_, _, manager) = self.worktree_storage_settings(profile)?;
        let input = params.preferences;
        let root = input
            .root
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(PathBuf::from);
        if root
            .as_ref()
            .is_some_and(|path| !path.is_absolute() || path.to_string_lossy().contains('\0'))
            || input.keep_count == 0
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let default_root = worktree::WorktreeSettings::defaults(profile).root;
        let current = &manager.settings().root;
        if root.as_ref().unwrap_or(&default_root) != current
            && root_has_checkouts(current).map_err(storage_error)?
        {
            return Err(storage_error(
                "Remove managed worktrees before changing their root",
            ));
        }
        let config = self.config.as_ref().ok_or_else(storage_unavailable)?;
        config.apply(ConfigCommandRequest {
            command_id: params.command_id,
            expected_revision: ConfigRevision::new(params.expected_revision),
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                worktrees: Some(WorktreePreferences {
                    root,
                    fetch_before_create: input.fetch_before_create,
                    auto_cleanup_enabled: input.auto_cleanup_enabled,
                    keep_count: input.keep_count,
                    confirm_delete: input.confirm_delete,
                }),
                ..Default::default()
            }),
        })?;
        result(&())
    }

    async fn managed_storage_worktrees(
        &self,
        manager: &WorktreeManager,
        cancellation: &CancellationToken,
    ) -> Result<Vec<ManagedWorktreeDto>, RpcError> {
        let mut items = Vec::new();
        let mut seen = HashSet::new();
        for session in self.threads.list_sessions().await.map_err(core_error)? {
            check_cancelled(cancellation)?;
            let Some(SessionExecutionTarget::Local { root }) = session.execution_target else {
                continue;
            };
            let Ok(source) = Dir::open_local(root) else {
                continue;
            };
            let switched = manager.for_session_directory(source.id().as_str());
            for thread in session.threads {
                let owner = ManagedDirOwner::Thread {
                    thread_id: thread.thread_id.to_string(),
                };
                for checkout in [
                    switched.existing_git_checkout(&owner),
                    manager.existing_git_checkout(&owner),
                ]
                .into_iter()
                .flatten()
                {
                    if !seen.insert(checkout.clone()) {
                        continue;
                    }
                    let checkout_root = checkout.to_string_lossy().into_owned();
                    let active = session.status != SessionStatus::Archived
                        || thread.status != ThreadStatus::Archived;
                    let cleanup = if active {
                        None
                    } else {
                        let record = self
                            .threads
                            .thread_catalog_record(&thread.thread_id)
                            .await
                            .map_err(core_error)?;
                        Some(StorageWorktreeCleanupParams {
                            session_id: session.session_id.clone(),
                            thread_id: thread.thread_id.clone(),
                            expected_sequence: record.sequence,
                            checkout_root: checkout_root.clone(),
                        })
                    };
                    items.push(ManagedWorktreeDto {
                        title: thread.title.clone(),
                        checkout_root,
                        active,
                        cleanup,
                    });
                }
            }
        }
        if let Ok(entries) = fs::read_dir(manager.settings().root.join("manual")) {
            for entry in entries.flatten() {
                check_cancelled(cancellation)?;
                let checkout = entry.path();
                if entry.file_type().is_ok_and(|kind| kind.is_dir())
                    && checkout.join(".git").is_file()
                {
                    items.push(ManagedWorktreeDto {
                        title: entry.file_name().to_string_lossy().into_owned(),
                        checkout_root: checkout.to_string_lossy().into_owned(),
                        active: false,
                        cleanup: None,
                    });
                }
            }
        }
        items.sort_by(|left, right| {
            left.title
                .cmp(&right.title)
                .then_with(|| left.checkout_root.cmp(&right.checkout_root))
        });
        Ok(items)
    }

    pub(super) async fn storage_retained_directories(
        &self,
        connection: &ConnectionState,
        params: StorageRetainedDirectoriesParams,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        let items = self
            .retained_directories(&params.session_ids)
            .await
            .map_err(storage_error)?;
        result(&StorageRetainedDirectories { items })
    }

    pub(super) async fn storage_discard_directory(
        &self,
        connection: &ConnectionState,
        params: StorageDiscardDirectoryParams,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        if !params.confirmed
            || !Path::new(&params.path).is_absolute()
            || params.path.len() > 32768
            || params.path.contains('\0')
            || params.expected_revision.len() != 64
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if let core_api::HookEventDecision::Deny { reason } = self
            .emit_hook_event(&core_api::HookEventRequest {
                event: HookEvent::WorktreeRemove,
                scope: core_api::HookEventScope::User,
                subject: Some(params.path.clone()),
                tool_name: None,
            })
            .await?
        {
            return Err(core_error(core_api::CoreError::Policy(reason)));
        }
        // Resolve from the profile inventory after the hook, never from a supplied file path.
        self.discard_directory(&params)
            .await
            .map_err(storage_error)?;
        result(&())
    }

    pub(super) async fn storage_worktree_cleanup(
        &self,
        connection: &ConnectionState,
        params: StorageWorktreeCleanupParams,
    ) -> Result<serde_json::Value, RpcError> {
        require_local_storage(connection)?;
        let checkout = Path::new(&params.checkout_root);
        if !checkout.is_absolute()
            || params.checkout_root.len() > 32_768
            || params.checkout_root.contains('\0')
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        self.validate_archived_worktree(&params)
            .await
            .map_err(core_error)?;
        let runtime = self
            .git_turn_changes
            .as_ref()
            .ok_or_else(storage_unavailable)?;
        runtime
            .require_session_publications_settled(&params.session_id)
            .await
            .map_err(storage_error)?;
        if let core_api::HookEventDecision::Deny { reason } = self
            .emit_hook_event(&core_api::HookEventRequest {
                event: HookEvent::WorktreeRemove,
                scope: core_api::HookEventScope::User,
                subject: Some(params.checkout_root.clone()),
                tool_name: None,
            })
            .await?
        {
            return Err(core_error(core_api::CoreError::Policy(reason)));
        }
        self.remove_authorized_worktree(runtime, &params).await?;
        result(&())
    }

    async fn remove_authorized_worktree(
        &self,
        runtime: &GitTurnChangesRuntime,
        params: &StorageWorktreeCleanupParams,
    ) -> Result<(), RpcError> {
        // Hooks may take time. Recheck the catalog while holding the same permit as restore.
        self.threads
            .with_session_lifecycle(&params.session_id, async || {
                self.validate_archived_worktree(params).await?;
                runtime
                    .require_session_publications_settled(&params.session_id)
                    .await
                    .map_err(core_api::CoreError::Execution)?;
                runtime
                    .cleanup_archived_worktree(&params.thread_id, Path::new(&params.checkout_root))
                    .await
                    .map_err(core_api::CoreError::Execution)
            })
            .await
            .map_err(core_error)
    }

    async fn validate_archived_worktree(
        &self,
        params: &StorageWorktreeCleanupParams,
    ) -> Result<(), core_api::CoreError> {
        let session = self
            .threads
            .read_session_catalog(&params.session_id)
            .await?;
        let record = self
            .threads
            .thread_catalog_record(&params.thread_id)
            .await?;
        if !session.is_some_and(|session| session.status == SessionStatus::Archived)
            || record.session_id != params.session_id
            || record.thread.status != ThreadStatus::Archived
            || record.sequence != params.expected_sequence
        {
            return Err(core_api::CoreError::CommandConflict);
        }
        Ok(())
    }
}

fn measure(
    profile: &Path,
    database: &Path,
    worktrees: &Path,
    params: &StorageOverviewParams,
    mut candidates: Vec<StorageWorktree>,
    cancellation: &CancellationToken,
) -> Result<StorageOverview, RpcError> {
    let profile = ash_utils_absolute_path::canonicalize_native(profile).map_err(storage_error)?;
    let database_name = database.file_name().unwrap_or_default().to_string_lossy();
    let session_entries = [
        database_name.to_string(),
        format!("{database_name}-wal"),
        format!("{database_name}-shm"),
        "attachments".to_owned(),
    ];
    let mut overview = StorageOverview {
        profile_root: profile.to_string_lossy().into_owned(),
        worktree_root: worktrees.to_string_lossy().into_owned(),
        worktree_bytes: 0,
        session_bytes: 0,
        project_files_bytes: 0,
        other_bytes: 0,
        watching: false,
        desktop_bytes: None,
        artifact_bytes: None,
        complete: true,
        worktrees: Vec::new(),
    };
    let worktrees = match ash_utils_absolute_path::canonicalize_native(worktrees) {
        Ok(root) if strip_native_prefix(&profile, &root).is_err() => Some(root),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        _ => {
            overview.complete = false;
            None
        }
    };
    let mut resolve_directory =
        |root: Option<&str>| match ash_utils_absolute_path::canonicalize_native(Path::new(root?)) {
            Ok(path) if path.is_dir() => Some(path),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            _ => {
                overview.complete = false;
                None
            }
        };
    let project_files = resolve_directory(params.project_files_root.as_deref());
    let desktop = resolve_directory(params.desktop_root.as_deref());
    let artifacts = resolve_directory(params.artifact_root.as_deref());
    if let Some(root) = &project_files {
        // A containing folder must leave the existing worktree and session roots in their own buckets.
        let excluded = worktrees
            .iter()
            .cloned()
            .chain(session_entries.iter().map(|name| profile.join(name)))
            .filter(|path| strip_native_prefix(path, root).is_ok())
            .collect();
        overview.project_files_bytes =
            directory_bytes(root, &excluded, cancellation, &mut overview.complete)?;
    }
    if let Some(root) = &worktrees {
        overview.worktree_root = root.to_string_lossy().into_owned();
        let project_exclusion: HashSet<_> = project_files
            .iter()
            .filter(|path| {
                strip_native_prefix(path, root).is_ok_and(|suffix| !suffix.as_os_str().is_empty())
            })
            .cloned()
            .collect();
        let mut measured = HashSet::new();
        candidates.retain(|candidate| {
            strip_native_prefix(Path::new(&candidate.identity.checkout_root), root).is_ok()
        });
        for candidate in &mut candidates {
            let checkout = PathBuf::from(&candidate.identity.checkout_root);
            if !measured.insert(checkout.clone()) {
                continue;
            }
            let mut complete = true;
            let bytes = directory_bytes(&checkout, &HashSet::new(), cancellation, &mut complete)?;
            // The cleanup inventory still reports the full checkout size when it contains copies.
            overview.worktree_bytes += if project_exclusion.iter().any(|path| {
                strip_native_prefix(path, &checkout).is_ok()
                    || strip_native_prefix(&checkout, path).is_ok()
            }) {
                directory_bytes(
                    &checkout,
                    &project_exclusion,
                    cancellation,
                    &mut overview.complete,
                )?
            } else {
                bytes
            };
            overview.complete &= complete;
            candidate.size_bytes = complete.then_some(bytes);
        }
        measured.extend(project_exclusion);
        overview.worktree_bytes +=
            directory_bytes(root, &measured, cancellation, &mut overview.complete)?;
        overview.worktrees = candidates;
    }

    let worktree_exclusion = worktrees.into_iter().collect::<HashSet<_>>();
    let mut storage_exclusions = worktree_exclusion.clone();
    storage_exclusions.extend(project_files.iter().cloned());
    // Project copies and worktrees own any library below them. Exclude the
    // library from both remaining scans instead of subtracting an estimate later.
    let artifacts = artifacts.filter(|path| {
        !storage_exclusions
            .iter()
            .any(|root| strip_native_prefix(path, root).is_ok())
    });
    if let Some(library) = &artifacts {
        let mut excluded = storage_exclusions.clone();
        if strip_native_prefix(&profile, library).is_ok() {
            excluded.insert(profile.clone());
        }
        overview.artifact_bytes = Some(directory_bytes(
            library,
            &excluded,
            cancellation,
            &mut overview.complete,
        )?);
    }
    if let Some(root) = desktop {
        let mut excluded = storage_exclusions.clone();
        excluded.insert(profile.clone());
        excluded.extend(artifacts.iter().cloned());
        overview.desktop_bytes = Some(directory_bytes(
            &root,
            &excluded,
            cancellation,
            &mut overview.complete,
        )?);
    } else if params.desktop_root.is_some() {
        overview.complete = false;
    }
    storage_exclusions
        .extend(artifacts.filter(|path| strip_native_prefix(&profile, path).is_err()));
    let entries = fs::read_dir(&profile).map_err(storage_error)?;
    for entry in entries {
        let Ok(entry) = entry else {
            overview.complete = false;
            continue;
        };
        let path = entry.path();
        let is_session = session_entries
            .iter()
            .any(|name| entry.file_name() == name.as_str());
        let exclusions = if is_session
            && project_files
                .as_ref()
                .is_some_and(|root| strip_native_prefix(&path, root).is_ok())
        {
            &worktree_exclusion
        } else {
            &storage_exclusions
        };
        let bytes = directory_bytes(&path, exclusions, cancellation, &mut overview.complete)?;
        if is_session {
            overview.session_bytes += bytes;
        } else {
            overview.other_bytes += bytes;
        }
    }
    Ok(overview)
}

fn directory_bytes(
    root: &Path,
    excluded: &HashSet<PathBuf>,
    cancellation: &CancellationToken,
    complete: &mut bool,
) -> Result<u64, RpcError> {
    if excluded
        .iter()
        .any(|path| strip_native_prefix(root, path).is_ok())
    {
        return Ok(0);
    }
    let mut paths = vec![root.to_path_buf()];
    let mut bytes = 0_u64;
    while let Some(path) = paths.pop() {
        check_cancelled(cancellation)?;
        if excluded.contains(&path) {
            continue;
        }
        match fs::symlink_metadata(&path) {
            Ok(metadata) if is_link(&metadata) => {}
            Ok(metadata) if metadata.is_file() => bytes += metadata.len(),
            Ok(metadata) if metadata.is_dir() => match fs::read_dir(path) {
                Ok(entries) => {
                    for entry in entries {
                        check_cancelled(cancellation)?;
                        match entry {
                            Ok(entry) => paths.push(entry.path()),
                            Err(_) => *complete = false,
                        }
                    }
                }
                Err(_) => *complete = false,
            },
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => *complete = false,
        }
    }
    Ok(bytes)
}

fn check_cancelled(cancellation: &CancellationToken) -> Result<(), RpcError> {
    if cancellation.is_cancelled() {
        return Err(RpcError::new(-32800, AppServerErrorName::RequestCancelled));
    }
    Ok(())
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions and other reparse points may cross the measured roots.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

fn require_local_storage(connection: &ConnectionState) -> Result<(), RpcError> {
    if connection.allows_local_media() {
        Ok(())
    } else {
        Err(RpcError::new(
            -32073,
            AppServerErrorName::PermissionRequired,
        ))
    }
}

// Changing the root must not strand bindings that the next App Server would no longer recover.
fn root_has_checkouts(root: &Path) -> io::Result<bool> {
    fn directories(root: &Path) -> io::Result<Vec<PathBuf>> {
        let entries = match fs::read_dir(root) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut paths = Vec::new();
        for entry in entries {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                paths.push(entry.path());
            }
        }
        Ok(paths)
    }

    if !directories(&root.join("manual"))?.is_empty() {
        return Ok(true);
    }
    let mut roots = directories(&root.join("session-directories"))?;
    roots.push(root.to_path_buf());
    for root in roots {
        for bucket in directories(&root)? {
            if bucket
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.len() == 4 && name.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                && !directories(&bucket)?.is_empty()
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn storage_unavailable() -> RpcError {
    storage_error("local profile unavailable")
}

fn storage_error(error: impl std::fmt::Display) -> RpcError {
    core_error(core_api::CoreError::Execution(error.to_string()))
}
