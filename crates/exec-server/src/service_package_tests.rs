use super::*;
use exec_server_protocol::FileAccess;
use exec_server_protocol::NetworkAccess;
use std::fs;

fn start(sha256: Digest) -> ProcessStart {
    ProcessStart {
        operation_id: "fixture".into(),
        program: "./entry".into(),
        arguments: vec![],
        cwd: ".".into(),
        timeout_millis: 1000,
        input: ProcessInput::IsolatedStdio { sha256 },
    }
}

fn constraints() -> ExecutionConstraints {
    ExecutionConstraints {
        file_access: FileAccess::ReadOnly,
        command_access: FileAccess::ReadOnly,
        network: NetworkAccess::Denied,
        host_read: ash_file_access::HostReadAccess::GrantedRoots,
        paths: vec![],
    }
}

fn source() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("entry"), b"program").unwrap();
    fs::create_dir_all(root.path().join("lib/empty")).unwrap();
    fs::create_dir_all(root.path().join("lib/@scope")).unwrap();
    fs::write(root.path().join("lib/@scope/配置.json"), b"{}").unwrap();
    fs::write(root.path().join("lib/dependency"), b"dependency").unwrap();
    root
}

#[test]
fn only_complete_verified_packages_are_reused_and_active_versions_are_pinned() {
    let source = source();
    let root = source.path().canonicalize().unwrap();
    let cache = ServicePackages::default();
    let digest = service_package_digest(&root).unwrap();
    let archive = export_service_package(&root, digest).unwrap();
    let send = |transfer| cache.transfer(start(digest), transfer, &constraints());
    assert!(!send(Transfer::Begin).unwrap());
    assert!(matches!(
        cache.acquire(digest, Path::new("./entry")),
        Err(ExecError::NotFound)
    ));
    assert_eq!(
        send(Transfer::Chunk {
            offset: 10,
            bytes: vec![1]
        }),
        Err(ExecError::InvalidInput)
    );
    let mut other = constraints();
    other.network = NetworkAccess::Allowed;
    assert_eq!(
        cache.transfer(start(digest), Transfer::Abort, &other),
        Err(ExecError::Conflict)
    );
    for (n, bytes) in archive.chunks(40).enumerate() {
        assert!(
            !send(Transfer::Chunk {
                offset: (n * 40) as u64,
                bytes: bytes.to_vec()
            })
            .unwrap()
        );
    }
    assert!(send(Transfer::Commit).unwrap());
    assert!(send(Transfer::Begin).unwrap());
    let (dir, lease) = cache.acquire(digest, Path::new("./entry")).unwrap();
    let installed = dir.canonical_path().to_owned();
    assert!(installed.join("lib/empty").is_dir());
    assert!(installed.join("lib/@scope/配置.json").is_file());
    fs::write(root.join("lib/dependency"), b"version two").unwrap();
    let new = service_package_digest(&root).unwrap();
    assert_ne!(digest, new);
    assert!(export_service_package(&root, digest).is_err());
    assert!(
        !cache
            .transfer(start(new), Transfer::Begin, &constraints())
            .unwrap()
    );
    cache
        .transfer(
            start(new),
            Transfer::Chunk {
                offset: 0,
                bytes: archive,
            },
            &constraints(),
        )
        .unwrap();
    assert_eq!(
        cache.transfer(start(new), Transfer::Commit, &constraints()),
        Err(ExecError::Conflict)
    );
    assert!(cache.acquire(new, Path::new("entry")).is_err());
    {
        let mut state = cache.0.lock().unwrap();
        state.packages.get_mut(&digest).unwrap().touched -= CACHE_TTL;
        state.sweep(false);
        assert_eq!(state.packages.len(), 1);
    }
    assert_eq!(
        fs::read(installed.join("lib/dependency")).unwrap(),
        b"dependency"
    );
    drop(dir);
    drop(lease);
    cache.0.lock().unwrap().sweep(false);
    assert!(!installed.exists());
}

