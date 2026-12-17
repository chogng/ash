use super::*;
use flate2::Compression;
use flate2::write::GzEncoder;
use zip::write::SimpleFileOptions;

fn fixture(name: &str, bytes: &[u8]) -> Dependency {
    Dependency {
        name: name.to_owned(),
        version: "1.0.0".into(),
        artifacts: vec![Artifact {
            target: "any".into(),
            sha256: format!("{:x}", Sha256::digest(bytes)),
            wheel: None,
        }],
    }
}

fn node_archive() -> Vec<u8> {
    let mut tar = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    let contents =
        br#"{"name":"@sample/module","version":"1.0.0","scripts":{"install":"must not run"}}"#;
    let mut header = tar::Header::new_gnu();
    header.set_size(contents.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, "package/package.json", &contents[..])
        .unwrap();
    tar.into_inner().unwrap().finish().unwrap()
}

#[test]
fn bundled_node_install_and_restart_ignore_the_registry_and_cache() {
    use crate::McpInterpreter;
    use crate::mcp_runtime::RuntimeLock;

    let package = tempfile::tempdir().unwrap();
    let cache = tempfile::tempdir().unwrap();
    let bytes = node_archive();
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let directory = package.path().join(BUNDLE_DIR);
    fs::create_dir(&directory).unwrap();
    let archive = directory.join(format!("{hash}.tgz"));
    fs::write(&archive, &bytes).unwrap();
    fs::write(package.path().join("entry.mjs"), b"// entry").unwrap();
    let lock: RuntimeLock = serde_json::from_value(serde_json::json!({
        "type":"node","version":">=20","dependencySource":"bundled",
        "dependencies":[{"name":"@sample/module","version":"1.0.0",
            "artifacts":[{"target":"any","sha256":hash}]}]
    }))
    .unwrap();
    lock.validate("entry.mjs").unwrap();
    let interpreter = McpInterpreter {
        package_root: std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .to_owned(),
        path: std::env::current_exe().unwrap(),
        version: "24.0.0".into(),
        lease: Box::new(()),
    };
    let prepare = |mode| lock.prepare(cache.path(), package.path(), &interpreter, mode);
    for mode in [Preparation::Install, Preparation::Offline] {
        let env = prepare(mode).unwrap();
        assert!(env.package.join("entry.mjs").is_file());
        assert!(!env.package.join(BUNDLE_DIR).exists());
        assert!(
            env.package
                .parent()
                .unwrap()
                .join("node_modules/@sample/module/package.json")
                .is_file()
        );
        assert!(!cache.path().join(&hash).exists());
    }
    // A valid cache entry must never mask a broken offline distribution.
    fs::write(cache.path().join(&hash), bytes).unwrap();
    fs::write(&archive, b"wrong bytes").unwrap();
    assert!(prepare(Preparation::Install).is_err());
    fs::remove_file(&archive).unwrap();
    assert!(prepare(Preparation::Offline).is_err());
    assert!(prepare(Preparation::Install).is_err());
}

#[test]
fn node_archives_are_reused_across_private_environments_and_checked_offline() {
    let root = tempfile::tempdir().unwrap();
    let bytes = node_archive();
    let dep = fixture("@sample/module", &bytes);
    let cache = root.path().join(&dep.artifacts[0].sha256);
    fs::write(&cache, &bytes).unwrap();
    let prepare = |name: &str| {
        let libraries = root.path().join(name).join("node_modules");
        install(
            std::slice::from_ref(&dep),
            "24.1.0",
            Source::Registry {
                root: root.path(),
                mode: Preparation::Offline,
            },
            &libraries,
        )?;
        Ok::<_, ExtensionsClientError>(libraries.join("@sample/module/package.json"))
    };
    let first = prepare("first").unwrap();
    let original = fs::read(&first).unwrap();
    fs::write(&first, b"changed by one plugin").unwrap();
    assert_eq!(fs::read(prepare("second").unwrap()).unwrap(), original);
    fs::write(&cache, b"changed cache").unwrap();
    assert!(prepare("third").is_err());
    assert!(!root.path().join("third").exists());
}

#[test]
fn accepts_python_three_in_compressed_wheel_tags() {
    let version = semver::Version::new(3, 13, 14);
    for name in [
        "openpyxl-3.1.5-py2.py3-none-any.whl",
        "et_xmlfile-2.0.0-py3-none-any.whl",
        "pillow-12.3.0-cp313-cp313-win_amd64.whl",
    ] {
        assert!(compatible_wheel(name, &version), "{name}");
    }
    for name in [
        "example-1.0.0-py2-none-any.whl",
        "example-1.0.0-py2.py30-none-any.whl",
        "example-1.0.0-py2.py3-cp312-win_amd64.whl",
        "example-1.0.0-cp312-cp313-win_amd64.whl",
        "example-1.0.0-cp313-cp312-win_amd64.whl",
    ] {
        assert!(!compatible_wheel(name, &version), "{name}");
    }
}

#[test]
fn wheels_keep_template_names_and_reject_parent_paths_and_startup_hooks() {
    for (path, allowed) in [
        ("templates/[Content_Types].xml", true),
        ("sample-1.0.0.data/scripts/vba_extract.py", true),
        ("other-1.0.0.data/scripts/utility.py", false),
        ("sample-1.0.0.data/scripts/../utility.py", false),
        ("sample-1.0.0.data/data/utility.py", false),
        ("../escaped", false),
        ("evil.pth", false),
        ("pkg/../../escape", false),
    ] {
        let root = tempfile::tempdir().unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for name in ["sample-1.0.0.dist-info/METADATA", path] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"data").unwrap();
        }
        let archive = zip.finish().unwrap().into_inner();
        let mut dep = fixture("sample", &archive);
        dep.artifacts[0].wheel = Some("sample-1.0.0-py3-none-any.whl".into());
        let bundle = root.path().join(BUNDLE_DIR);
        fs::create_dir(&bundle).unwrap();
        fs::write(
            bundle.join(format!("{}.whl", dep.artifacts[0].sha256)),
            archive,
        )
        .unwrap();
        let site = root.path().join("site");
        let result = install(&[dep], "3.13.1", Source::Bundled(root.path()), &site);
        assert_eq!(result.is_ok(), allowed, "{path}");
        if path.starts_with("sample-1.0.0.data/") {
            assert!(!site.join("sample-1.0.0.data").exists());
        } else if allowed {
            assert_eq!(fs::read(site.join(path)).unwrap(), b"data");
        }
        assert!(!root.path().join("escaped").exists());
    }
}
