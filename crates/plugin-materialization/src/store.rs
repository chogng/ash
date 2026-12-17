use crate::LocalPluginPackage;
use crate::PluginPackageSource;
use crate::snapshot::create_stable_local_snapshot_with_observer;
use ash_plugin::InstalledPluginRef;
use ash_plugin::PluginError;
use ash_plugin::PluginErrorKind;
use ash_plugin::PluginPackageDigest;
use ash_utils_path::CanonicalPathRoot;
use ash_utils_path::NoSymlinkPathError;
use ash_utils_path::NoSymlinkPathStatus;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// Immutable package object selected for one Plugin activation generation.
#[derive(Clone, Debug)]
pub struct InstalledPluginPackage {
    package: LocalPluginPackage,
    object_root: PathBuf,
    object_boundary: CanonicalPathRoot,
    data_root: PathBuf,
}

impl InstalledPluginPackage {
    pub fn manifest(&self) -> &ash_plugin::PluginManifest {
        self.package.manifest()
    }

    pub fn package_digest(&self) -> &PluginPackageDigest {
        self.package.package_digest()
    }

    pub fn package(&self) -> &LocalPluginPackage {
        &self.package
    }

    /// Returns the root of this exact immutable package object for trusted runtime composition.
    ///
    /// Launchers may use this path to bind the extension process working directory or a sandbox
    /// mount. Contributions must continue to resolve declared files through [`Self::resolve_file`]
    /// or [`Self::resolve_directory`] and must not use this accessor to bypass path validation.
    pub fn package_root(&self) -> &Path {
        &self.object_root
    }

    /// Persistent data for this local plugin, separate from its immutable versions.
    pub fn data_root(&self) -> &Path {
        &self.data_root
    }

    /// Resolves one validated regular file inside this immutable object.
    pub fn resolve_file(&self, path: &ash_plugin::PluginPath) -> Result<PathBuf, PluginError> {
        let candidate = self.object_root.join(path.to_platform_path());
        require_existing_store_path(&self.object_boundary, &candidate)?;
        let canonical = candidate.canonicalize().map_err(store_io)?;
        if !canonical.starts_with(&self.object_root)
            || !fs::symlink_metadata(&candidate)
                .map_err(store_io)?
                .is_file()
        {
            return Err(PluginError::new(
                PluginErrorKind::PackageUnsafe,
                "installed Plugin file escaped its immutable object",
            ));
        }
        Ok(canonical)
    }

    /// Resolves one validated directory inside this immutable object.
    pub fn resolve_directory(&self, path: &ash_plugin::PluginPath) -> Result<PathBuf, PluginError> {
        let candidate = self.object_root.join(path.to_platform_path());
        require_existing_store_path(&self.object_boundary, &candidate)?;
        let canonical = candidate.canonicalize().map_err(store_io)?;
        if !canonical.starts_with(&self.object_root)
            || !fs::symlink_metadata(&candidate).map_err(store_io)?.is_dir()
        {
            return Err(PluginError::new(
                PluginErrorKind::PackageUnsafe,
                "installed Plugin directory escaped its immutable object",
            ));
        }
        Ok(canonical)
    }

    /// Reads one bounded UTF-8 definition file from this immutable object.
    pub fn read_utf8_file(
        &self,
        path: &ash_plugin::PluginPath,
        maximum_bytes: u64,
    ) -> Result<String, PluginError> {
        let file = self.resolve_file(path)?;
        let metadata = fs::metadata(&file).map_err(store_io)?;
        if metadata.len() > maximum_bytes {
            return Err(PluginError::new(
                PluginErrorKind::ContributionInvalid,
                "installed Plugin definition exceeds its size limit",
            ));
        }
        fs::read_to_string(file).map_err(|_| {
            PluginError::new(
                PluginErrorKind::ContributionInvalid,
                "installed Plugin definition is not valid UTF-8",
            )
        })
    }
}

/// Immutable content-addressed store for validated local Plugin packages.
///
/// Installation copies into a unique staging directory, validates the copy, and then atomically
/// promotes it. It does not enable contributions, grant permissions, or start a runtime.
#[derive(Clone, Debug)]
pub struct PluginPackageStore {
    root: PathBuf,
    boundary: CanonicalPathRoot,
}

