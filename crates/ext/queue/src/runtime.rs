use crate::QueueError;
use crate::QueueStore;
use crate::QueuedMessage;
use crate::store::CandidateCursor;
use ash_async_utils::CancellationToken;
use ash_async_utils::runtime::Worker;
use protocol::TurnId;
use std::sync::Arc;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use tokio::runtime::Handle;

pub enum Delivery {
    Waiting,
    Started(TurnId),
    Rejected(String),
}

/// Host adapter for directory routing and idempotent Turn acceptance.
/// Implementations reconcile the command receipt before returning Started or retrying delivery.
#[async_trait::async_trait]
pub trait QueueExecutor: Send + Sync + 'static {
    fn accepts(&self, message: &QueuedMessage) -> bool;
    async fn ready(&self, message: &QueuedMessage) -> Result<bool, String>;
    async fn deliver(&self, message: &QueuedMessage) -> Result<Delivery, String>;
    fn changed(&self, changes: Option<&[crate::QueueChange]>);
    fn report_error(&self, error: &str);
}

/// A profile or embedded client owns one worker on its host's executor.
pub struct QueueRuntime {
    worker: Worker,
}

impl QueueRuntime {
    pub fn start(
        runtime: &Handle,
        store: Arc<QueueStore>,
        executor: Arc<dyn QueueExecutor>,
    ) -> Result<Self, std::io::Error> {
        let worker = Worker::spawn(runtime, |token| async move {
            QueueWorker::new(&store, executor.as_ref())
                .await
                .run(token)
                .await;
        })?;
        Ok(Self { worker })
    }

    /// Stops admitting work and waits for an in-flight delivery to record its result.
    pub async fn shutdown(self) {
        self.worker.shutdown().await;
    }
}

struct QueueWorker<'a> {
    store: &'a QueueStore,
    executor: &'a dyn QueueExecutor,
    cursor: Option<CandidateCursor>,
    revision: Option<i64>,
}

impl<'a> QueueWorker<'a> {
    async fn new(store: &'a QueueStore, executor: &'a dyn QueueExecutor) -> Self {
        Self {
            store,
            executor,
            cursor: None,
            revision: store.revision().await.ok(),
        }
    }

    async fn run(mut self, stop: CancellationToken) {
        while !stop.is_cancelled() {
            // Subscribe before scanning. A wake during delivery must interrupt the next wait.
            let changed = self.store.listen();
            if let Err(error) = self.dispatch_page(&stop).await {
                self.executor.report_error(&error.to_string());
            }
            if let Err(error) = self.publish_changes().await {
                self.executor.report_error(&error.to_string());
            }
            // Periodically recheck scheduled messages, expired leases and cross-process writes.
            let timeout = if matches!(self.store.needs_host().await, Ok(false)) {
                Duration::from_secs(1)
            } else {
                Duration::from_millis(100)
            };
            tokio::select! {
                _ = stop.cancelled() => break,
                _ = changed => {},
                _ = tokio::time::sleep(timeout) => {},
            }
        }
    }

    async fn publish_changes(&mut self) -> Result<(), QueueError> {
        let current = self.store.revision().await?;
        if self.revision == Some(current) {
            return Ok(());
        }
        let changes = match self.revision {
            Some(previous) => self.store.changes_since(previous, current).await?,
            None => None,
        };
        self.executor.changed(changes.as_deref());
        self.revision = Some(current);
        Ok(())
    }

    async fn dispatch_page(&mut self, stop: &CancellationToken) -> Result<(), QueueError> {
        let now = i64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| QueueError::Storage(error.to_string()))?
                .as_millis(),
        )
        .map_err(|_| QueueError::Storage("clock overflow".into()))?;
        let page = self.store.candidate_page(now, self.cursor).await?;
        // A failed claim must not pin the scan to one page. Each candidate
        // belongs to a different Thread and has its own transactional lease.
        self.cursor = page.next;
        for candidate in page.messages {
            if stop.is_cancelled() {
                break;
            }
            if let Err(error) = self.dispatch(&candidate, now, stop).await {
                self.executor.report_error(&error);
            }
        }
        Ok(())
    }

    async fn dispatch(
        &self,
        candidate: &QueuedMessage,
        now: i64,
        stop: &CancellationToken,
    ) -> Result<(), String> {
        if !self.executor.accepts(candidate)
            || !self.executor.ready(candidate).await?
            || stop.is_cancelled()
        {
            return Ok(());
        }
        let Some(message) = self
            .store
            .claim(candidate, now)
            .await
            .map_err(|error| error.to_string())?
        else {
            return Ok(());
        };
        // Unknown delivery outcomes retain the lease and stable command ID for reconciliation.
        let delivery = self.executor.deliver(&message).await?;
        self.store
            .finish(&message, &delivery, now)
            .await
            .map_err(|error| error.to_string())
    }
}
