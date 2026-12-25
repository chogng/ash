use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::project_projection;
use super::project_roster::Roster;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::projects::ProjectAppearanceFieldDto;
use ash_app_server_protocol::protocol::projects::ProjectAppearanceUpdateParams;
use ash_app_server_protocol::protocol::projects::ProjectBotRemoveParams;
use ash_app_server_protocol::protocol::projects::ProjectChanged;
use ash_app_server_protocol::protocol::projects::ProjectCommandDispositionDto;
use ash_app_server_protocol::protocol::projects::ProjectConversationMembership;
use ash_app_server_protocol::protocol::projects::ProjectConversationMembershipParams;
use ash_app_server_protocol::protocol::projects::ProjectCreateParams;
use ash_app_server_protocol::protocol::projects::ProjectDetailsUpdateParams;
use ash_app_server_protocol::protocol::projects::ProjectLifecycleParams;
use ash_app_server_protocol::protocol::projects::ProjectListParams;
use ash_app_server_protocol::protocol::projects::ProjectListResult;
use ash_app_server_protocol::protocol::projects::ProjectMaterialDto;
use ash_app_server_protocol::protocol::projects::ProjectMutationResult;
use ash_app_server_protocol::protocol::projects::ProjectReadParams;
use ash_app_server_protocol::protocol::projects::ProjectReadResult;
use ash_app_server_protocol::protocol::projects::ProjectRootAddParams;
use ash_app_server_protocol::protocol::projects::ProjectRootRemoveParams;
use ash_app_server_protocol::protocol::projects::ProjectRootUpdateParams;
use ash_app_server_protocol::protocol::projects::ProjectScopeDto;
use ash_app_server_protocol::protocol::projects::ProjectSessionMutationParams;
use ash_app_server_protocol::protocol::projects::ProjectTeamEnsureParams;
use ash_projects::ProjectCommand;
use ash_projects::ProjectCommandDisposition;
use ash_projects::ProjectCommandRequest;
use ash_projects::ProjectCommandResult;
use ash_projects::ProjectCoordinator;
use ash_projects::ProjectError;
use ash_projects::ProjectMaterial;
use ash_projects::ProjectRoot;
use ash_projects::ProjectScope;
use ash_teams::TeamCoordinator;
use serde_json::Value;
use std::path::PathBuf;

/// Borrows only the projects domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct ProjectRequestProcessor<'a> {
    environment_runtime: &'a super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    projects: &'a Option<super::Arc<ash_projects::ProjectCoordinator>>,
    teams: &'a Option<super::Arc<TeamCoordinator>>,
    threads: &'a super::Arc<super::ThreadController>,
    updates: &'a super::Arc<super::UpdateBroker>,
}

impl<'a> ProjectRequestProcessor<'a> {
    pub(super) fn new(
        environment_runtime: &'a super::Arc<super::RwLock<super::EnvironmentRuntime>>,
        projects: &'a Option<super::Arc<ash_projects::ProjectCoordinator>>,
        teams: &'a Option<super::Arc<TeamCoordinator>>,
        threads: &'a super::Arc<super::ThreadController>,
        updates: &'a super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            environment_runtime,
            projects,
            teams,
            threads,
            updates,
        }
    }
}

