//! Profile-owned Symphony projects and their retry receipts.

use ash_protocol::CommandId;
use ash_protocol::SymphonyDisplayOptions;
use ash_protocol::SymphonyGrouping;
use ash_protocol::SymphonyProjectId;
use ash_protocol::TeamId;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use url::Url;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid Symphony project: {0}")]
    Invalid(&'static str),
    #[error("Symphony project not found")]
    NotFound,
    #[error("Symphony project or command changed")]
    Conflict,
    #[error("Symphony project storage: {0}")]
    Storage(#[from] rusqlite::Error),
    #[error("Symphony project record: {0}")]
    Record(#[from] serde_json::Error),
    #[error("Symphony project storage lock poisoned")]
    LockPoisoned,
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

#[derive(Serialize)]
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
    Committed(Project),
    Replayed(Project),
}

/// Persists each revision and its command receipt in the same SQLite transaction.
pub struct Catalog {
    connection: Mutex<Connection>,
}

impl Catalog {
    pub fn open(path: &Path) -> Result<Self, Error> {
        let connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS symphony_projects (
                project_id TEXT PRIMARY KEY, deleted INTEGER NOT NULL, body TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS symphony_project_commands (
                command_id TEXT PRIMARY KEY, request TEXT NOT NULL, response TEXT NOT NULL
             );",
        )?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn list(&self) -> Result<Vec<Project>, Error> {
        let connection = self.connection.lock().map_err(|_| Error::LockPoisoned)?;
        let mut statement = connection
            .prepare("SELECT body FROM symphony_projects WHERE deleted = 0 ORDER BY project_id")?;
        statement
            .query_map([], |row| row.get::<_, String>(0))?
            .map(|body| decode_project(&body?))
            .collect()
    }

    pub fn read(&self, id: &SymphonyProjectId) -> Result<Project, Error> {
        let connection = self.connection.lock().map_err(|_| Error::LockPoisoned)?;
        load(&connection, id)?
            .filter(|project| !project.deleted)
            .ok_or(Error::NotFound)
    }

    pub fn apply(
        &self,
        id: &SymphonyProjectId,
        command_id: &CommandId,
        expected_revision: u64,
        command: Command,
    ) -> Result<Mutation, Error> {
        let mut connection = self.connection.lock().map_err(|_| Error::LockPoisoned)?;
        Self::apply_on(
            &mut connection,
            id,
            command_id,
            expected_revision,
            command,
            false,
        )
    }

    /// Commit the catalog tombstone and scheduler cancellation in one SQLite transaction.
    pub fn delete(
        &self,
        id: &SymphonyProjectId,
        command_id: &CommandId,
        expected_revision: u64,
        store: Option<&crate::Store>,
    ) -> Result<Mutation, Error> {
        let Some(store) = store else {
            return self.apply(id, command_id, expected_revision, Command::Delete);
        };
        let mut connection = self.connection.lock().map_err(|_| Error::LockPoisoned)?;
        store.attach(&connection)?;
        let result = Self::apply_on(
            &mut connection,
            id,
            command_id,
            expected_revision,
            Command::Delete,
            true,
        );
        connection.execute_batch("DETACH DATABASE scheduler")?;
        if matches!(result, Ok(Mutation::Committed(_))) {
            store.changed.notify();
        }
        result
    }

    fn apply_on(
        connection: &mut Connection,
        id: &SymphonyProjectId,
        command_id: &CommandId,
        expected_revision: u64,
        command: Command,
        cascade: bool,
    ) -> Result<Mutation, Error> {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let request = serde_json::to_string(&(id, expected_revision, &command))?;
        let receipt = transaction
            .query_row(
                "SELECT request, response FROM symphony_project_commands WHERE command_id = ?1",
                [command_id.as_str()],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        if let Some((stored, response)) = receipt {
            if stored != request {
                return Err(Error::Conflict);
            }
            return Ok(Mutation::Replayed(decode_project(&response)?));
        }

        let current = load(&transaction, id)?;
        let now = crate::now();
        let project = match command {
            Command::Create(details) => {
                if current.is_some() || expected_revision != 0 {
                    return Err(Error::Conflict);
                }
                Project {
                    id: id.clone(),
                    details: details.validated()?,
                    revision: 1,
                    created_at_ms: now,
                    updated_at_ms: now,
                    default_team_id: None,
                    default_display: None,
                    archived: false,
                    deleted: false,
                }
            }
            command => {
                let mut project = current
                    .filter(|project| !project.deleted)
                    .ok_or(Error::NotFound)?;
                if project.revision != expected_revision {
                    return Err(Error::Conflict);
                }
                match command {
                    Command::Edit(details) => project.details = details.validated()?,
                    Command::SetDefaultDisplay(display) => {
                        validate_display(&display)?;
                        project.default_display = Some(display);
                    }
                    Command::Rename { name } => project.details.name = project_name(&name)?,
                    Command::AddSourceFolder { folder } => {
                        if !folder.is_absolute() {
                            return Err(Error::Invalid("source folder must be absolute"));
                        }
                        if !project.details.source_folders.contains(&folder) {
                            project.details.source_folders.push(folder);
                        }
                    }
                    Command::LinkTeam { team_id } => {
                        if project.default_team_id.is_some() {
                            return Err(Error::Conflict);
                        }
                        project.default_team_id = Some(team_id);
                    }
                    Command::Archive => project.archived = true,
                    Command::Restore => project.archived = false,
                    Command::Delete => project.deleted = true,
                    Command::Create(_) => unreachable!(),
                }
                project.revision = project.revision.checked_add(1).ok_or(Error::Conflict)?;
                project.updated_at_ms = project.updated_at_ms.max(now);
                project
            }
        };
        let body = serde_json::to_string(&project)?;
        transaction.execute(
            "INSERT INTO symphony_projects(project_id, deleted, body) VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id) DO UPDATE SET deleted = excluded.deleted, body = excluded.body",
            params![id.as_str(), project.deleted, body],
        )?;
        transaction.execute(
            "INSERT INTO symphony_project_commands(command_id, request, response) VALUES (?1, ?2, ?3)",
            params![command_id.as_str(), request, body],
        )?;
        if cascade {
            crate::store::retire_project(&transaction, id)?;
        }
        transaction.commit()?;
        Ok(Mutation::Committed(project))
    }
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
            if !is_repository_url(value) {
                return Err(Error::Invalid("invalid repository URL"));
            }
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

fn is_repository_url(value: &str) -> bool {
    if value.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    // Git also accepts SSH addresses in the form user@host:path.
    let ssh_url;
    let url = if value.contains("://") {
        value
    } else if let Some((authority, path)) = value.split_once(':')
        && authority.split_once('@').is_some_and(|(user, host)| {
            !user.is_empty() && !host.is_empty() && !authority.contains('/')
        })
    {
        ssh_url = format!("ssh://{authority}/{path}");
        &ssh_url
    } else {
        return false;
    };
    Url::parse(url).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https" | "ssh" | "git")
            && url.host_str().is_some()
            && !url.path().trim_matches('/').is_empty()
            && url.password().is_none()
            && (url.scheme() == "ssh" || url.username().is_empty())
    })
}

fn load(connection: &Connection, id: &SymphonyProjectId) -> Result<Option<Project>, Error> {
    let body = connection
        .query_row(
            "SELECT body FROM symphony_projects WHERE project_id = ?1",
            [id.as_str()],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    body.as_deref().map(decode_project).transpose()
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
