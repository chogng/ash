use super::ConnectionState;
use super::RpcError;
use super::UpdateBroker;
use super::decode;
use super::project_roster::Roster;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectBotRemoveParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectChange;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectCreateParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectDeleteParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectDto;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectListParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectListResult;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectMutationDisposition;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectMutationResult;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectReadParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectTeamEnsureParams;
use ash_app_server_protocol::protocol::symphony::SymphonyProjectUpdateParams;
use ash_symphony::project_catalog::Catalog;
use ash_symphony::project_catalog::Command;
use ash_symphony::project_catalog::Error;
use ash_symphony::project_catalog::Mutation;
use ash_symphony::project_catalog::Project;
use ash_symphony::project_catalog::ProjectDetails;
use ash_teams::TeamCoordinator;
use ash_utils_absolute_path::AbsolutePathBuf;
use ash_utils_path_uri::PathUri;
use serde_json::Value;
use std::path::PathBuf;

pub(super) struct SymphonyProjectProcessor<'a> {
    pub(super) catalog: Option<Catalog>,
    pub(super) store: Option<&'a ash_symphony::Store>,
    pub(super) teams: Option<&'a TeamCoordinator>,
    pub(super) updates: &'a UpdateBroker,
}

impl SymphonyProjectProcessor<'_> {
    pub(super) fn validate_dispatch_owner(
        &self,
        connection: &ConnectionState,
        id: Option<&ash_protocol::SymphonyProjectId>,
        repository: Option<&str>,
    ) -> Result<(), RpcError> {
        let Some(id) = id else {
            return if repository.is_some() {
                Err(error(Error::Invalid("publishing requires a project")))
            } else {
                Ok(())
            };
        };
        require_teams(connection)?;
        let project = self.catalog(connection)?.read(id).map_err(error)?;
        if repository.is_some_and(|repo| !project.details.has_github_repository(repo)) {
            return Err(error(Error::Invalid(
                "repository is not bound to the project",
            )));
        }
        if project.archived {
            return Err(error(Error::Conflict));
        }
        Ok(())
    }

    pub(super) async fn validate_settings_change(
        &self,
        connection: &ConnectionState,
        change: &ash_protocol::SymphonyIssueSettingChange,
    ) -> Result<(), RpcError> {
        self.catalog(connection)?;
        if let ash_protocol::SymphonyIssueSettingChange::TeamId(id) = change {
            self.validate_issue_team(connection, id.as_ref()).await?;
        }
        Ok(())
    }

    async fn validate_issue_team(
        &self,
        connection: &ConnectionState,
        id: Option<&ash_protocol::TeamId>,
    ) -> Result<(), RpcError> {
        let Some(id) = id else { return Ok(()) };
        require_teams(connection)?;
        let team = self
            .teams()?
            .read(id)
            .await
            .map_err(super::team_operations::team_error)?;
        if team.status != ash_teams::TeamStatus::Active {
            return Err(error(Error::Conflict));
        }
        Ok(())
    }

    pub(super) fn list(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectListParams = decode(params)?;
        let catalog = self.catalog(connection)?;
        let scope = self
            .store
            .map(ash_symphony::Store::project_scope)
            .transpose()
            .map_err(super::symphony_operations::error)?;
        let projects = catalog
            .list()
            .map_err(error)?
            .into_iter()
            .filter(|project| {
                scope
                    .as_ref()
                    .is_some_and(|ids| ids.contains(project.id.as_str()))
            })
            .filter(|project| params.include_archived.unwrap_or_default() || !project.archived)
            .map(projection)
            .collect::<Result<_, _>>()?;
        result(&SymphonyProjectListResult { projects })
    }

    pub(super) fn read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectReadParams = decode(params)?;
        result(&projection(
            self.catalog(connection)?
                .read(&params.project_id)
                .map_err(error)?,
        )?)
    }

    pub(super) async fn create(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectCreateParams = decode(params)?;
        self.validate_issue_team(connection, params.issue_team_id.as_ref())
            .await?;
        let mutation = self
            .catalog(connection)?
            .apply(
                &params.project_id,
                &params.command_id,
                0,
                Command::Create(ProjectDetails {
                    name: params.name,
                    issue_team_id: params.issue_team_id,
                    description: params.description.unwrap_or_default(),
                    repository_urls: params.repository_urls.unwrap_or_default(),
                    source_folders: host_folders(params.source_folders.unwrap_or_default())?,
                }),
            )
            .map_err(error)?;
        if let Some(store) = self.store {
            store
                .set_project_included(
                    &format!("create-scope:{}", params.command_id),
                    &params.project_id,
                    true,
                )
                .map_err(super::symphony_operations::error)?;
        }
        self.respond(Ok(mutation))
    }

    pub(super) async fn update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectUpdateParams = decode(params)?;
        let command = match params.change {
            SymphonyProjectChange::SetIncluded { included } => {
                let project = self
                    .catalog(connection)?
                    .read(&params.project_id)
                    .map_err(error)?;
                if project.revision != params.expected_revision || (included && project.archived) {
                    return Err(error(Error::Conflict));
                }
                let store = self.store.ok_or_else(|| {
                    RpcError::new(-32250, AppServerErrorName::SymphonyUnavailable)
                })?;
                let committed = store
                    .set_project_included(params.command_id.as_str(), &project.id, included)
                    .map_err(super::symphony_operations::error)?;
                let disposition = if committed {
                    self.updates.publish_symphony_changed();
                    SymphonyProjectMutationDisposition::Committed
                } else {
                    SymphonyProjectMutationDisposition::Replayed
                };
                return result(&SymphonyProjectMutationResult {
                    project: projection(project)?,
                    disposition,
                });
            }
            SymphonyProjectChange::Rename { name } => Command::Rename { name },
            SymphonyProjectChange::Edit {
                name,
                issue_team_id,
                description,
                repository_urls,
                source_folders,
            } => {
                self.validate_issue_team(connection, issue_team_id.as_ref())
                    .await?;
                Command::Edit(ProjectDetails {
                    name,
                    issue_team_id,
                    description,
                    repository_urls,
                    source_folders: host_folders(source_folders)?,
                })
            }
            SymphonyProjectChange::AddSourceFolder { folder } => Command::AddSourceFolder {
                folder: host_folder(folder)?,
            },
            SymphonyProjectChange::SetDefaultDisplay { display } => {
                Command::SetDefaultDisplay(display)
            }
            SymphonyProjectChange::Archive => Command::Archive,
            SymphonyProjectChange::Restore => Command::Restore,
        };
        self.respond(self.catalog(connection)?.apply(
            &params.project_id,
            &params.command_id,
            params.expected_revision,
            command,
        ))
    }

    pub(super) fn delete(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectDeleteParams = decode(params)?;
        self.respond(self.catalog(connection)?.apply(
            &params.project_id,
            &params.command_id,
            params.expected_revision,
            Command::Delete,
        ))
    }

    pub(super) async fn ensure_team(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectTeamEnsureParams = decode(params)?;
        let catalog = self.catalog(connection)?;
        require_teams(connection)?;
        let project = catalog.read(&params.project_id).map_err(error)?;
        if project.default_team_id.is_some() {
            return self.respond(Ok(Mutation::Replayed(project)));
        }
        let roster = Roster::new(project.id.as_str());
        let team_id = roster
            .ensure(
                self.teams()?,
                project.details.name,
                params.coordinator_responsibility,
            )
            .await?;
        self.respond(catalog.apply(
            &project.id,
            &roster.link_command(),
            project.revision,
            Command::LinkTeam { team_id },
        ))
    }

    pub(super) async fn remove_bot(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyProjectBotRemoveParams = decode(params)?;
        let catalog = self.catalog(connection)?;
        require_teams(connection)?;
        let project = catalog.read(&params.project_id).map_err(error)?;
        if let Some(team_id) = project.default_team_id {
            Roster::new(project.id.as_str())
                .remove_member(
                    self.teams()?,
                    &team_id,
                    params.member_id,
                    params.expected_team_revision,
                    params.command_id,
                    params.coordinator_responsibility,
                )
                .await?;
        }
        result(&())
    }

    fn catalog(&self, connection: &ConnectionState) -> Result<&Catalog, RpcError> {
        if !connection.allows_product_host_capabilities() {
            return Err(permission_required());
        }
        self.catalog
            .as_ref()
            .ok_or_else(|| RpcError::new(-32250, AppServerErrorName::SymphonyUnavailable))
    }

    fn teams(&self) -> Result<&TeamCoordinator, RpcError> {
        self.teams
            .ok_or_else(|| RpcError::new(-32100, AppServerErrorName::TeamsUnavailable))
    }

    fn respond(&self, mutation: Result<Mutation, Error>) -> Result<Value, RpcError> {
        let (project, disposition) = match mutation.map_err(error)? {
            Mutation::Committed(project, shared) => {
                self.updates.publish_project_changed(
                    ash_app_server_protocol::protocol::projects::ProjectChanged {
                        project: super::project_projection::project(&shared),
                    },
                );
                self.updates.publish_symphony_changed();
                (project, SymphonyProjectMutationDisposition::Committed)
            }
            Mutation::Replayed(project) => (project, SymphonyProjectMutationDisposition::Replayed),
        };
        result(&SymphonyProjectMutationResult {
            project: projection(project)?,
            disposition,
        })
    }
}

