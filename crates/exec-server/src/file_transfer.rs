//! Revision-pinned reads and bounded uploads owned by the execution host.

use crate::Error;
use ash_async_utils::CancellationToken;
use ash_file_access::Permission;
use ash_file_system::FileReadSnapshot;
use ash_file_system::FileSystem;
use ash_file_system::FileWriteCondition;
use ash_file_system::LocalFileSystem;
use exec_server_protocol::ExecError;
use exec_server_protocol::FileChunk;
use exec_server_protocol::FileContent;
use exec_server_protocol::FileWriteState;
use exec_server_protocol::MAX_FILE_BYTES;
use exec_server_protocol::MAX_FILE_CHUNK_BYTES;
use exec_server_protocol::Request;
use exec_server_protocol::Response;
use exec_server_protocol::WriteCondition;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::PoisonError;
use std::sync::TryLockError;
use std::time::Duration;
use std::time::Instant;

const MAX_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
const MAX_RECORDS: usize = 1024;
const UPLOAD_LIFETIME: Duration = Duration::from_secs(60);
const RESULT_LIFETIME: Duration = Duration::from_secs(60 * 60);
const MAX_READ_BYTES: usize = 64 * 1024 * 1024;
const READ_LIFETIME: Duration = Duration::from_secs(60);

type ReadKey = (String, String);

struct CachedRead {
    snapshot: Arc<ReservedSnapshot>,
    updated: Instant,
}

struct ReservedSnapshot {
    file: FileReadSnapshot,
    _reservation: ReadReservation,
}

enum ReadAdmission {
    Cached(Arc<ReservedSnapshot>),
    Cold(ReadReservation),
}

#[derive(Default)]
struct ReadBudget {
    bytes: usize,
    records: usize,
}

/// Charges a cold read at its maximum size until its actual size is known. A cached
/// snapshot keeps this charge even if its cache entry is removed during validation.
struct ReadReservation {
    budget: Arc<Mutex<ReadBudget>>,
    bytes: usize,
}

impl ReadReservation {
    fn reserve(budget: &Arc<Mutex<ReadBudget>>) -> Result<Self, ExecError> {
        let mut usage = budget.lock().map_err(|_| ExecError::Busy)?;
        if usage.records >= MAX_RECORDS || usage.bytes + MAX_FILE_BYTES > MAX_READ_BYTES {
            return Err(ExecError::Busy);
        }
        usage.bytes += MAX_FILE_BYTES;
        usage.records += 1;
        Ok(Self {
            budget: Arc::clone(budget),
            bytes: MAX_FILE_BYTES,
        })
    }

    fn shrink_to(&mut self, bytes: usize) {
        let mut usage = self.budget.lock().unwrap_or_else(PoisonError::into_inner);
        usage.bytes -= self.bytes - bytes;
        self.bytes = bytes;
    }
}

impl Drop for ReadReservation {
    fn drop(&mut self) {
        let mut usage = self.budget.lock().unwrap_or_else(PoisonError::into_inner);
        usage.bytes -= self.bytes;
        usage.records -= 1;
    }
}

struct Upload {
    scope_identity: String,
    path: String,
    total_bytes: usize,
    condition: WriteCondition,
    content_revision: String,
    progress: Mutex<UploadProgress>,
}

struct UploadProgress {
    state: UploadState,
    updated: Instant,
}

enum UploadState {
    Receiving(Vec<u8>),
    Committed,
    Aborted,
    Rejected(ExecError),
    OutcomeUnknown,
}

impl Upload {
    fn lock_progress(&self) -> MutexGuard<'_, UploadProgress> {
        self.progress
            .lock()
            .unwrap_or_else(|error| self.recover_progress(error))
    }

    fn observation(&self, state: &UploadState) -> FileWriteState {
        match state {
            UploadState::Receiving(bytes) => FileWriteState::Uploading {
                next_offset: bytes.len() as u64,
            },
            UploadState::Committed => FileWriteState::Committed {
                revision: self.content_revision.clone(),
            },
            UploadState::Aborted => FileWriteState::Aborted,
            UploadState::Rejected(error) => FileWriteState::Rejected {
                error: error.clone(),
            },
            UploadState::OutcomeUnknown => FileWriteState::OutcomeUnknown,
        }
    }

    fn recover_progress<'a>(
        &self,
        poisoned: PoisonError<MutexGuard<'a, UploadProgress>>,
    ) -> MutexGuard<'a, UploadProgress> {
        let mut progress = poisoned.into_inner();
        if matches!(progress.state, UploadState::Receiving(_)) {
            // A panic during commit cannot prove that the filesystem was unchanged.
            progress.finish(UploadState::OutcomeUnknown, Instant::now());
        }
        self.progress.clear_poison();
        progress
    }
}

