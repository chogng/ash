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
use std::time::Duration;

#[derive(Debug)]
pub(super) struct StorageWatch {
    roots: Vec<PathBuf>,
    ignored: PathBuf,
    worker: crate::host_runtime::Worker,
}

pub(super) async fn subscribe(
    executor: &tokio::runtime::Handle,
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
        if state.watches.storage.as_ref().is_some_and(|watch| {
            watch.roots == distinct && watch.ignored == ignored && watch.worker.is_running()
        }) {
            return true;
        }
    }
    // Register before scanning. Never join a retired watcher under the connection lock.
    let next = StorageWatch::start(
        executor,
        distinct,
        ignored.to_owned(),
        connection.outbound_notifications.downgrade(),
    )
    .await;
    let watching = next.is_some();
    let (retired, watching) = {
        let mut state = connection_state(connection);
        if state.closed || cancellation.is_cancelled() {
            (next, false)
        } else {
            (
                std::mem::replace(&mut state.watches.storage, next),
                watching,
            )
        }
    };
    if let Some(watch) = retired {
        watch.shutdown().await;
    }
    watching
}

impl StorageWatch {
    pub(super) async fn shutdown(self) {
        self.worker.shutdown().await;
    }

    async fn start(
        executor: &tokio::runtime::Handle,
        roots: Vec<PathBuf>,
        ignored: PathBuf,
        queue: NotificationQueueHandle,
    ) -> Option<Self> {
        let paths = roots
            .iter()
            .map(|p| WatchPath {
                path: p.clone(),
                recursive: true,
            })
            .collect();
        let state_file = ignored.clone();
        let (subscriber, registration, receiver) = executor
            .spawn_blocking(move || {
                let watcher = Arc::new(FileWatcher::new().ok()?);
                let (subscriber, receiver) = watcher.add_subscriber();
                let registration = subscriber.register_paths(paths).ok()?;
                Some((subscriber, registration, receiver))
            })
            .await
            .ok()??;
        let worker = crate::host_runtime::spawn_worker(executor, |stop| async move {
            let mut receiver = DebouncedWatchReceiver::new(receiver, Duration::from_millis(100));
            loop {
                let event = tokio::select! {
                    biased;
                    _ = stop.cancelled() => break,
                    event = receiver.recv() => event,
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
            tokio::task::block_in_place(|| drop((registration, subscriber)));
        });
        Some(Self {
            roots,
            ignored,
            worker,
        })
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
