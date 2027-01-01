use crate::server::notification_queue::NotificationQueue;
use ash_app_server_protocol::protocol::registry::HostMethod;
use ash_app_server_protocol::protocol::registry::HostRequest;
use ash_app_server_protocol::protocol::registry::ServerNotificationMethod;
use ash_app_server_protocol::protocol::text_document::TextDocumentTurnFinished;
use ash_app_server_protocol::protocol::text_document::TextDocumentTurnOutcome;
use ash_app_server_protocol::rpc::JsonRpcError;
use ash_app_server_protocol::rpc::JsonRpcId;
use ash_app_server_protocol::rpc::JsonRpcNotification;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_app_server_protocol::rpc::JsonRpcResponse;
use ash_async_utils::CancellationToken;
use core_api::CoreError;
use core_api::TurnReceipt;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::oneshot;

pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
// Allow a large snapshot to upload before the desktop returns a detached job ID.
pub(crate) const CLOUD_TEST_TIMEOUT: Duration = Duration::from_secs(3900);

const RETIRED_REQUEST_LIMIT: usize = 1_024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum ClientHostError {
    CapabilityUnavailable,
    Cancelled(String),
    TimedOut,
    Failed(String),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TextDocumentMode {
    Client,
    FileSystem,
}

#[derive(Clone, Copy)]
pub(crate) struct AutomationAccess {
    pub(crate) scope: ash_automation::AutomationScope,
    pub(crate) allow_projects: bool,
}

impl Default for AutomationAccess {
    fn default() -> Self {
        Self {
            scope: ash_automation::AutomationScope::CodeOnly,
            allow_projects: false,
        }
    }
}

#[derive(Clone)]
pub(crate) struct TurnHostBinding {
    pub(crate) canvas: Option<crate::server::canvas::CanvasTurn>,
    pub(crate) automations: AutomationAccess,
    pub(crate) ide: Option<crate::ide_registry::IdeTarget>,
    pub(crate) connection_id: u64,
    pub(crate) text_documents: bool,
}

#[derive(Default)]
struct ClientHostState {
    owners: BTreeMap<u64, ClientHostOwner>,
    pending: BTreeMap<String, PendingRequest>,
    retired: BTreeMap<String, RetiredRequest>,
    retired_order: VecDeque<String>,
    next_request_id: u64,
}

struct ClientHostOwner {
    instance: String,
    automations: AutomationAccess,
    workflows: bool,
    app_tools: Option<ash_app_server_protocol::protocol::app_tools::AppToolsCapability>,
    outbound: NotificationQueue,
    text_documents: bool,
    ide_attachment: Arc<IdeAttachment>,
}

/// One logical product connection can have peers in several directory runtimes. They share
/// selection here; admitted Turns retain their own immutable target and approval owner.
#[derive(Default)]
pub(crate) struct IdeAttachment {
    state: Mutex<IdeAttachmentState>,
    // Peer identities borrow the authoritative Turn bindings; they never copy execution state.
    peers: Mutex<Vec<(Weak<ClientHost>, u64)>>,
}

#[derive(Default)]
struct IdeAttachmentState {
    selected: Option<crate::ide_registry::IdeTarget>,
    window_key: Option<String>,
}

impl std::fmt::Debug for IdeAttachment {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("IdeAttachment")
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum RetiredRequest {
    Completed,
    Abandoned,
    Cleanup { owner: u64 },
}

impl ClientHostState {
    fn retire(&mut self, request_id: String, outcome: RetiredRequest) {
        self.retired.insert(request_id.clone(), outcome);
        self.retired_order.push_back(request_id);
        while self.retired_order.len() > RETIRED_REQUEST_LIMIT {
            if let Some(oldest) = self.retired_order.pop_front() {
                self.retired.remove(&oldest);
            }
        }
    }
}

struct PendingRequest {
    connection_id: u64,
    sender: oneshot::Sender<Result<Value, ClientHostError>>,
}

// A response removes the registration before waking the caller. Every other exit must retire
// it so late responses remain valid and the client receives cancellation exactly once.
struct PendingRequestGuard<'a> {
    host: &'a ClientHost,
    owner: u64,
    request_id: &'a str,
}

impl Drop for PendingRequestGuard<'_> {
    fn drop(&mut self) {
        self.host.cancel_request(self.owner, self.request_id);
    }
}

