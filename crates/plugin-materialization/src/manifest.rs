use crate::digest::PackageLayout;
use crate::digest::ScannedEntryKind;
use crate::digest::scan_and_digest;
use ash_plugin::PluginError;
use ash_plugin::PluginErrorKind;
use ash_plugin::PluginManifest;
use ash_plugin::PluginPackageDigest;
use ash_plugin::PluginPath;
use ash_plugin::PluginVersion;
use ash_utils_plugins::PluginPackageId;
use ash_utils_plugins::plugin_namespace::PLUGIN_MANIFEST_PATH;
use ash_utils_plugins::plugin_namespace::discover_plugin_roots;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// Provenance of one validated Plugin package.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PluginPackageSource {
    BuiltIn,
    LocalDevelopment { canonical_path: PathBuf },
}

/// File count and expanded byte length of a package.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PackageFileStats {
    pub file_count: u64,
    pub total_bytes: u64,
}

/// Validated observation of one explicit local-development Plugin package.
///
/// The canonical path is diagnostic provenance, not an immutable object root. Consumers that need
/// stable runtime bytes must copy the package into the content-addressed store
/// and revalidate it there.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalPluginPackage {
    source: PluginPackageSource,
    manifest: PluginManifest,
    declared_permissions: usize,
    package_digest: PluginPackageDigest,
    manifest_digest: PluginPackageDigest,
    stats: PackageFileStats,
}

impl LocalPluginPackage {
    /// Loads one exact package root; this method never searches parent directories.
    pub fn load(root: impl AsRef<Path>) -> Result<Self, PluginError> {
        let root = validate_root(root.as_ref())?;
        let scanned = scan_and_digest(&root, PackageLayout::LocalPlugin)?;
        let manifest_bytes = scanned.manifest_bytes.ok_or_else(|| {
            PluginError::new(
                PluginErrorKind::SourceUnavailable,
                format!("plugin package is missing '{PLUGIN_MANIFEST_PATH}'"),
            )
        })?;
        let files = scanned
            .entries
            .iter()
            .filter_map(|(path, kind)| (*kind == ScannedEntryKind::File).then_some(path.as_str()));
        let (manifest, declared_permissions) = PluginManifest::discover_agent_plugin(
            &manifest_bytes,
            files,
            scanned.mcp_bytes.as_deref(),
        )?;
        validate_contribution_paths(&root, &manifest, &scanned.entries)?;
        Ok(Self {
            source: PluginPackageSource::LocalDevelopment {
                canonical_path: root,
            },
            manifest,
            declared_permissions,
            package_digest: scanned.digest,
            manifest_digest: PluginPackageDigest::sha256(&manifest_bytes),
            stats: scanned.stats,
        })
    }

    pub fn source(&self) -> &PluginPackageSource {
        &self.source
    }

    pub fn manifest(&self) -> &PluginManifest {
        &self.manifest
    }

    /// Whether legacy grants predate one or more stdio process requests.
    pub fn has_inferred_process(&self) -> bool {
        self.manifest.permissions[self.declared_permissions..]
            .iter()
            .any(|p| matches!(p, ash_plugin::Permission::Process { .. }))
    }

    /// Explicit requests, excluding e.g. a different server's remote endpoint.
    pub fn declared_permissions(&self) -> &[ash_plugin::Permission] {
        &self.manifest.permissions[..self.declared_permissions]
    }

    pub fn package_digest(&self) -> &PluginPackageDigest {
        &self.package_digest
    }

    pub fn manifest_digest(&self) -> &PluginPackageDigest {
        &self.manifest_digest
    }

    pub fn stats(&self) -> PackageFileStats {
        self.stats
    }
}

/// Read-only projection discovered from one explicit local Plugin source directory.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct LocalPluginCatalog {
    packages: Vec<LocalPluginPackage>,
}

impl LocalPluginCatalog {
    /// Discovers either the source directory itself, when it is a package, or its immediate
    /// package children. Unrelated child directories are ignored.
    pub fn discover(source_directory: impl AsRef<Path>) -> Result<Self, PluginError> {
        let source_directory = validate_root(source_directory.as_ref())?;
        let candidates = discover_plugin_roots(&source_directory).map_err(|_| {
            PluginError::new(
                PluginErrorKind::SourceUnavailable,
                "local Plugin discovery directory or marker cannot be inspected",
            )
        })?;

        let mut packages = candidates
            .into_iter()
            .map(LocalPluginPackage::load)
            .collect::<Result<Vec<_>, _>>()?;
        packages.sort_by(|left, right| {
            (
                &left.manifest.id,
                &left.manifest.version,
                &left.package_digest,
            )
                .cmp(&(
                    &right.manifest.id,
                    &right.manifest.version,
                    &right.package_digest,
                ))
        });
        reject_duplicate_exact_versions(&packages)?;
        Ok(Self { packages })
    }

    pub fn list(&self) -> &[LocalPluginPackage] {
        &self.packages
    }

    pub fn read(
        &self,
        id: &PluginPackageId,
        version: &PluginVersion,
    ) -> Option<&LocalPluginPackage> {
        self.packages
            .iter()
            .find(|package| &package.manifest.id == id && &package.manifest.version == version)
    }
}

fn validate_root(root: &Path) -> Result<PathBuf, PluginError> {
    let metadata = fs::symlink_metadata(root).map_err(|_| {
        PluginError::new(
            PluginErrorKind::SourceUnavailable,
            "local Plugin source does not exist or cannot be inspected",
        )
    })?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(PluginError::new(
            PluginErrorKind::PackageUnsafe,
            "local Plugin source root must be a real directory, not a link",
        ));
    }
    root.canonicalize().map_err(|_| {
        PluginError::new(
            PluginErrorKind::SourceUnavailable,
            "local Plugin source cannot be canonicalized",
        )
    })
}

