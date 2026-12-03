use super::*;

#[test]
fn scope_mismatches_and_bad_offsets_preserve_the_reserved_import() {
    let mut files = FileImports::default();
    files.start("id", "a", "target".into(), 2).unwrap();
    assert!(matches!(
        files.start("id", "b", "other".into(), 0),
        Err(FileImportError::Duplicate)
    ));
    assert!(matches!(
        files.write("id", &"b", 0, b"a"),
        Err(FileImportError::NotFound)
    ));
    assert!(matches!(
        files.cancel("id", &"b"),
        Err(FileImportError::NotFound)
    ));
    assert!(matches!(
        files.finish("id", &"b"),
        Err(FileImportError::NotFound)
    ));
    assert!(matches!(
        files.write("id", &"a", 1, b"a"),
        Err(FileImportError::InvalidOffset)
    ));
    files.write("id", &"a", 0, b"ab").unwrap();
    assert!(matches!(
        files.write("id", &"a", 2, b"c"),
        Err(FileImportError::InvalidOffset)
    ));
    files.finish("id", &"a").unwrap();
    files.cancel("id", &"a").unwrap();
}

#[test]
fn expired_and_incomplete_imports_release_their_quota() {
    let mut files = FileImports::default();
    files
        .start("full", (), "a".into(), MAX_FILE_TRANSFER_BYTES as u64)
        .unwrap();
    assert!(matches!(
        files.start("next", (), "b".into(), 1),
        Err(FileImportError::TooLarge)
    ));
    files.uploads.get_mut("full").unwrap().last_activity -= IDLE_LIMIT;
    assert!(matches!(
        files.write("full", &(), 0, b"x"),
        Err(FileImportError::NotFound)
    ));
    files.start("next", (), "b".into(), 1).unwrap();
    assert!(matches!(
        files.finish("full", &()),
        Err(FileImportError::NotFound)
    ));
    assert!(matches!(
        files.finish("next", &()),
        Err(FileImportError::Incomplete)
    ));
    files
        .start("next", (), "b".into(), MAX_FILE_TRANSFER_BYTES as u64)
        .unwrap();
}