/// Shared connection owner for server requests and the initiating Turn binding.
/// Browser and text-document domains keep their own state and consume this transport boundary.
#[derive(Default)]
pub(crate) struct ClientHost {
    admission: tokio::sync::Mutex<()>,
    state: Mutex<ClientHostState>,
    turns: Mutex<BTreeMap<(ash_protocol::ThreadId, ash_protocol::TurnId), Option<TurnHostBinding>>>,
}

impl ClientHost {
    pub(crate) fn register(
        &self,
        connection_id: u64,
        text_documents: bool,
        outbound: NotificationQueue,
    ) {
        let mut nonce = [0u8; 16];
        getrandom::getrandom(&mut nonce).expect("client host entropy must be available");
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owners
            .insert(
                connection_id,
                ClientHostOwner {
                    instance: format!("{:032x}", u128::from_be_bytes(nonce)),
                    automations: AutomationAccess::default(),
                    workflows: false,
                    app_tools: None,
                    outbound,
                    text_documents,
                    ide_attachment: Arc::default(),
                },
            );
    }

    /// Numeric connection IDs can be reused after a server restart. Never redirect queued edits.
    pub(crate) fn artifact_host(&self, connection: u64) -> Option<String> {
        let state = self.state.lock().ok()?;
        let owner = state.owners.get(&connection)?;
        owner
            .app_tools
            .as_ref()?
            .agents
            .then(|| owner.instance.clone())
    }

    pub(crate) fn artifact_connection(&self, instance: &str) -> Option<u64> {
        let state = self.state.lock().ok()?;
        state.owners.iter().find_map(|(id, owner)| {
            (owner.instance == instance && owner.app_tools.as_ref().is_some_and(|host| host.agents))
                .then_some(*id)
        })
    }

    pub(crate) fn register_app_tools(
        &self,
        connection_id: u64,
        capability: Option<ash_app_server_protocol::protocol::app_tools::AppToolsCapability>,
        automations: AutomationAccess,
        workflows: bool,
    ) {
        if let Some(owner) = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owners
            .get_mut(&connection_id)
        {
            owner.app_tools = capability;
            owner.automations = automations;
            owner.workflows = workflows;
        }
    }

    pub(crate) fn allows_workflows(&self, connection_id: u64) -> bool {
        self.state.lock().ok().is_some_and(|state| {
            state.owners.get(&connection_id).is_some_and(|owner| {
                owner.workflows && owner.app_tools.as_ref().is_some_and(|host| host.agents)
            })
        })
    }

