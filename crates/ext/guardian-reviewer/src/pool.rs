use crate::AutoReviewError;
use crate::LlmActionClassifier;
use crate::ReviewModel;
use action_policy::ActionClassifier;
use action_policy::ActionReviewRequest;
use ash_utils_critical_path::ReviewExecution;
use async_utils::CancellationReason;
use async_utils::CancellationSource;
use async_utils::CancellationToken;
use async_utils::FutureCancellationExt;
use async_utils::WaitOutcome;
use protocol::ClassifierAssessment;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::time::Duration;
use std::time::Instant;
use tokio::runtime::Runtime;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

/// Resource limits apply to queued time, retries and model execution together.
#[derive(Clone, Copy)]
pub struct ReviewLimits {
    pub concurrent: usize,
    pub timeout: Duration,
}
impl Default for ReviewLimits {
    fn default() -> Self {
        Self {
            concurrent: 4,
            timeout: Duration::from_secs(90),
        }
    }
}

/// Reuses an isolated reviewer model while bounding concurrent review tasks.
pub struct ReviewerPool<M> {
    model: Arc<M>,
    capacity: Arc<Semaphore>,
    cooldown: Arc<Mutex<Option<Instant>>>,
    limits: ReviewLimits,
    metrics: diagnostics::Metrics,
    metric_tags: Vec<(&'static str, String)>,
}
impl<M: ReviewModel + 'static> ReviewerPool<M> {
    pub fn new(model: M) -> Self {
        Self {
            model: Arc::new(model),
            capacity: Arc::new(Semaphore::new(ReviewLimits::default().concurrent)),
            cooldown: Arc::new(Mutex::new(None)),
            limits: ReviewLimits::default(),
            metrics: diagnostics::Metrics::default(),
            metric_tags: Vec::new(),
        }
    }
    pub fn with_limits(model: M, limits: ReviewLimits) -> Result<Self, AutoReviewError> {
        if !(1..=16).contains(&limits.concurrent)
            || limits.timeout.is_zero()
            || limits.timeout > Duration::from_secs(90)
        {
            return Err(AutoReviewError::InvalidRequest(
                "invalid reviewer limits".into(),
            ));
        }
        Ok(Self {
            model: Arc::new(model),
            capacity: Arc::new(Semaphore::new(limits.concurrent)),
            cooldown: Arc::new(Mutex::new(None)),
            limits,
            metrics: diagnostics::Metrics::default(),
            metric_tags: Vec::new(),
        })
    }
    /// Injects the host meter and frozen model metadata; request text is never a label.
    pub fn with_metrics(
        mut self,
        metrics: diagnostics::Metrics,
        tags: Vec<(&'static str, String)>,
    ) -> Self {
        self.metrics = metrics;
        self.metric_tags = tags;
        self
    }

    /// Starts an asynchronous assessment with cancellation inherited from its caller.
    pub fn submit(
        &self,
        request: ActionReviewRequest,
        cancellation: &CancellationToken,
    ) -> Result<ReviewTask, AutoReviewError> {
        self.submit_observed(request, cancellation, None)
    }

    pub fn submit_observed(
        &self,
        request: ActionReviewRequest,
        cancellation: &CancellationToken,
        execution: Option<ReviewExecution>,
    ) -> Result<ReviewTask, AutoReviewError> {
        if let Some(observer) = &execution {
            observer.observe();
        }
        let mut tags: Vec<_> = self
            .metric_tags
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect();
        tags.push((
            "action",
            match request.action().kind() {
                protocol::ActionKind::LocalProcess(_) => "local_process",
                protocol::ActionKind::FileSystemMutation => "file_system_mutation",
                protocol::ActionKind::NetworkRequest => "network_request",
                protocol::ActionKind::BrowserInteraction => "browser_interaction",
                protocol::ActionKind::ExternalServiceMutation => "external_service_mutation",
                protocol::ActionKind::CredentialUse => "credential_use",
                protocol::ActionKind::SystemOperation => "system_operation",
            },
        ));
        tags.push((
            "phase",
            match request.phase() {
                protocol::ActionReviewPhase::Initial => "initial",
                protocol::ActionReviewPhase::SandboxDenial(_) => "sandbox_denial",
            },
        ));
        let timer = self
            .metrics
            .start(diagnostics::MetricOperation::GuardianReview, &tags);
        let metric = Arc::new(Mutex::new(Some(timer)));
        let result = self.submit_inner(request, cancellation, metric.clone(), execution);
        if let Err(error) = &result {
            finish_shared_metric(&metric, &Err(error.clone()));
        }
        result
    }

    fn submit_inner(
        &self,
        request: ActionReviewRequest,
        cancellation: &CancellationToken,
        metric: Arc<Mutex<Option<diagnostics::MetricTimer>>>,
        execution: Option<ReviewExecution>,
    ) -> Result<ReviewTask, AutoReviewError> {
        if cancellation.is_cancelled() {
            return Err(AutoReviewError::Cancelled);
        }
        // Standalone synchronous clients can submit work before they start
        // waiting. The pool must continue driving its own deadlines meanwhile.
        static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
        let runtime = RUNTIME
            .get_or_init(|| {
                tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(1)
                    .thread_name("ash-guardian")
                    .enable_all()
                    .build()
                    .map_err(|error| error.to_string())
            })
            .as_ref()
            .map_err(|error| AutoReviewError::Model(error.clone()))?;
        let deadline = Instant::now() + self.limits.timeout;
        let source = cancellation.child_source();
        let owner = source.clone();
        let capacity = self.capacity.clone();
        let cooldown = self.cooldown.clone();
        let classifier = LlmActionClassifier::shared(self.model.clone(), execution);
        let worker_metric = metric.clone();
        let worker = runtime.spawn(async move {
            let token = owner.token();
            let job = async {
                let _permit = capacity
                    .acquire()
                    .with_cancellation(token.clone())
                    .await
                    .map_err(|_| AutoReviewError::Cancelled)?
                    .map_err(|_| AutoReviewError::Model("reviewer pool closed".into()))?;
                let mut attempt = 0;
                loop {
                    // A different invocation can extend the shared cooldown while we sleep.
                    loop {
                        let until = *cooldown.lock().expect("review cooldown poisoned");
                        let Some(until) = until.filter(|until| *until > Instant::now()) else {
                            break;
                        };
                        wait_before_attempt(until, &token).await?;
                    }
                    if Instant::now() >= deadline {
                        return Err(AutoReviewError::TimedOut);
                    }
                    let result = classifier.classify_async(&request, &token).await;
                    if let Err(AutoReviewError::RateLimited { retry_at }) = &result {
                        let until =
                            retry_at.unwrap_or_else(|| Instant::now() + Duration::from_secs(60));
                        let mut shared = cooldown.lock().expect("review cooldown poisoned");
                        *shared = Some(shared.map_or(until, |previous| previous.max(until)));
                    }
                    attempt += 1;
                    if attempt == 3
                        || !matches!(
                            result,
                            Err(AutoReviewError::Transient(_) | AutoReviewError::RateLimited { .. })
                        )
                    {
                        return result;
                    }
                    wait_before_attempt(Instant::now() + Duration::from_millis(20), &token).await?;
                }
            };
            let mut job = std::pin::pin!(job);
            let result = match async_utils::wait_until(&mut job, deadline, &token).await {
                Ok(WaitOutcome::Ready(result)) => result,
                expired => {
                    let timed_out = expired.is_ok()
                        || token
                            .cancellation()
                            .is_some_and(|c| c.reason() == &CancellationReason::DeadlineExceeded);
                    if timed_out {
                        owner.cancel_with(CancellationReason::DeadlineExceeded);
                    }
                    // An admitted provider may still be draining its response.
                    // Retain its permit until cancellation has actually settled.
                    let _ = job.await;
                    Err(if timed_out {
                        AutoReviewError::TimedOut
                    } else {
                        AutoReviewError::Cancelled
                    })
                }
            };
            finish_shared_metric(&worker_metric, &result);
            result
        });
        Ok(ReviewTask {
            worker,
            source,
            metric,
        })
    }
}

async fn wait_before_attempt(
    until: Instant,
    token: &CancellationToken,
) -> Result<(), AutoReviewError> {
    tokio::time::sleep_until(until.into())
        .with_cancellation(token.clone())
        .await
        .map_err(|_| AutoReviewError::Cancelled)
}

impl<M: ReviewModel + 'static> ActionClassifier for ReviewerPool<M> {
    type Error = AutoReviewError;
    fn classify(
        &self,
        request: &ActionReviewRequest,
        cancellation: &CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        self.submit(request.clone(), cancellation)?.wait()
    }
    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        self.submit(request.clone(), cancellation)?
            .wait_async()
            .await
    }
}

