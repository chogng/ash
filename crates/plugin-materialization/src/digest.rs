use ash_plugin::PluginError;
use ash_plugin::PluginErrorKind;
use ash_plugin::PluginPackageDigest;
use ash_plugin::PluginPath;
use ash_utils_plugins::plugin_namespace::PLUGIN_MANIFEST_PATH;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::fs;
use std::fs::File;
use std::fs::Metadata;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;

use crate::manifest::PackageFileStats;

pub(crate) const MAX_PACKAGE_FILES: u64 = 10_000;
pub(crate) const MAX_PACKAGE_FILE_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) const MAX_PACKAGE_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

impl PackageFileStats {
    pub(super) fn add_file(&mut self, size: u64) -> Result<(), PluginError> {
        if size > MAX_PACKAGE_FILE_BYTES {
            return Err(unsafe_package(
                "plugin package exceeds the 16 MiB per-file limit",
            ));
        }
        if self.file_count >= MAX_PACKAGE_FILES {
            return Err(unsafe_package(
                "plugin package exceeds the 10000-file limit",
            ));
        }
        self.total_bytes = self
            .total_bytes
            .checked_add(size)
            .filter(|total| *total <= MAX_PACKAGE_TOTAL_BYTES)
            .ok_or_else(|| unsafe_package("plugin package exceeds the 256 MiB total size limit"))?;
        self.file_count += 1;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ScannedEntryKind {
    Directory,
    File,
}

struct ScannedFile {
    relative: String,
    absolute: PathBuf,
    metadata: Metadata,
}

pub(super) struct ScannedPackage {
    pub(super) digest: PluginPackageDigest,
    pub(super) digest_bytes: [u8; 32],
    pub(super) mcp_bytes: Option<Vec<u8>>,
    pub(super) manifest_bytes: Option<Vec<u8>>,
    pub(super) entries: BTreeMap<PluginPath, ScannedEntryKind>,
    pub(super) stats: PackageFileStats,
}

/// Registry packages span multiple families and need not have an Ash manifest.
/// Registry and local plugin identities remain stable. Service snapshots
/// additionally bind directory entries and the executable flag.
#[derive(Clone, Copy)]
pub(super) enum PackageLayout {
    LocalPlugin,
    Extension,
    Service,
}

pub(super) fn scan_and_digest(
    root: &Path,
    layout: PackageLayout,
) -> Result<ScannedPackage, PluginError> {
    scan(root, layout, None)
}

/// Write the very bytes being hashed, so a concurrent file change cannot substitute
/// different contents between verification and export.
pub(super) fn scan(
    root: &Path,
    layout: PackageLayout,
    mut archive: Option<&mut crate::plugin_bundle_archive::PackageWriter>,
) -> Result<ScannedPackage, PluginError> {
    let domain: &[u8] = match layout {
        PackageLayout::LocalPlugin => b"ash-plugin-package-v1\0",
        PackageLayout::Extension => b"marketplace-package-v1\0",
        PackageLayout::Service => b"ash-service-package-v1\0",
    };
    if matches!(layout, PackageLayout::Service) && root.canonicalize().ok().as_deref() != Some(root)
    {
        return Err(unsafe_package(
            "service package requires a canonical directory",
        ));
    }
    let mut entries = BTreeMap::new();
    let mut files = Vec::new();
    let mut stats = PackageFileStats::default();
    walk_directory(root, root, layout, &mut entries, &mut files, &mut stats)?;
    files.sort_by(|left, right| left.relative.cmp(&right.relative));

    let mut hasher = Sha256::new();
    hasher.update(domain);
    let mut manifest_bytes = None;
    let mut mcp_bytes = None;
    for file in &files {
        update_length(&mut hasher, file.relative.len() as u64);
        hasher.update(file.relative.as_bytes());
        if matches!(layout, PackageLayout::Service) {
            if file.metadata.is_dir() {
                hasher.update(b"d");
                if let Some(writer) = archive.as_deref_mut() {
                    writer.directory(&file.relative)?;
                }
                continue;
            }
            hasher.update(b"f");
            hasher.update([u8::from(crate::plugin_bundle_archive::executable(
                &file.metadata,
            ))]);
        }
        update_length(&mut hasher, file.metadata.len());
        let capture = if let Some(writer) = archive.as_deref_mut() {
            Some(writer.start_file(&file.relative, &file.metadata)?)
        } else if matches!(layout, PackageLayout::LocalPlugin)
            && file.relative == PLUGIN_MANIFEST_PATH
        {
            Some(manifest_bytes.insert(Vec::new()) as &mut dyn Write)
        } else if matches!(layout, PackageLayout::LocalPlugin)
            && file.relative == ash_plugin::AGENT_MCP_PATH
            && file.metadata.len() <= ash_plugin::MAX_MCP_DEFINITION_BYTES
        {
            Some(mcp_bytes.insert(Vec::new()) as &mut dyn Write)
        } else {
            None
        };
        hash_file(
            &mut hasher,
            file,
            capture,
            matches!(layout, PackageLayout::Service),
        )?;
    }
    Ok(ScannedPackage {
        digest_bytes: hasher.clone().finalize().into(),
        digest: PluginPackageDigest::from_hasher(hasher),
        manifest_bytes,
        mcp_bytes,
        entries,
        stats,
    })
}

fn walk_directory(
    root: &Path,
    directory: &Path,
    layout: PackageLayout,
    entries: &mut BTreeMap<PluginPath, ScannedEntryKind>,
    files: &mut Vec<ScannedFile>,
    stats: &mut PackageFileStats,
) -> Result<(), PluginError> {
    let mut children: Vec<_> = fs::read_dir(directory)
        .map_err(|_| source_unavailable("plugin package directory cannot be read"))?
        .collect::<Result<_, _>>()
        .map_err(|_| source_unavailable("plugin package directory cannot be read"))?;
    children.sort_by_key(|entry| entry.file_name());

    for child in children {
        let absolute = child.path();
        let relative_path = absolute
            .strip_prefix(root)
            .map_err(|_| unsafe_package("plugin package entry escaped its root"))?;
        let metadata = fs::symlink_metadata(&absolute)
            .map_err(|_| source_unavailable("plugin package entry metadata cannot be read"))?;
        let file_type = metadata.file_type();
        let relative = match layout {
            PackageLayout::LocalPlugin => {
                let path = PluginPath::from_relative_path(relative_path)
                    .map_err(|error| unsafe_package(format!("unsafe package path: {error}")))?;
                let kind = if file_type.is_dir() {
                    ScannedEntryKind::Directory
                } else {
                    ScannedEntryKind::File
                };
                let name = path.to_string();
                entries.insert(path, kind);
                name
            }
            PackageLayout::Service => {
                let name = relative_path
                    .to_str()
                    .ok_or_else(|| unsafe_package("service package path is not UTF-8"))?
                    .replace(std::path::MAIN_SEPARATOR, "/");
                if files.len() >= MAX_PACKAGE_FILES as usize
                    || relative_path.components().count() > 128
                    || crate::plugin_bundle_archive::safe_path(&name).is_err()
                    || absolute.canonicalize().ok().as_ref() != Some(&absolute)
                {
                    return Err(unsafe_package("unsafe service package entry"));
                }
                if file_type.is_dir() {
                    files.push(ScannedFile {
                        relative: name.clone(),
                        absolute: absolute.clone(),
                        metadata: metadata.clone(),
                    });
                }
                name
            }
            PackageLayout::Extension => {
                let path = relative_path
                    .to_str()
                    .ok_or_else(|| unsafe_package("extension package path is not UTF-8"))?;
                path.replace(std::path::MAIN_SEPARATOR, "/")
            }
        };
        if file_type.is_symlink() {
            return Err(unsafe_package(format!(
                "plugin package path '{relative}' is a symbolic link"
            )));
        }
        if file_type.is_dir() {
            walk_directory(root, &absolute, layout, entries, files, stats)?;
            continue;
        }
        if !file_type.is_file() {
            return Err(unsafe_package(format!(
                "plugin package path '{relative}' is not a regular file or directory"
            )));
        }
        stats.add_file(metadata.len())?;
        files.push(ScannedFile {
            relative,
            absolute,
            metadata,
        });
    }
    Ok(())
}

fn hash_file(
    hasher: &mut Sha256,
    scanned: &ScannedFile,
    mut capture: Option<&mut dyn Write>,
    service: bool,
) -> Result<(), PluginError> {
    let mut file = File::open(&scanned.absolute).map_err(|_| {
        source_unavailable(format!(
            "plugin package path '{}' cannot be read",
            scanned.relative
        ))
    })?;
    if service {
        let invalid = |_| unsafe_package("service package file identity unavailable");
        let identity = ash_file_identity::FileInformation::from_file(&file).map_err(invalid)?;
        let (observed, canonical) =
            ash_file_identity::FileInformation::from_path_with_canonical(&scanned.absolute)
                .map_err(invalid)?;
        if identity.has_multiple_links() || identity != observed || canonical != scanned.absolute {
            return Err(unsafe_package("unsafe service package file identity"));
        }
    }
    let opened_metadata = file.metadata().map_err(|_| {
        source_unavailable(format!(
            "plugin package path '{}' cannot be inspected",
            scanned.relative
        ))
    })?;
    if !opened_metadata.is_file() || opened_metadata.len() != scanned.metadata.len() {
        return Err(unsafe_package(format!(
            "plugin package path '{}' changed during validation",
            scanned.relative
        )));
    }
    let mut bytes_read = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| {
            source_unavailable(format!(
                "plugin package path '{}' cannot be read",
                scanned.relative
            ))
        })?;
        if count == 0 {
            break;
        }
        bytes_read += count as u64;
        if bytes_read > MAX_PACKAGE_FILE_BYTES {
            return Err(unsafe_package(format!(
                "plugin package path '{}' changed beyond the per-file limit during read",
                scanned.relative
            )));
        }
        hasher.update(&buffer[..count]);
        if let Some(captured) = &mut capture {
            captured
                .write_all(&buffer[..count])
                .map_err(|_| source_unavailable("cannot write Plugin archive"))?;
        }
    }
    let observed_metadata = fs::symlink_metadata(&scanned.absolute).map_err(|_| {
        source_unavailable(format!(
            "plugin package path '{}' changed during validation",
            scanned.relative
        ))
    })?;
    if observed_metadata.file_type().is_symlink()
        || !observed_metadata.is_file()
        || observed_metadata.len() != scanned.metadata.len()
        || bytes_read != scanned.metadata.len()
    {
        return Err(unsafe_package(format!(
            "plugin package path '{}' changed during validation",
            scanned.relative
        )));
    }
    Ok(())
}

fn update_length(hasher: &mut Sha256, length: u64) {
    hasher.update(length.to_be_bytes());
}

fn source_unavailable(message: impl Into<String>) -> PluginError {
    PluginError::new(PluginErrorKind::SourceUnavailable, message)
}

fn unsafe_package(message: impl Into<String>) -> PluginError {
    PluginError::new(PluginErrorKind::PackageUnsafe, message)
}
