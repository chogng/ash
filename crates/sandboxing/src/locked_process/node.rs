//! Host-controlled bootstrap for the managed Node interpreter.
use super::WindowsProcess;
use super::app_container::AppContainer;
use super::checked;
use super::raw;
use crate::ResolvedFileSystem;
use crate::SandboxCommand;
use ash_utils_process::windows_security as win;
use std::ffi::OsString;
use std::io;
use std::io::Read;
use std::io::Write;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::OwnedHandle;
use std::path::Path;
use std::ptr::null_mut;
use std::time::Duration;
use std::time::Instant;
use windows_sys::Win32::Foundation::ERROR_NO_TOKEN;
use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::Foundation::WAIT_TIMEOUT;
use windows_sys::Win32::Security::DACL_SECURITY_INFORMATION;
use windows_sys::Win32::Security::SetKernelObjectSecurity;
use windows_sys::Win32::Security::TOKEN_QUERY;
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::System::Threading::OpenThreadToken;
use windows_sys::Win32::System::Threading::SetThreadToken;
use windows_sys::Win32::System::Threading::WaitForSingleObject;

// Never let the loader or Node interpret plugin environment variables before
// the gate. Arguments after -- are data, including values resembling switches.
// Synchronous one-byte IO leaves the rest of the pipes untouched for MCP.
const BOOTSTRAP: &str = r#"
const fs = require('node:fs');
const gate = Buffer.alloc(1);
fs.writeSync(1, 'R');
if (fs.readSync(0, gate, 0, 1, null) !== 1 || gate[0] !== 1) process.exit(1);
const [cwd] = process.argv.splice(1, 1);
process.chdir(cwd);
const vars = Object.entries(process.env).filter(([key]) => key.startsWith('ASH_DEFER_'));
for (const [key] of vars) delete process.env[key];
for (const [key, value] of vars) process.env[key.slice('ASH_DEFER_'.length)] = value;
process.execArgv.length = 0;
require('node:module').runMain();
"#;

pub(super) struct Bootstrap<'a> {
    pub(super) command: SandboxCommand,
    pub(super) environment: Vec<(String, String)>,
    pub(super) interpreter: &'a Path,
}

impl<'a> Bootstrap<'a> {
    pub(super) fn new(
        command: &SandboxCommand,
        files: &'a ResolvedFileSystem,
        environment: &[(String, String)],
    ) -> io::Result<Self> {
        let program = Path::new(command.program()).canonicalize()?;
        let interpreter = files
            .readonly_paths()
            .iter()
            .find(|root| {
                root.canonicalize()
                    .is_ok_and(|path| program.starts_with(&path))
            })
            .ok_or_else(|| io::Error::other("Missing read-only Node distribution"))?;
        let [flag, entry, args @ ..] = command.arguments() else {
            return Err(io::Error::other("Missing managed Node entrypoint"));
        };
        let canonical = Path::new(entry).canonicalize()?;
        if flag != "--no-global-search-paths"
            || !Path::new(entry).is_absolute()
            || !files.readonly_paths().iter().any(|root| {
                root != interpreter
                    && root
                        .canonicalize()
                        .is_ok_and(|root| canonical.starts_with(root))
            })
        {
            return Err(io::Error::other("Invalid Node entrypoint"));
        }
        let mut vars = vec![];
        for (key, value) in environment {
            if key.is_empty() {
                return Err(io::Error::other("Empty environment key"));
            }
            match key.to_ascii_uppercase().as_str() {
                "SYSTEMROOT" | "LOCALAPPDATA" => continue,
                "NODE_OPTIONS" | "NODE_PATH" if !value.is_empty() => {
                    return Err(io::Error::other("Invalid Node environment"));
                }
                _ => {}
            }
            vars.push((format!("ASH_DEFER_{key}"), value.clone()));
        }
        let cwd = Path::new(command.program())
            .parent()
            .ok_or_else(|| io::Error::other("Missing Node directory"))?;
        // Keep Node permissions as a second layer. The package and data roots
        // are not visible yet, so Node cannot infer directory grants by stat.
        let mut flags: Vec<OsString> = vec!["--permission".into()];
        for root in files.readonly_paths().iter().chain(files.readwrite_paths()) {
            let path = root
                .to_str()
                .filter(|path| !path.contains('*'))
                .ok_or_else(|| io::Error::other("Invalid Node grant path"))?;
            for access in ["read", "write"] {
                if access == "write" && !files.allows_write(root) {
                    continue;
                }
                flags.push(format!("--allow-fs-{access}={path}").into());
                flags.push(format!(r"--allow-fs-{access}={path}\*").into());
            }
        }
        // All roots reject reparse points. Avoid Node walking inaccessible
        // ancestors of the granted directories up to the volume root.
        flags.extend(
            [
                "--no-global-search-paths",
                "--preserve-symlinks",
                "--preserve-symlinks-main",
                "--eval",
                BOOTSTRAP,
                "--",
            ]
            .map(OsString::from),
        );
        flags.push(command.working_directory().as_os_str().to_owned());
        flags.push(entry.clone());
        flags.extend_from_slice(args);
        Ok(Self {
            command: SandboxCommand::new(command.program(), flags, cwd),
            environment: vars,
            interpreter,
        })
    }
}

