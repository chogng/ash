use super::*;

fn base(root: &Path) -> PathBuf {
    let runtime = root.join("generations").join("a".repeat(64));
    let package = runtime.join("ash-resources/extensions/git");
    fs::create_dir_all(&package).unwrap();
    fs::create_dir(runtime.join("bin")).unwrap();
    fs::write(
        package.join("package.json"),
        serde_json::to_vec(&fixture("git").manifest).unwrap(),
    )
    .unwrap();
    fs::write(
        runtime
            .join("bin")
            .join(format!("ash-git-extension{}", std::env::consts::EXE_SUFFIX)),
        b"base",
    )
    .unwrap();
    runtime
}

fn publish(root: &Path, base: &str, executable: &[u8]) -> PathBuf {
    publish_with_companion(root, base, executable, None)
}

fn publish_with_companion(
    root: &Path,
    base: &str,
    executable: &[u8],
    companion: Option<&[u8]>,
) -> PathBuf {
    let store = root.join("ash-git-extension");
    let binary = format!("bin/ash-git-extension{}", std::env::consts::EXE_SUFFIX);
    let mut files = BTreeMap::from([(binary.clone(), format!("{:x}", Sha256::digest(executable)))]);
    if let Some(bytes) = companion {
        files.insert(
            "agent/tools.yaml".into(),
            format!("{:x}", Sha256::digest(bytes)),
        );
    }
    let metadata = serde_json::to_vec(&serde_json::json!({
        "base_runtime":base, "binaries":files
    }))
    .unwrap();
    let relative = format!("generations/{:x}", Sha256::digest(&metadata));
    let path = store.join(&relative);
    fs::create_dir_all(path.join("bin")).unwrap();
    fs::write(path.join(&binary), executable).unwrap();
    if let Some(bytes) = companion {
        fs::create_dir_all(path.join("agent")).unwrap();
        fs::write(path.join("agent/tools.yaml"), bytes).unwrap();
    }
    fs::write(
        path.join("ash-development.json"),
        [metadata.as_slice(), b"\n"].concat(),
    )
    .unwrap();
    fs::write(path.join(".lease"), []).unwrap();
    fs::write(store.join("publish.lock"), []).unwrap();
    fs::write(
        store.join("current.json"),
        serde_json::to_vec(&serde_json::json!({"version":3,"runtime":relative})).unwrap(),
    )
    .unwrap();
    path
}

#[test]
fn github_style_companion_is_verified_and_admitted_before_the_program_switches() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let runtime = base(root);
    let mut product = Product::open(&runtime, "git", "ash-git-extension", true).unwrap();
    let select = |product: &mut Product| {
        product.refresh_with(Some("agent/tools.yaml"), |data| {
            if data == b"valid" {
                Ok(())
            } else {
                Err(invalid())
            }
        })
    };
    let base_id = "a".repeat(64);
    let original = publish_with_companion(root, &base_id, b"first", Some(b"valid"));
    assert!(select(&mut product).unwrap());
    let first = product.lease.clone().unwrap();
    let tampered = publish_with_companion(root, &base_id, b"second", Some(b"invalid"));
    fs::write(tampered.join("agent/tools.yaml"), b"valid").unwrap();
    assert!(select(&mut product).is_err());
    publish_with_companion(root, &base_id, b"third", Some(b"invalid"));
    assert!(select(&mut product).is_err());
    assert_eq!(product.directory, original.join("bin"));
    assert!(Arc::ptr_eq(product.lease.as_ref().unwrap(), &first));
    let fresh = publish_with_companion(root, &base_id, b"third", Some(b"valid"));
    assert!(select(&mut product).unwrap());
    assert_eq!(product.directory, fresh.join("bin"));
}

