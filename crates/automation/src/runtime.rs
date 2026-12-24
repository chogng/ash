use crate::AutomationError;
use crate::AutomationStore;
use ash_async_utils::CancellationToken;
use ash_async_utils::runtime::Worker;
use ash_protocol::AutomationRun;
use ash_protocol::UnixMillis;
use std::sync::Arc;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use tokio::runtime::Handle;

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

const POLL_INTERVAL: Duration = Duration::from_secs(1);
const SUSPENSION_THRESHOLD_MS: u64 = 60_000;

/// Host adapter that delivers a stable run identity to the existing execution owner and returns
/// its observed state. Calls for distinct runs can overlap. Implementations must reconcile
/// accepted commands before retrying delivery.
#[async_trait::async_trait]
pub trait AutomationExecutor: Send + Sync + 'static {
    async fn advance(&self, run: &AutomationRun, now: UnixMillis) -> Result<AutomationRun, String>;
    fn changed(&self);
    fn report_error(&self, message: &str);
}

/// One profile scheduler. Dropping it stops new dispatches and joins its workers.
pub struct AutomationRuntime {
    workers: Vec<Worker>,
}

impl AutomationRuntime {
    pub fn start(
        runtime: &Handle,
        store: Arc<AutomationStore>,
        executor: Arc<dyn AutomationExecutor>,
    ) -> Result<Self, std::io::Error> {
        let schedule_store = Arc::clone(&store);
        let schedule_executor = Arc::clone(&executor);
        let scheduler = Worker::spawn(runtime, |stop| async move {
            if let Err(error) = schedule(&schedule_store, schedule_executor.as_ref(), &stop).await {
                schedule_executor.report_error(&error.to_string());
            }
        })?;
        // Slow provider observations cannot delay scheduling or unconditional runs.
        let mut workers = vec![scheduler];
        for kind in [RunKind::Unconditional, RunKind::Conditional] {
            let store = Arc::clone(&store);
            let executor = Arc::clone(&executor);
            workers.push(Worker::spawn(runtime, |stop| async move {
                execute(&store, executor.as_ref(), kind, &stop).await;
            })?);
        }
        Ok(Self { workers })
    }

    fn stop(&self) {
        for worker in &self.workers {
            worker.cancel();
        }
    }

    /// Stop polling and let every admitted observation reach the durable store.
    pub async fn shutdown(mut self) {
        self.stop();
        while let Some(worker) = self.workers.pop() {
            worker.shutdown().await;
        }
    }
}

impl Drop for AutomationRuntime {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn now() -> Result<UnixMillis, AutomationError> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| AutomationError::Invalid(error.to_string()))?
        .as_millis();
    let millis =
        u64::try_from(millis).map_err(|_| AutomationError::Invalid("timestamp overflow".into()))?;
    UnixMillis::new(millis).map_err(|message| AutomationError::Invalid(message.into()))
}

async fn schedule(
    store: &AutomationStore,
    executor: &dyn AutomationExecutor,
    stop: &CancellationToken,
) -> Result<(), AutomationError> {
    let mut last_checked = now()?;
    let mut idle_since = last_checked;
    while !stop.is_cancelled() {
        let result = match now() {
            Ok(current) => poll_due(store, &mut last_checked, idle_since, current).await,
            Err(error) => Err(error),
        };
        match result {
            Ok(true) => executor.changed(),
            Ok(false) => {}
            Err(error) => executor.report_error(&error.to_string()),
        }
        idle_since = now()?;
        wait_for_poll(stop).await;
    }
    Ok(())
}

async fn wait_for_poll(stop: &CancellationToken) {
    tokio::select! {
        _ = stop.cancelled() => {}
        _ = tokio::time::sleep(POLL_INTERVAL) => {}
    }
}

async fn poll_due(
    store: &AutomationStore,
    last_checked: &mut UnixMillis,
    idle_since: UnixMillis,
    current: UnixMillis,
) -> Result<bool, AutomationError> {
    // Only a long pause during the idle wait counts as suspension. Time spent
    // processing the previous poll belongs to the interval we still need to scan.
    if current.get().saturating_sub(idle_since.get()) > SUSPENSION_THRESHOLD_MS {
        *last_checked = current;
    }
    let changed = store.poll(*last_checked, current).await?;
    *last_checked = current;
    Ok(changed)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RunKind {
    Unconditional,
    Conditional,
}

async fn execute(
    store: &AutomationStore,
    executor: &dyn AutomationExecutor,
    kind: RunKind,
    stop: &CancellationToken,
) {
    while !stop.is_cancelled() {
        match store.active_runs().await {
            Ok(runs) => {
                for run in runs.into_iter().filter(|run| {
                    run.definition.condition.is_some() == (kind == RunKind::Conditional)
                }) {
                    if stop.is_cancelled() {
                        return;
                    }
                    let result = match now() {
                        Ok(current) => advance(store, executor, &run, current).await,
                        Err(error) => Err(error),
                    };
                    if let Err(error) = result {
                        executor.report_error(&error.to_string());
                    }
                }
            }
            Err(error) => executor.report_error(&error.to_string()),
        }
        wait_for_poll(stop).await;
    }
}

async fn advance(
    store: &AutomationStore,
    executor: &dyn AutomationExecutor,
    run: &AutomationRun,
    current: UnixMillis,
) -> Result<(), AutomationError> {
    match executor.advance(run, current).await {
        Ok(observed) if observed != *run => {
            store.observe(&observed).await?;
            executor.changed();
        }
        Ok(_) => {}
        // An unavailable observation must not turn an unknown outcome into a new execution.
        Err(error) if run.message.as_deref() != Some(&error) => {
            // advance may already have durably reserved a provider event. Preserve
            // that reservation and any concurrent stop instead of republishing the old snapshot.
            let mut observed = store.get_run(&run.id).await?;
            observed.message = Some(error.clone());
            store.observe(&observed).await?;
            executor.changed();
            executor.report_error(&error);
        }
        Err(_) => {}
    }
    Ok(())
}