fn host_folder(folder: PathUri) -> Result<PathBuf, RpcError> {
    folder
        .to_host_path()
        .map(|path| path.as_path().to_path_buf())
        .map_err(|_| error(Error::Invalid("invalid host folder")))
}

fn host_folders(folders: Vec<PathUri>) -> Result<Vec<PathBuf>, RpcError> {
    folders.into_iter().map(host_folder).collect()
}

fn projection(project: Project) -> Result<SymphonyProjectDto, RpcError> {
    let source_folders = project
        .details
        .source_folders
        .into_iter()
        .map(|path| {
            let absolute = AbsolutePathBuf::from_absolute(path)
                .map_err(|_| error(Error::Invalid("invalid stored folder")))?;
            Ok(PathUri::from_absolute_path(&absolute))
        })
        .collect::<Result<Vec<_>, RpcError>>()?;
    Ok(SymphonyProjectDto {
        project_id: project.id,
        name: project.details.name,
        description: project.details.description,
        repository_urls: project.details.repository_urls,
        revision: project.revision,
        created_at_ms: project.created_at_ms,
        updated_at_ms: project.updated_at_ms,
        source_folders,
        default_team_id: project.default_team_id,
        default_display: project.default_display,
        issue_team_id: project.details.issue_team_id,
        archived: project.archived,
        deleted: project.deleted,
    })
}

fn require_teams(connection: &ConnectionState) -> Result<(), RpcError> {
    if connection.allows_team_capabilities() {
        Ok(())
    } else {
        Err(permission_required())
    }
}

fn permission_required() -> RpcError {
    RpcError::new(-32073, AppServerErrorName::PermissionRequired)
}

fn error(error: Error) -> RpcError {
    let (code, name) = match error {
        Error::Invalid(_) => (-32253, AppServerErrorName::SymphonyInvalid),
        Error::NotFound => (-32251, AppServerErrorName::SymphonyNotFound),
        Error::Conflict => (-32252, AppServerErrorName::SymphonyConflict),
        Error::Storage(_) | Error::Record(_) | Error::Shared(_) => {
            (-32254, AppServerErrorName::SymphonyOperationFailed)
        }
    };
    RpcError::new(code, name)
}
