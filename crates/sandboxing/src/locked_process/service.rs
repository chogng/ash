//! Unelevated Windows stdio services without network capabilities.
use super::app_container;
use super::checked;
use super::grant_internal_objects;
use super::node;
use super::owned;
use super::private_identity;
use super::raw;
use super::spawn_child;
use crate::FileSystemAccess;
use crate::FileSystemIsolation;
use crate::FilesystemSnapshot;
use crate::HostAclChanges;
use crate::HostReadScope;
use crate::NetworkAccess;
use crate::PreparedCommand;
use crate::ProcessIo;
use crate::ResolvedFileSystem;
use crate::SandboxBackend;
use crate::SandboxCommand;
use crate::SandboxError;
use crate::SandboxKind;
use crate::SandboxPolicy;
use crate::SandboxScope;
use ash_utils_process::windows_security as win;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::OwnedHandle;
use std::path::Path;
use std::ptr::null;
use std::ptr::null_mut;
use windows_sys::Win32::Security::CreateRestrictedToken;
use windows_sys::Win32::Security::DISABLE_MAX_PRIVILEGE;
use windows_sys::Win32::Security::SID_AND_ATTRIBUTES;
use windows_sys::Win32::Security::TOKEN_ALL_ACCESS;
use windows_sys::Win32::Security::WRITE_RESTRICTED;
use windows_sys::Win32::System::Threading::GetCurrentProcess;
use windows_sys::Win32::System::Threading::OpenProcessToken;

/// Offline single-process service backend for hosts without PSEC.
pub struct AppContainerSandbox;

struct Service {
    command: SandboxCommand,
    files: ResolvedFileSystem,
    snapshot: FilesystemSnapshot,
}

impl SandboxBackend for AppContainerSandbox {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Restricted
    }

    fn prepare(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        dir: &ash_file_access::Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        self.prepare_scoped(command, policy, &SandboxScope::single(dir.clone()))
    }

    fn prepare_scoped(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        scope: &SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        if !cfg!(target_pointer_width = "64")
            || policy.file_system_isolation() != FileSystemIsolation::WindowsAppContainer
            || policy.host_acl_changes() != HostAclChanges::Scoped
            || policy.file_system() == FileSystemAccess::FullAccess
            || !policy.is_isolated_service()
            || policy.service_limits().is_some()
            || policy.network() != NetworkAccess::Denied
            || command.network_proxy().is_some()
            || !matches!(command.io(), ProcessIo::Pipes)
        {
            return Err(SandboxError::UnsupportedPolicy(
                "AppContainer requires an offline stdio service and scoped ACL authorization"
                    .into(),
            ));
        }
        let files = scope.resolve_filesystem(policy.file_system())?;
        let program = Path::new(command.program());
        if files.host_read() != HostReadScope::Minimal
            || !scope.path_rules().is_empty()
            || !scope.private_ipc_dirs().is_empty()
            || !files.denied_paths().is_empty()
            || files.readonly_paths().iter().any(|ro| {
                files
                    .readwrite_paths()
                    .iter()
                    .any(|rw| ro.starts_with(rw) || rw.starts_with(ro))
            })
            || !program.is_absolute()
            || !scope.grants().iter().any(|grant| {
                grant.access() == crate::SandboxDirAccess::ReadOnly
                    && grant.dir().resolve_existing_path(program).is_ok()
            })
            || command
                .arguments()
                .iter()
                .any(|arg| arg.encode_wide().any(|c| c == 0))
        {
            return Err(SandboxError::UnsupportedPolicy(
                "AppContainer requires a read-only executable and disjoint private roots".into(),
            ));
        }
        let snapshot = FilesystemSnapshot::capture(
            files
                .readonly_paths()
                .iter()
                .chain(files.readwrite_paths())
                .cloned()
                .chain([program.to_owned(), command.working_directory().to_owned()]),
        )
        .map_err(unavailable)?;
        Ok(PreparedCommand::sandboxed(
            command,
            Service {
                command: command.clone(),
                files,
                snapshot,
            },
        ))
    }
}

