use super::*;
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};

static NEXT_DIR: AtomicU64 = AtomicU64::new(1);

thread_local! {
    static READ_RESOLUTION_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static WRITE_RESOLUTION_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static MUTATION_STAGING_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static WRITE_PUBLICATION_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

pub(super) fn after_read_resolution() {
    let hook = READ_RESOLUTION_HOOK.with(|hook| hook.borrow_mut().take());
    if let Some(hook) = hook {
        hook();
    }
}

pub(super) fn after_write_resolution() {
    let hook = WRITE_RESOLUTION_HOOK.with(|hook| hook.borrow_mut().take());
    if let Some(hook) = hook {
        hook();
    }
}

pub(super) fn before_write_publication() {
    let hook = WRITE_PUBLICATION_HOOK.with(|hook| hook.borrow_mut().take());
    if let Some(hook) = hook {
        hook();
    }
}

pub(super) fn after_mutation_staging() {
    let hook = MUTATION_STAGING_HOOK.with(|hook| hook.borrow_mut().take());
    if let Some(hook) = hook {
        hook();
    }
}

#[cfg(unix)]
pub(crate) fn on_read_resolution(hook: impl FnOnce() + 'static) {
    READ_RESOLUTION_HOOK.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}

#[cfg(unix)]
pub(crate) fn on_write_resolution(hook: impl FnOnce() + 'static) {
    WRITE_RESOLUTION_HOOK.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}

#[cfg(unix)]
pub(crate) fn on_mutation_staging(hook: impl FnOnce() + 'static) {
    MUTATION_STAGING_HOOK.with(|slot| *slot.borrow_mut() = Some(Box::new(hook)));
}

#[test]
fn delete_file_if_unchanged_rejects_external_save_between_check_and_removal() {
    let directory = TestDir::new();
    let path = Path::new("file");
    let absolute = directory.path.join(path);
    fs::write(&absolute, b"original").unwrap();
    let files = directory.file_system();
    let revision = files.read_file_with_revision(path, 100).unwrap().revision;
    let writer_path = absolute.clone();
    WRITE_PUBLICATION_HOOK.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move || {
            fs::write(writer_path, b"new save").unwrap()
        }));
    });
    assert_eq!(
        files.delete_file_if_unchanged(path, &revision, 100),
        Err(FileSystemError::RevisionConflict(path.into()))
    );
    assert_eq!(fs::read(&absolute).unwrap(), b"new save");
    assert_eq!(fs::read_dir(&directory.path).unwrap().count(), 1);

    let revision = files.read_file_with_revision(path, 100).unwrap().revision;
    assert_eq!(
        files.delete_file_if_unchanged(path, &revision, 100),
        Ok(FileDeleteOutcome::Deleted)
    );
    assert_eq!(fs::read_dir(&directory.path).unwrap().count(), 0);
}

#[test]
fn delete_file_if_unchanged_keeps_both_saves_when_the_path_is_recreated() {
    let directory = TestDir::new();
    let path = Path::new("file");
    let absolute = directory.path.join(path);
    fs::write(&absolute, b"original").unwrap();
    let files = directory.file_system();
    let revision = files.read_file_with_revision(path, 100).unwrap().revision;
    let writer_path = absolute.clone();
    WRITE_PUBLICATION_HOOK.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move || {
            fs::write(writer_path, b"first save").unwrap()
        }));
    });
    let writer_path = absolute.clone();
    MUTATION_STAGING_HOOK.with(|hook| {
        *hook.borrow_mut() = Some(Box::new(move || {
            fs::write(writer_path, b"second save").unwrap()
        }));
    });
    let Ok(FileDeleteOutcome::RecoveryRequired {
        path: recovery_path,
    }) = files.delete_file_if_unchanged(path, &revision, 100)
    else {
        panic!("the staged file must remain available for recovery");
    };
    assert_eq!(fs::read(recovery_path).unwrap(), b"first save");
    assert_eq!(fs::read(absolute).unwrap(), b"second save");
}

#[cfg(unix)]
#[test]
fn concurrent_symlink_replacement_cannot_write_a_restricted_subtree() {
    #[derive(Clone, Copy, Debug)]
    enum WriteOperation {
        Write,
        Create,
        MissingOrEmpty,
    }
    for access in [
        ash_file_access::PathAccess::Denied,
        ash_file_access::PathAccess::ReadOnly,
    ] {
        for (replaced, target) in [
            ("visible", "restricted"),
            ("visible/nested", "../restricted/nested"),
        ] {
            for exists in [false, true] {
                for operation in [
                    WriteOperation::Write,
                    WriteOperation::Create,
                    WriteOperation::MissingOrEmpty,
                ] {
                    let directory = TestDir::new();
                    fs::create_dir_all(directory.path.join("visible/nested")).unwrap();
                    fs::create_dir_all(directory.path.join("restricted/nested")).unwrap();
                    let path = Path::new("visible/nested/file");
                    let protected = directory.path.join("restricted/nested/file");
                    if exists {
                        // An empty target also exercises MissingOrEmpty's append publication.
                        fs::write(directory.path.join(path), b"").unwrap();
                        fs::write(&protected, b"").unwrap();
                    }
                    let grant = Grant::for_environment(
                        Dir::open_local(&directory.path).unwrap(),
                        ash_file_access::GrantSource::ExplicitUser,
                        ash_file_access::Permissions::new([Permission::WriteFiles]),
                    )
                    .with_path_policy(
                        ash_file_access::PathAccessPolicy::new(
                            ash_file_access::PathAccess::ReadWrite,
                            vec![ash_file_access::PathAccessRule {
                                pattern: "restricted".into(),
                                access,
                            }],
                        )
                        .unwrap(),
                    );
                    let files = LocalFileSystem::new(grant);
                    assert!(
                        files
                            .write_file(Path::new("restricted/nested/file"), b"new", 100)
                            .is_err()
                    );
                    let (resolved_tx, resolved_rx) = std::sync::mpsc::sync_channel(0);
                    let (replaced_tx, replaced_rx) = std::sync::mpsc::sync_channel(0);
                    WRITE_RESOLUTION_HOOK.with(|hook| {
                        *hook.borrow_mut() = Some(Box::new(move || {
                            resolved_tx.send(()).unwrap();
                            replaced_rx
                                .recv_timeout(std::time::Duration::from_secs(10))
                                .unwrap();
                        }));
                    });
                    let result = std::thread::scope(|scope| {
                        let root = &directory.path;
                        scope.spawn(move || {
                            resolved_rx
                                .recv_timeout(std::time::Duration::from_secs(10))
                                .unwrap();
                            fs::rename(root.join(replaced), root.join("old")).unwrap();
                            std::os::unix::fs::symlink(target, root.join(replaced)).unwrap();
                            replaced_tx.send(()).unwrap();
                        });
                        // Release the external writer after policy checks, before reopening
                        // the parent. This interleaving must never reach the restricted tree.
                        match operation {
                            WriteOperation::Write => files.write_file(path, b"new", 100),
                            WriteOperation::Create => {
                                files.create_file(path, ExistingTargetBehavior::Overwrite)
                            }
                            WriteOperation::MissingOrEmpty => files.write_file_with_condition(
                                path,
                                b"new",
                                100,
                                &FileWriteCondition::MissingOrEmpty,
                            ),
                        }
                    });
                    assert!(
                        result.is_err(),
                        "{operation:?}, {access:?}, exists={exists} followed replaced {replaced}"
                    );
                    if exists {
                        assert_eq!(fs::read(&protected).unwrap(), b"");
                    } else {
                        assert!(!protected.exists());
                    }
                    assert_eq!(
                        fs::read_dir(directory.path.join("restricted/nested"))
                            .unwrap()
                            .count(),
                        usize::from(exists)
                    );
                }
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn writes_and_returned_metadata_use_the_pinned_parent_after_replacement() {
    for condition in [
        FileWriteCondition::Unconditional,
        FileWriteCondition::MissingOrEmpty,
    ] {
        let directory = TestDir::new();
        fs::create_dir_all(directory.path.join("visible/nested")).unwrap();
        fs::create_dir_all(directory.path.join("restricted/nested")).unwrap();
        fs::write(directory.path.join("visible/nested/file"), b"").unwrap();
        fs::write(directory.path.join("restricted/nested/file"), b"protected").unwrap();
        let root = directory.path.clone();
        WRITE_PUBLICATION_HOOK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                // Staging already pinned the original parent. Replace an ancestor before
                // publication; both the write and its metadata must still use that handle.
                fs::rename(root.join("visible"), root.join("old")).unwrap();
                std::os::unix::fs::symlink("restricted", root.join("visible")).unwrap();
            }));
        });
        let metadata = directory
            .file_system()
            .write_file_with_condition(Path::new("visible/nested/file"), b"new", 100, &condition)
            .unwrap();
        assert_eq!(metadata.size_bytes, 3);
        assert_eq!(
            fs::read(directory.path.join("old/nested/file")).unwrap(),
            b"new"
        );
        assert_eq!(
            fs::read(directory.path.join("restricted/nested/file")).unwrap(),
            b"protected"
        );
        assert_eq!(
            fs::read_dir(directory.path.join("old/nested"))
                .unwrap()
                .count(),
            1
        );
    }
}

#[cfg(unix)]
#[test]
fn missing_or_empty_publication_rejects_a_replaced_leaf_symlink() {
    for exists in [false, true] {
        let directory = TestDir::new();
        fs::write(directory.path.join("protected"), b"").unwrap();
        if exists {
            fs::write(directory.path.join("file"), b"").unwrap();
        }
        let root = directory.path.clone();
        WRITE_PUBLICATION_HOOK.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                if exists {
                    fs::remove_file(root.join("file")).unwrap();
                }
                std::os::unix::fs::symlink("protected", root.join("file")).unwrap();
            }));
        });
        assert!(
            directory
                .file_system()
                .write_file_with_condition(
                    Path::new("file"),
                    b"new",
                    100,
                    &FileWriteCondition::MissingOrEmpty,
                )
                .is_err()
        );
        assert_eq!(fs::read(directory.path.join("protected")).unwrap(), b"");
        assert_eq!(fs::read_dir(&directory.path).unwrap().count(), 2);
    }
}

