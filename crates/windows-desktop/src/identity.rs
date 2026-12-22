//! Resolve machine registration and a single live, signed image in this session.
//! A ProgID or an identically named window is never sufficient.
use super::Target;
use anyhow::Result;
use anyhow::bail;
use anyhow::ensure;
use std::fs::File;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::io::FromRawHandle;
use std::os::windows::io::OwnedHandle;
use std::path::Path;
use std::ptr;
use windows::Win32::Foundation::ERROR_NO_MORE_FILES;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Foundation::HWND;
use windows::Win32::Foundation::WAIT_TIMEOUT;
use windows::Win32::Security::Cryptography::CERT_NAME_RDN_TYPE;
use windows::Win32::Security::Cryptography::CERT_NAME_STR_REVERSE_FLAG;
use windows::Win32::Security::Cryptography::CERT_X500_NAME_STR;
use windows::Win32::Security::Cryptography::CertGetNameStringW;
use windows::Win32::Security::WinTrust as trust;
use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows::Win32::Storage::FileSystem::GetFileVersionInfoSizeW;
use windows::Win32::Storage::FileSystem::GetFileVersionInfoW;
use windows::Win32::Storage::FileSystem::VerQueryValueW;
use windows::Win32::System::Diagnostics::ToolHelp as tools;
use windows::Win32::System::Registry as reg;
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::Threading as proc;
use windows::core::HSTRING;
use windows::core::PCWSTR;
use windows::core::PWSTR;

pub(super) struct Image {
    pub(super) pid: u32,
    process: OwnedHandle,
    _file: File,
}

impl Image {
    pub(super) fn running(&self) -> bool {
        // SAFETY: the synchronized process handle is held for this grant.
        unsafe {
            proc::WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 0) == WAIT_TIMEOUT
        }
    }
}

fn wide(buffer: &[u16]) -> Result<String> {
    Ok(String::from_utf16(
        buffer.split(|c| *c == 0).next().unwrap_or_default(),
    )?)
}

impl Target {
    pub(super) fn registered(&self) -> Result<String> {
        let key = HSTRING::from(format!(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{}",
            self.binary_name
        ));
        let mut path = vec![0u16; 32768];
        for view in [reg::RRF_SUBKEY_WOW6464KEY, reg::RRF_SUBKEY_WOW6432KEY] {
            let mut bytes = size_of_val(path.as_slice()) as u32;
            // SAFETY: the buffer size is in bytes. The machine key is fixed by host policy.
            let status = unsafe {
                reg::RegGetValueW(
                    reg::HKEY_LOCAL_MACHINE,
                    &key,
                    PCWSTR::null(),
                    reg::RRF_RT_REG_SZ | view,
                    None,
                    Some(path.as_mut_ptr().cast()),
                    Some(&mut bytes),
                )
            };
            if status.is_ok() {
                let path = wide(&path[..bytes as usize / 2])?;
                let path = path.trim_matches('"');
                ensure!(
                    path.as_bytes().get(1..3) == Some(b":\\")
                        && Path::new(path)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .is_some_and(|s| s.eq_ignore_ascii_case(&self.binary_name))
                        && Path::new(path).is_file(),
                    "invalid desktop registration"
                );
                return Ok(path.to_owned());
            }
        }
        bail!("application is not registered")
    }