fn validate_contribution_paths(
    root: &Path,
    manifest: &PluginManifest,
    entries: &std::collections::BTreeMap<PluginPath, ScannedEntryKind>,
) -> Result<(), PluginError> {
    let mut locations = BTreeSet::new();
    for skill in &manifest.contributions.skills {
        require_entry(entries, &skill.path, ScannedEntryKind::Directory, "Skill")?;
        require_contained(root, &skill.path)?;
        let skill_manifest =
            PluginPath::new(format!("{}/SKILL.md", skill.path)).map_err(|error| {
                contribution_invalid(format!(
                    "Skill '{}' has an invalid SKILL.md path: {error}",
                    skill.id
                ))
            })?;
        require_entry(
            entries,
            &skill_manifest,
            ScannedEntryKind::File,
            "Skill manifest",
        )?;
        unique_location(&mut locations, &skill.path, "Skill")?;
    }
    for server in &manifest.contributions.mcp_servers {
        require_entry(
            entries,
            &server.definition,
            ScannedEntryKind::File,
            "MCP definition",
        )?;
        require_contained(root, &server.definition)?;
        if server.definition.as_str() != ash_plugin::AGENT_MCP_PATH {
            unique_location(&mut locations, &server.definition, "MCP server")?;
        }
    }
    for extension in &manifest.contributions.editor_extensions {
        require_entry(
            entries,
            &extension.entrypoint,
            ScannedEntryKind::File,
            "Editor Extension entrypoint",
        )?;
        require_contained(root, &extension.entrypoint)?;
        unique_location(&mut locations, &extension.entrypoint, "Editor Extension")?;
    }
    for extension in &manifest.contributions.declarative_extensions {
        require_entry(
            entries,
            &extension.path,
            ScannedEntryKind::Directory,
            "declarative Extension",
        )?;
        require_contained(root, &extension.path)?;
        let extension_manifest = PluginPath::new(format!("{}/package.json", extension.path))
            .map_err(|error| {
                contribution_invalid(format!(
                    "declarative Extension '{}' has an invalid package.json path: {error}",
                    extension.id
                ))
            })?;
        require_entry(
            entries,
            &extension_manifest,
            ScannedEntryKind::File,
            "declarative Extension manifest",
        )?;
        unique_location(&mut locations, &extension.path, "declarative Extension")?;
    }
    for asset in &manifest.contributions.assets {
        if !entries.contains_key(&asset.path) {
            return Err(contribution_invalid(format!(
                "asset path '{}' does not exist",
                asset.path
            )));
        }
        require_contained(root, &asset.path)?;
        unique_location(&mut locations, &asset.path, "asset")?;
    }
    for permission in &manifest.permissions {
        if let ash_plugin::Permission::Process { executable } = permission {
            require_entry(
                entries,
                executable,
                ScannedEntryKind::File,
                "process executable",
            )?;
            require_contained(root, executable)?;
        }
    }
    Ok(())
}

fn require_entry(
    entries: &std::collections::BTreeMap<PluginPath, ScannedEntryKind>,
    path: &PluginPath,
    expected: ScannedEntryKind,
    label: &str,
) -> Result<(), PluginError> {
    if entries.get(path) != Some(&expected) {
        return Err(contribution_invalid(format!(
            "{label} path '{path}' does not exist with the required file type"
        )));
    }
    Ok(())
}

fn require_contained(root: &Path, relative: &PluginPath) -> Result<(), PluginError> {
    let candidate = root.join(relative.to_platform_path());
    let canonical = candidate.canonicalize().map_err(|_| {
        contribution_invalid(format!(
            "contribution path '{relative}' cannot be canonicalized"
        ))
    })?;
    if !canonical.starts_with(root) {
        return Err(PluginError::new(
            PluginErrorKind::PackageUnsafe,
            format!("contribution path '{relative}' escapes the package root"),
        ));
    }
    let metadata = fs::symlink_metadata(candidate).map_err(|_| {
        contribution_invalid(format!(
            "contribution path '{relative}' cannot be inspected"
        ))
    })?;
    if metadata.file_type().is_symlink() {
        return Err(PluginError::new(
            PluginErrorKind::PackageUnsafe,
            format!("contribution path '{relative}' is a symbolic link"),
        ));
    }
    Ok(())
}

fn unique_location(
    locations: &mut BTreeSet<PluginPath>,
    path: &PluginPath,
    label: &str,
) -> Result<(), PluginError> {
    if !locations.insert(path.clone()) {
        return Err(contribution_invalid(format!(
            "{label} path '{path}' is declared by more than one contribution"
        )));
    }
    Ok(())
}

fn reject_duplicate_exact_versions(packages: &[LocalPluginPackage]) -> Result<(), PluginError> {
    for pair in packages.windows(2) {
        let left = &pair[0];
        let right = &pair[1];
        if left.manifest.id == right.manifest.id && left.manifest.version == right.manifest.version
        {
            return Err(PluginError::new(
                PluginErrorKind::PackageConflict,
                format!(
                    "local discovery found more than one package for {} {}",
                    left.manifest.id, left.manifest.version
                ),
            ));
        }
    }
    Ok(())
}

fn contribution_invalid(message: impl Into<String>) -> PluginError {
    PluginError::new(PluginErrorKind::ContributionInvalid, message)
}

#[cfg(test)]
#[path = "manifest_tests.rs"]
mod tests;
