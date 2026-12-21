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

#[test]
fn offline_service() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let code = root.join("code");
    let data = root.join("data");
    fs::create_dir(&code).unwrap();
    fs::create_dir(&data).unwrap();
    fs::write(root.join("secret"), "secret").unwrap();
    let program = code.join("test.exe");
    assert!(
        std::process::Command::new("rustc")
            .args(["--edition=2024", "-Dwarnings"])
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/locked_process/service_probe.rs"))
            .arg("-o")
            .arg(&program)
            .status()
            .unwrap()
            .success()
    );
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
