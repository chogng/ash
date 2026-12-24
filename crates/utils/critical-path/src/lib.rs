//! Exclusive attribution from one monotonic start to successive observation cutoffs.
//! A fork copies the accumulated prefix. Only the branch releasing a join replaces
//! its parent, so space depends on live concurrency, not the number of requests.

mod review_execution;

use review_execution::Review;
pub use review_execution::ReviewExecution;
pub use review_execution::ReviewExecutionAttempt;
pub use review_execution::ReviewTiming;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::time::Duration;
use std::time::Instant;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Work {
    Sampling,
    SamplingRetry,
    Compaction,
    AutoReview,
    UserWait,
    ToolSelection,
    Tools,
}

/// Durations are disjoint. Counts follow the selected path, including failed attempts.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PathDurations {
    pub sampling: Duration,
    pub compaction: Duration,
    pub auto_review: Duration,
    /// Subset of auto_review outside model executions. Missing for incomplete observations.
    pub auto_review_overhead: Option<Duration>,
    pub user_wait: Duration,
    pub tool_selection: Duration,
    pub tools: Duration,
    pub overhead: Duration,
    pub sampling_requests: u64,
    pub sampling_retries: u64,
}

impl Default for PathDurations {
    fn default() -> Self {
        Self {
            sampling: Duration::ZERO,
            compaction: Duration::ZERO,
            auto_review: Duration::ZERO,
            auto_review_overhead: Some(Duration::ZERO),
            user_wait: Duration::ZERO,
            tool_selection: Duration::ZERO,
            tools: Duration::ZERO,
            overhead: Duration::ZERO,
            sampling_requests: 0,
            sampling_retries: 0,
        }
    }
}

impl PathDurations {
    pub fn inference(&self) -> Duration {
        self.sampling + self.compaction
    }

    pub fn elapsed(&self) -> Duration {
        self.inference()
            + self.auto_review
            + self.user_wait
            + self.tool_selection
            + self.tools
            + self.overhead
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub cutoff: Instant,
    pub durations: PathDurations,
}

#[derive(Clone, Default)]
struct Active {
    sampling: usize,
    compaction: usize,
    reviews: usize,
    observers: Vec<Review>,
    waits: usize,
    tool_selection: usize,
    tools: usize,
}

impl Active {
    fn count(&mut self, work: Work) -> &mut usize {
        match work {
            Work::Sampling | Work::SamplingRetry => &mut self.sampling,
            Work::Compaction => &mut self.compaction,
            Work::AutoReview => &mut self.reviews,
            Work::UserWait => &mut self.waits,
            Work::ToolSelection => &mut self.tool_selection,
            Work::Tools => &mut self.tools,
        }
    }

    // A live tool may request review or pause for input. Count each instant
    // once even if child scopes on the same branch end out of order.
    fn attribute(&self, totals: &mut PathDurations, duration: Duration) {
        let component = if self.waits > 0 {
            &mut totals.user_wait
        } else if self.reviews > 0 {
            if self.reviews != self.observers.len() {
                totals.auto_review_overhead = None;
            } else if !self.observers.iter().any(Review::running)
                && let Some(overhead) = &mut totals.auto_review_overhead
            {
                *overhead += duration;
            }
            &mut totals.auto_review
        } else if self.compaction > 0 {
            &mut totals.compaction
        } else if self.sampling > 0 {
            &mut totals.sampling
        } else if self.tool_selection > 0 {
            &mut totals.tool_selection
        } else if self.tools > 0 {
            &mut totals.tools
        } else {
            &mut totals.overhead
        };
        *component += duration;
    }
}

struct Branch {
    prefix: Snapshot,
    active: Active,
    sealed: bool,
}

impl Branch {
    fn at(&self, cutoff: Instant) -> Snapshot {
        let mut durations = self.prefix.durations;
        self.active
            .attribute(&mut durations, cutoff.duration_since(self.prefix.cutoff));
        Snapshot { cutoff, durations }
    }