impl UploadProgress {
    fn finish(&mut self, state: UploadState, now: Instant) {
        self.state = state;
        self.updated = now;
    }
}

#[derive(Default)]
pub(super) struct FileTransfers {
    uploads: Mutex<BTreeMap<String, Arc<Upload>>>,
    reads: Mutex<BTreeMap<ReadKey, CachedRead>>,
    read_budget: Arc<Mutex<ReadBudget>>,
}

impl FileTransfers {
    pub(super) fn upload_path(&self, operation_id: &str) -> Result<String, ExecError> {
        exec_server_protocol::validate_id(operation_id)?;
        self.uploads
            .lock()
            .map_err(|_| ExecError::Busy)?
            .get(operation_id)
            .map(|upload| upload.path.clone())
            .ok_or(ExecError::NotFound)
    }

    pub(super) fn read(
        &self,
        files: &LocalFileSystem,
        path: &str,
        offset: u64,
        expected_revision: Option<&str>,
    ) -> Result<FileChunk, ExecError> {
        self.read_chunk(
            path,
            offset,
            expected_revision,
            || {
                files
                    .read_file_snapshot(Path::new(path), MAX_FILE_BYTES)
                    .map_err(file_error)
            },
            |snapshot| {
                files
                    .validate_file_snapshot(Path::new(path), snapshot)
                    .map_err(file_error)
            },
        )
    }

    fn read_chunk(
        &self,
        path: &str,
        offset: u64,
        expected_revision: Option<&str>,
        load_snapshot: impl FnOnce() -> Result<FileReadSnapshot, ExecError>,
        validate_snapshot: impl FnOnce(&FileReadSnapshot) -> Result<(), ExecError>,
    ) -> Result<FileChunk, ExecError> {
        exec_server_protocol::validate_path(path)?;
        if offset > MAX_FILE_BYTES as u64 || (offset != 0 && expected_revision.is_none()) {
            return Err(ExecError::InvalidInput);
        }
        let admission = {
            let mut reads = self.reads.lock().map_err(|_| ExecError::Busy)?;
            expire_reads(&mut reads, Instant::now());
            let cached = expected_revision
                .and_then(|revision| reads.get(&(path.to_owned(), revision.to_owned())));
            match cached {
                Some(cached) => ReadAdmission::Cached(Arc::clone(&cached.snapshot)),
                None => ReadAdmission::Cold(ReadReservation::reserve(&self.read_budget)?),
            }
        };

        let (snapshot, cached) = match admission {
            ReadAdmission::Cached(snapshot) => (snapshot, true),
            ReadAdmission::Cold(mut reservation) => {
                let file = load_snapshot()?;
                reservation.shrink_to(file.content().bytes.len());
                (
                    Arc::new(ReservedSnapshot {
                        file,
                        _reservation: reservation,
                    }),
                    false,
                )
            }
        };

        let content = snapshot.file.content();
        let chunk = (|| {
            if cached {
                // A cached range still needs a live lease and the same file identity.
                validate_snapshot(&snapshot.file)?;
            }
            if expected_revision.is_some_and(|revision| revision != content.revision) {
                return Err(ExecError::Conflict);
            }
            let offset = offset as usize;
            if offset > content.bytes.len() {
                return Err(ExecError::InvalidInput);
            }
            let end = (offset + MAX_FILE_CHUNK_BYTES).min(content.bytes.len());
            Ok(FileChunk {
                bytes: content.bytes[offset..end].to_vec(),
                revision: content.revision.clone(),
                offset: offset as u64,
                total_bytes: content.bytes.len() as u64,
            })
        })();
        let retain = chunk
            .as_ref()
            .is_ok_and(|chunk| chunk.offset + (chunk.bytes.len() as u64) < chunk.total_bytes);
        if cached || retain {
            let mut reads = self.reads.lock().map_err(|_| ExecError::Busy)?;
            let key = (path.to_owned(), content.revision.clone());
            if cached {
                // Never revive a released entry or evict a newer snapshot for the same key.
                if let Some(entry) = reads.get_mut(&key)
                    && Arc::ptr_eq(&entry.snapshot, &snapshot)
                {
                    if retain {
                        entry.updated = Instant::now();
                    } else {
                        reads.remove(&key);
                    }
                }
            } else {
                reads.insert(
                    key,
                    CachedRead {
                        snapshot,
                        updated: Instant::now(),
                    },
                );
            }
        }
        chunk
    }

