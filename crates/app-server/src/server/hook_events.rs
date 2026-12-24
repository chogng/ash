use super::AppServer;
use super::RpcError;
use super::core_error;
use ash_async_utils::CancellationSource;
use ash_protocol::HookRunRecord;
use ash_protocol::HookRunStatus;
use core_api::CoreError;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookRunCompletion;
use core_api::HookRunEvidence;
use core_api::HookService;
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio::sync::oneshot;

/// A bounded queue for events emitted by synchronous callbacks. The directory
/// owns the consumer, so a retained notification broker cannot keep Hooks alive.
#[derive(Clone)]
pub(super) struct HookEventQueue {
    hooks: std::sync::Weak<dyn HookService>,
    sender: mpsc::Sender<HookEventRequest>,
}

impl HookEventQueue {
    pub(super) fn start(
        background: &crate::host_runtime::BackgroundHandle,
        hooks: Arc<dyn HookService>,
    ) -> Self {
        let (sender, mut pending) = mpsc::channel(256);
        let queue = Self {
            hooks: Arc::downgrade(&hooks),
            sender,
        };
        background.spawn(move |stop| async move {
            let token = stop.token();
            loop {
                let request = tokio::select! {
                    biased;
                    _ = token.cancelled() => break,
                    request = pending.recv() => request,
                };
                let Some(request) = request else { break };
                if let Err(error) = hooks.event(&request, &token).await
                    && !token.is_cancelled()
                {
                    log::warn!("{:?} Hook failed: {error}", request.event);
                }
            }
        });
        queue
    }

    pub(super) fn has_enabled_event(&self, event: ash_protocol::HookEvent) -> bool {
        self.hooks
            .upgrade()
            .is_some_and(|hooks| hooks.has_enabled_event(event))
    }

    pub(super) fn try_send(&self, request: HookEventRequest) -> bool {
        if let Err(error) = self.sender.try_send(request) {
            log::warn!("Hook event queue is unavailable: {error}");
            return false;
        }
        true
    }
}

pub(super) struct HookRunUpdates {
    pub(super) background: crate::host_runtime::BackgroundHandle,
    pub(super) threads: std::sync::Weak<ash_core::ThreadController>,
    pub(super) updates: std::sync::Weak<super::UpdateBroker>,
    pub(super) published: std::sync::Mutex<std::collections::BTreeMap<ash_protocol::ThreadId, u64>>,
}

struct HookCompletion {
    send: oneshot::Sender<(HookRunRecord, HookRunEvidence)>,
    saved: oneshot::Receiver<Result<(), CoreError>>,
}

fn observer_stopped() -> CoreError {
    CoreError::Cancelled("Hook history owner stopped".into())
}

#[async_trait::async_trait]
impl HookRunCompletion for HookCompletion {
    async fn finish(
        self: Box<Self>,
        run: HookRunRecord,
        evidence: HookRunEvidence,
    ) -> Result<(), CoreError> {
        self.send
            .send((run, evidence))
            .map_err(|_| observer_stopped())?;
        self.saved.await.map_err(|_| observer_stopped())?
    }
}

#[async_trait::async_trait]
impl core_api::HookRunObserver for HookRunUpdates {
    async fn start(
        self: Arc<Self>,
        scope: HookEventScope,
        mut run: HookRunRecord,
    ) -> Result<Option<Box<dyn HookRunCompletion>>, CoreError> {
        if matches!(scope, HookEventScope::User) {
            return Ok(None);
        }
        let (started, ready) = oneshot::channel();
        // One task owns both commits. A cancelled caller closes the result channel
        // even if it was still waiting for the first commit to finish.
        self.background.clone().spawn(move |stop| async move {
            let start = std::time::Instant::now();
            match self.publish(&scope, &run, None).await {
                Ok(true) => {}
                result => {
                    let _ = started.send(result.map(|_| None));
                    return;
                }
            }
            let (send, finish) = oneshot::channel();
            let (reply, saved) = oneshot::channel();
            let _ = started.send(Ok(Some(
                Box::new(HookCompletion { send, saved }) as Box<dyn HookRunCompletion>
            )));
            let token = stop.token();
            let result = tokio::select! {
                biased;
                result = finish => result.ok(),
                _ = token.cancelled() => None,
            };
            let outcome = match result {
                Some((completed, evidence)) => {
                    self.publish(&scope, &completed, Some(&evidence)).await
                }
                None => {
                    run.duration_ms = start.elapsed().as_millis().try_into().unwrap_or(u64::MAX);
                    run.status = HookRunStatus::Cancelled {
                        reason: "Hook execution stopped before completion".into(),
                    };
                    self.publish(&scope, &run, None).await
                }
            };
            if let Err(Err(error)) = reply.send(outcome.map(|_| ())) {
                log::warn!("Cannot record interrupted Hook: {error}");
            }
        });
        ready.await.map_err(|_| observer_stopped())?
    }
}

impl HookRunUpdates {
    async fn publish(
        &self,
        scope: &HookEventScope,
        run: &HookRunRecord,
        evidence: Option<&HookRunEvidence>,
    ) -> Result<bool, CoreError> {
        // The broker owns the Hook service; weak sinks avoid keeping a stopped host alive.
        let threads = self.threads.upgrade().ok_or_else(observer_stopped)?;
        let updates = self
            .updates
            .upgrade()
            .ok_or_else(|| core_api::CoreError::Cancelled("Hook delivery owner stopped".into()))?;
        let Some(update) = threads.record_hook_run(scope, run, evidence).await? else {
            return Ok(false);
        };
        // A safe point may precede Core's flush of item facts. Fetch that prefix without
        // blocking unrelated threads, then skip anything another publisher delivered.
        let after = self
            .published
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&update.thread_id)
            .copied()
            .unwrap_or_default();
        if after >= update.durable_sequence {
            return Ok(true);
        }
        let prefix = threads
            .thread_updates_after(&update.thread_id, after)
            .await?;
        let mut published = self
            .published
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let sequence = published.entry(update.thread_id).or_default();
        for pending in prefix {
            if pending.durable_sequence > *sequence {
                *sequence = pending.durable_sequence;
                updates.publish_thread_update(pending);
            }
        }
        Ok(true)
    }
}

impl AppServer {
    pub(super) async fn emit_hook_event(
        &self,
        request: &HookEventRequest,
    ) -> Result<HookEventDecision, RpcError> {
        let Some(hooks) = self.local_hook_runtime() else {
            return Ok(HookEventDecision::Continue);
        };
        let cancellation = CancellationSource::new();
        hooks
            .event(request, &cancellation.token())
            .await
            .map_err(core_error)
    }
}

#[cfg(all(test, unix))]
#[path = "hook_events_tests.rs"]
mod tests;
