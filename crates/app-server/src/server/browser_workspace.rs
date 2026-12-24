//! Listener-owned Web workspace capabilities, independent of cached Desktop directory runtimes.

use super::AppServer;
use super::environment_runtime::EnvironmentRuntimeError;
use super::fs_watcher::FileSystemWatcher;
use ash_app_server_protocol::WebWorkspaceFolder;
use ash_app_server_protocol::WebWorkspaceState;
use ash_app_server_protocol::protocol::fs::FsDirectoryTarget;
use ash_app_server_protocol::protocol::fs::FsResolvePathResult;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::PathAccessPolicy;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_file_system::ExactFileSystem;
use ash_file_system::FileSystem;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

const CONFIGURATION_ROUTE: &str = "web-workspace-configuration";

pub(crate) struct WebWorkspaceRollback {
    dirs: Vec<(String, Grant)>,
    authority_revision: Option<ash_config::ConfigRevision>,
    configuration: Option<ConfigurationRollback>,
}

impl Drop for WebWorkspaceRollback {
    fn drop(&mut self) {
        for (_, grant) in &self.dirs {
            grant.revoke();
        }
    }
}

struct ConfigurationRollback {
    path: PathBuf,
    grant: Grant,
}

impl Drop for ConfigurationRollback {
    fn drop(&mut self) {
        self.grant.revoke();
    }
}

pub(super) struct ConfigurationFile {
    path: PathBuf,
    grant: Grant,
    files: Arc<dyn FileSystem>,
    _watcher: Option<FileSystemWatcher>,
    authority: Option<Arc<ash_config::ConfigStore>>,
}

impl ConfigurationFile {
    pub(super) fn reconcile(
        executor: &tokio::runtime::Handle,
        slot: &std::sync::RwLock<Option<Self>>,
        config: &ash_config::ResolvedConfig,
        updates: &Arc<super::update_broker::UpdateBroker>,
    ) -> Result<(), EnvironmentRuntimeError> {
        let mut slot = slot
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(file) = slot.as_ref() else {
            return Ok(());
        };
        if !file.grant.is_active() {
            // An observed revocation is final for this exact-file proof, including when its
            // restricting Config entry is later forgotten before another request arrives.
            *slot = None;
            return Ok(());
        }
        let permissions = match file.grant.source() {
            GrantSource::HostConfiguration | GrantSource::ExplicitUser => {
                config.directory_grants.restrict_issued_grant(&file.grant)
            }
            GrantSource::OrganizationPolicy => return Ok(()),
        };
        if file.grant.permissions() == &permissions {
            return Ok(());
        }
        // Revoke the old operation handles first, including a removed-root configuration whose
        // narrower lease deliberately survived Workspace removal. User revocation still wins.
        file.grant.revoke();
        if !permissions.allows(Permission::ReadFiles)
            || !permissions.allows(Permission::BrowseFiles)
        {
            *slot = None;
            return Ok(());
        }
        let grant =
            Grant::for_environment(file.grant.dir().clone(), file.grant.source(), permissions)
                .with_path_policy(file.grant.path_policy().clone());
        let next = Self::open(
            executor,
            file.path.clone(),
            grant,
            updates,
            file.authority.clone(),
        )?;
        *slot = Some(next);
        Ok(())
    }

    fn open(
        executor: &tokio::runtime::Handle,
        path: PathBuf,
        grant: Grant,
        updates: &Arc<super::update_broker::UpdateBroker>,
        authority: Option<Arc<ash_config::ConfigStore>>,
    ) -> Result<Self, EnvironmentRuntimeError> {
        let relative = grant
            .dir()
            .project_observed_path(&path)
            .ok_or(EnvironmentRuntimeError::PermissionRequired)?;
        let files = Arc::new(
            ExactFileSystem::new(grant.clone(), &relative)
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
        );
        let watcher = if grant.permissions().allows(Permission::WatchFiles) {
            Some(
                FileSystemWatcher::start_for_file(
                    executor,
                    grant.clone(),
                    Arc::clone(updates),
                    CONFIGURATION_ROUTE.into(),
                    relative,
                    authority.clone(),
                )
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
            )
        } else {
            None
        };
        Ok(Self {
            path,
            grant,
            files,
            _watcher: watcher,
            authority,
        })
    }
}

