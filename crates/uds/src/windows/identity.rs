//! Compare the pipe peer and the current process without retaining process tokens.

use super::pipe::Side;
use crate::PeerIdentity;
use ash_utils_process::windows_security as security;
use std::io;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::FromRawHandle;
use std::os::windows::io::OwnedHandle;
use std::ptr;
use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::Security::GetTokenInformation;
use windows_sys::Win32::Security::TOKEN_ELEVATION;
use windows_sys::Win32::Security::TOKEN_QUERY;
use windows_sys::Win32::Security::TokenElevation;
use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Threading::GetCurrentProcess;
use windows_sys::Win32::System::Threading::OpenProcess;
use windows_sys::Win32::System::Threading::OpenProcessToken;
use windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION;

struct ProcessToken(OwnedHandle);

impl ProcessToken {
    fn query(process: HANDLE) -> io::Result<Self> {
        let mut result = ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut result) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(unsafe { OwnedHandle::from_raw_handle(result) }))
    }

    fn user(&self) -> io::Result<String> {
        security::token_user(self.0.as_raw_handle()).map_err(io::Error::other)
    }

    fn elevated(&self) -> io::Result<bool> {
        let mut result = TOKEN_ELEVATION::default();
        let mut written = 0;
        let size = size_of::<TOKEN_ELEVATION>() as u32;
        let ok = unsafe {
            GetTokenInformation(
                self.0.as_raw_handle(),
                TokenElevation,
                ptr::from_mut(&mut result).cast(),
                size,
                &mut written,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        if written != size {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "incomplete elevation information",
            ));
        }
        Ok(result.TokenIsElevated != 0)
    }
}

pub(super) fn owner() -> io::Result<String> {
    ProcessToken::query(unsafe { GetCurrentProcess() })?.user()
}

pub(super) fn inspect(pipe: HANDLE, side: Side) -> io::Result<PeerIdentity> {
    let lookup = match side {
        Side::Client => GetNamedPipeServerProcessId,
        Side::Server => GetNamedPipeClientProcessId,
    };
    let mut pid = 0;
    if unsafe { lookup(pipe, &mut pid) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return Err(io::Error::last_os_error());
    }
    let peer = unsafe { OwnedHandle::from_raw_handle(process) };
    let remote = ProcessToken::query(peer.as_raw_handle())?;
    let local = ProcessToken::query(unsafe { GetCurrentProcess() })?;
    Ok(PeerIdentity {
        same_user: remote.user()? == local.user()?,
        same_elevation: remote.elevated()? == local.elevated()?,
    })
}
