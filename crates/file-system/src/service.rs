use crate::DirectoryEntry;
use crate::ExistingTargetBehavior;
use crate::FileContent;
use crate::FileDeleteMode;
use crate::FileMetadata;
use crate::FileSystemError;
use crate::FileWriteCondition;
use crate::MissingTargetBehavior;
use crate::PathCaseSensitivityScope;
use std::path::Path;
use std::path::PathBuf;

/// Outcome of a revision-checked deletion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FileDeleteOutcome {
    Deleted,
    /// The staged file remains at this path for recovery.
    RecoveryRequired {
        path: PathBuf,
    },
}

pub type FileSystemFuture<'a, T> =
    std::pin::Pin<Box<dyn Future<Output = Result<T, FileSystemError>> + Send + 'a>>;

/// Directory-scoped filesystem access used by both client adapters and Agent tools.
///
/// Implementations must resolve every relative input beneath their configured authority root and
/// must reject absolute paths, parent traversal, and symlink escapes before performing I/O.
pub trait FileSystem: Send + Sync {
    fn read_file_with_revision_async<'a>(
        &'a self,
        path: &'a Path,
        maximum_bytes: usize,
        cancellation: &'a ash_async_utils::CancellationToken,
    ) -> FileSystemFuture<'a, FileContent>;

    /// The exact revision comparison and atomic replacement share one admission.
    /// Once publication starts its outcome must be observed even after cancellation.
    fn write_file_with_condition_async(
        self: std::sync::Arc<Self>,
        path: PathBuf,
        content: Vec<u8>,
        maximum_bytes: usize,
        condition: FileWriteCondition,
        cancellation: ash_async_utils::CancellationToken,
    ) -> FileSystemFuture<'static, FileMetadata>;

    /// Checks the requested action against this service's subject and directory grant.
    /// Every I/O entry must also validate its exact permission under the revocation lease.
    fn ensure_permission(
        &self,
        permission: ash_file_access::Permission,
    ) -> Result<(), FileSystemError>;

    /// Reads one existing file, failing if its content exceeds `maximum_bytes`.
    fn read_file(&self, path: &Path, maximum_bytes: usize) -> Result<Vec<u8>, FileSystemError>;

    /// Reads file bytes with the opaque revision required by a conditional write.
    fn read_file_with_revision(
        &self,
        path: &Path,
        maximum_bytes: usize,
    ) -> Result<FileContent, FileSystemError>;

    /// Streams an authorized regular file to a private destination, returning its byte count and revision.
    fn copy_file_with_revision(
        &self,
        path: &Path,
        maximum_bytes: usize,
        output: &mut dyn std::io::Write,
    ) -> Result<(usize, String), FileSystemError>;

    /// Atomically replaces or creates one file, failing if `content` exceeds `maximum_bytes`.
    fn write_file(
        &self,
        path: &Path,
        content: &[u8],
        maximum_bytes: usize,
    ) -> Result<FileMetadata, FileSystemError>;

    /// Writes only when the requested condition matches.
    ///
    /// Implementations must serialize revision checks with replacement across service instances.
    /// `MissingOrEmpty` must check the target during publication and must not replace a file
    /// that another process creates or fills after the caller's inspection.
    fn write_file_with_condition(
        &self,
        path: &Path,
        content: &[u8],
        maximum_bytes: usize,
        condition: &FileWriteCondition,
    ) -> Result<FileMetadata, FileSystemError>;

    /// Publishes a streamed file at a new path. Cancellation before publication discards the staged bytes.
    fn import_file(
        &self,
        path: &Path,
        source: &mut dyn std::io::Read,
        size: u64,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<FileMetadata, FileSystemError>;

    /// Returns metadata for one existing path.
    fn get_metadata(&self, path: &Path) -> Result<FileMetadata, FileSystemError>;

    /// Observes lookup rules along a relative path, including its existing parent for a new file.
    /// Each scope applies only to direct children. Unsupported filesystems report Unknown.
    fn read_path_case_sensitivity(
        &self,
        path: &Path,
    ) -> Result<Vec<PathCaseSensitivityScope>, FileSystemError>;

    /// Lists the direct children of one existing directory.
    fn read_directory(&self, path: &Path) -> Result<Vec<DirectoryEntry>, FileSystemError>;

    /// Creates an empty file and its missing parent directories according to the explicit
    /// existing-target behavior. Requires WriteFiles.
    fn create_file(
        &self,
        path: &Path,
        existing: ExistingTargetBehavior,
    ) -> Result<FileMetadata, FileSystemError>;

    /// Creates a directory and its missing parents. Requires WriteFiles.
    fn create_directory(&self, path: &Path) -> Result<FileMetadata, FileSystemError>;

    /// Renames one directory resource according to the explicit destination behavior.
    fn rename(
        &self,
        source: &Path,
        target: &Path,
        existing: ExistingTargetBehavior,
    ) -> Result<(), FileSystemError>;

    /// Deletes one directory resource according to the explicit missing-target behavior and scope.
    fn delete(
        &self,
        path: &Path,
        missing: MissingTargetBehavior,
        mode: FileDeleteMode,
    ) -> Result<(), FileSystemError>;

    /// Removes only a regular file with the given exact-content revision. Requires WriteFiles.
    fn delete_file_if_unchanged(
        &self,
        path: &Path,
        _expected_revision: &str,
        _maximum_bytes: usize,
    ) -> Result<FileDeleteOutcome, FileSystemError> {
        Err(FileSystemError::PermissionDenied(format!(
            "conditional deletion is unavailable for {}",
            path.display()
        )))
    }
}
