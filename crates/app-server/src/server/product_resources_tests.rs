use super::*;
use serde_json::json;
use std::fs;

const FILE: &str = "ash-resources/product-services/offline-plugins.json";

fn resource() -> Resource<OfflinePluginCatalog> {
    Resource::new("offline-plugins", FILE, |data| {
        OfflinePluginCatalog::parse(data).map_err(|_| invalid())
    })
}

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn write(root: &Path, relative: &str, data: &[u8]) {
    let path = root.join(relative);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, data).unwrap();
}

#[cfg(unix)]
#[test]
fn an_alias_cannot_redirect_the_running_hosts_sibling_stores() {
    let temp = tempfile::tempdir().unwrap();
    let generations = temp.path().join("real/generations");
    let runtime = generations.join("a".repeat(64));
    write(&runtime, "bin/ash-app-server", b"host");
    let host = runtime.join("bin/ash-app-server");
    let shadow = temp.path().join("shadow");
    fs::create_dir(&shadow).unwrap();
    std::os::unix::fs::symlink(generations, shadow.join("generations")).unwrap();
    let alias = shadow.join("generations").join("a".repeat(64));
    assert_eq!(
        running_root(&alias, &host).unwrap(),
        runtime.canonicalize().unwrap()
    );
    assert!(running_root(&shadow, &host).is_err());
}

#[test]
fn only_regular_single_link_files_with_matching_package_digests_are_authoritative() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let file = root.join(FILE);
    let raw = fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../resources/product-services/offline-plugins.json"),
    )
    .unwrap();
    let check = || resource().base(root, InstallMethod::Package);
    write(root, FILE, &raw);
    assert!(check().is_err());
    let metadata = json!({"files":{(FILE):digest(&raw)}});
    write(root, "ash-package.json", metadata.to_string().as_bytes());
    assert!(check().is_ok());
    write(root, FILE, b"[]");
    assert!(check().is_err());
    write(root, FILE, &raw);
    let other = root.join("other");
    fs::hard_link(&file, &other).unwrap();
    assert!(check().is_err());
    fs::remove_file(&file).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&other, &file).unwrap();
        assert!(check().is_err());
        fs::remove_file(&file).unwrap();
        let directory = file.parent().unwrap();
        fs::remove_dir(directory).unwrap();
        fs::rename(&other, root.join("offline-plugins.json")).unwrap();
        std::os::unix::fs::symlink(root, directory).unwrap();
        assert!(check().is_err());
    }
}

#[test]
fn invalid_publications_preserve_the_pinned_catalog_and_a_valid_update_can_recover() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let metadata = json!({"version":1, "binaries":{(FILE):digest(b"[]")}}).to_string();
    let base = digest(metadata.as_bytes());
    let runtime = root.join("generations").join(&base);
    write(
        &runtime,
        "ash-development.json",
        format!("{metadata}\n").as_bytes(),
    );
    let resource = resource();
    let mut missing = resource.base(&runtime, InstallMethod::Development).unwrap();
    let empty = Arc::clone(&missing.value);
    write(&runtime, FILE, b"[]");
    let mut state = resource.base(&runtime, InstallMethod::Development).unwrap();
    let first = Arc::clone(&state.value);
    let store = root.join("offline-plugins");
    write(&store, "publish.lock", b"");
    let publish = |bound: &str, files: serde_json::Value, bytes: &[u8]| {
        let meta = json!({"base_runtime":bound, "binaries":files}).to_string();
        let relative = format!("generations/{}", digest(meta.as_bytes()));
        let path = store.join(&relative);
        write(&path, FILE, bytes);
        write(&path, ".lease", b"");
        write(
            &path,
            "ash-development.json",
            format!("{meta}\n").as_bytes(),
        );
        write(
            &store,
            "current.json",
            json!({"version":3,"runtime":relative})
                .to_string()
                .as_bytes(),
        );
    };
    publish(&"a".repeat(64), json!({(FILE):digest(b"[]")}), b"[]");
    resource.refresh(&mut state).unwrap();
    assert!(Arc::ptr_eq(&first, &state.value));
    for (files, bytes) in [
        (json!({(FILE):digest(b"{}")}), b"[]".as_slice()),
        (json!({(FILE):digest(b"[{}]")}), b"[{}]"),
        (json!({(FILE):digest(b"[]"),"other":""}), b"[]"),
        (
            json!({"ash-resources/extension-recommendations.json":digest(b"[]")}),
            b"[]",
        ),
    ] {
        publish(&base, files, bytes);
        assert!(resource.refresh(&mut state).is_err());
        assert!(Arc::ptr_eq(&first, &state.value));
    }
    publish(&base, json!({(FILE):digest(b"[]\n")}), b"[]\n");
    resource.refresh(&mut missing).unwrap();
    assert!(!Arc::ptr_eq(&empty, &missing.value));
    resource.refresh(&mut state).unwrap();
    assert!(!Arc::ptr_eq(&first, &state.value));
    let current = Arc::clone(&state.value);
    resource.refresh(&mut state).unwrap();
    assert!(Arc::ptr_eq(&current, &state.value));
}