impl Drop for ConfigurationFile {
    fn drop(&mut self) {
        self.grant.revoke();
    }
}

fn independent_grant(source: &Grant) -> Grant {
    Grant::for_environment(
        source.dir().clone(),
        source.source(),
        source.permissions().clone(),
    )
    .with_path_policy(source.path_policy().clone())
}

impl AppServer {
    pub(crate) fn snapshot_web_workspace(
        &self,
    ) -> Result<WebWorkspaceRollback, EnvironmentRuntimeError> {
        let authority_revision = self
            .config
            .as_ref()
            .map(|store| store.read_snapshot().map(|snapshot| snapshot.revision))
            .transpose()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut dirs: Vec<_> = runtime
            .dirs
            .iter()
            .filter(|(_, dir)| dir.grant.is_active())
            .map(|(id, dir)| (id.clone(), independent_grant(&dir.grant)))
            .collect();
        dirs.sort_by_key(|(_, grant)| {
            !runtime
                .selected_grant
                .as_ref()
                .is_some_and(|selected| selected.dir() == grant.dir())
        });
        drop(runtime);
        let configuration = self
            .web_configuration
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let configuration = configuration
            .as_ref()
            .filter(|file| file.grant.is_active())
            .map(|file| ConfigurationRollback {
                path: file.path.clone(),
                grant: independent_grant(&file.grant),
            });
        Ok(WebWorkspaceRollback {
            dirs,
            authority_revision,
            configuration,
        })
    }

