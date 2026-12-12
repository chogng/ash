//! Bounded preflight for the Windows account backend. Findings may stop a
//! launch but cannot grant the runner permission to edit any host ACL.

use super::Execution;
use super::win;
use super::win::Result;
use std::collections::BTreeSet;
use std::fs;
use std::os::windows::fs::MetadataExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use std::path::PathBuf;
use std::ptr;
use std::time::Duration;
use std::time::Instant;
use windows_sys::Win32::Security::Authorization::GetSecurityInfo;
use windows_sys::Win32::Security::Authorization::SE_FILE_OBJECT;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::*;

const MUTATION: u32 = FILE_WRITE_ATTRIBUTES
    | FILE_WRITE_EA
    | FILE_WRITE_DATA
    | FILE_APPEND_DATA
    | WRITE_OWNER
    | WRITE_DAC
    | DELETE
    | FILE_DELETE_CHILD;

// Collect positive grants only. We deliberately report broad grants even if
// a separate deny ACE would limit a particular process's effective access.
fn granted(path: &Path, include: impl Fn(PSID) -> bool) -> Result<u32> {
    let object = fs::OpenOptions::new()
        .access_mode(READ_CONTROL)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .map_err(|e| format!("inspect {}: {e}", path.display()))?;
    let mut descriptor = ptr::null_mut();
    let mut acl = ptr::null_mut();
    let status = unsafe {
        GetSecurityInfo(
            object.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut descriptor,
        )
    };
    if status != 0 {
        return Err(std::io::Error::from_raw_os_error(status as i32).to_string());
    }
    let _owner = unsafe { win::Local::from_raw(descriptor) };
    if acl.is_null() {
        return Ok(FILE_ALL_ACCESS);
    }
    if unsafe { IsValidAcl(acl) } == 0 {
        return Err("cannot inspect a malformed DACL".into());
    }
    let mut aggregate = 0;
    // GetSecurityInfo keeps the entries inside the descriptor allocation.
    for slot in 0..u32::from(unsafe { (*acl).AceCount }) {
        let mut item = ptr::null_mut();
        if unsafe { GetAce(acl, slot, &mut item) } == 0 {
            return Err(win::error("read file access entry"));
        }
        let header = unsafe { item.cast::<ACE_HEADER>().read_unaligned() };
        const ALLOW: u8 = 0;
        if header.AceType == ALLOW && u32::from(header.AceFlags) & INHERIT_ONLY_ACE == 0 {
            if usize::from(header.AceSize) < size_of::<ACCESS_ALLOWED_ACE>() {
                return Err("truncated file access entry".into());
            }
            let allow = item.cast::<ACCESS_ALLOWED_ACE>();
            let principal = unsafe { ptr::addr_of_mut!((*allow).SidStart).cast() };
            if include(principal) {
                aggregate |= unsafe { (*allow).Mask };
            }
        }
    }
    let mapping = GENERIC_MAPPING {
        GenericAll: FILE_ALL_ACCESS,
        GenericExecute: FILE_GENERIC_EXECUTE,
        GenericWrite: FILE_GENERIC_WRITE,
        GenericRead: FILE_GENERIC_READ,
    };
    unsafe { MapGenericMask(&mut aggregate, &mapping) };
    Ok(aggregate)
}

pub(super) fn world_writable(path: &Path) -> Result<bool> {
    let rights = granted(path, |sid| unsafe { IsWellKnownSid(sid, WinWorldSid) != 0 })?;
    Ok(rights & MUTATION != 0)
}

pub(super) fn directory_traversable(path: &Path) -> Result<bool> {
    let groups = [WinAuthenticatedUserSid, WinBuiltinUsersSid, WinWorldSid];
    let rights = granted(path, |sid| {
        groups
            .iter()
            .any(|&group| unsafe { IsWellKnownSid(sid, group) != 0 })
    })?;
    Ok(rights & FILE_READ_ATTRIBUTES != 0)
}

#[derive(Default)]
struct Report {
    checked: usize,
    unreadable: usize,
    truncated: bool,
    flagged: BTreeSet<PathBuf>,
}

