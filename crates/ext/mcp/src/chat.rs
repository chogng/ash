//! App-only chat sessions, archive imports and document operations use the same installed package lease and live MCP
//! connection as other tools. The desktop cannot select arbitrary tool names.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;

use ash_async_utils::CancellationSource;
use ash_protocol::ToolName;
use ash_tools::ToolContent;
use ash_tools::ToolOutputStatus;

use crate::composition::ConnectorInvocationFence;
use crate::composition::McpInvocationAuthority;
use crate::composition::McpInvocationTransport;
use crate::connector::RuntimeInvocationFence;
use crate::runtime::McpRuntimeOwner;

#[derive(Clone, Default)]
pub struct McpChatProviders {
    owner: Weak<McpRuntimeOwner>,
    routes: BTreeMap<String, ChatRoute>,
}

#[derive(Clone)]
struct ChatRoute {
    tool: ToolName,
    package: Arc<dyn RuntimeInvocationFence>,
    kind: RouteKind,
}

#[derive(Clone)]
enum RouteKind {
    Standalone,
    Archive,
    Document(Arc<DocumentBindings>),
    Connected(Arc<ConnectorInvocationFence>),
}

/// Only the native session broker supplies these routing fields. They are never forwarded.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StandaloneRequest<T = SessionRequest> {
    package_digest: String,
    request: T,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectedRequest {
    connector_id: String,
    connection_generation: u64,
    package_digest: String,
    request: SessionRequest,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum SessionRequest {
    List {},
    Read {
        session_id: String,
    },
    Respond {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        project_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
    },
}

/// A user-selected file is streamed to a local reader only. This shape is
/// deliberately disjoint from connected chat operations and has no file paths.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum ArchiveRequest {
    Describe {},
    Append {
        transfer_id: String,
        index: u16,
        data: String,
        #[serde(rename = "final")]
        complete: bool,
    },
    Read {
        transfer_id: String,
        index: u16,
    },
    Discard {
        transfer_id: String,
    },
}

/// Window bindings are random opaque handles. No local paths, tool names or
/// application commands can be selected by the caller.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum DocumentRequest {
    Describe {},
    Connect {},
    Disconnect {
        id: String,
    },
    #[serde(rename_all = "camelCase")]
    Bind {
        id: String,
        session_id: String,
        thread_id: String,
    },
}

impl DocumentRequest {
    fn valid(&self) -> bool {
        let token = |value: &str| value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit());
        match self {
            Self::Describe {} | Self::Connect {} => true,
            Self::Disconnect { id } => token(id),
            Self::Bind {
                id,
                session_id,
                thread_id,
            } => {
                token(id)
                    && (1..=512).contains(&session_id.len())
                    && (1..=512).contains(&thread_id.len())
            }
        }
    }
}

/// One installed server generation owns these grants. A handle can be bound once
/// and never travels in a model argument, approval record or saved tool result.
#[derive(Default)]
pub(crate) struct DocumentBindings {
    handles: Mutex<BTreeMap<(String, String), String>>,
}

impl DocumentBindings {
    fn bind(&self, session: String, thread: String, id: String) -> Option<()> {
        let mut handles = self.handles.lock().ok()?;
        let key = (session, thread);
        if handles.contains_key(&key) || handles.values().any(|value| *value == id) {
            return None;
        }
        handles.insert(key, id);
        Some(())
    }

    fn disconnect(&self, id: &str) {
        if let Ok(mut handles) = self.handles.lock() {
            handles.retain(|_, value| value != id);
        }
    }

    pub(crate) fn visible(&self, session: &str) -> bool {
        self.handles
            .lock()
            .is_ok_and(|handles| handles.keys().any(|(s, _)| s == session))
    }

    pub(crate) fn handle(&self, session: &str, thread: &str) -> Option<String> {
        self.handles
            .lock()
            .ok()?
            .get(&(session.to_owned(), thread.to_owned()))
            .cloned()
    }
}

impl ArchiveRequest {
    fn valid(&self) -> bool {
        let transfer_id = match self {
            Self::Describe {} => return true,
            Self::Append {
                transfer_id,
                index,
                data,
                ..
            } => {
                if *index >= 512 || data.is_empty() || data.len() > 174_764 {
                    return false;
                }
                transfer_id
            }
            Self::Read { transfer_id, index } if *index < 512 => transfer_id,
            Self::Read { .. } => return false,
            Self::Discard { transfer_id } => transfer_id,
        };
        transfer_id.len() == 36
            && transfer_id.bytes().enumerate().all(|(i, byte)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    byte == b'-'
                } else {
                    byte.is_ascii_hexdigit()
                }
            })
    }
}

