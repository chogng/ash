use std::thread::JoinHandle;

/// Owns a blocking consumer and its independent way to close the input.
/// Disconnect before joining, even if the consumer holds a publisher clone.
pub(crate) struct SubscriptionWorker {
    unsubscribe: Option<Box<dyn FnOnce() + Send + Sync>>,
    thread: Option<JoinHandle<()>>,
}

impl SubscriptionWorker {
    pub(crate) fn start(
        name: &str,
        unsubscribe: impl FnOnce() + Send + Sync + 'static,
        run: impl FnOnce() + Send + 'static,
    ) -> Self {
        let thread = std::thread::Builder::new().name(name.into()).spawn(run);
        let mut worker = Self {
            unsubscribe: Some(Box::new(unsubscribe)),
            thread: None,
        };
        match thread {
            Ok(thread) => worker.thread = Some(thread),
            Err(error) => {
                log::error!("failed to start {name}: {error}");
                worker.disconnect();
            }
        }
        worker
    }

    fn disconnect(&mut self) {
        if let Some(unsubscribe) = self.unsubscribe.take() {
            unsubscribe();
        }
    }
}

impl Drop for SubscriptionWorker {
    fn drop(&mut self) {
        self.disconnect();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
