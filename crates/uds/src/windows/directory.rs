//! Open the final component without following a reparse point. A directory
//! that fails validation must remain untouched, even when it belongs to us.

use super::security;
use ash_utils_process::windows_security::wide;
use std::fs::File;
use std::fs::OpenOptions;
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::path::PathBuf;
use windows_sys::Win32::Storage::FileSystem::CreateDirectoryW;
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_BACKUP_SEMANTICS;
use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
use windows_sys::Win32::Storage::FileSystem::FILE_LIST_DIRECTORY;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_WRITE;
use windows_sys::Win32::Storage::FileSystem::READ_CONTROL;

fn endpoint(path: &Path) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "missing IPC directory name");
    let leaf = path.file_name().ok_or_else(invalid)?;
    let parent = path.parent().ok_or_else(invalid)?;
    let base = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    Ok(base.canonicalize()?.join(leaf))
}

pub(crate) fn create_private_directory(path: &Path) -> io::Result<()> {
    let path = wide(endpoint(path)?);
    if path[..path.len() - 1].contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    security::with_private_acl(security::Resource::Directory, |attributes| {
        if unsafe { CreateDirectoryW(path.as_ptr(), attributes) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    })
}

pub(crate) fn open_private_directory(path: &Path) -> io::Result<(PathBuf, File)> {
    let path = endpoint(path)?;
    // A metadata-only handle would not enforce the no-delete sharing mode.
    let guard = OpenOptions::new()
        .access_mode(FILE_LIST_DIRECTORY | READ_CONTROL)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)?;
    security::validate_directory(&guard)?;
    Ok((path, guard))
}
