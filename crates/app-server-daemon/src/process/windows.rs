//! Launch, identify and terminate a managed backend using owned Windows handles.

use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::io::PipeReader;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::FromRawHandle;
use std::os::windows::io::OwnedHandle;
use std::os::windows::process::ExitStatusExt;
use std::process::Command;
use std::process::ExitStatus;
use std::ptr;
use windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER;
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::Foundation::HANDLE_FLAG_INHERIT;
use windows_sys::Win32::Foundation::SetHandleInformation;
use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
use windows_sys::Win32::System::Threading::CREATE_BREAKAWAY_FROM_JOB;
use windows_sys::Win32::System::Threading::CREATE_NEW_PROCESS_GROUP;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::Win32::System::Threading::CREATE_UNICODE_ENVIRONMENT;
use windows_sys::Win32::System::Threading::CreateProcessW;
use windows_sys::Win32::System::Threading::DeleteProcThreadAttributeList;
use windows_sys::Win32::System::Threading::EXTENDED_STARTUPINFO_PRESENT;
use windows_sys::Win32::System::Threading::GetExitCodeProcess;
use windows_sys::Win32::System::Threading::GetProcessTimes;
use windows_sys::Win32::System::Threading::INFINITE;
use windows_sys::Win32::System::Threading::InitializeProcThreadAttributeList;
use windows_sys::Win32::System::Threading::OpenProcess;
use windows_sys::Win32::System::Threading::PROC_THREAD_ATTRIBUTE_HANDLE_LIST;
use windows_sys::Win32::System::Threading::PROCESS_INFORMATION;
use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;
use windows_sys::Win32::System::Threading::PROCESS_SYNCHRONIZE;
use windows_sys::Win32::System::Threading::PROCESS_TERMINATE;
use windows_sys::Win32::System::Threading::STARTF_USESTDHANDLES;
use windows_sys::Win32::System::Threading::STARTUPINFOEXW;
use windows_sys::Win32::System::Threading::TerminateProcess;
use windows_sys::Win32::System::Threading::UpdateProcThreadAttribute;
use windows_sys::Win32::System::Threading::WaitForSingleObject;

pub(super) struct Process {
    handle: OwnedHandle,
    pid: u32,
}

fn append_wide(buffer: &mut Vec<u16>, value: &OsStr) -> io::Result<()> {
    let start = buffer.len();
    buffer.extend(value.encode_wide());
    if buffer[start..].contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "NUL in backend launch data",
        ));
    }
    Ok(())
}

fn command_line(command: &Command) -> io::Result<(Vec<u16>, Vec<u16>)> {
    let mut program = Vec::new();
    append_wide(&mut program, command.get_program())?;
    let mut line = vec![b'"' as u16];
    line.extend_from_slice(&program);
    line.push(b'"' as u16);
    program.push(0);
    // The backend takes a fixed --managed flag. Reject arguments requiring
    // Windows quoting if the internal launch contract changes.
    for arg in command.get_args() {
        if arg.is_empty()
            || arg
                .as_encoded_bytes()
                .iter()
                .any(|b| b.is_ascii_whitespace() || *b == b'"')
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid managed backend argument",
            ));
        }
        line.push(b' ' as u16);
        append_wide(&mut line, arg)?;
    }
    line.push(0);
    Ok((program, line))
}

fn environment_block(command: &Command) -> io::Result<Vec<u16>> {
    let mut environment = Vec::new();
    for (key, value) in command.get_envs() {
        let Some(value) = value else { continue };
        append_wide(&mut environment, key)?;
        environment.push(b'=' as u16);
        append_wide(&mut environment, value)?;
        environment.push(0);
    }
    if environment.is_empty() {
        environment.push(0);
    }
    environment.push(0);
    Ok(environment)
}