#[cfg(unix)]
#[test]
fn policy_checked_writes_keep_allowed_directory_and_leaf_symlinks() {
    let directory = TestDir::new();
    fs::create_dir(directory.path.join("target")).unwrap();
    fs::write(directory.path.join("target/file"), b"old").unwrap();
    std::os::unix::fs::symlink("target", directory.path.join("alias")).unwrap();
    std::os::unix::fs::symlink("target/file", directory.path.join("leaf")).unwrap();
    let files = directory.file_system();
    files
        .write_file(Path::new("alias/new"), b"created", 100)
        .unwrap();
    files
        .write_file(Path::new("leaf"), b"updated", 100)
        .unwrap();
    assert_eq!(
        fs::read(directory.path.join("target/new")).unwrap(),
        b"created"
    );
    assert_eq!(
        fs::read(directory.path.join("target/file")).unwrap(),
        b"updated"
    );
    assert!(
        fs::symlink_metadata(directory.path.join("leaf"))
            .unwrap()
            .is_symlink()
    );
}

#[cfg(unix)]
#[test]
fn concurrent_symlink_replacement_cannot_read_a_denied_subtree() {
    #[derive(Clone, Copy, Debug)]
    enum ReadOperation {
        Read,
        Revision,
        Stream,
        Snapshot,
        Validate,
        Copy,
        CopyDirectory,
    }
    for (replaced, target) in [
        ("visible", "denied"),
        ("visible/nested", "../denied/nested"),
        ("visible/nested/file", "../../denied/nested/file"),
    ] {
        for operation in [
            ReadOperation::Read,
            ReadOperation::Revision,
            ReadOperation::Stream,
            ReadOperation::Snapshot,
            ReadOperation::Validate,
            ReadOperation::Copy,
            ReadOperation::CopyDirectory,
        ] {
            let directory = TestDir::new();
            fs::create_dir_all(directory.path.join("visible/nested")).unwrap();
            fs::create_dir_all(directory.path.join("denied/nested")).unwrap();
            fs::write(directory.path.join("visible/nested/file"), b"public").unwrap();
            fs::write(directory.path.join("denied/nested/file"), b"secret").unwrap();
            let grant = Grant::for_environment(
                Dir::open_local(&directory.path).unwrap(),
                ash_file_access::GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
            )
            .with_path_policy(
                ash_file_access::PathAccessPolicy::new(
                    ash_file_access::PathAccess::ReadWrite,
                    vec![ash_file_access::PathAccessRule {
                        pattern: "denied".into(),
                        access: ash_file_access::PathAccess::Denied,
                    }],
                )
                .unwrap(),
            );
            let files = LocalFileSystem::new(grant);
            let path = Path::new("visible/nested/file");
            let snapshot = files.read_file_snapshot(path, 100).unwrap();
            assert!(
                files
                    .read_file(Path::new("denied/nested/file"), 100)
                    .is_err()
            );
            let (resolved_tx, resolved_rx) = std::sync::mpsc::sync_channel(0);
            let (replaced_tx, replaced_rx) = std::sync::mpsc::sync_channel(0);
            READ_RESOLUTION_HOOK.with(|hook| {
                *hook.borrow_mut() = Some(Box::new(move || {
                    resolved_tx.send(()).unwrap();
                    replaced_rx
                        .recv_timeout(std::time::Duration::from_secs(10))
                        .unwrap();
                }));
            });
            let result = std::thread::scope(|scope| {
                let root = &directory.path;
                scope.spawn(move || {
                    resolved_rx
                        .recv_timeout(std::time::Duration::from_secs(10))
                        .unwrap();
                    fs::rename(root.join(replaced), root.join("old")).unwrap();
                    std::os::unix::fs::symlink(target, root.join(replaced)).unwrap();
                    replaced_tx.send(()).unwrap();
                });
                // Exercise the public read paths, with the writer released only after policy
                // resolution. The replacement finishes before the reader opens the file.
                match operation {
                    ReadOperation::Read => files.read_file(path, 100).map(|_| ()),
                    ReadOperation::Revision => files.read_file_with_revision(path, 100).map(|_| ()),
                    ReadOperation::Stream => files
                        .copy_file_with_revision(path, 100, &mut std::io::sink())
                        .map(|_| ()),
                    ReadOperation::Snapshot => files.read_file_snapshot(path, 100).map(|_| ()),
                    ReadOperation::Validate => files.validate_file_snapshot(path, &snapshot),
                    ReadOperation::Copy => {
                        let destination = TestDir::new();
                        files.copy_to(path, &destination.file_system(), Path::new("copy"))
                    }
                    ReadOperation::CopyDirectory => {
                        let destination = TestDir::new();
                        let result = files.copy_to(
                            Path::new("visible"),
                            &destination.file_system(),
                            Path::new("copy"),
                        );
                        assert!(!destination.path.join("copy").exists());
                        result
                    }
                }
            });
            assert!(
                result.is_err(),
                "{operation:?} followed replaced {replaced}"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn policy_checked_reads_keep_allowed_directory_and_leaf_symlinks() {
    let directory = TestDir::new();
    fs::create_dir(directory.path.join("visible")).unwrap();
    fs::write(directory.path.join("visible/file"), b"public").unwrap();
    std::os::unix::fs::symlink("visible", directory.path.join("directory-alias")).unwrap();
    std::os::unix::fs::symlink("visible/file", directory.path.join("file-alias")).unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::ReadFiles]),
    )
    .with_path_policy(
        ash_file_access::PathAccessPolicy::new(
            ash_file_access::PathAccess::ReadOnly,
            vec![ash_file_access::PathAccessRule {
                pattern: "denied-alias".into(),
                access: ash_file_access::PathAccess::Denied,
            }],
        )
        .unwrap(),
    );
    let files = LocalFileSystem::new(grant);
    for path in ["directory-alias/file", "file-alias"] {
        let path = Path::new(path);
        assert_eq!(files.read_file(path, 100).unwrap(), b"public");
        assert_eq!(
            files.read_file_with_revision(path, 100).unwrap().bytes,
            b"public"
        );
        let snapshot = files.read_file_snapshot(path, 100).unwrap();
        assert_eq!(snapshot.content().bytes, b"public");
        files.validate_file_snapshot(path, &snapshot).unwrap();
    }
    std::os::unix::fs::symlink("visible/file", directory.path.join("denied-alias")).unwrap();
    assert!(files.read_file(Path::new("denied-alias"), 100).is_err());
}

#[test]
fn read_snapshot_link_information_belongs_to_the_opened_file() {
    let directory = TestDir::new();
    let path = directory.path.join("file");
    fs::write(&path, b"original").unwrap();
    let files = directory.file_system();
    assert!(
        !files
            .read_file_snapshot(Path::new("file"), 100)
            .unwrap()
            .has_multiple_links()
    );
    fs::hard_link(&path, directory.path.join("alias")).unwrap();
    let snapshot = files.read_file_snapshot(Path::new("file"), 100).unwrap();
    fs::remove_file(&path).unwrap();
    fs::write(&path, b"replacement").unwrap();
    // The requested name now has one link; policy consumers must inspect the snapshot's object.
    assert!(snapshot.has_multiple_links());
    assert_eq!(snapshot.content().bytes, b"original");
    assert!(
        !files
            .read_file_snapshot(Path::new("file"), 100)
            .unwrap()
            .has_multiple_links()
    );
}

#[test]
fn read_snapshots_keep_read_authorization_and_reject_replacement_or_size_changes() {
    let directory = TestDir::new();
    fs::write(directory.path.join("file"), "original").unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::ReadFiles]),
    );
    let files = LocalFileSystem::new(grant.clone());
    let snapshot = files.read_file_snapshot(Path::new("file"), 100).unwrap();
    assert_eq!(snapshot.content().bytes, b"original");
    assert!(
        files
            .validate_file_snapshot(Path::new("file"), &snapshot)
            .is_ok()
    );
    fs::write(directory.path.join("file"), "changed length").unwrap();
    assert!(matches!(
        files.validate_file_snapshot(Path::new("file"), &snapshot),
        Err(FileSystemError::RevisionConflict(_))
    ));
    fs::write(directory.path.join("replacement"), "original").unwrap();
    fs::remove_file(directory.path.join("file")).unwrap();
    fs::rename(
        directory.path.join("replacement"),
        directory.path.join("file"),
    )
    .unwrap();
    assert!(matches!(
        files.validate_file_snapshot(Path::new("file"), &snapshot),
        Err(FileSystemError::RevisionConflict(_))
    ));
    assert!(files.read_file_snapshot(Path::new("../file"), 100).is_err());
    grant.revoke();
    assert!(matches!(
        files.validate_file_snapshot(Path::new("file"), &snapshot),
        Err(FileSystemError::PermissionDenied(_))
    ));
    assert!(matches!(
        files.read_file_snapshot(Path::new("file"), 100),
        Err(FileSystemError::PermissionDenied(_))
    ));
}

#[test]
fn path_casing_queries_existing_ancestors_without_creating_missing_paths() {
    let directory = TestDir::new();
    fs::create_dir_all(directory.path.join("Parent/Child")).unwrap();
    fs::write(directory.path.join("Parent/Child/File"), "content").unwrap();
    let files = directory.file_system();
    let scopes = files
        .read_path_case_sensitivity(Path::new("Parent/Child/Missing/new.txt"))
        .unwrap();
    assert_eq!(
        scopes
            .iter()
            .map(|scope| scope.path.as_path())
            .collect::<Vec<_>>(),
        vec![
            Path::new("."),
            Path::new("Parent"),
            Path::new("Parent/Child")
        ]
    );
    assert!(!directory.path.join("Parent/Child/Missing").exists());
    let file_scopes = files
        .read_path_case_sensitivity(Path::new("Parent/Child/File"))
        .unwrap();
    assert_eq!(file_scopes, scopes);
    match scopes[2].sensitivity {
        crate::PathCaseSensitivity::Sensitive => {
            assert!(!directory.path.join("Parent/Child/FILE").exists())
        }
        crate::PathCaseSensitivity::Insensitive => {
            assert!(directory.path.join("Parent/Child/FILE").exists())
        }
        crate::PathCaseSensitivity::Unknown => {}
    }
    assert_eq!(
        files.read_path_case_sensitivity(Path::new(".")).unwrap(),
        scopes[..1]
    );
    assert!(matches!(
        files.read_path_case_sensitivity(Path::new("../outside")),
        Err(FileSystemError::InvalidPath(_))
    ));
}