/// Cancellation always reaches the provider. An abandoned async waiter leaves
/// cleanup to the pool, which retains capacity through provider completion.
pub struct ReviewTask {
    worker: JoinHandle<Result<ClassifierAssessment, AutoReviewError>>,
    source: CancellationSource,
    metric: Arc<Mutex<Option<diagnostics::MetricTimer>>>,
}

impl ReviewTask {
    pub fn wait(self) -> Result<ClassifierAssessment, AutoReviewError> {
        async_utils::block_on(self.wait_async())
    }

    pub async fn wait_async(mut self) -> Result<ClassifierAssessment, AutoReviewError> {
        let result = (&mut self.worker)
            .await
            .unwrap_or_else(|error| Err(AutoReviewError::Model(error.to_string())));
        finish_shared_metric(&self.metric, &result);
        result
    }
}

impl Drop for ReviewTask {
    fn drop(&mut self) {
        let timer = self
            .metric
            .lock()
            .expect("review metrics lock poisoned")
            .take();
        self.source.cancel_with(CancellationReason::Shutdown);
        if let Some(timer) = timer {
            timer.finish(diagnostics::MetricOutcome::Cancelled, Some("dropped"));
        }
    }
}

#[cfg(test)]
#[path = "pool_tests.rs"]
mod tests;

