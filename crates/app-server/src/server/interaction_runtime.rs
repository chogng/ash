use super::update_broker::UpdateBroker;
use super::update_broker::unix_time_millis;
use core_api::InteractionLifecycle;
use std::sync::Arc;
use std::time::Duration;

const EXPIRY_RETRY_INTERVAL: Duration = Duration::from_millis(50);

/// Enforces durable Agent interaction deadlines at the App Server delivery boundary.
pub(super) struct InteractionDeadlineWatcher {
    _worker: crate::host_runtime::Worker,
}

impl InteractionDeadlineWatcher {
    pub(super) fn start(
        executor: &tokio::runtime::Handle,
        threads: Arc<impl InteractionLifecycle + 'static>,
        updates: Arc<UpdateBroker>,
        mutation_gate: Arc<async_lock::Mutex<()>>,
    ) -> Self {
        let worker = crate::host_runtime::spawn_worker(executor, |token| async move {
            while updates.wait_for_interaction_deadline(&token).await {
                expire_deadlines(threads.as_ref(), &updates, &mutation_gate, &token).await;
                // A different directory may own this request or storage may be busy.
                tokio::select! {
                    _ = token.cancelled() => break,
                    _ = tokio::time::sleep(EXPIRY_RETRY_INTERVAL) => {},
                }
            }
        });
        Self { _worker: worker }
    }
}

async fn expire_deadlines(
    runtime: &impl InteractionLifecycle,
    updates: &UpdateBroker,
    mutation_gate: &async_lock::Mutex<()>,
    stop: &ash_async_utils::CancellationToken,
) {
    for request in updates.expired_agent_requests(unix_time_millis()) {
        // Once admitted, let durable expiry and publication finish together.
        let _mutation = tokio::select! {
            biased;
            _ = stop.cancelled() => return,
            guard = mutation_gate.lock() => guard,
        };
        match runtime
            .expire_interaction(
                &request.thread_id,
                &request.turn_id,
                &request.interaction.request_id,
                unix_time_millis(),
            )
            .await
        {
            Ok(Some(published)) => {
                updates.retire_agent_request(&request.interaction.request_id);
                updates.publish_thread(&request.thread_id, &published);
            }
            Ok(None) => {}
            Err(error) => log::warn!("Agent interaction expiry failed: {error}"),
        }
    }
}