    pub(super) fn release_read(&self, path: &str, revision: &str) -> Result<(), ExecError> {
        exec_server_protocol::validate_path(path)?;
        if !crate::transport::valid_token(revision) {
            return Err(ExecError::InvalidInput);
        }
        let mut reads = self.reads.lock().map_err(|_| ExecError::Busy)?;
        expire_reads(&mut reads, Instant::now());
        reads.remove(&(path.to_owned(), revision.to_owned()));
        Ok(())
    }

    pub(super) fn write(
        &self,
        files: &LocalFileSystem,
        request: Request,
        scope_identity: &str,
    ) -> Result<FileWriteState, ExecError> {
        let operation_id = match &request {
            Request::FileWriteBegin { operation_id, .. }
            | Request::FileWriteChunk { operation_id, .. }
            | Request::FileWriteCommit { operation_id }
            | Request::FileWriteAbort { operation_id }
            | Request::FileWriteStatus { operation_id } => operation_id,
            Request::Constrained { .. }
            | Request::EnvironmentInfo
            | Request::ServicePackage { .. }
            | Request::ProcessStart(_)
            | Request::ProcessNetworkRequests { .. }
            | Request::ResolveProcessNetworkRequest { .. }
            | Request::ProcessRead(_)
            | Request::ProcessCancel { .. }
            | Request::ProcessWrite { .. }
            | Request::ProcessResize { .. }
            | Request::ProcessInterrupt { .. }
            | Request::ProcessCloseInput { .. }
            | Request::FileRead { .. }
            | Request::FileReadRelease { .. } => {
                unreachable!("only file upload requests enter this handler")
            }
        };
        exec_server_protocol::validate_id(operation_id)?;
        if let Request::FileWriteBegin {
            operation_id,
            path,
            total_bytes,
            content_revision,
            condition,
        } = request
        {
            exec_server_protocol::validate_path(&path)?;
            if total_bytes > MAX_FILE_BYTES as u64
                || !crate::transport::valid_token(&content_revision)
                || matches!(&condition, WriteCondition::ExpectedRevision(revision) if !crate::transport::valid_token(revision))
            {
                return Err(ExecError::InvalidInput);
            }
            files
                .ensure_permission(Permission::WriteFiles)
                .map_err(file_error)?;
            let mut uploads = self.uploads.lock().map_err(|_| ExecError::Busy)?;
            let reserved = expire_uploads(&mut uploads, Instant::now());
            if let Some(upload) = uploads.get(&operation_id) {
                if upload.scope_identity != scope_identity
                    || upload.path != path
                    || upload.total_bytes as u64 != total_bytes
                    || upload.condition != condition
                    || upload.content_revision != content_revision
                {
                    return Err(ExecError::Conflict);
                }
                let upload = Arc::clone(upload);
                drop(uploads);
                let progress = upload.lock_progress();
                return Ok(upload.observation(&progress.state));
            }
            if uploads.len() >= MAX_RECORDS || reserved + total_bytes as usize > MAX_UPLOAD_BYTES {
                return Err(ExecError::Busy);
            }
            uploads.insert(
                operation_id,
                Arc::new(Upload {
                    scope_identity: scope_identity.into(),
                    path,
                    total_bytes: total_bytes as usize,
                    condition,
                    content_revision,
                    progress: Mutex::new(UploadProgress {
                        state: UploadState::Receiving(Vec::with_capacity(total_bytes as usize)),
                        updated: Instant::now(),
                    }),
                }),
            );
            return Ok(FileWriteState::Uploading { next_offset: 0 });
        }
        let upload = {
            let mut uploads = self.uploads.lock().map_err(|_| ExecError::Busy)?;
            expire_uploads(&mut uploads, Instant::now());
            uploads
                .get(operation_id)
                .cloned()
                .ok_or(ExecError::NotFound)?
        };
        if upload.scope_identity != scope_identity {
            return Err(ExecError::Conflict);
        }
        // Serialize publication and observation for this operation without holding the table.
        let mut progress = upload.lock_progress();
        match request {
            Request::FileWriteChunk { offset, bytes, .. } => {
                if bytes.is_empty() || bytes.len() > MAX_FILE_CHUNK_BYTES {
                    return Err(ExecError::InvalidInput);
                }
                let UploadState::Receiving(pending) = &mut progress.state else {
                    return Err(ExecError::Conflict);
                };
                if offset != pending.len() as u64
                    || bytes.len() > upload.total_bytes - pending.len()
                {
                    return Err(ExecError::Conflict);
                }
                pending.extend_from_slice(&bytes);
                progress.updated = Instant::now();
            }
            Request::FileWriteCommit { .. } => {
                if let UploadState::Receiving(bytes) = &progress.state {
                    if bytes.len() != upload.total_bytes {
                        return Err(ExecError::Conflict);
                    }
                    let condition = match &upload.condition {
                        WriteCondition::MissingOrEmpty => FileWriteCondition::MissingOrEmpty,
                        WriteCondition::ExpectedRevision(revision) => {
                            FileWriteCondition::ExpectedRevision(revision.clone())
                        }
                    };
                    // The revision check and publication share the filesystem owner's write lock.
                    // Keep the terminal receipt so a lost response can be observed without publishing again.
                    let result = if ash_file_system::file_revision(bytes) != upload.content_revision
                    {
                        UploadState::Rejected(ExecError::Conflict)
                    } else {
                        match files.write_file_with_condition(
                            Path::new(&upload.path),
                            bytes,
                            MAX_FILE_BYTES,
                            &condition,
                        ) {
                            Ok(_) => UploadState::Committed,
                            // The filesystem contract can fail while reading metadata after
                            // publication. An IO error therefore cannot prove the file was unchanged.
                            Err(
                                ash_file_system::FileSystemError::Io(_)
                                | ash_file_system::FileSystemError::WriteOutcomeUnknown,
                            ) => UploadState::OutcomeUnknown,
                            Err(error) => UploadState::Rejected(file_error(error)),
                        }
                    };
                    progress.finish(result, Instant::now());
                }
            }
            Request::FileWriteAbort { .. } => {
                if matches!(progress.state, UploadState::Receiving(_)) {
                    progress.finish(UploadState::Aborted, Instant::now());
                }
            }
            Request::FileWriteStatus { .. } => {}
            Request::FileWriteBegin { .. }
            | Request::Constrained { .. }
            | Request::EnvironmentInfo
            | Request::ServicePackage { .. }
            | Request::ProcessStart(_)
            | Request::ProcessNetworkRequests { .. }
            | Request::ResolveProcessNetworkRequest { .. }
            | Request::ProcessRead(_)
            | Request::ProcessCancel { .. }
            | Request::ProcessWrite { .. }
            | Request::ProcessResize { .. }
            | Request::ProcessInterrupt { .. }
            | Request::ProcessCloseInput { .. }
            | Request::FileRead { .. }
            | Request::FileReadRelease { .. } => {
                unreachable!("begin is handled before looking up an upload")
            }
        }
        Ok(upload.observation(&progress.state))
    }
}

