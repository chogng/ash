use crate::IssueBatch;
use crate::Job;
use crate::Observation;
use crate::Review;
use crate::Store;
use crate::SyncError;
use crate::SyncInput;
use crate::Workflow;
use crate::store::SchedulerSnapshot;
use crate::store::active;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// The profile host supplies tracker IO and Core execution; the scheduler owns dispatch policy.
/// Repeated delivery must reconcile the frozen attempt's durable command before starting work.
#[async_trait::async_trait(?Send)]
pub trait Executor: Send + Sync + 'static {
    async fn poll(
        &self,
        workflow: &Workflow,
        input: &SyncInput,
        cancellation: &CancellationToken,
    ) -> Result<IssueBatch, SyncError>;
    async fn review(
        &self,
        job: &Job,
        workflow: &Workflow,
        cancellation: &CancellationToken,
    ) -> Result<Review, String>;
    async fn advance(
        &self,
        job: &Job,
        cancellation: &CancellationToken,
    ) -> Result<Observation, String>;
    async fn cleanup(&self, job: &Job, cancellation: &CancellationToken) -> Result<(), String>;
    fn changed(&self);
    fn report_error(&self, error: &str);
}

/// One profile scheduler, independent of renderer connections. Drop cancels IO and joins workers.
pub struct Runtime {
    cancellation: CancellationSource,
    worker: Option<JoinHandle<()>>,
}

impl Runtime {
    pub fn start(store: Arc<Store>, executor: Arc<dyn Executor>) -> Result<Self, std::io::Error> {
        let cancellation = CancellationSource::new();
        let token = cancellation.token();
        let worker = std::thread::Builder::new()
            .name("ash-symphony".into())
            .spawn(move || Scheduler::new(store, executor, token).run())?;
        Ok(Self {
            cancellation,
            worker: Some(worker),
        })
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        self.cancellation.cancel();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

/// One handle per admitted key. The handle owns its result, so a worker can
/// always finish during shutdown without a coordinator draining a channel.
struct Workers<T> {
    handles: BTreeMap<String, JoinHandle<T>>,
    limit: usize,
}

impl<T: Send + 'static> Workers<T> {
    fn new(limit: usize) -> Self {
        Self {
            handles: BTreeMap::new(),
            limit,
        }
    }

    fn is_empty(&self) -> bool {
        self.handles.is_empty()
    }

    fn try_start<F: Future<Output = T>>(
        &mut self,
        id: &str,
        name: &str,
        task: impl FnOnce() -> F + Send + 'static,
    ) -> std::io::Result<()> {
        if self.handles.len() >= self.limit || self.handles.contains_key(id) {
            return Ok(());
        }
        let handle = std::thread::Builder::new()
            .name(name.into())
            .spawn(move || ash_async_utils::block_on(task()))?;
        self.handles.insert(id.to_owned(), handle);
        Ok(())
    }

    fn finished(&mut self, executor: &dyn Executor) -> impl Iterator<Item = T> {
        self.handles
            .extract_if(.., |_, worker| worker.is_finished())
            .filter_map(move |(id, worker)| match worker.join() {
                Ok(result) => Some(result),
                Err(_) => {
                    executor.report_error(&format!("Symphony worker panicked for {id}"));
                    None
                }
            })
    }

    fn join(self) {
        for worker in self.handles.into_values() {
            let _ = worker.join();
        }
    }
}

struct Scheduler {
    store: Arc<Store>,
    executor: Arc<dyn Executor>,
    cancellation: CancellationToken,
    polls: Workers<(Workflow, Result<IssueBatch, SyncError>)>,
    reviews: Workers<(Job, Result<Review, String>)>,
    executions: Workers<(Job, Result<Observation, String>)>,
    retry_at: BTreeMap<String, u64>,
}

impl Scheduler {
    fn new(
        store: Arc<Store>,
        executor: Arc<dyn Executor>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            store,
            executor,
            cancellation,
            polls: Workers::new(4),
            reviews: Workers::new(4),
            executions: Workers::new(100),
            retry_at: BTreeMap::new(),
        }
    }

    fn run(mut self) {
        while !self.cancellation.is_cancelled() {
            // Register before reading the schedule so a concurrent submission
            // cannot slip between the due check and the wait.
            let changed = self.store.changed.listen();
            let idle = match self.tick(now()) {
                Ok(delay) => delay,
                Err(error) => {
                    self.executor.report_error(&error.to_string());
                    None
                }
            };
            let deadline = std::time::Instant::now() + idle.unwrap_or(Duration::from_millis(250));
            let wake = async {
                match idle {
                    Some(_) => changed.await,
                    // Do not let the coordinator's own commits spin an active tick.
                    None => std::future::pending().await,
                }
            };
            if ash_async_utils::block_on(ash_async_utils::wait_until(
                wake,
                deadline,
                &self.cancellation,
            ))
            .is_err()
            {
                break;
            }
        }
        // Runtime cancels IO before joining the coordinator.
        self.executions.join();
        self.polls.join();
        self.reviews.join();
    }