#[test]
fn path_casing_requires_browse_authorization_and_obeys_revocation() {
    let directory = TestDir::new();
    let grant = Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::BrowseFiles, Permission::ReadFiles]),
    );
    let files =
        LocalFileSystem::from_authorization(grant.authorize(Permission::ReadFiles).unwrap());
    assert!(matches!(
        files.read_path_case_sensitivity(Path::new(".")),
        Err(FileSystemError::PermissionDenied(_))
    ));
    let files =
        LocalFileSystem::from_authorization(grant.authorize(Permission::BrowseFiles).unwrap());
    assert!(files.read_path_case_sensitivity(Path::new(".")).is_ok());
    grant.revoke();
    assert!(matches!(
        files.read_path_case_sensitivity(Path::new(".")),
        Err(FileSystemError::PermissionDenied(_))
    ));
}

#[cfg(unix)]
#[test]
fn path_casing_rejects_symlinks_outside_the_granted_directory() {
    let directory = TestDir::new();
    let outside = TestDir::new();
    std::os::unix::fs::symlink(&outside.path, directory.path.join("escape")).unwrap();
    assert!(
        directory
            .file_system()
            .read_path_case_sensitivity(Path::new("escape/missing.txt"))
            .is_err()
    );
}

#[test]
fn copies_binary_files_and_directories_between_granted_roots() {
    let source = TestDir::new();
    let target = TestDir::new();
    fs::create_dir(source.path.join("folder")).unwrap();
    let bytes = [0, 255, 1, 128];
    fs::write(source.path.join("folder/data.bin"), bytes).unwrap();
    let source_files = source.file_system();
    let target_files = target.file_system();

    source_files
        .copy_to(Path::new("folder"), &target_files, Path::new("copied"))
        .unwrap();
    assert_eq!(
        fs::read(target.path.join("copied/data.bin")).unwrap(),
        bytes
    );
    assert!(matches!(
        source_files.copy_to(Path::new("folder"), &target_files, Path::new("copied")),
        Err(FileSystemError::AlreadyExists(_))
    ));
    assert!(matches!(
        source_files.copy_to(
            Path::new("folder"),
            &source_files,
            Path::new("folder/child")
        ),
        Err(FileSystemError::InvalidPath(_))
    ));
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn system_clipboard_transfer_copies_directories_and_moves_cut_files() {
    let source = TestDir::new();
    let target = TestDir::new();
    fs::create_dir(source.path.join("folder")).unwrap();
    fs::write(source.path.join("folder/data.bin"), [0, 255, 42]).unwrap();
    fs::write(source.path.join("cut.txt"), "move me").unwrap();
    let files = target.file_system();

    transfer_system_files(
        &files,
        Path::new("."),
        &[source.path.join("folder")],
        SystemFileTransferOperation::Copy,
    )
    .unwrap();
    assert_eq!(
        fs::read(target.path.join("folder/data.bin")).unwrap(),
        [0, 255, 42]
    );
    assert!(source.path.join("folder/data.bin").exists());

    transfer_system_files(
        &files,
        Path::new("."),
        &[source.path.join("cut.txt")],
        SystemFileTransferOperation::Move,
    )
    .unwrap();
    assert_eq!(fs::read(target.path.join("cut.txt")).unwrap(), b"move me");
    assert!(!source.path.join("cut.txt").exists());
}

#[test]
fn compound_copy_authorizations_preserve_action_scope_directory_and_revocation() {
    use ash_file_access::{GrantSource, Permission, Permissions};
    let source = TestDir::new();
    let target = TestDir::new();
    fs::write(source.path.join("source.txt"), "contents").unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&source.path).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
    );
    let read = grant.authorize(Permission::ReadFiles).unwrap();
    let browse = grant.authorize(Permission::BrowseFiles).unwrap();
    let other = Grant::for_environment(
        Dir::open_local(&target.path).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::BrowseFiles]),
    );
    assert!(matches!(
        LocalFileSystem::from_authorizations(
            read.clone(),
            [other.authorize(Permission::BrowseFiles).unwrap()]
        ),
        Err(FileSystemError::PermissionDenied(_))
    ));
    let destination = target.file_system();
    let read_only = LocalFileSystem::from_authorization(read.clone());
    assert!(matches!(
        read_only.copy_to(
            Path::new("source.txt"),
            &destination,
            Path::new("denied.txt")
        ),
        Err(FileSystemError::PermissionDenied(_))
    ));
    let files = LocalFileSystem::from_authorizations(read, [browse]).unwrap();
    files
        .copy_to(
            Path::new("source.txt"),
            &destination,
            Path::new("copied.txt"),
        )
        .unwrap();
    assert_eq!(
        fs::read_to_string(target.path.join("copied.txt")).unwrap(),
        "contents"
    );
    grant.revoke();
    assert!(matches!(
        files.copy_to(
            Path::new("source.txt"),
            &destination,
            Path::new("revoked.txt")
        ),
        Err(FileSystemError::PermissionDenied(_))
    ));
    assert!(!target.path.join("revoked.txt").exists());
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[test]
fn system_clipboard_transfer_rejects_symlinks_and_renames_copy_conflicts() {
    let source = TestDir::new();
    let target = TestDir::new();
    fs::write(source.path.join("item.txt"), "original").unwrap();
    fs::write(target.path.join("item.txt"), "existing").unwrap();
    let files = target.file_system();
    transfer_system_files(
        &files,
        Path::new("."),
        &[source.path.join("item.txt")],
        SystemFileTransferOperation::Copy,
    )
    .unwrap();
    assert_eq!(
        fs::read(target.path.join("item copy.txt")).unwrap(),
        b"original"
    );
    assert_eq!(fs::read(target.path.join("item.txt")).unwrap(), b"existing");

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source.path.join("item.txt"), source.path.join("link")).unwrap();
        assert!(matches!(
            transfer_system_files(
                &files,
                Path::new("."),
                &[source.path.join("link")],
                SystemFileTransferOperation::Move,
            ),
            Err(FileSystemError::InvalidPath(_))
        ));
        assert!(source.path.join("item.txt").exists());
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn system_clipboard_transfer_preserves_private_and_read_only_directory_permissions() {
    use std::os::unix::fs::PermissionsExt;

    for (operation, mode) in [
        (SystemFileTransferOperation::Copy, 0o700),
        (SystemFileTransferOperation::Copy, 0o500),
        (SystemFileTransferOperation::Move, 0o700),
    ] {
        let source = TestDir::new();
        let target = TestDir::new();
        let directory = source.path.join("private");
        fs::create_dir_all(directory.join("nested")).unwrap();
        fs::write(directory.join("nested/data"), "private data").unwrap();
        fs::set_permissions(directory.join("nested"), fs::Permissions::from_mode(0o750)).unwrap();
        fs::set_permissions(&directory, fs::Permissions::from_mode(mode)).unwrap();
        transfer_system_files(
            &target.file_system(),
            Path::new("."),
            &[directory.clone()],
            operation,
        )
        .unwrap();

        let copied = target.path.join("private");
        assert_eq!(
            fs::metadata(&copied).unwrap().permissions().mode() & 0o777,
            mode
        );
        assert_eq!(
            fs::metadata(copied.join("nested"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o750
        );
        assert_eq!(
            fs::read(copied.join("nested/data")).unwrap(),
            b"private data"
        );
        assert_eq!(
            directory.exists(),
            operation == SystemFileTransferOperation::Copy
        );
        if directory.exists() {
            fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).unwrap();
        }
        fs::set_permissions(&copied, fs::Permissions::from_mode(0o700)).unwrap();
    }
}

#[test]
fn lists_metadata_and_bounded_file_content_inside_dir() {
    let dir = TestDir::new();
    fs::create_dir(dir.path.join("src")).unwrap();
    fs::write(dir.path.join("src/lib.rs"), "hello").unwrap();
    let file_system = dir.file_system();

    assert_eq!(
        file_system.read_directory(Path::new("src")).unwrap(),
        vec![DirectoryEntry {
            name: "lib.rs".into(),
            file_type: FileType::File,
        }],
    );
    assert_eq!(
        file_system.read_file(Path::new("src/lib.rs"), 5).unwrap(),
        b"hello",
    );
    let metadata = file_system.get_metadata(Path::new("src/lib.rs")).unwrap();
    assert_eq!(metadata.file_type, FileType::File);
    assert_eq!(metadata.size_bytes, 5);
}

#[test]
fn rejects_parent_traversal_and_read_overflow() {
    let dir = TestDir::new();
    fs::write(dir.path.join("large.txt"), "123456").unwrap();
    let file_system = dir.file_system();

    assert!(matches!(
        file_system.get_metadata(Path::new("../outside")),
        Err(FileSystemError::InvalidPath(_)),
    ));
    assert_eq!(
        file_system.read_file(Path::new("large.txt"), 5),
        Err(FileSystemError::ReadLimitExceeded { maximum_bytes: 5 }),
    );
}

#[test]
fn streamed_snapshot_uses_the_exact_revision_and_read_limit() {
    let dir = TestDir::new();
    let bytes = vec![123; 48 * 1024];
    let path = Path::new("snapshot");
    fs::write(dir.path.join(path), &bytes).unwrap();
    let files = dir.file_system();
    let mut snapshot = Vec::new();
    let (size, revision) = files
        .copy_file_with_revision(path, bytes.len(), &mut snapshot)
        .unwrap();
    assert_eq!(size, bytes.len());
    assert_eq!(snapshot, bytes);
    assert_eq!(revision, crate::file_revision(&bytes));
    assert_eq!(
        files.copy_file_with_revision(path, size - 1, &mut std::io::sink()),
        Err(FileSystemError::ReadLimitExceeded {
            maximum_bytes: size - 1
        })
    );
}

#[test]
fn atomically_replaces_and_creates_bounded_files() {
    let dir = TestDir::new();
    fs::create_dir(dir.path.join("src")).unwrap();
    fs::write(dir.path.join("src/lib.rs"), "old").unwrap();
    let file_system = dir.file_system();

    let replaced = file_system
        .write_file(Path::new("src/lib.rs"), b"updated", 7)
        .unwrap();
    let created = file_system
        .write_file(Path::new("src/new.rs"), b"new", 7)
        .unwrap();

    assert_eq!(fs::read(dir.path.join("src/lib.rs")).unwrap(), b"updated");
    assert_eq!(fs::read(dir.path.join("src/new.rs")).unwrap(), b"new");
    assert_eq!(replaced.size_bytes, 7);
    assert_eq!(created.size_bytes, 3);
}

#[test]
fn conditionally_writes_only_the_revision_that_was_read() {
    let dir = TestDir::new();
    fs::write(dir.path.join("document.txt"), "first").unwrap();
    let file_system = dir.file_system();
    let read = file_system
        .read_file_with_revision(Path::new("document.txt"), 1024)
        .unwrap();

    file_system
        .write_file_with_condition(
            Path::new("document.txt"),
            b"second",
            1024,
            &FileWriteCondition::ExpectedRevision(read.revision.clone()),
        )
        .unwrap();
    assert_eq!(
        file_system.write_file_with_condition(
            Path::new("document.txt"),
            b"stale",
            1024,
            &FileWriteCondition::ExpectedRevision(read.revision),
        ),
        Err(FileSystemError::RevisionConflict(PathBuf::from(
            "document.txt"
        ))),
    );
    assert_eq!(
        fs::read_to_string(dir.path.join("document.txt")).unwrap(),
        "second"
    );
}

#[test]
fn missing_or_empty_write_accepts_only_missing_or_empty_targets() {
    let dir = TestDir::new();
    fs::write(dir.path.join("empty.md"), "").unwrap();
    fs::write(dir.path.join("occupied.md"), "editor content").unwrap();
    let file_system = dir.file_system();

    for name in ["missing.md", "empty.md"] {
        file_system
            .write_file_with_condition(
                Path::new(name),
                b"imported content",
                100,
                &FileWriteCondition::MissingOrEmpty,
            )
            .unwrap();
        assert_eq!(fs::read(dir.path.join(name)).unwrap(), b"imported content");
    }
    assert_eq!(
        file_system.write_file_with_condition(
            Path::new("occupied.md"),
            b"imported content",
            100,
            &FileWriteCondition::MissingOrEmpty,
        ),
        Err(FileSystemError::RevisionConflict(PathBuf::from(
            "occupied.md"
        ))),
    );
    assert_eq!(
        fs::read(dir.path.join("occupied.md")).unwrap(),
        b"editor content"
    );
}

#[test]
fn byte_write_modes_preserve_existing_files_and_require_existing_replace_targets() {
    for mode in [
        FileWriteMode::Create,
        FileWriteMode::Replace,
        FileWriteMode::CreateOrReplace,
    ] {
        for initial in [None, Some(&b""[..]), Some(&b"saved"[..])] {
            let dir = TestDir::new();
            let path = Path::new("bytes.bin");
            if let Some(content) = initial {
                fs::write(dir.path.join(path), content).unwrap();
            }
            let file_system = dir.file_system();
            let bytes = [0, 255, 128];
            let written = file_system.write_file_with_condition(
                path,
                &bytes,
                1024,
                &FileWriteCondition::Options {
                    mode,
                    expected_revision: None,
                },
            );
            match (mode, initial) {
                (FileWriteMode::Create, Some(content)) => {
                    assert_eq!(
                        written,
                        Err(FileSystemError::AlreadyExists(path.to_path_buf()))
                    );
                    assert_eq!(fs::read(dir.path.join(path)).unwrap(), content);
                }
                (FileWriteMode::Replace, None) => {
                    assert_eq!(written, Err(FileSystemError::NotFound(path.to_path_buf())));
                    assert!(!dir.path.join(path).exists());
                }
                (FileWriteMode::Create, None)
                | (FileWriteMode::Replace, Some(_))
                | (FileWriteMode::CreateOrReplace, None | Some(_)) => {
                    assert_eq!(written.unwrap().size_bytes, bytes.len() as u64);
                    assert_eq!(fs::read(dir.path.join(path)).unwrap(), bytes);
                }
            }
        }
    }
}

#[test]
fn conditional_byte_writes_share_the_directory_publication_lock() {
    let dir = TestDir::new();
    let path = Path::new("bytes.bin");
    fs::write(dir.path.join(path), [0, 255]).unwrap();
    let file_system = dir.file_system();
    let revision = file_system
        .read_file_with_revision(path, 1024)
        .unwrap()
        .revision;
    let results = std::thread::scope(|scope| {
        let handles = [42, 43].map(|byte| {
            let revision = revision.clone();
            let files = &file_system;
            scope.spawn(move || {
                files.write_file_with_condition(
                    path,
                    &[0, 255, byte],
                    1024,
                    &FileWriteCondition::Options {
                        mode: FileWriteMode::Replace,
                        expected_revision: Some(revision),
                    },
                )
            })
        });
        handles.map(|handle| handle.join().unwrap())
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(FileSystemError::RevisionConflict(_))))
            .count(),
        1
    );
    assert!(matches!(
        fs::read(dir.path.join(path)).unwrap().as_slice(),
        [0, 255, 42 | 43]
    ));
}

