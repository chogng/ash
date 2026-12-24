//! Account for the union of live child executions on the branch's own clock.
//! The worker receives an identity, never the authority to end the review.

use super::CriticalPath;
use super::Work;
use std::sync::Arc;
use std::time::Instant;

#[derive(Clone)]
pub(super) struct Review {
    id: Arc<()>,
    observed: bool,
    running: usize,
}

impl Review {
    pub(super) fn running(&self) -> bool {
        self.running != 0
    }

    pub(super) fn incomplete(&self) -> bool {
        !self.observed || self.running()
    }
}

#[derive(Clone)]
pub struct ReviewExecution {
    path: CriticalPath,
    id: Arc<()>,
}

#[must_use = "keep this guard through the policy decision"]
pub struct ReviewTiming(ReviewExecution);

#[must_use = "keep this guard through one model invocation"]
pub struct ReviewExecutionAttempt(ReviewExecution);

impl CriticalPath {
    pub fn start_review(&self) -> ReviewTiming {
        let id = Arc::new(());
        let mut branch = self.lock();
        if !branch.sealed {
            branch.begin(Work::AutoReview, Instant::now());
            branch.active.observers.push(Review {
                id: id.clone(),
                observed: false,
                running: 0,
            });
        }
        ReviewTiming(ReviewExecution {
            path: self.clone(),
            id,
        })
    }
}

impl ReviewTiming {
    pub fn execution(&self) -> ReviewExecution {
        self.0.clone()
    }
}

impl ReviewExecution {
    fn update(&self, change: impl FnOnce(&mut Review)) {
        let mut branch = self.path.lock();
        if !branch.sealed
            && let Some(index) = branch
                .active
                .observers
                .iter()
                .position(|review| Arc::ptr_eq(&review.id, &self.id))
        {
            branch.prefix = branch.at(Instant::now());
            change(&mut branch.active.observers[index]);
        }
    }

    /// Declare coverage even for cached decisions with no child execution.
    pub fn observe(&self) {
        self.update(|review| review.observed = true);
    }

    pub fn start_attempt(&self) -> ReviewExecutionAttempt {
        self.update(|review| {
            review.observed = true;
            review.running += 1;
        });
        ReviewExecutionAttempt(self.clone())
    }
}

impl Drop for ReviewExecutionAttempt {
    fn drop(&mut self) {
        self.0.update(|review| review.running -= 1);
    }
}

impl Drop for ReviewTiming {
    fn drop(&mut self) {
        let mut branch = self.0.path.lock();
        if branch.sealed {
            return;
        }
        branch.end(Work::AutoReview, Instant::now());
        let index = branch
            .active
            .observers
            .iter()
            .position(|review| Arc::ptr_eq(&review.id, &self.0.id))
            .expect("active review");
        if branch.active.observers.swap_remove(index).incomplete() {
            branch.prefix.durations.auto_review_overhead = None;
        }
    }
}
