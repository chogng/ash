use super::AppServer;
use crate::lightweight_model::LightweightTask;
use ash_core::ThreadTitleRequest;
use core_api::ThreadUpdateSink;
use std::sync::Arc;
use std::time::Duration;

impl AppServer {
    /// Title inference is bounded independently of a client connection or its Turn.
    pub(super) fn schedule_thread_title(
        &self,
        request: ThreadTitleRequest,
        updates: Arc<dyn ThreadUpdateSink>,
    ) {
        let Some(config) = self.config.clone() else {
            return;
        };
        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
        let threads = Arc::clone(&self.threads);
        let model = Arc::clone(&self.model);
        let catalog = Arc::clone(&self.model_catalog);
        self.background.handle().spawn(|cancellation| async move {
            let token = cancellation.token();
            let generation = async {
                let Ok(Ok(_slot)) =
                    tokio::time::timeout(Duration::from_secs(15), SLOTS.acquire()).await
                else {
                    return;
                };
                let Ok(snapshot) = config.read_snapshot_async().await else {
                    return;
                };
                let Some(selected) = LightweightTask::ThreadTitle
                    .resolve(
                        &snapshot.values,
                        catalog.as_ref(),
                        model.as_ref(),
                        &request.conversation_model,
                    )
                    .await
                else {
                    return;
                };
                let work = request.generate(&threads, &selected, updates.as_ref(), &token);
                match tokio::time::timeout(Duration::from_secs(15), work).await {
                    Ok(Ok(_)) => {}
                    Ok(Err(error)) => log::debug!("thread title generation failed: {error}"),
                    Err(_) => {
                        cancellation
                            .cancel_with(ash_async_utils::CancellationReason::DeadlineExceeded);
                    }
                }
            };
            tokio::select! {
                biased;
                _ = token.cancelled() => {},
                _ = generation => {}
            }
        });
    }
}
