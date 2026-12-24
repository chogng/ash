use crate::CoreError;
use core_api::TurnExecutionFinished;
use core_api::TurnExecutionObserver;
use core_api::TurnExecutionStarted;

/// Observer used when the host does not offer Turn change capture.
pub struct NoTurnExecutionObserver;

#[async_trait::async_trait]
impl TurnExecutionObserver for NoTurnExecutionObserver {
    async fn will_execute(&self, _: &TurnExecutionStarted) -> Result<(), CoreError> {
        Ok(())
    }

    async fn did_finish(&self, _: &TurnExecutionFinished) {}
}
