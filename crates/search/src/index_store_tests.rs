use std::fs;
use std::process::Command;
use std::str::FromStr;
use std::time::Duration;

use ash_file_access::DirId;
use tempfile::TempDir;

use super::ClearOutcome;
use super::IndexStore;

fn dir_id(byte: char) -> DirId {
    DirId::from_str(&format!("sha256:{}", byte.to_string().repeat(64))).unwrap()
}

#[test]
fn reuses_existing_index_directories_and_lock_files() {
    let profile = TempDir::new().unwrap();
    let dir = dir_id('a');
    let cache = profile.path().join("cache");
    let indexes = cache.join("dirs").join("a".repeat(64)).join("indexes");
    let locks = cache.join("locks/dirs").join("a".repeat(64));
    fs::create_dir_all(&locks).unwrap();
    let name = "grep";
    let existing = indexes.join(name);
    fs::create_dir_all(&existing).unwrap();
    fs::write(existing.join("sentinel"), b"existing").unwrap();
    let lock = fs::File::create(locks.join(format!("{name}.lock"))).unwrap();
    fs2::FileExt::lock_exclusive(&lock).unwrap();

    let storage = IndexStore::open(profile.path()).unwrap();
    assert_eq!(storage.clear_index(&dir).unwrap(), ClearOutcome::InUse);
    drop(lock);
    let lease = storage.acquire(&dir).unwrap();
    assert_eq!(lease.directory(), existing);
    assert_eq!(
        fs::read(lease.directory().join("sentinel")).unwrap(),
        b"existing"
    );
    assert!(cache.join("locks/indexes.lock").is_file());
}

#[test]
fn clear_index_waits_for_users_and_is_idempotent() {
    let profile = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let dir = dir_id('b');
    let lease = storage.acquire(&dir).unwrap();
    fs::write(lease.directory().join("index.sqlite3"), b"index").unwrap();

    assert_eq!(storage.clear_index(&dir).unwrap(), ClearOutcome::InUse);
    drop(lease);
    assert_eq!(storage.clear_index(&dir).unwrap(), ClearOutcome::Cleared);
    assert_eq!(
        storage.clear_index(&dir).unwrap(),
        ClearOutcome::AlreadyAbsent
    );
}

#[test]
fn clear_all_does_not_remove_an_open_dir() {
    let profile = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let dir = dir_id('d');
    let lease = storage.acquire(&dir).unwrap();

    assert_eq!(storage.clear_all().unwrap(), ClearOutcome::InUse);
    drop(lease);
    assert_eq!(storage.clear_all().unwrap(), ClearOutcome::Cleared);
    assert!(profile.path().join("cache/dirs").is_dir());
}

#[cfg(unix)]
#[test]
fn releasing_a_lease_unlocks_descriptors_inherited_by_a_child() {
    let profile = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let dir = dir_id('7');
    let lease = storage.acquire(&dir).unwrap();
    // A duplicated descriptor shares the lock just as a child does between fork and exec.
    let inherited_global = lease._global_lock.0.try_clone().unwrap();
    let inherited_index = lease._index_lock.0.try_clone().unwrap();
    drop(lease);

    assert_eq!(storage.clear_index(&dir).unwrap(), ClearOutcome::Cleared);
    assert_eq!(storage.clear_all().unwrap(), ClearOutcome::Cleared);
    drop((inherited_global, inherited_index));
}

#[test]
fn a_cross_process_lease_blocks_explicit_deletion() {
    let profile = TempDir::new().unwrap();
    let coordination = TempDir::new().unwrap();
    let ready = coordination.path().join("ready");
    let release = coordination.path().join("release");
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "index_store::tests::cross_process_lease_child",
            "--nocapture",
        ])
        .env("ASH_INDEX_LOCK_TEST_ROOT", profile.path())
        .env("ASH_INDEX_LOCK_TEST_READY", &ready)
        .env("ASH_INDEX_LOCK_TEST_RELEASE", &release)
        .spawn()
        .unwrap();
    wait_for_path(&ready);

    let storage = IndexStore::open(profile.path()).unwrap();
    assert_eq!(
        storage.clear_index(&dir_id('f')).unwrap(),
        ClearOutcome::InUse
    );

    fs::write(&release, []).unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(
        storage.clear_index(&dir_id('f')).unwrap(),
        ClearOutcome::Cleared
    );
}

#[test]
fn cross_process_lease_child() {
    let Some(profile) = std::env::var_os("ASH_INDEX_LOCK_TEST_ROOT") else {
        return;
    };
    let storage = IndexStore::open(std::path::Path::new(&profile)).unwrap();
    let _lease = storage.acquire(&dir_id('f')).unwrap();
    fs::write(std::env::var_os("ASH_INDEX_LOCK_TEST_READY").unwrap(), []).unwrap();
    let release =
        std::path::PathBuf::from(std::env::var_os("ASH_INDEX_LOCK_TEST_RELEASE").unwrap());
    wait_for_path(&release);
}

fn wait_for_path(path: &std::path::Path) {
    for _ in 0..500 {
        if path.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("timed out waiting for {}", path.display());
}

#[cfg(unix)]
#[test]
fn refuses_to_follow_a_symlink_during_clear() {
    use std::os::unix::fs::symlink;

    let profile = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let dir = dir_id('e');
    let index_directory = storage.index_directory(&dir);
    fs::create_dir_all(index_directory.parent().unwrap()).unwrap();
    symlink(outside.path(), &index_directory).unwrap();

    let error = storage.clear_index(&dir).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert!(outside.path().is_dir());
}

#[cfg(unix)]
#[test]
fn refuses_to_follow_an_ancestor_symlink_during_clear() {
    use std::os::unix::fs::symlink;

    let profile = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let dir = dir_id('9');
    fs::remove_dir(&storage.dirs_root).unwrap();
    symlink(outside.path(), &storage.dirs_root).unwrap();
    let outside_index = outside.path().join("9".repeat(64)).join("indexes/grep");
    fs::create_dir_all(&outside_index).unwrap();
    fs::write(outside_index.join("sentinel"), b"outside").unwrap();

    let error = storage.clear_index(&dir).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert_eq!(
        fs::read(outside_index.join("sentinel")).unwrap(),
        b"outside"
    );
}

#[cfg(unix)]
#[test]
fn refuses_to_follow_an_ancestor_symlink_during_acquire() {
    use std::os::unix::fs::symlink;

    let profile = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    fs::remove_dir(&storage.dirs_root).unwrap();
    symlink(outside.path(), &storage.dirs_root).unwrap();

    let error = storage.acquire(&dir_id('8')).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
}

#[cfg(unix)]
#[test]
fn refuses_to_open_a_symlinked_lock_file() {
    use std::os::unix::fs::symlink;

    let profile = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let storage = IndexStore::open(profile.path()).unwrap();
    let outside_lock = outside.path().join("outside.lock");
    fs::write(&outside_lock, b"outside").unwrap();
    symlink(
        &outside_lock,
        storage.locks_root.join(super::GLOBAL_LOCK_FILE),
    )
    .unwrap();

    let error = storage.clear_all().unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert_eq!(fs::read(outside_lock).unwrap(), b"outside");
}

#[cfg(unix)]
#[test]
fn open_rejects_a_symlinked_cache_root_before_creating_index_directories() {
    use std::os::unix::fs::symlink;

    let profile = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    symlink(outside.path(), profile.path().join("cache")).unwrap();

    let error = IndexStore::open(profile.path()).unwrap_err();

    assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
    assert!(!outside.path().join("locks").exists());
    assert!(!outside.path().join("dirs").exists());
}
