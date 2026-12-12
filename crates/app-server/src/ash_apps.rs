//! Product adapters for the shared connector catalog. A profile selects the
//! login routes once. Each directory supplies its own account-backed servers.
use crate::github_authentication::GitHubAuthenticationProvider;
use crate::github_extension;
use ash_connectors::AccountServer;
use ash_connectors::AppCatalog;
use ash_connectors::SignIn;
use ash_core_plugins::EditorExtensionPolicy;
use ash_mcp_extension::BuiltInHttpConnector;
use ash_mcp_extension::StandaloneMcpServer;
use std::sync::Arc;

pub(crate) type AppRegistry = ash_connectors::AppRegistry<BuiltInHttpConnector>;
pub(crate) type RegisteredApp = ash_connectors::RegisteredApp<BuiltInHttpConnector>;
pub(crate) type Accounts = ash_connectors::Accounts<StandaloneMcpServer>;

pub(crate) const CATALOG: AppCatalog = AppCatalog(&[github_extension::APP]);

pub(crate) fn register(
    github: Option<SignIn<BuiltInHttpConnector>>,
) -> Result<AppRegistry, String> {
    CATALOG.register(github.map(|route| (github_extension::ID, route)))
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