struct Survey {
    deadline: Instant,
    visited: BTreeSet<PathBuf>,
    report: Report,
}

impl Survey {
    fn exhausted(&mut self) -> bool {
        if self.report.checked >= 50_000 || Instant::now() >= self.deadline {
            self.report.truncated = true;
            return true;
        }
        false
    }

    // Return a directory only when this is its first visit. The caller alone
    // controls enumeration depth, so children cannot extend the search.
    fn inspect(&mut self, input: &Path) -> Option<PathBuf> {
        let meta = match input.symlink_metadata() {
            Ok(info) if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 => return None,
            Ok(info) => info,
            Err(_) => {
                self.report.unreadable += 1;
                return None;
            }
        };
        let Ok(path) = input.canonicalize() else {
            self.report.unreadable += 1;
            return None;
        };
        if !self.visited.insert(path.clone()) {
            return None;
        }
        self.report.checked += 1;
        match world_writable(&path) {
            Ok(true) => {
                self.report.flagged.insert(path.clone());
            }
            Ok(false) => {}
            Err(_) => self.report.unreadable += 1,
        }
        meta.is_dir().then_some(path)
    }

    fn children(&mut self, parent: PathBuf) {
        let Ok(entries) = fs::read_dir(parent) else {
            self.report.unreadable += 1;
            return;
        };
        for (index, entry) in entries.enumerate() {
            if index == 1000 || self.exhausted() {
                self.report.truncated = true;
                break;
            }
            match entry {
                Ok(child) => {
                    self.inspect(&child.path());
                }
                Err(_) => self.report.unreadable += 1,
            }
        }
    }
}

fn scan(roots: impl IntoIterator<Item = PathBuf>) -> Report {
    let mut survey = Survey {
        deadline: Instant::now() + Duration::from_secs(2),
        visited: BTreeSet::new(),
        report: Report::default(),
    };
    // Prioritize all explicitly selected roots before any directory listings.
    let mut directories = Vec::new();
    for item in roots {
        if survey.exhausted() {
            break;
        }
        if let Some(dir) = survey.inspect(&item) {
            directories.push(dir);
        }
    }
    for dir in directories {
        if survey.exhausted() {
            break;
        }
        survey.children(dir);
    }
    survey.report
}

fn check_findings(request: &Execution, paths: &BTreeSet<PathBuf>) -> Result<()> {
    let scope = request
        .host_acl_scope
        .as_ref()
        .ok_or("host ACL authorization is required")?;
    let mut failures = Vec::new();
    for path in paths {
        if scope.check(path).is_err() {
            failures.push(path.display().to_string());
        }
    }
    if failures.is_empty() {
        return Ok(());
    }
    Err(format!(
        "Everyone can write outside the approved roots. These paths require explicit host remediation:\n{}",
        failures.join("\n")
    ))
}

pub(super) fn check(request: &Execution) -> Result<()> {
    let mut candidates = vec![PathBuf::from(&request.working_directory)];
    for grant in request
        .files
        .readwrite_paths
        .iter()
        .chain(&request.files.readonly_paths)
    {
        candidates.push(PathBuf::from(grant));
    }
    candidates.extend(
        ["USERPROFILE", "PUBLIC", "TMP", "TEMP"]
            .into_iter()
            .filter_map(std::env::var_os)
            .map(PathBuf::from),
    );
    if let Some(system) = std::env::var_os("SystemRoot").map(PathBuf::from) {
        candidates.extend(system.ancestors().last().map(Path::to_owned));
        candidates.push(system);
    }
    for (name, value) in request.env.iter().filter_map(|entry| entry.split_once('=')) {
        if name.eq_ignore_ascii_case("PATH") {
            candidates.extend(std::env::split_paths(value));
        }
    }
    let findings = scan(candidates);
    if findings.truncated || findings.unreadable > 0 {
        eprintln!(
            "Windows ACL preflight checked {} paths, {} unreadable, truncated={}",
            findings.checked, findings.unreadable, findings.truncated
        );
    }
    check_findings(request, &findings.flagged)
}

#[cfg(test)]
#[path = "audit_tests.rs"]
mod tests;
