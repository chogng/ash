use crate::CoreError;
use ash_protocol::ThreadUpdateEnvelope;

/// Holds a process-local or inter-process write lock for a Thread.
///
/// Implementations release their underlying lease when the guard is dropped and must never let
/// two live guards represent concurrent writers for the same Thread.
pub trait LeaseGuard: Send {}

/// Arbitrates exclusive write access to one durable aggregate identity.
///
/// Implementations must scope leases by both the concrete ID type and value, reject competing
/// writers, and return a guard that holds the lease for the complete mutation.
pub trait WriterLease<Id>: Send + Sync {
    fn acquire(&self, id: &Id) -> Result<Box<dyn LeaseGuard>, CoreError>;
}

/// Metadata for a retrieved reference after the final model-context budget decision.
/// Bodies and user text stay out of host observation and the durable Thread journal.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContextExposure {
    pub source: String,
    pub reference: String,
    pub revision: String,
    pub loaded: bool,
}

/// Publishes a Core-produced Thread update to an outer subscription transport.
///
/// Implementations must treat transient updates as best-effort and must not block durable Core
/// commits on a slow client connection. Durable updates can always be replayed from the store.
#[async_trait::async_trait]
pub trait ThreadUpdateSink: Send + Sync {
    /// Streaming sinks deliver deltas inline without waiting for storage.
    fn publish(&self, update: ThreadUpdateEnvelope);

    /// Observe the final request after measurement and replanning, before model dispatch.
    fn context_exposure(
        &self,
        _thread: &ash_protocol::ThreadId,
        _turn: &ash_protocol::TurnId,
        _references: &[ContextExposure],
        _tools: &[&ash_protocol::ToolCallId],
    ) {
    }

    /// Allow the host to finish durable side effects in sequence before delivery.
    async fn publish_committed(&self, update: ThreadUpdateEnvelope) {
        self.publish(update);
    }
}
