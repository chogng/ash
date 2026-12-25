use crate::Dir;
use ash_protocol::{SessionId, ThreadId};
use async_lock::RwLock;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeSet;
use std::fmt;
use std::sync::Arc;

/// Subject that receives one directory grant.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub enum GrantSubject {
    Environment(crate::EnvironmentId),
    SessionTree(SessionId),
    Thread(ThreadId),
    Turn {
        thread: ThreadId,
        turn: ash_protocol::TurnId,
    },
}

/// Host-owned source that issued one directory grant.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum GrantSource {
    ExplicitUser,
    OrganizationPolicy,
    HostConfiguration,
}

pub use ash_protocol::DirectoryCapability as Permission;

/// Complete permission set granted to one directory.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize, schemars::JsonSchema)]
#[serde(transparent)]
pub struct Permissions {
    entries: BTreeSet<Permission>,
}

impl Permissions {
    pub fn new(permissions: impl IntoIterator<Item = Permission>) -> Self {
        Self {
            entries: permissions.into_iter().collect(),
        }
    }

    /// Read-only directory capabilities for inspection before additional permissions are granted.
    pub fn inspection() -> Self {
        Self::new([
            Permission::ReadFiles,
            Permission::WatchFiles,
            Permission::BrowseFiles,
            Permission::SearchFiles,
            Permission::InspectRepository,
        ])
    }

    pub fn allows(&self, permission: Permission) -> bool {
        self.entries.contains(&permission)
    }

    pub fn entries(&self) -> impl ExactSizeIterator<Item = Permission> + '_ {
        self.entries.iter().copied()
    }
}

/// Denied result of one authorization check.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PermissionDenied {
    dir: Dir,
    permission: Permission,
}

impl PermissionDenied {
    pub fn dir(&self) -> &Dir {
        &self.dir
    }

    pub fn permission(&self) -> Permission {
        self.permission
    }
}

impl fmt::Display for PermissionDenied {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "permission is required to {}: {}",
            self.permission,
            self.dir.canonical_path().display()
        )
    }
}

impl std::error::Error for PermissionDenied {}

#[derive(Debug)]
struct Lease {
    active: Arc<RwLock<bool>>,
}

impl Lease {
    fn new() -> Self {
        Self {
            active: Arc::new(RwLock::new(true)),
        }
    }

    fn is_active(&self) -> bool {
        *self.active.read_blocking()
    }

    fn revoke(&self) {
        *self.active.write_blocking() = false;
    }
}

/// Revocable permission grant bound to one exact directory scope.
#[derive(Clone, Debug)]
pub struct Grant {
    subject: GrantSubject,
    dir: Dir,
    source: GrantSource,
    permissions: Permissions,
    path_policy: Arc<crate::PathAccessPolicy>,
    lease: Arc<Lease>,
}

impl Grant {
    pub fn for_environment(dir: Dir, source: GrantSource, permissions: Permissions) -> Self {
        let subject = GrantSubject::Environment(dir.env().clone());
        Self::new(subject, dir, source, permissions)
    }

    pub fn for_session_tree(
        session_id: SessionId,
        dir: Dir,
        source: GrantSource,
        permissions: Permissions,
    ) -> Self {
        Self::new(
            GrantSubject::SessionTree(session_id),
            dir,
            source,
            permissions,
        )
    }

    pub fn for_thread(
        thread_id: ThreadId,
        dir: Dir,
        source: GrantSource,
        permissions: Permissions,
    ) -> Self {
        Self::new(GrantSubject::Thread(thread_id), dir, source, permissions)
    }

    pub fn for_turn(
        thread: ThreadId,
        turn: ash_protocol::TurnId,
        dir: Dir,
        source: GrantSource,
        permissions: Permissions,
    ) -> Self {
        Self::new(
            GrantSubject::Turn { thread, turn },
            dir,
            source,
            permissions,
        )
    }

    pub(crate) fn new(
        subject: GrantSubject,
        dir: Dir,
        source: GrantSource,
        permissions: Permissions,
    ) -> Self {
        Self {
            subject,
            dir,
            source,
            permissions,
            path_policy: Arc::new(crate::PathAccessPolicy::default()),
            lease: Arc::new(Lease::new()),
        }
    }

    pub fn subject(&self) -> &GrantSubject {
        &self.subject
    }

    pub fn dir(&self) -> &Dir {
        &self.dir
    }

    pub fn source(&self) -> GrantSource {
        self.source
    }

    pub fn with_path_policy(mut self, policy: crate::PathAccessPolicy) -> Self {
        self.path_policy = Arc::new(self.path_policy.intersect(&policy));
        self
    }

    pub fn path_policy(&self) -> &crate::PathAccessPolicy {
        &self.path_policy
    }

    pub fn permissions(&self) -> &Permissions {
        &self.permissions
    }

    pub(crate) fn shares_lease(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.lease, &other.lease)
    }

    pub fn revoke(&self) {
        self.lease.revoke();
    }

    pub fn is_active(&self) -> bool {
        self.lease.is_active()
            && !matches!(&self.subject, GrantSubject::Environment(env) if env != self.dir.env())
            && self.dir.directory().ensure_current().is_ok()
    }

    pub fn authorize(&self, permission: Permission) -> AuthorizationDecision {
        if !self.permissions.allows(permission) || !self.is_active() {
            return Err(PermissionDenied {
                dir: self.dir.clone(),
                permission,
            });
        }
        Ok(Authorization {
            subject: self.subject.clone(),
            dir: self.dir.clone(),
            source: self.source,
            permission,
            path_policy: Arc::clone(&self.path_policy),
            lease: Arc::clone(&self.lease),
        })
    }
}

