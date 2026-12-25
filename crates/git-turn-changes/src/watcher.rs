use crate::{CaptureState, TurnChangeLedger, TurnChangeSet, TurnChangeStore};
use ash_file_watcher::{DebouncedWatchReceiver, FileWatcher, WatchPath};
use ash_protocol::{ThreadId, TurnId};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

const WATCH_DEBOUNCE: Duration = Duration::from_millis(75);

/// Counts active Tool and Hook write lifecycles so filesystem notifications can identify writes
/// that happened outside an attributed execution window.
#[derive(Clone, Default)]
pub struct WriteLifecycleTracker {
    active: Arc<RwLock<BTreeMap<(ThreadId, TurnId), usize>>>,
    checkpoints: Arc<CheckpointGate>,
}

#[derive(Default)]
struct CheckpointGate {
    threads: std::sync::Mutex<std::collections::BTreeSet<ThreadId>>,
    released: tokio::sync::Notify,
}

/// Keeps new write lifecycles out of one Thread until a file checkpoint commits.
pub struct WriteCheckpointLease {
    gate: Arc<CheckpointGate>,
    thread_id: ThreadId,
}

impl Drop for WriteCheckpointLease {
    fn drop(&mut self) {
        self.gate
            .threads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.thread_id);
        self.gate.released.notify_waiters();
    }
}

