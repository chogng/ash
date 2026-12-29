#![deny(unsafe_code)]

use std::fs;
use std::io;
use std::path::Path;
use std::path::PathBuf;

/// Profile database and cache paths.
#[derive(Clone, Debug)]
pub struct StateRuntime {
    profile_root: PathBuf,
    database_path: PathBuf,
    connectors_database_path: PathBuf,
    memories_database_path: PathBuf,
    learning_database_path: PathBuf,
    writer_leases_root: PathBuf,
    cache_root: PathBuf,
}

impl StateRuntime {
    pub fn open(profile_root: impl AsRef<Path>) -> io::Result<Self> {
        fs::create_dir_all(profile_root.as_ref())?;
        let profile_root = fs::canonicalize(profile_root.as_ref())?;
        let cache_root = profile_root.join("cache");
        let boundary = ash_utils_path::CanonicalPathRoot::new(&profile_root)?;
        boundary
            .inspect_without_symlinks(&cache_root)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        fs::create_dir_all(&cache_root)?;
        Ok(Self {
            database_path: profile_root.join("state.sqlite3"),
            connectors_database_path: profile_root.join("connectors.sqlite3"),
            memories_database_path: profile_root.join("memories.sqlite3"),
            learning_database_path: profile_root.join("learning.sqlite3"),
            writer_leases_root: profile_root.join("leases"),
            profile_root,
            cache_root,
        })
    }

    /// Returns the profile root that contains durable state and rebuildable cache data.
    pub fn profile_root(&self) -> &Path {
        &self.profile_root
    }

    /// Returns the shared profile database path.
    pub fn database_path(&self) -> &Path {
        &self.database_path
    }

    /// Returns the durable Connector authority database path for this profile.
    pub fn connectors_database_path(&self) -> &Path {
        &self.connectors_database_path
    }

    /// Returns the database for Memories, independent of the legacy Memories tables.
    pub fn memories_database_path(&self) -> &Path {
        &self.memories_database_path
    }

    /// Returns the database for Knowledge, learning work and version-specific outcomes.
    pub fn learning_database_path(&self) -> &Path {
        &self.learning_database_path
    }

    /// Returns the directory containing Session and Thread writer lease files.
    pub fn writer_leases_root(&self) -> &Path {
        &self.writer_leases_root
    }

    pub fn cache_root(&self) -> &Path {
        &self.cache_root
    }
}