// Review decisions and transport/validation failures are separate metric dimensions.
fn finish_metric(
    timer: diagnostics::MetricTimer,
    result: &Result<ClassifierAssessment, AutoReviewError>,
) {
    let (status, error) = match result {
        Ok(assessment) => match assessment.recommendation() {
            protocol::ClassifierRecommendation::Approve { .. } => {
                (diagnostics::MetricOutcome::Succeeded, None)
            }
            protocol::ClassifierRecommendation::Deny { .. } => {
                (diagnostics::MetricOutcome::Denied, None)
            }
            protocol::ClassifierRecommendation::AskUser { .. } => {
                (diagnostics::MetricOutcome::AskUser, None)
            }
            protocol::ClassifierRecommendation::ReviseAction { .. } => {
                (diagnostics::MetricOutcome::ReviseAction, None)
            }
        },
        Err(AutoReviewError::TimedOut) => (diagnostics::MetricOutcome::Failed, Some("timeout")),
        Err(AutoReviewError::Cancelled) => {
            (diagnostics::MetricOutcome::Cancelled, Some("cancellation"))
        }
        Err(AutoReviewError::Model(_)) => (diagnostics::MetricOutcome::Failed, Some("model")),
        Err(AutoReviewError::Transient(_)) => {
            (diagnostics::MetricOutcome::Failed, Some("transient"))
        }
        Err(AutoReviewError::RateLimited { .. }) => {
            (diagnostics::MetricOutcome::Failed, Some("rate_limited"))
        }
        Err(AutoReviewError::InvalidRequest(_)) => {
            (diagnostics::MetricOutcome::Failed, Some("invalid_request"))
        }
        Err(AutoReviewError::RequestTooLarge { .. }) => (
            diagnostics::MetricOutcome::Failed,
            Some("request_too_large"),
        ),
        Err(AutoReviewError::InvalidResponse(_)) => {
            (diagnostics::MetricOutcome::Failed, Some("invalid_response"))
        }
        Err(AutoReviewError::ResponseTooLarge { .. }) => (
            diagnostics::MetricOutcome::Failed,
            Some("response_too_large"),
        ),
    };
    timer.finish(status, error);
}

fn finish_shared_metric(
    metric: &Mutex<Option<diagnostics::MetricTimer>>,
    result: &Result<ClassifierAssessment, AutoReviewError>,
) {
    if let Some(timer) = metric.lock().expect("review metrics lock poisoned").take() {
        finish_metric(timer, result);
    }
}
