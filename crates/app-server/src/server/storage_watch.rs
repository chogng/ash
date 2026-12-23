//! One storage invalidation subscription per local product connection.
use super::ConnectionState;
use super::connection_state;
use super::notification_queue::NotificationQueueHandle;
use super::update_broker::notification;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::registry::ServerNotificationMethod;
use ash_app_server_protocol::protocol::storage::StorageOverviewParams;
use ash_async_utils::CancellationToken;
use ash_file_watcher::DebouncedWatchReceiver;
use ash_file_watcher::FileWatcher;
use ash_file_watcher::FileWatcherEvent;
use ash_file_watcher::WatchPath;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use tokio::sync::oneshot;

#[derive(Debug)]
pub(super) struct StorageWatch {
    roots: Vec<PathBuf>,
    ignored: PathBuf,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<thread::JoinHandle<()>>,
}

impl Drop for StorageWatch {
    fn drop(&mut self) {
        self.shutdown.take();
        if let Some(worker) = self.thread.take() {
            let _ = worker.join();
        }
    }
}

pub(super) fn subscribe(
    connection: &ConnectionState,
    profile: &Path,
    worktrees: &Path,
    params: &StorageOverviewParams,
    ignored: &Path,
    cancellation: &CancellationToken,
) -> bool {
    let mut roots = vec![profile.to_owned(), worktrees.to_owned()];
    roots.extend(
        [
            &params.desktop_root,
            &params.project_files_root,
            &params.artifact_root,
        ]
        .into_iter()
        .flatten()
        .map(PathBuf::from),
    );
    roots.sort();
    let mut distinct = Vec::<PathBuf>::new();
    for root in roots {
        if !distinct.iter().any(|parent| root.starts_with(parent)) {
            distinct.push(root);
        }
    }
    {
        let state = connection_state(connection);
        if state.closed || cancellation.is_cancelled() {
            return false;
        }
        if state.storage_watch.as_ref().is_some_and(|watch| {
            watch.roots == distinct
                && watch.ignored == ignored
                && watch.thread.as_ref().is_some_and(|t| !t.is_finished())
        }) {
            return true;
        }
    }
    // Register before scanning. Never join a retired watcher under the connection lock.
    let next = StorageWatch::start(
        distinct,
        ignored.to_owned(),
        connection.outbound_notifications.downgrade(),
    );
    let watching = next.is_some();
    let mut state = connection_state(connection);
    if state.closed || cancellation.is_cancelled() {
        return false;
    }
    let previous = std::mem::replace(&mut state.storage_watch, next);
    drop(state);
    drop(previous);
    watching
}

impl StorageWatch {
    fn start(
        roots: Vec<PathBuf>,
        ignored: PathBuf,
        queue: NotificationQueueHandle,
    ) -> Option<Self> {
        let (shutdown, mut stop) = oneshot::channel();
        let (ready, started) = mpsc::channel();
        let paths = roots
            .iter()
            .map(|p| WatchPath {
                path: p.clone(),
                recursive: true,
            })
            .collect();
        let state_file = ignored.clone();
        let thread = thread::Builder::new()
            .name("ash-storage-watch".into())
            .spawn(move || {
                let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_time()
                    .build()
                else {
                    return;
                };
                runtime.block_on(async move {
                    let Ok(watcher) = FileWatcher::new() else {
                        return;
                    };
                    let watcher = Arc::new(watcher);
                    let (subscriber, receiver) = watcher.add_subscriber();
                    let Ok(_lease) = subscriber.register_paths(paths) else {
                        return;
                    };
                    let mut receiver =
                        DebouncedWatchReceiver::new(receiver, Duration::from_millis(100));
                    if ready.send(()).is_err() {
                        return;
                    }
                    loop {
                        let event = tokio::select! {
                            _=&mut stop=>break,
                            event=receiver.recv()=>event,
                        };
                        if let Some(FileWatcherEvent::PathsChanged { paths }) = &event
                            && paths
                                .iter()
                                .all(|path| is_estimate_write(path, &state_file))
                        {
                            continue;
                        }
                        let Some(queue) = queue.upgrade() else { break };
                        queue.push(notification(
                            ServerNotificationMethod::StorageChanged,
                            &EmptyParams {},
                        ));
                        if event.is_none() {
                            break;
                        }
                    }
                });
            })
            .ok()?;
        let watch = Self {
            roots,
            ignored,
            shutdown: Some(shutdown),
            thread: Some(thread),
        };
        started.recv().ok()?;
        Some(watch)
    }
}

fn is_estimate_write(path: &Path, state: &Path) -> bool {
    path == state
        || (path.parent() == state.parent()
            && path
                .file_name()
                .and_then(|s| s.to_str())
                .zip(state.file_name().and_then(|s| s.to_str()))
                .is_some_and(|(name, base)| {
                    name.strip_prefix(base).is_some_and(|suffix| {
                        matches!(suffix, "-journal" | "-wal" | "-shm")
                            || (suffix.starts_with('.') && suffix.ends_with(".tmp"))
                    })
                }))
}

#[cfg(test)]
#[path = "storage_watch_tests.rs"]
mod tests;
