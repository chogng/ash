//! Product adapters for the shared connector catalog. A profile selects the
//! login routes and trusted local packages once.
mod bundled;
pub(crate) use bundled::BundledPlugin;

use crate::github_authentication::GitHubAuthenticationProvider;
use crate::github_extension;
use ash_connectors::AccountServer;
use ash_connectors::AppCatalog;
use ash_connectors::SignIn;
use ash_core_plugins::EditorExtensionPolicy;
use ash_mcp_extension::BuiltInHttpConnector;
use ash_mcp_extension::StandaloneMcpServer;
use std::path::Path;
use std::sync::Arc;

pub(crate) type AppRegistry = ash_connectors::AppRegistry<BuiltInHttpConnector>;
pub(crate) type RegisteredApp = ash_connectors::RegisteredApp<BuiltInHttpConnector>;
pub(crate) type Accounts = ash_connectors::Accounts<StandaloneMcpServer>;

// Only product-selected apps can own built-in tool sets or supersede marketplace IDs.
const SCIENCE: ash_connectors::App = ash_connectors::App {
    id: "ash.science",
    packages: &["ash.science@ash"],
    tool_set: "core.science",
    native_tools: Vec::new,
    owns_native: |_, _| false,
};

pub(crate) const CATALOG: AppCatalog = AppCatalog(&[github_extension::APP, SCIENCE]);

pub(crate) fn bundled_plugins(
    home: &Path,
    policy: &Arc<EditorExtensionPolicy>,
) -> Vec<Arc<BundledPlugin>> {
    [&SCIENCE]
        .into_iter()
        .filter_map(|app| BundledPlugin::open(app, home, policy.clone()))
        .collect()
}

pub(crate) fn register(
    github: Option<SignIn<BuiltInHttpConnector>>,
    bundled: &[Arc<BundledPlugin>],
) -> Result<AppRegistry, String> {
    CATALOG.register(
        github
            .map(|route| (github_extension::ID, route))
            .into_iter()
            .chain(
                bundled
                    .iter()
                    .map(|plugin| (plugin.app.id, SignIn::NotRequired)),
            ),
    )
}

pub(crate) fn accounts(
    apps: &AppRegistry,
    github: Option<&Arc<GitHubAuthenticationProvider>>,
    policy: &Arc<EditorExtensionPolicy>,
) -> Accounts {
    let github = github
        .and_then(|provider| {
            github_extension::GitHubAccountMcp::for_product(provider, policy.clone())
        })
        .map(|source| Box::new(source) as Box<dyn AccountServer<Server = StandaloneMcpServer>>);
    apps.accounts(github)
}

#[cfg(test)]
#[path = "ash_apps_tests.rs"]
mod tests;
