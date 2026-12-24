//! JSON-RPC application boundary between product clients and Ash's domain components.

mod app_tools_host;
mod ash_apps;
mod browser_favicons;
mod browser_host;
mod browser_tool;
mod client_host;
mod codebase_retrieval_context;
mod codebase_retrieval_tool;
mod dir_grants;
mod dynamic_tools;
mod execution_environments;
mod extension_packages_editor_extensions;
mod extension_tools;
mod git_service;
mod host_resource_host;
mod host_runtime;
mod ide_registry;
mod lightweight_model;
mod local;
mod local_attachments;
mod local_tools;
mod model_catalog;
mod model_provider_error;
mod network_policy;
mod product_services;
mod resource_store;
mod server;
mod session_runtime_provider;
mod text_document_host;
mod tool_composition;
mod trace;

pub use ash_external_ext::packages::ExtensionRoot;
pub use ash_external_ext::packages::ExtensionRootKind;
pub use ash_slash_commands::SlashCommandCatalog;
pub use ash_slash_commands::SlashCommandCatalogError;
pub use dynamic_tools::DynamicToolCompositionError;
pub use extension_packages_editor_extensions::ExtensionsEditorExtensionAdmission;
pub use extension_packages_editor_extensions::ExtensionsEditorExtensionAdmissionLease;
pub use extension_packages_editor_extensions::ExtensionsEditorExtensionBinding;
pub use guardian_v2::ProviderReviewModel;
pub use guardian_v2::ReviewModelResolutionError;
pub use guardian_v2::ReviewModelResolver;
pub use local::AppServerOptions;
pub use local::BuiltInSkillRoot;
pub use local::CodebaseProviders;
pub use local::LocalConnectorRuntime;
pub use local::LocalDirConfigOptions;
pub use local::LocalProfileRuntime;
pub use local::OpenAppServerError;
pub use local::SessionStateMode;
pub use local::open_app_server;
pub use local::open_app_server_with_cloud_providers;
pub use local::open_app_server_with_codebase_providers;
pub use product_services::LocalProductServicesConfig;
pub use server::AppServer;
pub use server::CodebaseModels;
pub use server::ConnectionNotifications;
pub use server::ConnectionState;

#[cfg(test)]
#[path = "server_tests.rs"]
mod tests;

#[cfg(test)]
use server::test_shell;

mod product_discovery;
mod shared_runtimes;
mod startup;
pub use product_discovery::load_discovered_product_services;
pub use startup::run;

mod managed;

mod image_references;
mod time_context;

mod task_delivery_host;

mod github_authentication;
mod github_extension;

/// Stateless diff protocol adapter supplied by the product composition boundary.
///
/// Keeping the function pointer here prevents business adapter edits from invalidating
/// the shared runtime. It carries no connection, configuration, or domain state.
pub type DiffRequestHandler =
    fn(
        &serde_json::Value,
    ) -> Result<serde_json::Value, ash_app_server_protocol::protocol::error::AppServerError>;

/// Product-specific callbacks. Runtime state and registration order belong to the server.
#[derive(Clone, Copy)]
pub struct HostAdapters {
    pub diff: DiffRequestHandler,
    pub install_item_tools: InstallItemTools,
}

pub type InstallItemTools = fn(
    &mut ash_extension_api::ExtensionRegistryBuilder,
    std::sync::Arc<ash_extension_api::ExtensionItemStore>,
);

#[cfg(test)]
const TEST_ADAPTERS: HostAdapters = HostAdapters {
    diff: ash_app_server_diff::compute,
    install_item_tools: sleep::install,
};

mod session_environment;

#[deny(dead_code)]
mod tool_descriptions {
    include!(concat!(env!("OUT_DIR"), "/tool_descriptions.rs"));
}

#[deny(dead_code)]
mod computer_use_tool_descriptions {
    include!(concat!(
        env!("OUT_DIR"),
        "/computer_use_tool_descriptions.rs"
    ));
}