fn expire_uploads(uploads: &mut BTreeMap<String, Arc<Upload>>, now: Instant) -> usize {
    let mut reserved = 0;
    uploads.retain(|_, upload| {
        let mut progress = match upload.progress.try_lock() {
            Ok(progress) => progress,
            Err(TryLockError::Poisoned(error)) => upload.recover_progress(error),
            Err(TryLockError::WouldBlock) => {
                // Do not wait with the table locked, and do not free in-flight bytes.
                reserved += upload.total_bytes;
                return true;
            }
        };
        if matches!(progress.state, UploadState::Receiving(_)) {
            if now.duration_since(progress.updated) < UPLOAD_LIFETIME {
                reserved += upload.total_bytes;
            } else {
                progress.finish(UploadState::Aborted, now);
            }
        }
        now.duration_since(progress.updated) < RESULT_LIFETIME
    });
    reserved
}

fn expire_reads(reads: &mut BTreeMap<ReadKey, CachedRead>, now: Instant) {
    reads.retain(|_, read| {
        Arc::strong_count(&read.snapshot) > 1 || now.duration_since(read.updated) < READ_LIFETIME
    });
}

pub(super) fn read_file(
    request: impl Fn(Request) -> Result<Response, Error>,
    path: &str,
    cancellation: &CancellationToken,
) -> Result<FileContent, Error> {
    exec_server_protocol::validate_path(path).map_err(Error::Remote)?;
    let mut bytes = Vec::new();
    let mut revision = None;
    let mut size = None;
    let result = (|| loop {
        check_cancelled(cancellation)?;
        let Response::File(chunk) = request(Request::FileRead {
            path: path.into(),
            offset: bytes.len() as u64,
            expected_revision: revision.clone(),
        })?
        else {
            return Err(Error::Protocol);
        };
        if chunk.offset != bytes.len() as u64
            || chunk.total_bytes > MAX_FILE_BYTES as u64
            || chunk.bytes.len() > MAX_FILE_CHUNK_BYTES
            || chunk.offset + chunk.bytes.len() as u64 > chunk.total_bytes
            || (chunk.bytes.is_empty() && chunk.offset != chunk.total_bytes)
            || revision
                .as_ref()
                .is_some_and(|revision| revision != &chunk.revision)
            || size.is_some_and(|size| size != chunk.total_bytes)
            || !crate::transport::valid_token(&chunk.revision)
        {
            return Err(Error::Protocol);
        }
        size = Some(chunk.total_bytes);
        revision = Some(chunk.revision);
        bytes.extend(chunk.bytes);
        if bytes.len() as u64 == chunk.total_bytes {
            let revision = revision.clone().expect("a completed read has a revision");
            if ash_file_system::file_revision(&bytes) != revision {
                return Err(Error::Protocol);
            }
            return Ok(FileContent { bytes, revision });
        }
    })();
    if result.is_err()
        && let Some(revision) = revision
    {
        // Failed or cancelled clients release retained bytes; a lost first response is bounded
        // by the host's read lease expiry and environment lifetime.
        let _ = request(Request::FileReadRelease {
            path: path.into(),
            revision,
        });
    }
    result
}