impl PluginPackageStore {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, PluginError> {
        let requested_root = std::path::absolute(root.as_ref()).map_err(store_io)?;
        fs::create_dir_all(&requested_root).map_err(store_io)?;
        let requested_boundary = CanonicalPathRoot::new(&requested_root).map_err(store_io)?;
        require_existing_store_path(&requested_boundary, &requested_root)?;
        let root = requested_boundary.path().to_path_buf();
        let boundary = CanonicalPathRoot::new(&root).map_err(store_io)?;
        ensure_store_directory(&boundary, &root.join("objects"))?;
        ensure_store_directory(&boundary, &root.join("staging"))?;
        sync_directory(&root)?;
        Ok(Self { root, boundary })
    }

    /// Removes only transient staging leftovers from an interrupted installation.
    ///
    /// The object store deliberately retains unreferenced immutable packages: a caller may have
    /// installed a package into the store immediately before opening the authority and still be
    /// preparing its durable Install command.
    pub fn recover_orphans(&self) -> Result<(), PluginError> {
        let staging = self.root.join("staging");
        require_existing_store_path(&self.boundary, &staging)?;
        for entry in fs::read_dir(&staging).map_err(store_io)? {
            let entry = entry.map_err(store_io)?;
            let metadata = entry.file_type().map_err(store_io)?;
            if metadata.is_dir() {
                require_existing_store_path(&self.boundary, &entry.path())?;
                fs::remove_dir_all(entry.path()).map_err(store_io)?;
            } else {
                return Err(PluginError::new(
                    PluginErrorKind::PackageUnsafe,
                    "Plugin staging contains a non-directory orphan",
                ));
            }
        }
        sync_directory(&staging)?;
        sync_directory(&self.root)
    }

    pub fn install_local(
        &self,
        package: &LocalPluginPackage,
    ) -> Result<InstalledPluginRef, PluginError> {
        self.install_local_with_snapshot_observer(package, |_, _| {})
    }

    fn install_local_with_snapshot_observer(
        &self,
        package: &LocalPluginPackage,
        mut after_snapshot: impl FnMut(usize, &Path),
    ) -> Result<InstalledPluginRef, PluginError> {
        let PluginPackageSource::LocalDevelopment { canonical_path } = package.source() else {
            return Err(PluginError::new(
                PluginErrorKind::SourceUnavailable,
                "built-in Plugin installation is owned by the Ash release",
            ));
        };
        let staging_root = self.root.join("staging");
        require_existing_store_path(&self.boundary, &staging_root)?;
        let (staging, installed) = create_stable_local_snapshot_with_observer(
            package,
            canonical_path,
            &staging_root,
            &mut after_snapshot,
        )?;
        let object = self.object_path(installed.package_digest());
        if inspect_store_path(&self.boundary, &object)? == NoSymlinkPathStatus::Missing {
            sync_directory_tree(staging.path())?;
            if let Err(error) = fs::rename(staging.path(), &object)
                && inspect_store_path(&self.boundary, &object)? == NoSymlinkPathStatus::Missing
            {
                return Err(store_io(error));
            }
            require_existing_store_path(&self.boundary, &object)?;
            sync_directory(&self.root.join("objects"))?;
        }
        // A concurrent installation may have won the rename. Validate its bytes too.
        validate_object(&object, &installed)?;
        Ok(InstalledPluginRef {
            id: installed.manifest().id.clone(),
            version: installed.manifest().version.clone(),
            digest: installed.package_digest().clone(),
        })
    }

    pub fn read(&self, installed: &InstalledPluginRef) -> Result<LocalPluginPackage, PluginError> {
        let root = self.object_path(&installed.digest);
        if inspect_store_path(&self.boundary, &root)? == NoSymlinkPathStatus::Missing {
            return Err(PluginError::new(
                PluginErrorKind::PackageConflict,
                "installed Plugin object does not match its recorded digest",
            ));
        }
        let package = LocalPluginPackage::load(&root).map_err(|_| {
            PluginError::new(
                PluginErrorKind::PackageConflict,
                "installed Plugin object is invalid",
            )
        })?;
        if package.manifest().id != installed.id
            || package.manifest().version != installed.version
            || package.package_digest() != &installed.digest
        {
            return Err(PluginError::new(
                PluginErrorKind::PackageConflict,
                "installed Plugin reference does not match immutable object content",
            ));
        }
        Ok(package)
    }

    pub fn export_archive(&self, installed: &InstalledPluginRef) -> Result<Vec<u8>, PluginError> {
        let root = self.object_path(&installed.digest);
        require_existing_store_path(&self.boundary, &root)?;
        crate::plugin_bundle_archive::export(
            &root,
            crate::digest::PackageLayout::LocalPlugin,
            installed.digest.as_str(),
        )
    }