impl McpChatProviders {
    pub(crate) fn discover(
        owner: &Arc<McpRuntimeOwner>,
        authorities: &BTreeMap<ash_config::McpServerId, McpInvocationAuthority>,
    ) -> Self {
        let mut routes = BTreeMap::new();
        for tool in owner.app_definitions() {
            let Some(binding) = owner.resolve(&tool.name) else {
                continue;
            };
            let server = binding.remote().server();
            let Some(authority) = authorities.get(server) else {
                continue;
            };
            let Some(package) = &authority.runtime_fence else {
                continue;
            };
            // Approval for model-visible tools remains on the normal Turn path.
            if owner
                .definitions()
                .iter()
                .any(|entry| entry.name == tool.name)
            {
                continue;
            }
            let kind = match (binding.remote().remote_name(), &authority.connector_fence) {
                ("document_provider", None)
                    if package.chat_session_digest().is_some()
                        && server.as_str().starts_with("marketplace:")
                        && !server.as_str().ends_with(":mcp:chat-session")
                        && !server.as_str().ends_with(":mcp:chat-archive")
                        && matches!(authority.transport, McpInvocationTransport::Stdio { .. }) =>
                {
                    RouteKind::Document(Arc::default())
                }
                ("chat_archive", None)
                    if package.chat_session_digest().is_some()
                        && (server.as_str().starts_with("marketplace:")
                            || server.as_str().starts_with("plugin:"))
                        && server.as_str().ends_with(":mcp:chat-archive")
                        && matches!(authority.transport, McpInvocationTransport::Stdio { .. }) =>
                {
                    RouteKind::Archive
                }
                ("chat_session", Some(connection))
                    if package.chat_session_digest().is_some()
                        && !server.as_str().ends_with(":mcp:chat-archive") =>
                {
                    RouteKind::Connected(Arc::clone(connection))
                }
                // Standalone sessions run only in the installed marketplace process.
                // A remote service always needs an authorized connector.
                ("chat_session", None)
                    if package.chat_session_digest().is_some()
                        && server.as_str().starts_with("marketplace:")
                        && server.as_str().ends_with(":mcp:chat-session")
                        && matches!(authority.transport, McpInvocationTransport::Stdio { .. }) =>
                {
                    RouteKind::Standalone
                }
                _ => continue,
            };
            routes.insert(
                server.to_string(),
                ChatRoute {
                    tool: tool.name.clone(),
                    package: Arc::clone(package),
                    kind,
                },
            );
        }
        Self {
            owner: Arc::downgrade(owner),
            routes,
        }
    }

    pub(crate) fn documents(&self, server: &str) -> Option<&Arc<DocumentBindings>> {
        match &self.routes.get(server)?.kind {
            RouteKind::Document(bindings) => Some(bindings),
            _ => None,
        }
    }

    pub(crate) fn project(
        &self,
        server: &str,
        generation: u64,
        input: serde_json::Value,
    ) -> Option<String> {
        let route = self.routes.get(server)?;
        let fence = &route.package;
        let owner = self.owner.upgrade()?;
        if owner.status().catalog_generation != generation || !fence.authorizes() {
            return None;
        }
        let _lease = fence.acquire()?;
        let invoke = |input| {
            let prepared = owner.prepare_call(&route.tool, input).ok()?;
            let cancellation = CancellationSource::new();
            owner.call(prepared, cancellation.token(), None, None).ok()
        };
        let output = match &route.kind {
            RouteKind::Standalone => {
                let bound: StandaloneRequest = serde_json::from_value(input).ok()?;
                if Some(bound.package_digest.as_str()) != fence.chat_session_digest() {
                    return None;
                }
                invoke(serde_json::to_value(bound.request).ok()?)?
            }
            RouteKind::Document(bindings) => {
                let bound: StandaloneRequest<DocumentRequest> =
                    serde_json::from_value(input).ok()?;
                if Some(bound.package_digest.as_str()) != fence.chat_session_digest()
                    || !bound.request.valid()
                {
                    return None;
                }
                match bound.request {
                    DocumentRequest::Bind {
                        id,
                        session_id,
                        thread_id,
                    } => {
                        let tools: Vec<_> = owner
                            .definitions()
                            .iter()
                            .filter(|tool| {
                                owner.resolve(&tool.name).is_some_and(|binding| {
                                    binding.remote().server().as_str() == server
                                })
                            })
                            .map(|tool| &tool.name)
                            .collect();
                        if tools.is_empty() {
                            return None;
                        }
                        // The plugin confirms the pending handle, never the Chat identity or catalog.
                        let output = invoke(serde_json::json!({"action":"bind", "id":id}))?;
                        let [ToolContent::Text(text)] = output.content() else {
                            return None;
                        };
                        if output.status() != ToolOutputStatus::Success
                            || !fence.authorizes()
                            || serde_json::from_str::<serde_json::Value>(text).ok()?["kind"]
                                != "bound"
                        {
                            return None;
                        }
                        bindings.bind(session_id, thread_id, id)?;
                        return Some(serde_json::json!({"kind":"bound","tools":tools}).to_string());
                    }
                    request => {
                        if let DocumentRequest::Disconnect { id } = &request {
                            bindings.disconnect(id);
                        }
                        invoke(serde_json::to_value(request).ok()?)?
                    }
                }
            }
            RouteKind::Archive => {
                let bound: StandaloneRequest<ArchiveRequest> =
                    serde_json::from_value(input).ok()?;
                if Some(bound.package_digest.as_str()) != fence.chat_session_digest()
                    || !bound.request.valid()
                {
                    return None;
                }
                invoke(serde_json::to_value(bound.request).ok()?)?
            }
            RouteKind::Connected(connection) => {
                let bound: ConnectedRequest = serde_json::from_value(input).ok()?;
                if bound.connector_id != connection.connector_id.as_str()
                    || bound.connection_generation != connection.connection_generation.get()
                    || Some(bound.package_digest.as_str()) != fence.chat_session_digest()
                {
                    return None;
                }
                let request = serde_json::to_value(bound.request).ok()?;
                let output = connection.authority.with_authorized_invocation(
                    &connection.connector_id,
                    connection.connection_generation,
                    &connection.definition_digest,
                    || invoke(request),
                )??;
                if !connection.authority.authorizes(
                    &connection.connector_id,
                    connection.connection_generation,
                    &connection.definition_digest,
                ) {
                    return None;
                }
                output
            }
        };
        let [ToolContent::Text(text)] = output.content() else {
            return None;
        };
        if output.status() != ToolOutputStatus::Success
            || text.len() > 262_144
            || !fence.authorizes()
        {
            return None;
        }
        Some(text.clone())
    }
}

#[cfg(test)]
#[path = "chat_tests.rs"]
mod tests;
