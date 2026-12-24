use super::ConnectionAuthority;
use super::ConnectionState;
use super::RpcError;
use super::result;
use ash_app_server_protocol::protocol::config::AgentToolInfo;
use ash_app_server_protocol::protocol::config::AgentToolOperation;
use ash_app_server_protocol::protocol::config::AgentToolState;
use ash_app_server_protocol::protocol::config::AgentToolsResult;
use ash_app_server_protocol::protocol::config::AgentToolsUpdateParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_http_client::ReqwestHttpClient;
use ash_http_client::Timeout;
use ash_http_client::TransportTimeouts;
use ash_package_store::tools::State;
use ash_package_store::tools::Tool;
use ash_protocol::ToolRuntime;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;

impl super::AppServer {
    /// One-shot profile operations. Only authenticated editor hosts can manage
    /// product-bound archives. No path, executable or download URL is supplied by a client.
    pub(super) async fn agent_tools(
        &self,
        connection: &ConnectionState,
        update: Option<AgentToolsUpdateParams>,
    ) -> Result<Value, RpcError> {
        if !matches!(
            connection.authority,
            ConnectionAuthority::ProductHost
                | ConnectionAuthority::RemoteHost
                | ConnectionAuthority::Browser
        ) {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let home = self
            .home
            .as_ref()
            .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
            .root();
        let mut check = None;
        if let Some(params) = update {
            let tool = Tool::for_host(home, params.runtime.name())
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            let unavailable = |error: std::io::Error| {
                RpcError::with_details(
                    -32010,
                    AppServerErrorName::CoreOperationFailed,
                    error.to_string(),
                )
            };
            match params.operation {
                AgentToolOperation::Check => check = Some(params.runtime),
                AgentToolOperation::Disable => tool.set_enabled(false).map_err(unavailable)?,
                AgentToolOperation::Enable => tool.set_enabled(true).map_err(unavailable)?,
                AgentToolOperation::Repair => {
                    let network = tool
                        .download_network(
                            self.network_policy.clone(),
                            TransportTimeouts::new(
                                Timeout::After(Duration::from_secs(30)),
                                Timeout::Disabled,
                                Timeout::Disabled,
                                Timeout::After(Duration::from_secs(300)),
                            ),
                        )
                        .map_err(|_| {
                            RpcError::new(-32010, AppServerErrorName::CoreOperationFailed)
                        })?;
                    let client = ReqwestHttpClient::with_network(network).map_err(|_| {
                        RpcError::new(-32010, AppServerErrorName::CoreOperationFailed)
                    })?;
                    tool.reinstall(&client).await.map_err(unavailable)?;
                }
            }
        }
        result(&AgentToolsResult {
            tools: [ToolRuntime::Node, ToolRuntime::Python]
                .into_iter()
                .map(|runtime| info(home, runtime, check == Some(runtime)))
                .collect(),
        })
    }
}

fn info(home: &Path, runtime: ToolRuntime, check: bool) -> AgentToolInfo {
    let Some(tool) = Tool::for_host(home, runtime.name()) else {
        return AgentToolInfo {
            runtime,
            state: AgentToolState::Unsupported,
            version: String::new(),
            installed_version: None,
            download_bytes: 0,
            installed_bytes: 0,
            sources: Vec::new(),
        };
    };
    let status = tool.status(check);
    if check {
        log::info!(
            "Agent tool integrity check runtime={} release={} state={:?} bytes={}",
            runtime.name(),
            tool.release().version,
            status.state,
            status.bytes
        );
    }
    AgentToolInfo {
        runtime,
        state: match status.state {
            State::Bundled => AgentToolState::Bundled,
            State::Ready => AgentToolState::Ready,
            State::Disabled => AgentToolState::Disabled,
            State::Missing => AgentToolState::Missing,
            State::Damaged => AgentToolState::Damaged,
            State::UpdateAvailable => AgentToolState::UpdateAvailable,
        },
        version: tool.release().version.clone(),
        installed_version: status.installed_version,
        download_bytes: tool.release().size,
        installed_bytes: status.bytes,
        sources: tool.release().sources(),
    }
}

#[cfg(test)]
#[path = "agent_tools_tests.rs"]
mod tests;
