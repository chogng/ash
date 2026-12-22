//! Create the native endpoint with a restricted primary token. No thread
//! impersonation or unrestricted process is used during initialization.
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use ash_utils_process::JobObject;
use ash_utils_process::windows_security as win;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::FromRawHandle;
use std::os::windows::io::OwnedHandle;
use std::path::Path;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Foundation::HANDLE_FLAG_INHERIT;
use windows::Win32::Foundation::SetHandleInformation;
use windows::Win32::Foundation::WAIT_OBJECT_0;
use windows::Win32::Security as sec;
use windows::Win32::System::SystemServices::SE_GROUP_INTEGRITY;
use windows::Win32::System::Threading as proc;
use windows::core::HSTRING;
use windows::core::PWSTR;

fn raw(handle: &impl AsRawHandle) -> HANDLE {
    HANDLE(handle.as_raw_handle())
}

fn current_token(access: sec::TOKEN_ACCESS_MASK) -> Result<OwnedHandle> {
    let mut token = HANDLE::default();
    // SAFETY: a successful OpenProcessToken returns a new owned handle.
    unsafe {
        proc::OpenProcessToken(proc::GetCurrentProcess(), access, &mut token)?;
        Ok(OwnedHandle::from_raw_handle(token.0))
    }
}

#[derive(Default)]
struct Sid([u32; 20]);

impl Sid {
    fn init(&mut self, kind: sec::WELL_KNOWN_SID_TYPE) -> Result<sec::SID_AND_ATTRIBUTES> {
        let sid = sec::PSID(self.0.as_mut_ptr().cast());
        let mut size = size_of_val(&self.0) as u32;
        // SAFETY: caller retains the aligned buffer until the token operation completes.
        unsafe { sec::CreateWellKnownSid(kind, None, Some(sid), &mut size)? };
        Ok(sec::SID_AND_ATTRIBUTES {
            Sid: sid,
            Attributes: 0,
        })
    }
}

fn restricted(descriptor: sec::PSECURITY_DESCRIPTOR, private: &win::Local) -> Result<OwnedHandle> {
    let parent = current_token(
        sec::TOKEN_QUERY
            | sec::TOKEN_DUPLICATE
            | sec::TOKEN_ADJUST_DEFAULT
            | sec::TOKEN_ASSIGN_PRIMARY,
    )?;
    let mut logon = [0usize; 32];
    let mut length = 0;
    let mut world = Sid::default();
    let mut builtin = Sid::default();
    let mut rc = Sid::default();
    let mut low = Sid::default();
    // SAFETY: TokenLogonSid returns exactly one TOKEN_GROUPS entry including
    // the SID inside the aligned buffer. All SID storage outlives the calls.
    unsafe {
        sec::GetTokenInformation(
            raw(&parent),
            sec::TokenLogonSid,
            Some(logon.as_mut_ptr().cast()),
            size_of_val(&logon) as u32,
            &mut length,
        )?;
        let groups = &*logon.as_ptr().cast::<sec::TOKEN_GROUPS>();
        ensure!(groups.GroupCount == 1, "missing logon SID");
        // Full (read and write) restriction, independent of the additional
        // AppContainer check. System DLLs, KsecDD and COM need the standard
        // groups below. Never include the interactive user's account SID.
        let sids = [
            sec::SID_AND_ATTRIBUTES {
                Sid: groups.Groups[0].Sid,
                Attributes: 0,
            },
            world.init(sec::WinWorldSid)?,
            builtin.init(sec::WinBuiltinUsersSid)?,
            rc.init(sec::WinRestrictedCodeSid)?,
            sec::SID_AND_ATTRIBUTES {
                Sid: sec::PSID(private.as_ptr()),
                Attributes: 0,
            },
        ];
        let mut token = HANDLE::default();
        sec::CreateRestrictedToken(
            raw(&parent),
            sec::DISABLE_MAX_PRIVILEGE,
            None,
            None,
            Some(&sids),
            &mut token,
        )?;
        let token = OwnedHandle::from_raw_handle(token.0);
        let mut dacl = sec::TOKEN_DEFAULT_DACL::default();
        let mut present = windows::core::BOOL::default();
        let mut defaulted = windows::core::BOOL::default();
        sec::GetSecurityDescriptorDacl(
            descriptor,
            &mut present,
            &mut dacl.DefaultDacl,
            &mut defaulted,
        )?;
        ensure!(
            present.as_bool() && !dacl.DefaultDacl.is_null(),
            "missing DACL"
        );
        sec::SetTokenInformation(
            raw(&token),
            sec::TokenDefaultDacl,
            std::ptr::from_ref(&dacl).cast(),
            size_of_val(&dacl) as u32,
        )?;
        let mut label = sec::TOKEN_MANDATORY_LABEL {
            Label: low.init(sec::WinLowLabelSid)?,
        };
        label.Label.Attributes = SE_GROUP_INTEGRITY as u32;
        sec::SetTokenInformation(
            raw(&token),
            sec::TokenIntegrityLevel,
            std::ptr::from_ref(&label).cast(),
            size_of_val(&label) as u32 + sec::GetLengthSid(label.Label.Sid),
        )
        .context("set low integrity")?;
        Ok(token)
    }
}

