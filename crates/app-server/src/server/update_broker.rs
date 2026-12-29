use super::thread_recap::RecapTurnChange;
use crate::server::notification_queue::NotificationQueue;
use crate::server::notification_queue::NotificationQueueHandle;
use crate::server::notification_queue::ThreadNotification;
use ash_app_server_protocol::protocol::account::AccountLoginCompleted;
use ash_app_server_protocol::protocol::account::AccountUpdated;
use ash_app_server_protocol::protocol::artifact_catalog::ArtifactCatalogChanged;
use ash_app_server_protocol::protocol::collaboration::RoomPresenceSnapshot;
use ash_app_server_protocol::protocol::collaboration::RoomUpdate;
use ash_app_server_protocol::protocol::common::AgentInteractionCapability;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::config::ConfigChanged;
use ash_app_server_protocol::protocol::connectors::ConnectorsChanged;
use ash_app_server_protocol::protocol::extension_host::ExtensionHostChanged;
use ash_app_server_protocol::protocol::extension_host::ExtensionHostInvokeCompleted;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsChanged;
use ash_app_server_protocol::protocol::fs::FsChanged;
use ash_app_server_protocol::protocol::git::GitIgnoreChanged;
use ash_app_server_protocol::protocol::git::GitStatusChanged;
use ash_app_server_protocol::protocol::git::GitStatusResult;
use ash_app_server_protocol::protocol::git::GitWorktreeChanged;
use ash_app_server_protocol::protocol::goal::ThreadGoalClearedNotification;
use ash_app_server_protocol::protocol::goal::ThreadGoalUpdatedNotification;
use ash_app_server_protocol::protocol::language::LanguageDiagnosticsNotification;
use ash_app_server_protocol::protocol::language::LanguageServerMessageNotification;
use ash_app_server_protocol::protocol::language::LanguageServerProgressNotification;
use ash_app_server_protocol::protocol::language::LanguageServerStateNotification;
use ash_app_server_protocol::protocol::memory::MemoryChanged;
use ash_app_server_protocol::protocol::plugins::PluginsChanged;
use ash_app_server_protocol::protocol::projects::ProjectChanged;
use ash_app_server_protocol::protocol::provider::ProviderModelsUpdated;
use ash_app_server_protocol::protocol::queue::QueueChangeTarget;
use ash_app_server_protocol::protocol::queue::QueueChanged;
use ash_app_server_protocol::protocol::registry::ServerNotificationMethod;
use ash_app_server_protocol::protocol::session::SessionChanged;
use ash_app_server_protocol::protocol::session::SessionDeleted;
use ash_app_server_protocol::protocol::session::SessionResourceStop;
use ash_app_server_protocol::protocol::skills::SkillsChanged;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesChanged;
use ash_app_server_protocol::rpc::JsonRpcNotification;
use ash_config::ConfigChange;
use ash_protocol::AgentRequestEnvelope;
use ash_protocol::HookEvent;
use ash_protocol::RequestId;
use ash_protocol::SessionId;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::TurnId;
use ash_thread_transcript::LiveThreadTranscripts;
use ash_thread_transcript::ThreadTranscriptChange;
use ash_thread_transcript::ThreadTranscriptEntry;
use ash_thread_transcript::ThreadTranscriptUpdateEnvelope;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookService;
use serde::Serialize;
use serde_json::Value;
use std::cell::LazyCell;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::collections::btree_map::Entry;
use std::sync::Arc;

use std::sync::Mutex;
use std::sync::RwLock;

use super::hook_events::HookEventQueue;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;

pub(super) fn unix_time_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}

#[derive(Clone)]
pub(crate) struct UpdateBroker {
    pub(crate) session_protections: Arc<crate::session_environment::SessionProtections>,
    // Foreground work in any directory host must defer the single profile worker.
    pub(super) learning_observations: super::learning::LearningObservations,
    pub(super) recap_presence: Arc<super::thread_recap::RecapPresence>,
    hook_events: Arc<RwLock<Option<HookEventQueue>>>,
    state: Arc<Mutex<BrokerState>>,
    deadline_changed: Arc<tokio::sync::Notify>,
    pub(crate) workflow_ready: Arc<tokio::sync::Notify>,
    pub(super) transcripts: Arc<LiveThreadTranscripts>,
    next_connection_id: Arc<AtomicU64>,
    next_scope_id: Arc<AtomicU64>,
    extension_packages_instance_id: Arc<str>,
    extension_packages_generation: Arc<AtomicU64>,
    extension_packages_change_gate: Arc<Mutex<()>>,
    extension_packages_source_generations: Arc<Mutex<BTreeMap<String, u64>>>,
    scope_id: u64,
    git_connection_id: Option<u64>,
}

#[derive(Default)]
struct BrokerState {
    workflow_sources: BTreeSet<ThreadId>,
    subscribers: BTreeMap<u64, Subscriber>,
    session_scopes: BTreeMap<SessionId, u64>,
    interaction_assignments: BTreeMap<RequestId, u64>,
    handoff_turn_owners: BTreeMap<(SessionId, ThreadId, TurnId), u64>,
    conversation_handoffs: BTreeMap<String, PendingConversationHandoff>,
    pending_interactions: BTreeMap<RequestId, AgentRequestEnvelope>,
    interaction_versions: BTreeMap<(ThreadId, TurnId), InteractionDeliveryVersion>,
    next_subscription_ticket: u64,
    // Login IDs belong to a directory service; connections are profile-wide.
    login_owners: BTreeMap<(u64, String), u64>,
}

struct PendingConversationHandoff {
    source: u64,
    session: SessionId,
    thread: ThreadId,
    ready: Option<u64>,
}

/// The invitation exists only while the initiating desktop-open request is live.
pub(super) struct ConversationHandoff {
    state: Arc<Mutex<BrokerState>>,
    pub(super) id: String,
}

impl Drop for ConversationHandoff {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.conversation_handoffs.remove(&self.id);
        }
    }
}

struct InteractionDeliveryVersion {
    session_id: SessionId,
    sequence: u64,
    status: InteractionDeliveryStatus,
}

#[derive(Clone, Eq, PartialEq)]
enum InteractionDeliveryStatus {
    Pending(RequestId),
    Retired(RequestId),
    TurnEnded,
}

impl InteractionDeliveryStatus {
    fn matches_request(&self, id: &RequestId) -> bool {
        match self {
            Self::Pending(request_id) | Self::Retired(request_id) => request_id == id,
            Self::TurnEnded => false,
        }
    }
}

struct Subscriber {
    queue: NotificationQueueHandle,
    scope_id: u64,
    agent_interactions: Option<AgentInteractionCapability>,
    product_host: bool,
    workflows: bool,
    artifact_catalog: Option<bool>,
    scoped_queue_notifications: bool,
    transcript_text_appends: bool,
    chat_project_memories: bool,
    collaboration_rooms: BTreeSet<String>,
    catalog: bool,
    sessions: BTreeSet<SessionId>,
    threads: BTreeMap<ThreadId, ThreadSubscription>,
}

#[derive(Default)]
struct ThreadSubscription {
    sequence: u64,
    sessions: BTreeMap<SessionId, ThreadSubscriptionScope>,
    pending: BTreeMap<u64, PendingSubscription>,
}

struct PendingSubscription {
    session_id: SessionId,
    delivery: SubscriptionDelivery,
}

enum SubscriptionDelivery {
    Active,
    Buffered(NotificationQueue),
}

pub(super) struct ThreadSubscriptionRegistration {
    state: Arc<Mutex<BrokerState>>,
    connection_id: u64,
    thread_id: ThreadId,
    ticket: u64,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum ThreadSubscriptionScope {
    Thread,
    Session,
}

impl Drop for ThreadSubscriptionRegistration {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&self.connection_id)
            && let Some(subscription) = subscriber.threads.get_mut(&self.thread_id)
        {
            subscription.pending.remove(&self.ticket);
            if subscription.sessions.is_empty() && subscription.pending.is_empty() {
                subscriber.threads.remove(&self.thread_id);
            }
        }
    }
}

impl ThreadSubscription {
    fn subscribe(&mut self, session_id: SessionId, scope: ThreadSubscriptionScope) -> bool {
        let entry = self.sessions.entry(session_id);
        let inserted = matches!(entry, Entry::Vacant(_));
        entry
            .and_modify(|current| {
                if scope == ThreadSubscriptionScope::Thread {
                    *current = scope;
                }
            })
            .or_insert(scope);
        inserted
    }

