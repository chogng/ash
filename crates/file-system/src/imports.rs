use crate::FileMetadata;
use crate::FileSystem;
use crate::FileSystemError;
use ash_async_utils::CancellationToken;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Seek;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use std::time::Instant;

pub const MAX_FILE_TRANSFER_BYTES: usize = 2 * 1024 * 1024 * 1024;
pub const MAX_FILE_IMPORT_CHUNK_BYTES: usize = 192 * 1024;
const MAX_IMPORTS: usize = 4;
const IDLE_LIMIT: Duration = Duration::from_secs(300);

/// Stages imports for one owner. The caller supplies its directory scope as an
/// opaque identity and resolves fresh write authority before publishing the file.
#[derive(Debug)]
pub struct FileImports<S> {
    uploads: BTreeMap<String, Upload<S>>,
}

#[derive(Debug)]
struct Upload<S> {
    scope: S,
    file: StagedFileImport,
    offset: u64,
    last_activity: Instant,
}

#[derive(Debug)]
pub struct StagedFileImport {
    path: PathBuf,
    staged: File,
    size: u64,
}

impl StagedFileImport {
    pub fn publish(
        mut self,
        files: &dyn FileSystem,
        cancellation: &CancellationToken,
    ) -> Result<FileMetadata, FileSystemError> {
        self.staged
            .rewind()
            .map_err(|error| FileSystemError::Io(error.to_string()))?;
        files.import_file(&self.path, &mut self.staged, self.size, cancellation)
    }
}

#[derive(Debug)]
pub enum FileImportError {
    Duplicate,
    TooLarge,
    InvalidChunkSize,
    NotFound,
    InvalidOffset,
    Incomplete,
    Io(std::io::Error),
}

impl<S> Default for FileImports<S> {
    fn default() -> Self {
        Self {
            uploads: BTreeMap::new(),
        }
    }
}

impl<S: Eq> FileImports<S> {
    pub fn start(
        &mut self,
        id: &str,
        scope: S,
        path: PathBuf,
        size: u64,
    ) -> Result<(), FileImportError> {
        self.uploads
            .retain(|_, upload| upload.last_activity.elapsed() < IDLE_LIMIT);
        if self.uploads.contains_key(id) {
            return Err(FileImportError::Duplicate);
        }
        let reserved: u64 = self.uploads.values().map(|upload| upload.file.size).sum();
        if self.uploads.len() >= MAX_IMPORTS || size > MAX_FILE_TRANSFER_BYTES as u64 - reserved {
            return Err(FileImportError::TooLarge);
        }
        let staged = tempfile::tempfile().map_err(FileImportError::Io)?;
        self.uploads.insert(
            id.to_owned(),
            Upload {
                scope,
                file: StagedFileImport { path, staged, size },
                offset: 0,
                last_activity: Instant::now(),
            },
        );
        Ok(())
    }

    pub fn write(
        &mut self,
        id: &str,
        scope: &S,
        offset: u64,
        bytes: &[u8],
    ) -> Result<(), FileImportError> {
        if bytes.is_empty() || bytes.len() > MAX_FILE_IMPORT_CHUNK_BYTES {
            return Err(FileImportError::InvalidChunkSize);
        }
        let upload = self
            .uploads
            .get_mut(id)
            .filter(|upload| &upload.scope == scope && upload.last_activity.elapsed() < IDLE_LIMIT)
            .ok_or(FileImportError::NotFound)?;
        if offset != upload.offset || bytes.len() as u64 > upload.file.size - upload.offset {
            return Err(FileImportError::InvalidOffset);
        }
        if let Err(error) = upload.file.staged.write_all(bytes) {
            self.uploads.remove(id);
            return Err(FileImportError::Io(error));
        }
        upload.offset += bytes.len() as u64;
        upload.last_activity = Instant::now();
        Ok(())
    }

    pub fn finish(&mut self, id: &str, scope: &S) -> Result<StagedFileImport, FileImportError> {
        let upload = self.take(id, scope)?.ok_or(FileImportError::NotFound)?;
        if upload.offset != upload.file.size || upload.last_activity.elapsed() >= IDLE_LIMIT {
            return Err(FileImportError::Incomplete);
        }
        Ok(upload.file)
    }

    pub fn cancel(&mut self, id: &str, scope: &S) -> Result<(), FileImportError> {
        self.take(id, scope).map(drop)
    }

    fn take(&mut self, id: &str, scope: &S) -> Result<Option<Upload<S>>, FileImportError> {
        if self
            .uploads
            .get(id)
            .is_some_and(|upload| &upload.scope != scope)
        {
            return Err(FileImportError::NotFound);
        }
        Ok(self.uploads.remove(id))
    }
}

#[cfg(test)]
#[path = "imports_tests.rs"]
mod tests;