struct Attributes {
    list: proc::LPPROC_THREAD_ATTRIBUTE_LIST,
    _storage: Vec<usize>,
}

impl Attributes {
    fn new(count: u32) -> Result<Self> {
        let mut size = 0;
        // SAFETY: the first call only sizes the aligned allocation, which
        // does not move while the list is in use.
        unsafe {
            let _ = proc::InitializeProcThreadAttributeList(None, count, None, &mut size);
            ensure!(size > 0, "missing process attribute list size");
            let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
            let list = proc::LPPROC_THREAD_ATTRIBUTE_LIST(storage.as_mut_ptr().cast());
            proc::InitializeProcThreadAttributeList(Some(list), count, None, &mut size)?;
            Ok(Self {
                list,
                _storage: storage,
            })
        }
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: the initialized list is released before its storage.
        unsafe { proc::DeleteProcThreadAttributeList(self.list) };
    }
}

struct Profile(HSTRING);

impl Drop for Profile {
    fn drop(&mut self) {
        // SAFETY: this random name belongs exclusively to this launch.
        unsafe {
            let _ = sec::Isolation::DeleteAppContainerProfile(&self.0);
        }
    }
}

struct PackageSid(sec::PSID);

impl Drop for PackageSid {
    fn drop(&mut self) {
        // SAFETY: CreateAppContainerProfile allocated this SID with AllocateAndInitializeSid.
        unsafe {
            sec::FreeSid(self.0);
        }
    }
}

pub struct Child {
    pub stdin: Option<io::PipeWriter>,
    pub stdout: Option<io::PipeReader>,
    process: OwnedHandle,
    _desktop: win::Desktop,
    _profile: Profile,
}

pub(super) fn check_token() -> Result<()> {
    let token = current_token(sec::TOKEN_QUERY)?;
    let mut buf = [0usize; 32];
    let mut len = 0;
    // SAFETY: all queries use aligned storage and fail closed on oversize
    // results. Each view is consumed before the next query overwrites it.
    unsafe {
        sec::IsTokenRestricted(raw(&token))?;
        for (class, expected) in [(sec::TokenIsAppContainer, 1), (sec::TokenCapabilities, 0)] {
            sec::GetTokenInformation(
                raw(&token),
                class,
                Some(buf.as_mut_ptr().cast()),
                size_of_val(&buf) as u32,
                &mut len,
            )?;
            ensure!(
                len >= 4 && buf[0] as u32 == expected,
                "unexpected desktop container"
            );
        }
        sec::GetTokenInformation(
            raw(&token),
            sec::TokenIntegrityLevel,
            Some(buf.as_mut_ptr().cast()),
            size_of_val(&buf) as u32,
            &mut len,
        )?;
        let label = &*buf.as_ptr().cast::<sec::TOKEN_MANDATORY_LABEL>();
        ensure!(
            sec::IsWellKnownSid(label.Label.Sid, sec::WinLowLabelSid).as_bool(),
            "unexpected desktop integrity"
        );
    }
    Ok(())
}

impl Child {
    pub(super) fn finish(&mut self) -> bool {
        // EOF lets the bridge drop the pinned document and leave its STA.
        // Never wait for an attachment or a blocked sender to release the pipe.
        if self.stdin.take().is_none() {
            return false;
        }
        // SAFETY: the process handle remains owned throughout this bounded wait.
        unsafe { proc::WaitForSingleObject(raw(&self.process), 200) == WAIT_OBJECT_0 }
    }

    pub(super) fn wait(&self) {
        // SAFETY: only used after termination of this process's job.
        unsafe {
            proc::WaitForSingleObject(raw(&self.process), 5000);
        }
    }
}

