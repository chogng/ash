use crate::SkillCatalogReload;
use crate::SkillRuntime;
use ash_async_utils::CancellationToken;
use ash_async_utils::runtime::Worker;
use ash_async_utils::runtime::blocking;
use ash_file_watcher::DebouncedWatchReceiver;
use ash_file_watcher::FileWatcher;
use ash_file_watcher::FileWatcherBackend;
use ash_file_watcher::FileWatcherEvent;
use ash_file_watcher::WatchPath;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::runtime::Handle;

const ALIASED_PATH_POLL_INTERVAL: Duration = Duration::from_millis(500);

pub struct SkillWatcher {
    _worker: Worker,
}

impl SkillRuntime {
    /// The directory owns the subscription, and its host drives debouncing and config changes.
    pub fn start_watching(self: &Arc<Self>, executor: &Handle) -> std::io::Result<SkillWatcher> {
        let runtime = Arc::downgrade(self);
        Ok(SkillWatcher {
            _worker: Worker::spawn(executor, move |stop| watch_skill_sources(runtime, stop))?,
        })
    }
}

async fn watch_skill_sources(runtime: std::sync::Weak<SkillRuntime>, stop: CancellationToken) {
    if stop.is_cancelled() {
        return;
    }
    let Some((
        mut watched_paths,
        mut config_changes,
        file_watcher,
        subscriber,
        receiver,
        mut registration,
    )) = blocking(|| {
        let skill_runtime = runtime.upgrade()?;
        let config_changes = skill_runtime.config.config_changes();
        let watched_paths = skill_runtime.watched_paths();
        let backend = watcher_backend(&watched_paths);
        let file_watcher = Arc::new(FileWatcher::new_with_backend(backend).ok()?);
        let (subscriber, receiver) = file_watcher.add_subscriber();
        let registration = subscriber
            .register_paths(watch_paths(&watched_paths))
            .ok()?;
        // Registration can block on an OS probe. Reconcile once under live coverage.
        if !stop.is_cancelled() {
            let _ = skill_runtime.list(SkillCatalogReload::Refresh);
        }
        Some((
            watched_paths,
            config_changes,
            file_watcher,
            subscriber,
            receiver,
            registration,
        ))
    })
    else {
        return;
    };
    let mut receiver = DebouncedWatchReceiver::new(receiver, Duration::from_millis(75));
    // Dynamic sources can change without a config commit or filesystem event.
    let mut sources = tokio::time::interval(Duration::from_secs(2));
    sources.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        let reload = tokio::select! {
            biased;
            _ = stop.cancelled() => break,
            _ = sources.tick() => None,
            changed = async {
                match &mut config_changes {
                    Some(changes) => changes.changed().await,
                    None => std::future::pending().await,
                }
            } => {
                if changed.is_err() {
                    config_changes = None;
                    continue;
                }
                Some(SkillCatalogReload::Cached)
            }
            event = receiver.recv() => {
                let Some(event) = event else { break; };
                let Some(skill_runtime) = runtime.upgrade() else { break; };
                event_affects_catalog(&skill_runtime, &event).then_some(SkillCatalogReload::Refresh)
            }
        };
        let Some(skill_runtime) = runtime.upgrade() else {
            break;
        };
        blocking(|| {
            if let Some(reload) = reload {
                let _ = skill_runtime.list(reload);
            }
            refresh_registered_paths(
                &skill_runtime,
                &subscriber,
                &mut registration,
                &mut watched_paths,
            );
        });
    }
    blocking(|| drop((registration, subscriber, file_watcher)));
}

fn refresh_registered_paths(
    runtime: &SkillRuntime,
    subscriber: &ash_file_watcher::FileWatcherSubscriber,
    registration: &mut ash_file_watcher::WatchRegistration,
    watched_paths: &mut Vec<PathBuf>,
) {
    let next_paths = runtime.watched_paths();
    if next_paths != *watched_paths
        && let Ok(next_registration) = subscriber.register_paths(watch_paths(&next_paths))
    {
        *registration = next_registration;
        *watched_paths = next_paths;
        let _ = runtime.list(SkillCatalogReload::Refresh);
    }
}

pub(crate) fn event_affects_catalog(runtime: &SkillRuntime, event: &FileWatcherEvent) -> bool {
    let FileWatcherEvent::PathsChanged { paths } = event else {
        return true;
    };
    let state = runtime
        .state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut catalog_roots = state
        .source_fingerprint
        .iter()
        .map(|source| source.root.clone())
        .collect::<Vec<_>>();
    drop(state);
    if let Some(dir_root) = runtime
        .dir_root
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
    {
        catalog_roots.push(dir_root.join(".ash/skills"));
    }
    paths.iter().any(|changed| {
        catalog_roots
            .iter()
            .any(|root| changed.starts_with(root) || root.starts_with(changed))
    })
}

fn watch_paths(paths: &[PathBuf]) -> Vec<WatchPath> {
    paths
        .iter()
        .map(|path| WatchPath {
            path: path.clone(),
            // Catalog roots remain recursive even when absent at registration, so
            // their nested Skill files are watched once the directory is created.
            recursive: true,
        })
        .collect()
}

fn watcher_backend(paths: &[PathBuf]) -> FileWatcherBackend {
    if paths.iter().any(|path| {
        path.canonicalize()
            .map(|canonical| canonical != *path)
            .unwrap_or(false)
    }) {
        FileWatcherBackend::Polling {
            interval: ALIASED_PATH_POLL_INTERVAL,
        }
    } else {
        FileWatcherBackend::Recommended
    }
}
