use super::join_descendant;
use std::io;
use std::path::Path;

#[cfg(windows)]
#[test]
fn native_prefix_matches_only_the_same_windows_volume_and_components() {
    use super::strip_native_prefix;

    for (ordinary, verbatim) in [
        (r"C:\Work", r"\\?\C:\Work"),
        (r"\\host\share\Work", r"\\?\UNC\host\share\Work"),
        (r"\\host\share\", r"\\?\UNC\host\share\"),
        (r"\\host\share", r"\\?\UNC\host\share"),
        (r"\\host\share\", r"\\?\UNC\host\share"),
        (r"\\?\UNC\host\share\", r"\\?\UNC\host\share"),
    ] {
        for (base, alias) in [(ordinary, verbatim), (verbatim, ordinary)] {
            let root = Path::new(base);
            let same = Path::new(alias);
            assert_eq!(strip_native_prefix(same, root).unwrap(), Path::new(""));
            let child = same.join(r"子目录\File.txt");
            assert_eq!(
                strip_native_prefix(&child, root).unwrap(),
                Path::new(r"子目录\File.txt")
            );
        }
    }
    for (path, root) in [
        (r"\\?\D:\Work", r"C:\Work"),
        (r"\\?\C:\Work2", r"C:\Work"),
        (r"\\?\C:\work", r"C:\Work"),
        (r"\\?\C:\Work\a/b", r"C:\Work"),
        (r"\\?\C:\Work", r"C:Work"),
        (r"\\.\C:\Work", r"C:\Work"),
        (r"\\?\GLOBALROOT\Work", r"C:\Work"),
        (r"\\?\UNC\other\share\Work", r"\\host\share\Work"),
        (r"\\?\UNC\host\other\Work", r"\\host\share\Work"),
    ] {
        assert!(
            strip_native_prefix(Path::new(path), Path::new(root)).is_err(),
            "{path}"
        );
    }
}

#[test]
fn descendants_preserve_names_and_reject_every_parent_component() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    for relative in ["file.txt", "子目录/a #%.txt", "./file", "."] {
        assert_eq!(
            join_descendant(root, Path::new(relative)).unwrap(),
            root.join(relative)
        );
    }
    for relative in ["", "..", "../sibling", "child/../file"] {
        assert_eq!(
            join_descendant(root, Path::new(relative))
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
    }
    assert!(join_descendant(root, root).is_err());
    assert!(join_descendant(Path::new("relative-root"), Path::new("child")).is_err());
}

#[cfg(windows)]
#[test]
fn windows_roots_drives_unc_and_device_paths_cannot_replace_the_base() {
    let root = Path::new(r"C:\workspace");
    for path in [
        r"\child",
        r"C:child",
        r"C:\child",
        r"\\server\share\child",
        r"\\?\C:\child",
        r"a\..\b",
    ] {
        assert!(join_descendant(root, Path::new(path)).is_err(), "{path}");
    }
}

#[cfg(unix)]
#[test]
fn non_utf8_names_are_retained_losslessly() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let relative = Path::new(OsStr::from_bytes(b"child/\xff"));
    let result = join_descendant(Path::new("/root"), relative).unwrap();
    assert_eq!(result.as_os_str().as_bytes(), b"/root/child/\xff");
}
