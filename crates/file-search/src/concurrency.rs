//! Automatic searches borrow extra traversal workers only while walking.
//! A busy picker always makes progress on its own coordinator thread.

use std::sync::LazyLock;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

static AVAILABLE: LazyLock<AtomicUsize> = LazyLock::new(|| {
    let cpus = std::thread::available_parallelism().map_or(1, usize::from);
    AtomicUsize::new(cpus.saturating_sub(2))
});

pub(super) struct WalkWorkers(usize);

// Leave room for other roots in a burst of picker opens.
fn team_size(free: usize) -> usize {
    match free {
        0 | 1 => 0,
        2..=7 => 2,
        _ => 4,
    }
}

impl WalkWorkers {
    pub(super) fn acquire() -> Self {
        // WalkParallel starts a separate team. A lone worker would just
        // move the serial walk to another thread.
        let previous = AVAILABLE.update(Ordering::Relaxed, Ordering::Relaxed, |free| {
            free - team_size(free)
        });
        Self(team_size(previous))
    }

    pub(super) fn count(&self) -> usize {
        self.0.max(1)
    }
}

impl Drop for WalkWorkers {
    fn drop(&mut self) {
        AVAILABLE.fetch_add(self.0, Ordering::Relaxed);
    }
}
