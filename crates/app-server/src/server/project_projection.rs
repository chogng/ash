use ash_app_server_protocol::protocol::projects::ProjectDto;
use ash_app_server_protocol::protocol::projects::ProjectMaterialDto;
use ash_app_server_protocol::protocol::projects::ProjectRootDto;
use ash_app_server_protocol::protocol::projects::ProjectStatusDto;
use ash_app_server_protocol::protocol::projects::ProjectSummaryDto;
use ash_projects::Project;
use ash_projects::ProjectMaterial;
use ash_projects::ProjectStatus;
use ash_utils_absolute_path::AbsolutePathBuf;
use ash_utils_path_uri::PathUri;
use std::path::Path;

pub(super) fn project(project: &Project) -> ProjectDto {
    ProjectDto {
        repository_urls: (!project.repository_urls.is_empty())
            .then(|| project.repository_urls.clone()),
        project_id: project.project_id.clone(),
        revision: project.revision,
        created_at_ms: project.created_at_ms,
        updated_at_ms: project.updated_at_ms,
        status: status(project.status),
        name: project.name.clone(),
        description: project.description.clone(),
        icon: project.icon.clone(),
        color: project.color.clone(),
        primary_folder: project.primary_folder().map(material_path),
        roots: project
            .roots
            .values()
            .map(|root| ProjectRootDto {
                environment_id: root.environment_id.clone(),
                dir_id: root.dir_id.clone(),
                path: PathUri::from_absolute_path(
                    &AbsolutePathBuf::from_absolute(&root.path)
                        .expect("validated Project root has an absolute path"),
                ),
                name: root.name.clone(),
                purpose: root.purpose.clone(),
            })
            .collect(),
        session_ids: project.session_ids.iter().cloned().collect(),
        default_team_id: project.default_team_id.clone(),
        external_conversation_ids: (!project.external_conversation_ids.is_empty())
            .then(|| project.external_conversation_ids.iter().cloned().collect()),
        materials: project
            .materials
            .iter()
            .map(|material| match material {
                ProjectMaterial::File {
                    path,
                    name,
                    size_bytes,
                } => ProjectMaterialDto::File {
                    path: material_path(path),
                    name: name.clone(),
                    size_bytes: *size_bytes,
                },
                ProjectMaterial::Folder { path, name } => ProjectMaterialDto::Folder {
                    path: material_path(path),
                    name: name.clone(),
                },
                ProjectMaterial::Text { id, name, content } => ProjectMaterialDto::Text {
                    id: id.clone(),
                    name: name.clone(),
                    content: content.clone(),
                },
            })
            .collect(),
    }
}

fn material_path(path: &Path) -> PathUri {
    PathUri::from_absolute_path(
        &AbsolutePathBuf::from_absolute(path)
            .expect("validated Project material has an absolute path"),
    )
}

pub(super) fn summary(project: &Project) -> ProjectSummaryDto {
    let folder_paths = project
        .roots
        .values()
        .map(|root| root.path.as_path())
        .chain(
            project
                .materials
                .iter()
                .filter_map(|material| match material {
                    ProjectMaterial::Folder { path, .. } => Some(path.as_path()),
                    _ => None,
                }),
        )
        .map(material_path)
        .collect();
    ProjectSummaryDto {
        project_id: project.project_id.clone(),
        revision: project.revision,
        created_at_ms: project.created_at_ms,
        updated_at_ms: project.updated_at_ms,
        status: status(project.status),
        name: project.name.clone(),
        icon: project.icon.clone(),
        color: project.color.clone(),
        root_count: project.roots.len() as u64,
        session_count: (project.session_ids.len() + project.external_conversation_ids.len()) as u64,
        session_ids: Some(project.session_ids.iter().cloned().collect()),
        external_conversation_ids: (!project.external_conversation_ids.is_empty())
            .then(|| project.external_conversation_ids.iter().cloned().collect()),
        folder_paths: Some(folder_paths),
        primary_folder: project.primary_folder().map(material_path),
        default_team_id: project.default_team_id.clone(),
    }
}

fn status(status: ProjectStatus) -> ProjectStatusDto {
    match status {
        ProjectStatus::Active => ProjectStatusDto::Active,
        ProjectStatus::Archived => ProjectStatusDto::Archived,
        ProjectStatus::Deleted => ProjectStatusDto::Deleted,
    }
}
