//! Each reader enters policy and execution independently. Collect results in
//! model order, then publish at most one durable interaction for the turn.
use super::CoreError;
use super::ThreadId;
use super::ThreadSnapshot;
use super::ToolAdmission;
use super::ToolCallId;
use super::ToolScheduler;
use super::ToolSchedulingProgress;
use super::ToolTiming;
use super::TurnId;
use super::pending_call;
use super::resolved_approval;
use crate::tool_failure_streak::TOOL_REPETITION_FAILURE_THRESHOLD;
use crate::tool_failure_streak::next_tool_failure_count;
use ash_async_utils::CancellationToken;
use ash_async_utils::FutureCancellationExt;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallCaller;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use tokio::runtime::Builder;
use tokio::runtime::Runtime;
use tokio::sync::oneshot;
use tokio::task::JoinError;

enum Ready {
    Running,
    Interaction,
}

pub(in crate::turn) struct BatchSlot {
    pub(in crate::turn) calls: Arc<BTreeSet<ToolCallId>>,
    ready: Mutex<Option<oneshot::Sender<Ready>>>,
    commit: tokio::sync::Mutex<Option<oneshot::Receiver<()>>>,
}

impl BatchSlot {
    fn signal(&self, ready: Ready) {
        if let Some(sender) = self.ready.lock().unwrap().take() {
            let _ = sender.send(ready);
        }
    }

    pub(in crate::turn) fn dispatched(&self) {
        self.signal(Ready::Running);
    }

    /// A second approval stays unstarted until the pending interaction resolves.
    pub(in crate::turn) fn request_interaction(&self) {
        self.signal(Ready::Interaction);
    }

    pub(in crate::turn) async fn wait(&self) -> Result<(), CoreError> {
        // A denial or a failed hook can produce a result without a dispatch.
        self.ready.lock().unwrap().take();
        let mut commit = self.commit.lock().await;
        if let Some(receiver) = commit.take() {
            receiver
                .await
                .map_err(|_| CoreError::Execution("tool batch stopped".into()))?;
        }
        Ok(())
    }
}

impl ToolScheduler {
    pub(super) fn parallel_prefix(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
    ) -> Result<Vec<ToolCallId>, CoreError> {
        let pending = snapshot.pending_tool_calls(turn_id).collect::<Vec<_>>();
        let mut ids = Vec::new();
        let mut previous: Option<ToolCall> = None;
        let mut failures = 0;
        for item in pending.into_iter().rev() {
            let Some(next) = pending_call(item)? else {
                break;
            };
            if !matches!(
                next.binding.as_ref().map(|binding| &binding.caller),
                Some(ToolCallCaller::Direct)
            ) || snapshot.started_tool_calls.contains(&next.call.id)
                || resolved_approval(&snapshot.resolved_interactions, turn_id, &next.item_id)
                    .is_some()
                || self.code_mode.as_ref().is_some_and(|broker| {
                    broker.owns_control_binding(&next.call, next.binding.as_ref())
                })
                || !self.tools.supports_parallel(&next.call)
            {
                break;
            }
            // Don't launch a call beyond a possible repetition stop. Only
            // adjacent identical calls can extend an existing failure streak.
            failures = match &previous {
                None => next_tool_failure_count(&snapshot.items, turn_id, &next.call.id, true)?,
                Some(last)
                    if last.name == next.call.name && last.arguments == next.call.arguments =>
                {
                    failures + 1
                }
                Some(_) => 1,
            };
            ids.push(next.call.id.clone());
            previous = Some(next.call);
            if failures >= TOOL_REPETITION_FAILURE_THRESHOLD {
                break;
            }
        }
        Ok(ids)
    }

    pub(super) fn run_batch(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        calls: Vec<ToolCallId>,
        mode: ToolAdmission,
        cancellation: &CancellationToken,
    ) -> Result<ToolTask, CoreError> {
        let scheduler = self.clone();
        let thread_id = thread_id.clone();
        let turn_id = turn_id.clone();
        let cancellation = cancellation.clone();
        let work = async move {
            scheduler
                .dispatch(thread_id, turn_id, calls, mode, cancellation)
                .await
        };
        spawn_tool_task(work)
    }

