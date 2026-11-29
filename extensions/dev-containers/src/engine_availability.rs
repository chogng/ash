use super::AVAILABILITY_FALLBACK_INTERVAL;
use super::check_cancelled;
use super::docker_context::ContextFiles;
use super::docker_context::DockerContext;
use super::engine_available;
use std::cell::Cell;
use std::io;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const OBSERVATION_WINDOW: Duration = Duration::from_secs(40);
const RENEWAL_GRACE: Duration = Duration::from_secs(2);
pub(super) const CANCELLATION_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Eq, PartialEq)]
pub(super) enum Refresh {
    ContextChanged,
    Idle,
    Availability(bool),
}

pub(super) fn wait_for_refresh(
    context: Option<&DockerContext>,
    files: &ContextFiles,
    available: bool,
    cancelled: &dyn Fn() -> bool,
    probe: impl Fn(&dyn Fn() -> bool) -> bool,
) -> io::Result<Refresh> {
    let probe = || {
        probe_in_context(files, cancelled, &probe)
            .map_or(Refresh::ContextChanged, Refresh::Availability)
    };
    if let Some(Ok(observed)) =
        super::docker_watch::wait(context, files, available, cancelled, probe)
    {
        return Ok(observed);
    }
    // Reconcile config separately from the slower daemon fallback if there is no file watch.
    let deadline = Instant::now() + AVAILABILITY_FALLBACK_INTERVAL;
    let mut next_file_check = Instant::now();
    while let Some(remaining) = deadline.checked_duration_since(Instant::now()) {
        check_cancelled(cancelled)?;
        if Instant::now() >= next_file_check {
            if files.changed() {
                return Ok(Refresh::ContextChanged);
            }
            next_file_check = Instant::now() + Duration::from_secs(1);
        }
        thread::sleep(remaining.min(CANCELLATION_INTERVAL));
    }
    let observed = probe();
    check_cancelled(cancelled)?;
    Ok(observed)
}

fn probe_in_context(
    files: &ContextFiles,
    cancelled: &dyn Fn() -> bool,
    probe: impl Fn(&dyn Fn() -> bool) -> bool,
) -> Option<bool> {
    // A slow daemon must not hold up a context switch or publish after it.
    let next_check = Cell::new(Instant::now());
    let context_changed = Cell::new(false);
    let interrupt_probe = || {
        if !context_changed.get() && Instant::now() >= next_check.get() {
            context_changed.set(files.changed());
            next_check.set(Instant::now() + CANCELLATION_INTERVAL);
        }
        cancelled() || context_changed.get()
    };
    let observed = probe(&interrupt_probe);
    (!context_changed.get() && !files.changed()).then_some(observed)
}

/// One activation has one Docker CLI context. Every window on this host shares its
/// effective endpoint; the watch re-resolves the endpoint when the context changes.
#[derive(Default)]
pub(super) struct EngineAvailability {
    current: Mutex<Option<WatchedEngine>>,
}

impl EngineAvailability {
    pub(super) fn observe(
        &self,
        previous: Option<bool>,
        cancelled: &dyn Fn() -> bool,
    ) -> io::Result<bool> {
        check_cancelled(cancelled)?;
        self.acquire(cancelled)?.wait(previous)
    }

    fn acquire<'a>(&self, cancelled: &'a dyn Fn() -> bool) -> io::Result<Observation<'a>> {
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(observation) = current
            .as_ref()
            .and_then(|entry| entry.monitor.subscribe(cancelled))
        {
            return Ok(observation);
        }
        // A retiring worker drops its native watch before a replacement is registered.
        drop(current.take());
        let monitor = Arc::new(EngineMonitor::default());
        let observation = monitor
            .subscribe(cancelled)
            .expect("new engine monitor is open");
        let worker_monitor = Arc::clone(&monitor);
        let worker = thread::Builder::new()
            .name("ash-docker-availability".into())
            .spawn(move || {
                worker_monitor.run();
            })?;
        *current = Some(WatchedEngine {
            monitor,
            worker: Some(worker),
        });
        Ok(observation)
    }

    pub(super) fn stop(&self) {
        let mut current = self
            .current
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        drop(current.take());
    }
}