    fn tick(&mut self, now: u64) -> Result<Option<Duration>, crate::Error> {
        // In-flight work must be reconciled even if a control paused the workflow.
        if self.polls.is_empty()
            && self.reviews.is_empty()
            && self.executions.is_empty()
            && let delay = self.store.idle_wait(now)?
            && !delay.is_zero()
        {
            return Ok(Some(delay));
        }
        let before = self.store.scheduler_snapshot()?;
        let refreshed;
        let inputs = if self.reconcile(now) {
            // Poll timestamps and paused workflows with active jobs may have changed.
            refreshed = self.store.scheduler_snapshot()?;
            &refreshed
        } else {
            &before
        };
        self.poll_workflows(inputs, now);
        if let Err(error) = self.store.reserve(now) {
            self.executor.report_error(&error.to_string());
        }
        let after = self.store.scheduler_snapshot()?;
        let changed = after.changed_since(&before);
        self.dispatch(after, now);
        if changed {
            self.executor.changed();
        }
        Ok(None)
    }

    fn reconcile(&mut self, now: u64) -> bool {
        let mut completed = false;
        for (workflow, result) in self.polls.finished(self.executor.as_ref()) {
            completed = true;
            let saved = match result {
                Ok(issues) => self.store.apply_sync(&workflow, issues, now),
                Err(error) => self
                    .store
                    .poll_error(&workflow.id, &workflow.digest, error, now),
            };
            if let Err(error) = saved {
                let message = error.to_string();
                let _ = self.store.poll_error(
                    &workflow.id,
                    &workflow.digest,
                    message.clone().into(),
                    now,
                );
                self.executor.report_error(&message);
            }
        }
        for (job, result) in self.reviews.finished(self.executor.as_ref()) {
            completed = true;
            let review = result.unwrap_or_else(|error| {
                self.executor.report_error(&error);
                Review::Waiting
            });
            if let Err(error) = self.store.observe_review(&job, review, now) {
                self.executor.report_error(&error.to_string());
            }
        }
        for (job, result) in self.executions.finished(self.executor.as_ref()) {
            completed = true;
            let saved = match result {
                Ok(observation) => self.store.observe(&job, observation, now),
                Err(error) => {
                    // Reconcile the frozen command on retry, without reserving a second attempt.
                    self.retry_at
                        .insert(job.id.clone(), now.saturating_add(5_000));
                    self.store.advance_error(&job, error)
                }
            };
            if let Err(error) = saved {
                self.executor.report_error(&error.to_string());
            }
        }
        completed
    }

    fn poll_workflows(&mut self, inputs: &SchedulerSnapshot, now: u64) {
        for plan in inputs.plans.values() {
            if self.cancellation.is_cancelled() {
                break;
            }
            if self.polls.handles.len() >= self.polls.limit {
                break;
            }
            if !inputs.poll_due(plan, now) || self.polls.handles.contains_key(&plan.workflow.id) {
                continue;
            }
            let workflow = plan.workflow.clone();
            let input = inputs.sync_input(plan);
            let executor = Arc::clone(&self.executor);
            let token = self.cancellation.clone();
            if let Err(error) = self.polls.try_start(
                &plan.workflow.id,
                "ash-symphony-tracker",
                move || async move {
                    let result = executor.poll(&workflow, &input, &token).await;
                    (workflow, result)
                },
            ) && let Err(error) = self.store.poll_error(
                &plan.workflow.id,
                &plan.workflow.digest,
                error.to_string().into(),
                now,
            ) {
                self.executor.report_error(&error.to_string());
            }
        }
    }

    fn dispatch(&mut self, snapshot: SchedulerSnapshot, now: u64) {
        self.retry_at.retain(|_, retry| *retry > now);
        for (id, job) in snapshot.jobs {
            if self.cancellation.is_cancelled() {
                break;
            }
            if let Some(plan) = snapshot.plans.get(&job.workflow_id)
                && job
                    .review_due_at(plan, &snapshot.settings)
                    .is_some_and(|at| at <= now)
            {
                let executor = Arc::clone(&self.executor);
                let token = self.cancellation.clone();
                let workflow = plan.workflow.clone();
                if let Err(error) =
                    self.reviews
                        .try_start(&id, "ash-symphony-review", move || async move {
                            let result = executor.review(&job, &workflow, &token).await;
                            (job, result)
                        })
                {
                    self.executor.report_error(&error.to_string());
                }
                continue;
            }
            if (!active(job.status) && !job.cleanup_pending) || self.retry_at.contains_key(&id) {
                continue;
            }
            let executor = Arc::clone(&self.executor);
            let token = self.cancellation.clone();
            if let Err(error) =
                self.executions
                    .try_start(&id, "ash-symphony-execution", move || async move {
                        let result = if active(job.status) {
                            executor.advance(&job, &token).await
                        } else {
                            executor.cleanup(&job, &token).await.map(|()| Observation {
                                status: job.status,
                                session_id: job.session_id.clone(),
                                thread_id: job.thread_id.clone(),
                                turn_id: job.turn_id.clone(),
                                error: None,
                            })
                        };
                        (job, result)
                    })
            {
                self.executor.report_error(&error.to_string());
            }
        }
    }
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}