pub(super) fn write_file(
    request: impl Fn(Request) -> Result<Response, Error>,
    operation_id: &str,
    path: &str,
    bytes: &[u8],
    condition: WriteCondition,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    exec_server_protocol::validate_id(operation_id).map_err(Error::Remote)?;
    exec_server_protocol::validate_path(path).map_err(Error::Remote)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(Error::Remote(ExecError::InvalidInput));
    }
    check_cancelled(cancellation)?;
    let state = request(Request::FileWriteBegin {
        operation_id: operation_id.into(),
        path: path.into(),
        total_bytes: bytes.len() as u64,
        content_revision: ash_file_system::file_revision(bytes),
        condition,
    })
    .and_then(write_state)
    .map_err(upload_error)?;
    match state {
        FileWriteState::Uploading { next_offset: 0 } => {}
        state => return committed(state, bytes),
    }
    for (index, chunk) in bytes.chunks(MAX_FILE_CHUNK_BYTES).enumerate() {
        if let Err(error) = check_cancelled(cancellation) {
            let _ = request(Request::FileWriteAbort {
                operation_id: operation_id.into(),
            });
            return Err(error);
        }
        let offset = index * MAX_FILE_CHUNK_BYTES;
        let state = request(Request::FileWriteChunk {
            operation_id: operation_id.into(),
            offset: offset as u64,
            bytes: chunk.to_vec(),
        })
        .and_then(write_state)
        .map_err(upload_error)?;
        if state
            != (FileWriteState::Uploading {
                next_offset: (offset + chunk.len()) as u64,
            })
        {
            return Err(Error::Protocol);
        }
    }
    if let Err(error) = check_cancelled(cancellation) {
        let _ = request(Request::FileWriteAbort {
            operation_id: operation_id.into(),
        });
        return Err(error);
    }
    let response = request(Request::FileWriteCommit {
        operation_id: operation_id.into(),
    });
    let response = match response {
        // Observation is safe after a lost commit response; no begin/chunk/commit is repeated.
        Err(Error::Transport(error)) => match request(Request::FileWriteStatus {
            operation_id: operation_id.into(),
        }) {
            Ok(Response::FileWrite(
                state @ (FileWriteState::Committed { .. }
                | FileWriteState::Rejected { .. }
                | FileWriteState::OutcomeUnknown
                | FileWriteState::Aborted),
            )) => Response::FileWrite(state),
            _ => return Err(Error::Transport(error)),
        },
        response => response?,
    };
    committed(write_state(response)?, bytes)
}

