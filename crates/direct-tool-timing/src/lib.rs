//! Direct calls fork from one turn. A batch releases its latest completion
//! when the last worker or durable interaction releases its invocation.

mod runtime;

pub use runtime::AdmittedToolTiming;
pub use runtime::ToolAdmission;
pub use runtime::ToolGateTiming;

use ash_utils_critical_path::CriticalPath;
use ash_utils_critical_path::Snapshot;
use ash_utils_critical_path::WorkGuard;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::Weak;

pub struct DirectToolTimings {
    parent: CriticalPath,
    batch: Mutex<ToolBatchTiming>,
}

#[derive(Default)]
struct ToolBatchTiming {
    active: Vec<Invocation>,
    latest: Option<Snapshot>,
}

struct Invocation {
    path: CriticalPath,
    owner: Weak<ToolTimingGuard>,
}

#[must_use = "dropping the last owner completes the direct call"]
pub struct ToolTimingGuard {
    timings: Arc<DirectToolTimings>,
    path: CriticalPath,
}

impl DirectToolTimings {
    pub fn new(parent: CriticalPath) -> Self {
        Self {
            parent,
            batch: Mutex::default(),
        }
    }

    fn batch(&self) -> MutexGuard<'_, ToolBatchTiming> {
        self.batch
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn start_direct_call(self: &Arc<Self>) -> Arc<ToolTimingGuard> {
        let mut batch = self.batch();
        let path = self.parent.fork_tool();
        let owner = Arc::new(ToolTimingGuard {
            timings: self.clone(),
            path: path.clone(),
        });
        batch.active.push(Invocation {
            path,
            owner: Arc::downgrade(&owner),
        });
        owner
    }

    /// A durable wait may outlive the scheduler. Match the exact branch, even
    /// when a provider reuses a call ID or a nested call has its own wait.
    pub fn owner(&self, path: &CriticalPath) -> Option<Arc<ToolTimingGuard>> {
        self.batch()
            .active
            .iter()
            .find(|entry| entry.path.same_branch(path))?
            .owner
            .upgrade()
    }

    /// Cancellation can bypass worker cleanup. A pending wait identifies
    /// the dependency even when several branches are still live.
    pub fn finish(&self, pending: Option<&WorkGuard>) -> Option<Snapshot> {
        let batch = self.batch();
        if pending.is_none()
            && let [call] = batch.active.as_slice()
            && let Some(snapshot) = call.path.snapshot()
        {
            self.parent.join_snapshot(snapshot);
        }
        self.parent.finish(pending)
    }
}

impl ToolTimingGuard {
    pub fn path(&self) -> &CriticalPath {
        &self.path
    }

    /// A faster reader may wait for an earlier result to commit in model order.
    pub fn join_completed_since(&self, ready: std::time::Instant) {
        if let Some(dependency) = self
            .timings
            .batch()
            .latest
            .filter(|done| done.cutoff > ready)
        {
            self.path.join_snapshot(dependency);
        }
    }

    pub fn snapshot(&self) -> Option<Snapshot> {
        let _batch = self.timings.batch();
        self.timings.parent.snapshot()?;
        self.path.snapshot()
    }
}

impl Drop for ToolTimingGuard {
    fn drop(&mut self) {
        let mut batch = self.timings.batch();
        batch
            .active
            .retain(|entry| !entry.path.same_branch(&self.path));
        if let Some(done) = self.path.finish(None)
            && batch
                .latest
                .is_none_or(|latest| done.cutoff > latest.cutoff)
        {
            batch.latest = Some(done);
        }
        if batch.active.is_empty()
            && let Some(done) = batch.latest.take()
        {
            self.timings.parent.join_snapshot(done);
        }
    }
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
