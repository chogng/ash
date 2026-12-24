use crate::ConfigChange;
use crate::ConfigError;
use crate::ResolvedConfigSnapshot;
use crate::store::ChangeSubscribers;
use sqlx::SqliteConnection;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::Receiver;
use std::sync::mpsc::RecvTimeoutError;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;

#[derive(PartialEq, Eq)]
struct Observation {
    generation: u64,
    pending: bool,
    file: Option<FileStamp>,
    hooks: Option<FileStamp>,
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    modified: SystemTime,
    len: u64,
    #[cfg(unix)]
    identity_and_change: (u64, u64, i64, i64),
    #[cfg(windows)]
    created: u64,
}

fn stamp(path: &Path) -> Option<Option<FileStamp>> {
    let file = match fs::metadata(path) {
        Ok(metadata) => {
            #[cfg(unix)]
            use std::os::unix::fs::MetadataExt;
            #[cfg(windows)]
            use std::os::windows::fs::MetadataExt;
            Some(FileStamp {
                modified: metadata.modified().ok()?,
                len: metadata.len(),
                #[cfg(unix)]
                identity_and_change: (
                    metadata.dev(),
                    metadata.ino(),
                    metadata.ctime(),
                    metadata.ctime_nsec(),
                ),
                #[cfg(windows)]
                created: metadata.creation_time(),
            })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return None,
    };
    Some(file)
}

async fn observe(
    connection: &mut SqliteConnection,
    config_path: &Path,
    hooks_path: &Path,
) -> Option<Observation> {
    let file = stamp(config_path)?;
    let hooks = stamp(hooks_path)?;
    // The database is shared with other domains. Check this row rather than the global data
    // version so that commits to Thread history or Queue do not trigger a TOML read.
    let (generation, pending) = sqlx::query_as::<_, (i64, bool)>(
        "SELECT generation, EXISTS(SELECT 1 FROM config_pending_command)
                         FROM config_metadata WHERE authority_id = 1",
    )
    .fetch_one(connection)
    .await
    .ok()?;
    Some(Observation {
        generation: u64::try_from(generation).ok()?,
        pending,
        file,
        hooks,
    })
}
use tokio::sync::watch;

pub(crate) fn start(
    connection: ash_sqlite::Database,
    config_path: PathBuf,
    shutdown: Receiver<()>,
    subscribers: Arc<ChangeSubscribers>,
    committed: Arc<watch::Sender<ResolvedConfigSnapshot>>,
) -> Result<JoinHandle<()>, ConfigError> {
    std::thread::Builder::new()
        .name("ash-config-sqlite".into())
        .spawn(move || {
            ash_async_utils::block_on(async {
                let mut connection = connection.lock().await;
                let hooks_path = crate::hooks::document_path(&config_path);
                let mut previous = None;
                let mut retry_at = None;
                // API commits publish synchronously. Only external edits and other
                // processes require sampling, so back off after a stable period.
                let mut unchanged_since = Instant::now();
                loop {
                    let interval = if unchanged_since.elapsed() >= Duration::from_secs(5) {
                        Duration::from_millis(500)
                    } else {
                        Duration::from_millis(100)
                    };
                    match shutdown.recv_timeout(interval) {
                        Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                        Err(RecvTimeoutError::Timeout) => {}
                    }
                    let mut observed = observe(&mut connection, &config_path, &hooks_path).await;
                    if observed.is_some()
                        && observed == previous
                        && retry_at.is_none_or(|deadline| Instant::now() < deadline)
                    {
                        continue;
                    }
                    unchanged_since = Instant::now();
                    match crate::store::reconcile_external_snapshot(&mut connection, &config_path)
                        .await
                    {
                        Ok(snapshot) => {
                            if let Some(observed) = &mut observed {
                                observed.generation = snapshot.generation.get();
                            }
                            retry_at = None;
                            publish(&subscribers, &committed, snapshot);
                        }
                        Err(_) => {
                            // A subsequent edit should be observed promptly. Slow down retries
                            // against the same invalid document or temporarily unavailable store.
                            retry_at = Some(Instant::now() + Duration::from_secs(1));
                        }
                    }
                    previous = observed;
                }
            })
        })
        .map_err(|error| ConfigError(error.to_string()))
}

pub(crate) fn publish(
    subscribers: &ChangeSubscribers,
    committed: &watch::Sender<ResolvedConfigSnapshot>,
    snapshot: ResolvedConfigSnapshot,
) {
    committed.send_if_modified(|current| {
        // A slower reader may publish after a newer transaction has already been observed.
        if snapshot.generation <= current.generation {
            return false;
        }
        let change = ConfigChange {
            revision: snapshot.revision,
            generation: snapshot.generation,
        };
        *current = snapshot;
        subscribers.publish(change);
        true
    });
}
