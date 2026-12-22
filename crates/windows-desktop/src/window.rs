//! USER handles are deny-by-default for the entire lifetime of this job.
use anyhow::Result;
use anyhow::ensure;
use ash_utils_process::JobObject;
use std::os::windows::io::AsRawHandle;
use std::ptr;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Foundation::HWND;
use windows::Win32::Foundation::LPARAM;
use windows::Win32::System::JobObjects as job;
use windows::Win32::UI::WindowsAndMessaging as ui;
use windows::core::BOOL;

// Even the authorized application's HWND stays outside the bridge.
fn restrictions() -> job::JOB_OBJECT_UILIMIT {
    job::JOB_OBJECT_UILIMIT_GLOBALATOMS
        | job::JOB_OBJECT_UILIMIT_HANDLES
        | job::JOB_OBJECT_UILIMIT_DESKTOP
        | job::JOB_OBJECT_UILIMIT_DISPLAYSETTINGS
        | job::JOB_OBJECT_UILIMIT_EXITWINDOWS
        | job::JOB_OBJECT_UILIMIT_READCLIPBOARD
        | job::JOB_OBJECT_UILIMIT_WRITECLIPBOARD
        | job::JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS
}

const LIFETIME: job::JOB_OBJECT_LIMIT = job::JOB_OBJECT_LIMIT(
    job::JOB_OBJECT_LIMIT_ACTIVE_PROCESS.0 | job::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.0,
);

pub(super) fn check_job() -> Result<()> {
    let mut quota = job::JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    let mut limits = job::JOBOBJECT_BASIC_UI_RESTRICTIONS::default();
    // SAFETY: query the current job into matching sized structures.
    unsafe {
        job::QueryInformationJobObject(
            None,
            job::JobObjectExtendedLimitInformation,
            ptr::from_mut(&mut quota).cast(),
            size_of_val(&quota) as u32,
            None,
        )?;
        job::QueryInformationJobObject(
            None,
            job::JobObjectBasicUIRestrictions,
            ptr::from_mut(&mut limits).cast(),
            size_of_val(&limits) as u32,
            None,
        )?;
    }
    ensure!(
        limits.UIRestrictionsClass.contains(restrictions())
            && quota.BasicLimitInformation.ActiveProcessLimit == 1
            && quota.BasicLimitInformation.LimitFlags.contains(LIFETIME),
        "unrestricted desktop bridge"
    );
    Ok(())
}

pub(super) fn owned(hwnd: HWND, pid: u32) -> bool {
    let mut owner = 0;
    // SAFETY: invalidated windows return zero, never a grant.
    unsafe { ui::GetWindowThreadProcessId(hwnd, Some(&mut owner)) != 0 && owner == pid }
}

pub(super) fn locate(pid: u32, class: &str) -> Result<HWND> {
    struct Search<'a> {
        pid: u32,
        class: &'a str,
        found: HWND,
    }
    unsafe extern "system" fn child(window: HWND, data: LPARAM) -> BOOL {
        // SAFETY: both callbacks are synchronous and use the stack search below.
        let search = unsafe { &mut *(data.0 as *mut Search<'_>) };
        if owned(window, search.pid) {
            let mut buf = [0u16; 256];
            let len = unsafe { ui::GetClassNameW(window, &mut buf) };
            if len > 0
                && buf[..len as usize]
                    .iter()
                    .copied()
                    .eq(search.class.encode_utf16())
            {
                search.found = window;
                return false.into();
            }
        }
        true.into()
    }
    unsafe extern "system" fn parent(window: HWND, data: LPARAM) -> BOOL {
        // SAFETY: do not retain a reference across the nested enumeration.
        let search = data.0 as *mut Search<'_>;
        unsafe {
            if (*search).found.0.is_null() && owned(window, (*search).pid) {
                let _ = ui::EnumChildWindows(Some(window), Some(child), data);
            }
        }
        true.into()
    }
    let mut search = Search {
        pid,
        class,
        found: HWND::default(),
    };
    // SAFETY: search stays live through the synchronous enumeration.
    unsafe {
        ui::EnumWindows(Some(parent), LPARAM(ptr::from_mut(&mut search) as isize))?;
    }
    ensure!(owned(search.found, pid), "no verified native window");
    Ok(search.found)
}

pub(super) fn confine(job: &JobObject) -> Result<()> {
    let handle = HANDLE(job.as_raw_handle());
    let limits = job::JOBOBJECT_BASIC_UI_RESTRICTIONS {
        UIRestrictionsClass: restrictions(),
    };
    let mut quota = job::JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    quota.BasicLimitInformation.LimitFlags = LIFETIME;
    quota.BasicLimitInformation.ActiveProcessLimit = 1;
    // SAFETY: no process has joined this job. Use matching information classes.
    unsafe {
        job::SetInformationJobObject(
            handle,
            job::JobObjectBasicUIRestrictions,
            ptr::from_ref(&limits).cast(),
            size_of_val(&limits) as u32,
        )?;
        job::SetInformationJobObject(
            handle,
            job::JobObjectExtendedLimitInformation,
            ptr::from_ref(&quota).cast(),
            size_of_val(&quota) as u32,
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "window_tests.rs"]
mod tests;
