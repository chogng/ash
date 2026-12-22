//! Per-backend ownership of Linux network supervisors whose workloads are gone.
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;

type Cleanup = Box<dyn FnOnce() -> String + Send>;
type Worker = (mpsc::SyncSender<Cleanup>, thread::JoinHandle<()>);

// Cover overlapping short commands without queuing stopped supervisors.
const MAX_WORKERS: usize = 4;

#[derive(Debug, Default)]
pub(super) struct Reaper {
    workers: Mutex<Vec<Worker>>,
}

impl mxc_sdk::v1::NetworkReaper for Reaper {
    fn reap(&self, mut finish: Cleanup) {
        if let Ok(mut workers) = self.workers.try_lock() {
            for (sender, _) in workers.iter() {
                finish = match sender.try_send(finish) {
                    Ok(()) => return,
                    Err(mpsc::TrySendError::Full(job) | mpsc::TrySendError::Disconnected(job)) => {
                        job
                    }
                };
            }
            if workers.len() < MAX_WORKERS {
                let (sender, receiver) = mpsc::sync_channel(0);
                let worker = thread::Builder::new()
                    .name("ash-mxc-reap".into())
                    .spawn(move || {
                        for job in receiver {
                            run(job);
                        }
                    });
                if let Ok(worker) = worker {
                    // The new worker has no previous job to wait for.
                    let sent = sender.send(finish);
                    workers.push((sender, worker));
                    match sent {
                        Ok(()) => return,
                        Err(error) => finish = error.0,
                    }
                }
            }
        }
        run(finish);
    }
}

fn run(finish: Cleanup) {
    let warning = finish();
    if !warning.is_empty() {
        log::warn!(target: "sandbox", "MXC network cleanup: {}", warning.trim_end());
    }
}

impl Drop for Reaper {
    fn drop(&mut self) {
        let workers = self
            .workers
            .get_mut()
            .unwrap_or_else(|err| err.into_inner());
        for (sender, worker) in workers.drain(..) {
            drop(sender);
            if worker.join().is_err() {
                log::error!(target: "sandbox", "MXC network cleanup worker panicked");
            }
        }
    }
}

#[cfg(test)]
#[path = "network_reaper_tests.rs"]
mod tests;
