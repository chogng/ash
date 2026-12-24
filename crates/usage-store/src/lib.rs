//! Profile model usage, independent of conversation history and its retention policy.

mod conversation;

use ash_protocol::SessionAccess;
use std::fmt;

/// One model invocation, including records with missing usage or model identity.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModelUsageEvent {
    /// Legacy rows have no safe attribution or historical prices.
    pub invocation_id: Option<ash_protocol::ModelInvocationId>,
    pub label: Option<ash_protocol::ModelUsageLabel>,
    pub reference_cost: Option<ash_protocol::ModelReferenceCostRecord>,
    pub purpose: ash_protocol::ModelUsagePurpose,
    pub completed_at_ms: u64,
    pub provider: Option<ash_protocol::ProviderId>,
    pub model: Option<ash_protocol::ModelId>,
    pub usage: Option<ash_protocol::ModelUsage>,
}

/// A failure to persist or read Profile usage.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UsageStoreError(pub String);

impl fmt::Display for UsageStoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "model usage storage error: {}", self.0)
    }
}

impl std::error::Error for UsageStoreError {}

/// Profile-scoped accounting for completed calls, including those with no token report.
/// Access is fixed at invocation time so deleting a Session cannot change visibility.
#[async_trait::async_trait]
pub trait UsageStore: Send + Sync {
    /// Capture the opaque label before a background call can outlive the session.
    async fn session_label(
        &self,
        session: &ash_protocol::SessionId,
    ) -> Result<Option<ash_protocol::ModelUsageLabel>, UsageStoreError>;

    /// Clear the Profile ledger without modifying history, goals or context.
    async fn clear_usage(&self) -> Result<u64, UsageStoreError>;

    /// Record a standalone response that has no conversation event.
    async fn record_usage(
        &self,
        access: SessionAccess,
        event: ModelUsageEvent,
    ) -> Result<(), UsageStoreError>;

    /// Visit each call once in the half-open time range without loading conversations.
    async fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<SessionAccess>,
        visit: &mut (dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError> + Send),
    ) -> Result<(), UsageStoreError>;
}
