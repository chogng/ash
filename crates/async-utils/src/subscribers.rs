use std::sync::Arc;
use std::sync::Mutex;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::mpsc::unbounded_channel;

/// Delivers every committed change in order without retaining the publisher.
pub struct ChangeSubscribers<T> {
    senders: Mutex<Vec<Arc<UnboundedSender<T>>>>,
}

impl<T: Copy + Send + 'static> ChangeSubscribers<T> {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            senders: Mutex::new(Vec::new()),
        })
    }

    /// Calling the closure disconnects only this receiver after queued changes.
    /// Discarding it leaves the subscription active until the receiver goes away.
    pub fn subscribe(
        self: &Arc<Self>,
    ) -> (UnboundedReceiver<T>, impl FnOnce() + Send + Sync + use<T>) {
        let (sender, receiver) = unbounded_channel();
        let sender = Arc::new(sender);
        let key = Arc::downgrade(&sender);
        let subscribers = Arc::downgrade(self);
        self.senders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(sender);
        (receiver, move || {
            if let Some(subscribers) = subscribers.upgrade() {
                subscribers
                    .senders
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .retain(|entry| Arc::as_ptr(entry) != key.as_ptr());
            }
        })
    }

    pub fn publish(&self, change: T) {
        self.senders
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|sender| sender.send(change).is_ok());
    }
}