    fn publish(
        &self,
        session_id: &SessionId,
        value: &Arc<ThreadNotification>,
        queue: &NotificationQueue,
    ) {
        if self.sessions.contains_key(session_id) {
            queue.push_thread(value);
        }
        for pending in self.pending.values() {
            if &pending.session_id == session_id
                && let SubscriptionDelivery::Buffered(buffer) = &pending.delivery
            {
                buffer.push_thread(value);
            }
        }
    }
}

impl Default for UpdateBroker {
    fn default() -> Self {
        Self {
            session_protections: Arc::default(),
            learning_observations: Arc::default(),
            recap_presence: Arc::default(),
            hook_events: Arc::default(),
            state: Arc::new(Mutex::new(BrokerState::default())),
            deadline_changed: Arc::default(),
            workflow_ready: Arc::default(),
            transcripts: Arc::default(),
            next_connection_id: Arc::new(AtomicU64::new(1)),
            next_scope_id: Arc::new(AtomicU64::new(2)),
            extension_packages_instance_id: Arc::from(new_extension_packages_instance_id()),
            extension_packages_generation: Arc::new(AtomicU64::new(1)),
            extension_packages_change_gate: Arc::new(Mutex::new(())),
            extension_packages_source_generations: Arc::new(Mutex::new(BTreeMap::new())),
            scope_id: 1,
            git_connection_id: None,
        }
    }
}