#[test]
fn missing_or_empty_publication_keeps_files_saved_after_preparation() {
    for initially_empty in [false, true] {
        let dir = TestDir::new();
        let target = dir.path.join("ASH.md");
        if initially_empty {
            fs::write(&target, "").unwrap();
        }
        let file_system = dir.file_system();
        let prepared = PreparedWrite::new(
            file_system.files.handle(),
            Path::new("ASH.md"),
            b"imported content",
            None,
        )
        .unwrap();

        fs::write(&target, "saved by editor").unwrap();
        assert_eq!(
            prepared
                .publish(WritePublication::MissingOrEmpty)
                .unwrap_err()
                .kind(),
            std::io::ErrorKind::AlreadyExists,
        );
        assert_eq!(fs::read(&target).unwrap(), b"saved by editor");
        assert_eq!(fs::read_dir(&dir.path).unwrap().count(), 1);
    }
}

#[cfg(unix)]
#[test]
fn missing_or_empty_write_rejects_an_empty_file_linked_outside_the_dir() {
    let dir = TestDir::new();
    let outside = tempfile::tempdir().unwrap();
    let external = outside.path().join("shared.md");
    fs::write(&external, "").unwrap();
    fs::hard_link(&external, dir.path.join("ASH.md")).unwrap();

    assert_eq!(
        dir.file_system().write_file_with_condition(
            Path::new("ASH.md"),
            b"imported content",
            100,
            &FileWriteCondition::MissingOrEmpty,
        ),
        Err(FileSystemError::RevisionConflict(PathBuf::from("ASH.md"))),
    );
    assert_eq!(fs::read(external).unwrap(), b"");
}

#[test]
fn create_publication_does_not_replace_a_file_created_after_preparation() {
    let dir = TestDir::new();
    let file_system = dir.file_system();
    let prepared =
        PreparedWrite::new(file_system.files.handle(), Path::new("new.md"), b"", None).unwrap();
    fs::write(dir.path.join("new.md"), "editor content").unwrap();

    assert_eq!(
        prepared
            .publish(WritePublication::Create)
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::AlreadyExists,
    );
    assert_eq!(
        fs::read(dir.path.join("new.md")).unwrap(),
        b"editor content"
    );
}

#[test]
fn rejects_unsafe_or_oversized_write_targets() {
    let dir = TestDir::new();
    fs::create_dir(dir.path.join("src")).unwrap();
    let file_system = dir.file_system();

    assert!(matches!(
        file_system.write_file(Path::new("../outside"), b"content", 7),
        Err(FileSystemError::InvalidPath(_)),
    ));
    assert_eq!(
        file_system.write_file(Path::new("src/large.txt"), b"123456", 5),
        Err(FileSystemError::WriteLimitExceeded { maximum_bytes: 5 }),
    );
    assert!(matches!(
        file_system.write_file(Path::new("missing/file.txt"), b"content", 7),
        Err(FileSystemError::Io(_)),
    ));
    assert!(matches!(
        file_system.write_file(Path::new("src"), b"content", 7),
        Err(FileSystemError::NotFile(_)),
    ));
}

#[test]
fn creates_renames_overwrites_and_deletes_dir_files() {
    let dir = TestDir::new();
    fs::write(dir.path.join("source.txt"), "source").unwrap();
    fs::write(dir.path.join("target.txt"), "target").unwrap();
    let file_system = dir.file_system();

    file_system
        .create_file(Path::new("created.txt"), ExistingTargetBehavior::Error)
        .unwrap();
    file_system
        .rename(
            Path::new("source.txt"),
            Path::new("target.txt"),
            ExistingTargetBehavior::Overwrite,
        )
        .unwrap();
    file_system
        .delete(
            Path::new("created.txt"),
            MissingTargetBehavior::Error,
            FileDeleteMode::FileOrEmptyDirectory,
        )
        .unwrap();
    file_system
        .delete(
            Path::new("created.txt"),
            MissingTargetBehavior::Ignore,
            FileDeleteMode::FileOrEmptyDirectory,
        )
        .unwrap();
    assert!(matches!(
        file_system.delete(
            Path::new("."),
            MissingTargetBehavior::Error,
            FileDeleteMode::Recursive
        ),
        Err(FileSystemError::InvalidPath(_))
    ));

    assert_eq!(
        fs::read_to_string(dir.path.join("target.txt")).unwrap(),
        "source"
    );
    assert!(!dir.path.join("source.txt").exists());
    assert!(!dir.path.join("created.txt").exists());
}