/// The carrier may inherit Chromium's listening sockets. A managed backend
/// outlives its desktop client, so only the proof input and logs can cross
/// this boundary. Stable Command::spawn cannot supply a handle list.
pub(super) fn spawn(
    command: &Command,
    proof: Option<PipeReader>,
    log: File,
) -> io::Result<Process> {
    let (program, mut line) = command_line(command)?;
    let environment = environment_block(command)?;
    // Restrictive ancestor jobs remain authoritative, including CLI terminals.
    let mut flags = CREATE_NEW_PROCESS_GROUP
        | CREATE_NO_WINDOW
        | CREATE_UNICODE_ENVIRONMENT
        | EXTENDED_STARTUPINFO_PRESENT;
    if ash_utils_process::JobObject::current_allows_breakaway()? {
        flags |= CREATE_BREAKAWAY_FROM_JOB;
    }
    let input = match proof {
        Some(reader) => OwnedHandle::from(reader),
        None => OwnedHandle::from(File::open("NUL")?),
    };
    let error_log = log.try_clone()?;
    let handles = [
        input.as_raw_handle(),
        log.as_raw_handle(),
        error_log.as_raw_handle(),
    ];
    for handle in handles {
        // SAFETY: these three handles are owned only for this launch and drop on all return paths.
        if unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
            return Err(io::Error::last_os_error());
        }
    }

    let mut bytes = 0;
    // SAFETY: the documented sizing call takes a null list and returns the required byte count.
    unsafe { InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut bytes) };
    if bytes == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
    let list = storage.as_mut_ptr().cast();
    // SAFETY: storage is pointer-aligned and covers the requested byte count.
    if unsafe { InitializeProcThreadAttributeList(list, 1, 0, &mut bytes) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: all-zero startup fields are unused unless set below. The attribute
    // storage, handle array, standard streams and UTF-16 buffers stay live until
    // CreateProcessW returns. The list is deleted before its storage is released.
    unsafe {
        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.StartupInfo.hStdInput = handles[0];
        startup.StartupInfo.hStdOutput = handles[1];
        startup.StartupInfo.hStdError = handles[2];
        startup.lpAttributeList = list;
        let mut info: PROCESS_INFORMATION = std::mem::zeroed();
        let result = UpdateProcThreadAttribute(
            list,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            handles.as_ptr().cast(),
            size_of_val(&handles),
            ptr::null_mut(),
            ptr::null_mut(),
        ) != 0
            && CreateProcessW(
                program.as_ptr(),
                line.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                1,
                flags,
                environment.as_ptr().cast(),
                ptr::null(),
                ptr::from_ref(&startup).cast(),
                &mut info,
            ) != 0;
        let error = (!result).then(io::Error::last_os_error);
        DeleteProcThreadAttributeList(list);
        if let Some(error) = error {
            return Err(error);
        }
        drop(OwnedHandle::from_raw_handle(info.hThread));
        Ok(Process {
            handle: OwnedHandle::from_raw_handle(info.hProcess),
            pid: info.dwProcessId,
        })
    }
}

impl Process {
    fn open(pid: u32, access: u32) -> io::Result<Option<Self>> {
        // SAFETY: OpenProcess accepts a PID and documented access flags; the returned handle is owned.
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                return Ok(None);
            }
            return Err(error);
        }
        // SAFETY: OpenProcess returned a non-null, newly owned handle.
        Ok(Some(Self {
            handle: unsafe { OwnedHandle::from_raw_handle(handle) },
            pid,
        }))
    }

    pub(super) fn id(&self) -> u32 {
        self.pid
    }

    fn exited(&self, timeout: u32) -> io::Result<bool> {
        // SAFETY: the handle is live and owned by self for the entire wait operation.
        match unsafe { WaitForSingleObject(self.handle.as_raw_handle(), timeout) } {
            WAIT_OBJECT_0 => Ok(true),
            WAIT_TIMEOUT => Ok(false),
            _ => Err(io::Error::last_os_error()),
        }
    }

    pub(super) fn try_wait(&self) -> io::Result<Option<ExitStatus>> {
        if !self.exited(0)? {
            return Ok(None);
        }
        self.exit_status().map(Some)
    }

    pub(super) fn wait(&mut self) -> io::Result<ExitStatus> {
        self.exited(INFINITE)?;
        self.exit_status()
    }

    fn exit_status(&self) -> io::Result<ExitStatus> {
        let mut code = 0;
        // SAFETY: the process is signaled and the output pointer is valid.
        if unsafe { GetExitCodeProcess(self.handle.as_raw_handle(), &mut code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(ExitStatus::from_raw(code))
    }

    pub(super) fn kill(&self) -> io::Result<()> {
        // SAFETY: the handle identifies the same process even if its PID is reused.
        if unsafe { TerminateProcess(self.handle.as_raw_handle(), 1) } == 0 {
            let error = io::Error::last_os_error();
            if !self.exited(0)? {
                return Err(error);
            }
        }
        Ok(())
    }

    fn start_identity(&self) -> io::Result<Option<String>> {
        if self.exited(0)? {
            return Ok(None);
        }
        let mut creation = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut exit = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut kernel = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut user = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        // SAFETY: all four output pointers refer to initialized FILETIME storage and the handle is open.
        if unsafe {
            GetProcessTimes(
                self.handle.as_raw_handle(),
                &mut creation,
                &mut exit,
                &mut kernel,
                &mut user,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let ticks = (u64::from(creation.dwHighDateTime) << 32) | u64::from(creation.dwLowDateTime);
        Ok(Some(format!("{ticks:016x}")))
    }
}

pub(super) fn start_identity(pid: u32) -> Result<Option<String>, String> {
    let Some(process) = Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE)
        .map_err(|error| error.to_string())?
    else {
        return Ok(None);
    };
    process.start_identity().map_err(|error| error.to_string())
}

pub(super) fn terminate(pid: u32, expected_start: &str) -> Result<(), String> {
    let Some(process) = Process::open(
        pid,
        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE,
    )
    .map_err(|error| error.to_string())?
    else {
        return Ok(());
    };
    match process
        .start_identity()
        .map_err(|error| error.to_string())?
    {
        None => return Ok(()),
        Some(actual) if actual == expected_start => {}
        Some(_) => return Err("refusing to terminate a reused or stale backend pid".into()),
    }
    process.kill().map_err(super::io_error)?;
    if !process.exited(5_000).map_err(super::io_error)? {
        return Err(format!("timed out waiting for backend {pid} to terminate"));
    }
    Ok(())
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
