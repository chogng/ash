use super::update_broker::UpdateBroker;
use super::update_broker::unix_time_millis;
use core_api::InteractionLifecycle;
use std::sync::Arc;

use std::time::Duration;

const EXPIRY_RETRY_INTERVAL: Duration = Duration::from_millis(50);

/// Enforces durable Agent interaction deadlines at the App Server delivery boundary.
pub(super) struct InteractionDeadlineWatcher {
    stop: ash_async_utils::CancellationSource,
}

impl InteractionDeadlineWatcher {
    pub(super) fn start(
        threads: Arc<impl InteractionLifecycle + 'static>,
        updates: Arc<UpdateBroker>,
        mutation_gate: Arc<async_lock::Mutex<()>>,
    ) -> Self {
        let stop = ash_async_utils::CancellationSource::new();
        let token = stop.token();
        match super::request_dispatch::runtime() {
            Ok(runtime) => {
                runtime.spawn(async move {
                    while updates.wait_for_interaction_deadline(&token).await {
                        expire_deadlines(threads.as_ref(), &updates, &mutation_gate).await;
                        // A different directory may own this request or storage may be busy.
                        tokio::select! {
                            _ = token.cancelled() => break,
                            _ = tokio::time::sleep(EXPIRY_RETRY_INTERVAL) => {},
                        }
                    }
                });
            }
            Err(error) => log::error!("Cannot start interaction deadline watcher: {error}"),
        }
        Self { stop }
    }
}

impl Drop for InteractionDeadlineWatcher {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

async fn expire_deadlines(
    runtime: &impl InteractionLifecycle,
    updates: &UpdateBroker,
    mutation_gate: &async_lock::Mutex<()>,
) {
    for request in updates.expired_agent_requests(unix_time_millis()) {
        let _mutation = mutation_gate.lock().await;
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