    async fn dispatch(
        &self,
        thread_id: ThreadId,
        turn_id: TurnId,
        calls: Vec<ToolCallId>,
        mode: ToolAdmission,
        cancellation: CancellationToken,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        if let [id] = calls.as_slice() {
            return self
                .clone()
                .dispatch_one(
                    thread_id,
                    turn_id,
                    id.clone(),
                    mode,
                    cancellation,
                    self.timing.start(),
                )
                .await;
        }
        let ids = Arc::new(calls.iter().cloned().collect::<BTreeSet<_>>());
        let mut workers = Vec::with_capacity(calls.len());
        for id in calls {
            if cancellation.is_cancelled() {
                break;
            }
            let (ready, status) = oneshot::channel();
            let (release, commit) = oneshot::channel();
            let mut scheduler = self.clone();
            scheduler.slot = Some(Arc::new(BatchSlot {
                calls: ids.clone(),
                ready: Mutex::new(Some(ready)),
                commit: tokio::sync::Mutex::new(Some(commit)),
            }));
            let worker = tokio::spawn(scheduler.dispatch_one(
                thread_id.clone(),
                turn_id.clone(),
                id,
                mode,
                cancellation.clone(),
                self.timing.start(),
            ));
            workers.push((status, release, worker));
        }

        // Wait only after every task has been launched. An interaction
        // suspends the turn, so it cannot race a sibling's start marker.
        let mut results = Vec::new();
        let mut interactions = Vec::new();
        for (status, release, worker) in workers {
            if matches!(status.await, Ok(Ready::Interaction)) {
                interactions.push((release, worker));
            } else {
                results.push((release, worker));
            }
        }
        let mut progress = Ok(ToolSchedulingProgress::Complete);
        let normal = results.len();
        for (index, (release, worker)) in results.into_iter().chain(interactions).enumerate() {
            if index < normal || matches!(progress, Ok(ToolSchedulingProgress::Complete)) {
                let _ = release.send(());
            } else {
                drop(release);
            }
            let outcome = worker.await.unwrap_or_else(|error| Err(task_error(error)));
            if matches!(progress, Ok(ToolSchedulingProgress::Complete)) {
                progress = outcome;
            }
        }
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        progress
    }

    pub(super) async fn dispatch_one(
        self,
        thread_id: ThreadId,
        turn_id: TurnId,
        id: ToolCallId,
        mode: ToolAdmission,
        cancellation: CancellationToken,
        timing: ToolTiming,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        let gate = self.gate.clone();
        let call = match &timing {
            ToolTiming::Direct(_, call) => Some(call.clone()),
            ToolTiming::Disabled => None,
            #[cfg(feature = "code-mode")]
            ToolTiming::Nested(_) => None,
        };
        let _permit = gate
            .admit(mode, call)
            .with_cancellation(cancellation.clone())
            .await
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        // The handler owns cancellation once it can have side effects.
        // Drain it before the permit publishes completion to the next writer.
        self.run_pending_matching(
            &thread_id,
            &turn_id,
            Some(&id),
            &cancellation,
            Some(&timing),
        )
        .await
    }
}

type ToolTask = tokio::task::JoinHandle<Result<ToolSchedulingProgress, CoreError>>;

// Code Mode also submits work from outside Tokio. Use the same worker pool for both callers.
pub(super) fn spawn_tool_task(
    work: impl Future<Output = Result<ToolSchedulingProgress, CoreError>> + Send + 'static,
) -> Result<ToolTask, CoreError> {
    static SHARED: OnceLock<Result<Runtime, String>> = OnceLock::new();
    let runtime = SHARED
        .get_or_init(|| {
            Builder::new_multi_thread()
                .thread_name("ash-tool")
                .enable_all()
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|error| CoreError::Execution(error.clone()))?;
    Ok(runtime.spawn(work))
}

pub(super) fn task_error(error: JoinError) -> CoreError {
    CoreError::Execution(format!("tool dispatch task failed: {error}"))
}
