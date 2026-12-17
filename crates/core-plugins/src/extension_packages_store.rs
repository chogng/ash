use std::fs;
use std::io::Write;
use std::path::PathBuf;

use crate::ArtifactHandle;
use crate::ExtensionPackagePayload;
use crate::ExtensionsClientError;
use crate::PackageRef;
use serde::Serialize;
use serde::de::DeserializeOwned;
use sha2::Digest;
use sha2::Sha256;

use ash_plugin_materialization::ArtifactStore;
use ash_plugin_materialization::PackageFileStats;

pub(crate) struct Store {
    root: PathBuf,
    artifacts: ArtifactStore,
    state: PathBuf,
}

impl Store {
    pub(crate) fn data_root(&self, package: &PackageRef) -> PathBuf {
        self.root
            .join("plugin-data")
            .join(format!("{:x}", Sha256::digest(package.id.as_bytes())))
    }

    pub(crate) fn runtime_root(&self) -> PathBuf {
        self.root.join("mcp-runtimes")
    }

    /// Historical registry payloads can still be removed, but never become Ash packages merely
    /// because a new registry uses their former source ID. This marker was part of their digest.
    pub(crate) fn is_retired_package(
        &self,
        package: &PackageRef,
    ) -> Result<bool, ExtensionsClientError> {
        self.artifacts
            .contains_entry(&package.digest, "ash-open-vsx.json")
            .map_err(Into::into)
    }

    pub(crate) fn open(root: PathBuf) -> Result<Self, ExtensionsClientError> {
        if root
            .file_name()
            .is_some_and(|name| name == "extensions-manager")
        {
            let legacy = root.with_file_name("marketplace-manager");
            if legacy.exists() {
                if root.exists() {
                    return Err(ExtensionsClientError::storage());
                }
                fs::rename(legacy, &root).map_err(|_| ExtensionsClientError::storage())?;
            }
        }
        fs::create_dir_all(&root).map_err(|_| ExtensionsClientError::storage())?;
        let root = root
            .canonicalize()
            .map_err(|_| ExtensionsClientError::storage())?;
        let artifacts = ArtifactStore::open(&root.join("artifacts"))?;
        Ok(Self {
            state: root.join("manager-state.json"),
            root,
            artifacts,
        })
    }

    pub(crate) fn materialize(
        &self,
        downloaded: &dyn ExtensionPackagePayload,
    ) -> Result<ArtifactHandle, ExtensionsClientError> {
        let package = downloaded.package().clone();
        self.artifacts.materialize(
            &package.digest,
            PackageFileStats {
                file_count: downloaded.expected_file_count(),
                total_bytes: downloaded.expected_size_bytes(),
            },
            |destination| downloaded.copy_to(destination),
        )?;
        Ok(ArtifactHandle {
            id: opaque_id("art", &[&package.digest]),
            package,
        })
    }

    pub(crate) fn remove_artifact(&self, digest: &str) {
        // Only remove an intact manager-owned tree. A modified tree may contain user files.
        if let Ok(root) = self.artifacts.verified_root(digest) {
            let _ = fs::remove_dir_all(root);
        }
    }

    pub(crate) fn export_archive(
        &self,
        package: &PackageRef,
    ) -> Result<Vec<u8>, ExtensionsClientError> {
        self.artifacts
            .export_archive(&package.digest)
            .map_err(Into::into)
    }

    pub(crate) fn read_package_file(
        &self,
        package: &PackageRef,
        relative: &str,
    ) -> Result<Vec<u8>, ExtensionsClientError> {
        self.artifacts
            .read_file(&package.digest, relative)
            .map_err(Into::into)
    }

    pub(crate) fn verified_package_path(
        &self,
        package: &PackageRef,
        relative: &str,
    ) -> Result<PathBuf, ExtensionsClientError> {
        self.artifacts
            .verified_path(&package.digest, relative)
            .map_err(Into::into)
    }

    pub(crate) fn verified_package_root(
        &self,
        package: &PackageRef,
    ) -> Result<PathBuf, ExtensionsClientError> {
        self.artifacts
            .verified_root(&package.digest)
            .map_err(Into::into)
    }

    pub(crate) fn read_state<T>(&self) -> Result<T, ExtensionsClientError>
    where
        T: Default + DeserializeOwned,
    {
        if !self.state.exists() {
            return Ok(T::default());
        }
        let bytes = fs::read(&self.state).map_err(|_| ExtensionsClientError::storage())?;
        serde_json::from_slice(&bytes).map_err(|_| ExtensionsClientError::storage())
    }

    pub(crate) fn write_state<T>(&self, state: &T) -> Result<(), ExtensionsClientError>
    where
        T: Serialize,
    {
        let mut staging = tempfile::NamedTempFile::new_in(&self.root)
            .map_err(|_| ExtensionsClientError::storage())?;
        serde_json::to_writer(&mut staging, state).map_err(|_| ExtensionsClientError::storage())?;
        staging
            .flush()
            .map_err(|_| ExtensionsClientError::storage())?;
        staging
            .as_file()
            .sync_all()
            .map_err(|_| ExtensionsClientError::storage())?;
        staging
            .persist(&self.state)
            .map_err(|_| ExtensionsClientError::storage())?;
        Ok(())
    }
}

pub(crate) fn opaque_id(prefix: &str, values: &[&str]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"marketplace-opaque-id-v1\0");
    hasher.update(prefix.as_bytes());
    for value in values {
        hasher.update([0]);
        hasher.update(value.as_bytes());
    }
    format!(
        "{prefix}_{}",
        encode_hex(&hasher.finalize())[..32].to_owned()
    )
}

fn encode_hex(bytes: &[u8]) -> String {
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(encoded, "{byte:02x}");
    }
    encoded
}

impl Store {
    pub(crate) fn source_cache_root(
        &self,
        id: &ash_utils_plugins::ExtensionSourceId,
    ) -> std::path::PathBuf {
        self.root
            .join("source-cache")
            .join(format!("{:x}", Sha256::digest(id.as_str())))
    }
}
