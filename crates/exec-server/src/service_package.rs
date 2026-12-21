//! Private, content-addressed service packages scoped to the authenticated
//! execution environment. Publication never changes the configured root.
use crate::ExecutionEnvironment;
use ash_file_access::Dir;
use ash_plugin_materialization::MAX_ARCHIVE_BYTES;
use ash_plugin_materialization::PluginArchive;
use ash_plugin_materialization::export_service_package;
use ash_plugin_materialization::service_package_digest;
use exec_server_protocol::ExecError;
use exec_server_protocol::ExecutionConstraints;
use exec_server_protocol::MAX_FILE_CHUNK_BYTES;
use exec_server_protocol::ProcessInput;
use exec_server_protocol::ProcessStart;
use exec_server_protocol::Request;
use exec_server_protocol::Response;
use exec_server_protocol::ServicePackageTransfer as Transfer;
use std::collections::HashMap;
use std::fs::File;
use std::io;
use std::io::Read;
use std::io::Seek;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

type Digest = [u8; 32];
const UPLOAD_TTL: Duration = Duration::from_secs(120);
const CACHE_TTL: Duration = Duration::from_secs(3600);
const MAX_UPLOADS: usize = 4;
const MAX_CACHED: usize = 32;

/// Bind the start request to the full package. Only a miss exports bytes.
/// Each transfer and activation has a separate authority/cancellation check.
pub fn sync_service_package(
    environment: &ExecutionEnvironment,
    root: &Path,
    start: &mut ProcessStart,
    check: impl Fn() -> io::Result<()>,
) -> io::Result<()> {
    let invalid = || io::Error::other("Invalid isolated service package transfer");
    start.validate().map_err(|_| invalid())?;
    let ProcessInput::IsolatedStdio { sha256 } = &mut start.input else {
        return Err(invalid());
    };
    check()?;
    let digest = service_package_digest(root).map_err(io::Error::other)?;
    *sha256 = digest;
    let request = |transfer| {
        let response = environment
            .request(Request::ServicePackage {
                start: start.clone(),
                transfer,
            })
            .map_err(io::Error::other)?;
        match response {
            Response::ServicePackage { ready } => Ok(ready),
            _ => Err(invalid()),
        }
    };
    check()?;
    if !request(Transfer::Begin)? {
        let result = (|| {
            check()?;
            let archive = export_service_package(root, digest).map_err(io::Error::other)?;
            let mut offset = 0;
            for chunk in archive.chunks(MAX_FILE_CHUNK_BYTES) {
                check()?;
                if request(Transfer::Chunk {
                    offset,
                    bytes: chunk.to_vec(),
                })? {
                    return Err(invalid());
                }
                offset += chunk.len() as u64;
            }
            check()?;
            if !request(Transfer::Commit)? {
                return Err(invalid());
            }
            Ok(())
        })();
        if result.is_err() {
            let _ = request(Transfer::Abort);
        }
        result?;
    }
    check()
}

struct Upload {
    start: ProcessStart,
    constraints: ExecutionConstraints,
    archive: File,
    offset: u64,
    touched: Instant,
}

struct Cached {
    package: Arc<PluginArchive>,
    touched: Instant,
}

#[derive(Default)]
struct Cache {
    uploads: HashMap<String, Upload>,
    packages: HashMap<Digest, Cached>,
    sweeping: bool,
}

impl Cache {
    fn sweep(&mut self, low_space: bool) {
        self.uploads
            .retain(|_, upload| upload.touched.elapsed() < UPLOAD_TTL);
        self.packages.retain(|_, entry| {
            Arc::strong_count(&entry.package) > 1
                || entry.touched.elapsed() < if low_space { UPLOAD_TTL } else { CACHE_TTL }
        });
    }

    fn publish(&mut self, digest: Digest, package: PluginArchive) -> Result<(), ExecError> {
        if let Some(cached) = self.packages.get_mut(&digest) {
            cached.touched = Instant::now();
            return Ok(());
        }
        if self.packages.len() >= MAX_CACHED {
            let oldest = self
                .packages
                .iter()
                .filter(|(_, cached)| Arc::strong_count(&cached.package) == 1)
                .min_by_key(|(_, cached)| cached.touched)
                .map(|(digest, _)| *digest)
                .ok_or(ExecError::Busy)?;
            self.packages.remove(&oldest);
        }
        self.packages.insert(
            digest,
            Cached {
                package: Arc::new(package),
                touched: Instant::now(),
            },
        );
        Ok(())
    }
}

#[derive(Default)]
pub(crate) struct ServicePackages(Arc<Mutex<Cache>>);