// CryptAcquireContext queries the current thread token. Grant TOKEN_QUERY
// only: a duplicate or impersonation handle must not survive the handshake.
pub(super) fn startup_token(
    container: &AppContainer,
    initial: &OwnedHandle,
    owner: &str,
    identity: &str,
) -> io::Result<OwnedHandle> {
    let startup = container.startup_token(initial)?;
    let dacl = win::descriptor(&format!(
        "D:P(A;;GA;;;SY)(A;;{TOKEN_QUERY:#x};;;{owner})(A;;{TOKEN_QUERY:#x};;;{identity})"
    ))
    .map_err(io::Error::other)?;
    // SAFETY: the token and security descriptor are owned through the call.
    unsafe {
        checked(SetKernelObjectSecurity(
            raw(&startup),
            DACL_SECURITY_INFORMATION,
            dacl.as_ptr(),
        ))?;
    }
    Ok(startup)
}

pub(super) fn lock_down(child: &mut WindowsProcess, thread: &OwnedHandle) -> io::Result<()> {
    let stdout = child
        .stdout
        .as_mut()
        .ok_or_else(|| io::Error::other("Missing Node stdout"))?;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let mut available = 0;
        // SAFETY: both handles stay live and the pipe has a single reader.
        unsafe {
            if PeekNamedPipe(
                stdout.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut available,
                null_mut(),
            ) != 0
                && available > 0
            {
                break;
            }
            match WaitForSingleObject(raw(&child.process), 5) {
                WAIT_OBJECT_0 => {
                    let mut status = 0;
                    checked(super::GetExitCodeProcess(raw(&child.process), &mut status))?;
                    return Err(io::Error::other(format!(
                        "Node failed to initialize ({status:#x})"
                    )));
                }
                WAIT_TIMEOUT if Instant::now() < deadline => {}
                WAIT_TIMEOUT => return Err(io::ErrorKind::TimedOut.into()),
                _ => return Err(io::Error::last_os_error()),
            }
        }
    }
    let mut ready = [0];
    stdout.read_exact(&mut ready)?;
    if ready != *b"R" {
        return Err(io::Error::other("Invalid Node initialization response"));
    }
    // SAFETY: this is the original thread of the suspended launch. Its
    // trusted bootstrap cannot pass the blocking read until release().
    unsafe {
        checked(SetThreadToken(&raw(thread), null_mut()))?;
        let mut token = null_mut();
        if OpenThreadToken(raw(thread), TOKEN_QUERY, 1, &mut token) != 0 {
            drop(super::owned(token));
            return Err(io::Error::other("Node startup token still active"));
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_NO_TOKEN as i32) {
            return Err(error);
        }
    }
    Ok(())
}

pub(super) fn release(child: &mut WindowsProcess) -> io::Result<()> {
    child
        .stdin
        .as_mut()
        .ok_or_else(|| io::Error::other("Missing Node stdin"))?
        .write_all(&[1])
}