impl<'a> ProjectRequestProcessor<'a> {
    pub(super) async fn project_team_ensure(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectTeamEnsureParams = decode(params)?;
        let project = self
            .project_coordinator(connection)?
            .read_async(&params.project_id)
            .await
            .map_err(project_error)?;
        if !connection.allows_team_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        if !project.is_active() {
            return Err(project_error(ProjectError::InvalidTransition(
                "an active Project is required".into(),
            )));
        }
        if project.default_team_id.is_some() {
            return result(&ProjectMutationResult {
                disposition: ProjectCommandDispositionDto::Replayed,
                project: project_projection::project(&project),
            });
        }
        let teams = self
            .teams
            .as_deref()
            .ok_or_else(|| RpcError::new(-32100, AppServerErrorName::TeamsUnavailable))?;
        // The roster identity also recovers a Team committed before the catalog link.
        let roster = Roster::new(params.project_id.as_str());
        let team_id = roster
            .ensure(teams, project.name, params.coordinator_responsibility)
            .await?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: roster.link_command(),
                project_id: params.project_id,
                expected_revision: project.revision,
                command: ProjectCommand::SetDefaultTeam { team_id },
            },
        )
        .await
    }

    pub(super) async fn project_bot_remove(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectBotRemoveParams = decode(params)?;
        let project = self
            .project_coordinator(connection)?
            .read_async(&params.project_id)
            .await
            .map_err(project_error)?;
        if !connection.allows_team_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        if !project.is_active() {
            return Err(invalid_project_reference());
        }
        let Some(team_id) = project.default_team_id else {
            return result(&());
        };
        let teams = self.teams.as_deref().ok_or_else(teams_unavailable)?;
        Roster::new(params.project_id.as_str())
            .remove_member(
                teams,
                &team_id,
                params.member_id,
                params.expected_team_revision,
                params.command_id,
                params.coordinator_responsibility,
            )
            .await?;
        result(&())
    }

    /// Removes a definition from every Project roster before its profile file is deleted.
    pub(super) async fn remove_user_bot_from_projects(
        &self,
        name: &str,
        coordinator_responsibility: &str,
    ) -> Result<(), RpcError> {
        let Some(projects) = self.projects.as_deref() else {
            return Ok(());
        };
        for project in projects.list_async().await.map_err(project_error)? {
            let Some(team_id) = project.default_team_id.as_ref() else {
                continue;
            };
            let teams = self.teams.as_deref().ok_or_else(teams_unavailable)?;
            Roster::new(project.project_id.as_str())
                .remove_user_definition(teams, team_id, name, coordinator_responsibility)
                .await?;
        }
        Ok(())
    }

    pub(super) async fn project_list(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectListParams = decode(params)?;
        let scope = params.scope.map(project_scope);
        let projects = self
            .project_coordinator(connection)?
            .list_async()
            .await
            .map_err(project_error)?
            .iter()
            .filter(|project| scope.is_none_or(|scope| scope == project.scope()))
            .map(project_projection::summary)
            .collect();
        result(&ProjectListResult { projects })
    }

    pub(super) async fn project_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectReadParams = decode(params)?;
        let project = self
            .project_coordinator(connection)?
            .read_async(&params.project_id)
            .await
            .map_err(project_error)?;
        if params
            .scope
            .is_some_and(|scope| project_scope(scope) != project.scope())
        {
            return Err(project_error(ProjectError::NotFound(
                params.project_id.to_string(),
            )));
        }
        result(&ProjectReadResult {
            project: project_projection::project(&project),
        })
    }

    pub(super) async fn project_create(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectCreateParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: 0,
                command: ProjectCommand::Create {
                    repository_urls: params.repository_urls.unwrap_or_default(),
                    issue_team_id: None,
                    name: params.name,
                    description: params.description,
                    scope: params.scope.map(project_scope),
                    icon: params.icon,
                    color: params.color,
                    materials: params
                        .materials
                        .into_iter()
                        .map(material_from_dto)
                        .collect::<Result<_, _>>()?,
                },
            },
        )
        .await
    }

    pub(super) async fn project_details_update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectDetailsUpdateParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::UpdateDetails {
                    repository_urls: params.repository_urls,
                    name: params.name,
                    description: params.description,
                    primary_folder: params.primary_folder.map(project_host_path).transpose()?,
                    materials: params
                        .materials
                        .map(|materials| {
                            materials
                                .into_iter()
                                .map(material_from_dto)
                                .collect::<Result<_, _>>()
                        })
                        .transpose()?,
                },
            },
        )
        .await
    }

    pub(super) async fn project_appearance_update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectAppearanceUpdateParams = decode(params)?;
        let command = match params.field {
            ProjectAppearanceFieldDto::Icon => ProjectCommand::SetIcon { icon: params.value },
            ProjectAppearanceFieldDto::Color => ProjectCommand::SetColor {
                color: params.value,
            },
        };
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command,
            },
        )
        .await
    }

    pub(super) async fn project_root_add(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectRootAddParams = decode(params)?;
        let dir = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .dir_grants
            .list(&params.session_id)
            .into_iter()
            .find(|entry| entry.dir().id() == params.dir_id)
            .map(|entry| entry.dir().clone())
            .ok_or_else(invalid_project_reference)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::AddRoot {
                    root: ProjectRoot {
                        environment_id: dir.env().clone(),
                        dir_id: dir.id(),
                        path: dir.canonical_path().to_path_buf(),
                        name: params.name,
                        purpose: params.purpose,
                    },
                },
            },
        )
        .await
    }

    pub(super) async fn project_root_update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectRootUpdateParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::UpdateRootDetails {
                    dir_id: params.dir_id,
                    name: params.name,
                    purpose: params.purpose,
                },
            },
        )
        .await
    }

    pub(super) async fn project_root_remove(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectRootRemoveParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::RemoveRoot {
                    dir_id: params.dir_id,
                },
            },
        )
        .await
    }

    pub(super) async fn project_session_link(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectSessionMutationParams = decode(params)?;
        if self
            .threads
            .list_session_threads(&params.session_id)
            .await
            .map_err(|_| invalid_project_reference())?
            .is_empty()
        {
            return Err(invalid_project_reference());
        }
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::LinkSession {
                    session_id: params.session_id,
                },
            },
        )
        .await
    }

    pub(super) async fn project_session_unlink(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectSessionMutationParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command: ProjectCommand::UnlinkSession {
                    session_id: params.session_id,
                },
            },
        )
        .await
    }

    pub(super) async fn project_conversation_membership(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectConversationMembershipParams = decode(params)?;
        let conversation_id = params.conversation_id;
        let command = match params.membership {
            ProjectConversationMembership::Link => {
                ProjectCommand::LinkExternalConversation { conversation_id }
            }
            ProjectConversationMembership::Unlink => {
                ProjectCommand::UnlinkExternalConversation { conversation_id }
            }
        };
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command,
            },
        )
        .await
    }

    pub(super) async fn project_archive(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        self.apply_project_lifecycle(connection, params, ProjectCommand::Archive)
            .await
    }

    pub(super) async fn project_restore(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        self.apply_project_lifecycle(connection, params, ProjectCommand::Restore)
            .await
    }

    pub(super) async fn project_delete(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        self.apply_project_lifecycle(connection, params, ProjectCommand::Delete)
            .await
    }

    async fn apply_project_lifecycle(
        &self,
        connection: &ConnectionState,
        params: &Value,
        command: ProjectCommand,
    ) -> Result<Value, RpcError> {
        let params: ProjectLifecycleParams = decode(params)?;
        self.apply_project(
            connection,
            ProjectCommandRequest {
                command_id: params.command_id,
                project_id: params.project_id,
                expected_revision: params.expected_revision,
                command,
            },
        )
        .await
    }

    async fn apply_project(
        &self,
        connection: &ConnectionState,
        request: ProjectCommandRequest,
    ) -> Result<Value, RpcError> {
        let command = self
            .project_coordinator(connection)?
            .apply_async(request)
            .await
            .map_err(project_error)?;
        let response = mutation_result(&command);
        if command.disposition == ProjectCommandDisposition::Committed {
            for previous in &command.previous_owners {
                self.updates.publish_project_changed(ProjectChanged {
                    project: project_projection::project(previous),
                });
            }
            self.updates.publish_project_changed(ProjectChanged {
                project: response.project.clone(),
            });
        }
        result(&response)
    }

    fn project_coordinator(
        &self,
        connection: &ConnectionState,
    ) -> Result<&'a ProjectCoordinator, RpcError> {
        if !connection.allows_product_host_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        self.projects.as_deref().ok_or_else(projects_unavailable)
    }
}

