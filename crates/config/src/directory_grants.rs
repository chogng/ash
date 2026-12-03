use crate::ConfigCommandError;
use crate::ConfigCommandRequest;
use crate::ConfigCommandResult;
use crate::ConfigRevision;
use crate::ConfigStore;
use crate::UserConfigCommand;
use ash_file_access::Dir;
use ash_file_access::DirId;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permissions;
use ash_protocol::CommandId;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::path::PathBuf;

/// Durable user-owned permissions for explicitly selected directories.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectoryGrantsConfig {
    #[serde(default)]
    pub entries: BTreeMap<DirId, Permissions>,
    /// Canonical paths retained only as display metadata.
    #[serde(default)]
    pub paths: BTreeMap<DirId, PathBuf>,
}

impl DirectoryGrantsConfig {
    /// Issue the configured grant for a selected directory, falling back to inspection.
    fn grant_for_environment(&self, dir: Dir) -> Grant {
        let (source, permissions) = match self.explicit_permissions_for(&dir.id()) {
            Some(permissions) => (GrantSource::ExplicitUser, permissions.clone()),
            None => (GrantSource::HostConfiguration, Permissions::inspection()),
        };
        Grant::for_environment(dir, source, permissions)
    }

    /// Intersect an issued grant with the current profile ceiling. Removing an explicit
    /// user grant returns it to inspection; expanding the profile cannot expand an issued grant.
    pub fn restrict_issued_grant(&self, grant: &Grant) -> Permissions {
        let ceiling = match self.explicit_permissions_for(&grant.dir().id()) {
            Some(permissions) => permissions,
            None if grant.source() == GrantSource::ExplicitUser => &Permissions::inspection(),
            None => return grant.permissions().clone(),
        };
        Permissions::new(
            grant
                .permissions()
                .entries()
                .filter(|permission| ceiling.allows(*permission)),
        )
    }

    pub fn explicit_permissions_for(&self, dir: &DirId) -> Option<&Permissions> {
        self.entries.get(dir)
    }

    pub fn permissions_for(&self, dir: &DirId) -> Permissions {
        self.explicit_permissions_for(dir)
            .cloned()
            .unwrap_or_default()
    }

    pub fn path_for(&self, dir: &DirId) -> Option<&Path> {
        self.explicit_permissions_for(dir)
            .and_then(|_| self.paths.get(dir).map(PathBuf::as_path))
    }
}

impl ConfigStore {
    /// Resolve the current profile grant, including changes made after a command receipt.
    pub fn directory_grant_for_environment(&self, dir: Dir) -> Result<Grant, crate::ConfigError> {
        Ok(self
            .read_snapshot()?
            .values
            .directory_grants
            .grant_for_environment(dir))
    }

    /// Persist a grant for the canonical identity and path using the normal configuration receipt.
    pub fn set_directory_grant(
        &self,
        command_id: CommandId,
        expected_revision: ConfigRevision,
        dir: &Dir,
        permissions: Permissions,
    ) -> Result<ConfigCommandResult, ConfigCommandError> {
        self.apply(ConfigCommandRequest {
            command_id,
            expected_revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.id(),
                display_path: Some(dir.canonical_path().to_owned()),
                permissions,
            },
        })
    }

    pub fn forget_directory_grant(
        &self,
        command_id: CommandId,
        expected_revision: ConfigRevision,
        dir: DirId,
    ) -> Result<ConfigCommandResult, ConfigCommandError> {
        self.apply(ConfigCommandRequest {
            command_id,
            expected_revision,
            command: UserConfigCommand::ForgetDirectoryGrant { dir },
        })
    }
}

#[cfg(test)]
#[path = "directory_grants_tests.rs"]
mod tests;