#[test]
fn dependency_tampering_evicts_the_package_before_launch() {
    let source = source();
    let root = source.path().canonicalize().unwrap();
    let digest = service_package_digest(&root).unwrap();
    let archive = export_service_package(&root, digest).unwrap();
    let package = PluginArchive::unpack(&archive).unwrap();
    let path = package.verified_service_root(digest).unwrap();
    let cache = ServicePackages::default();
    cache.0.lock().unwrap().publish(digest, package).unwrap();
    fs::write(path.join("lib/dependency"), b"tampered").unwrap();
    assert!(matches!(
        cache.acquire(digest, Path::new("./entry")),
        Err(ExecError::Conflict)
    ));
    assert!(!path.exists());
}

#[test]
fn aborted_and_abandoned_transfers_never_publish() {
    let cache = ServicePackages::default();
    let send = |transfer| cache.transfer(start([0; 32]), transfer, &constraints());
    assert!(!send(Transfer::Begin).unwrap());
    assert!(!send(Transfer::Abort).unwrap());
    assert_eq!(send(Transfer::Commit), Err(ExecError::NotFound));
    assert!(!send(Transfer::Begin).unwrap());
    {
        let mut state = cache.0.lock().unwrap();
        state.uploads.get_mut("fixture").unwrap().touched -= UPLOAD_TTL;
        state.sweep(true);
        assert!(state.packages.is_empty());
    }
    assert_eq!(send(Transfer::Commit), Err(ExecError::NotFound));
}

#[cfg(unix)]
#[test]
fn digest_binds_execute_bits_and_refuses_links() {
    use std::os::unix::fs::PermissionsExt;
    let source = source();
    let root = source.path().canonicalize().unwrap();
    let entry = root.join("entry");
    fs::set_permissions(&entry, fs::Permissions::from_mode(0o600)).unwrap();
    let digest = service_package_digest(&root).unwrap();
    fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
    assert_ne!(digest, service_package_digest(&root).unwrap());
    let linked = root.join("linked");
    fs::hard_link(&entry, &linked).unwrap();
    assert!(service_package_digest(&root).is_err());
    fs::remove_file(&linked).unwrap();
    std::os::unix::fs::symlink(&entry, linked).unwrap();
    assert!(service_package_digest(&root).is_err());
}

#[test]
fn sync_requires_read_only_host_and_checks_for_revocation_between_chunks() {
    use crate::LocalEnvironment;
    use std::cell::Cell;
    let workspace = tempfile::tempdir().unwrap();
    let source = source();
    let root = source.path().canonicalize().unwrap();
    let environment = |access| {
        ExecutionEnvironment::Local(Arc::new(
            LocalEnvironment::open(
                "test".into(),
                workspace.path(),
                access,
                NetworkAccess::Denied,
                Arc::new(ash_sandboxing::SandboxBackends::new(vec![])),
            )
            .unwrap(),
        ))
    };
    let mut request = start([0; 32]);
    assert!(
        sync_service_package(
            &environment(FileAccess::ReadWrite),
            &root,
            &mut request,
            || Ok(())
        )
        .is_err()
    );
    let read_only = environment(FileAccess::ReadOnly);
    let checks = Cell::new(0);
    assert!(
        sync_service_package(&read_only, &root, &mut request, || {
            checks.set(checks.get() + 1);
            if checks.get() >= 4 {
                return Err(io::Error::other("revoked"));
            }
            Ok(())
        })
        .is_err()
    );
    assert_eq!(checks.get(), 4);
    sync_service_package(&read_only, &root, &mut request, || Ok(())).unwrap();
    assert_eq!(fs::read_dir(workspace.path()).unwrap().count(), 0);
    let mut denied = constraints();
    denied.paths.push(ash_file_access::PathAccessRule {
        pattern: "entry".into(),
        access: ash_file_access::PathAccess::Denied,
    });
    let error = read_only
        .request(Request::Constrained {
            constraints: denied,
            request: Box::new(Request::ServicePackage {
                start: request.clone(),
                transfer: Transfer::Begin,
            }),
        })
        .unwrap_err();
    assert!(matches!(
        error,
        crate::Error::Remote(ExecError::PermissionDenied)
    ));
    let mut unsafe_start = request;
    unsafe_start.program = "./../outside".into();
    assert!(
        read_only
            .request(Request::ServicePackage {
                start: unsafe_start,
                transfer: Transfer::Begin
            })
            .is_err()
    );
}