fn write_state(response: Response) -> Result<FileWriteState, Error> {
    match response {
        Response::FileWrite(state) => Ok(state),
        _ => Err(Error::Protocol),
    }
}

fn upload_error(error: Error) -> Error {
    // Only Commit can publish. Losing a Begin/Chunk response can leave upload resources,
    // but cannot make the destination file's contents uncertain.
    match error {
        Error::Transport(_) | Error::Protocol => Error::FileNotPublished(error.to_string()),
        Error::Remote(_)
        | Error::Cancelled(_)
        | Error::OutcomeUnknown
        | Error::FileNotPublished(_) => error,
    }
}
fn committed(state: FileWriteState, bytes: &[u8]) -> Result<(), Error> {
    match state {
        FileWriteState::Committed { revision }
            if revision == ash_file_system::file_revision(bytes) =>
        {
            Ok(())
        }
        FileWriteState::Rejected { error } => Err(Error::Remote(error)),
        FileWriteState::OutcomeUnknown => Err(Error::OutcomeUnknown),
        FileWriteState::Aborted => Err(Error::Remote(ExecError::Conflict)),
        FileWriteState::Uploading { .. } | FileWriteState::Committed { .. } => Err(Error::Protocol),
    }
}
fn check_cancelled(cancellation: &CancellationToken) -> Result<(), Error> {
    cancellation
        .check()
        .map_err(|signal| Error::Cancelled(signal.reason().to_string()))
}

pub(super) fn file_error(error: ash_file_system::FileSystemError) -> ExecError {
    // Host paths and platform diagnostics stay on the execution host; callers use stable categories.
    match error {
        ash_file_system::FileSystemError::PermissionDenied(_)
        | ash_file_system::FileSystemError::OsPermissionDenied(_)
        | ash_file_system::FileSystemError::ElevationDenied
        | ash_file_system::FileSystemError::ReadOnly(_) => ExecError::PermissionDenied,
        ash_file_system::FileSystemError::InvalidPath(_)
        | ash_file_system::FileSystemError::NotFile(_)
        | ash_file_system::FileSystemError::NotDirectory(_)
        | ash_file_system::FileSystemError::ReadLimitExceeded { .. }
        | ash_file_system::FileSystemError::WriteLimitExceeded { .. } => ExecError::InvalidInput,
        ash_file_system::FileSystemError::RevisionConflict(_)
        | ash_file_system::FileSystemError::Cancelled
        | ash_file_system::FileSystemError::AlreadyExists(_) => ExecError::Conflict,
        ash_file_system::FileSystemError::NotFound(_) => ExecError::NotFound,
        ash_file_system::FileSystemError::ElevationUnavailable
        | ash_file_system::FileSystemError::ElevationTimedOut
        | ash_file_system::FileSystemError::ElevationFailed
        | ash_file_system::FileSystemError::WriteOutcomeUnknown
        | ash_file_system::FileSystemError::Io(_) => ExecError::Io,
    }
}

#[cfg(test)]
#[path = "file_transfer_tests.rs"]
mod tests;