    fn snapshot(&self) -> Snapshot {
        let mut snapshot = self.at(Instant::now());
        if self.active.observers.iter().any(Review::incomplete) {
            snapshot.durations.auto_review_overhead = None;
        }
        snapshot
    }

    fn begin(&mut self, work: Work, now: Instant) {
        self.prefix = self.at(now);
        *self.active.count(work) += 1;
        if matches!(work, Work::Sampling | Work::SamplingRetry) {
            self.prefix.durations.sampling_requests += 1;
            if work == Work::SamplingRetry {
                self.prefix.durations.sampling_retries += 1;
            }
        }
    }

    fn end(&mut self, work: Work, now: Instant) {
        self.prefix = self.at(now);
        *self.active.count(work) -= 1;
    }

    fn join(&mut self, dependency: Snapshot) {
        if !self.sealed && dependency.cutoff > self.prefix.cutoff {
            self.prefix = dependency;
        }
    }
}

/// Clones observe the same branch. Separate tool branches only affect it at a join.
#[derive(Clone)]
pub struct CriticalPath(Arc<Mutex<Branch>>);

impl CriticalPath {
    pub fn new(start: Instant) -> Self {
        Self::from_prefix(
            Snapshot {
                cutoff: start,
                durations: PathDurations::default(),
            },
            Active::default(),
        )
    }

    fn from_prefix(prefix: Snapshot, active: Active) -> Self {
        Self(Arc::new(Mutex::new(Branch {
            prefix,
            active,
            sealed: false,
        })))
    }

    fn lock(&self) -> MutexGuard<'_, Branch> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn measure(&self, work: Work) -> WorkGuard {
        let mut branch = self.lock();
        if !branch.sealed {
            branch.begin(work, Instant::now());
        }
        WorkGuard {
            path: self.clone(),
            work,
        }
    }

    /// Clones share an invocation, while forks have distinct lifetimes.
    pub fn same_branch(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// Accept a completed dependency only if it advances this branch.
    pub fn join_snapshot(&self, dependency: Snapshot) {
        self.lock().join(dependency);
    }

    /// Samples the active interval without advancing the join frontier.
    pub fn snapshot(&self) -> Option<Snapshot> {
        let branch = self.lock();
        (!branch.sealed).then(|| branch.snapshot())
    }

    /// Seal once, even if work is still unwinding. A pending interaction
    /// identifies the blocking branch when cancellation bypasses the normal join.
    pub fn finish(&self, pending: Option<&WorkGuard>) -> Option<Snapshot> {
        // Never hold two branch locks together. The worker may have stopped
        // while the turn still owns the durable wait.
        let dependency = pending
            .filter(|wait| !Arc::ptr_eq(&self.0, &wait.path.0))
            .map(|wait| {
                let branch = wait.path.lock();
                branch.snapshot()
            });
        let mut branch = self.lock();
        if branch.sealed {
            return None;
        }
        if let Some(dependency) = dependency {
            branch.join(dependency);
        }
        branch.prefix = branch.snapshot();
        branch.sealed = true;
        Some(branch.prefix)
    }

    /// Runtime work between nested calls belongs to the owning tool.
    pub fn fork_tool(&self) -> Self {
        let branch = self.lock();
        Self::from_prefix(
            branch.snapshot(),
            Active {
                tools: 1,
                ..Active::default()
            },
        )
    }

    /// Captures the return of a nested operation, including its last active interval.
    pub fn complete_child(&self, child: &Self) {
        if let Some(snapshot) = child.finish(None) {
            self.join_snapshot(snapshot);
        }
    }

    /// A yielded cell can continue in the background. Only its last completed
    /// dependency can release this wait. Polling a running cell is not a join.
    pub fn join_tool(&self, cell: &Self) {
        let dependency = cell.lock().prefix;
        self.lock().join(dependency);
    }
}

#[must_use = "the interval ends when the guard is dropped"]
pub struct WorkGuard {
    path: CriticalPath,
    work: Work,
}

impl Drop for WorkGuard {
    fn drop(&mut self) {
        let mut branch = self.path.lock();
        if !branch.sealed {
            branch.end(self.work, Instant::now());
        }
    }
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