impl UpdateBroker {
    pub(super) fn publish_dictation_model_changed(&self, model_id: String) {
        let params =
            ash_app_server_protocol::protocol::dictation::DictationModelChanged { model_id };
        let mut state = self.state.lock().expect("update broker state");
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.product_host {
                queue.push(notification(
                    ServerNotificationMethod::DictationModelChanged,
                    &params,
                ));
            }
            true
        });
    }
    pub(super) fn bind_hooks(
        &self,
        background: &crate::host_runtime::BackgroundHandle,
        hooks: Arc<dyn HookService>,
    ) {
        let queue = HookEventQueue::start(background, hooks);
        *self
            .hook_events
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(queue);
    }

    fn emit_ui_event(&self, request: HookEventRequest) {
        enqueue_hook_event(&self.hook_events, request);
    }

    pub(crate) fn fork_scope(&self) -> Self {
        Self {
            scope_id: self.next_scope_id.fetch_add(1, Ordering::Relaxed),
            // Each directory has a distinct Hook configuration and shutdown owner.
            hook_events: Arc::default(),
            ..self.clone()
        }
    }

    pub(super) fn for_git_connection(&self, connection_id: u64) -> Self {
        Self {
            git_connection_id: Some(connection_id),
            ..self.clone()
        }
    }

    fn receives_git_updates(&self, connection_id: u64, subscriber: &Subscriber) -> bool {
        subscriber.scope_id == self.scope_id
            && self
                .git_connection_id
                .is_none_or(|target| target == connection_id)
    }

    pub(super) fn allocate_connection_id(&self) -> u64 {
        self.next_connection_id.fetch_add(1, Ordering::Relaxed)
    }

    pub(super) fn publish_account_login_completed(&self, completed: AccountLoginCompleted) {
        let mut state = self.state.lock().expect("update broker state");
        if let Some(owner) = state
            .login_owners
            .remove(&(self.scope_id, completed.login_id.clone()))
            && let Some(queue) = state
                .subscribers
                .get(&owner)
                .and_then(|subscriber| subscriber.queue.upgrade())
        {
            queue.push(notification(
                ServerNotificationMethod::AccountLoginCompleted,
                &completed,
            ));
        }
    }

    pub(super) fn register_login_owner(&self, login_id: &str, connection_id: u64) {
        self.state
            .lock()
            .expect("update broker state")
            .login_owners
            .insert((self.scope_id, login_id.to_owned()), connection_id);
    }

    pub(super) fn owns_login(&self, login_id: &str, connection_id: u64) -> bool {
        self.state
            .lock()
            .expect("update broker state")
            .login_owners
            .get(&(self.scope_id, login_id.to_owned()))
            == Some(&connection_id)
    }

    pub(super) fn forget_login_owner(&self, login_id: &str) {
        self.state
            .lock()
            .expect("update broker state")
            .login_owners
            .remove(&(self.scope_id, login_id.to_owned()));
    }

    pub(super) fn take_connection_logins(&self, connection_id: u64) -> Vec<String> {
        let mut state = self.state.lock().expect("update broker state");
        let logins = state
            .login_owners
            .iter()
            .filter_map(|((scope, login), owner)| {
                (*scope == self.scope_id && *owner == connection_id).then_some(login.clone())
            })
            .collect::<Vec<_>>();
        for login in &logins {
            state.login_owners.remove(&(self.scope_id, login.clone()));
        }
        logins
    }

    pub(super) fn publish_account_updated(&self, updated: AccountUpdated) {
        self.broadcast_notification(ServerNotificationMethod::AccountUpdated, &updated);
    }

    pub(super) fn publish_provider_models_updated(&self, updated: ProviderModelsUpdated) {
        self.broadcast_notification(ServerNotificationMethod::ProviderModelsUpdated, &updated);
    }

    pub(super) fn publish_provider_subscription_reuse_changed(
        &self,
        changed: &ash_app_server_protocol::protocol::provider::ProviderSubscriptionReuse,
    ) {
        self.broadcast_notification(
            ServerNotificationMethod::ProviderSubscriptionReuseChanged,
            changed,
        );
    }

    pub(super) fn publish_provider_api_key_changed(
        &self,
        changed: ash_app_server_protocol::protocol::provider::ProviderApiKeySetResult,
    ) {
        self.broadcast_notification(ServerNotificationMethod::ProviderApiKeyChanged, &changed);
    }

    pub(super) fn register(
        &self,
        connection_id: u64,
        product_host: bool,
        queue: &NotificationQueue,
    ) {
        if let Ok(mut state) = self.state.lock() {
            state.subscribers.insert(
                connection_id,
                Subscriber {
                    queue: queue.downgrade(),
                    scope_id: self.scope_id,
                    agent_interactions: None,
                    product_host,
                    workflows: false,
                    artifact_catalog: None,
                    scoped_queue_notifications: false,
                    transcript_text_appends: false,
                    chat_project_memories: false,
                    collaboration_rooms: BTreeSet::new(),
                    catalog: false,
                    sessions: BTreeSet::new(),
                    threads: BTreeMap::new(),
                },
            );
        }
    }

    pub(super) fn enable_artifact_catalog_notifications(
        &self,
        connection_id: u64,
        native_only: bool,
    ) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.artifact_catalog = Some(native_only);
        }
    }

    pub(super) fn enable_chat_memory_notifications(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.chat_project_memories = true;
        }
    }

    pub(super) fn enable_transcript_text_appends(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.transcript_text_appends = true;
        }
    }

    pub(super) fn enable_scoped_queue_notifications(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.scoped_queue_notifications = true;
        }
    }

    pub(super) fn set_recap_presence(
        &self,
        worker: &Arc<super::thread_recap::ThreadRecaps>,
        connection: u64,
        thread: ThreadId,
        surface: String,
        focused: Option<bool>,
    ) {
        if let Ok(state) = self.state.lock()
            && state.subscribers.contains_key(&connection)
        {
            self.recap_presence
                .set(Arc::downgrade(worker), thread, connection, surface, focused);
        }
    }

    pub(super) fn prepare_conversation_handoff(
        &self,
        source: u64,
        session: SessionId,
        thread: ThreadId,
    ) -> Option<ConversationHandoff> {
        let mut bytes = [0; 16];
        getrandom::getrandom(&mut bytes).ok()?;
        let id: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let mut state = self.state.lock().ok()?;
        if !state.subscribers.contains_key(&source)
            || state.conversation_handoffs.values().any(|pending| {
                pending.source == source && pending.session == session && pending.thread == thread
            })
        {
            return None;
        }
        state.conversation_handoffs.insert(
            id.clone(),
            PendingConversationHandoff {
                source,
                session,
                thread,
                ready: None,
            },
        );
        Some(ConversationHandoff {
            state: Arc::clone(&self.state),
            id,
        })
    }

    pub(super) fn acknowledge_conversation_handoff(
        &self,
        id: &str,
        target: u64,
        session: &SessionId,
        thread: &ThreadId,
    ) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let Some(pending) = state.conversation_handoffs.get(id) else {
            return false;
        };
        if &pending.session != session
            || &pending.thread != thread
            || pending.source == target
            || pending.ready.is_some_and(|ready| ready != target)
            || !is_handoff_destination(&state, pending, target)
        {
            return false;
        }
        state
            .conversation_handoffs
            .get_mut(id)
            .expect("locked invitation")
            .ready = Some(target);
        true
    }

    pub(super) fn commit_conversation_handoff(
        &self,
        handoff: &ConversationHandoff,
        active_turns: &BTreeSet<TurnId>,
        can_receive_bindings: impl FnOnce(u64) -> bool,
    ) -> Option<u64> {
        let mut state = self.state.lock().ok()?;
        let pending = state.conversation_handoffs.remove(&handoff.id)?;
        let target = pending.ready?;
        if !is_handoff_destination(&state, &pending, target) || !can_receive_bindings(target) {
            return None;
        }
        let destination = state.subscribers.get(&target)?;
        let source_queue = state.subscribers.get(&pending.source)?.queue.upgrade()?;
        let scope = state.session_scopes.get(&pending.session).copied();
        let mut withdraw = Vec::new();
        for (id, request) in &state.pending_interactions {
            if request.session_id != pending.session
                || request.thread_id != pending.thread
                || !active_turns.contains(&request.turn_id)
                || request
                    .interaction
                    .deadline
                    .is_some_and(|deadline| deadline.expires_at_unix_ms <= unix_time_millis())
            {
                continue;
            }
            let owner = state.interaction_assignments.get(id).copied();
            if matches!(
                request.interaction.request,
                ash_protocol::AgentRequest::DynamicTool { .. }
            ) {
                // The old client may already be running the tool. Never deliver it twice.
                if owner == Some(pending.source) {
                    return None;
                }
                continue;
            }
            if owner.is_some_and(|owner| owner != pending.source && owner != target)
                || !interaction_owner_matches(destination, request, scope)
            {
                return None;
            }
            if owner == Some(pending.source) {
                withdraw.push(
                    ash_app_server_protocol::protocol::session::AgentRequestWithdrawn {
                        session_id: request.session_id.clone(),
                        thread_id: request.thread_id.clone(),
                        turn_id: request.turn_id.clone(),
                        request_id: id.clone(),
                    },
                );
            }
        }
        for turn_id in active_turns {
            let already_ended = state
                .interaction_versions
                .get(&(pending.thread.clone(), turn_id.clone()))
                .is_some_and(|version| version.status == InteractionDeliveryStatus::TurnEnded);
            if !already_ended {
                state.handoff_turn_owners.insert(
                    (
                        pending.session.clone(),
                        pending.thread.clone(),
                        turn_id.clone(),
                    ),
                    target,
                );
            }
        }
        for request in withdraw {
            state.interaction_assignments.remove(&request.request_id);
            source_queue.push(notification(
                ServerNotificationMethod::AgentRequestWithdrawn,
                &request,
            ));
        }
        reconcile_interaction_assignments(&mut state, &self.hook_events);
        Some(target)
    }

    /// Only a fully detached local route can be recreated from durable session data.
    pub(crate) fn can_release_route(&self, id: u64) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        state.subscribers.get(&id).is_some_and(|subscriber| {
            subscriber.sessions.is_empty()
                && subscriber.threads.is_empty()
                && subscriber.collaboration_rooms.is_empty()
                && !subscriber.catalog
        }) && !state
            .interaction_assignments
            .values()
            .any(|owner| *owner == id)
            && !state.handoff_turn_owners.values().any(|owner| *owner == id)
            && !state
                .conversation_handoffs
                .values()
                .any(|handoff| handoff.source == id || handoff.ready == Some(id))
            && !state.login_owners.values().any(|owner| *owner == id)
    }

    pub(super) fn unregister(&self, connection_id: u64) -> Vec<AgentRequestEnvelope> {
        if let Ok(mut state) = self.state.lock() {
            let lost = take_owned_dynamic_interactions(&mut state, connection_id, |_| true);
            state.subscribers.remove(&connection_id);
            state
                .handoff_turn_owners
                .retain(|_, owner| *owner != connection_id);
            state
                .conversation_handoffs
                .retain(|_, pending| pending.source != connection_id);
            self.recap_presence.close_connection(connection_id);
            state
                .interaction_assignments
                .retain(|_, owner| *owner != connection_id);
            reconcile_interaction_assignments(&mut state, &self.hook_events);
            return lost;
        }
        Vec::new()
    }

    pub(super) fn set_agent_interaction_capability(
        &self,
        connection_id: u64,
        capability: Option<AgentInteractionCapability>,
    ) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.agent_interactions = capability;
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
    }

    pub(super) fn offer_agent_request(&self, request: AgentRequestEnvelope, sequence: u64) {
        if let Ok(mut state) = self.state.lock() {
            if !record_interaction_version(
                &mut state,
                &request.session_id,
                &request.thread_id,
                &request.turn_id,
                sequence,
                InteractionDeliveryStatus::Pending(request.interaction.request_id.clone()),
            ) {
                return;
            }
            if request.interaction.deadline.is_some() {
                self.deadline_changed.notify_waiters();
            }
            state
                .pending_interactions
                .insert(request.interaction.request_id.clone(), request);
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
    }

    pub(super) fn is_agent_interaction_owner(
        &self,
        connection_id: u64,
        request_id: &RequestId,
    ) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.interaction_assignments.get(request_id).copied())
            == Some(connection_id)
    }

    pub(super) fn is_agent_interaction_expired(
        &self,
        request_id: &RequestId,
        now_unix_ms: u64,
    ) -> bool {
        self.state
            .lock()
            .ok()
            .and_then(|state| state.pending_interactions.get(request_id).cloned())
            .and_then(|request| request.interaction.deadline)
            .is_some_and(|deadline| deadline.expires_at_unix_ms <= now_unix_ms)
    }

    // The same broker may serve several directory runtimes. Each worker
    // must wake for a new deadline and be able to stop independently.
    pub(super) async fn wait_for_interaction_deadline(
        &self,
        stop: &ash_async_utils::CancellationToken,
    ) -> bool {
        loop {
            // Register before reading state so a new earlier deadline cannot be missed.
            let changed = self.deadline_changed.notified();
            let next = {
                let Ok(state) = self.state.lock() else {
                    return false;
                };
                state
                    .pending_interactions
                    .values()
                    .filter_map(|request| request.interaction.deadline)
                    .map(|deadline| deadline.expires_at_unix_ms)
                    .min()
            };
            if stop.is_cancelled() {
                return false;
            }
            let remaining = next.map(|deadline| deadline.saturating_sub(unix_time_millis()));
            if remaining == Some(0) {
                return true;
            }
            tokio::select! {
                _ = stop.cancelled() => return false,
                _ = changed => {},
                // Recheck wall-clock deadlines after clock changes or system sleep.
                _ = tokio::time::sleep(std::time::Duration::from_millis(remaining.unwrap_or(1000).min(1000))), if remaining.is_some() => {},
            }
        }
    }

    pub(super) fn expired_agent_requests(&self, now_unix_ms: u64) -> Vec<AgentRequestEnvelope> {
        self.state
            .lock()
            .map(|state| {
                state
                    .pending_interactions
                    .values()
                    .filter(|request| {
                        request
                            .interaction
                            .deadline
                            .is_some_and(|deadline| deadline.expires_at_unix_ms <= now_unix_ms)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn retire_agent_request(&self, request_id: &RequestId) {
        if let Ok(mut state) = self.state.lock() {
            retire_interaction_delivery(&mut state, request_id);
        }
    }

    pub(super) fn subscribe_catalog(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.catalog = true;
        }
    }

    pub(super) fn unsubscribe_catalog(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.catalog = false;
        }
    }

    pub(super) fn subscribe_session(&self, connection_id: u64, session_id: SessionId) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.sessions.insert(session_id);
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
    }

    pub(super) fn bind_session_scope(&self, session_id: SessionId) {
        if let Ok(mut state) = self.state.lock() {
            state.session_scopes.insert(session_id, self.scope_id);
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
    }

    pub(crate) fn publish_session_changed(&self, session_id: &SessionId) {
        self.publish_session_change(session_id, false, None);
    }

    pub(super) fn publish_session_details_changed(&self, session_id: &SessionId) {
        self.publish_session_change(session_id, true, None);
    }

    pub(crate) fn publish_resource_stops(
        &self,
        session_id: &SessionId,
        stops: Vec<SessionResourceStop>,
    ) {
        self.publish_session_change(session_id, false, Some(stops));
    }

    fn publish_session_change(
        &self,
        session_id: &SessionId,
        agent_tree_changed: bool,
        resource_stops: Option<Vec<SessionResourceStop>>,
    ) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.catalog || subscriber_observes_session(subscriber, session_id) {
                queue.push(notification(
                    ServerNotificationMethod::SessionChanged,
                    &SessionChanged {
                        session_id: session_id.clone(),
                        agent_tree_changed,
                        resource_stops: resource_stops.clone(),
                    },
                ));
            }
            true
        });
    }

    pub(super) fn publish_thread_moved(
        &self,
        source: &SessionId,
        destination: &SessionId,
        thread_id: &ThreadId,
    ) {
        self.publish_session_changed(source);
        self.publish_session_changed(destination);
        if let Ok(mut state) = self.state.lock() {
            for subscriber in state.subscribers.values_mut() {
                subscriber.threads.retain(|id, subscription| {
                    if id == thread_id {
                        subscription.sessions.remove(source);
                        subscription
                            .pending
                            .retain(|_, pending| &pending.session_id != source);
                    }
                    !subscription.sessions.is_empty() || !subscription.pending.is_empty()
                });
            }
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
        self.transcripts.remove_thread(source, thread_id);
    }

    pub(super) fn publish_session_deleted(&self, session_id: &SessionId) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.catalog || subscriber_observes_session(subscriber, session_id) {
                queue.push(notification(
                    ServerNotificationMethod::SessionDeleted,
                    &SessionDeleted {
                        session_id: session_id.clone(),
                    },
                ));
            }
            true
        });
    }

    pub(super) fn unsubscribe_session(
        &self,
        connection_id: u64,
        session_id: &SessionId,
    ) -> Vec<AgentRequestEnvelope> {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.sessions.remove(session_id);
            subscriber.threads.retain(|_, subscription| {
                subscription.sessions.remove(session_id);
                subscription
                    .pending
                    .retain(|_, pending| &pending.session_id != session_id);
                !subscription.sessions.is_empty() || !subscription.pending.is_empty()
            });
            let lost = take_owned_dynamic_interactions(&mut state, connection_id, |request| {
                &request.session_id == session_id
            });
            reconcile_interaction_assignments(&mut state, &self.hook_events);
            return lost;
        }
        Vec::new()
    }

    pub(super) fn forget_session(&self, session_id: &SessionId) {
        if let Ok(mut state) = self.state.lock() {
            state.session_scopes.remove(session_id);
            state
                .handoff_turn_owners
                .retain(|(session, _, _), _| session != session_id);
            state
                .conversation_handoffs
                .retain(|_, pending| &pending.session != session_id);
            state
                .interaction_versions
                .retain(|_, version| &version.session_id != session_id);
            let request_ids = state
                .pending_interactions
                .iter()
                .filter(|(_, request)| &request.session_id == session_id)
                .map(|(request_id, _)| request_id.clone())
                .collect::<Vec<_>>();
            for request_id in request_ids {
                state.pending_interactions.remove(&request_id);
                state.interaction_assignments.remove(&request_id);
            }
            for subscriber in state.subscribers.values_mut() {
                subscriber.sessions.remove(session_id);
                subscriber.threads.retain(|_, subscription| {
                    subscription.sessions.remove(session_id);
                    subscription
                        .pending
                        .retain(|_, pending| &pending.session_id != session_id);
                    !subscription.sessions.is_empty() || !subscription.pending.is_empty()
                });
            }
            reconcile_interaction_assignments(&mut state, &self.hook_events);
        }
        self.transcripts.remove_session(session_id);
    }

    pub(super) fn subscribe_room(&self, connection_id: u64, room_id: String) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.collaboration_rooms.insert(room_id);
        }
    }

    pub(super) fn publish_room(&self, update: RoomUpdate) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id == self.scope_id
                && subscriber.collaboration_rooms.contains(&update.room_id)
            {
                queue.push(notification(ServerNotificationMethod::RoomUpdate, &update));
            }
            true
        });
    }

    pub(super) fn publish_room_presence(&self, snapshot: RoomPresenceSnapshot) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id == self.scope_id
                && subscriber.collaboration_rooms.contains(&snapshot.room_id)
            {
                queue.push(notification(
                    ServerNotificationMethod::RoomPresence,
                    &snapshot,
                ));
            }
            true
        });
    }

    pub(super) fn observes_session_thread(
        &self,
        connection_id: u64,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> bool {
        self.state.lock().is_ok_and(|state| {
            state
                .subscribers
                .get(&connection_id)
                .and_then(|subscriber| subscriber.threads.get(thread_id))
                .is_some_and(|subscription| subscription.sessions.contains_key(session_id))
        })
    }

    pub(super) fn subscribe_session_thread(
        &self,
        connection_id: u64,
        session_id: SessionId,
        thread_id: ThreadId,
        sequence: u64,
    ) -> bool {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            let subscription = subscriber.threads.entry(thread_id).or_default();
            subscription.sequence = subscription.sequence.max(sequence);
            let inserted = subscription.subscribe(session_id, ThreadSubscriptionScope::Session);
            reconcile_interaction_assignments(&mut state, &self.hook_events);
            return inserted;
        }
        false
    }

    pub(super) fn begin_session_thread_subscription(
        &self,
        connection_id: u64,
        session_id: SessionId,
        thread_id: ThreadId,
    ) -> Option<ThreadSubscriptionRegistration> {
        let mut state = self.state.lock().ok()?;
        let ticket = state.next_subscription_ticket;
        state.next_subscription_ticket = ticket.checked_add(1)?;
        let subscriber = state.subscribers.get_mut(&connection_id)?;
        let queue = subscriber.queue.upgrade()?;
        let subscription = subscriber.threads.entry(thread_id.clone()).or_default();
        let delivery = if subscription.sessions.contains_key(&session_id) {
            SubscriptionDelivery::Active
        } else {
            SubscriptionDelivery::Buffered(queue.buffer())
        };
        subscription.pending.insert(
            ticket,
            PendingSubscription {
                session_id,
                delivery,
            },
        );
        Some(ThreadSubscriptionRegistration {
            state: Arc::clone(&self.state),
            connection_id,
            thread_id,
            ticket,
        })
    }

    pub(super) fn commit_session_thread_subscription(
        &self,
        registration: ThreadSubscriptionRegistration,
        sequence: u64,
        transcript_revision: u64,
        scope: ThreadSubscriptionScope,
    ) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let Some(subscriber) = state.subscribers.get_mut(&registration.connection_id) else {
            return;
        };
        let Some(queue) = subscriber.queue.upgrade() else {
            return;
        };
        let Some(subscription) = subscriber.threads.get_mut(&registration.thread_id) else {
            return;
        };
        let Some(pending) = subscription.pending.remove(&registration.ticket) else {
            return;
        };
        if scope == ThreadSubscriptionScope::Session {
            subscriber.sessions.insert(pending.session_id.clone());
        }
        match pending.delivery {
            SubscriptionDelivery::Active => {
                if let Some(current_scope) = subscription.sessions.get_mut(&pending.session_id) {
                    subscription.sequence = subscription.sequence.max(sequence);
                    if scope == ThreadSubscriptionScope::Thread {
                        *current_scope = scope;
                        // The renderer may have reattached its consumer while retaining the
                        // connection. Reoffer non-executable interactions it already owns.
                        let now = unix_time_millis();
                        for (id, request) in &state.pending_interactions {
                            if request.session_id == pending.session_id
                                && request.thread_id == registration.thread_id
                                && state.interaction_assignments.get(id)
                                    == Some(&registration.connection_id)
                                && !matches!(
                                    request.interaction.request,
                                    ash_protocol::AgentRequest::DynamicTool { .. }
                                )
                                && request
                                    .interaction
                                    .deadline
                                    .is_none_or(|deadline| deadline.expires_at_unix_ms > now)
                            {
                                queue.push(notification(
                                    ServerNotificationMethod::AgentRequest,
                                    request,
                                ));
                            }
                        }
                    }
                }
            }
            SubscriptionDelivery::Buffered(buffer) => {
                subscription.sequence = subscription.sequence.max(sequence);
                if subscription.subscribe(pending.session_id, scope) {
                    let mut delivered_sequence = sequence;
                    buffer.forward_to(&queue, |value| {
                        if super::notification_queue::is_transcript_notification(value) {
                            return value["params"]["revision"]
                                .as_u64()
                                .is_some_and(|revision| revision > transcript_revision);
                        }
                        if value["params"]["update"]["type"] == "committed" {
                            let cursor = value["params"]["durableSequence"]
                                .as_u64()
                                .unwrap_or_default();
                            delivered_sequence = delivered_sequence.max(cursor);
                            return cursor > sequence;
                        }
                        true
                    });
                    subscription.sequence = subscription.sequence.max(delivered_sequence);
                }
            }
        }
        reconcile_interaction_assignments(&mut state, &self.hook_events);
        // Registration Drop takes the same lock to discard failed subscriptions.
        drop(state);
    }

    pub(super) fn unsubscribe_session_thread(
        &self,
        connection_id: u64,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Vec<AgentRequestEnvelope> {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            if let Some(subscription) = subscriber.threads.get_mut(thread_id) {
                subscription.sessions.remove(session_id);
                subscription
                    .pending
                    .retain(|_, pending| &pending.session_id != session_id);
                if subscription.sessions.is_empty() && subscription.pending.is_empty() {
                    subscriber.threads.remove(thread_id);
                }
            }
            state
                .handoff_turn_owners
                .retain(|(session, thread, _), owner| {
                    *owner != connection_id || session != session_id || thread != thread_id
                });
            let lost = take_owned_dynamic_interactions(&mut state, connection_id, |request| {
                &request.session_id == session_id && &request.thread_id == thread_id
            });
            reconcile_interaction_assignments(&mut state, &self.hook_events);
            return lost;
        }
        Vec::new()
    }

    pub(super) fn publish_thread(&self, thread_id: &ThreadId, updates: &[ThreadUpdateEnvelope]) {
        // Committed events may change the durable Session summary even when no Thread is open.
        let sessions_with_catalog_change = updates
            .iter()
            .filter_map(|update| match &update.update {
                ThreadUpdate::Committed { event } => {
                    Some((&update.session_id, event_changes_agent_tree(event)))
                }
                _ => None,
            })
            .fold(
                BTreeMap::<&SessionId, bool>::new(),
                |mut sessions, (session_id, changed)| {
                    *sessions.entry(session_id).or_default() |= changed;
                    sessions
                },
            );
        let sessions_with_thread_details_change = updates
            .iter()
            .filter_map(|update| match &update.update {
                ThreadUpdate::Committed {
                    event:
                        ThreadEvent::TurnStarted { .. }
                        | ThreadEvent::TurnCompleted { .. }
                        | ThreadEvent::TurnFailed { .. }
                        | ThreadEvent::TurnInterrupted { .. }
                        | ThreadEvent::ThreadRecapUpdated { .. },
                } => Some(&update.session_id),
                _ => None,
            })
            .collect::<BTreeSet<_>>();
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut recap_turn_change = None;
        for update in updates {
            let ThreadUpdate::Committed { event } = &update.update else {
                continue;
            };
            match event {
                ThreadEvent::TurnAccepted { .. } => {
                    recap_turn_change = Some((update.durable_sequence, RecapTurnChange::Started));
                }
                ThreadEvent::InteractionRequested {
                    turn_id,
                    interaction,
                    ..
                } => {
                    if !record_interaction_version(
                        &mut state,
                        &update.session_id,
                        &update.thread_id,
                        turn_id,
                        update.durable_sequence,
                        InteractionDeliveryStatus::Pending(interaction.request_id.clone()),
                    ) {
                        continue;
                    }
                    if interaction.deadline.is_some() {
                        self.deadline_changed.notify_waiters();
                    }
                    state.pending_interactions.insert(
                        interaction.request_id.clone(),
                        AgentRequestEnvelope {
                            session_id: update.session_id.clone(),
                            thread_id: update.thread_id.clone(),
                            turn_id: turn_id.clone(),
                            interaction: interaction.clone(),
                        },
                    );
                }
                ThreadEvent::InteractionResolved {
                    turn_id,
                    request_id,
                    ..
                }
                | ThreadEvent::InteractionCancelled {
                    turn_id,
                    request_id,
                    ..
                } => {
                    if !record_interaction_version(
                        &mut state,
                        &update.session_id,
                        &update.thread_id,
                        turn_id,
                        update.durable_sequence,
                        InteractionDeliveryStatus::Retired(request_id.clone()),
                    ) {
                        continue;
                    }
                    state.pending_interactions.remove(request_id);
                    state.interaction_assignments.remove(request_id);
                }
                ThreadEvent::TurnCompleted { turn_id, .. }
                | ThreadEvent::TurnFailed { turn_id, .. }
                | ThreadEvent::TurnInterrupted { turn_id, .. } => {
                    state.handoff_turn_owners.remove(&(
                        update.session_id.clone(),
                        update.thread_id.clone(),
                        turn_id.clone(),
                    ));
                    let newly_ended = record_interaction_version(
                        &mut state,
                        &update.session_id,
                        &update.thread_id,
                        turn_id,
                        update.durable_sequence,
                        InteractionDeliveryStatus::TurnEnded,
                    );
                    if newly_ended {
                        if state.workflow_sources.contains(&update.thread_id) {
                            self.workflow_ready.notify_one();
                        }
                        recap_turn_change =
                            Some((update.durable_sequence, RecapTurnChange::Finished));
                    }
                }
                _ => {}
            }
        }
        let notifications: Vec<_> = updates
            .iter()
            .map(|update| {
                LazyCell::new(move || {
                    ThreadNotification::new(notification(
                        ServerNotificationMethod::SessionThreadUpdate,
                        update,
                    ))
                })
            })
            .collect();
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if let Some(subscription) = subscriber.threads.get_mut(thread_id) {
                for (update, value) in updates
                    .iter()
                    .zip(&notifications)
                    .filter(|(update, _)| update.durable_sequence > subscription.sequence)
                {
                    subscription.publish(&update.session_id, value, &queue);
                }
                if !subscription.sessions.is_empty()
                    && let Some(last) = updates.last()
                {
                    subscription.sequence = subscription.sequence.max(last.durable_sequence);
                }
            }
            for (session_id, agent_tree_changed) in &sessions_with_catalog_change {
                if subscriber.catalog {
                    queue.push(notification(
                        ServerNotificationMethod::SessionChanged,
                        &SessionChanged {
                            session_id: (*session_id).clone(),
                            agent_tree_changed: *agent_tree_changed,
                            resource_stops: None,
                        },
                    ));
                }
            }
            for session_id in &sessions_with_thread_details_change {
                if !subscriber.catalog && subscriber_observes_session(subscriber, session_id) {
                    queue.push(notification(
                        ServerNotificationMethod::SessionChanged,
                        &SessionChanged {
                            session_id: (*session_id).clone(),
                            agent_tree_changed: true,
                            resource_stops: None,
                        },
                    ));
                }
            }
            true
        });
        reconcile_interaction_assignments(&mut state, &self.hook_events);
        if let Some((sequence, change)) = recap_turn_change {
            self.recap_presence
                .turn_changed(thread_id, sequence, change);
        }
    }

    pub(super) fn publish_thread_update(&self, update: ThreadUpdateEnvelope) {
        let (revision, mut state) = if matches!(update.update, ThreadUpdate::Committed { .. }) {
            let revision = self.transcripts.apply(&update);
            self.publish_thread(&update.thread_id, std::slice::from_ref(&update));
            let Ok(state) = self.state.lock() else { return };
            (revision, state)
        } else {
            // Serialize transient publication with subscription registration so a
            // pending reader buffers the raw delta and its revision in that order.
            let Ok(mut state) = self.state.lock() else {
                return;
            };
            let revision = self.transcripts.apply(&update);
            Self::publish_thread_transient(&mut state, &update);
            (revision, state)
        };
        let Some(revision) = revision else { return };

        // Each representation is materialized at most once across all subscribers.
        let full = LazyCell::new(|| revision.full_update());
        let changes = LazyCell::new(|| {
            ThreadNotification::new(notification(
                ServerNotificationMethod::SessionThreadTranscriptUpdate,
                full.as_ref(),
            ))
        });
        let append = revision.text_append().map(|append| {
            LazyCell::new(|| {
                ThreadNotification::new(notification(
                    ServerNotificationMethod::SessionThreadTranscriptTextAppend,
                    append,
                ))
            })
        });
        let mut delivered = false;
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            let Some(subscription) = subscriber.threads.get(&update.thread_id) else {
                return true;
            };
            let value: &Arc<ThreadNotification> = match &append {
                Some(value) if subscriber.transcript_text_appends => value,
                _ => &changes,
            };
            subscription.publish(&update.session_id, value, &queue);
            delivered |= subscription.sessions.contains_key(&update.session_id);
            true
        });
        drop(state);
        if delivered {
            let hooks = self
                .hook_events
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone();
            if hooks.is_some_and(|hooks| hooks.has_enabled_event(HookEvent::MessageDisplay)) {
                self.emit_display_events(full.as_ref());
            }
        }
    }

    fn emit_display_events(&self, update: &ThreadTranscriptUpdateEnvelope) {
        for change in &update.changes {
            if let ThreadTranscriptChange::Upsert {
                entry:
                    ThreadTranscriptEntry::Item {
                        turn_id,
                        item: ash_protocol::ThreadItem::AgentMessage { text, .. },
                        ..
                    },
            } = change
                && !text.is_empty()
            {
                self.emit_ui_event(HookEventRequest {
                    event: HookEvent::MessageDisplay,
                    scope: HookEventScope::Turn {
                        session_id: update.session_id.clone(),
                        thread_id: update.thread_id.clone(),
                        turn_id: turn_id.clone(),
                    },
                    subject: Some(text.clone()),
                    tool_name: None,
                });
            }
        }
    }

    pub(super) fn publish_thread_goal_updated(&self, updated: ThreadGoalUpdatedNotification) {
        self.publish_thread_goal_notification(
            &updated.thread_id,
            ServerNotificationMethod::ThreadGoalUpdated,
            &updated,
        );
    }

    pub(super) fn publish_thread_goal_cleared(&self, cleared: ThreadGoalClearedNotification) {
        self.publish_thread_goal_notification(
            &cleared.thread_id,
            ServerNotificationMethod::ThreadGoalCleared,
            &cleared,
        );
    }

    fn publish_thread_goal_notification<T: Serialize>(
        &self,
        thread_id: &ThreadId,
        method: ServerNotificationMethod,
        params: &T,
    ) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber
                .threads
                .get(thread_id)
                .is_some_and(|subscription| !subscription.sessions.is_empty())
            {
                queue.push(notification(method, params));
            }
            true
        });
    }

    pub(super) fn publish_skills_changed(&self, generation: u64) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(
                ServerNotificationMethod::SkillsChanged,
                &SkillsChanged { generation },
            ));
            true
        });
    }

    pub(crate) fn publish_config_changed(&self, change: ConfigChange) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(
                ServerNotificationMethod::ConfigChanged,
                &ConfigChanged {
                    revision: change.revision.get(),
                    generation: change.generation.get(),
                },
            ));
            true
        });
    }

    pub(super) fn publish_project_hooks_changed(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.subscribers.retain(|_, subscriber| {
                let Some(queue) = subscriber.queue.upgrade() else {
                    return false;
                };
                if subscriber.scope_id == self.scope_id {
                    queue.push(notification(
                        ServerNotificationMethod::ProjectHooksChanged,
                        &EmptyParams {},
                    ));
                }
                true
            });
        }
    }

    pub(super) fn publish_connectors_changed(&self, generation: u64) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(
                ServerNotificationMethod::ConnectorsChanged,
                &ConnectorsChanged { generation },
            ));
            true
        });
    }

    pub(super) fn publish_plugins_changed(&self, revision: u64, activation_generation: u64) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(
                ServerNotificationMethod::PluginsChanged,
                &PluginsChanged {
                    revision,
                    activation_generation,
                },
            ));
            true
        });
    }

    pub(super) fn extension_packages_generation(&self) -> u64 {
        self.extension_packages_generation.load(Ordering::Acquire)
    }

    pub(super) fn extension_packages_instance_id(&self) -> &str {
        &self.extension_packages_instance_id
    }

    pub(super) fn lock_extension_packages_change(&self) -> Option<std::sync::MutexGuard<'_, ()>> {
        self.extension_packages_change_gate.lock().ok()
    }

    pub(super) fn publish_extension_packages_changed(&self) -> u64 {
        self.publish_next_extension_packages_generation()
    }

    pub(super) fn publish_extension_packages_manager_changed(
        &self,
        source_id: &str,
        source_generation: u64,
    ) -> u64 {
        let Ok(mut sources) = self.extension_packages_source_generations.lock() else {
            return self.extension_packages_generation();
        };
        if sources
            .get(source_id)
            .is_some_and(|observed| *observed >= source_generation)
        {
            return self.extension_packages_generation();
        }
        sources.insert(source_id.to_owned(), source_generation);
        drop(sources);
        self.publish_next_extension_packages_generation()
    }

    fn publish_next_extension_packages_generation(&self) -> u64 {
        let previous = self
            .extension_packages_generation
            .try_update(Ordering::AcqRel, Ordering::Acquire, |generation| {
                Some(generation.saturating_add(1))
            })
            .unwrap_or_else(|generation| generation);
        let generation = previous.saturating_add(1);
        self.broadcast_notification(
            ServerNotificationMethod::ExtensionsChanged,
            &ExtensionsChanged {
                instance_id: self.extension_packages_instance_id.to_string(),
                generation,
            },
        );
        generation
    }

    pub(super) fn publish_extension_host_changed(&self, generation: u64) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(
                ServerNotificationMethod::ExtensionHostChanged,
                &ExtensionHostChanged { generation },
            ));
            true
        });
    }

    pub(super) fn publish_extension_host_invocation_completed(&self, owner: u64, id: &str) {
        let Ok(state) = self.state.lock() else {
            return;
        };
        let Some(queue) = state
            .subscribers
            .get(&owner)
            .and_then(|subscriber| subscriber.queue.upgrade())
        else {
            return;
        };
        queue.push(notification(
            ServerNotificationMethod::ExtensionHostInvokeCompleted,
            &ExtensionHostInvokeCompleted {
                invocation_id: id.to_owned(),
            },
        ));
    }

    pub(super) fn publish_git_status_changed(&self, status: GitStatusResult) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|connection_id, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if !self.receives_git_updates(*connection_id, subscriber) {
                return true;
            }
            queue.push(notification(
                ServerNotificationMethod::GitStatusChanged,
                &GitStatusChanged {
                    status: status.clone(),
                },
            ));
            true
        });
    }

    pub(super) fn publish_git_ignore_changed(&self, change: GitIgnoreChanged) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|connection_id, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if self.receives_git_updates(*connection_id, subscriber) {
                queue.push(notification(
                    ServerNotificationMethod::GitIgnoreChanged,
                    &change,
                ));
            }
            true
        });
    }

    pub(super) fn publish_agent_tools_changed(&self, session_id: Option<ash_protocol::SessionId>) {
        let params =
            ash_app_server_protocol::protocol::agent::AgentToolsChangedParams { session_id };
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id == self.scope_id {
                queue.push(notification(
                    ServerNotificationMethod::AgentToolsChanged,
                    &params,
                ));
            }
            true
        });
    }

    pub(super) fn publish_git_repositories_changed(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|connection_id, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if self.receives_git_updates(*connection_id, subscriber) {
                queue.push(notification(
                    ServerNotificationMethod::GitRepositoriesChanged,
                    &EmptyParams {},
                ));
            }
            true
        });
    }

    pub(super) fn publish_git_worktree_changed(
        &self,
        connection_id: u64,
        change: &GitWorktreeChanged,
    ) {
        let Ok(state) = self.state.lock() else {
            return;
        };
        let Some(queue) = state
            .subscribers
            .get(&connection_id)
            .filter(|subscriber| subscriber.scope_id == self.scope_id)
            .and_then(|subscriber| subscriber.queue.upgrade())
        else {
            return;
        };
        queue.push(notification(
            ServerNotificationMethod::GitWorktreeChanged,
            change,
        ));
    }

    pub(super) fn publish_fs_changed(&self, changed: FsChanged) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id != self.scope_id {
                return true;
            }
            queue.push(notification(ServerNotificationMethod::FsChanged, &changed));
            true
        });
    }

    pub(super) fn publish_turn_changes_changed(&self, changed: TurnChangesChanged) {
        self.broadcast_notification(ServerNotificationMethod::TurnChangesChanged, &changed);
    }

    pub(crate) fn publish_queue_changed(
        &self,
        session_id: &SessionId,
        thread_id: Option<&ThreadId>,
    ) {
        self.publish_queue_changes(Some(&[queue::QueueChange {
            session_id: session_id.clone(),
            thread_id: thread_id.cloned(),
        }]));
    }

    pub(crate) fn publish_queue_changes(&self, changes: Option<&[queue::QueueChange]>) {
        let Some(changes) = changes else {
            self.broadcast_notification(
                ServerNotificationMethod::QueueChanged,
                &QueueChanged::default(),
            );
            return;
        };
        if changes.is_empty() {
            return;
        }
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scoped_queue_notifications {
                for change in changes {
                    let observes = match &change.thread_id {
                        Some(thread_id) => subscriber
                            .threads
                            .get(thread_id)
                            .is_some_and(|thread| thread.sessions.contains_key(&change.session_id)),
                        None => subscriber_observes_session(subscriber, &change.session_id),
                    };
                    if observes {
                        queue.push(notification(
                            ServerNotificationMethod::QueueChanged,
                            &QueueChanged {
                                target: Some(QueueChangeTarget {
                                    session_id: change.session_id.clone(),
                                    thread_id: change.thread_id.clone(),
                                }),
                            },
                        ));
                    }
                }
            } else {
                queue.push(notification(
                    ServerNotificationMethod::QueueChanged,
                    &QueueChanged::default(),
                ));
            }
            true
        });
    }

    pub(super) fn publish_learning_changed(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.product_host {
                queue.push(notification(
                    ServerNotificationMethod::LearningChanged,
                    &EmptyParams {},
                ));
            }
            true
        });
    }

    pub(crate) fn publish_memory_changed(&self, changed: MemoryChanged) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.product_host
                && (changed.scope.namespace() == memories::MemoryNamespace::Code
                    || subscriber.chat_project_memories)
            {
                queue.push(notification(
                    ServerNotificationMethod::MemoryChanged,
                    &changed,
                ));
            }
            true
        });
    }

    pub(super) fn subscribe_workflows(&self, connection_id: u64) {
        if let Ok(mut state) = self.state.lock()
            && let Some(subscriber) = state.subscribers.get_mut(&connection_id)
        {
            subscriber.workflows = true;
        }
    }

    pub(crate) fn watch_workflow_sources(&self, steps: &[ash_projects::WorkflowStep]) {
        let sources = steps
            .iter()
            .filter(|s| !s.detached && !s.blocked && s.repair.intervention.is_none())
            .flat_map(|step| step.rule.sources())
            .filter_map(|target| match target {
                ash_protocol::WorkflowTarget::Session { thread_id, .. } => Some(thread_id.clone()),
                _ => None,
            })
            .collect();
        if let Ok(mut state) = self.state.lock() {
            state.workflow_sources = sources;
        }
    }

    pub(super) fn publish_workflow_changed(&self) {
        self.workflow_ready.notify_one();
        self.publish_workflow_observed();
    }

    pub(super) fn publish_workflow_observed(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.workflows {
                queue.push(notification(
                    ServerNotificationMethod::WorkflowChanged,
                    &serde_json::json!({}),
                ));
            }
            true
        });
    }

    pub(crate) fn publish_symphony_changed(&self) {
        self.broadcast_notification(
            ServerNotificationMethod::SymphonyChanged,
            &serde_json::json!({}),
        );
    }

    pub(crate) fn publish_automation_changed(&self) {
        self.broadcast_notification(
            ServerNotificationMethod::AutomationChanged,
            &serde_json::json!({}),
        );
    }

    pub(super) fn publish_artifact_catalog_changed(&self, changed: ArtifactCatalogChanged) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            // Browser connections only observe native documents, never imports or their namespaces.
            if subscriber.artifact_catalog.is_some_and(|native_only| {
                !native_only || changed.client_id == ash_artifact_catalog::NATIVE_ARTIFACT_CLIENT
            }) {
                queue.push(notification(
                    ServerNotificationMethod::ArtifactCatalogChanged,
                    &changed,
                ));
            }
            true
        });
    }

    pub(super) fn publish_project_changed(&self, changed: ProjectChanged) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id == self.scope_id && subscriber.product_host {
                queue.push(notification(
                    ServerNotificationMethod::ProjectChanged,
                    &changed,
                ));
            }
            true
        });
    }

    pub(super) fn publish_language_diagnostics(
        &self,
        connection_id: Option<u64>,
        diagnostics: LanguageDiagnosticsNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageDirectoryDiagnostics,
            &diagnostics,
            connection_id,
        );
    }

    fn broadcast_notification(&self, method: ServerNotificationMethod, params: &impl Serialize) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            queue.push(notification(method, params));
            true
        });
    }

    pub(super) fn publish_language_server_message(
        &self,
        connection_id: Option<u64>,
        message: LanguageServerMessageNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageServerMessage,
            &message,
            connection_id,
        );
    }

    pub(super) fn publish_language_server_progress(
        &self,
        connection_id: Option<u64>,
        progress: LanguageServerProgressNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageServerProgress,
            &progress,
            connection_id,
        );
    }

    pub(super) fn publish_language_server_state(
        &self,
        connection_id: Option<u64>,
        state: LanguageServerStateNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageServerState,
            &state,
            connection_id,
        );
    }

    pub(super) fn publish_language_server_capabilities(
        &self,
        connection_id: Option<u64>,
        capabilities: ash_app_server_protocol::protocol::language::LanguageServerCapabilitiesNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageServerCapabilities,
            &capabilities,
            connection_id,
        );
    }

    pub(super) fn publish_language_diagnostics_refresh(
        &self,
        connection_id: Option<u64>,
        refresh: ash_app_server_protocol::protocol::language::LanguageDiagnosticsRefreshNotification,
    ) {
        self.publish_language_notification(
            ServerNotificationMethod::LanguageDiagnosticsRefresh,
            &refresh,
            connection_id,
        );
    }

    fn publish_language_notification<T: Serialize>(
        &self,
        method: ServerNotificationMethod,
        params: &T,
        connection_id: Option<u64>,
    ) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        state.subscribers.retain(|id, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if subscriber.scope_id != self.scope_id
                || connection_id.is_some_and(|owner| owner != *id)
            {
                return true;
            }
            if method == ServerNotificationMethod::LanguageServerProgress {
                queue.push_progress(notification(method, params));
            } else {
                queue.push(notification(method, params));
            }
            true
        });
    }

    fn publish_thread_transient(state: &mut BrokerState, update: &ThreadUpdateEnvelope) {
        let value = LazyCell::new(|| {
            ThreadNotification::new(notification(
                ServerNotificationMethod::SessionThreadUpdate,
                update,
            ))
        });
        state.subscribers.retain(|_, subscriber| {
            let Some(queue) = subscriber.queue.upgrade() else {
                return false;
            };
            if let Some(subscription) = subscriber.threads.get(&update.thread_id) {
                subscription.publish(&update.session_id, &value, &queue);
            }
            true
        });
    }
}

