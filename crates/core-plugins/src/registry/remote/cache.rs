use std::fs;
use std::path::Path;
use std::time::Duration;

use sha2::Digest;
use sha2::Sha256;

use tempfile::TempDir;
use tough::ExpirationEnforcement;
use tough::Limits;
use tough::Repository;
use tough::RepositoryLoader;
use tough::TargetName;

use super::REVOCATIONS_TARGET;
use super::RemoteExtensionsConfig;
use super::directory_url;
use super::transport::LocalTransport;
use crate::ExtensionsClientError;

// A marker travels with the staged repository. Its mtime is only a scheduling
// hint. A cache hit still goes through the pinned root and all TUF checks.
fn refresh_marker(config: &RemoteExtensionsConfig) -> String {
    let mut digest = Sha256::new();
    digest.update(config.metadata_base_url.as_str());
    digest.update([0]);
    digest.update(config.targets_base_url.as_str());
    digest.update([0]);
    digest.update(&config.trusted_root);
    format!("fetched-{:x}", digest.finalize())
}

pub(super) fn remaining_freshness(config: &RemoteExtensionsConfig) -> Option<Duration> {
    let path = config
        .cache_root
        .join("repository")
        .join(refresh_marker(config));
    let metadata = fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let age = metadata.modified().ok()?.elapsed().ok()?;
    config
        .catalog_refresh_interval
        .checked_sub(age)
        .filter(|ttl| !ttl.is_zero())
}

pub(super) async fn cache_repository(
    config: &RemoteExtensionsConfig,
    repository: &Repository,
    package_targets: &[TargetName],
) -> Result<(), ExtensionsClientError> {
    let root = config.cache_root.join("repository");
    let staging = tempfile::Builder::new()
        .prefix(".repository-")
        .tempdir_in(&config.cache_root)
        .map_err(|_| ExtensionsClientError::storage())?;
    let metadata = staging.path().join("metadata");
    let targets = staging.path().join("targets");
    let mut target_names = vec![REVOCATIONS_TARGET.to_owned()];
    target_names.extend(package_targets.iter().map(|name| name.raw().to_owned()));
    repository
        .cache(&metadata, &targets, Some(&target_names), true)
        .await
        .map_err(|_| ExtensionsClientError::storage())?;
    fs::write(staging.path().join(refresh_marker(config)), [])
        .map_err(|_| ExtensionsClientError::storage())?;
    replace_directory(staging, &root)
}

pub(super) async fn open_cached_repository(
    config: &RemoteExtensionsConfig,
) -> Result<Repository, ExtensionsClientError> {
    let root = config.cache_root.join("repository");
    let metadata = directory_url(&root.join("metadata"))?;
    let targets = directory_url(&root.join("targets"))?;
    let datastore = config.cache_root.join("tuf");
    fs::create_dir_all(&datastore).map_err(|_| ExtensionsClientError::storage())?;
    RepositoryLoader::new(&config.trusted_root, metadata.clone(), targets.clone())
        .transport(LocalTransport { metadata, targets })
        .datastore(datastore)
        .limits(Limits::default())
        .expiration_enforcement(ExpirationEnforcement::Safe)
        .load()
        .await
        .map_err(|_| ExtensionsClientError::package_untrusted())
}

pub(super) async fn open_icon_repository(
    config: &RemoteExtensionsConfig,
) -> Result<(Repository, TempDir), ExtensionsClientError> {
    let root = config.cache_root.join("repository");
    let metadata = directory_url(&root.join("metadata"))?;
    let targets = directory_url(&root.join("targets"))?;
    // Icon reads may run concurrently with each other or a refresh. Never publish their datastore.
    let stage = stage_datastore(&config.cache_root, &config.cache_root.join("tuf"))?;
    let repository = RepositoryLoader::new(&config.trusted_root, metadata.clone(), targets.clone())
        .transport(super::transport::IconTransport {
            cache: LocalTransport { metadata, targets },
            origin: config.targets_base_url.clone(),
            tls: config.tls_root_certificates.clone(),
        })
        .datastore(stage.path())
        .limits(Limits::default())
        .expiration_enforcement(ExpirationEnforcement::Safe)
        .load()
        .await
        .map_err(|_| ExtensionsClientError::package_untrusted())?;
    Ok((repository, stage))
}

pub(super) fn prepare_cache_root(root: &Path) -> Result<(), ExtensionsClientError> {
    if root.exists() {
        let metadata = fs::symlink_metadata(root).map_err(|_| ExtensionsClientError::storage())?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(ExtensionsClientError::storage());
        }
    } else {
        fs::create_dir_all(root).map_err(|_| ExtensionsClientError::storage())?;
    }
    recover_directory(root, "repository")?;
    recover_directory(root, "tuf")
}

pub(super) fn stage_datastore(
    root: &Path,
    current: &Path,
) -> Result<TempDir, ExtensionsClientError> {
    let staging = tempfile::Builder::new()
        .prefix(".tuf-state-")
        .tempdir_in(root)
        .map_err(|_| ExtensionsClientError::storage())?;
    if !current.exists() {
        return Ok(staging);
    }
    let metadata = fs::symlink_metadata(current).map_err(|_| ExtensionsClientError::storage())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(ExtensionsClientError::storage());
    }
    for entry in fs::read_dir(current).map_err(|_| ExtensionsClientError::storage())? {
        let entry = entry.map_err(|_| ExtensionsClientError::storage())?;
        if !entry
            .file_type()
            .map_err(|_| ExtensionsClientError::storage())?
            .is_file()
        {
            return Err(ExtensionsClientError::storage());
        }
        fs::copy(entry.path(), staging.path().join(entry.file_name()))
            .map_err(|_| ExtensionsClientError::storage())?;
    }
    Ok(staging)
}

pub(super) fn replace_directory(
    staging: TempDir,
    destination: &Path,
) -> Result<(), ExtensionsClientError> {
    let source = staging.keep();
    let backup = destination.with_extension("previous");
    if backup.exists() {
        fs::remove_dir_all(&backup).map_err(|_| ExtensionsClientError::storage())?;
    }
    if destination.exists() {
        fs::rename(destination, &backup).map_err(|_| ExtensionsClientError::storage())?;
    }
    if fs::rename(&source, destination).is_err() {
        if backup.exists() {
            let _ = fs::rename(&backup, destination);
        }
        return Err(ExtensionsClientError::storage());
    }
    if backup.exists() {
        fs::remove_dir_all(backup).map_err(|_| ExtensionsClientError::storage())?;
    }
    Ok(())
}

fn recover_directory(root: &Path, name: &str) -> Result<(), ExtensionsClientError> {
    let current = root.join(name);
    let backup = current.with_extension("previous");
    match (current.exists(), backup.exists()) {
        (false, true) => fs::rename(backup, current).map_err(|_| ExtensionsClientError::storage()),
        (true, true) => fs::remove_dir_all(backup).map_err(|_| ExtensionsClientError::storage()),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "cache_tests.rs"]
mod tests;
