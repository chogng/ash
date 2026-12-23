use crate::Project;
use crate::ProjectCommand;
use crate::ProjectCommandRequest;
use crate::ProjectError;
use crate::ProjectStatus;
use crate::project::PROJECT_SCHEMA_VERSION;
use crate::project::validate_text;
use std::collections::BTreeMap;
use std::collections::BTreeSet;

pub(crate) fn apply(
    current: Option<Project>,
    request: &ProjectCommandRequest,
    now_ms: u64,
) -> Result<Project, ProjectError> {
    let project = match (&current, &request.command) {
        (
            None,
            ProjectCommand::Create {
                repository_urls,
                issue_team_id,
                name,
                description,
                scope,
                materials,
                icon,
                color,
            },
        ) => {
            if request.expected_revision != 0 {
                return Err(ProjectError::RevisionConflict {
                    expected: request.expected_revision,
                    actual: 0,
                });
            }
            validate_text("Project name", name)?;
            Project {
                schema_version: PROJECT_SCHEMA_VERSION,
                project_id: request.project_id.clone(),
                revision: 1,
                created_at_ms: Some(now_ms),
                updated_at_ms: Some(now_ms),
                status: ProjectStatus::Active,
                scope: *scope,
                name: name.clone(),
                description: description.clone(),
                repository_urls: repository_urls.clone(),
                issue_team_id: issue_team_id.clone(),
                default_display: None,
                icon: icon.clone(),
                color: color.clone(),
                roots: BTreeMap::new(),
                session_ids: BTreeSet::new(),
                default_team_id: None,
                external_conversation_ids: BTreeSet::new(),
                materials: materials.clone(),
                primary_folder: None,
            }
        }
        (None, _) => return Err(ProjectError::NotFound(request.project_id.to_string())),
        (Some(_), ProjectCommand::Create { .. }) => {
            return Err(ProjectError::AlreadyExists(request.project_id.to_string()));
        }
        (Some(project), _) => {
            if project.revision != request.expected_revision {
                return Err(ProjectError::RevisionConflict {
                    expected: request.expected_revision,
                    actual: project.revision,
                });
            }
            let mut project = project.clone();
            apply_existing(&mut project, &request.command)?;
            project.revision = project
                .revision
                .checked_add(1)
                .ok_or_else(|| ProjectError::InvalidTransition("revision overflow".into()))?;
            // A clock adjustment cannot make a saved update precede an earlier revision.
            project.updated_at_ms =
                Some(now_ms.max(project.updated_at_ms.or(project.created_at_ms).unwrap_or(0)));
            project
        }
    };
    project.validate()?;
    if project.project_id != request.project_id {
        return Err(ProjectError::InvalidInput(
            "Project command changed the aggregate identity".into(),
        ));
    }
    Ok(project)
}