fn event_changes_agent_tree(event: &ThreadEvent) -> bool {
    matches!(
        event,
        ThreadEvent::ThreadCreated { .. }
            | ThreadEvent::ThreadHistoryMoved { .. }
            | ThreadEvent::ThreadArchived { .. }
            | ThreadEvent::ThreadRestored { .. }
            | ThreadEvent::ThreadMovedToSession { .. }
            | ThreadEvent::ThreadDirectoryChanged { .. }
            | ThreadEvent::ThreadTitleChanged { .. }
            | ThreadEvent::ThreadRecapUpdated { .. }
            | ThreadEvent::HistoryImported { .. }
            | ThreadEvent::ForkHistoryImported { .. }
            | ThreadEvent::ForkTurnImported { .. }
            | ThreadEvent::ForkHistoryImportCompleted { .. }
            | ThreadEvent::GoalCreated { .. }
            | ThreadEvent::GoalUpdated { .. }
            | ThreadEvent::GoalCleared { .. }
            | ThreadEvent::TurnAccepted { .. }
            | ThreadEvent::TurnStarted { .. }
            | ThreadEvent::TurnCancelling { .. }
            | ThreadEvent::TurnCompleted { .. }
            | ThreadEvent::TurnFailed { .. }
            | ThreadEvent::TurnInterrupted { .. }
            | ThreadEvent::InteractionRequested { .. }
            | ThreadEvent::InteractionResolved { .. }
            | ThreadEvent::InteractionCancelled { .. }
            | ThreadEvent::ModelUsageRecorded { .. }
            | ThreadEvent::ModelInvocationRecorded { .. }
            | ThreadEvent::DelegationResultReceived { .. }
            | ThreadEvent::AgentJoinRequested { .. }
            | ThreadEvent::AgentJoinSatisfied { .. }
    )
}