impl ServicePackages {
    // Idle hosts also discard abandoned uploads. A weak reference lets shutdown
    // release the cache immediately, including all private temporary directories.
    fn start_sweep(&self, cache: &mut Cache) -> Result<(), ExecError> {
        if !cache.sweeping {
            let weak = Arc::downgrade(&self.0);
            std::thread::Builder::new()
                .name("exec-package-cleanup".into())
                .spawn(move || {
                    loop {
                        std::thread::sleep(Duration::from_secs(60));
                        let Some(state) = weak.upgrade() else { return };
                        let low_space = ash_utils_process::resource_protection::low_disk_space(
                            &std::env::temp_dir(),
                        );
                        let Ok(mut cache) = state.lock() else { return };
                        cache.sweep(low_space);
                        if cache.uploads.is_empty() && cache.packages.is_empty() {
                            cache.sweeping = false;
                            return;
                        }
                    }
                })
                .map_err(|_| ExecError::Io)?;
            cache.sweeping = true;
        }
        Ok(())
    }

    pub(crate) fn transfer(
        &self,
        start: ProcessStart,
        transfer: Transfer,
        constraints: &ExecutionConstraints,
    ) -> Result<bool, ExecError> {
        let ProcessInput::IsolatedStdio { sha256 } = start.input else {
            return Err(ExecError::InvalidInput);
        };
        let mut cache = self.0.lock().map_err(|_| ExecError::Busy)?;
        let id = &start.operation_id;
        if let Some(upload) = cache.uploads.get(id)
            && (&upload.constraints != constraints || upload.start != start)
        {
            return Err(ExecError::Conflict);
        }
        match transfer {
            Transfer::Begin => {
                if let Some(entry) = cache.packages.get_mut(&sha256) {
                    entry.touched = Instant::now();
                    return Ok(true);
                }
                if cache.uploads.contains_key(id) {
                    return Err(ExecError::Conflict);
                }
                if cache.uploads.len() >= MAX_UPLOADS {
                    return Err(ExecError::Busy);
                }
                self.start_sweep(&mut cache)?;
                cache.uploads.insert(
                    id.clone(),
                    Upload {
                        start,
                        constraints: constraints.clone(),
                        archive: tempfile::tempfile().map_err(|_| ExecError::Io)?,
                        offset: 0,
                        touched: Instant::now(),
                    },
                );
                Ok(false)
            }
            Transfer::Chunk { offset, bytes } => {
                let upload = cache.uploads.get_mut(id).ok_or(ExecError::NotFound)?;
                if offset != upload.offset
                    || bytes.is_empty()
                    || bytes.len() > MAX_FILE_CHUNK_BYTES
                    || offset + bytes.len() as u64 > MAX_ARCHIVE_BYTES
                {
                    return Err(ExecError::InvalidInput);
                }
                upload
                    .archive
                    .write_all(&bytes)
                    .map_err(|_| ExecError::Io)?;
                upload.offset += bytes.len() as u64;
                upload.touched = Instant::now();
                Ok(false)
            }
            Transfer::Commit => {
                let mut upload = cache.uploads.remove(id).ok_or(ExecError::NotFound)?;
                upload.archive.rewind().map_err(|_| ExecError::Io)?;
                let mut bytes = Vec::with_capacity(upload.offset as usize);
                upload
                    .archive
                    .take(MAX_ARCHIVE_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|_| ExecError::Io)?;
                let package = PluginArchive::unpack(&bytes).map_err(|_| ExecError::InvalidInput)?;
                package
                    .verified_service_root(sha256)
                    .map_err(|_| ExecError::Conflict)?;
                cache.publish(sha256, package)?;
                Ok(true)
            }
            Transfer::Abort => {
                cache.uploads.remove(id);
                Ok(false)
            }
        }
    }

    pub(crate) fn acquire(
        &self,
        digest: Digest,
        entry: &Path,
    ) -> Result<(Dir, Arc<PluginArchive>), ExecError> {
        let package = {
            let mut cache = self.0.lock().map_err(|_| ExecError::Busy)?;
            let cached = cache.packages.get_mut(&digest).ok_or(ExecError::NotFound)?;
            cached.touched = Instant::now();
            cached.package.clone()
        };
        let root = package.verified_service_root(digest).map_err(|_| {
            if let Ok(mut cache) = self.0.lock() {
                cache
                    .packages
                    .retain(|_, cached| !Arc::ptr_eq(&cached.package, &package));
            }
            ExecError::Conflict
        })?;
        let dir = Dir::open_local(&root).map_err(|_| ExecError::Io)?;
        let path = dir
            .resolve_existing(entry)
            .map_err(|_| ExecError::PermissionDenied)?;
        if !matches!(dir.strip_canonical_prefix(&root), Ok(suffix) if suffix.as_os_str().is_empty())
            || path != dir.canonical_path().join(entry)
            || !path.is_file()
        {
            return Err(ExecError::PermissionDenied);
        }
        Ok((dir, package))
    }
}

#[cfg(test)]
#[path = "service_package_tests.rs"]
mod tests;
