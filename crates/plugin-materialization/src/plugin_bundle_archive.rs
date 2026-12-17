use std::collections::BTreeSet;
use std::fs;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

use ash_plugin::PluginError;
use ash_plugin::PluginErrorKind;
use zip::ZipArchive;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

use crate::ArtifactError;
use crate::digest::MAX_PACKAGE_FILE_BYTES;
use crate::digest::MAX_PACKAGE_FILES;
use crate::digest::MAX_PACKAGE_TOTAL_BYTES;
use crate::digest::PackageLayout;

pub const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;

fn archive_error() -> PluginError {
    PluginError::new(PluginErrorKind::PackageUnsafe, "invalid Plugin archive")
}

pub(super) struct PackageWriter(ZipWriter<Cursor<Vec<u8>>>);

pub(super) fn executable(metadata: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        false
    }
}

impl PackageWriter {
    pub(super) fn directory(&mut self, path: &str) -> Result<(), PluginError> {
        self.0
            .add_directory(path, SimpleFileOptions::default().unix_permissions(0o700))
            .map_err(|_| archive_error())
    }

    pub(super) fn start_file(
        &mut self,
        path: &str,
        metadata: &fs::Metadata,
    ) -> Result<&mut dyn Write, PluginError> {
        let executable = executable(metadata);
        let options =
            SimpleFileOptions::default().unix_permissions(if executable { 0o755 } else { 0o644 });
        self.0
            .start_file(path, options)
            .map_err(|_| archive_error())?;
        Ok(&mut self.0)
    }
}

/// Includes directories and executable flags in addition to every file path and byte.
pub fn service_package_digest(root: &Path) -> Result<[u8; 32], PluginError> {
    Ok(crate::digest::scan_and_digest(root, PackageLayout::Service)?.digest_bytes)
}

/// Export exactly the bytes hashed during this scan. A changed package must
/// be reauthorized before any of its contents can be sent.
pub fn export_service_package(root: &Path, expected: [u8; 32]) -> Result<Vec<u8>, PluginError> {
    let mut writer = PackageWriter(ZipWriter::new(Cursor::new(Vec::new())));
    let scanned = crate::digest::scan(root, PackageLayout::Service, Some(&mut writer))?;
    if scanned.digest_bytes != expected {
        return Err(archive_error());
    }
    finish(writer)
}

pub(super) fn export(
    root: &Path,
    layout: PackageLayout,
    digest: &str,
) -> Result<Vec<u8>, PluginError> {
    let mut writer = PackageWriter(ZipWriter::new(Cursor::new(Vec::new())));
    let scanned = crate::digest::scan(root, layout, Some(&mut writer))?;
    if scanned.digest.as_str() != digest {
        return Err(archive_error());
    }
    finish(writer)
}

fn finish(writer: PackageWriter) -> Result<Vec<u8>, PluginError> {
    let bytes = writer.0.finish().map_err(|_| archive_error())?.into_inner();
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(archive_error());
    }
    Ok(bytes)
}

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

pub(super) fn safe_path(name: &str) -> Result<PathBuf, ArtifactError> {
    if name.is_empty() || name.contains(['\\', '\0', ':']) {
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
