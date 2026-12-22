use super::AppContainerSandbox;
use crate::FileSystemAccess;
use crate::FileSystemIsolation;
use crate::HostAclChanges;
use crate::HostReadScope;
use crate::NetworkAccess;
use crate::SandboxBackend;
use crate::SandboxCommand;
use crate::SandboxDirAccess;
use crate::SandboxDirGrant;
use crate::SandboxError;
use crate::SandboxPolicy;
use crate::SandboxScope;
use ash_file_access::Dir;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

fn dacl(path: &Path) -> Vec<u8> {
    use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;
    use windows_sys::Win32::Security::GetFileSecurityW;
    let name = super::super::wide(path.as_os_str());
    let mut descriptor = vec![0u32; 16384];
    let mut size = 0;
    unsafe {
        super::checked(GetFileSecurityW(
            name.as_ptr(),
            DACL_SECURITY_INFORMATION,
            descriptor.as_mut_ptr().cast(),
            (descriptor.len() * 4) as u32,
            &mut size,
        ))
        .unwrap();
        std::slice::from_raw_parts(descriptor.as_ptr().cast(), size as usize).to_vec()
    }
}

fn compile_probe(program: &Path) {
    assert!(
        std::process::Command::new("rustc")
            .args(["--edition=2024", "-Dwarnings"])
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/locked_process/service_probe.rs"))
            .arg("-o")
            .arg(program)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn offline_service() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let code = root.join("code");
    let data = root.join("data");
    fs::create_dir(&code).unwrap();
    fs::create_dir(&data).unwrap();
    fs::write(root.join("secret"), "secret").unwrap();
    // A package-controlled filename must never select the Node bootstrap.
    let program = code.join("node.exe");
    compile_probe(&program);
    let dir = Dir::open_local(&code).unwrap();
    let scope = SandboxScope::new(
        dir.clone(),
        vec![
            SandboxDirGrant::new(dir, SandboxDirAccess::ReadOnly),
            SandboxDirGrant::new(Dir::open_local(&data).unwrap(), SandboxDirAccess::ReadWrite),
        ],
        vec![],
    )
    .unwrap()
    .with_host_read(HostReadScope::Minimal);
    let command = SandboxCommand::new(program, std::iter::empty::<&str>(), code.clone());
    let policy = SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Denied)
        .with_isolated_service(None)
        .with_host_acl_changes(HostAclChanges::Scoped)
        .with_file_system_isolation(FileSystemIsolation::WindowsAppContainer);
    for rejected in [
        policy.with_file_system_isolation(FileSystemIsolation::Strict),
        policy.with_host_acl_changes(HostAclChanges::Denied),
        SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Managed)
            .with_isolated_service(None)
            .with_host_acl_changes(HostAclChanges::Scoped)
            .with_file_system_isolation(FileSystemIsolation::WindowsAppContainer),
    ] {
        assert!(matches!(
            AppContainerSandbox.prepare_scoped(&command, rejected, &scope),
            Err(SandboxError::UnsupportedPolicy(_))
        ));
    }
    let original = [dacl(&code), dacl(&data)];
    let link = data.join("link");
    fs::hard_link(root.join("secret"), &link).unwrap();
    assert!(
        AppContainerSandbox
            .prepare_scoped(&command, policy, &scope)
            .unwrap()
            .spawn(&[])
            .is_err()
    );
    fs::remove_file(link).unwrap();
    assert_eq!(original, [dacl(&code), dacl(&data)]);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let prepared = AppContainerSandbox
        .prepare_scoped(&command, policy, &scope)
        .unwrap();
    let mut child = prepared
        .spawn(&[
            (
                "ASH_TEST_CONTAINER_DATA".into(),
                data.to_str().unwrap().into(),
            ),
            (
                "ASH_TEST_ENDPOINT".into(),
                listener.local_addr().unwrap().to_string(),
            ),
        ])
        .unwrap();
    for _ in 0..500 {
        if let Some(status) = child.try_wait().unwrap() {
            let mut log = String::new();
            child
                .take_stdout()
                .unwrap()
                .read_to_string(&mut log)
                .unwrap();
            child
                .take_stderr()
                .unwrap()
                .read_to_string(&mut log)
                .unwrap();
            assert_eq!(status, crate::SandboxProcessExitStatus::Code(0), "{log}");
            assert_eq!(fs::read(data.join("result")).unwrap(), b"ok");
            drop(child);
            assert_eq!(original, [dacl(&code), dacl(&data)]);
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("service timed out");
}

#[test]
#[ignore = "requires ASH_TEST_NODE pointing to the managed Windows Node runtime"]
fn managed_node_service() {
    exercise_node_startup(Some(std::env::var_os("ASH_TEST_NODE").unwrap()));
}

// Native probe speaks the same startup protocol without any Node permissions.
// This tests the Windows boundary even when Node isn't installed in CI.
#[test]
fn node_startup_drops_the_shared_sid_before_granting_plugin_directories() {
    exercise_node_startup(None);
}

fn exercise_node_startup(node: Option<std::ffi::OsString>) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let code = root.join("program");
    let data = root.join("data");
    let package = root.join("package");
    for dir in [&code, &data, &package] {
        fs::create_dir(dir).unwrap();
    }
    let program = code.join("node.exe");
    if let Some(node) = &node {
        fs::copy(node, &program).unwrap();
    } else {
        compile_probe(&program);
    }
    let public = root.join("public");
    fs::create_dir(&public).unwrap();
    let descriptor =
        ash_utils_process::windows_security::descriptor("D:(A;;FA;;;WD)(A;;FA;;;AC)").unwrap();
    // SAFETY: the directory and its descriptor live through this call.
    unsafe {
        super::checked(windows_sys::Win32::Security::SetFileSecurityW(
            super::super::wide(public.as_os_str()).as_ptr(),
            windows_sys::Win32::Security::DACL_SECURITY_INFORMATION,
            descriptor.as_ptr(),
        ))
        .unwrap();
    }
    fs::write(root.join("secret"), "secret").unwrap();
    fs::write(package.join("helper.cjs"), "module.exports = 'ok';").unwrap();
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let entry = package.join("main.cjs");
    fs::write(&entry, r#"
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const data = process.env.DATA;
assert.deepEqual(process.argv.slice(2), ['--require', 'not-a-preload.cjs']);
assert.equal(process.env.ASH_DEFER_DATA, undefined);
assert.equal(process.env.NODE_OPTIONS, undefined);
assert.equal(require('node:crypto').randomBytes(32).length, 32);
assert.throws(() => fs.readFileSync(path.resolve(data, '../secret')), { code: 'ERR_ACCESS_DENIED' });
for (const target of [__filename, path.resolve(data, '../public/out')]) {
    assert.throws(() => fs.writeFileSync(target, 'bad'), { code: 'ERR_ACCESS_DENIED' });
}
assert.throws(() => require('node:child_process').spawnSync(process.execPath), { code: 'ERR_ACCESS_DENIED' });
const value = require('./helper.cjs');
const socket = require('node:net').connect(Number(process.env.PORT), '127.0.0.1');
socket.on('connect', () => process.exit(2));
socket.on('error', () => fs.writeFileSync(path.join(data, 'out'), value));
"#).unwrap();
    let dir = Dir::open_local(&package).unwrap();
    let scope = SandboxScope::new(
        dir.clone(),
        vec![
            SandboxDirGrant::new(dir, SandboxDirAccess::ReadOnly),
            SandboxDirGrant::new(Dir::open_local(&code).unwrap(), SandboxDirAccess::ReadOnly),
            SandboxDirGrant::new(Dir::open_local(&data).unwrap(), SandboxDirAccess::ReadWrite),
        ],
        vec![],
    )
    .unwrap()
    .with_host_read(HostReadScope::Minimal);
    let command = SandboxCommand::new(
        program,
        [
            "--no-global-search-paths",
            entry.to_str().unwrap(),
            "--require",
            "not-a-preload.cjs",
        ],
        package.clone(),
    )
    .with_managed_node();
    let policy = SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Denied)
        .with_isolated_service(None)
        .with_host_acl_changes(HostAclChanges::Scoped)
        .with_file_system_isolation(FileSystemIsolation::WindowsAppContainer);
    let prepare = || {
        AppContainerSandbox
            .prepare_scoped(&command, policy, &scope)
            .unwrap()
    };
    assert!(
        prepare()
            .spawn(&[("Node_Options".into(), "--allow-child-process".into())])
            .is_err()
    );
    let original = [dacl(&code), dacl(&package), dacl(&data)];
    if node.is_none() {
        let result = prepare().spawn(&[("BAD_HANDSHAKE".into(), "1".into())]);
        assert!(
            matches!(result, Err(SandboxError::BackendUnavailable { message,.. }) if message.contains("Invalid Node initialization response"))
        );
        assert_eq!(original, [dacl(&code), dacl(&package), dacl(&data)]);
    }
    let mut child = prepare()
        .spawn(&[
            (
                "PORT".into(),
                listener.local_addr().unwrap().port().to_string(),
            ),
            ("DATA".into(), data.to_str().unwrap().into()),
        ])
        .unwrap();
    for _ in 0..500 {
        if let Some(status) = child.try_wait().unwrap() {
            let mut log = String::new();
            child
                .take_stdout()
                .unwrap()
                .read_to_string(&mut log)
                .unwrap();
            child
                .take_stderr()
                .unwrap()
                .read_to_string(&mut log)
                .unwrap();
            assert!(!public.join("out").exists());
            assert_eq!(public.join("before").exists(), node.is_none());
            assert_eq!(status, crate::SandboxProcessExitStatus::Code(0), "{log}");
            assert_eq!(fs::read(data.join("out")).unwrap(), b"ok");
            drop(child);
            assert_eq!(original, [dacl(&code), dacl(&package), dacl(&data)]);
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child.close().unwrap();
    let mut log = String::new();
    child
        .take_stdout()
        .unwrap()
        .read_to_string(&mut log)
        .unwrap();
    child
        .take_stderr()
        .unwrap()
        .read_to_string(&mut log)
        .unwrap();
    panic!("node timed out: {log}");
}
