use super::*;
use std::process::Command;
use windows::core::PCWSTR;
use windows::core::w;

#[test]
fn job_denies_external_user_handles_before_user_code_runs() -> Result<()> {
    const PARAM: &str = "ASH_TEST_UI_JOB_HANDLES";
    if let Ok(handles) = std::env::var(PARAM) {
        check_job()?;
        let (first, second) = handles.split_once(',').unwrap();
        let first = HWND(first.parse::<isize>()? as _);
        let second = HWND(second.parse::<isize>()? as _);
        // SAFETY: IsWindow only tests validity of the two parent-owned handles.
        unsafe {
            assert!(!ui::IsWindow(Some(first)).as_bool());
            assert!(!ui::IsWindow(Some(second)).as_bool());
        }
        return Ok(());
    }
    // Use two hidden windows owned by this test, never a user's application.
    let create = || unsafe {
        ui::CreateWindowExW(
            Default::default(),
            w!("STATIC"),
            PCWSTR::null(),
            ui::WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            None,
            None,
        )
    };
    let first = create()?;
    let second = create()?;
    let job = JobObject::create()?;
    confine(&job)?;
    let mut child = Command::new(std::env::current_exe()?);
    child
        .args([
            "--exact",
            "window::tests::job_denies_external_user_handles_before_user_code_runs",
            "--nocapture",
        ])
        .env(PARAM, format!("{},{}", first.0 as isize, second.0 as isize));
    let status = job.spawn_contained_std(&mut child)?.wait()?;
    // SAFETY: release both hidden windows on their creator thread.
    unsafe {
        ui::DestroyWindow(first)?;
        ui::DestroyWindow(second)?;
    }
    assert!(status.success());
    Ok(())
}