#[cfg(unix)]
#[test]
fn renaming_and_deleting_symlinks_preserves_the_referents() {
    use std::os::unix::fs::symlink;

    let dir = TestDir::new();
    fs::create_dir(dir.path.join("nested")).unwrap();
    fs::write(dir.path.join("nested/child"), b"directory content").unwrap();
    fs::write(dir.path.join("file"), b"file content").unwrap();
    let files = dir.file_system();

    for referent in ["file", "nested", "missing"] {
        for mode in [
            FileDeleteMode::FileOrEmptyDirectory,
            FileDeleteMode::Recursive,
        ] {
            symlink(referent, dir.path.join("link")).unwrap();
            files
                .rename(
                    Path::new("link"),
                    Path::new("moved"),
                    ExistingTargetBehavior::Error,
                )
                .unwrap();
            assert!(!dir.path.join("link").is_symlink());
            assert_eq!(
                fs::read_link(dir.path.join("moved")).unwrap(),
                Path::new(referent)
            );
            files
                .delete(Path::new("moved"), MissingTargetBehavior::Error, mode)
                .unwrap();
            assert!(!dir.path.join("moved").is_symlink());
            assert_eq!(fs::read(dir.path.join("file")).unwrap(), b"file content");
            assert_eq!(
                fs::read(dir.path.join("nested/child")).unwrap(),
                b"directory content"
            );
        }
    }
}

#[cfg(unix)]
#[test]
fn rename_conflicts_and_overwrites_treat_symlinks_as_existing_entries() {
    use std::os::unix::fs::symlink;

    let dir = TestDir::new();
    fs::create_dir(dir.path.join("nested")).unwrap();
    fs::write(dir.path.join("nested/child"), b"directory content").unwrap();
    let files = dir.file_system();

    for referent in ["nested", "missing"] {
        fs::write(dir.path.join("source"), b"replacement").unwrap();
        symlink(referent, dir.path.join("target")).unwrap();
        let source = Path::new("source");
        let target = Path::new("target");
        assert_eq!(
            files.rename(source, target, ExistingTargetBehavior::Error),
            Err(FileSystemError::AlreadyExists(target.into()))
        );
        files
            .rename(source, target, ExistingTargetBehavior::Ignore)
            .unwrap();
        assert_eq!(
            fs::read_link(dir.path.join(target)).unwrap(),
            Path::new(referent)
        );
        assert_eq!(fs::read(dir.path.join(source)).unwrap(), b"replacement");
        files
            .rename(source, target, ExistingTargetBehavior::Overwrite)
            .unwrap();
        assert_eq!(fs::read(dir.path.join(target)).unwrap(), b"replacement");
        assert!(!dir.path.join(target).is_symlink());
        assert!(!dir.path.join(source).exists());
        assert_eq!(
            fs::read(dir.path.join("nested/child")).unwrap(),
            b"directory content"
        );
        fs::remove_file(dir.path.join(target)).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn entry_mutations_check_canonical_parents_without_following_leaf_links() {
    use ash_file_access::PathAccess;
    use ash_file_access::PathAccessPolicy;
    use ash_file_access::PathAccessRule;
    use std::os::unix::fs::symlink;

    let dir = TestDir::new();
    let outside = TestDir::new();
    for name in ["visible", "restricted"] {
        fs::create_dir(dir.path.join(name)).unwrap();
    }
    fs::write(dir.path.join("restricted/keep"), b"restricted").unwrap();
    fs::write(outside.path.join("keep"), b"outside").unwrap();
    symlink("visible", dir.path.join("allowed-parent")).unwrap();
    symlink("restricted", dir.path.join("denied-parent")).unwrap();
    symlink(&outside.path, dir.path.join("outside-parent")).unwrap();
    symlink(outside.path.join("keep"), dir.path.join("visible/link")).unwrap();
    let policy = PathAccessPolicy::new(
        PathAccess::ReadWrite,
        vec![PathAccessRule {
            pattern: "restricted".into(),
            access: PathAccess::Denied,
        }],
    )
    .unwrap();
    let files = LocalFileSystem::new(
        Grant::for_environment(
            Dir::open_local(&dir.path).unwrap(),
            ash_file_access::GrantSource::ExplicitUser,
            ash_file_access::Permissions::new([Permission::WriteFiles]),
        )
        .with_path_policy(policy),
    );
    let link = Path::new("allowed-parent/link");
    for parent in ["denied-parent", "outside-parent"] {
        let protected = Path::new(parent).join("keep");
        assert!(
            files
                .rename(link, &protected, ExistingTargetBehavior::Overwrite)
                .is_err()
        );
        assert!(
            files
                .rename(&protected, link, ExistingTargetBehavior::Overwrite)
                .is_err()
        );
        assert!(
            files
                .delete(
                    &protected,
                    MissingTargetBehavior::Ignore,
                    FileDeleteMode::Recursive
                )
                .is_err()
        );
    }
    let moved = Path::new("moved");
    files
        .rename(link, moved, ExistingTargetBehavior::Error)
        .unwrap();
    assert_eq!(
        fs::read_link(dir.path.join(moved)).unwrap(),
        outside.path.join("keep")
    );
    files
        .delete(
            moved,
            MissingTargetBehavior::Error,
            FileDeleteMode::Recursive,
        )
        .unwrap();
    assert!(fs::symlink_metadata(dir.path.join(moved)).is_err());
    assert_eq!(
        fs::read(dir.path.join("restricted/keep")).unwrap(),
        b"restricted"
    );
    assert_eq!(fs::read(outside.path.join("keep")).unwrap(), b"outside");
}

#[cfg(unix)]
#[test]
fn replacing_a_checked_parent_with_a_symlink_cannot_redirect_mutations() {
    use std::os::unix::fs::symlink;

    #[derive(Debug)]
    enum Operation {
        Delete,
        RenameSource,
        RenameTarget,
    }

    for operation in [
        Operation::Delete,
        Operation::RenameSource,
        Operation::RenameTarget,
    ] {
        let dir = TestDir::new();
        fs::create_dir(dir.path.join("visible")).unwrap();
        fs::create_dir(dir.path.join("other")).unwrap();
        fs::write(dir.path.join("visible/file"), b"visible").unwrap();
        fs::write(dir.path.join("other/file"), b"other").unwrap();
        fs::write(dir.path.join("source"), b"source").unwrap();
        let files = dir.file_system();
        let replace_parent = {
            let root = dir.path.clone();
            move || {
                fs::rename(root.join("visible"), root.join("original")).unwrap();
                symlink("other", root.join("visible")).unwrap();
            }
        };
        let entry = Path::new("visible/file");
        let result = match operation {
            Operation::Delete => {
                on_write_resolution(replace_parent);
                files.delete(
                    entry,
                    MissingTargetBehavior::Error,
                    FileDeleteMode::Recursive,
                )
            }
            Operation::RenameSource => {
                on_write_resolution(replace_parent);
                files.rename(
                    entry,
                    Path::new("destination"),
                    ExistingTargetBehavior::Error,
                )
            }
            Operation::RenameTarget => {
                on_write_resolution(|| on_write_resolution(replace_parent));
                files.rename(
                    Path::new("source"),
                    entry,
                    ExistingTargetBehavior::Overwrite,
                )
            }
        };
        assert!(
            result.is_err(),
            "{operation:?} followed a substituted parent"
        );
        assert_eq!(fs::read(dir.path.join("other/file")).unwrap(), b"other");
        assert_eq!(
            fs::read(dir.path.join("original/file")).unwrap(),
            b"visible"
        );
        assert_eq!(fs::read(dir.path.join("source")).unwrap(), b"source");
    }
}

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn case_aliases_cannot_bypass_entry_mutation_policy() {
    use ash_file_access::PathAccess;
    use ash_file_access::PathAccessPolicy;
    use ash_file_access::PathAccessRule;

    let dir = TestDir::new();
    fs::write(dir.path.join("Restricted"), b"keep").unwrap();
    let alias = Path::new("restricted");
    if !dir.path.join(alias).exists() {
        return; // The test directory is case-sensitive.
    }
    fs::write(dir.path.join("source"), b"source").unwrap();
    let policy = PathAccessPolicy::new(
        PathAccess::ReadWrite,
        vec![PathAccessRule {
            pattern: "Restricted".into(),
            access: PathAccess::Denied,
        }],
    )
    .unwrap();
    let files = LocalFileSystem::new(
        Grant::for_environment(
            Dir::open_local(&dir.path).unwrap(),
            ash_file_access::GrantSource::ExplicitUser,
            ash_file_access::Permissions::new([Permission::WriteFiles]),
        )
        .with_path_policy(policy),
    );
    assert!(matches!(
        files.delete(
            alias,
            MissingTargetBehavior::Error,
            FileDeleteMode::Recursive
        ),
        Err(FileSystemError::PermissionDenied(_))
    ));
    assert!(matches!(
        files.rename(
            Path::new("source"),
            alias,
            ExistingTargetBehavior::Overwrite
        ),
        Err(FileSystemError::PermissionDenied(_))
    ));
    assert_eq!(fs::read(dir.path.join("Restricted")).unwrap(), b"keep");
}

#[cfg(windows)]
#[test]
fn renaming_and_recursively_deleting_a_junction_preserves_the_directory() {
    let dir = TestDir::new();
    let target = dir.path.join("target");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("child"), b"keep").unwrap();
    let output = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'; New-Item -ItemType Junction -Path $env:ASH_TEST_LINK -Target $env:ASH_TEST_TARGET | Out-Null"])
        .env("ASH_TEST_LINK", dir.path.join("link"))
        .env("ASH_TEST_TARGET", &target)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let files = dir.file_system();
    files
        .rename(
            Path::new("link"),
            Path::new("moved"),
            ExistingTargetBehavior::Error,
        )
        .unwrap();
    assert!(!dir.path.join("link").exists());
    assert_eq!(fs::read(dir.path.join("moved/child")).unwrap(), b"keep");
    assert_eq!(fs::read(target.join("child")).unwrap(), b"keep");
    files
        .delete(
            Path::new("moved"),
            MissingTargetBehavior::Error,
            FileDeleteMode::Recursive,
        )
        .unwrap();
    assert!(fs::symlink_metadata(dir.path.join("moved")).is_err());
    assert_eq!(fs::read(target.join("child")).unwrap(), b"keep");
}

#[test]
fn file_creation_builds_missing_parents_without_overwriting_an_existing_target() {
    let dir = TestDir::new();
    let file_system = dir.file_system();
    let path = Path::new("missing/nested/created.txt");
    file_system
        .create_file(path, ExistingTargetBehavior::Error)
        .unwrap();
    assert_eq!(fs::read(dir.path.join(path)).unwrap(), b"");
    fs::write(dir.path.join(path), b"user content").unwrap();
    assert!(matches!(
        file_system.create_file(path, ExistingTargetBehavior::Error),
        Err(FileSystemError::AlreadyExists(_))
    ));
    assert_eq!(fs::read(dir.path.join(path)).unwrap(), b"user content");
    assert!(matches!(
        file_system.create_file(
            Path::new("../outside/new.txt"),
            ExistingTargetBehavior::Error
        ),
        Err(FileSystemError::InvalidPath(_))
    ));
}

#[cfg(unix)]
#[test]
fn preserves_existing_file_permissions_during_replacement() {
    use std::os::unix::fs::PermissionsExt;

    let dir = TestDir::new();
    let path = dir.path.join("script.sh");
    fs::write(&path, "old").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    let file_system = dir.file_system();

    file_system
        .write_file(Path::new("script.sh"), b"new", 3)
        .unwrap();

    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o755
    );
}

