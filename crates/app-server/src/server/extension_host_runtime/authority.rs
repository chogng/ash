use std::num::NonZeroU64;
use std::sync::Arc;

use ash_external_ext::ActivationAuthority;
use ash_external_ext::ActivationLease;
use ash_external_ext::ExtensionActivationSpec;
use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionLaunchCommand;
use ash_file_access::Authorization;

use super::source::EditorExtensionDeployment;
use super::source::EditorExtensionScope;
use super::source::WorkspaceTrustRequirement;

pub(super) struct PreparedExtension {
    pub(super) command: ExtensionLaunchCommand,
    pub(super) activation: ExtensionActivationSpec,
}

pub(super) fn prepare_extension(
    authorization: Option<&Authorization>,
    deployment: &EditorExtensionDeployment,
    activation_generation: NonZeroU64,
) -> Result<PreparedExtension, ExtensionHostError> {
    if !deployment.authority.authorizes() {
        return Err(ExtensionHostError::AuthorityDenied);
    }
    // Release provenance authorizes the package, not code execution in this directory.
    // Bind trust-requiring product hosts to the same revocable directory lease as plugins.
    let requires_directory = deployment.scope == EditorExtensionScope::Workspace
        || deployment.workspace_trust == WorkspaceTrustRequirement::Required;
    let authority: Arc<dyn ActivationAuthority> = if requires_directory {
        let authorization = authorization.ok_or(ExtensionHostError::AuthorityDenied)?;
        authorization
            .ensure_active()
            .map_err(|_| ExtensionHostError::AuthorityDenied)?;
        Arc::new(DirActivationAuthority {
            source: Arc::clone(&deployment.authority),
            authorization: authorization.clone(),
        })
    } else {
        Arc::clone(&deployment.authority)
    };
    let mut command = deployment.command.clone();
    if deployment.scope == EditorExtensionScope::Workspace
        && command.is_node_host()
        && let Some(pipe) = std::env::var_os("ASH_EXTENSION_DEBUG_PIPE")
        && let Some(root) = std::env::var_os("ASH_EXTENSION_DEVELOPMENT_ROOT")
        && let Ok(source) = ash_core_plugins::LocalPluginPackage::load(root)
        && source.package_digest().as_str() == deployment.package_digest
    {
        command = command.with_development_pipe(pipe);
    }
    Ok(PreparedExtension {
        command,
        activation: ExtensionActivationSpec::new(
            deployment.params.clone(),
            activation_generation,
            authority,
        ),
    })
}

struct DirActivationAuthority {
    source: Arc<dyn ActivationAuthority>,
    authorization: Authorization,
}

impl ActivationAuthority for DirActivationAuthority {
    fn authorizes(&self) -> bool {
        self.authorization.ensure_active().is_ok() && self.source.authorizes()
    }

    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        self.authorization.ensure_active().ok()?;
        let source = self.source.acquire()?;
        if self.authorization.ensure_active().is_err() {
            drop(source);
            return None;
        }
        Some(Box::new(DirActivationLease {
            _source: source,
            _authorization: self.authorization.clone(),
        }))
    }
}

struct DirActivationLease {
    _source: Box<dyn ActivationLease>,
    _authorization: Authorization,
}

impl ActivationLease for DirActivationLease {}
