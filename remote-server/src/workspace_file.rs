use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::PathAccessPolicy;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_file_system::FileMetadata;
use ash_file_system::FileSystem;
use ash_file_system::FileSystemError;
use ash_file_system::FileType;
use ash_file_system::FileWriteCondition;
use ash_file_system::FileWriteMode;
use ash_file_system::LocalFileSystem;
use serde::Deserialize;
use serde::Serialize;
use std::fs::OpenOptions;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;
use std::time::Instant;

const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    path: PathBuf,
    request: Operation,
}

#[derive(Deserialize)]
#[serde(
    deny_unknown_fields,
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Operation {
    Read,
    Write {
        content: String,
        create: bool,
        overwrite: bool,
        expected_revision: Option<String>,
    },
    WaitForChange {
        revision: Option<String>,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
enum Response {
    File {
        revision: String,
        #[serde(flatten)]
        metadata: FileMetadata,
        #[serde(skip_serializing_if = "Option::is_none")]
        content: Option<String>,
    },
    Change {
        revision: Option<String>,
    },
    Error {
        error: &'static str,
        message: String,
    },
}

/// Runs one exact-file operation under the authenticated SSH account. The request
/// travels over stdin so paths and contents never become remote shell arguments.
pub(super) fn run() -> Result<(), String> {
    let mut input = Vec::new();
    std::io::stdin()
        .take((6 * MAX_FILE_BYTES + 65_536 + 1) as u64)
        .read_to_end(&mut input)
        .map_err(|error| error.to_string())?;
    if input.len() > 6 * MAX_FILE_BYTES + 65_536 {
        return Err("workspace file request exceeds its size limit".into());
    }
    let request = serde_json::from_slice(&input).map_err(|error| error.to_string())?;
    let response = execute(request).unwrap_or_else(|error| Response::Error {
        error: match error {
            FileSystemError::NotFound(_) => "notFound",
            FileSystemError::RevisionConflict(_) | FileSystemError::AlreadyExists(_) => {
                "revisionConflict"
            }
            _ => "fileError",
        },
        message: error.to_string(),
    });
    serde_json::to_writer(std::io::stdout().lock(), &response).map_err(|error| error.to_string())
}

fn execute(request: Request) -> Result<Response, FileSystemError> {
    let path = request.path.as_path();
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(FileSystemError::InvalidPath(path.into()));
    };
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                extension.eq_ignore_ascii_case("ash-workspace")
                    || extension.eq_ignore_ascii_case("code-workspace")
            })
    {
        return Err(FileSystemError::InvalidPath(path.into()));
    }
    let file = Path::new(name);
    let dir = Dir::open_local(parent).map_err(|error| FileSystemError::Io(error.to_string()))?;
    let policy =
        PathAccessPolicy::for_exact_file(file).map_err(FileSystemError::PermissionDenied)?;
    let files = LocalFileSystem::new(
        Grant::for_environment(
            dir,
            GrantSource::HostConfiguration,
            Permissions::new([
                Permission::BrowseFiles,
                Permission::ReadFiles,
                Permission::WriteFiles,
            ]),
        )
        .with_path_policy(policy),
    );
    match request.request {
        Operation::Read => {
            let metadata = file_metadata(&files, file)?;
            let snapshot = files.read_file_with_revision(file, MAX_FILE_BYTES)?;
            let content = String::from_utf8(snapshot.bytes)
                .map_err(|error| FileSystemError::Io(error.to_string()))?;
            Ok(Response::File {
                revision: snapshot.revision,
                metadata,
                content: Some(content),
            })
        }
        Operation::Write {
            content,
            create,
            overwrite,
            expected_revision,
        } => {
            // SSH invocations run in separate processes. Share the profile lock
            // across them so competing conditional saves cannot both publish.
            let profile = ash_utils_home_dir::find_ash_home()
                .map_err(|error| FileSystemError::Io(error.to_string()))?;
            std::fs::create_dir_all(&profile).map_err(io_error)?;
            let lock = OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(profile.join("workspace-file.lock"))
                .map_err(io_error)?;
            lock.lock().map_err(io_error)?;
            let mode = match (create, overwrite) {
                (true, true) => FileWriteMode::CreateOrReplace,
                (true, false) => FileWriteMode::Create,
                (false, true) => FileWriteMode::Replace,
                (false, false) => return Err(FileSystemError::InvalidPath(path.into())),
            };
            match file_metadata(&files, file) {
                Ok(_) => (),
                Err(FileSystemError::NotFound(_)) if create && expected_revision.is_none() => (),
                Err(error) => return Err(error),
            }
            let bytes = content.as_bytes();
            let metadata = files.write_file_with_condition(
                file,
                bytes,
                MAX_FILE_BYTES,
                &FileWriteCondition::Options {
                    mode,
                    expected_revision,
                },
            )?;
            Ok(Response::File {
                revision: ash_file_system::file_revision(bytes),
                metadata,
                content: None,
            })
        }
        Operation::WaitForChange { revision } => {
            let deadline = Instant::now() + Duration::from_secs(25);
            loop {
                let current = match file_metadata(&files, file)
                    .and_then(|_| files.read_file_with_revision(file, MAX_FILE_BYTES))
                {
                    Ok(snapshot) => Some(snapshot.revision),
                    Err(FileSystemError::NotFound(_)) => None,
                    Err(error) => return Err(error),
                };
                if current != revision || Instant::now() >= deadline {
                    return Ok(Response::Change { revision: current });
                }
                std::thread::sleep(Duration::from_secs(1));
            }
        }
    }
}

fn file_metadata(files: &LocalFileSystem, file: &Path) -> Result<FileMetadata, FileSystemError> {
    let metadata = files.get_metadata(file)?;
    if metadata.file_type != FileType::File {
        return Err(FileSystemError::NotFile(file.into()));
    }
    Ok(metadata)
}

fn io_error(error: std::io::Error) -> FileSystemError {
    FileSystemError::Io(error.to_string())
}
