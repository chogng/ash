//! Profile-owned Symphony projects and their retry receipts.

use ash_protocol::CommandId;
use ash_protocol::SymphonyProjectId;
use ash_protocol::TeamId;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use serde::Deserialize;
use serde::Serialize;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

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
    pub name: String,
    pub revision: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub source_folders: Vec<PathBuf>,
    pub default_team_id: Option<TeamId>,
    pub deleted: bool,
}

#[derive(Serialize)]
pub enum Command {
    Create { name: String },
    Rename { name: String },
    AddSourceFolder { folder: PathBuf },
    LinkTeam { team_id: TeamId },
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
            .map(|body| Ok(serde_json::from_str(&body?)?))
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
            return Ok(Mutation::Replayed(serde_json::from_str(&response)?));
        }

        let current = load(&transaction, id)?;
        let now = crate::now();
        let project = match command {
            Command::Create { name } => {
                if current.is_some() || expected_revision != 0 {
                    return Err(Error::Conflict);
                }
                Project {
                    id: id.clone(),
                    name: project_name(&name)?,
                    revision: 1,
                    created_at_ms: now,
                    updated_at_ms: now,
                    source_folders: Vec::new(),
                    default_team_id: None,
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
                    Command::Rename { name } => project.name = project_name(&name)?,
                    Command::AddSourceFolder { folder } => {
                        if !folder.is_absolute() {
                            return Err(Error::Invalid("source folder must be absolute"));
                        }
                        if !project.source_folders.contains(&folder) {
                            project.source_folders.push(folder);
                        }
                    }
                    Command::LinkTeam { team_id } => {
                        if project.default_team_id.is_some() {
                            return Err(Error::Conflict);
                        }
                        project.default_team_id = Some(team_id);
                    }
                    Command::Delete => project.deleted = true,
                    Command::Create { .. } => unreachable!(),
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
        transaction.commit()?;
        Ok(Mutation::Committed(project))
    }
}

fn load(connection: &Connection, id: &SymphonyProjectId) -> Result<Option<Project>, Error> {
    let body = connection
        .query_row(
            "SELECT body FROM symphony_projects WHERE project_id = ?1",
            [id.as_str()],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    body.map(|body| serde_json::from_str(&body).map_err(Error::from))
        .transpose()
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
