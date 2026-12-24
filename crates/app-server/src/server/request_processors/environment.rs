use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::directory_permissions::decode_permissions;
use super::directory_permissions::encode_permissions;
use super::environment_runtime::EnvironmentRuntimeError;
use super::require_absolute_path;
use super::result;
use ash_app_server_protocol::protocol::environment::DirContributionsDto;
use ash_app_server_protocol::protocol::environment::DirGrantDto;
use ash_app_server_protocol::protocol::environment::EnvDirDto;
use ash_app_server_protocol::protocol::environment::EnvDirReadParams;
use ash_app_server_protocol::protocol::environment::EnvDirsSetParams;
use ash_app_server_protocol::protocol::environment::EnvDirsSetResult;
use ash_app_server_protocol::protocol::environment::SessionDirAddParams;
use ash_app_server_protocol::protocol::environment::SessionDirAddResult;
use ash_app_server_protocol::protocol::environment::SessionDirDto;
use ash_app_server_protocol::protocol::environment::SessionDirListParams;
use ash_app_server_protocol::protocol::environment::SessionDirListResult;
use ash_app_server_protocol::protocol::environment::SessionDirMoveParams;
use ash_app_server_protocol::protocol::environment::SessionDirMoveResult;
use ash_app_server_protocol::protocol::environment::SessionDirMutationDto;
use ash_app_server_protocol::protocol::environment::SessionDirMutationResult;
use ash_app_server_protocol::protocol::environment::SessionDirRemoveParams;
use ash_app_server_protocol::protocol::environment::SessionDirectoryGrantSetParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_config::ConfigRevision;
use ash_file_access::Dir;
use ash_file_access::GrantSource;
use ash_file_access::Mutation;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use serde_json::Value;