fn subscriber_observes_session(subscriber: &Subscriber, session_id: &SessionId) -> bool {
    subscriber.sessions.contains(session_id)
        || subscriber
            .threads
            .values()
            .any(|subscription| subscription.sessions.contains_key(session_id))
}

fn new_extension_packages_instance_id() -> String {
    let mut random = [0_u8; 16];
    if getrandom::getrandom(&mut random).is_ok() {
        return format!("extension_packages-{}", hex_bytes(&random));
    }
    format!(
        "extension_packages-{}-{}",
        std::process::id(),
        unix_time_millis()
    )
}

fn hex_bytes(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[usize::from(byte >> 4)] as char);
        encoded.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    encoded
}

// One watermark per Turn is enough because Core admits only one pending interaction per Turn.
// Retired identities also reject snapshots read before cancellation or connection cleanup.
fn record_interaction_version(
    state: &mut BrokerState,
    session_id: &SessionId,
    thread_id: &ThreadId,
    turn_id: &TurnId,
    sequence: u64,
    status: InteractionDeliveryStatus,
) -> bool {
    let key = (thread_id.clone(), turn_id.clone());
    if state.interaction_versions.get(&key).is_some_and(|version| {
        version.sequence >= sequence
            || version.status == InteractionDeliveryStatus::TurnEnded
            || matches!((&status, &version.status),
                (InteractionDeliveryStatus::Pending(id), InteractionDeliveryStatus::Retired(retired)) if id == retired)
    }) {
        return false;
    }
    state.interaction_versions.insert(
        key,
        InteractionDeliveryVersion {
            session_id: session_id.clone(),
            sequence,
            status: status.clone(),
        },
    );
    let stale = state
        .pending_interactions
        .iter()
        .filter_map(|(id, request)| {
            (&request.thread_id == thread_id
                && &request.turn_id == turn_id
                && match &status {
                    InteractionDeliveryStatus::Pending(request_id) => id != request_id,
                    InteractionDeliveryStatus::Retired(_)
                    | InteractionDeliveryStatus::TurnEnded => true,
                })
            .then(|| id.clone())
        })
        .collect::<Vec<_>>();
    for id in stale {
        state.pending_interactions.remove(&id);
        state.interaction_assignments.remove(&id);
    }
    true
}

