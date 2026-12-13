use std::io::Cursor;
use std::io::Write;

use sha2::Digest;
use sha2::Sha256;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

use super::*;
use crate::ArtifactStore;

const FILE: &str = "skill/SKILL.md";
const BODY: &[u8] = b"# Review\n";

fn archive(path: &str) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(path, SimpleFileOptions::default()).unwrap();
    zip.write_all(BODY).unwrap();
    zip.finish().unwrap().into_inner()
}

fn expected_digest() -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"marketplace-package-v1\0");
    hasher.update((FILE.len() as u64).to_be_bytes());
    hasher.update(FILE.as_bytes());
    hasher.update((BODY.len() as u64).to_be_bytes());
    hasher.update(BODY);
    format!("sha256:{:x}", hasher.finalize())
}

fn stats() -> PackageFileStats {
    PackageFileStats::for_archive(1, BODY.len() as u64).unwrap()
}

#[test]
fn verified_bundle_survives_cache_cleanup_only_as_a_published_artifact() {
    let cache = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = ArtifactStore::open(profile.path()).unwrap();
    let digest = expected_digest();
    let bundle = RemoteBundle::unpack(cache.path(), &archive(FILE), &digest, stats()).unwrap();
    assert_eq!(bundle.stats(), stats());
    store
        .materialize(&digest, bundle.stats(), |path| bundle.copy_to(path))
        .unwrap();
    drop(bundle);
    assert!(fs::read_dir(cache.path()).unwrap().next().is_none());
    assert_eq!(store.read_file(&digest, FILE).unwrap(), BODY);
    assert_eq!(
        store.verified_path(&digest, FILE).unwrap(),
        store.verified_root(&digest).unwrap().join(FILE)
    );
    store
        .materialize::<ArtifactError>(&digest, stats(), |_| panic!("cache hit"))
        .unwrap();
    let exported = store.export_archive(&digest).unwrap();
    RemoteBundle::unpack(cache.path(), &exported, &digest, stats()).unwrap();
    fs::write(store.verified_path(&digest, FILE).unwrap(), b"changed").unwrap();
    assert_eq!(store.export_archive(&digest), Err(ArtifactError::Untrusted));
}

#[test]
fn invalid_archive_or_mismatched_signed_metadata_leaves_no_staging_tree() {
    let cache = tempfile::tempdir().unwrap();
    let digest = expected_digest();
    let bytes = archive(FILE);
    for (bytes, digest, stats) in [
        (bytes.clone(), format!("sha256:{}", "0".repeat(64)), stats()),
        (
            bytes.clone(),
            digest.clone(),
            PackageFileStats::for_archive(2, BODY.len() as u64).unwrap(),
        ),
        (
            bytes,
            digest.clone(),
            PackageFileStats::for_archive(1, 1).unwrap(),
        ),
        (archive("../outside"), digest.clone(), stats()),
        (vec![0; 10], digest, stats()),
    ] {
        assert_eq!(
            RemoteBundle::unpack(cache.path(), &bytes, &digest, stats).err(),
            Some(ArtifactError::Untrusted)
        );
        assert!(fs::read_dir(cache.path()).unwrap().next().is_none());
    }
    for (files, size) in [
        (0, 1),
        (1, 0),
        (MAX_PACKAGE_FILES + 1, 1),
        (1, MAX_PACKAGE_TOTAL_BYTES + 1),
    ] {
        assert_eq!(
            PackageFileStats::for_archive(files, size),
            Err(ArtifactError::Untrusted)
        );
    }
}

#[test]
fn changed_download_is_rejected_before_artifact_publication() {
    let cache = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = ArtifactStore::open(profile.path()).unwrap();
    let digest = expected_digest();
    let bundle = RemoteBundle::unpack(cache.path(), &archive(FILE), &digest, stats()).unwrap();
    fs::write(
        bundle.staging.path().join("contents").join(FILE),
        b"# Edited\n",
    )
    .unwrap();
    assert_eq!(
        store.materialize(&digest, stats(), |path| bundle.copy_to(path)),
        Err(ArtifactError::Untrusted)
    );
    assert!(fs::read_dir(profile.path()).unwrap().next().is_none());
}

#[test]
fn extraction_refuses_existing_directories_and_copy_preserves_existing_files() {
    let root = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let bytes = archive(FILE);
    assert_eq!(
        plugin_bundle_archive::extract(&bytes, root.path()),
        Err(ArtifactError::Storage)
    );
    let sentinel = root.path().join("sentinel");
    fs::write(&sentinel, b"keep").unwrap();
    let bundle = RemoteBundle::unpack(cache.path(), &bytes, &expected_digest(), stats()).unwrap();
    assert_eq!(bundle.copy_to(root.path()), Err(ArtifactError::Storage));
    assert_eq!(fs::read(sentinel).unwrap(), b"keep");
    assert!(!root.path().join(FILE).exists());
}

#[test]
fn archive_links_are_rejected() {
    let root = tempfile::tempdir().unwrap();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.add_symlink(FILE, "other", SimpleFileOptions::default())
        .unwrap();
    let bytes = zip.finish().unwrap().into_inner();
    assert_eq!(
        RemoteBundle::unpack(root.path(), &bytes, &expected_digest(), stats()).err(),
        Some(ArtifactError::Untrusted)
    );
    assert!(fs::read_dir(root.path()).unwrap().next().is_none());
}

#[cfg(unix)]
#[test]
fn staging_and_artifact_roots_cannot_be_redirected_to_another_directory() {
    use std::os::unix::fs::symlink;

    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let link = root.path().join("link");
    symlink(outside.path(), &link).unwrap();
    let bytes = archive(FILE);
    assert_eq!(
        plugin_bundle_archive::extract(&bytes, &link),
        Err(ArtifactError::Storage)
    );
    assert!(ArtifactStore::open(&link).is_err());
    let bundle = RemoteBundle::unpack(root.path(), &bytes, &expected_digest(), stats()).unwrap();
    assert_eq!(bundle.copy_to(&link), Err(ArtifactError::Storage));
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
}