/// Coordinates the existing owners needed by the environment adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait EnvironmentRequestProcessorContext: Send + Sync {
    fn environment_directory(&self, id: &str) -> Option<(std::path::PathBuf, Permissions)>;

    async fn activate_local_dirs(
        &self,
        dirs: Vec<(String, ash_file_access::Grant)>,
    ) -> Result<
        Vec<(String, std::path::PathBuf, ash_file_access::Permissions)>,
        EnvironmentRuntimeError,
    >;
    async fn add_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: std::path::PathBuf,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            std::path::PathBuf,
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        EnvironmentRuntimeError,
    >;
    fn authorize_local_dir_root(
        &self,
        root: std::path::PathBuf,
        grant: Option<(ash_file_access::GrantSource, ash_file_access::Permissions)>,
    ) -> Result<ash_file_access::Grant, EnvironmentRuntimeError>;
    async fn session_folder_grant(
        &self,
        session_id: &ash_protocol::SessionId,
        path: &std::path::Path,
    ) -> Result<ash_file_access::Grant, RpcError>;
    async fn list_session_dirs(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<super::environment_runtime::SessionDirEntrySnapshotSet, EnvironmentRuntimeError>;
    async fn move_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: std::path::PathBuf,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            std::path::PathBuf,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        EnvironmentRuntimeError,
    >;
    async fn remove_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
    ) -> Result<
        (
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        EnvironmentRuntimeError,
    >;
    async fn set_session_directory_grant(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        expected_revision: u64,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        EnvironmentRuntimeError,
    >;
}

pub(super) struct EnvironmentRequestProcessor<'ctx, C: EnvironmentRequestProcessorContext + ?Sized>
{
    context: &'ctx C,
    config: Option<&'ctx ash_config::ConfigStore>,
}

impl<'ctx, C: EnvironmentRequestProcessorContext + ?Sized> EnvironmentRequestProcessor<'ctx, C> {
    pub(super) fn new(context: &'ctx C, config: Option<&'ctx ash_config::ConfigStore>) -> Self {
        Self { context, config }
    }
}

impl<'ctx, C: EnvironmentRequestProcessorContext + ?Sized> EnvironmentRequestProcessor<'ctx, C> {
    pub(super) async fn session_dir_list(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        connection.require_directory_grants_host()?;
        let params: SessionDirListParams = decode(params)?;
        let snapshot = self.context.list_session_dirs(&params.session_id).await?;
        result(&SessionDirListResult {
            revision: snapshot.revision,
            dirs: session_dir_dtos(snapshot.dirs),
        })
    }

    pub(super) async fn session_dir_add(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        connection.require_directory_grants_host()?;
        let params: SessionDirAddParams = decode(params)?;
        require_session_dir_path(&params.path)?;
        let permissions = decode_permissions(params.permissions)?;
        let (path, mutation, snapshot) = self
            .context
            .add_session_dir(&params.session_id, params.path, permissions)
            .await?;
        result(&SessionDirAddResult {
            path,
            mutation: session_dir_mutation(mutation),
            revision: snapshot.revision,
            dirs: session_dir_dtos(snapshot.dirs),
        })
    }

    pub(super) async fn session_dir_move(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        connection.require_directory_grants_host()?;
        let params: SessionDirMoveParams = decode(params)?;
        require_session_dir_path(&params.path)?;
        let permissions = decode_permissions(params.permissions)?;
        let (cwd, snapshot) = self
            .context
            .move_session_dir(&params.session_id, params.path, permissions)
            .await?;
        result(&SessionDirMoveResult {
            cwd,
            revision: snapshot.revision,
            dirs: session_dir_dtos(snapshot.dirs),
        })
    }

    pub(super) async fn session_dir_remove(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        connection.require_directory_grants_host()?;
        let params: SessionDirRemoveParams = decode(params)?;
        require_session_dir_path(&params.path)?;
        let (mutation, snapshot) = self
            .context
            .remove_session_dir(&params.session_id, &params.path)
            .await?;
        result(&SessionDirMutationResult {
            mutation: session_dir_mutation(mutation),
            revision: snapshot.revision,
            dirs: session_dir_dtos(snapshot.dirs),
        })
    }

    pub(super) async fn session_directory_grant_set(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        connection.require_directory_grants_host()?;
        let params: SessionDirectoryGrantSetParams = decode(params)?;
        require_session_dir_path(&params.path)?;
        let permissions = decode_permissions(params.permissions)?;
        let (mutation, snapshot) = self
            .context
            .set_session_directory_grant(
                &params.session_id,
                &params.path,
                params.expected_revision,
                permissions,
            )
            .await?;
        result(&SessionDirMutationResult {
            mutation: session_dir_mutation(mutation),
            revision: snapshot.revision,
            dirs: session_dir_dtos(snapshot.dirs),
        })
    }

    pub(super) async fn env_dir_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: EnvDirReadParams = decode(params)?;
        if let Some((session_id, path)) =
            super::environment_runtime::session_directory_from_workspace_id(Some(&params.dir_id))
                .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?
        {
            let grant = self
                .context
                .session_folder_grant(&session_id, &path)
                .await?;
            return result(&EnvDirDto {
                id: params.dir_id,
                path: grant.dir().canonical_path().to_path_buf(),
                permissions: encode_permissions(grant.permissions()),
            });
        }
        if params.dir_id.trim().is_empty() || params.dir_id.len() > 256 {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let (path, permissions) = self
            .context
            .environment_directory(&params.dir_id)
            .ok_or_else(|| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
        result(&EnvDirDto {
            id: params.dir_id,
            path,
            permissions: encode_permissions(&permissions),
        })
    }

    pub(super) async fn env_dirs_set(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: EnvDirsSetParams = decode(params)?;
        if params.dirs.len() > 256 {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut dirs = Vec::with_capacity(params.dirs.len());
        for entry in params.dirs {
            if entry.id.trim().is_empty() || entry.id.len() > 256 || !ids.insert(entry.id.clone()) {
                return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
            }
            require_absolute_path(&entry.path)?;
            let grant = self.resolve_dir_grant(connection, entry.path, entry.grant)?;
            dirs.push((entry.id, grant));
        }
        let dirs = self
            .context
            .activate_local_dirs(dirs)
            .await?
            .into_iter()
            .map(|(id, path, permissions)| EnvDirDto {
                id,
                path,
                permissions: encode_permissions(&permissions),
            })
            .collect();
        result(&EnvDirsSetResult { dirs })
    }

    fn resolve_dir_grant(
        &self,
        connection: &ConnectionState,
        path: std::path::PathBuf,
        grant: DirGrantDto,
    ) -> Result<ash_file_access::Grant, RpcError> {
        let grant = match grant {
            DirGrantDto::Config => None,
            DirGrantDto::Host {
                permissions: values,
            } => {
                connection.require_directory_grants_host()?;
                Some((GrantSource::HostConfiguration, decode_permissions(values)?))
            }
            DirGrantDto::User {
                command_id,
                expected_revision,
                permissions: values,
            } => {
                connection.require_directory_grants_host()?;
                let dir = Dir::open_local(path)
                    .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
                let permissions = decode_permissions(values)?;
                let config = self
                    .config
                    .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?;
                config.set_directory_grant(
                    command_id,
                    ConfigRevision::new(expected_revision),
                    &dir,
                    permissions,
                )?;
                // A receipt can outlive its grant. Bind the same opened directory to current authority.
                return config
                    .directory_grant_for_environment(dir)
                    .map_err(Into::into);
            }
        };
        self.context
            .authorize_local_dir_root(path, grant)
            .map_err(Into::into)
    }
}

fn require_session_dir_path(path: &std::path::Path) -> Result<(), RpcError> {
    // Relative paths are resolved against the active environment directory by the runtime.
    if path.as_os_str().is_empty() {
        Err(RpcError::new(-32602, AppServerErrorName::InvalidParams))
    } else {
        Ok(())
    }
}

fn session_dir_dtos(
    dirs: Vec<super::environment_runtime::SessionDirEntrySnapshot>,
) -> Vec<SessionDirDto> {
    dirs.into_iter()
        .map(|dir| SessionDirDto {
            contributions: dir_contributions(&dir.path, &dir.permissions),
            path: dir.path,
            permissions: encode_permissions(&dir.permissions),
        })
        .collect()
}

fn dir_contributions(path: &std::path::Path, permissions: &Permissions) -> DirContributionsDto {
    let mut result = DirContributionsDto::default();
    if permissions.allows(Permission::DiscoverSkills) {
        if let Ok(entries) = std::fs::read_dir(path.join(".ash/skills")) {
            result
                .skills
                .extend(entries.filter_map(Result::ok).filter_map(|entry| {
                    entry
                        .path()
                        .join("SKILL.md")
                        .is_file()
                        .then(|| entry.file_name().to_string_lossy().into_owned())
                }));
        }
    }
    let discover_mcp = permissions.allows(Permission::DiscoverMcp);
    let discover_hooks = permissions.allows(Permission::DiscoverHooks);
    let discover_plugins = permissions.allows(Permission::DiscoverPlugins);
    if !(discover_mcp || discover_hooks || discover_plugins) {
        return result;
    }
    let dir = match Dir::open_local(path) {
        Ok(dir) => dir,
        Err(error) => {
            result.diagnostics.push(error.to_string());
            return result;
        }
    };
    if discover_mcp || discover_plugins {
        match super::environment_runtime::read_dir_config(&dir) {
            Ok(document) => {
                if discover_mcp {
                    result
                        .mcp_servers
                        .extend(document.mcp.servers.keys().map(ToString::to_string));
                }
                if discover_plugins {
                    result.plugins.extend(
                        document
                            .plugin_requests
                            .requests
                            .keys()
                            .map(ToString::to_string),
                    );
                }
            }
            Err(error) => result.diagnostics.push(error.to_string()),
        }
    }
    if discover_hooks {
        match super::environment_runtime::read_dir_hooks(&dir) {
            Ok((_, hooks)) => result
                .hooks
                .extend(hooks.hooks.keys().map(ToString::to_string)),
            Err(error) => result.diagnostics.push(error.to_string()),
        }
    }
    result.skills.sort();
    result.skills.dedup();
    result.mcp_servers.sort();
    result.hooks.sort();
    result.plugins.sort();
    result
}

fn session_dir_mutation(mutation: Mutation) -> SessionDirMutationDto {
    match mutation {
        Mutation::AddedDir | Mutation::AddedSource => SessionDirMutationDto::Added,
        Mutation::AlreadyPresent => SessionDirMutationDto::AlreadyPresent,
        Mutation::RemovedDir | Mutation::RemovedSource => SessionDirMutationDto::Removed,
        Mutation::UpdatedPermissions => SessionDirMutationDto::Updated,
        Mutation::NotPresent => SessionDirMutationDto::NotPresent,
    }
}