pub(super) fn spawn(job: &JobObject, host: &Path, role: &'static str) -> Result<Child> {
    let owner = win::current_user().map_err(anyhow::Error::msg)?;
    let nonce = win::random_hex(16).map_err(anyhow::Error::msg)?;
    let name = HSTRING::from(format!("Ash.Desktop.{nonce}"));
    // SAFETY: no network, general file, registry, or other capabilities.
    let sid = PackageSid(unsafe {
        sec::Isolation::CreateAppContainerProfile(&name, &name, &name, None)?
    });
    let profile = Profile(name);
    // SAFETY: the returned SID is valid until PackageSid is dropped.
    let app = unsafe { win::sid_text(sid.0.0) }.map_err(anyhow::Error::msg)?;
    let mut private = String::from("S-1-5-21");
    for part in win::random_hex(16)
        .map_err(anyhow::Error::msg)?
        .as_bytes()
        .chunks_exact(8)
    {
        let id = u32::from_str_radix(std::str::from_utf8(part)?, 16)?;
        private.push_str(&format!("-{id}"));
    }
    let desktop = win::Desktop::new(&owner, &private, &app).map_err(anyhow::Error::msg)?;
    let mut desktop_name = win::wide(&desktop.name);
    let sd = win::descriptor(&format!(
        "D:P(A;;GA;;;SY)(A;;GA;;;{owner})(A;;GA;;;{private})(A;;GA;;;{app})"
    ))
    .map_err(anyhow::Error::msg)?;
    let private = win::sid(&private).map_err(anyhow::Error::msg)?;
    let descriptor = sec::PSECURITY_DESCRIPTOR(sd.as_ptr());
    let security = sec::SECURITY_ATTRIBUTES {
        nLength: size_of::<sec::SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.as_ptr(),
        ..Default::default()
    };
    let token = restricted(descriptor, &private).context("create bridge token")?;
    let (input, stdin) = io::pipe()?;
    let (stdout, output) = io::pipe()?;
    let error = std::fs::File::options().write(true).open("NUL")?;
    let handles = [raw(&input), raw(&output), raw(&error)];
    let jobs = [raw(job)];
    let caps = sec::SECURITY_CAPABILITIES {
        AppContainerSid: sid.0,
        ..Default::default()
    };
    let attrs = Attributes::new(3)?;
    let system = std::env::var("SystemRoot")?;
    let cwd = HSTRING::from(format!(r"{system}\System32"));
    let environment: Vec<_> = format!(
        "LOCALAPPDATA={}\0SystemRoot={system}\0WINDIR={system}\0\0",
        std::env::var("LOCALAPPDATA")?
    )
    .encode_utf16()
    .collect();
    let exe = HSTRING::from(host.as_os_str());
    let mut command = vec![b'"' as u16];
    command.extend(host.as_os_str().encode_wide());
    command.extend(format!("\" {role}\0").encode_utf16());
    let info = proc::STARTUPINFOEXW {
        StartupInfo: proc::STARTUPINFOW {
            cb: size_of::<proc::STARTUPINFOEXW>() as u32,
            dwFlags: proc::STARTF_USESTDHANDLES,
            lpDesktop: PWSTR(desktop_name.as_mut_ptr()),
            hStdInput: handles[0],
            hStdOutput: handles[1],
            hStdError: handles[2],
            ..Default::default()
        },
        lpAttributeList: attrs.list,
    };
    let mut result = proc::PROCESS_INFORMATION::default();
    // SAFETY: only these three disposable handles are inheritable. Every
    // attribute points to local storage retained through CreateProcessAsUserW.
    unsafe {
        for handle in handles {
            SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT)?;
        }
        for (key, ptr, size) in [
            (
                proc::PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                handles.as_ptr().cast(),
                size_of_val(&handles),
            ),
            (
                proc::PROC_THREAD_ATTRIBUTE_JOB_LIST,
                jobs.as_ptr().cast(),
                size_of_val(&jobs),
            ),
            (
                proc::PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                std::ptr::from_ref(&caps).cast(),
                size_of_val(&caps),
            ),
        ] {
            proc::UpdateProcThreadAttribute(
                attrs.list,
                0,
                key as usize,
                Some(ptr),
                size,
                None,
                None,
            )?;
        }
        proc::CreateProcessAsUserW(
            Some(raw(&token)),
            &exe,
            Some(PWSTR(command.as_mut_ptr())),
            Some(&security),
            Some(&security),
            true,
            proc::CREATE_NO_WINDOW
                | proc::CREATE_UNICODE_ENVIRONMENT
                | proc::EXTENDED_STARTUPINFO_PRESENT,
            Some(environment.as_ptr().cast()),
            &cwd,
            &info.StartupInfo,
            &mut result,
        )
        .context("create restricted bridge")?;
        let process = OwnedHandle::from_raw_handle(result.hProcess.0);
        let _thread = OwnedHandle::from_raw_handle(result.hThread.0);
        Ok(Child {
            _profile: profile,
            _desktop: desktop,
            stdin: Some(stdin),
            stdout: Some(stdout),
            process,
        })
    }
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod tests;