fn retire_interaction_delivery(
    state: &mut BrokerState,
    request_id: &RequestId,
) -> Option<AgentRequestEnvelope> {
    state.interaction_assignments.remove(request_id);
    let request = state.pending_interactions.remove(request_id)?;
    if let Some(version) = state
        .interaction_versions
        .get_mut(&(request.thread_id.clone(), request.turn_id.clone()))
        && version.status.matches_request(request_id)
    {
        version.status = InteractionDeliveryStatus::Retired(request_id.clone());
    }
    Some(request)
}

fn take_owned_dynamic_interactions(
    state: &mut BrokerState,
    connection_id: u64,
    matches_scope: impl Fn(&AgentRequestEnvelope) -> bool,
) -> Vec<AgentRequestEnvelope> {
    let request_ids = state
        .interaction_assignments
        .iter()
        .filter_map(|(request_id, owner)| {
            if *owner != connection_id {
                return None;
            }
            let request = state.pending_interactions.get(request_id)?;
            (matches!(
                &request.interaction.request,
                ash_protocol::AgentRequest::DynamicTool { .. }
            ) && matches_scope(request))
            .then(|| request_id.clone())
        })
        .collect::<Vec<_>>();
    request_ids
        .into_iter()
        .filter_map(|request_id| retire_interaction_delivery(state, &request_id))
        .collect()
}