    pub(super) fn resolve(&self, fixture: Option<u32>) -> Result<Option<Image>> {
        let path = self.registered()?;
        let Some(pid) = self.process(fixture)? else {
            ensure!(fixture.is_none(), "test instance closed");
            return Ok(None);
        };
        let mut name = vec![0u16; 32768];
        let mut length = name.len() as u32;
        // SAFETY: OpenProcess returns a new owned handle on success. The buffer
        // passed to QueryFullProcessImageNameW is sized in UTF-16 units.
        let process = unsafe {
            let handle = proc::OpenProcess(
                proc::PROCESS_QUERY_LIMITED_INFORMATION | proc::PROCESS_SYNCHRONIZE,
                false,
                pid,
            )?;
            let owner = OwnedHandle::from_raw_handle(handle.0);
            proc::QueryFullProcessImageNameW(
                handle,
                proc::PROCESS_NAME_FORMAT(0),
                PWSTR(name.as_mut_ptr()),
                &mut length,
            )?;
            owner
        };
        ensure!(
            wide(&name[..length as usize])?.eq_ignore_ascii_case(&path),
            "unexpected desktop image"
        );
        let file = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ.0)
            .open(&path)?;
        let path = HSTRING::from(path);
        ensure!(
            publisher(&file, &path)? == self.publisher_name,
            "unexpected desktop publisher"
        );
        self.check_version(&path)?;
        Ok(Some(Image {
            pid,
            process,
            _file: file,
        }))
    }

    fn process(&self, fixture: Option<u32>) -> Result<Option<u32>> {
        let mut session = 0;
        let mut found = None;
        let mut entry = tools::PROCESSENTRY32W {
            dwSize: size_of::<tools::PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        // SAFETY: the snapshot is held throughout enumeration. Each API
        // initializes the same sized record before we inspect its fields.
        unsafe {
            ProcessIdToSessionId(std::process::id(), &mut session)?;
            let snapshot = tools::CreateToolhelp32Snapshot(tools::TH32CS_SNAPPROCESS, 0)?;
            let _owned = OwnedHandle::from_raw_handle(snapshot.0);
            tools::Process32FirstW(snapshot, &mut entry)?;
            loop {
                if wide(&entry.szExeFile)
                    .is_ok_and(|exe| exe.eq_ignore_ascii_case(&self.binary_name))
                {
                    let mut other = 0;
                    ProcessIdToSessionId(entry.th32ProcessID, &mut other)?;
                    if other == session && fixture.is_none_or(|pid| pid == entry.th32ProcessID) {
                        ensure!(found.is_none(), "ambiguous desktop process");
                        found = Some(entry.th32ProcessID);
                    }
                }
                if let Err(error) = tools::Process32NextW(snapshot, &mut entry) {
                    if error.code() != ERROR_NO_MORE_FILES.to_hresult() {
                        return Err(error.into());
                    }
                    break;
                }
            }
        }
        Ok(found)
    }

    fn check_version(&self, path: &HSTRING) -> Result<()> {
        // SAFETY: all resource pointers are borrowed from the same version
        // block. VerQueryValueW returns bytes for Translation, UTF-16 counts for strings.
        unsafe {
            let size = GetFileVersionInfoSizeW(path, None);
            ensure!((1..=1048576).contains(&size), "missing version metadata");
            let mut buffer = vec![0u32; (size as usize).div_ceil(4)];
            GetFileVersionInfoW(path, None, size, buffer.as_mut_ptr().cast())?;
            let query = |key: &str| -> Result<(*const u16, usize)> {
                let mut value = ptr::null_mut();
                let mut length = 0;
                VerQueryValueW(
                    buffer.as_ptr().cast(),
                    &HSTRING::from(key),
                    &mut value,
                    &mut length,
                )
                .ok()?;
                ensure!(!value.is_null() && length > 0, "missing version field");
                Ok((value.cast(), length as usize))
            };
            let (pair, len) = query(r"\VarFileInfo\Translation")?;
            ensure!(len >= 4, "invalid version metadata");
            let lang = format!(
                "{:04x}{:04x}",
                pair.read_unaligned(),
                pair.add(1).read_unaligned()
            );
            let field = |name: &str| -> Result<String> {
                let (data, len) = query(&format!(r"\StringFileInfo\{lang}\{name}"))?;
                wide(std::slice::from_raw_parts(data, len))
            };
            ensure!(
                field("OriginalFilename")?.eq_ignore_ascii_case(&self.binary_name)
                    && field("ProductName")? == self.product_name,
                "unexpected desktop product"
            );
        }
        Ok(())
    }
}

fn publisher(file: &File, path: &HSTRING) -> Result<String> {
    let mut action = trust::WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let mut image = trust::WINTRUST_FILE_INFO {
        cbStruct: size_of::<trust::WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(path.as_ptr()),
        hFile: HANDLE(file.as_raw_handle()),
        ..Default::default()
    };
    let mut data = trust::WINTRUST_DATA {
        cbStruct: size_of::<trust::WINTRUST_DATA>() as u32,
        dwUIChoice: trust::WTD_UI_NONE,
        dwUnionChoice: trust::WTD_CHOICE_FILE,
        Anonymous: trust::WINTRUST_DATA_0 { pFile: &mut image },
        dwStateAction: trust::WTD_STATEACTION_VERIFY,
        dwProvFlags: trust::WTD_CACHE_ONLY_URL_RETRIEVAL,
        ..Default::default()
    };
    // SAFETY: the path and locked file outlive this trust state. Inspect the
    // leaf of the verified signer chain, then close state on every return path.
    unsafe {
        let status = trust::WinVerifyTrust(
            HWND::default(),
            &mut action,
            ptr::from_mut(&mut data).cast(),
        );
        let result = (|| {
            ensure!(status == 0, "untrusted desktop signature");
            let provider = trust::WTHelperProvDataFromStateData(data.hWVTStateData);
            ensure!(!provider.is_null(), "missing trust state");
            let signer = trust::WTHelperGetProvSignerFromChain(provider, 0, false, 0);
            ensure!(!signer.is_null(), "missing verified signer");
            let cert = trust::WTHelperGetProvCertFromChain(signer, 0);
            ensure!(
                !cert.is_null() && !(*cert).pCert.is_null(),
                "missing signing certificate"
            );
            // Match the whole Windows X.500 subject of the verified signer.
            // The simple display name loses the other identity attributes.
            let format = CERT_X500_NAME_STR.0 | CERT_NAME_STR_REVERSE_FLAG;
            let mut name = [0u16; 512];
            let count = CertGetNameStringW(
                (*cert).pCert,
                CERT_NAME_RDN_TYPE,
                0,
                Some(ptr::from_ref(&format).cast()),
                Some(&mut name),
            );
            ensure!(
                count > 1
                    && (count as usize) < name.len()
                    && !name[..count as usize - 1].contains(&0),
                "missing publisher name"
            );
            wide(&name)
        })();
        data.dwStateAction = trust::WTD_STATEACTION_CLOSE;
        trust::WinVerifyTrust(
            HWND::default(),
            &mut action,
            ptr::from_mut(&mut data).cast(),
        );
        result
    }
}
