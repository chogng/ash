use std::sync::Mutex;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::task::JoinHandle;

/// Owns one ordered subscription. Disconnect first so the consumer can drain
/// committed generations while the host runtime is still available.
pub(crate) struct SubscriptionWorker {
    unsubscribe: Mutex<Option<Box<dyn FnOnce() + Send + Sync>>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl SubscriptionWorker {
    pub(crate) fn start<T: Send + 'static, F: Future<Output = ()> + Send + 'static>(
        mut changes: UnboundedReceiver<T>,
        unsubscribe: impl FnOnce() + Send + Sync + 'static,
        mut on_change: impl FnMut(T) -> F + Send + 'static,
    ) -> Self {
        let task = tokio::spawn(async move {
            while let Some(change) = changes.recv().await {
                on_change(change).await;
            }
        });
        Self {
            unsubscribe: Mutex::new(Some(Box::new(unsubscribe))),
            task: Mutex::new(Some(task)),
        }
    }
    fn disconnect(&self) {
        let unsubscribe = self
            .unsubscribe
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(unsubscribe) = unsubscribe {
            unsubscribe();
        }
    }

    pub(super) async fn shutdown(&self) {
        self.disconnect();
        let task = self
            .task
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(task) = task
            && let Err(error) = task.await
        {
            log::warn!("Notification consumer stopped: {error}");
        }
    }
}

impl Drop for SubscriptionWorker {
    fn drop(&mut self) {
        self.disconnect();
    }
}
