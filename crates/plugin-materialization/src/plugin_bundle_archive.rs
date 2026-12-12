use std::collections::BTreeSet;
use std::fs;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

use zip::ZipArchive;

use crate::ArtifactError;
use crate::digest::MAX_PACKAGE_FILE_BYTES;
use crate::digest::MAX_PACKAGE_FILES;
use crate::digest::MAX_PACKAGE_TOTAL_BYTES;

pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) fn extract(bytes: &[u8], destination: &Path) -> Result<(), ArtifactError> {
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(ArtifactError::Untrusted);
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| ArtifactError::Untrusted)?;
    if archive.len() as u64 > MAX_PACKAGE_FILES {
        return Err(ArtifactError::Untrusted);
    }
    fs::create_dir(destination).map_err(|_| ArtifactError::Storage)?;
    let mut paths = BTreeSet::new();
    let mut expanded = 0_u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| ArtifactError::Untrusted)?;
        if entry.is_symlink() || entry.encrypted() {
            return Err(ArtifactError::Untrusted);
        }
        let name = entry.name().map_err(|_| ArtifactError::Untrusted)?;
        let path = safe_path(&name)?;
        if !paths.insert(path.clone()) {
            return Err(ArtifactError::Untrusted);
        }
        expanded = expanded
            .checked_add(entry.size())
            .filter(|bytes| *bytes <= MAX_PACKAGE_TOTAL_BYTES)
            .ok_or(ArtifactError::Untrusted)?;
        let output = destination.join(&path);
        if entry.is_dir() {
            fs::create_dir_all(&output).map_err(|_| ArtifactError::Storage)?;
            continue;
        }
        if !entry.is_file() || entry.size() > MAX_PACKAGE_FILE_BYTES {
            return Err(ArtifactError::Untrusted);
        }
        let parent = output.parent().ok_or(ArtifactError::Untrusted)?;
        fs::create_dir_all(parent).map_err(|_| ArtifactError::Storage)?;
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;

            let executable = entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0);
            options.mode(if executable { 0o700 } else { 0o600 });
        }
        let expected = entry.size();
        let mut output = options.open(output).map_err(|_| ArtifactError::Storage)?;
        let copied = std::io::copy(&mut entry.take(expected + 1), &mut output)
            .map_err(|_| ArtifactError::Untrusted)?;
        if copied != expected {
            return Err(ArtifactError::Untrusted);
        }
        output.flush().map_err(|_| ArtifactError::Storage)?;
    }
    Ok(())
}

fn safe_path(name: &str) -> Result<PathBuf, ArtifactError> {
    if name.is_empty() || name.contains('\\') || name.contains('\0') {
        return Err(ArtifactError::Untrusted);
    }
    let path = Path::new(name);
    if path.components().any(|component| {
        !matches!(component, Component::Normal(_))
            && !(matches!(component, Component::CurDir) && name.ends_with('/'))
    }) {
        return Err(ArtifactError::Untrusted);
    }
    let mut normalized = PathBuf::new();
    for component in path.components() {
        if let Component::Normal(component) = component {
            normalized.push(component);
        }
    }
    if normalized.as_os_str().is_empty() {
        return Err(ArtifactError::Untrusted);
    }
    Ok(normalized)
}