pub(crate) struct TestDir {
    pub(crate) path: PathBuf,
}

impl TestDir {
    pub(crate) fn new() -> Self {
        let sequence = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ash-file-system-tests-{}-{sequence}",
            std::process::id(),
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    pub(crate) fn file_system(&self) -> LocalFileSystem {
        LocalFileSystem::new(ash_file_access::Grant::for_environment(
            Dir::open_local(&self.path).unwrap(),
            ash_file_access::GrantSource::ExplicitUser,
            ash_file_access::Permissions::new([
                ash_file_access::Permission::ReadFiles,
                ash_file_access::Permission::WriteFiles,
                ash_file_access::Permission::BrowseFiles,
            ]),
        ))
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn a_read_authorization_cannot_mutate_or_browse() {
    let directory = TestDir::new();
    fs::write(directory.path.join("file"), "old").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
    );
    let files = LocalFileSystem::from_authorization(
        grant
            .authorize(ash_file_access::Permission::ReadFiles)
            .unwrap(),
    );
    assert_eq!(files.read_file(Path::new("file"), 10).unwrap(), b"old");
    assert!(files.write_file(Path::new("file"), b"new", 10).is_err());
    assert!(
        files
            .write_file_with_condition(
                Path::new("file"),
                b"new",
                10,
                &FileWriteCondition::Unconditional
            )
            .is_err()
    );
    assert!(
        files
            .create_file(Path::new("created"), ExistingTargetBehavior::Error)
            .is_err()
    );
    assert!(
        files
            .rename(
                Path::new("file"),
                Path::new("moved"),
                ExistingTargetBehavior::Error
            )
            .is_err()
    );
    assert!(
        files
            .delete(
                Path::new("file"),
                MissingTargetBehavior::Error,
                FileDeleteMode::FileOrEmptyDirectory
            )
            .is_err()
    );
    assert!(files.create_directory(Path::new("created-dir")).is_err());
    assert!(files.read_directory(Path::new("")).is_err());
    assert!(files.get_metadata(Path::new("file")).is_err());
    grant.revoke();
    assert!(files.read_file(Path::new("file"), 10).is_err());
    assert_eq!(fs::read(directory.path.join("file")).unwrap(), b"old");
}

#[cfg(unix)]
#[test]
fn old_filesystem_cannot_access_a_replacement_root() {
    let parent = tempfile::tempdir().unwrap();
    let path = parent.path().join("root");
    fs::create_dir(&path).unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(&path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::ReadFiles,
            ash_file_access::Permission::WriteFiles,
        ]),
    );
    let files = LocalFileSystem::new(grant);
    fs::rename(&path, parent.path().join("old")).unwrap();
    fs::create_dir(&path).unwrap();
    fs::write(path.join("file"), "replacement").unwrap();
    assert!(files.read_file(Path::new("file"), 100).is_err());
    assert!(
        files
            .write_file(Path::new("file"), b"changed", 100)
            .is_err()
    );
    assert_eq!(fs::read(path.join("file")).unwrap(), b"replacement");
}

#[cfg(windows)]
#[test]
fn open_root_cannot_be_replaced_on_windows() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("file"), "original").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(&root).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::ReadFiles,
            ash_file_access::Permission::WriteFiles,
        ]),
    );
    let files = LocalFileSystem::new(grant);

    // Windows keeps the authorized root open and rejects a rename that would rebind its path.
    let error = fs::rename(&root, parent.path().join("old")).unwrap_err();
    assert_eq!(error.raw_os_error(), Some(32));
    assert!(!parent.path().join("old").exists());
    assert_eq!(
        files.read_file(Path::new("file"), 100).unwrap(),
        b"original"
    );
    assert_eq!(fs::read(root.join("file")).unwrap(), b"original");
}

#[cfg(unix)]
#[test]
fn root_replacement_after_admission_keeps_io_on_the_opened_object() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("file"), "original").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(&root).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
    );
    let files = LocalFileSystem::new(grant);
    let bytes = files
        .execute(ash_file_access::Permission::ReadFiles, |scoped| {
            let relative = scoped.resolve_existing(Path::new("file"))?;
            fs::rename(&root, parent.path().join("old")).unwrap();
            fs::create_dir(&root).unwrap();
            fs::write(root.join("file"), "replacement").unwrap();
            scoped.handle().read(relative).map_err(io_error)
        })
        .unwrap();
    assert_eq!(bytes, b"original");
}

#[cfg(windows)]
#[test]
fn root_replacement_attempt_after_admission_keeps_io_on_the_opened_object() {
    let parent = tempfile::tempdir().unwrap();
    let root = parent.path().join("root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("file"), "original").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(&root).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
    );
    let files = LocalFileSystem::new(grant);
    let bytes = files
        .execute(ash_file_access::Permission::ReadFiles, |scoped| {
            let relative = scoped.resolve_existing(Path::new("file"))?;
            let error = fs::rename(&root, parent.path().join("old")).unwrap_err();
            assert_eq!(error.raw_os_error(), Some(32));
            scoped.handle().read(relative).map_err(io_error)
        })
        .unwrap();
    assert_eq!(bytes, b"original");
    assert_eq!(fs::read(root.join("file")).unwrap(), b"original");
    assert!(!parent.path().join("old").exists());
}

#[test]
#[cfg(unix)]
fn parent_symlink_replacement_after_resolution_cannot_escape() {
    let directory = TestDir::new();
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir(directory.path.join("nested")).unwrap();
    fs::write(directory.path.join("nested/file"), "inside").unwrap();
    fs::write(outside.path().join("file"), "outside").unwrap();
    let files = directory.file_system();
    let result = files.execute(ash_file_access::Permission::ReadFiles, |scoped| {
        let relative = scoped.resolve_existing(Path::new("nested/file"))?;
        fs::rename(directory.path.join("nested"), directory.path.join("old")).unwrap();
        std::os::unix::fs::symlink(outside.path(), directory.path.join("nested")).unwrap();
        scoped.handle().read(relative).map_err(io_error)
    });
    assert!(result.is_err());
}

#[test]
fn separate_services_serialize_conditional_writes() {
    let directory = TestDir::new();
    fs::write(directory.path.join("file"), "old").unwrap();
    let first = directory.file_system();
    let second = directory.file_system();
    let revision = first
        .read_file_with_revision(Path::new("file"), 100)
        .unwrap()
        .revision;
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let workers = [first, second]
        .into_iter()
        .enumerate()
        .map(|(index, files)| {
            let barrier = barrier.clone();
            let revision = revision.clone();
            std::thread::spawn(move || {
                barrier.wait();
                files.write_file_with_condition(
                    Path::new("file"),
                    format!("new {index}").as_bytes(),
                    100,
                    &FileWriteCondition::ExpectedRevision(revision),
                )
            })
        })
        .collect::<Vec<_>>();
    let results = workers
        .into_iter()
        .map(|worker| worker.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(FileSystemError::RevisionConflict(_))))
            .count(),
        1
    );
}

#[test]
fn mutation_batches_serialize_with_ordinary_conditional_writes() {
    let directory = TestDir::new();
    fs::write(directory.path.join("file"), "old").unwrap();
    let files = directory.file_system();
    let dir = Dir::open_local(&directory.path).unwrap();
    let revision = file_revision(b"old");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let first_barrier = barrier.clone();
    let first_revision = revision.clone();
    let first = std::thread::spawn(move || {
        first_barrier.wait();
        commit_file_mutations(
            &dir,
            &[FileMutation::Replace {
                path: PathBuf::from("file"),
                content: b"batch".to_vec(),
                expected_revision: first_revision,
            }],
            &ash_file_access::PathAccessPolicy::default(),
        )
        .map_err(|error| error.source)
    });
    let second = std::thread::spawn(move || {
        barrier.wait();
        files
            .write_file_with_condition(
                Path::new("file"),
                b"ordinary",
                100,
                &FileWriteCondition::ExpectedRevision(revision),
            )
            .map(|_| ())
    });
    let results = [first.join().unwrap(), second.join().unwrap()];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|result| matches!(result, Err(FileSystemError::RevisionConflict(_))))
            .count(),
        1
    );
}

#[test]
fn explicit_unlock_saves_readonly_files_and_rejects_stale_revisions_before_chmod() {
    let dir = TestDir::new();
    let path = Path::new("readonly.txt");
    let target = dir.path.join(path);
    fs::write(&target, b"old").unwrap();
    let mut permissions = fs::metadata(&target).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&target, permissions).unwrap();
    let files = dir.file_system();
    assert_eq!(
        files.write_file_with_condition(
            path,
            b"new",
            1024,
            &FileWriteCondition::UnlockAndReplace {
                expected_revision: file_revision(b"stale")
            }
        ),
        Err(FileSystemError::RevisionConflict(path.into()))
    );
    assert!(fs::metadata(&target).unwrap().permissions().readonly());
    files
        .write_file_with_condition(
            path,
            b"new",
            1024,
            &FileWriteCondition::UnlockAndReplace {
                expected_revision: file_revision(b"old"),
            },
        )
        .unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"new");
    assert!(!fs::metadata(&target).unwrap().permissions().readonly());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o022,
            0
        );
    }
}

