use super::*;
use crate::automation::Apartment;
use crate::window;
use std::io::Read;
use std::io::Write;
use windows::Win32::Foundation::E_ACCESSDENIED;
use windows::Win32::Foundation::REGDB_E_CLASSNOTREG;
use windows::Win32::System::Com as com;
use windows::core::GUID;
use windows::core::IUnknown;

#[test]
fn bridge_denies_private_files_and_unrelated_com_server() -> Result<()> {
    const TEST: &str = "--exact process::tests::bridge_denies_private_files_and_unrelated_com_server --nocapture --test-threads=1";
    const CONTROL: &str = "ASH_TEST_DESKTOP_CLASS";
    if let Ok(id) = std::env::var(CONTROL) {
        let _apt = Apartment::bridge()?;
        let clsid = GUID::from_u128(id.parse()?);
        // SAFETY: resolve the same disposable class as the restricted child.
        unsafe {
            com::CoGetClassObject::<IUnknown>(&clsid, com::CLSCTX_LOCAL_SERVER, None)?;
        }
        println!("control resolved");
        return Ok(());
    }
    if std::env::args().any(|arg| arg == "--exact")
        && std::env::current_dir()?.ends_with("System32")
    {
        let check = || -> Result<()> {
            window::check_job()?;
            check_token()?;
            let mut input = String::new();
            io::stdin().read_line(&mut input)?;
            let (path, clsid, parent): (std::path::PathBuf, u128, u32) =
                serde_json::from_str(&input)?;
            assert_eq!(
                std::fs::read(&path).unwrap_err().kind(),
                io::ErrorKind::PermissionDenied
            );
            assert_eq!(
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&path)
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::PermissionDenied
            );
            assert_eq!(
                std::fs::File::create_new(path.with_extension("other"))
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::PermissionDenied
            );
            // SAFETY: requests only target this test's parent process.
            unsafe {
                ensure!(
                    proc::OpenProcess(proc::PROCESS_DUP_HANDLE, false, parent).is_err(),
                    "unexpected parent process access"
                );
            }
            let _apt = Apartment::bridge()?;
            let clsid = GUID::from_u128(clsid);
            // SAFETY: only query the disposable local class registered by this test.
            let result = unsafe {
                com::CoGetClassObject::<IUnknown>(&clsid, com::CLSCTX_LOCAL_SERVER, None)
            };
            let error = result.expect_err("unexpected local class access");
            ensure!(
                matches!(error.code(), REGDB_E_CLASSNOTREG | E_ACCESSDENIED),
                "unexpected COM error {error}"
            );
            Ok(())
        };
        match check() {
            Ok(()) => println!("isolated"),
            Err(error) => println!("failed: {error:#}"),
        }
        return Ok(());
    }
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("private");
    std::fs::write(&path, "fixture")?;
    let job = JobObject::create()?;
    window::confine(&job)?;
    // SAFETY: use the MTA so the test class can be resolved by another
    // process while this test thread waits for the child.
    let (clsid, cookie) = unsafe {
        com::CoInitializeEx(None, com::COINIT_MULTITHREADED).ok()?;
        let clsid = com::CoCreateGuid()?;
        let stream = com::StructuredStorage::CreateStreamOnHGlobal(Default::default(), true)?;
        let cookie = com::CoRegisterClassObject(
            &clsid,
            &stream,
            com::CLSCTX_LOCAL_SERVER,
            com::REGCLS_MULTIPLEUSE,
        )?;
        com::CoGetClassObject::<IUnknown>(&clsid, com::CLSCTX_LOCAL_SERVER, None)?;
        (clsid, cookie)
    };
    // A second process with the same COM security policy must see the
    // registration. The restricted process differs only in its OS sandbox.
    let control = std::process::Command::new(std::env::current_exe()?)
        .args(TEST.split_ascii_whitespace())
        .env(CONTROL, clsid.to_u128().to_string())
        .output()?;
    let stdout = String::from_utf8_lossy(&control.stdout);
    ensure!(
        control.status.success() && stdout.contains("control resolved"),
        "control failed {stdout} {}",
        String::from_utf8_lossy(&control.stderr)
    );
    let mut child = spawn(&job, &std::env::current_exe()?, TEST)?;
    writeln!(
        child.stdin.take().unwrap(),
        "{}",
        serde_json::to_string(&(&path, clsid.to_u128(), std::process::id()))?
    )?;
    let mut content = String::new();
    child.stdout.take().unwrap().read_to_string(&mut content)?;
    let mut code = 0;
    child.wait();
    unsafe {
        com::CoRevokeClassObject(cookie)?;
        com::CoUninitialize();
        proc::GetExitCodeProcess(raw(&child.process), &mut code)?;
    }
    assert!(
        code == 0 && content.contains("isolated"),
        "{code:#x} {content}"
    );
    assert_eq!(std::fs::read(&path)?, b"fixture");
    assert!(!path.with_extension("other").exists());
    Ok(())
}
