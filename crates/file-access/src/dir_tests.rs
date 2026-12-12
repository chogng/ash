use super::*;
use std::fs;

#[cfg(windows)]
#[test]
fn long_descendants_keep_the_open_root_for_reads_writes_and_deleted_events() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let mut relative = PathBuf::new();
    for _ in 0..4 {
        relative.push("子目录".repeat(26));
        let child = directory.path().join(&relative);
        fs::create_dir(&child).unwrap();
        let resolved = root.resolve_existing_path(&child).unwrap();
        assert_eq!(root.strip_canonical_prefix(&resolved).unwrap(), relative);
        assert_eq!(root.resolve_existing(&relative).unwrap(), resolved);
        assert_eq!(
            Dir::open_local(&child)
                .unwrap()
                .relative_to_existing_ancestor(directory.path())
                .unwrap(),
            relative
        );
        let target = relative.join("file.txt");
        let writable = root.resolve_for_write(&target).unwrap();
        assert_eq!(root.strip_canonical_prefix(&writable).unwrap(), target);
        fs::write(&writable, "ok").unwrap();
        let existing = root.resolve_existing(&target).unwrap();
        fs::remove_file(&existing).unwrap();
        assert_eq!(root.project_observed_path(existing), Some(target));
    }
    let sibling = tempfile::tempdir().unwrap();
    let outside = sibling.path().join(relative);
    fs::create_dir_all(&outside).unwrap();
    assert!(matches!(
        root.resolve_existing_path(outside),
        Err(DirPathError::OutsideDir(_))
    ));
    drop(root);
    directory.close().unwrap();
}

#[test]
fn opens_a_directory_with_absolute_namespaces() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();

    assert!(root.requested_path().is_absolute());
    assert!(root.canonical_path().is_absolute());
}

#[test]
#[cfg(windows)]
fn projects_regular_and_verbatim_windows_observations_without_requiring_the_leaf() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let missing = root.canonical_path().join("removed.txt");
    let verbatim = directory.path().canonicalize().unwrap().join("removed.txt");
    for path in [&missing, &verbatim] {
        assert_eq!(root.project_observed_path(path), Some("removed.txt".into()));
    }
    assert_eq!(
        root.project_observed_path(directory.path().with_extension("sibling")),
        None
    );
}

#[test]
fn normalizes_parent_segments_in_the_requested_namespace() {
    let directory = tempfile::tempdir().unwrap();
    let nested = directory.path().join("nested");
    fs::create_dir(&nested).unwrap();

    let root = Dir::open_local(nested.join("../nested")).unwrap();

    assert_eq!(root.requested_path(), nested);
    assert_eq!(
        root.project_observed_path(nested.join("created.txt")),
        Some(PathBuf::from("created.txt"))
    );
}

#[test]
#[cfg(unix)]
fn canonicalizes_the_original_spelling_rather_than_the_lexical_alias() {
    let linked = tempfile::tempdir().unwrap();
    let sibling = linked.path().join("sibling");
    let target = linked.path().join("target");
    fs::create_dir(&sibling).unwrap();
    fs::create_dir(&target).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let link = directory.path().join("link");
    create_directory_symlink(&target, &link);

    let root = Dir::open_local(link.join("../sibling")).unwrap();

    assert_eq!(
        root.canonical_path(),
        dunce::canonicalize(&sibling).unwrap()
    );
}

#[test]
fn rejects_files_as_directory_roots() {
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("file.txt");
    fs::write(&file, "not a directory").unwrap();

    assert!(matches!(
        Dir::open_local(&file),
        Err(DirPathError::RootNotDirectory(path)) if path == dunce::canonicalize(&file).unwrap()
    ));
}

#[test]
fn rejects_parent_directory_before_resolving_a_write_target() {
    let directory = tempfile::tempdir().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();

    assert_eq!(
        root.resolve_for_write("../outside.txt"),
        Err(DirPathError::InvalidRelativePath("../outside.txt".into()))
    );
}

#[test]
#[cfg(unix)]
fn rejects_existing_symlink_that_leaves_the_directory() {
    let directory = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    create_directory_symlink(outside.path(), &directory.path().join("escape"));
    let root = Dir::open_local(directory.path()).unwrap();

    assert!(matches!(
        root.resolve_existing("escape"),
        Err(DirPathError::OutsideDir(path)) if path == dunce::canonicalize(outside.path()).unwrap()
    ));
}

#[test]
#[cfg(unix)]
fn projects_requested_and_canonical_observer_namespaces() {
    let directory = tempfile::tempdir().unwrap();
    let alias_parent = tempfile::tempdir().unwrap();
    let alias = alias_parent.path().join("dir-alias");
    create_directory_symlink(directory.path(), &alias);
    let root = Dir::open_local(&alias).unwrap();

    assert_eq!(
        root.project_observed_path(alias.join("removed.txt")),
        Some(PathBuf::from("removed.txt"))
    );
    assert_eq!(
        root.project_observed_path(
            dunce::canonicalize(directory.path())
                .unwrap()
                .join("created.txt")
        ),
        Some(PathBuf::from("created.txt"))
    );
}

#[cfg(unix)]
fn create_directory_symlink(target: &Path, link: &Path) {
    std::os::unix::fs::symlink(target, link).unwrap();
}