#[test]
fn explicit_unlock_cannot_change_permissions_through_a_hard_link() {
    let dir = TestDir::new();
    let outside = TestDir::new();
    let target = outside.path.join("outside.txt");
    fs::write(&target, b"old").unwrap();
    fs::hard_link(&target, dir.path.join("linked.txt")).unwrap();
    let permissions = fs::metadata(&target).unwrap().permissions();
    assert!(matches!(
        dir.file_system().write_file_with_condition(
            Path::new("linked.txt"),
            b"new",
            1024,
            &FileWriteCondition::UnlockAndReplace {
                expected_revision: file_revision(b"old")
            }
        ),
        Err(FileSystemError::InvalidPath(_))
    ));
    assert_eq!(fs::metadata(&target).unwrap().permissions(), permissions);
    assert_eq!(fs::read(&target).unwrap(), b"old");
}

#[cfg(windows)]
#[test]
fn acl_denied_write_is_reported_as_os_permission_denied() {
    let dir = TestDir::new();
    let protected = dir.path.join("protected");
    fs::create_dir(&protected).unwrap();
    let target = protected.join("file.txt");
    fs::write(&target, b"old").unwrap();
    let files = dir.file_system();
    let identity = std::process::Command::new("whoami").output().unwrap();
    assert!(identity.status.success());
    let identity = String::from_utf8(identity.stdout).unwrap();
    let identity = identity.trim();
    // Deny data writes explicitly on existing descendants: inherited administrator
    // grants can otherwise leave the file writable after changing its parent ACL.
    let restricted = std::process::Command::new("icacls")
        .arg(&protected)
        .args(["/deny", &format!("{identity}:(OI)(CI)(WD,AD)"), "/T"])
        .output()
        .unwrap();
    let denied = fs::write(&target, b"unexpected");
    let result = files.write_file_with_condition(
        Path::new("protected/file.txt"),
        b"new",
        1024,
        &FileWriteCondition::ExpectedRevision(file_revision(b"old")),
    );
    let restored = std::process::Command::new("icacls")
        .arg(&protected)
        .args(["/remove:d", identity, "/T"])
        .output()
        .unwrap();
    assert!(restricted.status.success(), "{restricted:?}");
    assert!(restored.status.success(), "{restored:?}");
    assert_eq!(
        denied.unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied
    );
    assert!(
        matches!(result, Err(FileSystemError::OsPermissionDenied(_))),
        "{result:?}"
    );
    assert_eq!(fs::read(&target).unwrap(), b"old");
}

#[cfg(unix)]
#[test]
fn explicit_unlock_restores_readonly_mode_when_publication_is_denied() {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::fs::PermissionsExt;
    if rustix::process::geteuid().is_root() {
        return;
    }
    let dir = TestDir::new();
    let target = dir.path.join("readonly.txt");
    fs::write(&target, b"old").unwrap();
    fs::set_permissions(&target, fs::Permissions::from_mode(0o444)).unwrap();
    let files = dir.file_system();
    fs::set_permissions(&dir.path, fs::Permissions::from_mode(0o555)).unwrap();
    let result = files.write_file_with_condition(
        Path::new("readonly.txt"),
        b"new",
        1024,
        &FileWriteCondition::UnlockAndReplace {
            expected_revision: file_revision(b"old"),
        },
    );
    fs::set_permissions(&dir.path, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(
        result,
        Err(FileSystemError::OsPermissionDenied(_))
    ));
    assert_eq!(fs::metadata(&target).unwrap().mode() & 0o777, 0o444);
    assert_eq!(fs::read(&target).unwrap(), b"old");
}

#[test]
fn path_case_rules_are_read_only_scoped_and_match_observed_directory_lookup() {
    let directory = TestDir::new();
    fs::create_dir(directory.path.join("Folder")).unwrap();
    fs::write(directory.path.join("Folder/MiXeD.txt"), b"contents").unwrap();
    let files = directory.file_system();
    let scopes = files
        .read_path_case_sensitivity(Path::new("Folder/missing/file"))
        .unwrap();
    assert_eq!(
        scopes
            .iter()
            .map(|scope| scope.path.as_path())
            .collect::<Vec<_>>(),
        [Path::new("."), Path::new("Folder")]
    );
    let root_insensitive = files.get_metadata(Path::new("folder")).is_ok();
    let folder_insensitive = files.get_metadata(Path::new("Folder/mixed.txt")).is_ok();
    for (scope, insensitive) in scopes.iter().zip([root_insensitive, folder_insensitive]) {
        if scope.sensitivity != crate::PathCaseSensitivity::Unknown {
            assert_eq!(
                scope.sensitivity,
                if insensitive {
                    crate::PathCaseSensitivity::Insensitive
                } else {
                    crate::PathCaseSensitivity::Sensitive
                }
            );
        }
    }
    assert!(!directory.path.join("Folder/missing").exists());
    assert_eq!(
        fs::read(directory.path.join("Folder/MiXeD.txt")).unwrap(),
        b"contents"
    );
    assert!(matches!(
        files.read_path_case_sensitivity(Path::new("../outside")),
        Err(FileSystemError::InvalidPath(_))
    ));
}

#[test]
fn path_case_queries_require_the_directory_browse_permission() {
    let directory = TestDir::new();
    let files = LocalFileSystem::new(ash_file_access::Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
    ));
    assert!(matches!(
        files.read_path_case_sensitivity(Path::new(".")),
        Err(FileSystemError::PermissionDenied(_))
    ));
}

#[test]
fn profile_constraints_cover_file_io_listings_aliases_and_revocation() {
    use ash_file_access::PathAccess;
    use ash_file_access::PathAccessPolicy;
    use ash_file_access::PathAccessRule;
    let directory = TestDir::new();
    fs::create_dir(directory.path.join("secret")).unwrap();
    fs::write(directory.path.join("secret/token"), "credential").unwrap();
    fs::write(directory.path.join("locked"), "original").unwrap();
    fs::write(directory.path.join("open"), "visible").unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&directory.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            Permission::ReadFiles,
            Permission::WriteFiles,
            Permission::BrowseFiles,
        ]),
    );
    let policy = PathAccessPolicy::new(
        PathAccess::ReadWrite,
        vec![
            PathAccessRule {
                pattern: "secret".into(),
                access: PathAccess::Denied,
            },
            PathAccessRule {
                pattern: "locked".into(),
                access: PathAccess::ReadOnly,
            },
        ],
    )
    .unwrap();
    let files = LocalFileSystem::new(grant.clone().with_path_policy(policy));
    assert!(files.read_file(Path::new("secret/token"), 100).is_err());
    assert_eq!(
        files.read_file(Path::new("locked"), 100).unwrap(),
        b"original"
    );
    assert!(
        files
            .write_file(Path::new("locked"), b"modified", 100)
            .is_err()
    );
    files
        .write_file(Path::new("open"), b"modified", 100)
        .unwrap();
    let names = files
        .read_directory(Path::new("."))
        .unwrap()
        .into_iter()
        .map(|entry| entry.name)
        .collect::<Vec<_>>();
    assert!(!names.contains(&"secret".into()));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("secret/token", directory.path.join("alias")).unwrap();
        assert!(files.read_file(Path::new("alias"), 100).is_err());
    }
    grant.revoke();
    assert!(files.read_file(Path::new("open"), 100).is_err());
    assert_eq!(
        fs::read(directory.path.join("locked")).unwrap(),
        b"original"
    );
}

#[test]
fn async_file_service_binds_reads_and_writes_to_the_same_revision_and_grant() {
    let dir = TestDir::new();
    let path = Path::new("file");
    fs::write(dir.path.join(path), "before").unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(&dir.path).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::ReadFiles, Permission::WriteFiles]),
    );
    let files: std::sync::Arc<dyn FileSystem> =
        std::sync::Arc::new(LocalFileSystem::new(grant.clone()));
    let source = ash_async_utils::CancellationSource::new();
    ash_async_utils::block_on(async {
        let data = files
            .read_file_with_revision_async(path, 100, &source.token())
            .await
            .unwrap();
        assert_eq!(data.bytes, b"before");
        let condition = FileWriteCondition::ExpectedRevision(data.revision);
        files
            .clone()
            .write_file_with_condition_async(
                path.to_owned(),
                b"after".to_vec(),
                100,
                condition.clone(),
                source.token(),
            )
            .await
            .unwrap();
        assert!(matches!(
            files
                .clone()
                .write_file_with_condition_async(
                    path.to_owned(),
                    vec![],
                    100,
                    condition,
                    source.token()
                )
                .await,
            Err(FileSystemError::RevisionConflict(_))
        ));
        source.cancel();
        assert!(matches!(
            files
                .read_file_with_revision_async(path, 100, &source.token())
                .await,
            Err(FileSystemError::Cancelled)
        ));
        grant.revoke();
        assert!(
            files
                .read_file_with_revision_async(
                    path,
                    100,
                    &ash_async_utils::CancellationSource::new().token()
                )
                .await
                .is_err()
        );
    });
    assert_eq!(fs::read(dir.path.join(path)).unwrap(), b"after");
}

#[test]
fn cancellation_while_waiting_for_directory_does_not_publish() {
    let root = TestDir::new();
    let dir = Dir::open_local(&root.path).unwrap();
    let files = std::sync::Arc::new(LocalFileSystem::new(Grant::for_environment(
        dir.clone(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::WriteFiles]),
    )));
    let source = ash_async_utils::CancellationSource::new();
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(async {
            let _held = dir.directory().lock_writes_async().await.unwrap();
            let mut write = files.write_file_with_condition_async(
                "blocked".into(),
                vec![1],
                10,
                FileWriteCondition::Unconditional,
                source.token(),
            );
            assert!(
                write
                    .as_mut()
                    .poll(&mut std::task::Context::from_waker(std::task::Waker::noop()))
                    .is_pending()
            );
            source.cancel();
            assert!(matches!(write.await, Err(FileSystemError::Cancelled)));
        });
    assert!(!root.path.join("blocked").exists());
}

