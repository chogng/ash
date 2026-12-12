//! The catalog is portable. Only Windows x64 can register a desktop broker.

use std::sync::Arc;

use ash_http_client::OutboundNetworkPolicy;
use ash_protocol::ToolDefinition;

use crate::client_host::ClientHost;
use crate::tool_composition::ToolSource;

#[cfg(any(test, all(windows, target_arch = "x86_64")))]
mod policy;
#[cfg(any(test, all(windows, target_arch = "x86_64")))]
mod runtime;
mod spec;
#[cfg(test)]
mod tests;

pub(super) fn definitions() -> Vec<ToolDefinition> {
    spec::Tool::ALL
        .into_iter()
        .map(spec::Tool::definition)
        .collect()
}

#[cfg(any(test, all(windows, target_arch = "x86_64")))]
const PACKAGE: &str = "desktop-computer-use";

#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn tool_source(
    clients: &Arc<ClientHost>,
    network_policy: &OutboundNetworkPolicy,
    home: Option<&ash_home::AshHome>,
) -> Option<ToolSource> {
    use ash_computer_use_protocol::BINARY;
    use ash_install_context::InstallContext;

    use self::runtime::Source;
    use super::desktop_capabilities;

    let source = if desktop_capabilities::is_declared(PACKAGE) {
        Source::Download {
            home: home?.root().to_owned(),
            network_policy: network_policy.clone(),
        }
    } else {
        // The fixed development package and the live generation both own a bin directory.
        let context = InstallContext::current();
        let executable = context.package_layout()?.binary_directory().join(BINARY);
        if !executable.symlink_metadata().ok()?.is_file() {
            return None;
        }
        Source::Bundled(executable)
    };
    Some(source.bind(Arc::clone(clients)))
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub(super) fn tool_source(
    _: &Arc<ClientHost>,
    _: &OutboundNetworkPolicy,
    _: Option<&ash_home::AshHome>,
) -> Option<ToolSource> {
    None
}