    pub(crate) fn app_tools_capability(
        &self,
        connection_id: u64,
    ) -> Option<ash_app_server_protocol::protocol::app_tools::AppToolsCapability> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owners
            .get(&connection_id)
            .and_then(|owner| owner.app_tools.clone())
    }

    pub(crate) fn install_ide_attachment(
        self: &Arc<Self>,
        connection_id: u64,
        attachment: Arc<IdeAttachment>,
    ) {
        let installed = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(owner) = state.owners.get_mut(&connection_id) {
                owner.ide_attachment = Arc::clone(&attachment);
                true
            } else {
                false
            }
        };
        if installed {
            let host = Arc::downgrade(self);
            let mut peers = attachment
                .peers
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            peers.retain(|(peer, _)| peer.strong_count() > 0);
            if !peers
                .iter()
                .any(|(peer, id)| *id == connection_id && peer.ptr_eq(&host))
            {
                peers.push((host, connection_id));
            }
        }
    }

    /// A handoff cannot close the product connection while any directory peer still owns a Turn.
    pub(crate) fn has_pending_turns(&self, connection_id: u64) -> Result<bool, ClientHostError> {
        let attachment = self.ide_attachment(connection_id)?;
        if self.has_turn_binding(connection_id)? {
            return Ok(true);
        }
        let peers = attachment
            .peers
            .lock()
            .map_err(|_| ClientHostError::Failed("IDE peer registry lock poisoned".into()))?
            .clone();
        for (peer, id) in peers {
            if let Some(host) = peer.upgrade()
                && host
                    .ide_attachment(id)
                    .is_ok_and(|current| Arc::ptr_eq(&current, &attachment))
                && host.has_turn_binding(id)?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn has_turn_binding(&self, connection_id: u64) -> Result<bool, ClientHostError> {
        Ok(self
            .turns
            .lock()
            .map_err(|_| ClientHostError::Failed("client Turn binding lock poisoned".into()))?
            .values()
            .flatten()
            .any(|binding| binding.connection_id == connection_id))
    }

    /// Transfers a terminal's bindings without changing the Turn's frozen IDE or filesystem mode.
    /// Keep admission and tool host lookup serialized until the interaction broker commits.
    pub(crate) fn handoff_terminal_turns(
        &self,
        source: u64,
        thread_id: &ash_protocol::ThreadId,
        active_turns: &std::collections::BTreeSet<ash_protocol::TurnId>,
        commit: impl FnOnce(
            &std::collections::BTreeSet<ash_protocol::TurnId>,
            &dyn Fn(u64) -> bool,
        ) -> Option<u64>,
    ) -> bool {
        let Ok(mut turns) = self.turns.lock() else {
            return false;
        };
        {
            let Ok(state) = self.state.lock() else {
                return false;
            };
            if !state
                .owners
                .get(&source)
                .is_some_and(|owner| !owner.text_documents && owner.app_tools.is_none())
                || state
                    .pending
                    .values()
                    .any(|request| request.connection_id == source)
            {
                return false;
            }
        }
        let active_turns = active_turns
            .iter()
            .filter(|turn| {
                turns
                    .get(&(thread_id.clone(), (*turn).clone()))
                    .and_then(Option::as_ref)
                    .is_none_or(|binding| binding.connection_id == source)
            })
            .cloned()
            .collect();
        let Some(target) = commit(&active_turns, &|connection| self.is_connected(connection))
        else {
            return false;
        };
        for ((thread, turn), binding) in turns.iter_mut() {
            if thread == thread_id
                && active_turns.contains(turn)
                && let Some(binding) = binding
                && binding.connection_id == source
            {
                binding.connection_id = target;
            }
        }
        true
    }

    fn ide_attachment(&self, connection_id: u64) -> Result<Arc<IdeAttachment>, ClientHostError> {
        self.state
            .lock()
            .map_err(|_| ClientHostError::Failed("client host state lock poisoned".into()))?
            .owners
            .get(&connection_id)
            .map(|owner| Arc::clone(&owner.ide_attachment))
            .ok_or(ClientHostError::CapabilityUnavailable)
    }

    /// Terminal provenance survives disabling context sharing, without retaining editor objects.
    pub(crate) fn set_ide_window_key(
        &self,
        connection_id: u64,
        key: String,
    ) -> Result<(), ClientHostError> {
        self.ide_attachment(connection_id)?
            .state
            .lock()
            .map_err(|_| ClientHostError::Failed("IDE attachment lock poisoned".into()))?
            .window_key = Some(key);
        Ok(())
    }

    pub(crate) fn ide_window_key(
        &self,
        connection_id: u64,
    ) -> Result<Option<String>, ClientHostError> {
        Ok(self
            .ide_attachment(connection_id)?
            .state
            .lock()
            .map_err(|_| ClientHostError::Failed("IDE attachment lock poisoned".into()))?
            .window_key
            .clone())
    }

    pub(crate) fn select_ide(
        &self,
        connection_id: u64,
        target: Option<crate::ide_registry::IdeTarget>,
    ) -> Result<(), ClientHostError> {
        self.ide_attachment(connection_id)?
            .state
            .lock()
            .map_err(|_| ClientHostError::Failed("IDE attachment lock poisoned".into()))?
            .selected = target;
        Ok(())
    }

    pub(crate) fn selected_ide(
        &self,
        connection_id: u64,
    ) -> Result<Option<crate::ide_registry::IdeTarget>, ClientHostError> {
        Ok(self
            .ide_attachment(connection_id)?
            .state
            .lock()
            .map_err(|_| ClientHostError::Failed("IDE attachment lock poisoned".into()))?
            .selected
            .clone())
    }

    pub(crate) fn unregister(&self, connection_id: u64) {
        let pending = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            state.owners.remove(&connection_id);
            let ids = state
                .pending
                .iter()
                .filter(|(_, request)| request.connection_id == connection_id)
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            ids.into_iter()
                .filter_map(|id| {
                    state.retire(id.clone(), RetiredRequest::Abandoned);
                    state.pending.remove(&id)
                })
                .collect::<Vec<_>>()
        };
        // Bindings survive disconnect until the Turn terminates. Removing them would silently
        // change an editor execution into disk execution when the next tool is scheduled.
        for request in pending {
            let _ = request
                .sender
                .send(Err(ClientHostError::CapabilityUnavailable));
        }
    }

    #[cfg(test)]
    pub(crate) async fn submit_turn(
        &self,
        thread: &ash_protocol::ThreadId,
        connection: Option<u64>,
        document_mode: TextDocumentMode,
        submit: impl FnOnce() -> Result<TurnReceipt, CoreError>,
    ) -> Result<TurnReceipt, CoreError> {
        self.submit_turn_with_ide(thread, connection, document_mode, None, async || submit())
            .await
    }

    #[cfg(test)]
    pub(crate) async fn submit_turn_with_ide(
        &self,
        thread: &ash_protocol::ThreadId,
        connection: Option<u64>,
        document_mode: TextDocumentMode,
        expected_ide: Option<&str>,
        submit: impl AsyncFnOnce() -> Result<TurnReceipt, CoreError>,
    ) -> Result<TurnReceipt, CoreError> {
        self.submit_bound_turn(
            thread,
            connection,
            document_mode,
            expected_ide,
            crate::server::canvas::CanvasAccess::None,
            submit,
        )
        .await
    }

    pub(crate) async fn submit_bound_turn(
        &self,
        thread: &ash_protocol::ThreadId,
        connection: Option<u64>,
        document_mode: TextDocumentMode,
        expected_ide: Option<&str>,
        canvas: crate::server::canvas::CanvasAccess,
        submit: impl AsyncFnOnce() -> Result<TurnReceipt, CoreError>,
    ) -> Result<TurnReceipt, CoreError> {
        use crate::server::canvas::CanvasAccess;
        // Dispatch starts after publication. Serialize replay with the original admission.
        let _admission = self.admission.lock().await;
        let binding = connection
            .map(|connection_id| -> Result<TurnHostBinding, CoreError> {
                if canvas == CanvasAccess::Native {
                    return Ok(TurnHostBinding {
                        canvas: Some(crate::server::canvas::CanvasTurn::native()),
                        automations: Default::default(),
                        connection_id,
                        text_documents: false,
                        ide: None,
                    });
                }
                let (attachment, text_documents, automations) = {
                    let state = self.state.lock().map_err(|_| {
                        CoreError::Execution("client host state lock poisoned".into())
                    })?;
                    let owner = state.owners.get(&connection_id).ok_or_else(|| {
                        CoreError::Execution("initiating client is unavailable".into())
                    })?;
                    (
                        Arc::clone(&owner.ide_attachment),
                        owner.text_documents,
                        owner.automations,
                    )
                };
                let ide = attachment
                    .state
                    .lock()
                    .map_err(|_| CoreError::Execution("IDE attachment lock poisoned".into()))?
                    .selected
                    .clone();
                // The selected window may share this ClientHost. Check it after releasing state
                // to avoid taking the same mutex recursively across two connections.
                if let Some(expected) = expected_ide {
                    if !ide
                        .as_ref()
                        .is_some_and(|target| target.window.id == expected && target.is_connected())
                    {
                        return Err(CoreError::Execution(
                            "IDE connection changed before submission; reconnect and send again"
                                .into(),
                        ));
                    }
                }
                Ok(TurnHostBinding {
                    canvas: (canvas == CanvasAccess::Window).then(Default::default),
                    automations,
                    ide,
                    connection_id,
                    text_documents: text_documents && document_mode == TextDocumentMode::Client,
                })
            })
            .transpose()?;
        let receipt = submit().await?;
        self.turns
            .lock()
            .map_err(|_| CoreError::Execution("client Turn binding lock poisoned".into()))?
            .entry((thread.clone(), receipt.turn_id.clone()))
            .or_insert(binding);
        Ok(receipt)
    }

    pub(crate) fn finish_turn(
        &self,
        thread: &ash_protocol::ThreadId,
        turn: &ash_protocol::TurnId,
        outcome: TextDocumentTurnOutcome,
    ) {
        let binding = self
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(thread.clone(), turn.clone()))
            .flatten();
        if let Some(binding) = binding.filter(|binding| binding.text_documents) {
            let state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(owner) = state.owners.get(&binding.connection_id) {
                let notification = JsonRpcNotification::new(
                    ServerNotificationMethod::TextDocumentTurnFinished
                        .as_str()
                        .to_owned(),
                    serde_json::to_value(TextDocumentTurnFinished {
                        thread_id: thread.clone(),
                        turn_id: turn.clone(),
                        outcome,
                    })
                    .expect("text document Turn result serializes"),
                );
                owner
                    .outbound
                    .push(serde_json::to_value(notification).expect("notification serializes"));
            }
        }
    }

    pub(crate) fn binding(
        &self,
        thread: &ash_protocol::ThreadId,
        turn: &ash_protocol::TurnId,
    ) -> Result<Option<TurnHostBinding>, ClientHostError> {
        Ok(self
            .turns
            .lock()
            .map_err(|_| ClientHostError::Failed("client Turn binding lock poisoned".into()))?
            .get(&(thread.clone(), turn.clone()))
            .cloned()
            .ok_or(ClientHostError::CapabilityUnavailable)?)
    }

    pub(crate) async fn submit_agent_turn(
        &self,
        parent_thread: &ash_protocol::ThreadId,
        parent_turn: &ash_protocol::TurnId,
        child_thread: &ash_protocol::ThreadId,
        replayed_turn: Option<&ash_protocol::TurnId>,
        document_mode: TextDocumentMode,
        submit: impl AsyncFnOnce() -> Result<ash_core::StartTurnResult, CoreError>,
    ) -> Result<ash_core::StartTurnResult, CoreError> {
        let _admission = self.admission.lock().await;
        let mut binding = {
            let turns = self
                .turns
                .lock()
                .map_err(|_| CoreError::Execution("client Turn binding lock poisoned".into()))?;
            match replayed_turn.and_then(|turn| turns.get(&(child_thread.clone(), turn.clone()))) {
                Some(binding) => binding.clone(),
                None => match document_mode {
                    TextDocumentMode::Client => turns
                        .get(&(parent_thread.clone(), parent_turn.clone()))
                        .ok_or_else(|| {
                            CoreError::Execution(
                                "parent Turn execution context is unavailable".into(),
                            )
                        })?
                        .clone(),
                    TextDocumentMode::FileSystem => turns
                        .get(&(parent_thread.clone(), parent_turn.clone()))
                        .cloned()
                        .flatten(),
                },
            }
        };
        if document_mode == TextDocumentMode::FileSystem {
            if let Some(binding) = &mut binding {
                binding.text_documents = false;
                binding.ide = None;
            }
        }
        // Keep selection and admission under the same gate: child workers may start immediately.
        let receipt = submit().await?;
        self.turns
            .lock()
            .map_err(|_| CoreError::Execution("client Turn binding lock poisoned".into()))?
            .entry((child_thread.clone(), receipt.turn_id.clone()))
            .or_insert(binding);
        Ok(receipt)
    }

    pub(crate) fn is_connected(&self, owner: u64) -> bool {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .owners
            .contains_key(&owner)
    }

    pub(crate) fn handle_response(
        &self,
        connection_id: u64,
        message: Value,
    ) -> Result<bool, String> {
        let Some(request_id) = message
            .get("id")
            .and_then(Value::as_str)
            .filter(|request_id| request_id.starts_with("client-host:"))
            .map(str::to_owned)
        else {
            return Ok(false);
        };
        let response = serde_json::from_value::<JsonRpcResponse<Value, JsonRpcError>>(message)
            .map_err(|error| format!("invalid client host response: {error}"))?;
        let pending = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "client host state lock poisoned".to_string())?;
            let Some(pending) = state.pending.get(&request_id) else {
                return match state.retired.get(&request_id) {
                    Some(RetiredRequest::Cleanup { owner }) if *owner == connection_id => {
                        state.retired.insert(request_id, RetiredRequest::Completed);
                        Ok(true)
                    }
                    Some(RetiredRequest::Cleanup { .. }) => {
                        Err("client host response came from a non-owning connection".into())
                    }
                    Some(RetiredRequest::Abandoned) => Ok(true),
                    Some(RetiredRequest::Completed) => {
                        Err(format!("duplicate client host response: {request_id}"))
                    }
                    None => Err(format!(
                        "client host response has unknown request ID: {request_id}"
                    )),
                };
            };
            if pending.connection_id != connection_id {
                return Err("client host response came from a non-owning connection".into());
            }
            let pending = state
                .pending
                .remove(&request_id)
                .expect("client host pending request was checked while locked");
            state.retire(request_id.clone(), RetiredRequest::Completed);
            pending
        };
        let result = match response {
            JsonRpcResponse::Success(success) => Ok(success.result),
            JsonRpcResponse::Failure(failure) => Err(remote_error(failure.error)),
        };
        let _ = pending.sender.send(result);
        Ok(true)
    }

    /// Release requests have no result consumer. Queue them before returning from Drop
    /// and accept one owner acknowledgement without retaining a waiting task.
    pub(crate) fn send_cleanup<M: HostRequest<Response = ()>>(
        &self,
        owner: u64,
        _: M,
        params: &M::Params,
    ) -> Result<(), ClientHostError> {
        self.send_request(owner, M::METHOD, params, None)
            .map(|_| ())
    }

    pub(crate) async fn request_async<M: HostRequest>(
        &self,
        owner: u64,
        method: M,
        params: &M::Params,
        cancellation: &CancellationToken,
    ) -> Result<M::Response, ClientHostError> {
        self.request_with_timeout_async(owner, method, params, cancellation, REQUEST_TIMEOUT)
            .await
    }

    pub(crate) async fn request_with_timeout_async<M: HostRequest>(
        &self,
        owner: u64,
        _method: M,
        params: &M::Params,
        cancellation: &CancellationToken,
        timeout: Duration,
    ) -> Result<M::Response, ClientHostError> {
        let value = self
            .request_wire(owner, M::METHOD, params, cancellation, timeout)
            .await?;
        serde_json::from_value(value).map_err(|error| {
            ClientHostError::Failed(format!("invalid {} result: {error}", M::METHOD.as_str()))
        })
    }

    fn send_request(
        &self,
        owner: u64,
        method: HostMethod,
        params: &impl Serialize,
        reply: Option<oneshot::Sender<Result<Value, ClientHostError>>>,
    ) -> Result<String, ClientHostError> {
        // Encode the payload once, before locking the connection registry or reserving an ID.
        let envelope = JsonRpcRequest::new(JsonRpcId::Null(()), method.as_str().into(), params);
        let mut request = serde_json::to_value(envelope)
            .map_err(|error| ClientHostError::Failed(error.to_string()))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| ClientHostError::Failed("client host state lock poisoned".into()))?;
        let outbound = state
            .owners
            .get(&owner)
            .map(|owner| owner.outbound.clone())
            .ok_or(ClientHostError::CapabilityUnavailable)?;
        state.next_request_id = state
            .next_request_id
            .checked_add(1)
            .ok_or_else(|| ClientHostError::Failed("client host request ID exhausted".into()))?;
        let request_id = format!("client-host:{owner}:{}", state.next_request_id);
        request["id"] = Value::String(request_id.clone());
        if let Some(sender) = reply {
            state.pending.insert(
                request_id.clone(),
                PendingRequest {
                    connection_id: owner,
                    sender,
                },
            );
        } else {
            state.retire(request_id.clone(), RetiredRequest::Cleanup { owner });
        }
        drop(state);
        outbound.push(request);
        Ok(request_id)
    }

    async fn request_wire(
        &self,
        owner: u64,
        method: HostMethod,
        params: &impl Serialize,
        cancellation: &CancellationToken,
        timeout: Duration,
    ) -> Result<Value, ClientHostError> {
        if timeout.is_zero() {
            return Err(ClientHostError::TimedOut);
        }
        cancellation
            .check()
            .map_err(|signal| ClientHostError::Cancelled(signal.reason().to_string()))?;
        let (sender, receiver) = oneshot::channel();
        let request_id = self.send_request(owner, method, params, Some(sender))?;
        let _registration = PendingRequestGuard {
            host: self,
            owner,
            request_id: &request_id,
        };

        let max_timeout = match method {
            HostMethod::AppHostRequest => CLOUD_TEST_TIMEOUT,
            HostMethod::BrowserPerform => Duration::from_secs(185),
            HostMethod::TextDocumentApplyRename => {
                crate::text_document_host::RENAME_PREVIEW_TIMEOUT
            }
            _ => REQUEST_TIMEOUT,
        };
        let deadline = Instant::now() + timeout.min(max_timeout);
        match ash_async_utils::wait_until(receiver, deadline, cancellation).await {
            Ok(ash_async_utils::WaitOutcome::Ready(result)) => {
                result.unwrap_or(Err(ClientHostError::CapabilityUnavailable))
            }
            Ok(ash_async_utils::WaitOutcome::TimedOut) => Err(ClientHostError::TimedOut),
            Err(signal) => Err(ClientHostError::Cancelled(signal.reason().to_string())),
        }
    }

    fn cancel_request(&self, owner: u64, request_id: &str) {
        let outbound = {
            let mut state = self
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if state.pending.remove(request_id).is_none() {
                return;
            }
            state.retire(request_id.to_owned(), RetiredRequest::Abandoned);
            state.owners.get(&owner).map(|owner| owner.outbound.clone())
        };
        if let Some(outbound) = outbound {
            let notification = JsonRpcNotification::new(
                "$/cancelRequest".into(),
                serde_json::json!({ "id": request_id }),
            );
            if let Ok(value) = serde_json::to_value(notification) {
                outbound.push(value);
            }
        }
    }
}

fn remote_error(error: JsonRpcError) -> ClientHostError {
    if error.code == -32800 {
        ClientHostError::Cancelled(error.message)
    } else {
        ClientHostError::Failed(error.message)
    }
}

#[cfg(test)]
#[path = "client_host_tests.rs"]
mod tests;
