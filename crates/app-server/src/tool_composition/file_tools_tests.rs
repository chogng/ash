use super::check_revision;
use super::staged_output;
use serde_json::json;
use std::fs;

#[test]
fn writes_require_the_reviewed_revision() {
    let revision = "a".repeat(64);
    assert!(check_revision(&json!(null), &revision, false).is_ok());
    assert!(check_revision(&json!(null), &revision, true).is_err());
    for write in [false, true] {
        assert!(check_revision(&json!(revision), &revision, write).is_ok());
        assert!(check_revision(&json!("b".repeat(64)), &revision, write).is_err());
        assert!(check_revision(&json!(1), &revision, write).is_err());
    }
}

#[test]
fn only_a_bounded_regular_output_is_accepted() {
    let dir = super::staging_directory().unwrap();
    let root = dir.path();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(root).unwrap().permissions().mode() & 0o077, 0);
    }
    let output = root.join("output");
    assert!(staged_output(root).is_err());
    let file = fs::File::create(&output).unwrap();
    assert!(staged_output(root).is_err());
    file.set_len(super::MAX_FILE_BYTES as u64 + 1).unwrap();
    assert!(staged_output(root).is_err());
    drop(file);
    fs::write(&output, b"changed").unwrap();
    assert_eq!(staged_output(root).unwrap().content().bytes, b"changed");
    let other = root.join("other");
    fs::hard_link(&output, &other).unwrap();
    assert!(staged_output(root).is_err());
    #[cfg(unix)]
    {
        fs::remove_file(&output).unwrap();
        std::os::unix::fs::symlink(&other, &output).unwrap();
        assert!(staged_output(root).is_err());
    }
}