fn unavailable(error: io::Error) -> SandboxError {
    SandboxError::BackendUnavailable {
        backend: SandboxKind::Restricted,
        message: format!("AppContainer service: {error}"),
    }
}

impl crate::SandboxLaunch for Service {
    fn spawn(
        self: Box<Self>,
        environment: &[(String, String)],
    ) -> Result<crate::ProcessHandle, SandboxError> {
        self.start(environment).map_err(unavailable)
    }
}

impl Service {
    fn start(&self, environment: &[(String, String)]) -> io::Result<crate::ProcessHandle> {
        self.snapshot.validate()?;
        let mut container = app_container::AppContainer::create("Service")?;
        let identity = container.sid_text()?;
        let owner = win::current_user().map_err(io::Error::other)?;
        let private = private_identity()?;
        let desktop = win::Desktop::new(&owner, &private, &identity).map_err(io::Error::other)?;
        let objects = win::descriptor(&format!(
            "D:P(A;;GA;;;{owner})(A;;GA;;;SY)(A;;GA;;;RC)(A;;GA;;;{identity})(A;;GA;;;{private})"
        ))
        .map_err(io::Error::other)?;
        let capability = win::sid(&private).map_err(io::Error::other)?;
        let token = service_token(&capability, None)?;
        let node = self
            .command
            .is_managed_node()
            .then(|| node::Bootstrap::new(&self.command, &self.files, environment))
            .transpose()?;
        let startup = if node.is_some() {
            // Only the initial thread needs access to KsecDD during DLL loading.
            let world = win::sid("S-1-1-0").map_err(io::Error::other)?;
            let initial = service_token(&capability, Some(&world))?;
            container.grant_internal_objects(&initial)?;
            Some(node::startup_token(
                &container, &initial, &owner, &identity,
            )?)
        } else {
            None
        };
        container.restrict(capability);
        container.grant_internal_objects(&token)?;
        let (command, environment) = if let Some(node) = &node {
            // Keep every plugin path outside the container until the temporary
            // thread token has been removed and checked.
            container.grant_root(node.interpreter, false)?;
            (&node.command, node.environment.as_slice())
        } else {
            self.grant_roots(&mut container, None)?;
            (&self.command, environment)
        };
        self.snapshot.validate()?;
        let (mut child, thread) = spawn_child(
            command,
            container,
            token,
            startup,
            desktop,
            objects,
            environment,
        )?;
        if let Some(node) = node {
            node::lock_down(&mut child, &thread)?;
            self.snapshot.validate()?;
            self.grant_roots(&mut child.container, Some(node.interpreter))?;
            self.snapshot.validate()?;
            node::release(&mut child)?;
        }
        Ok(crate::ProcessHandle::new(child))
    }

    fn grant_roots(
        &self,
        container: &mut app_container::AppContainer,
        granted: Option<&Path>,
    ) -> io::Result<()> {
        for root in self
            .files
            .readonly_paths()
            .iter()
            .chain(self.files.readwrite_paths())
        {
            if Some(root.as_path()) != granted {
                container.grant_root(root, self.files.allows_write(root))?;
            }
        }
        Ok(())
    }
}

fn service_token(
    capability: &win::Local,
    startup_world: Option<&win::Local>,
) -> io::Result<OwnedHandle> {
    // AppContainer still checks the package SID. Writes must additionally
    // pass a restricting SID check. The primary token has only the private SID.
    let mut restricting = vec![SID_AND_ATTRIBUTES {
        Sid: capability.as_ptr(),
        Attributes: 0,
    }];
    if let Some(extra) = startup_world {
        restricting.push(SID_AND_ATTRIBUTES {
            Sid: extra.as_ptr(),
            Attributes: 0,
        });
    }
    unsafe {
        let mut current = null_mut();
        checked(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ALL_ACCESS,
            &mut current,
        ))?;
        let current = owned(current);
        let mut token = null_mut();
        checked(CreateRestrictedToken(
            raw(&current),
            DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED,
            0,
            null(),
            0,
            null(),
            restricting.len() as u32,
            restricting.as_ptr(),
            &mut token,
        ))?;
        let token = owned(token);
        grant_internal_objects(&token, capability.as_ptr())?;
        Ok(token)
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
