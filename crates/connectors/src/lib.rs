//! Application registration, tool ownership and permissions shared by Ash hosts.
//! Transport implementations supply the remote connector and account server types.
//! This crate never starts a server or reads credentials.

mod accounts;
mod catalog;
mod permissions;

pub use accounts::AccountServer;
pub use accounts::Accounts;
pub use catalog::ConnectedTool;
pub use catalog::PackageSource;
pub use catalog::ToolDetails;
pub use catalog::ToolSummary;
pub use permissions::ToolPermissionBinding;
pub use permissions::set_provider_permission;

use ash_core_plugins::EditorExtensionPolicy;
use ash_extension_api::CapabilityToolContribution;
use ash_tools::ToolDefinition;
use std::collections::BTreeMap;

/// A product adapter owns its native definitions and validates exact authority.
pub struct App {
    pub id: &'static str,
    pub packages: &'static [&'static str],
    pub tool_set: &'static str,
    /// None means discovery failed. An empty catalog is a successful result.
    pub native_tools: fn() -> Option<Vec<(ToolDefinition, bool)>>,
    pub owns_native: fn(&CapabilityToolContribution, &ToolDefinition) -> bool,
}

/// Static ownership is independent of which apps are enabled in a profile.
/// A disabled app's tool set stays reserved.
pub struct AppCatalog(pub &'static [App]);

/// The host chooses one login route. Revoking an account cannot enable another.
pub enum SignIn<R> {
    ProductAccount,
    RemoteMcp(R),
}

pub struct RegisteredApp<R> {
    app: &'static App,
    sign_in: SignIn<R>,
}

impl<R> RegisteredApp<R> {
    pub fn id(&self) -> &'static str {
        self.app.id
    }

    pub fn remote(&self) -> Option<&R> {
        match &self.sign_in {
            SignIn::ProductAccount => None,
            SignIn::RemoteMcp(connector) => Some(connector),
        }
    }

    fn native_tools(&self) -> Option<Vec<(ToolDefinition, bool)>> {
        match self.sign_in {
            SignIn::ProductAccount => (self.app.native_tools)(),
            SignIn::RemoteMcp(_) => Some(Vec::new()),
        }
    }
}

/// Immutable per-profile selection of trusted apps and their transport bindings.
pub struct AppRegistry<R>(BTreeMap<&'static str, RegisteredApp<R>>);

impl<R> Default for AppRegistry<R> {
    fn default() -> Self {
        Self(BTreeMap::new())
    }
}

impl AppCatalog {
    pub fn register<R>(
        &self,
        hosts: impl IntoIterator<Item = (&'static str, SignIn<R>)>,
    ) -> Result<AppRegistry<R>, String> {
        let mut registry = AppRegistry::default();
        for (id, sign_in) in hosts {
            let app = self
                .0
                .iter()
                .find(|app| app.id == id)
                .ok_or_else(|| format!("Unknown built-in app {id}"))?;
            if registry
                .0
                .insert(id, RegisteredApp { app, sign_in })
                .is_some()
            {
                return Err(format!("Duplicate built-in app {id}"));
            }
        }
        Ok(registry)
    }
}

impl<R> AppRegistry<R> {
    pub fn get(&self, id: &str) -> Option<&RegisteredApp<R>> {
        self.0.get(id)
    }

    pub fn same_hosts(&self, other: &Self) -> bool {
        let hosts = |app: &RegisteredApp<R>| (app.id(), app.remote().is_some());
        self.0.values().map(hosts).eq(other.0.values().map(hosts))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn accepts_package(&self, package: &str) -> bool {
        !self
            .0
            .values()
            .any(|registered| registered.app.packages.contains(&package))
    }

    pub fn remotes(&self) -> impl Iterator<Item = &R> {
        self.0.values().filter_map(RegisteredApp::remote)
    }

    pub fn enabled(&self, policy: &EditorExtensionPolicy) -> Vec<&'static str> {
        self.0
            .keys()
            .copied()
            .filter(|id| policy.is_extension_enabled(id))
            .collect()
    }
}

#[cfg(test)]
mod tests;
