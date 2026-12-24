//! Product assembly for the shared App Server runtime and concrete request adapters.

pub use ash_app_server_runtime::*;

#[cfg(all(feature = "rust-live", debug_assertions))]
mod live_diff;

#[cfg(not(all(feature = "rust-live", debug_assertions)))]
use ash_app_server_diff::compute;
#[cfg(all(feature = "rust-live", debug_assertions))]
use live_diff::compute;

const ADAPTERS: HostAdapters = HostAdapters {
    diff: compute,
    install_item_tools: sleep::install,
};

/// Opens the product's shared runtime with its concrete adapters.
pub async fn open_app_server(options: AppServerOptions) -> Result<AppServer, OpenAppServerError> {
    ash_app_server_runtime::open_app_server(
        options.with_build_info(build_identity::current()),
        ADAPTERS,
    )
    .await
}

/// Opens the product runtime with explicit cloud codebase providers.
pub async fn open_app_server_with_cloud_providers(
    options: AppServerOptions,
    providers: ash_cloud_codebase::CloudCodebaseProviderRegistry,
) -> Result<AppServer, OpenAppServerError> {
    ash_app_server_runtime::open_app_server_with_cloud_providers(
        options.with_build_info(build_identity::current()),
        providers,
        ADAPTERS,
    )
    .await
}

/// Opens the product runtime with explicit semantic and remote codebase providers.
pub async fn open_app_server_with_codebase_providers(
    options: AppServerOptions,
    providers: CodebaseProviders,
) -> Result<AppServer, OpenAppServerError> {
    ash_app_server_runtime::open_app_server_with_codebase_providers(
        options.with_build_info(build_identity::current()),
        providers,
        ADAPTERS,
    )
    .await
}

/// Runs this product's listening entrypoint with its concrete adapters.
pub fn run(arguments: impl IntoIterator<Item = String>) -> Result<(), String> {
    ash_app_server_runtime::run(arguments, ADAPTERS, build_identity::current())
}
