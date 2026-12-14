use crate::QueueError;
use crate::QueueStore;
use crate::QueuedMessage;
use crate::store::CandidateCursor;
use protocol::TurnId;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

pub enum Delivery {
    Waiting,
    Started(TurnId),
    Rejected(String),
}

/// Host adapter for directory routing and idempotent Turn acceptance.
/// Implementations reconcile the command receipt before returning Started or retrying delivery.
pub trait QueueExecutor: Send + Sync + 'static {
    fn accepts(&self, message: &QueuedMessage) -> bool;
    fn ready(&self, message: &QueuedMessage) -> Result<bool, String>;
    fn deliver(&self, message: &QueuedMessage) -> Result<Delivery, String>;
    fn changed(&self, changes: Option<&[crate::QueueChange]>);
    fn report_error(&self, error: &str);
}

pub struct QueueRuntime {
    stop: mpsc::Sender<()>,
    worker: Option<JoinHandle<()>>,
    store: Arc<QueueStore>,
}

impl QueueRuntime {
    pub fn start(
        store: Arc<QueueStore>,
        executor: Arc<dyn QueueExecutor>,
    ) -> Result<Self, std::io::Error> {
        let (stop, receiver) = mpsc::channel();
        let worker_store = store.clone();
        let worker = std::thread::Builder::new()
            .name("ash-message-queue".into())
            .spawn(move || QueueWorker::new(&worker_store, executor.as_ref()).run(receiver))?;
        Ok(Self {
            stop,
            worker: Some(worker),
            store,
        })
    }
}

impl Drop for QueueRuntime {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        self.store.wake();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

struct QueueWorker<'a> {
    store: &'a QueueStore,
    executor: &'a dyn QueueExecutor,
    cursor: Option<CandidateCursor>,
    revision: Option<i64>,
}

impl<'a> QueueWorker<'a> {
    fn new(store: &'a QueueStore, executor: &'a dyn QueueExecutor) -> Self {
        Self {
            store,
            executor,
            cursor: None,
            revision: store.revision().ok(),
        }
    }

    fn run(mut self, stop: mpsc::Receiver<()>) {
        loop {
            // An enqueue or idle notification during delivery must interrupt the next wait.
            let observed = self.store.wake_generation();
            if let Err(error) = self.dispatch_page() {
                self.executor.report_error(&error.to_string());
            }
            if let Err(error) = self.publish_changes() {
                self.executor.report_error(&error.to_string());
            }
            if stop.try_recv() != Err(mpsc::TryRecvError::Empty) {
                break;
            }
            // Local mutations and shutdown signal the condition variable. Keep
            // the short retry for scheduled work, leases and uncertain reads.
            let timeout = if matches!(self.store.needs_host(), Ok(false)) {
                Duration::from_secs(1)
            } else {
                Duration::from_millis(100)
            };
            self.store.wait(observed, timeout);
        }
    }

    fn publish_changes(&mut self) -> Result<(), QueueError> {
        let current = self.store.revision()?;
        if self.revision == Some(current) {
            return Ok(());
        }
        let changes = match self.revision {
            Some(previous) => self.store.changes_since(previous, current)?,
            None => None,
        };
        self.executor.changed(changes.as_deref());
        self.revision = Some(current);
        Ok(())
    }

    fn dispatch_page(&mut self) -> Result<(), QueueError> {
        let now = i64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| QueueError::Storage(error.to_string()))?
                .as_millis(),
        )
        .map_err(|_| QueueError::Storage("clock overflow".into()))?;
        let page = self.store.candidate_page(now, self.cursor)?;
        // A failed claim must not pin the scan to one page. Each candidate
        // belongs to a different Thread and has its own transactional lease.
        self.cursor = page.next;
        for candidate in page.messages {
            if let Err(error) = self.dispatch(&candidate, now) {
                self.executor.report_error(&error);
            }
        }
        Ok(())
    }

    fn dispatch(&self, candidate: &QueuedMessage, now: i64) -> Result<(), String> {
        if !self.executor.accepts(candidate) || !self.executor.ready(candidate)? {
            return Ok(());
        }
        let Some(message) = self
            .store
            .claim(candidate, now)
            .map_err(|error| error.to_string())?
        else {
            return Ok(());
        };
        // Unknown delivery outcomes retain the lease and stable command ID for reconciliation.
        let delivery = self.executor.deliver(&message)?;
        self.store
            .finish(&message, &delivery, now)
            .map_err(|error| error.to_string())
    }
}