struct WatchedEngine {
    monitor: Arc<EngineMonitor>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for WatchedEngine {
    fn drop(&mut self) {
        self.monitor.close();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[derive(Default)]
struct EngineMonitor {
    state: Mutex<MonitorState>,
    changed: Condvar,
}

#[derive(Default)]
struct MonitorState {
    available: Option<bool>,
    subscribers: usize,
    idle_until: Option<Instant>,
    closed: bool,
}

impl EngineMonitor {
    fn subscribe<'a>(self: &Arc<Self>, cancelled: &'a dyn Fn() -> bool) -> Option<Observation<'a>> {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.closed {
            return None;
        }
        state.subscribers += 1;
        state.idle_until = None;
        Some(Observation {
            monitor: Arc::clone(self),
            cancelled,
        })
    }

    fn close(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.available = None;
        state.closed = true;
        self.changed.notify_all();
    }

    fn should_stop(&self) -> bool {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state
            .idle_until
            .is_some_and(|deadline| Instant::now() >= deadline)
        {
            state.closed = true;
        }
        state.closed
    }

    fn publish(&self, available: bool) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !state.closed && state.available != Some(available) {
            state.available = Some(available);
            self.changed.notify_all();
        }
    }

    fn run(&self) {
        let cancelled = || self.should_stop();
        let mut context: Option<DockerContext> = None;
        let mut files = ContextFiles::new();
        let mut available = None;
        'context: while !cancelled() {
            files.rebaseline();
            let next = DockerContext::resolve(&cancelled);
            if files.changed() {
                continue;
            }
            let same_endpoint = match (&context, &next) {
                (Some(current), Some(next)) => current.same_endpoint(next),
                (None, None) => true,
                (Some(_), None) | (None, Some(_)) => false,
            };
            if !same_endpoint && available.take().is_some() {
                // The old socket watch has closed. Its snapshot is invalid while we probe
                // the new endpoint, even if the new Docker command takes a while.
                self.publish(false);
            }
            files.track(next.as_ref());
            context = next;
            let mut current = if let Some(available) = available {
                available
            } else {
                let Some(observed) = probe_in_context(&files, &cancelled, engine_available) else {
                    continue;
                };
                self.publish(observed);
                available = Some(observed);
                observed
            };
            loop {
                match wait_for_refresh(
                    context.as_ref(),
                    &files,
                    current,
                    &cancelled,
                    engine_available,
                ) {
                    Ok(Refresh::ContextChanged | Refresh::Idle) => break,
                    Ok(Refresh::Availability(observed)) => {
                        self.publish(observed);
                        available = Some(observed);
                        current = observed;
                        // Recover if the CLI or context metadata was missing when we started.
                        if context.is_none() {
                            break;
                        }
                    }
                    Err(_) => break 'context,
                }
            }
        }
        self.close();
    }
}

#[cfg(test)]
#[path = "engine_availability_tests.rs"]
mod tests;

struct Observation<'a> {
    monitor: Arc<EngineMonitor>,
    cancelled: &'a dyn Fn() -> bool,
}

impl Observation<'_> {
    fn wait(&self, previous: Option<bool>) -> io::Result<bool> {
        let deadline = Instant::now() + OBSERVATION_WINDOW;
        let mut state = self
            .monitor
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        loop {
            check_cancelled(self.cancelled)?;
            if state.closed {
                return Err(io::Error::other("Docker availability monitor closed"));
            }
            if let Some(available) = state.available
                && (Some(available) != previous || Instant::now() >= deadline)
            {
                return Ok(available);
            }
            state = self
                .monitor
                .changed
                .wait_timeout(state, CANCELLATION_INTERVAL)
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .0;
        }
    }
}

impl Drop for Observation<'_> {
    fn drop(&mut self) {
        let mut state = self
            .monitor
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.subscribers -= 1;
        if state.subscribers == 0 {
            // Only normal replies get a brief handoff for the next bounded wait. Closing
            // the last connection cancels its outstanding wait and retires the watch.
            let grace = if (self.cancelled)() {
                Duration::ZERO
            } else {
                RENEWAL_GRACE
            };
            state.idle_until = Some(Instant::now() + grace);
        }
    }
}
