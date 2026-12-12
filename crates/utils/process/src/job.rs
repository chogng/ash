//! Windows process trees. A single lock orders launch, explicit termination,
//! and release after normal exit. Only the owning phase accepts new children.

use std::io;
use std::os::windows::io::AsHandle;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::BorrowedHandle;
use std::os::windows::io::FromRawHandle;
use std::os::windows::io::OwnedHandle;
use std::os::windows::io::RawHandle;
use std::os::windows::process::CommandExt;
use std::ptr;
use std::sync::Mutex;
use std::sync::MutexGuard;
use winapi::shared::ntdef::HANDLE;
use winapi::um::jobapi::IsProcessInJob;
use winapi::um::jobapi2 as api;
use winapi::um::processthreadsapi;
use winapi::um::winbase;
use winapi::um::winnt;

#[cfg(test)]
#[path = "job_tests.rs"]
mod tests;

#[derive(Debug, PartialEq)]
enum Phase {
    Owning,
    Released,
    Terminated,
}

#[derive(Debug)]
pub struct JobObject {
    job: OwnedHandle,
    phase: Mutex<Phase>,
}

const LAUNCH_FLAGS: u32 = winbase::CREATE_SUSPENDED | winbase::CREATE_NO_WINDOW;

impl JobObject {
    pub fn create() -> io::Result<Self> {
        // SAFETY: null attributes create a non-inheritable, unnamed Job.
        let raw = unsafe { api::CreateJobObjectW(ptr::null_mut(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let owner = Self {
            // SAFETY: ownership of the new handle transfers here exactly once.
            job: unsafe { OwnedHandle::from_raw_handle(raw.cast()) },
            phase: Mutex::new(Phase::Owning),
        };
        owner.limits(winnt::JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)?;
        Ok(owner)
    }

    /// Only explicit breakaway permission warrants adding CREATE_BREAKAWAY_FROM_JOB.
    pub fn current_allows_breakaway() -> io::Result<bool> {
        let mut member = 0;
        // SAFETY: the current process pseudo-handle is valid for this query.
        checked(unsafe {
            IsProcessInJob(
                processthreadsapi::GetCurrentProcess(),
                ptr::null_mut(),
                &mut member,
            )
        })?;
        if member == 0 {
            return Ok(false);
        }
        let mut data =
            std::mem::MaybeUninit::<winnt::JOBOBJECT_EXTENDED_LIMIT_INFORMATION>::uninit();
        // SAFETY: a null job queries the current process's job. The output
        // buffer matches the requested class and is read only on success.
        checked(unsafe {
            api::QueryInformationJobObject(
                ptr::null_mut(),
                winnt::JobObjectExtendedLimitInformation,
                data.as_mut_ptr().cast(),
                size_of_val(&data) as u32,
                ptr::null_mut(),
            )
        })?;
        let flags = unsafe { data.assume_init() }
            .BasicLimitInformation
            .LimitFlags;
        Ok(flags & winnt::JOB_OBJECT_LIMIT_BREAKAWAY_OK != 0)
    }

    fn limits(&self, flags: u32) -> io::Result<()> {
        // SAFETY: this record contains only integers and pointers. Every quota
        // other than the requested lifetime flags is left disabled.
        let mut data: winnt::JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        data.BasicLimitInformation.LimitFlags = flags;
        checked(unsafe {
            api::SetInformationJobObject(
                self.as_raw_handle().cast(),
                winnt::JobObjectExtendedLimitInformation,
                ptr::from_mut(&mut data).cast(),
                size_of_val(&data) as u32,
            )
        })
    }

    fn lock(&self) -> io::Result<MutexGuard<'_, Phase>> {
        self.phase
            .lock()
            .map_err(|_| io::Error::other("Windows job state unavailable"))
    }

    pub fn spawn_contained_std(
        &self,
        command: &mut std::process::Command,
    ) -> io::Result<std::process::Child> {
        self.launch(|| {
            let child = command.creation_flags(LAUNCH_FLAGS).spawn()?;
            let handle = child.as_raw_handle();
            Ok((child, handle))
        })
    }

    pub fn spawn_contained(
        &self,
        command: &mut tokio::process::Command,
    ) -> io::Result<tokio::process::Child> {
        self.launch(|| {
            let mut child = command.creation_flags(LAUNCH_FLAGS).spawn()?;
            let Some(handle) = child.raw_handle() else {
                let _ = child.start_kill();
                return Err(io::Error::other("missing suspended process handle"));
            };
            Ok((child, handle))
        })
    }

    fn launch<C>(&self, spawn: impl FnOnce() -> io::Result<(C, RawHandle)>) -> io::Result<C> {
        let phase = self.lock()?;
        if *phase != Phase::Owning {
            return Err(io::Error::other(
                "Windows job no longer accepts child processes",
            ));
        }
        let (child, handle) = spawn()?;
        let process = handle.cast();
        // SAFETY: both handles remain owned for the whole operation, and the
        // launch closures always create a suspended process.
        let result =
            checked(unsafe { api::AssignProcessToJobObject(self.as_raw_handle().cast(), process) })
                .and_then(|()| resume(process));
        if let Err(reason) = result {
            // Failure to assign leaves the child outside the job, so closing
            // the job alone would leak the suspended process.
            unsafe {
                if processthreadsapi::TerminateProcess(process, 1) != 0 {
                    winapi::um::synchapi::WaitForSingleObject(process, winbase::INFINITE);
                }
            }
            return Err(reason);
        }
        Ok(child)
    }

    /// Natural completion transfers responsibility for any remaining descendants.
    /// A later drop or stale terminal cancellation cannot take them back.
    pub fn preserve_descendants(&self) -> io::Result<()> {
        let mut phase = self.lock()?;
        if *phase == Phase::Owning {
            self.limits(0)?;
            *phase = Phase::Released;
        }
        Ok(())
    }

    pub fn terminate(&self) -> io::Result<()> {
        let mut phase = self.lock()?;
        if *phase == Phase::Owning {
            // SAFETY: the handle stays live until this method returns.
            checked(unsafe { api::TerminateJobObject(self.as_raw_handle().cast(), 1) })?;
            *phase = Phase::Terminated;
        }
        Ok(())
    }
}

fn checked(success: i32) -> io::Result<()> {
    if success == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn resume(process: HANDLE) -> io::Result<()> {
    // Both stable Rust child types expose the process handle. Neither exposes
    // the original primary thread handle needed by ResumeThread.
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtResumeProcess(process: HANDLE) -> i32;
        fn RtlNtStatusToDosError(status: i32) -> u32;
    }
    // SAFETY: called only while launch holds an assigned suspended child.
    let status = unsafe { NtResumeProcess(process) };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    Ok(())
}

impl AsHandle for JobObject {
    fn as_handle(&self) -> BorrowedHandle<'_> {
        self.job.as_handle()
    }
}

impl AsRawHandle for JobObject {
    fn as_raw_handle(&self) -> RawHandle {
        self.job.as_raw_handle()
    }
}