#[test]
fn only_verified_updates_for_the_serving_generation_replace_the_program() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let runtime = base(root);
    let mut product = Product::open(&runtime, "git", "ash-git-extension", true).unwrap();
    let mut release = Product::open(&runtime, "git", "ash-git-extension", false).unwrap();
    let original = product.digest.clone();
    publish(root, &"b".repeat(64), b"wrong base");
    assert!(!product.refresh().unwrap());
    assert_eq!(product.digest, original);
    let path = publish(root, &"a".repeat(64), b"updated");
    assert!(!release.refresh().unwrap());
    assert!(product.refresh().unwrap());
    assert_ne!(product.digest, original);
    assert_eq!(product.directory, path.join("bin"));
    assert!(!product.refresh().unwrap());
    let previous = product.digest.clone();
    let lease = Arc::downgrade(product.lease.as_ref().unwrap());
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path.join(".lease"))
        .unwrap();
    assert!(matches!(lock.try_lock(), Err(fs::TryLockError::WouldBlock)));
    let next = publish(root, &"a".repeat(64), b"new");
    fs::write(
        next.join("bin")
            .join(format!("ash-git-extension{}", std::env::consts::EXE_SUFFIX)),
        b"corrupt",
    )
    .unwrap();
    assert!(product.refresh().is_err());
    assert_eq!(product.digest, previous);
    assert!(matches!(lock.try_lock(), Err(fs::TryLockError::WouldBlock)));
    fs::write(
        root.join("ash-git-extension/current.json"),
        br#"{"version":3,"runtime":"generations/../other"}"#,
    )
    .unwrap();
    assert!(product.refresh().is_err());
    assert_eq!(product.directory, path.join("bin"));
    assert!(lease.ptr_eq(&Arc::downgrade(product.lease.as_ref().unwrap())));
    drop(product);
    assert!(lease.upgrade().is_none());

    // A parallel test can fork while the lease is held. Its inherited file
    // description can survive the last Rust owner until the child calls exec.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
            Err(error) => panic!("released product lease remained locked: {error}"),
        }
    }
}

#[test]
fn product_identity_includes_resources_and_rejects_mismatched_programs() {
    let temp = tempfile::tempdir().unwrap();
    let runtime = base(temp.path());
    let original = Product::open(&runtime, "git", "ash-git-extension", true).unwrap();
    fs::write(
        runtime.join("ash-resources/extensions/git/package.nls.json"),
        b"{}",
    )
    .unwrap();
    let changed = Product::open(&runtime, "git", "ash-git-extension", true).unwrap();
    assert_ne!(changed.digest, original.digest);
    assert!(Product::open(&runtime, "git", "other", true).is_err());
    assert!(
        Catalog::load(BuiltInEditorExtensions::Omitted)
            .products
            .is_empty()
    );
}

#[test]
fn declared_debugger_uses_the_pinned_capability_without_downloading() {
    let temp = tempfile::tempdir().unwrap();
    let runtime = base(temp.path());
    let package = runtime.join("ash-resources/extensions/debug-lldb");
    fs::create_dir_all(&package).unwrap();
    fs::write(
        package.join("package.json"),
        serde_json::to_vec(&fixture("debug-lldb").manifest).unwrap(),
    )
    .unwrap();
    let open = || Product::open(&runtime, "debug-lldb", "ash-debug-lldb", true);
    assert!(open().is_err());
    let descriptors = runtime.join("ash-resources/capabilities");
    fs::create_dir(&descriptors).unwrap();
    let pin = descriptors.join("desktop-debug.json");
    fs::write(&pin, b"first").unwrap();
    let first = open().unwrap();
    assert!(first.development.is_none());
    fs::write(&pin, b"second").unwrap();
    assert_ne!(first.digest, open().unwrap().digest);
}

#[test]
fn each_product_has_one_fixed_launcher_and_one_matching_deployment() {
    let mut catalog = Catalog::default();
    for &(name, _) in PROGRAMS {
        assert!(catalog.products.insert(name, fixture(name)).is_none());
    }
    let deployments = super::super::source::built_in_deployments(&catalog, None, None);
    assert_eq!(deployments.len(), PROGRAMS.len());
    for &(name, program) in PROGRAMS {
        let id = format!("ash.{name}");
        let entry = deployments.iter().find(|entry| entry.id == id).unwrap();
        assert_eq!(
            entry.params.package.entrypoint.trim_end_matches(".exe"),
            program
        );
        assert_eq!(
            entry.params.package.package_id,
            format!("{id}@{}", entry.version)
        );
    }
}
