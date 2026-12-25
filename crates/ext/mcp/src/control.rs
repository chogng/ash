use crate::McpRuntimeStatusSnapshot;
use crate::McpServerRuntimeIntent;
use crate::McpServerRuntimeState;
use crate::McpServerRuntimeStatus;
use crate::status::http_origin;
use ash_config::McpConfig;
use ash_config::McpServerEnablement;
use ash_config::McpServerId;
use ash_config::McpTransportConfig;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::mpsc;
use std::time::Duration;
use tokio::sync::Notify;

/// Process-local connection overrides and the last catalog installed by the host.
/// Desired intent may change while the preceding catalog is still serving requests.
#[derive(Default)]
pub struct McpRuntimeControl {
    state: Mutex<State>,
    installed: Notify,
}

struct State {
    chat_providers: crate::McpChatProviders,
    intents: BTreeMap<McpServerId, McpServerRuntimeIntent>,
    active: McpRuntimeStatusSnapshot,
    subscribers: Vec<mpsc::Sender<()>>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            chat_providers: crate::McpChatProviders::default(),
            intents: BTreeMap::new(),
            active: McpRuntimeStatusSnapshot::empty(1),
            subscribers: Vec::new(),
        }
    }
}

impl State {
    fn notify(&mut self) {
        self.subscribers
            .retain(|subscriber| subscriber.send(()).is_ok());
    }
}

impl McpRuntimeControl {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn intents(&self) -> BTreeMap<McpServerId, McpServerRuntimeIntent> {
        self.state().intents.clone()
    }

    pub fn set_intent(&self, server: McpServerId, intent: McpServerRuntimeIntent) {
        let mut state = self.state();
        if state.intents.insert(server, intent) != Some(intent) {
            state.notify();
        }
    }

    /// OAuth credentials may change without changing the desired connection state.
    pub fn reconcile(&self, server: McpServerId, intent: McpServerRuntimeIntent) {
        let mut state = self.state();
        state.intents.insert(server, intent);
        state.notify();
    }

    pub fn subscribe(&self) -> mpsc::Receiver<()> {
        let (sender, receiver) = mpsc::channel();
        self.state().subscribers.push(sender);
        receiver
    }

    pub fn publish_status(&self, status: McpRuntimeStatusSnapshot) {
        self.publish_catalog(status, crate::McpChatProviders::default());
    }

    pub fn publish_catalog(
        &self,
        status: McpRuntimeStatusSnapshot,
        chat_providers: crate::McpChatProviders,
    ) {
        let mut state = self.state();
        state.active = status;
        state
            .chat_providers
            .retire_replaced_documents(&chat_providers);
        state.chat_providers = chat_providers;
        drop(state);
        self.installed.notify_waiters();
    }

    /// Avoid holding the control mutex across stdio. A replacement catalog
    /// retires the old result even if the process replied during the switch.
    pub async fn chat_provider(
        &self,
        server: &str,
        generation: u64,
        input: serde_json::Value,
    ) -> Option<String> {
        let providers = {
            let state = self.state();
            if state.active.catalog_generation != generation {
                return None;
            }
            state.chat_providers.clone()
        };
        let output = providers.project(server, generation, input).await?;
        (self.state().active.catalog_generation == generation).then_some(output)
    }

    pub async fn wait_for_disconnect(&self, server: &McpServerId, timeout: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            // Subscribe before inspecting the installed catalog so a concurrent
            // publication cannot be missed. Intent alone never authorizes revocation.
            let installed = self.installed.notified();
            if !self
                .state()
                .active
                .server(server.as_str())
                .is_some_and(|entry| {
                    matches!(
                        entry.state,
                        McpServerRuntimeState::Connected | McpServerRuntimeState::Stale
                    )
                })
            {
                return true;
            }
            if tokio::time::Instant::now() >= deadline
                || tokio::time::timeout_at(deadline, installed).await.is_err()
            {
                return false;
            }
        }
    }

    /// Projects configuration and process-local overrides against one installed generation.
    pub fn status(&self, config: &McpConfig) -> McpRuntimeStatusSnapshot {
        let state = self.state();
        let generation = state.active.catalog_generation;
        let mut servers: BTreeMap<_, _> = state
            .active
            .servers
            .iter()
            .map(|server| (server.server_id.clone(), server.clone()))
            .collect();
        for server in config.servers.values() {
            let intent = state.intents.get(&server.id);
            let active = servers.remove(server.id.as_str());
            let (connection, diagnostic) = match (server.enablement, intent, active.as_ref()) {
                (
                    McpServerEnablement::Disabled,
                    None | Some(McpServerRuntimeIntent::Disconnect),
                    _,
                ) => (McpServerRuntimeState::Disabled, None),
                (_, _, Some(status)) => (status.state, status.diagnostic.clone()),
                (_, Some(McpServerRuntimeIntent::Disconnect), None) => {
                    (McpServerRuntimeState::Disconnected, None)
                }
                (_, _, None) => (
                    McpServerRuntimeState::Unavailable,
                    Some("MCP server is not present in the active runtime".into()),
                ),
            };
            let status = McpServerRuntimeStatus {
                server_id: server.id.to_string(),
                display_name: server.display_name.clone(),
                state: connection,
                diagnostic,
                http_origin: match &server.transport {
                    McpTransportConfig::Stdio { .. } => None,
                    McpTransportConfig::StreamableHttp { url } => http_origin(url),
                },
                catalog_generation: active.as_ref().map_or(generation, |s| s.catalog_generation),
                connection_generation: active.as_ref().and_then(|s| s.connection_generation),
                tool_count: active.as_ref().map_or(0, |s| s.tool_count),
            };
            servers.insert(status.server_id.clone(), status);
        }
        McpRuntimeStatusSnapshot {
            catalog_generation: generation,
            servers: servers.into_values().collect(),
        }
    }
}

#[cfg(test)]
#[path = "control_tests.rs"]
mod tests;