impl WriteLifecycleTracker {
    pub async fn begin(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<(), String> {
        loop {
            // Subscribe before checking the gate so a concurrent release cannot be lost.
            let released = self.checkpoints.released.notified();
            if self.try_begin(thread_id, turn_id)? {
                return Ok(());
            }
            released.await;
        }
    }

    fn try_begin(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<bool, String> {
        let gate = self
            .checkpoints
            .threads
            .lock()
            .map_err(|_| "checkpoint gate poisoned".to_string())?;
        if gate.contains(thread_id) {
            return Ok(false);
        }
        let mut active = self
            .active
            .write()
            .map_err(|_| "write lifecycle lock poisoned".to_string())?;
        let count = active
            .entry((thread_id.clone(), turn_id.clone()))
            .or_insert(0);
        *count = count
            .checked_add(1)
            .ok_or_else(|| "write lifecycle count exhausted".to_string())?;
        Ok(true)
    }

    pub fn try_checkpoint(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<WriteCheckpointLease>, String> {
        let mut gate = self
            .checkpoints
            .threads
            .lock()
            .map_err(|_| "checkpoint gate poisoned".to_string())?;
        let active = self
            .active
            .read()
            .map_err(|_| "write lifecycle lock poisoned".to_string())?;
        if gate.contains(thread_id) || active.keys().any(|(thread, _)| thread == thread_id) {
            return Ok(None);
        }
        gate.insert(thread_id.clone());
        Ok(Some(WriteCheckpointLease {
            gate: self.checkpoints.clone(),
            thread_id: thread_id.clone(),
        }))
    }

    pub fn end(&self, thread_id: &ThreadId, turn_id: &TurnId) {
        let mut active = self
            .active
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let key = (thread_id.clone(), turn_id.clone());
        let Some(count) = active.get_mut(&key) else {
            return;
        };
        if *count <= 1 {
            active.remove(&key);
        } else {
            *count -= 1;
        }
    }

    fn count(&self, thread_id: &ThreadId, turn_id: &TurnId) -> usize {
        self.active
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&(thread_id.clone(), turn_id.clone()))
            .copied()
            .unwrap_or(0)
    }
}

/// Watches the managed Git worktree for one Thread and refreshes its open ChangeSets.
pub struct GitTurnChangeWatcher {
    _registration: ash_file_watcher::WatchRegistration,
    _subscriber: ash_file_watcher::FileWatcherSubscriber,
    receiver: DebouncedWatchReceiver,
}

impl GitTurnChangeWatcher {
    /// Registers before returning so no writes are missed while the host schedules the task.
    pub fn subscribe(watcher: &Arc<FileWatcher>, roots: Vec<PathBuf>) -> Result<Self, String> {
        if roots.is_empty() {
            return Err("Git Turn change watcher requires at least one worktree root".into());
        }
        let (subscriber, receiver) = watcher.add_subscriber();
        let paths = roots
            .into_iter()
            .map(|path| WatchPath {
                path,
                recursive: true,
            })
            .collect();
        let registration = subscriber
            .register_paths(paths)
            .map_err(|error| format!("failed to register managed Git worktree watcher: {error}"))?;
        Ok(Self {
            _registration: registration,
            _subscriber: subscriber,
            receiver: DebouncedWatchReceiver::new(receiver, WATCH_DEBOUNCE),
        })
    }

    /// Stops between refreshes, after any admitted ledger update has been published.
    pub async fn run(
        &mut self,
        thread_id: &ThreadId,
        ledger: &TurnChangeLedger,
        store: &dyn TurnChangeStore,
        write_lifecycles: &WriteLifecycleTracker,
        publish: &(dyn Fn(&[TurnChangeSet]) + Send + Sync),
        stop: impl std::future::Future,
    ) {
        let mut stop = std::pin::pin!(stop);
        loop {
            tokio::select! {
                biased;
                _ = &mut stop => break,
                event = self.receiver.recv() => {
                    if event.is_none() {
                        break;
                    }
                    refresh_thread(thread_id, ledger, store, write_lifecycles, publish).await;
                }
            }
        }
    }
}

async fn refresh_thread(
    thread_id: &ThreadId,
    ledger: &TurnChangeLedger,
    store: &dyn TurnChangeStore,
    write_lifecycles: &WriteLifecycleTracker,
    publish: &(dyn Fn(&[TurnChangeSet]) + Send + Sync),
) {
    let records = match store.list_for_thread(thread_id).await {
        Ok(records) => records,
        Err(error) => {
            log::warn!("Git Turn change watcher could not read ledger: {error}");
            return;
        }
    };
    let mut turns = records
        .iter()
        .filter(|record| record.capture_state == CaptureState::Open)
        .map(|record| (record.session_id.clone(), record.turn_id.clone()))
        .collect::<Vec<_>>();
    turns.sort();
    turns.dedup();
    for (session_id, turn_id) in turns {
        let active_count = write_lifecycles.count(thread_id, &turn_id);
        let refreshed = match ledger
            .refresh_turn(session_id.clone(), thread_id.clone(), turn_id.clone())
            .await
        {
            Ok(records) => records,
            Err(error) => {
                log::warn!("Git Turn change watcher refresh failed: {error}");
                continue;
            }
        };
        publish(&refreshed);
        if active_count > 0 {
            continue;
        }
        if has_unexplained_write(&refreshed, store, write_lifecycles).await {
            match ledger
                .record_ambiguous_write(
                    session_id,
                    thread_id.clone(),
                    turn_id,
                    "filesystem write observed outside a known Tool or Hook lifecycle".into(),
                )
                .await
            {
                Ok(records) => publish(&records),
                Err(error) => {
                    log::warn!("Git Turn change watcher attribution failed: {error}")
                }
            }
        }
    }
}

// A tool can start while Git captures the tree. Its lifecycle remains active
// until its scope is durable, so check activity first, then reload only suspect
// records. Compare the original snapshot's paths, never a later scan's files.
pub(crate) async fn has_unexplained_write(
    refreshed: &[TurnChangeSet],
    store: &dyn TurnChangeStore,
    lifecycles: &WriteLifecycleTracker,
) -> bool {
    for record in refreshed {
        let unexplained = |scope: &TurnChangeSet| {
            scope.capture_state == CaptureState::Open
                && !scope.attribution_incomplete
                && record
                    .files
                    .iter()
                    .flat_map(|file| [Some(&file.path), file.previous_path.as_ref()])
                    .flatten()
                    .any(|path| !scope.write_paths.contains(path))
        };
        if !unexplained(record) || lifecycles.count(&record.thread_id, &record.turn_id) > 0 {
            continue;
        }
        match store.load(&record.change_set_id).await {
            Ok(latest) if !unexplained(&latest) => continue,
            Ok(_) => return true,
            Err(error) => {
                log::warn!("Git Turn change watcher could not verify write scope: {error}");
                return true;
            }
        }
    }
    false
}
