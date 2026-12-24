//! Compatibility projection for workflow clients. Projects owns all records and writes.

use ash_projects::Project as SharedProject;
use ash_projects::ProjectCommand;
use ash_projects::ProjectCommandDisposition;
use ash_projects::ProjectCommandRequest;
use ash_projects::ProjectCommit;
use ash_projects::ProjectCoordinator;
use ash_projects::ProjectError;
use ash_projects::ProjectMaterial;
use ash_projects::ProjectScope;
use ash_projects::ProjectStatus;
use ash_protocol::CommandId;
use ash_protocol::ProjectId;
use ash_protocol::SymphonyDisplayOptions;
use ash_protocol::SymphonyGrouping;
use ash_protocol::SymphonyProjectId;
use ash_protocol::TeamId;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteConnectOptions;
use std::collections::HashSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid Symphony project: {0}")]
    Invalid(&'static str),
    #[error("Symphony project not found")]
    NotFound,
    #[error("Symphony project or command changed")]
    Conflict,
    #[error("Symphony project storage: {0}")]
    Storage(#[from] sqlx::Error),
    #[error("Symphony project record: {0}")]
    Record(#[from] serde_json::Error),
    #[error("Shared project storage: {0}")]
    Shared(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Project {
    pub id: SymphonyProjectId,
    #[serde(flatten)]
    pub details: ProjectDetails,
    pub revision: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub default_team_id: Option<TeamId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_display: Option<SymphonyDisplayOptions>,
    #[serde(default)]
    pub archived: bool,
    pub deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct ProjectDetails {
    pub name: String,
    /// An existing team can handle issues without becoming the project's editable Bot roster.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_team_id: Option<TeamId>,
    // Keep the command receipt for a name-only creation identical to older versions.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub repository_urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_folders: Vec<PathBuf>,
}

#[derive(Serialize, Deserialize)]
pub enum Command {
    Create(ProjectDetails),
    Edit(ProjectDetails),
    SetDefaultDisplay(SymphonyDisplayOptions),
    Rename { name: String },
    AddSourceFolder { folder: PathBuf },
    LinkTeam { team_id: TeamId },
    Archive,
    Restore,
    Delete,
}

pub enum Mutation {
    Committed(Project, Box<SharedProject>),
    Replayed(Project),
}

pub struct Catalog(pub Arc<ProjectCoordinator>);

impl From<ProjectError> for Error {
    fn from(error: ProjectError) -> Self {
        match error {
            ProjectError::NotFound(_) => Self::NotFound,
            ProjectError::InvalidInput(_) => Self::Invalid("invalid project details"),
            ProjectError::Storage(message) => Self::Shared(message),
            ProjectError::AlreadyExists(_)
            | ProjectError::CommandConflict
            | ProjectError::RevisionConflict { .. }
            | ProjectError::InvalidTransition(_) => Self::Conflict,
        }
    }
}

fn shared_id(id: &SymphonyProjectId) -> Result<ProjectId, Error> {
    ProjectId::new(id.as_str()).map_err(|_| Error::Invalid("invalid project id"))
}

impl Command {
    fn shared(self) -> Result<ProjectCommand, Error> {
        Ok(match self {
            Self::Create(details) => {
                let details = details.validated()?;
                ProjectCommand::Create {
                    name: details.name,
                    description: details.description,
                    repository_urls: details.repository_urls,
                    issue_team_id: details.issue_team_id,
                    scope: Some(ProjectScope::Code),
                    icon: None,
                    color: None,
                    materials: details
                        .source_folders
                        .into_iter()
                        .map(ProjectMaterial::folder)
                        .collect(),
                }
            }
            Self::Edit(details) => {
                let details = details.validated()?;
                ProjectCommand::Configure {
                    name: details.name,
                    description: details.description,
                    repository_urls: details.repository_urls,
                    folders: details.source_folders,
                    issue_team_id: details.issue_team_id,
                }
            }
            Self::SetDefaultDisplay(display) => {
                validate_display(&display)?;
                ProjectCommand::SetDefaultDisplay { display }
            }
            Self::Rename { name } => ProjectCommand::Rename {
                name: project_name(&name)?,
            },
            Self::AddSourceFolder { folder } => ProjectCommand::AddFolder { folder },
            Self::LinkTeam { team_id } => ProjectCommand::SetDefaultTeam { team_id },
            Self::Archive => ProjectCommand::Archive,
            Self::Restore => ProjectCommand::Restore,
            Self::Delete => ProjectCommand::Delete,
        })
    }
}

impl Project {
    fn from_shared(project: SharedProject) -> Result<Self, Error> {
        let mut source_folders = Vec::new();
        for folder in project.folder_paths() {
            if !source_folders.iter().any(|p| p == folder) {
                source_folders.push(folder.to_owned());
            }
        }
        Ok(Self {
            id: SymphonyProjectId::new(project.project_id.as_str())
                .map_err(|_| Error::Invalid("invalid project id"))?,
            details: ProjectDetails {
                name: project.name,
                description: project.description,
                repository_urls: project.repository_urls,
                issue_team_id: project.issue_team_id,
                source_folders,
            },
            revision: project.revision,
            created_at_ms: project.created_at_ms.unwrap_or_default(),
            updated_at_ms: project.updated_at_ms.unwrap_or_default(),
            default_team_id: project.default_team_id,
            default_display: project.default_display,
            archived: project.status == ProjectStatus::Archived,
            deleted: project.status == ProjectStatus::Deleted,
        })
    }

    fn into_shared(self, project_id: ProjectId) -> SharedProject {
        SharedProject {
            schema_version: ash_projects::PROJECT_SCHEMA_VERSION,
            project_id,
            revision: self.revision,
            created_at_ms: (self.created_at_ms != 0).then_some(self.created_at_ms),
            updated_at_ms: (self.updated_at_ms != 0).then_some(self.updated_at_ms),
            status: if self.deleted {
                ProjectStatus::Deleted
            } else if self.archived {
                ProjectStatus::Archived
            } else {
                ProjectStatus::Active
            },
            scope: Some(ProjectScope::Code),
            name: self.details.name,
            description: self.details.description,
            repository_urls: self.details.repository_urls,
            issue_team_id: self.details.issue_team_id,
            default_team_id: self.default_team_id,
            default_display: self.default_display,
            materials: self
                .details
                .source_folders
                .into_iter()
                .map(ProjectMaterial::folder)
                .collect(),
            primary_folder: None,
            icon: None,
            color: None,
            roots: Default::default(),
            session_ids: Default::default(),
            external_conversation_ids: Default::default(),
        }
    }
}

impl Catalog {
    pub fn list(&self) -> Result<Vec<Project>, Error> {
        self.0
            .list()?
            .into_iter()
            .map(Project::from_shared)
            .collect()
    }

    pub fn read(&self, id: &SymphonyProjectId) -> Result<Project, Error> {
        Project::from_shared(self.0.read(&shared_id(id)?)?)
    }

    pub fn apply(
        &self,
        id: &SymphonyProjectId,
        command_id: &CommandId,
        expected_revision: u64,
        command: Command,
    ) -> Result<Mutation, Error> {
        let result = self.0.apply(ProjectCommandRequest {
            project_id: shared_id(id)?,
            command_id: receipt_id(command_id)?,
            expected_revision,
            command: command.shared()?,
        })?;
        let project = Project::from_shared(result.project.clone())?;
        Ok(match result.disposition {
            ProjectCommandDisposition::Committed => {
                Mutation::Committed(project, Box::new(result.project))
            }
            ProjectCommandDisposition::Replayed => Mutation::Replayed(project),
        })
    }
}

// The retired catalog allowed command IDs already used by Projects.
fn receipt_id(id: &CommandId) -> Result<CommandId, Error> {
    CommandId::new(format!("symphony:{id}")).map_err(|_| Error::Invalid("invalid command id"))
}

impl ProjectDetails {
    pub fn has_github_repository(&self, repository: &str) -> bool {
        self.repository_urls.iter().any(|url| {
            let lower = url.to_ascii_lowercase();
            let path = lower.strip_prefix("git@github.com:").or_else(|| {
                let (scheme, address) = lower.split_once("://")?;
                if !matches!(scheme, "http" | "https" | "ssh" | "git") {
                    return None;
                }
                address
                    .strip_prefix("git@")
                    .unwrap_or(address)
                    .strip_prefix("github.com/")
            });
            path.is_some_and(|path| {
                let path = path.strip_suffix('/').unwrap_or(path);
                path.strip_suffix(".git")
                    .unwrap_or(path)
                    .eq_ignore_ascii_case(repository)
            })
        })
    }

    fn validated(self) -> Result<Self, Error> {
        let name = project_name(&self.name)?;
        let mut repository_urls = Vec::new();
        for value in &self.repository_urls {
            let value = value.trim();
            if !repository_urls.iter().any(|saved| saved == value) {
                repository_urls.push(value.to_owned());
            }
        }
        let mut source_folders = Vec::new();
        for folder in self.source_folders {
            if !folder.is_absolute() {
                return Err(Error::Invalid("source folder must be absolute"));
            }
            if !source_folders.contains(&folder) {
                source_folders.push(folder);
            }
        }
        Ok(Self {
            name,
            issue_team_id: self.issue_team_id,
            description: self.description.trim().to_owned(),
            repository_urls,
            source_folders,
        })
    }
}

/// Read the retired database without changing it. The caller commits imported records,
/// receipts and any scheduler ID remapping together in the profile transaction.
pub async fn import_legacy(
    path: &Path,
    tx: &mut SqliteConnection,
    existing: &[SharedProject],
) -> Result<(Vec<SharedProject>, Vec<ProjectCommit>), Error> {
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    let mut db = SqliteConnection::connect_with(&options).await?;
    let mut legacy = db.begin().await?;
    let records =
        sqlx::query_scalar::<_, String>("SELECT body FROM symphony_projects ORDER BY project_id")
            .fetch_all(&mut *legacy)
            .await?
            .into_iter()
            .map(|body| decode_project(&body))
            .collect::<Result<Vec<_>, _>>()?;
    let mut used: HashSet<_> = existing.iter().map(|p| p.project_id.to_string()).collect();
    let mut remap = std::collections::BTreeMap::new();
    let mut occupied = used.clone();
    occupied.extend(records.iter().map(|p| p.id.to_string()));
    for project in &records {
        if !used.insert(project.id.to_string()) {
            let mut candidate = format!("symphony-{}", project.id);
            while !occupied.insert(candidate.clone()) {
                candidate.insert_str(0, "symphony-");
            }
            remap.insert(
                project.id.to_string(),
                SymphonyProjectId::new(candidate)
                    .map_err(|_| Error::Invalid("invalid migrated id"))?,
            );
        }
    }
    crate::store::remap_projects(tx, &remap).await?;
    let resolve = |id: &SymphonyProjectId| shared_id(remap.get(id.as_str()).unwrap_or(id));
    let mut projects = Vec::new();
    for record in records {
        let id = resolve(&record.id)?;
        projects.push(record.into_shared(id));
    }
    let rows = sqlx::query_as::<_, (String, String, String)>(
        "SELECT command_id,request,response FROM symphony_project_commands",
    )
    .fetch_all(&mut *legacy)
    .await?;
    let mut receipts = Vec::new();
    for (key, request, response) in rows {
        let (id, expected_revision, command): (SymphonyProjectId, u64, Command) =
            serde_json::from_str(&request)?;
        let result = decode_project(&response)?;
        let command_id = CommandId::new(key).map_err(|_| Error::Invalid("invalid command id"))?;
        receipts.push(ProjectCommit {
            request: ProjectCommandRequest {
                project_id: resolve(&id)?,
                command_id: receipt_id(&command_id)?,
                expected_revision,
                command: command.shared()?,
            },
            result: result.into_shared(resolve(&id)?),
        });
    }
    Ok((projects, receipts))
}

fn decode_project(body: &str) -> Result<Project, Error> {
    let project: Project = serde_json::from_str(body)?;
    if let Some(display) = &project.default_display {
        validate_display(display)?;
    }
    Ok(project)
}

fn validate_display(display: &SymphonyDisplayOptions) -> Result<(), Error> {
    if display.columns != SymphonyGrouping::None && display.columns == display.rows {
        return Err(Error::Invalid("duplicate issue grouping"));
    }
    let mut seen = HashSet::new();
    if !display
        .properties
        .iter()
        .all(|property| seen.insert(property))
    {
        return Err(Error::Invalid("duplicate issue display property"));
    }
    Ok(())
}

fn project_name(name: &str) -> Result<String, Error> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 || name.chars().any(char::is_control) {
        return Err(Error::Invalid("name must contain 1 to 200 characters"));
    }
    Ok(name.to_owned())
}

#[cfg(test)]
#[path = "project_catalog_tests.rs"]
mod tests;
