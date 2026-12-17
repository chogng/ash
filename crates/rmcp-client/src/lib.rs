//! Low-level MCP client sessions built on the official RMCP SDK.

mod client;
mod error;
mod handler;
mod http_auth;
pub use http_auth::HttpCredentialLease;
pub use http_auth::HttpCredentialProvider;
pub use http_auth::HttpCredentialScope;
mod transport;

pub use client::{RmcpClient, RmcpClientOptions, RmcpTimeouts};
pub use error::RmcpClientError;
pub use handler::{HostFuture, McpClientEvent, McpClientHost, McpElicitation, NoopMcpClientHost};
pub use rmcp::ErrorData as RmcpErrorData;
pub use rmcp::model::ClientConfig as ClientInfo;
pub use rmcp::model::InitializeResult as ServerInfo;
pub use rmcp::model::RequestId as McpRequestId;
pub use rmcp::model::{
    CallToolRequestParams, CallToolResult, ContentBlock, ElicitRequestParams, ElicitResult,
    ElicitationAction, Implementation, JsonObject, ListToolsResult, PaginatedRequestParams,
    ProgressNotificationParam, ReadResourceRequestParams, ReadResourceResult, ResourceContents,
    Tool,
};
pub use transport::LocalStdioServerLauncher;
pub use transport::StdioServerLauncher;
pub use transport::StdioTransport;
pub use transport::{BearerToken, HttpAuthorization, StdioServerCommand, StreamableHttpServer};

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;

#[cfg(test)]
mod process_tests;