    /// Loads one exact immutable package object for activation consumers.
    pub fn activate(
        &self,
        installed: &InstalledPluginRef,
    ) -> Result<InstalledPluginPackage, PluginError> {
        let package = self.read(installed)?;
        let object_root = self.object_path(&installed.digest);
        let object_boundary = CanonicalPathRoot::new(&object_root).map_err(store_io)?;
        let identity = PluginPackageDigest::sha256(package.manifest().id.as_str());
        Ok(InstalledPluginPackage {
            data_root: self.root.join("plugin-data").join(&identity.as_str()[7..]),
            package,
            object_root,
            object_boundary,
        })
    }

    /// Detaches an unreferenced object in one rename. Drop the returned directory after
    /// releasing the lifecycle lock. Interrupted cleanup is retried by `recover_orphans`.
    pub fn detach_object(
        &self,
        digest: &PluginPackageDigest,
    ) -> Result<Option<tempfile::TempDir>, PluginError> {
        let object = self.object_path(digest);
        match inspect_store_path(&self.boundary, &object)? {
            NoSymlinkPathStatus::Existing
                if fs::symlink_metadata(&object).map_err(store_io)?.is_dir() =>
            {
                let staging = self.root.join("staging");
                require_existing_store_path(&self.boundary, &staging)?;
                let retired = tempfile::Builder::new()
                    .prefix("remove-")
                    .tempdir_in(&staging)
                    .map_err(store_io)?;
                fs::rename(&object, retired.path().join("package")).map_err(store_io)?;
                sync_directory(&self.root.join("objects"))?;
                Ok(Some(retired))
            }
            NoSymlinkPathStatus::Existing => Err(PluginError::new(
                PluginErrorKind::PackageUnsafe,
                "Plugin object path is not a regular directory",
            )),
            NoSymlinkPathStatus::Missing => Ok(None),
        }
    }

    fn object_path(&self, digest: &PluginPackageDigest) -> PathBuf {
        self.root.join("objects").join(
            digest
                .as_str()
                .strip_prefix("sha256:")
                .expect("validated digest has a SHA-256 prefix"),
        )
    }
}

fn inspect_store_path(
    boundary: &CanonicalPathRoot,
    path: &Path,
) -> Result<NoSymlinkPathStatus, PluginError> {
    boundary
        .inspect_without_symlinks(path)
        .map_err(|error| match error {
            NoSymlinkPathError::Unavailable { source, .. } => store_io(source),
            NoSymlinkPathError::OutsideRoot(_) | NoSymlinkPathError::Symlink(_) => {
                unsafe_store_path()
            }
        })
}

fn require_existing_store_path(
    boundary: &CanonicalPathRoot,
    path: &Path,
) -> Result<(), PluginError> {
    if inspect_store_path(boundary, path)? != NoSymlinkPathStatus::Existing {
        return Err(unsafe_store_path());
    }
    Ok(())
}

fn ensure_store_directory(boundary: &CanonicalPathRoot, path: &Path) -> Result<(), PluginError> {
    if inspect_store_path(boundary, path)? == NoSymlinkPathStatus::Missing {
        fs::create_dir_all(path).map_err(store_io)?;
    }
    require_existing_store_path(boundary, path)?;
    if !fs::symlink_metadata(path).map_err(store_io)?.is_dir() {
        return Err(unsafe_store_path());
    }
    Ok(())
}

fn unsafe_store_path() -> PluginError {
    PluginError::new(
        PluginErrorKind::PackageUnsafe,
        "Plugin package store path contains a symbolic link",
    )
}

fn validate_object(object: &Path, snapshot: &LocalPluginPackage) -> Result<(), PluginError> {
    let existing = LocalPluginPackage::load(object)?;
    if existing.package_digest() != snapshot.package_digest()
        || existing.manifest().id != snapshot.manifest().id
        || existing.manifest().version != snapshot.manifest().version
    {
        return Err(PluginError::new(
            PluginErrorKind::PackageConflict,
            "Plugin object path contains different content",
        ));
    }
    Ok(())
}

fn sync_directory_tree(path: &Path) -> Result<(), PluginError> {
    let mut entries = fs::read_dir(path)
        .map_err(store_io)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(store_io)?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if entry.file_type().map_err(store_io)?.is_dir() {
            sync_directory_tree(&entry.path())?;
        }
    }
    sync_directory(path)
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), PluginError> {
    fs::File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(store_io)?;
    Ok(())
}

#[cfg(not(unix))]
fn sync_directory(_: &Path) -> Result<(), PluginError> {
    Ok(())
}

fn store_io(_: impl std::fmt::Display) -> PluginError {
    PluginError::new(
        PluginErrorKind::SourceUnavailable,
        "Plugin package store operation failed",
    )
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