impl ash_skills_extension::SkillRuntimeEventSink for UpdateBroker {
    fn skills_changed(&self, generation: u64) {
        self.publish_skills_changed(generation);
    }
}

fn enqueue_hook_event(hook_events: &RwLock<Option<HookEventQueue>>, request: HookEventRequest) {
    let queue = hook_events
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    if let Some(queue) = queue
        && queue.has_enabled_event(request.event)
    {
        queue.try_send(request);
    }
}

fn is_handoff_destination(
    state: &BrokerState,
    handoff: &PendingConversationHandoff,
    target: u64,
) -> bool {
    state.subscribers.get(&target).is_some_and(|subscriber| {
        subscriber.product_host
            && Some(subscriber.scope_id) == state.session_scopes.get(&handoff.session).copied()
            && subscriber.queue.upgrade().is_some()
            && subscriber
                .threads
                .get(&handoff.thread)
                .and_then(|subscription| subscription.sessions.get(&handoff.session))
                == Some(&ThreadSubscriptionScope::Thread)
            && subscriber
                .agent_interactions
                .as_ref()
                .is_some_and(|capability| {
                    use ash_protocol::AgentInteractionKind;
                    capability.version == 1
                        && [
                            AgentInteractionKind::Approval,
                            AgentInteractionKind::Permissions,
                            AgentInteractionKind::UserInput,
                            AgentInteractionKind::ToolResultReview,
                        ]
                        .iter()
                        .all(|kind| capability.kinds.contains(kind))
                })
    })
}

