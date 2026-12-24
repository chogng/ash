use super::ClientEvent;
use super::map_event;
use ash_app_server_client::AppServerEvents;
use std::io;
use tokio::task::JoinHandle;

pub(crate) struct ClientEventSource {
    task: Option<JoinHandle<()>>,
}

impl ClientEventSource {
    pub(crate) fn start<F>(
        mut events: AppServerEvents,
        mut emit: impl FnMut(ClientEvent) -> F + Send + 'static,
    ) -> Result<Self, io::Error>
    where
        F: Future<Output = bool> + Send,
    {
        let runtime = tokio::runtime::Handle::try_current().map_err(io::Error::other)?;
        let task = runtime.spawn(async move {
            while let Some(event) = events.recv().await {
                if let Some(event) = map_event(event)
                    && !emit(event).await
                {
                    break;
                }
            }
        });
        Ok(Self { task: Some(task) })
    }
    pub(crate) async fn join(&mut self) -> Result<(), io::Error> {
        if let Some(task) = self.task.take() {
            task.abort();
            if let Err(error) = task.await
                && !error.is_cancelled()
            {
                return Err(io::Error::other(error));
            }
        }
        Ok(())
    }
}

impl Drop for ClientEventSource {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}
