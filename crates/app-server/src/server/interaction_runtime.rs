use super::update_broker::UpdateBroker;
use super::update_broker::unix_time_millis;
use core_api::InteractionLifecycle;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::thread::JoinHandle;
use std::time::Duration;

const EXPIRY_RETRY_INTERVAL: Duration = Duration::from_millis(50);

/// Enforces durable Agent interaction deadlines at the App Server delivery boundary.
pub(super) struct InteractionDeadlineWatcher {
    stopped: Arc<AtomicBool>,
    updates: Arc<UpdateBroker>,
    thread: Option<JoinHandle<()>>,
}

impl InteractionDeadlineWatcher {
    pub(super) fn start(
        threads: Arc<dyn InteractionLifecycle>,
        updates: Arc<UpdateBroker>,
        mutation_gate: Arc<Mutex<()>>,
    ) -> Self {
        let stopped = Arc::new(AtomicBool::new(false));
        let stop = Arc::clone(&stopped);
        let broker = Arc::clone(&updates);
        let thread = std::thread::Builder::new()
            .name("ash-agent-interaction-deadlines".into())
            .spawn(move || {
                while broker.wait_for_interaction_deadline(&stop) {
                    expire_deadlines(threads.as_ref(), &broker, &mutation_gate);
                    // A different directory may own this request or storage may be busy.
                    std::thread::park_timeout(EXPIRY_RETRY_INTERVAL);
                }
            })
            .ok();
        Self {
            stopped,
            updates,
            thread,
        }
    }
}

impl Drop for InteractionDeadlineWatcher {
    fn drop(&mut self) {
        self.updates.stop_deadline_wait(&self.stopped);
        if let Some(thread) = self.thread.take() {
            thread.thread().unpark();
            let _ = thread.join();
        }
    }
}

fn expire_deadlines(
    runtime: &dyn InteractionLifecycle,
    updates: &UpdateBroker,
    mutation_gate: &Mutex<()>,
) {
    for request in updates.expired_agent_requests(unix_time_millis()) {
        let Ok(_mutation) = mutation_gate.lock() else {
            return;
        };
        match runtime.expire_interaction(
            &request.thread_id,
            &request.turn_id,
            &request.interaction.request_id,
            unix_time_millis(),
        ) {
            Ok(Some(published)) => {
                updates.retire_agent_request(&request.interaction.request_id);
                updates.publish_thread(&request.thread_id, &published);
            }
            Ok(None) => {}
            Err(error) => log::warn!("Agent interaction expiry failed: {error}"),
        }
    }
}