    pub(crate) async fn restore_web_workspace(
        &self,
        snapshot: &mut WebWorkspaceRollback,
    ) -> Result<(), EnvironmentRuntimeError> {
        let dirs = snapshot
            .dirs
            .iter()
            .map(|(id, grant)| {
                self.refresh_web_rollback_grant(grant, snapshot.authority_revision)
                    .map(|grant| (id.clone(), grant))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let configuration = snapshot
            .configuration
            .as_ref()
            .map(|file| {
                let grant =
                    self.refresh_web_rollback_grant(&file.grant, snapshot.authority_revision)?;
                if grant.authorize(Permission::ReadFiles).is_err() {
                    return Ok(None);
                }
                ConfigurationFile::open(
                    self.executor(),
                    file.path.clone(),
                    grant,
                    &self.updates,
                    self.config.clone(),
                )
                .map(Some)
            })
            .transpose()?
            .flatten();
        self.activate_local_dirs(dirs).await?;
        *self
            .web_configuration
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = configuration;
        Ok(())
    }

    fn refresh_web_rollback_grant(
        &self,
        previous: &Grant,
        authority_revision: Option<ash_config::ConfigRevision>,
    ) -> Result<Grant, EnvironmentRuntimeError> {
        previous
            .dir()
            .directory()
            .ensure_current()
            .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
        if previous.source() == GrantSource::HostConfiguration
            && self
                .local_environment_host
                .as_ref()
                .is_some_and(|host| host.grants.is_web_session())
        {
            let snapshot = self
                .config
                .as_ref()
                .ok_or(EnvironmentRuntimeError::Unavailable)?
                .read_snapshot()
                .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
            let mut permissions = snapshot
                .values
                .directory_grants
                .restrict_issued_grant(previous);
            // A detached proof cannot observe an intervening restrict-then-forget. After any
            // authority change, absence is no evidence that its original write consent survived.
            if authority_revision != Some(snapshot.revision)
                && snapshot
                    .values
                    .directory_grants
                    .explicit_permissions_for(&previous.dir().id())
                    .is_none()
            {
                let inspection = ash_file_access::Permissions::inspection();
                permissions = Permissions::new(
                    permissions
                        .entries()
                        .filter(|permission| inspection.allows(*permission)),
                );
            }
            return Ok(Grant::for_environment(
                previous.dir().clone(),
                previous.source(),
                permissions,
            )
            .with_path_policy(previous.path_policy().clone()));
        }
        if previous.source() != GrantSource::ExplicitUser {
            return Ok(independent_grant(previous));
        }
        // A retained rollback proof cannot resurrect permissions revoked in user configuration
        // while the window was saving state. Reissue through its original authority and narrow.
        let current =
            self.authorize_local_dir_root(previous.dir().canonical_path().to_path_buf(), None)?;
        if current.dir() != previous.dir() {
            return Err(EnvironmentRuntimeError::PermissionRequired);
        }
        let permissions = Permissions::new(
            previous
                .permissions()
                .entries()
                .filter(|permission| current.permissions().allows(*permission)),
        );
        Ok(
            Grant::for_environment(current.dir().clone(), previous.source(), permissions)
                .with_path_policy(previous.path_policy().intersect(current.path_policy())),
        )
    }

    /// The authenticated control owner has approved these roots. Browser JSON-RPC never gains
    /// directoryGrantsHost authority. Preparing proofs does not publish a partial directory set.
    pub(crate) async fn bind_web_workspace(
        &self,
        configuration: Option<String>,
        folders: Vec<(Dir, String)>,
    ) -> Result<WebWorkspaceState, EnvironmentRuntimeError> {
        let mut grants = Vec::new();
        let mut projected = Vec::new();
        for (dir, name) in folders {
            dir.directory()
                .ensure_current()
                .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
            let retained = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .dirs
                .values()
                .find(|entry| entry.grant.is_active() && entry.grant.dir() == &dir)
                .map(|entry| entry.grant.clone());
            let grant = match retained {
                Some(grant) => grant,
                None => self.approve_web_directory(dir.clone())?,
            };
            if grant.dir() != &dir || !grant.is_active() {
                return Err(EnvironmentRuntimeError::PermissionRequired);
            }
            let id = grant.dir().id().to_string();
            if projected
                .iter()
                .any(|folder: &WebWorkspaceFolder| folder.id == id)
            {
                continue;
            }
            projected.push(WebWorkspaceFolder {
                id: id.clone(),
                path: grant.dir().canonical_path().to_string_lossy().into_owned(),
                name: (!name.is_empty()).then_some(name),
            });
            grants.push((id, grant));
        }
        let configuration_path = configuration
            .as_ref()
            .map(|resource| {
                let url = url::Url::parse(resource)
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
                if url.query().is_some()
                    || url.fragment().is_some()
                    || !url.username().is_empty()
                    || url.password().is_some()
                {
                    return Err(EnvironmentRuntimeError::PermissionRequired);
                }
                match url.scheme() {
                    "vscode-userdata" => Ok(None),
                    "file" => url
                        .to_file_path()
                        .map(Some)
                        .map_err(|_| EnvironmentRuntimeError::PermissionRequired),
                    _ => Err(EnvironmentRuntimeError::PermissionRequired),
                }
            })
            .transpose()?
            .flatten();
        let (same_configuration, next_configuration) = {
            let retained_configuration = self
                .web_configuration
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let same_configuration = retained_configuration.as_ref().is_some_and(|file| {
                configuration_path.as_ref() == Some(&file.path) && file.grant.is_active()
            });
            let next_configuration = if same_configuration {
                None
            } else {
                configuration_path
                    .as_ref()
                    .map(|path| {
                        // Establish a fresh lease from an already authorized directory. Removing that
                        // workspace root can revoke its broad proof without revoking this exact file.
                        let runtime = self
                            .environment_runtime
                            .read()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        let source = grants
                            .iter()
                            .map(|(_, grant)| grant)
                            .chain(runtime.dirs.values().map(|directory| &directory.grant))
                            .chain(runtime.selected_grant.iter())
                            .find(|grant| {
                                grant.is_active()
                                    && grant.dir().project_observed_path(path).is_some()
                            })
                            .ok_or(EnvironmentRuntimeError::PermissionRequired)?;
                        let relative = source
                            .dir()
                            .project_observed_path(path)
                            .ok_or(EnvironmentRuntimeError::PermissionRequired)?;
                        let scope = PathAccessPolicy::for_exact_file(&relative)
                            .map_err(EnvironmentRuntimeError::Failed)?;
                        let grant = Grant::for_environment(
                            source.dir().clone(),
                            source.source(),
                            source.permissions().clone(),
                        )
                        .with_path_policy(source.path_policy().intersect(&scope));
                        grant
                            .authorize(Permission::ReadFiles)
                            .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
                        ConfigurationFile::open(
                            self.executor(),
                            path.clone(),
                            grant,
                            &self.updates,
                            self.config.clone(),
                        )
                    })
                    .transpose()?
            };
            (same_configuration, next_configuration)
        };
        self.activate_local_dirs(grants).await?;
        if !same_configuration {
            *self
                .web_configuration
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = next_configuration;
        }
        let id = configuration.clone().unwrap_or_else(|| {
            projected
                .first()
                .map(|folder| folder.id.clone())
                .unwrap_or_else(|| "web-empty-workspace".into())
        });
        Ok(WebWorkspaceState {
            id,
            configuration,
            folders: projected,
        })
    }

    pub(crate) fn close_web_workspace(&self) {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for grant in runtime
            .selected_grant
            .iter()
            .chain(runtime.dirs.values().map(|dir| &dir.grant))
        {
            grant.revoke();
        }
        drop(runtime);
        self.web_configuration
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
    }

    pub(crate) fn web_workspace_authorizes_directory(&self, dir: &Dir) -> bool {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        runtime
            .dirs
            .values()
            .any(|entry| entry.grant.dir() == dir && entry.grant.is_active())
    }

    pub(super) fn web_configuration_route(&self, path: &Path) -> Option<FsResolvePathResult> {
        let configuration = self
            .web_configuration
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let file = configuration.as_ref()?;
        if path != file.path || !file.grant.is_active() {
            return None;
        }
        Some(FsResolvePathResult {
            root: [
                file.grant.dir().requested_path(),
                file.grant.dir().canonical_path(),
            ]
            .into_iter()
            .find(|root| path.starts_with(root))?
            .to_path_buf(),
            target: FsDirectoryTarget::Environment {
                dir_id: CONFIGURATION_ROUTE.into(),
            },
            exact_file: Some(true),
        })
    }

    pub(super) fn web_configuration_file_system(
        &self,
        id: Option<&str>,
    ) -> Result<Option<Arc<dyn FileSystem>>, super::RpcError> {
        if id != Some(CONFIGURATION_ROUTE) {
            return Ok(None);
        }
        // A real file request cannot wait for the profile watcher's next turn after a different
        // window changes user authority. Reconcile this detached proof at its owning boundary.
        if let Some(config) = &self.config {
            let snapshot = config.read_snapshot().map_err(|_| {
                super::RpcError::new(
                    -32030,
                    ash_app_server_protocol::protocol::error::AppServerErrorName::ConfigUnavailable,
                )
            })?;
            ConfigurationFile::reconcile(self.executor(), &self.web_configuration, &snapshot.values, &self.updates).map_err(|_| super::RpcError::new(-32043, ash_app_server_protocol::protocol::error::AppServerErrorName::PermissionRequired))?;
        }
        Ok(self
            .web_configuration
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|file| Arc::clone(&file.files)))
    }
}
