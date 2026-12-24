//! Convert a newly committed protocol event into a usage row without retaining history.

use crate::ModelUsageEvent;
use crate::UsageStoreError;
use ash_protocol::ModelUsagePurpose;
use ash_protocol::ThreadEvent;

impl ModelUsageEvent {
    /// Called only for original appends, never for history replay or inherited prefixes.
    pub fn from_conversation_event(
        event: &ThreadEvent,
        recorded_at_ms: u128,
    ) -> Result<Option<Self>, UsageStoreError> {
        Ok(Some(match event {
            ThreadEvent::ModelInvocationRecorded { record, .. } => Self {
                invocation_id: Some(record.invocation_id.clone()),
                label: None,
                reference_cost: Some(record.reference_cost.clone()),
                purpose: ModelUsagePurpose::Conversation,
                completed_at_ms: record.completed_at_unix_ms,
                provider: record
                    .requested_model
                    .as_ref()
                    .map(|model| model.provider.clone()),
                model: record.resolved_model.clone().or_else(|| {
                    record
                        .requested_model
                        .as_ref()
                        .map(|model| model.model.clone())
                }),
                usage: record.usage.clone(),
            },
            ThreadEvent::ModelUsageRecorded { usage, .. } => Self {
                invocation_id: None,
                label: None,
                reference_cost: None,
                purpose: ModelUsagePurpose::Conversation,
                completed_at_ms: u64::try_from(recorded_at_ms)
                    .map_err(|_| UsageStoreError("invalid usage time".into()))?,
                provider: None,
                model: None,
                usage: usage.clone(),
            },
            _ => return Ok(None),
        }))
    }
}

#[cfg(test)]
#[path = "conversation_tests.rs"]
mod tests;