/// Complete allow-or-deny result of one authorization check.
pub type AuthorizationDecision = Result<Authorization, PermissionDenied>;

/// Ephemeral proof carried only from an allow decision into the checked operation.
///
/// This value is not a grant and is never persisted. Revoking its source grant invalidates it.
#[derive(Clone, Debug)]
pub struct Authorization {
    subject: GrantSubject,
    dir: Dir,
    source: GrantSource,
    permission: Permission,
    path_policy: Arc<crate::PathAccessPolicy>,
    lease: Arc<Lease>,
}

impl Authorization {
    pub fn evaluate(
        subject: GrantSubject,
        dir: Dir,
        source: GrantSource,
        permissions: Permissions,
        permission: Permission,
    ) -> AuthorizationDecision {
        Grant::new(subject, dir, source, permissions).authorize(permission)
    }

    pub fn subject(&self) -> &GrantSubject {
        &self.subject
    }

    pub fn dir(&self) -> &Dir {
        &self.dir
    }

    pub fn source(&self) -> GrantSource {
        self.source
    }

    pub fn permission(&self) -> Permission {
        self.permission
    }

    pub fn path_policy(&self) -> &crate::PathAccessPolicy {
        &self.path_policy
    }

    /// Checks whether two operations use the same revocable grant and constraints.
    /// Each operation must still pass its own live authorization check.
    pub fn same_grant(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.lease, &other.lease)
            && Arc::ptr_eq(&self.path_policy, &other.path_policy)
            && self.permission == other.permission
    }

    /// Narrows this proof without replacing its subject, identity, capability, or revocation lease.
    pub fn constrained_by(mut self, policy: &crate::PathAccessPolicy) -> Self {
        self.path_policy = Arc::new(self.path_policy.intersect(policy));
        self
    }

    /// Checks whether an existing observed host path may contribute already-read content.
    /// Both its requested name and resolved target must satisfy the read policy, so a symlink
    /// cannot hide a denied name or destination. This check does not hold a lease for later I/O;
    /// filesystem operations must still use [`Self::execute`].
    pub fn allows_read_path(&self, path: impl AsRef<std::path::Path>) -> bool {
        if self.permission != Permission::ReadFiles || !self.is_active() {
            return false;
        }
        let Some(relative) = self.dir.project_observed_path(path) else {
            return false;
        };
        if !self
            .path_policy
            .allows(&relative, crate::PathOperation::Read)
        {
            return false;
        }
        self.dir.resolve_existing(&relative).is_ok_and(|resolved| {
            self.dir
                .project_observed_path(resolved)
                .is_some_and(|target| self.path_policy.allows(&target, crate::PathOperation::Read))
        })
    }

    /// Validates the full operation binding, then holds the lease until I/O completes.
    /// Revocation waits for operations already admitted; later operations are denied.
    pub fn execute<T>(
        &self,
        subject: &GrantSubject,
        dir: &Dir,
        permission: Permission,
        operation: impl FnOnce() -> T,
    ) -> Result<T, PermissionDenied> {
        let active = self.lease.active.read_blocking();
        self.check_binding(*active, subject, dir, permission)?;
        Ok(operation())
    }

    /// Own the admission until a non-interruptible filesystem operation finishes,
    /// including when the requesting task is dropped during publication.
    pub async fn admit_async(&self) -> Result<impl Send + 'static + use<>, PermissionDenied> {
        let active = self.lease.active.read_arc().await;
        self.check_binding(*active, self.subject(), self.dir(), self.permission())?;
        Ok(active)
    }

    /// Holds the same admission lease across a deferred editor operation.
    pub async fn execute_async<T>(
        &self,
        operation: impl FnOnce() -> T,
    ) -> Result<T::Output, PermissionDenied>
    where
        T: Future,
    {
        let _lease = self.admit_async().await?;
        Ok(operation().await)
    }

    fn check_binding(
        &self,
        active: bool,
        subject: &GrantSubject,
        dir: &Dir,
        permission: Permission,
    ) -> Result<(), PermissionDenied> {
        if !active
            || self.subject() != subject
            || self.dir() != dir
            || self.permission() != permission
            || self.dir.directory().ensure_current().is_err()
            || dir.directory().ensure_current().is_err()
            || matches!(&self.subject, GrantSubject::Environment(env) if env != dir.env())
        {
            return Err(PermissionDenied {
                dir: dir.clone(),
                permission,
            });
        }
        Ok(())
    }

    pub fn ensure_active(&self) -> Result<(), PermissionDenied> {
        if self.is_active() {
            Ok(())
        } else {
            Err(PermissionDenied {
                dir: self.dir.clone(),
                permission: self.permission,
            })
        }
    }

    pub fn is_active(&self) -> bool {
        self.lease.is_active()
            && !matches!(&self.subject, GrantSubject::Environment(env) if env != self.dir.env())
            && self.dir.directory().ensure_current().is_ok()
    }
}

#[cfg(test)]
#[path = "grant_tests.rs"]
mod tests;
