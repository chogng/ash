use super::AppServer;
use queue::Delivery;
use queue::QueuedMessage;
use std::sync::Arc;

impl AppServer {
    pub fn start_queue(self: &Arc<Self>) -> Result<Option<queue::QueueRuntime>, String> {
        self.queue
            .as_ref()
            .map(|store| {
                queue::QueueRuntime::start(self.executor(), store.clone(), self.clone())
                    .map_err(|error| error.to_string())
            })
            .transpose()
    }
}
#[async_trait::async_trait]
impl queue::QueueExecutor for AppServer {
    fn accepts(&self, message: &QueuedMessage) -> bool {
        self.queue_directory == message.request.directory
    }
    async fn ready(&self, message: &QueuedMessage) -> Result<bool, String> {
        self.queue_processor().queued_message_ready(message).await
    }
    async fn deliver(&self, message: &QueuedMessage) -> Result<Delivery, String> {
        self.queue_processor().deliver_queued_message(message).await
    }
    fn changed(&self, changes: Option<&[queue::QueueChange]>) {
        self.updates.publish_queue_changes(changes);
    }
    fn report_error(&self, error: &str) {
        log::error!("message queue: {error}");
    }
}