fn reconcile_interaction_assignments(
    state: &mut BrokerState,
    hook_events: &RwLock<Option<HookEventQueue>>,
) {
    let invalid_assignments = state
        .interaction_assignments
        .iter()
        .filter_map(|(request_id, connection_id)| {
            let Some(request) = state.pending_interactions.get(request_id) else {
                return Some(request_id.clone());
            };
            let required_scope = state.session_scopes.get(&request.session_id).copied();
            let valid = state
                .subscribers
                .get(connection_id)
                .is_some_and(|subscriber| {
                    interaction_owner_matches(subscriber, request, required_scope)
                });
            (!valid).then_some(request_id.clone())
        })
        .collect::<Vec<_>>();
    for request_id in invalid_assignments {
        state.interaction_assignments.remove(&request_id);
    }

    let unassigned = state
        .pending_interactions
        .keys()
        .filter(|request_id| !state.interaction_assignments.contains_key(*request_id))
        .cloned()
        .collect::<Vec<_>>();
    for request_id in unassigned {
        let Some(request) = state.pending_interactions.get(&request_id) else {
            continue;
        };
        if request
            .interaction
            .deadline
            .is_some_and(|deadline| deadline.expires_at_unix_ms <= unix_time_millis())
        {
            continue;
        }
        let required_scope = state.session_scopes.get(&request.session_id).copied();
        let matching_queue = |connection_id: u64, subscriber: &Subscriber| {
            interaction_owner_matches(subscriber, request, required_scope)
                .then(|| subscriber.queue.upgrade())
                .flatten()
                .map(|queue| (connection_id, queue))
        };
        let owner = state
            .handoff_turn_owners
            .get(&(
                request.session_id.clone(),
                request.thread_id.clone(),
                request.turn_id.clone(),
            ))
            .and_then(|id| matching_queue(*id, state.subscribers.get(id)?))
            .or_else(|| {
                state
                    .subscribers
                    .iter()
                    .find_map(|(id, subscriber)| matching_queue(*id, subscriber))
            });

        if let Some((connection_id, queue)) = owner {
            queue.push(notification(
                ServerNotificationMethod::AgentRequest,
                request,
            ));
            enqueue_hook_event(
                hook_events,
                HookEventRequest {
                    event: HookEvent::Notification,
                    scope: HookEventScope::Turn {
                        session_id: request.session_id.clone(),
                        thread_id: request.thread_id.clone(),
                        turn_id: request.turn_id.clone(),
                    },
                    subject: Some(request.interaction.request_id.to_string()),
                    tool_name: None,
                },
            );
            state
                .interaction_assignments
                .insert(request_id, connection_id);
        }
    }
}

fn interaction_owner_matches(
    subscriber: &Subscriber,
    request: &AgentRequestEnvelope,
    required_scope: Option<u64>,
) -> bool {
    if required_scope != Some(subscriber.scope_id) {
        return false;
    }
    let Some(capability) = &subscriber.agent_interactions else {
        return false;
    };
    let subscription_scope = subscriber
        .threads
        .get(&request.thread_id)
        .and_then(|subscription| subscription.sessions.get(&request.session_id));
    let subscribed = match subscription_scope {
        Some(ThreadSubscriptionScope::Thread) => true,
        Some(ThreadSubscriptionScope::Session) => {
            capability.requires_thread_subscription != Some(true)
        }
        None => false,
    };
    subscribed
        && capability.version == 1
        && capability
            .kinds
            .contains(&request.interaction.request.kind())
        && match &request.interaction.request {
            ash_protocol::AgentRequest::DynamicTool { call } => capability
                .dynamic_tools
                .as_ref()
                .is_some_and(|tools| tools.contains(&call.name)),
            _ => true,
        }
}

pub(super) fn notification<T: Serialize>(method: ServerNotificationMethod, params: &T) -> Value {
    serde_json::to_value(JsonRpcNotification::new(
        method.as_str().into(),
        serde_json::to_value(params).expect("notification params must serialize"),
    ))
    .expect("JSON-RPC notification must serialize")
}

#[cfg(test)]
#[path = "update_broker_tests.rs"]
mod tests;
