use super::message_queue::MessageBudget;
use super::message_queue::MessageBytes;
use super::message_queue::serialized_value_bytes;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::ops::Deref;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use tokio::sync::Notify;

const MAX_NOTIFICATION_QUEUE_LEN: usize = 4_096;

tokio::task_local! {
    static DEFERRED: NotificationDeferral;
}

struct NotificationDeferral {
    queue: NotificationQueue,
    session_id: Option<String>,
    state: RefCell<NotificationQueueState>,
}

impl Drop for NotificationDeferral {
    fn drop(&mut self) {
        let state = self.state.get_mut();
        self.queue.extend_queued(std::mem::take(&mut state.values));
        if state.closed {
            self.queue.close();
        }
        if let Some(session_id) = &self.session_id {
            self.queue.release_session_notifications(session_id);
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct NotificationQueue {
    inner: Arc<NotificationQueueInner>,
}

#[derive(Debug, Default)]
struct NotificationQueueInner {
    state: Mutex<NotificationQueueState>,
    changed: Notify,
}

#[derive(Debug)]
struct NotificationQueueState {
    values: VecDeque<QueuedNotification>,
    budget: MessageBudget,
    closed: bool,
    sessions: BTreeMap<String, SessionNotifications>,
    initialized: bool,
}

impl Default for NotificationQueueState {
    fn default() -> Self {
        Self::new(MessageBudget::new(
            ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES,
        ))
    }
}

/// Only thread broadcasts share encoding. Each destination still reserves its
/// own queue budget and observes its own subscription and deferral order.
#[derive(Debug)]
pub(crate) struct ThreadNotification {
    value: Value,
    raw: String,
}

impl ThreadNotification {
    pub(super) fn new(value: Value) -> Arc<Self> {
        Arc::new(Self {
            raw: serde_json::to_string(&value).expect("thread notification must serialize"),
            value,
        })
    }
}

#[derive(Debug)]
pub(crate) enum NotificationPayload {
    Direct(Value),
    Thread(Arc<ThreadNotification>),
}

impl NotificationPayload {
    pub(crate) fn into_json(self) -> String {
        match self {
            Self::Direct(value) => super::serialize_response(value),
            Self::Thread(shared) => match Arc::try_unwrap(shared) {
                Ok(notification) => notification.raw,
                Err(shared) => shared.raw.clone(),
            },
        }
    }

    #[cfg(test)]
    fn into_value(self) -> Value {
        match self {
            Self::Direct(value) => value,
            Self::Thread(shared) => shared.value.clone(),
        }
    }
}

impl Deref for NotificationPayload {
    type Target = Value;
    fn deref(&self) -> &Value {
        match self {
            Self::Direct(value) => value,
            Self::Thread(shared) => &shared.value,
        }
    }
}

#[derive(Debug)]
struct QueuedNotification {
    value: NotificationPayload,
    _bytes: MessageBytes,
}

impl Deref for QueuedNotification {
    type Target = Value;
    fn deref(&self) -> &Value {
        &self.value
    }
}

impl NotificationQueueState {
    fn new(budget: MessageBudget) -> Self {
        Self {
            values: VecDeque::new(),
            budget,
            closed: false,
            sessions: BTreeMap::new(),
            initialized: true,
        }
    }
}

#[derive(Debug)]
struct SessionNotifications {
    active: usize,
    pending: NotificationQueueState,
}

impl NotificationQueueState {
    fn prune_transient(&mut self) {
        let resets = transcript_resets_for_dropped_notifications(&self.values);
        self.values
            .retain(|queued| !is_transient_notification(queued));
        for reset in resets {
            self.push_value(NotificationPayload::Direct(reset));
        }
    }

    fn push_value(&mut self, value: NotificationPayload) {
        if self.closed {
            return;
        }
        if let Some(session_id) = value.pointer("/params/sessionId").and_then(Value::as_str)
            && value.get("id").is_none()
            && let Some(session) = self.sessions.get_mut(session_id)
        {
            session.pending.push_value(value);
            return;
        }
        let size = match &value {
            NotificationPayload::Direct(value) => serialized_value_bytes(value),
            NotificationPayload::Thread(shared) => shared.raw.len(),
        };
        let mut bytes = self.budget.try_reserve(size);
        if self.values.len() >= MAX_NOTIFICATION_QUEUE_LEN || bytes.is_none() {
            // Apply the existing transcript reset contract at both limits. Durable events and
            // host calls are never silently dropped when a peer falls behind.
            self.prune_transient();
            if bytes.is_none() {
                bytes = self.budget.try_reserve(size);
            }
        }
        let Some(bytes) = bytes else {
            self.closed = true;
            return;
        };
        self.extend([QueuedNotification {
            value,
            _bytes: bytes,
        }]);
    }

    fn extend(&mut self, values: impl IntoIterator<Item = QueuedNotification>) {
        for value in values {
            if self.closed {
                break;
            }
            if let Some(session_id) = value.pointer("/params/sessionId").and_then(Value::as_str)
                && value.get("id").is_none()
                && let Some(session) = self.sessions.get_mut(session_id)
            {
                session.pending.extend([value]);
                continue;
            }
            if self.values.len() >= MAX_NOTIFICATION_QUEUE_LEN {
                self.prune_transient();
            }
            if self.values.len() >= MAX_NOTIFICATION_QUEUE_LEN {
                self.closed = true;
                break;
            }
            self.values.push_back(value);
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct NotificationQueueHandle {
    inner: Weak<NotificationQueueInner>,
}

pub(crate) struct NotificationListener {
    queue: NotificationQueue,
}

impl NotificationQueue {
    pub(super) fn before_initialize() -> Self {
        Self {
            inner: Arc::new(NotificationQueueInner {
                state: Mutex::new(NotificationQueueState {
                    initialized: false,
                    ..NotificationQueueState::default()
                }),
                changed: Notify::new(),
            }),
        }
    }

    pub(super) fn initialized(&self) {
        self.inner.state.lock().unwrap().initialized = true;
        self.inner.changed.notify_waiters();
    }

    pub(super) async fn with_request_order<F: Future>(
        &self,
        method: Option<ClientMethod>,
        session_id: Option<&str>,
        future: F,
    ) -> F::Output {
        // A browser callback continues an in-flight tool. Its approval and the preceding
        // Thread update must reach the owner before the callback can produce a response.
        // Normal queue budgets, subscriptions and any outstanding Session barrier still apply.
        if method == Some(ClientMethod::BrowserNetworkAuthorize) {
            return future.await;
        }
        self.defer_causal_notifications(session_id, future).await
    }

    pub(super) async fn defer_causal_notifications<F: Future>(
        &self,
        session_id: Option<&str>,
        future: F,
    ) -> F::Output {
        let budget = {
            let mut state = self.inner.state.lock().unwrap();
            let budget = state.budget.clone();
            if let Some(session_id) = session_id {
                state
                    .sessions
                    .entry(session_id.to_owned())
                    .or_insert_with(|| SessionNotifications {
                        active: 0,
                        pending: NotificationQueueState::new(budget.clone()),
                    })
                    .active += 1;
            }
            budget
        };
        // Scope the buffer to each poll of this request. Other tasks on the same
        // worker must continue delivering their own notifications.
        DEFERRED
            .scope(
                NotificationDeferral {
                    queue: self.clone(),
                    session_id: session_id.map(str::to_owned),
                    state: RefCell::new(NotificationQueueState::new(budget)),
                },
                future,
            )
            .await
    }

    fn release_session_notifications(&self, session_id: &str) {
        let mut state = self.inner.state.lock().unwrap();
        let session = state
            .sessions
            .get_mut(session_id)
            .expect("request owns its Session notification scope");
        session.active -= 1;
        if session.active == 0 {
            let pending = state
                .sessions
                .remove(session_id)
                .expect("completed Session notification scope exists")
                .pending;
            state.extend(pending.values);
            state.closed |= pending.closed;
            self.inner.changed.notify_waiters();
        }
    }

    pub(super) fn downgrade(&self) -> NotificationQueueHandle {
        NotificationQueueHandle {
            inner: Arc::downgrade(&self.inner),
        }
    }

    pub(super) fn buffer(&self) -> Self {
        let budget = self.inner.state.lock().unwrap().budget.clone();
        Self {
            inner: Arc::new(NotificationQueueInner {
                state: Mutex::new(NotificationQueueState::new(budget)),
                changed: Notify::new(),
            }),
        }
    }

    pub(super) fn forward_to(&self, target: &Self, mut include: impl FnMut(&Value) -> bool) {
        let (values, closed) = {
            let mut state = self.inner.state.lock().unwrap();
            (state.values.drain(..).collect::<Vec<_>>(), state.closed)
        };
        target.extend_queued(values.into_iter().filter(|value| include(value)));
        if closed {
            target.close();
        }
    }

    pub(crate) fn listener(&self) -> NotificationListener {
        NotificationListener {
            queue: self.clone(),
        }
    }

    pub(crate) fn push(&self, value: Value) {
        self.extend([value]);
    }

    /// Keep operation progress visible while its request is running, before background
    /// completion events. Queue budgets, initialization and Session ordering still apply.
    pub(super) fn push_progress(&self, value: Value) {
        self.extend_immediate([NotificationPayload::Direct(value)]);
    }

    pub(crate) fn extend(&self, values: impl IntoIterator<Item = Value>) {
        self.enqueue(values.into_iter().map(NotificationPayload::Direct));
    }

    pub(super) fn push_thread(&self, value: &Arc<ThreadNotification>) {
        self.enqueue([NotificationPayload::Thread(Arc::clone(value))]);
    }

    fn enqueue(&self, values: impl IntoIterator<Item = NotificationPayload>) {
        let mut values = Some(values);
        let immediate = DEFERRED
            .try_with(|deferred| {
                if !Arc::ptr_eq(&deferred.queue.inner, &self.inner) {
                    return None;
                }
                let values = values.take().unwrap();
                let mut immediate = Vec::new();
                for value in values {
                    if value.get("id").is_some() {
                        immediate.push(value);
                    } else {
                        deferred.state.borrow_mut().push_value(value);
                    }
                }
                Some(immediate)
            })
            .ok()
            .flatten()
            .unwrap_or_else(|| values.unwrap().into_iter().collect());
        self.extend_immediate(immediate);
    }

    fn extend_immediate(&self, values: impl IntoIterator<Item = NotificationPayload>) {
        if let Ok(mut state) = self.inner.state.lock() {
            let was_empty = state.values.is_empty();
            for value in values {
                state.push_value(value);
            }
            if (was_empty && !state.values.is_empty()) || state.closed {
                self.inner.changed.notify_waiters();
            }
        }
    }

    fn extend_queued(&self, values: impl IntoIterator<Item = QueuedNotification>) {
        let mut values = Some(values);
        let immediate = DEFERRED
            .try_with(|deferred| {
                if !Arc::ptr_eq(&deferred.queue.inner, &self.inner) {
                    return None;
                }
                let values = values.take().unwrap();
                let mut immediate = Vec::new();
                for value in values {
                    if value.get("id").is_some() {
                        immediate.push(value);
                    } else {
                        deferred.state.borrow_mut().extend([value]);
                    }
                }
                Some(immediate)
            })
            .ok()
            .flatten()
            .unwrap_or_else(|| values.unwrap().into_iter().collect());
        let mut state = self.inner.state.lock().unwrap();
        state.extend(immediate);
        if !state.values.is_empty() || state.closed {
            self.inner.changed.notify_waiters();
        }
    }

    #[cfg(test)]
    pub(crate) fn drain(&self) -> Vec<Value> {
        self.drain_payloads()
            .into_iter()
            .map(NotificationPayload::into_value)
            .collect()
    }

    pub(crate) fn drain_payloads(&self) -> Vec<NotificationPayload> {
        self.inner
            .state
            .lock()
            .map(|mut state| state.values.drain(..).map(|queued| queued.value).collect())
            .unwrap_or_default()
    }

    pub(crate) fn close(&self) {
        if let Ok(mut state) = self.inner.state.lock() {
            state.closed = true;
            self.inner.changed.notify_waiters();
        }
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.inner
            .state
            .lock()
            .map(|state| state.values.len())
            .unwrap_or_default()
    }
}

impl NotificationQueueHandle {
    pub(super) fn upgrade(&self) -> Option<NotificationQueue> {
        self.inner
            .upgrade()
            .map(|inner| NotificationQueue { inner })
    }
}

impl NotificationListener {
    pub(crate) async fn wait(&self) -> bool {
        loop {
            let changed = self.queue.inner.changed.notified();
            {
                let Ok(state) = self.queue.inner.state.lock() else {
                    return false;
                };
                if state.initialized && !state.values.is_empty() {
                    return true;
                }
                if state.closed {
                    return false;
                }
            }
            changed.await;
        }
    }

    #[cfg(test)]
    pub(crate) fn drain(&self) -> Vec<Value> {
        self.drain_payloads()
            .into_iter()
            .map(NotificationPayload::into_value)
            .collect()
    }

    pub(crate) fn drain_payloads(&self) -> Vec<NotificationPayload> {
        self.queue.drain_payloads()
    }

    pub(crate) fn close(&self) {
        self.queue.close();
    }
}

pub(super) fn is_transcript_notification(value: &Value) -> bool {
    matches!(
        value.get("method").and_then(Value::as_str),
        Some("session/thread/transcript/update" | "session/thread/transcript/textAppend")
    )
}

fn is_transient_notification(value: &Value) -> bool {
    let method = value.get("method").and_then(Value::as_str);
    method == Some("language/diagnostics")
        || is_transcript_notification(value) && value.pointer("/params/streamCursor").is_some()
        || method == Some("session/thread/update")
            && value
                .pointer("/params/update/type")
                .and_then(Value::as_str)
                .is_some_and(|kind| kind != "committed")
}

fn transcript_resets_for_dropped_notifications(
    values: &VecDeque<QueuedNotification>,
) -> Vec<Value> {
    let mut scopes = BTreeMap::<(String, String), (u64, u64)>::new();
    for value in values {
        if !is_transcript_notification(value) || value.pointer("/params/streamCursor").is_none() {
            continue;
        }
        let Some(session_id) = value.pointer("/params/sessionId").and_then(Value::as_str) else {
            continue;
        };
        let Some(thread_id) = value.pointer("/params/threadId").and_then(Value::as_str) else {
            continue;
        };
        let durable_sequence = value
            .pointer("/params/durableSequence")
            .and_then(Value::as_u64)
            .unwrap_or_default();
        let revision = value
            .pointer("/params/revision")
            .and_then(Value::as_u64)
            .unwrap_or_default();
        scopes
            .entry((session_id.to_owned(), thread_id.to_owned()))
            .and_modify(|watermark| {
                watermark.0 = watermark.0.max(durable_sequence);
                watermark.1 = watermark.1.max(revision);
            })
            .or_insert((durable_sequence, revision));
    }
    scopes
        .into_iter()
        .map(|((session_id, thread_id), (durable_sequence, revision))| {
            serde_json::json!({
                "jsonrpc": "2.0",
                "method": "session/thread/transcript/update",
                "params": {
                    "sessionId": session_id,
                    "threadId": thread_id,
                    "durableSequence": durable_sequence,
                    "revision": revision,
                    "changes": [{ "type": "clearTransient" }]
                }
            })
        })
        .collect()
}

#[cfg(test)]
#[path = "notification_queue_tests.rs"]
mod tests;
