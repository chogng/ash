use crate::GitRepository;
use fs2::FileExt;
use sha2::Digest;
use std::collections::HashMap;
use std::fs::File;
use std::fs::OpenOptions;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;
use tokio::sync::RwLock;
use tokio::sync::RwLockReadGuard;
use tokio::sync::RwLockWriteGuard;

static REPOSITORY_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<RepositoryOperationLock>>>> =
    OnceLock::new();

/// Coordinates repository operations between product hosts and capability processes.
pub struct RepositoryOperationLock {
    repository: PathBuf,
    local: RwLock<()>,
}

/// Holds both the local queue and OS lock until the complete operation finishes.
pub struct RepositoryOperationGuard<'a> {
    file: File,
    _local: RwLockWriteGuard<'a, ()>,
}

/// Allows read-only Git queries to overlap while excluding mutations in every host.
/// Queries using this lease must disable Git's optional index writes. Mutations retain
/// the exclusive operation lease; external Git processes do not participate in either.
pub struct RepositoryReadGuard<'a> {
    file: File,
    _local: RwLockReadGuard<'a, ()>,
}

impl RepositoryOperationLock {
    /// Tokio queues local readers and writers fairly. Only a locally admitted
    /// operation probes the file lock shared with other processes.
    pub async fn lock(&self) -> io::Result<RepositoryOperationGuard<'_>> {
        let local = self.local.write().await;
        let file = self.acquire(FileExt::try_lock_exclusive).await?;
        Ok(RepositoryOperationGuard {
            file,
            _local: local,
        })
    }

    pub async fn read(&self) -> io::Result<RepositoryReadGuard<'_>> {
        let local = self.local.read().await;
        let file = self.acquire(FileExt::try_lock_shared).await?;
        Ok(RepositoryReadGuard {
            file,
            _local: local,
        })
    }

    pub fn try_lock(&self) -> io::Result<RepositoryOperationGuard<'_>> {
        let local = self
            .local
            .try_write()
            .map_err(|_| io::Error::from(io::ErrorKind::WouldBlock))?;
        let file = Self::open(&self.repository)?;
        FileExt::try_lock_exclusive(&file).map_err(lock_error)?;
        Ok(RepositoryOperationGuard {
            file,
            _local: local,
        })
    }

    pub fn try_read(&self) -> io::Result<RepositoryReadGuard<'_>> {
        let local = self
            .local
            .try_read()
            .map_err(|_| io::Error::from(io::ErrorKind::WouldBlock))?;
        let file = Self::open(&self.repository)?;
        FileExt::try_lock_shared(&file).map_err(lock_error)?;
        Ok(RepositoryReadGuard {
            file,
            _local: local,
        })
    }

    async fn acquire(&self, attempt: fn(&File) -> io::Result<()>) -> io::Result<File> {
        let path = self.repository.clone();
        let file = tokio::task::spawn_blocking(move || Self::open(&path))
            .await
            .map_err(io::Error::other)??;
        loop {
            match attempt(&file).map_err(lock_error) {
                Ok(()) => return Ok(file),
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn open(repository: &std::path::Path) -> io::Result<File> {
        // Locks must also work for inspection grants without writing repository metadata.
        // All profiles of the same OS user coordinate on the canonical common directory.
        let directory = dirs::data_local_dir()
            .ok_or_else(|| io::Error::other("Git lock directory unavailable"))?
            .join("com.ash")
            .join("git-locks");
        std::fs::create_dir_all(&directory)?;
        let digest = sha2::Sha256::digest(repository.as_os_str().as_encoded_bytes());
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join(format!("{digest:x}.lock")))
    }
}

// fs2 uses ERROR_LOCK_VIOLATION on Windows, which does not map to WouldBlock.
fn lock_error(error: io::Error) -> io::Error {
    if error.raw_os_error() == fs2::lock_contended_error().raw_os_error() {
        io::Error::new(io::ErrorKind::WouldBlock, error)
    } else {
        error
    }
}

impl Drop for RepositoryOperationGuard<'_> {
    fn drop(&mut self) {
        let _ = FileExt::unlock(&self.file);
    }
}

impl Drop for RepositoryReadGuard<'_> {
    fn drop(&mut self) {
        let _ = FileExt::unlock(&self.file);
    }
}

/// Returns the common-directory lock shared by all checkouts of one repository.
pub fn repository_operation_lock(repository: &GitRepository) -> Arc<RepositoryOperationLock> {
    let key = dunce::simplified(repository.common_dir()).to_path_buf();
    let locks = REPOSITORY_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut locks = locks
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return lock;
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(RepositoryOperationLock {
        repository: key.clone(),
        local: RwLock::new(()),
    });
    locks.insert(key, Arc::downgrade(&lock));
    lock
}

#[cfg(test)]
#[path = "operation_lock_tests.rs"]
mod tests;
