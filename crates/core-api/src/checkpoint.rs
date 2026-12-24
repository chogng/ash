use crate::CoreError;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnId;
use ash_protocol::WorkspaceCheckpoint;

/// Snapshot reservation kept alive until its message batch commits or is abandoned.
pub trait CheckpointCapture: Send + Sync {
    fn workspace(&self) -> &WorkspaceCheckpoint;
    fn commit(&self);
}

/// Captures file evidence without reading or mutating Core's locked Thread state.
#[async_trait::async_trait]
pub trait MessageCheckpointSource: Send + Sync {
    fn restore<'a>(
        &'a self,
        request: &'a crate::MoveThreadHistoryRequest,
        expected: &'a WorkspaceCheckpoint,
        target: &'a WorkspaceCheckpoint,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<Box<dyn WorkspaceRestoration>, CoreError>>
                + Send
                + 'a,
        >,
    >;
    async fn capture(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        item: &ThreadItem,
        event_id: &str,
    ) -> Result<Box<dyn CheckpointCapture>, CoreError>;
    async fn release(
        &self,
        checkpoint: &ash_protocol::RepositoryCheckpoint,
    ) -> Result<(), CoreError>;
}

/// Applied workspace changes awaiting a durable history decision.
#[async_trait::async_trait]
pub trait WorkspaceRestoration: Send {
    fn commit(&mut self);
    async fn rollback(&mut self) -> Result<(), CoreError>;
}
