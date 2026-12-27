use super::available;
use std::collections::BTreeSet;

#[test]
fn detects_only_catalog_names_without_executing_files() {
    let directory = tempfile::tempdir().unwrap();
    let name = if cfg!(windows) {
        "python.exe"
    } else {
        "python"
    };
    let path = directory.path().join(name);
    std::fs::write(&path, "this is deliberately not a runnable program").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let path = std::env::join_paths([directory.path()]).unwrap();
    assert_eq!(
        available(&BTreeSet::from(["python".into(), "missing".into()]), &path),
        vec!["python"]
    );
}

#[cfg(unix)]
#[test]
fn ignores_non_executable_files_and_relative_path_entries() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("python");
    std::fs::write(&file, "not executable").unwrap();
    std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600)).unwrap();
    let path = std::env::join_paths([directory.path(), std::path::Path::new(".")]).unwrap();
    assert!(available(&BTreeSet::from(["python".into()]), &path).is_empty());
}

#[test]
fn no_product_catalog_grants_no_probe_targets() {
    let snapshot = super::Recommendations::default();
    assert!(snapshot.catalog.is_none());
    assert!(snapshot.names.is_empty());
}

fn catalog() -> serde_json::Value {
    serde_json::from_slice(
        &std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../resources/extension-recommendations.json"),
        )
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn rejects_untrusted_probe_targets_and_non_catalog_data() {
    let parse = |value: &serde_json::Value| {
        super::Recommendations::parse(&serde_json::to_vec(value).unwrap())
    };
    let valid = catalog();
    let parsed = parse(&valid).unwrap();
    assert_eq!(parsed.catalog.as_ref(), Some(&valid));
    assert!(parsed.names.contains("python3"));
    for invalid in [
        ".",
        "..",
        "/tmp/tool",
        "a/b",
        "a\\b",
        "c:tool",
        "--help",
        "tool --flag",
        "tool.",
        "",
        "a\0b",
    ] {
        let mut value = valid.clone();
        value["executables"][0]["executables"][0] = invalid.into();
        assert!(parse(&value).is_err(), "{invalid:?}");
    }
    for (pointer, replacement) in [
        ("/schemaVersion", 2.into()),
        ("/projects/0/filename", "..".into()),
        ("/executables/0/executables", serde_json::json!([])),
        (
            "/executables/0/executables",
            serde_json::json!(vec!["go"; 11]),
        ),
        ("/executables/0/id", "bad".into()),
        (
            "/keymaps",
            serde_json::json!(vec![&valid["keymaps"][0]; 101]),
        ),
    ] {
        let mut value = valid.clone();
        *value.pointer_mut(pointer).unwrap() = replacement;
        assert!(parse(&value).is_err(), "{pointer}");
    }
    let mut value = valid;
    value["executables"][0]["uiTargets"] = serde_json::json!(["ide"]);
    assert!(parse(&value).is_err());
}