#[test]
fn concurrent_async_writers_cannot_publish_the_same_revision_twice() {
    let root = TestDir::new();
    let dir = Dir::open_local(&root.path).unwrap();
    let path = Path::new("race");
    fs::write(root.path.join(path), b"base").unwrap();
    let files = std::sync::Arc::new(LocalFileSystem::new(Grant::for_environment(
        dir,
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([Permission::WriteFiles]),
    )));
    let source = ash_async_utils::CancellationSource::new();
    tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap()
        .block_on(async {
            let write = |byte| {
                files.clone().write_file_with_condition_async(
                    path.into(),
                    vec![byte],
                    10,
                    FileWriteCondition::ExpectedRevision(file_revision(b"base")),
                    source.token(),
                )
            };
            let other = tokio::spawn(write(1));
            let first = write(2).await;
            let second = other.await.unwrap();
            assert!(matches!(
                (first, second),
                (Ok(_), Err(FileSystemError::RevisionConflict(_)))
                    | (Err(FileSystemError::RevisionConflict(_)), Ok(_))
            ));
        });
    assert_eq!(fs::read_dir(&root.path).unwrap().count(), 1);
}

struct CollectedPage {
    text: String,
    more: bool,
    cursor: TextPageCursor,
}

fn read_page(
    files: &LocalFileSystem,
    path: &Path,
    offset: u64,
    limit: u64,
    scan_bytes: usize,
    previous: Option<&TextPageCursor>,
    token: &ash_async_utils::CancellationToken,
) -> Result<CollectedPage, FileSystemError> {
    let mut text = String::new();
    let request = TextPageRequest {
        offset,
        limit,
        scan_bytes,
        line_bytes: scan_bytes.min(16384),
    };
    let page = files.read_text_page(path, request, previous, token, |line| {
        text.push_str(line);
        true
    })?;
    Ok(CollectedPage {
        text,
        more: page.end != TextPageEnd::Eof,
        cursor: page.cursor,
    })
}

#[test]
fn text_pages_stop_at_the_requested_lines_and_revalidate_continuations() {
    let directory = TestDir::new();
    let path = Path::new("page.txt");
    let absolute = directory.path.join(path);
    let files = directory.file_system();
    let source = ash_async_utils::CancellationSource::new();
    let token = source.token();
    fs::write(&absolute, b"\xef\xbb\xbfone\r\n\r\nthree\n\xff").unwrap();
    let first = read_page(&files, path, 1, 2, 100, None, &token).unwrap();
    assert_eq!(first.text, "one\r\n\r\n");
    assert!(first.more);
    let next = read_page(&files, path, 3, 1, 100, Some(&first.cursor), &token).unwrap();
    assert_eq!(next.text, "three\n");
    assert!(next.more);
    assert!(read_page(&files, path, 4, 1, 100, Some(&next.cursor), &token).is_err());
    let small = read_page(&files, path, 1, 1, 8, None, &token).unwrap();
    assert_eq!(small.text, "one\r\n");
    assert!(small.more);
    fs::write(&absolute, b"changed\n\nlast").unwrap();
    assert!(matches!(
        files.validate_text_page(path, &first.cursor),
        Err(FileSystemError::RevisionConflict(_))
    ));
    let last = read_page(&files, path, 3, 1, 100, Some(&first.cursor), &token).unwrap();
    assert_eq!(last.text, "last");
    assert!(!last.more);
}

#[test]
fn text_pages_respect_long_lines_buffer_boundaries_and_cancellation() {
    let directory = TestDir::new();
    let path = Path::new("page.txt");
    let files = directory.file_system();
    let source = ash_async_utils::CancellationSource::new();
    let token = source.token();
    let line = "x".repeat(8191) + "界";
    fs::write(
        directory.path.join(path),
        format!("{}\n{line}\nend", "x".repeat(8191)),
    )
    .unwrap();
    let page = read_page(&files, path, 2, 1, 20000, None, &token).unwrap();
    assert_eq!(page.text, format!("{line}\n"));
    assert!(page.more);
    let end = read_page(&files, path, 3, 1, 20000, Some(&page.cursor), &token).unwrap();
    assert_eq!(end.text, "end");
    assert!(!end.more);
    let past = read_page(&files, path, u64::MAX, 1, 20000, None, &token).unwrap();
    assert!(past.text.is_empty());
    let last = read_page(&files, path, 3, 1, 20000, Some(&past.cursor), &token).unwrap();
    assert_eq!(last.text, "end");
    source.cancel();
    assert!(matches!(
        read_page(&files, path, 1, 1, 20000, None, &token),
        Err(FileSystemError::Cancelled)
    ));
}

#[test]
fn text_pages_bound_disk_reads_and_resume_at_the_previous_byte_position() {
    let directory = TestDir::new();
    let path = Path::new("large.txt");
    let files = directory.file_system();
    let token = ash_async_utils::CancellationSource::new().token();
    const SIZE: usize = 10 * 1024 * 1024;
    let line = "x".repeat(79) + "\n";
    fs::write(directory.path.join(path), line.repeat(SIZE / line.len())).unwrap();
    let first = read_page(&files, path, 1, 10, SIZE, None, &token).unwrap();
    assert_eq!(first.text, line.repeat(10));
    assert_eq!(first.cursor.bytes_read, 8192);
    let middle = read_page(&files, path, 65000, 10, SIZE, Some(&first.cursor), &token).unwrap();
    assert!(middle.cursor.bytes_read < SIZE as u64 / 2);
    let next = read_page(&files, path, 65010, 10, SIZE, Some(&middle.cursor), &token).unwrap();
    assert_eq!(next.text, first.text);
    assert_eq!(next.cursor.bytes_read, 8192);
    // The model can omit rows beyond 2000 even when the caller requested more.
    let large = read_page(&files, path, 65020, 2001, SIZE, Some(&next.cursor), &token).unwrap();
    let resumed = read_page(&files, path, 67020, 10, SIZE, Some(&large.cursor), &token).unwrap();
    assert_eq!(resumed.text, first.text);
    assert_eq!(resumed.cursor.bytes_read, 8192);
}

#[test]
fn text_page_cursor_crosses_long_lines_and_scan_boundaries_without_rescanning() {
    let directory = TestDir::new();
    let path = Path::new("huge.txt");
    let files = directory.file_system();
    let token = ash_async_utils::CancellationSource::new().token();
    let absolute = directory.path.join(path);
    fs::write(
        &absolute,
        format!("{}界{}\nlast\n", "x".repeat(31), "z".repeat(127)),
    )
    .unwrap();
    let page = |offset, previous: Option<&TextPageCursor>| {
        let request = TextPageRequest {
            offset,
            limit: 2,
            scan_bytes: 64,
            line_bytes: 32,
        };
        let mut text = String::new();
        let page = files
            .read_text_page(path, request, previous, &token, |line| {
                text.push_str(line);
                true
            })
            .unwrap();
        assert!(page.cursor.bytes_read <= 64);
        (page, text)
    };
    let (a, prefix) = page(1, None);
    assert_eq!(prefix, "x".repeat(31));
    assert_eq!(a.end, TextPageEnd::ScanLimit { position: 64 });
    let (b, empty) = page(2, Some(&a.cursor));
    assert!(empty.is_empty());
    assert_eq!(b.end, TextPageEnd::ScanLimit { position: 128 });
    let (c, last) = page(2, Some(&b.cursor));
    assert_eq!(last, "last\n");
    assert_eq!(c.end, TextPageEnd::Eof);
    assert_eq!(
        a.cursor.bytes_read + b.cursor.bytes_read + c.cursor.bytes_read,
        fs::metadata(&absolute).unwrap().len()
    );

    // Seeking to a distant line may need the same offset on multiple calls.
    let (first, empty) = page(2, None);
    assert!(empty.is_empty());
    assert_eq!(first.end, TextPageEnd::ScanLimit { position: 64 });
    fs::write(&absolute, "a\nb\n").unwrap();
    let (_, changed) = page(2, Some(&first.cursor));
    assert_eq!(changed, "b\n");
}

#[test]
fn text_page_never_splits_a_short_line_at_the_scan_or_output_budget() {
    let directory = TestDir::new();
    let path = Path::new("lines.txt");
    let files = directory.file_system();
    let token = ash_async_utils::CancellationSource::new().token();
    fs::write(directory.path.join(path), "12345678901234\n界\nend").unwrap();
    let request = |offset| TextPageRequest {
        offset,
        limit: 3,
        scan_bytes: 16,
        line_bytes: 16,
    };
    let first = files
        .read_text_page(path, request(2), None, &token, |_| {
            panic!("incomplete line")
        })
        .unwrap();
    assert_eq!(first.end, TextPageEnd::ScanLimit { position: 15 });
    let second = files
        .read_text_page(path, request(2), Some(&first.cursor), &token, |line| {
            line == "界\n"
        })
        .unwrap();
    assert_eq!(second.end, TextPageEnd::More);
    assert_eq!(
        read_page(&files, path, 3, 1, 16, Some(&second.cursor), &token)
            .unwrap()
            .text,
        "end"
    );
}

#[test]
fn text_page_defers_a_huge_tail_until_the_next_line_is_requested() {
    let directory = TestDir::new();
    let files = directory.file_system();
    let path = Path::new("one-long-line.txt");
    let token = ash_async_utils::CancellationSource::new().token();
    fs::write(
        directory.path.join(path),
        "x".repeat(1024 * 1024) + "\nlast",
    )
    .unwrap();
    let request = |offset| TextPageRequest {
        offset,
        limit: 1,
        scan_bytes: 2 * 1024 * 1024,
        line_bytes: 8012,
    };
    let first = files
        .read_text_page(path, request(1), None, &token, |line| {
            assert_eq!(line.len(), 8012);
            true
        })
        .unwrap();
    assert_eq!(first.end, TextPageEnd::LineTail);
    assert_eq!(first.cursor.bytes_read, 8192);
    let last = files
        .read_text_page(path, request(2), Some(&first.cursor), &token, |line| {
            assert_eq!(line, "last");
            true
        })
        .unwrap();
    assert_eq!(last.end, TextPageEnd::Eof);
    assert_eq!(last.cursor.bytes_read, 1024 * 1024 + 5 - 8012);
}
