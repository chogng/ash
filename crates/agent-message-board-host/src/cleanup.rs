use agent_message_board::AccessToken;
use agent_message_board::Error;
use agent_message_board::RemoteBoardLocation;
use agent_message_board::Result;
use agent_message_board::Store;
use agent_message_board_client::RemoteMessageBoard;
use ash_async_utils::CancelOnDrop;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_http_client::HttpClient;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::mpsc;

#[derive(Default)]
pub(super) struct RemoteCleanup(Mutex<Option<Worker>>);

struct Worker {
    wake: mpsc::Sender<()>,
    _cancellation: CancelOnDrop,
    runtime: Option<tokio::runtime::Runtime>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}
impl RemoteCleanup {
    pub(super) fn wake(&self, store: &Arc<Store>, http: &Arc<dyn HttpClient>) {
        let mut worker = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(worker) = worker.as_ref() {
            let _ = worker.wake.try_send(());
            return;
        }
        // Session cleanup also runs in synchronous hosts with no ambient Tokio runtime.
        let runtime = match tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("agent-board-cleanup")
            .enable_all()
            .build()
        {
            Ok(runtime) => runtime,
            Err(error) => {
                log::warn!("Could not start pending board cleanup: {error}");
                return;
            }
        };
        let (wake, mut requests) = mpsc::channel(1);
        let cancellation = CancellationSource::new();
        let token = cancellation.token();
        let store = store.clone();
        let http = http.clone();
        runtime.spawn(async move {
            while !token.is_cancelled() {
                if clean_pending(&store, &http, &token).await {
                    if matches!(
                        tokio::time::timeout(Duration::from_secs(5), requests.recv()).await,
                        Ok(None)
                    ) {
                        break;
                    }
                } else if requests.recv().await.is_none() {
                    break;
                }
            }
        });
        *worker = Some(Worker {
            wake,
            _cancellation: cancellation.cancel_on_drop(),
            runtime: Some(runtime),
        });
    }
}
async fn clean_pending(
    store: &Store,
    http: &Arc<dyn HttpClient>,
    cancellation: &CancellationToken,
) -> bool {
    let jobs = match store.pending_remote_deletions().await {
        Ok(jobs) => jobs,
        Err(error) => {
            log::warn!("Could not read pending board cleanup: {error}");
            return true;
        }
    };
    let mut retry = false;
    for (session, location) in jobs {
        if cancellation.is_cancelled() {
            return false;
        }
        let result = async {
            let board = connect(&location, http)?;
            board
                .delete_session_with_cancellation(&session, cancellation)
                .await?;
            store.confirm_remote_deletion(&session, &location).await
        }
        .await;
        if let Err(error) = result {
            if !cancellation.is_cancelled() {
                log::warn!("Remote board cleanup remains pending for Session {session}: {error}");
            }
            retry = true;
        }
    }
    retry
}

pub(super) fn connect(
    location: &RemoteBoardLocation,
    http: &Arc<dyn HttpClient>,
) -> Result<RemoteMessageBoard> {
    let credential = std::env::var(&location.credential_env).map_err(|_| {
        Error::Input("configured message-board credential is missing or invalid".into())
    })?;
    RemoteMessageBoard::new(
        http.clone(),
        &location.endpoint,
        AccessToken::new(credential)?,
    )
}