fn mutation_result(command: &ProjectCommandResult) -> ProjectMutationResult {
    ProjectMutationResult {
        disposition: match command.disposition {
            ProjectCommandDisposition::Committed => ProjectCommandDispositionDto::Committed,
            ProjectCommandDisposition::Replayed => ProjectCommandDispositionDto::Replayed,
        },
        project: project_projection::project(&command.project),
    }
}

fn projects_unavailable() -> RpcError {
    RpcError::new(-32094, AppServerErrorName::ProjectsUnavailable)
}

fn teams_unavailable() -> RpcError {
    RpcError::new(-32100, AppServerErrorName::TeamsUnavailable)
}

fn invalid_project_reference() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::InvalidParams)
}

fn project_scope(scope: ProjectScopeDto) -> ProjectScope {
    match scope {
        ProjectScopeDto::Chat => ProjectScope::Chat,
        ProjectScopeDto::Code => ProjectScope::Code,
    }
}

fn project_error(error: ProjectError) -> RpcError {
    match error {
        ProjectError::NotFound(_) => RpcError::new(-32095, AppServerErrorName::ProjectNotFound),
        ProjectError::RevisionConflict { .. } => {
            RpcError::new(-32096, AppServerErrorName::ProjectRevisionConflict)
        }
        ProjectError::CommandConflict => RpcError::new(-32012, AppServerErrorName::CommandConflict),
        ProjectError::AlreadyExists(_)
        | ProjectError::InvalidInput(_)
        | ProjectError::InvalidTransition(_)
        | ProjectError::Storage(_) => {
            RpcError::new(-32097, AppServerErrorName::ProjectOperationFailed)
        }
    }
}

fn project_host_path(path: ash_utils_path_uri::PathUri) -> Result<PathBuf, RpcError> {
    Ok(path
        .to_host_path()
        .map_err(|_| invalid_project_reference())?
        .as_path()
        .to_path_buf())
}

fn material_from_dto(material: ProjectMaterialDto) -> Result<ProjectMaterial, RpcError> {
    Ok(match material {
        ProjectMaterialDto::File {
            path,
            name,
            size_bytes,
        } => ProjectMaterial::File {
            path: project_host_path(path)?,
            name,
            size_bytes,
        },
        ProjectMaterialDto::Folder { path, name } => ProjectMaterial::Folder {
            path: project_host_path(path)?,
            name,
        },
        ProjectMaterialDto::Text { id, name, content } => {
            ProjectMaterial::Text { id, name, content }
        }
    })
}
