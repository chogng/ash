//! One execution gate per turn. A successor must see the releasing
//! invocation's dependency before it can enter its own handler.
use super::ToolTimingGuard;
use ash_utils_critical_path::Snapshot;
use async_lock::RwLock;
use async_lock::RwLockReadGuard;
use async_lock::RwLockWriteGuard;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Instant;

#[derive(Clone, Copy)]
pub enum ToolAdmission {
    Parallel,
    Exclusive,
}

#[derive(Default)]
pub struct ToolGateTiming {
    execution: RwLock<()>,
    history: Mutex<History>,
}

#[derive(Default)]
struct History {
    exclusive: Option<Snapshot>,
    latest: Option<Snapshot>,
}

enum Permit<'a> {
    Reader { _lock: RwLockReadGuard<'a, ()> },
    Writer { _lock: RwLockWriteGuard<'a, ()> },
}

#[must_use = "keep the permit through dispatch and policy evaluation"]
pub struct AdmittedToolTiming<'a> {
    // Fields drop in declaration order, after publishing the handoff.
    call: Option<Arc<ToolTimingGuard>>,
    permit: Permit<'a>,
    gate: &'a ToolGateTiming,
}

impl ToolGateTiming {
    pub async fn admit(
        &self,
        mode: ToolAdmission,
        call: Option<Arc<ToolTimingGuard>>,
    ) -> AdmittedToolTiming<'_> {
        let queued = Instant::now();
        let permit = match mode {
            ToolAdmission::Parallel => Permit::Reader {
                _lock: self.execution.read().await,
            },
            ToolAdmission::Exclusive => Permit::Writer {
                _lock: self.execution.write().await,
            },
        };
        if let Some(call) = &call {
            let history = self
                .history
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let dependency = match mode {
                ToolAdmission::Parallel => history.exclusive,
                ToolAdmission::Exclusive => history.latest,
            };
            if let Some(dependency) = dependency.filter(|end| end.cutoff > queued) {
                call.path().join_snapshot(dependency);
            }
        }
        AdmittedToolTiming {
            call,
            permit,
            gate: self,
        }
    }
}

impl Drop for AdmittedToolTiming<'_> {
    fn drop(&mut self) {
        let Some(call) = &self.call else { return };
        let mut history = self
            .gate
            .history
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let completed = call.snapshot();
        history.latest = completed;
        if matches!(self.permit, Permit::Writer { .. }) {
            history.exclusive = completed;
        }
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