fn apply_existing(project: &mut Project, command: &ProjectCommand) -> Result<(), ProjectError> {
    if project.status == ProjectStatus::Deleted {
        return Err(ProjectError::NotFound(project.project_id.to_string()));
    }
    match command {
        ProjectCommand::Create { .. } => unreachable!("existing create rejected by caller"),
        ProjectCommand::Delete => {
            // Keep a revisioned tombstone for command replay; references never own their source data.
            project.status = ProjectStatus::Deleted;
            project.roots.clear();
            project.session_ids.clear();
            project.default_team_id = None;
            project.external_conversation_ids.clear();
            project.materials.clear();
            project.repository_urls.clear();
            project.issue_team_id = None;
            project.default_display = None;
            project.primary_folder = None;
            return Ok(());
        }
        ProjectCommand::Restore => {
            if project.status != ProjectStatus::Archived {
                return Err(ProjectError::InvalidTransition(
                    "only an archived Project can be restored".into(),
                ));
            }
            project.status = ProjectStatus::Active;
            return Ok(());
        }
        _ if !project.is_active() => {
            return Err(ProjectError::InvalidTransition(
                "an archived Project is read-only until restored".into(),
            ));
        }
        ProjectCommand::Rename { name } => project.name.clone_from(name),
        ProjectCommand::SetDefaultDisplay { display } => {
            project.default_display = Some(display.clone())
        }
        ProjectCommand::AddFolder { folder } => {
            if !project.folder_paths().any(|existing| existing == folder) {
                project
                    .materials
                    .push(crate::ProjectMaterial::folder(folder.clone()));
            }
        }
        ProjectCommand::Configure {
            name,
            description,
            repository_urls,
            folders,
            issue_team_id,
        } => {
            project.name.clone_from(name);
            project.description.clone_from(description);
            project.repository_urls.clone_from(repository_urls);
            project.issue_team_id.clone_from(issue_team_id);
            // Preserve existing folder labels and the order of other project materials.
            project
                .materials
                .retain(|item| !matches!(item, crate::ProjectMaterial::Folder { path, .. } if !folders.contains(path)));
            for folder in folders {
                if !project.folder_paths().any(|existing| existing == folder) {
                    project
                        .materials
                        .push(crate::ProjectMaterial::folder(folder.clone()));
                }
            }
            if project
                .primary_folder
                .as_ref()
                .is_some_and(|p| !project.folder_paths().any(|v| v == p))
            {
                project.primary_folder = None;
            }
        }
        ProjectCommand::UpdateDetails {
            repository_urls,
            name,
            description,
            materials,
            primary_folder,
        } => {
            validate_text("Project name", name)?;
            project.name = name.clone();
            project.description = description.clone();
            if let Some(urls) = repository_urls {
                project.repository_urls.clone_from(urls);
            }
            if let Some(materials) = materials {
                project.materials = materials.clone();
            }
            if let Some(primary_folder) = primary_folder {
                project.primary_folder = Some(primary_folder.clone());
            } else if project
                .primary_folder
                .as_ref()
                .is_some_and(|primary| !project.folder_paths().any(|folder| folder == primary))
            {
                project.primary_folder = None;
            }
        }
        ProjectCommand::SetIcon { icon } => project.icon.clone_from(icon),
        ProjectCommand::SetColor { color } => project.color.clone_from(color),
        ProjectCommand::SetDefaultTeam { team_id } => {
            if project.default_team_id.is_some() {
                return Err(ProjectError::InvalidTransition(
                    "only a Project without a Team can assign its default Team".into(),
                ));
            }
            project.default_team_id = Some(team_id.clone());
        }
        ProjectCommand::AddRoot { root } => {
            root.validate()?;
            if project
                .roots
                .insert(root.dir_id.clone(), root.clone())
                .is_some()
            {
                return Err(ProjectError::AlreadyExists(root.dir_id.to_string()));
            }
        }
        ProjectCommand::UpdateRootDetails {
            dir_id,
            name,
            purpose,
        } => {
            validate_text("Project root name", name)?;
            let root = project
                .roots
                .get_mut(dir_id)
                .ok_or_else(|| ProjectError::NotFound(dir_id.to_string()))?;
            root.name = name.clone();
            root.purpose = purpose.clone();
        }
        ProjectCommand::RemoveRoot { dir_id } => {
            let root = project
                .roots
                .remove(dir_id)
                .ok_or_else(|| ProjectError::NotFound(dir_id.to_string()))?;
            if project.primary_folder.as_ref() == Some(&root.path)
                && !project.folder_paths().any(|folder| folder == root.path)
            {
                project.primary_folder = None;
            }
        }
        ProjectCommand::LinkSession { session_id } => {
            if !project.session_ids.insert(session_id.clone()) {
                return Err(ProjectError::AlreadyExists(session_id.to_string()));
            }
        }
        ProjectCommand::UnlinkSession { session_id } => {
            if !project.session_ids.remove(session_id) {
                return Err(ProjectError::NotFound(session_id.to_string()));
            }
        }
        ProjectCommand::LinkExternalConversation { conversation_id } => {
            if !project
                .external_conversation_ids
                .insert(conversation_id.clone())
            {
                return Err(ProjectError::AlreadyExists(conversation_id.clone()));
            }
        }
        ProjectCommand::UnlinkExternalConversation { conversation_id } => {
            if !project.external_conversation_ids.remove(conversation_id) {
                return Err(ProjectError::NotFound(conversation_id.clone()));
            }
        }
        ProjectCommand::Archive => project.status = ProjectStatus::Archived,
    }
    Ok(())
}
