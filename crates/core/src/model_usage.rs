use ash_protocol::ModelUsage;
use ash_protocol::ModelUsageSummary;
use ash_protocol::ModelUsageTotal;
use ash_protocol::SessionAccess;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use core_api::CoreError;
use std::collections::BTreeMap;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// Background calls contribute to Profile without advancing the Thread or its context.
pub(crate) fn record_background_usage(
    store: &dyn UsageStore,
    access: SessionAccess,
    purpose: ash_protocol::ModelUsagePurpose,
    model: &ash_protocol::ModelRef,
    response: &ash_protocol::ModelResponse,
) -> Result<(), CoreError> {
    let resolved = response
        .billing
        .as_ref()
        .and_then(|billing| billing.resolved_model.as_ref());
    store
        .record_usage(
            access,
            ModelUsageEvent {
                purpose,
                completed_at_ms: u64::try_from(
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map_err(|e| CoreError::Journal(e.to_string()))?
                        .as_millis(),
                )
                .map_err(|_| CoreError::Journal("invalid usage time".into()))?,
                provider: Some(model.provider.clone()),
                model: Some(resolved.unwrap_or(&model.model).clone()),
                usage: response.usage.clone(),
            },
        )
        .map_err(|error| CoreError::Journal(error.to_string()))?;
    Ok(())
}

/// Groups invocations by completion time in half-open client calendar days.
pub(crate) fn daily_model_usage(
    store: &dyn UsageStore,
    boundaries: &[u64],
    access: Option<SessionAccess>,
) -> Result<Vec<Vec<ash_protocol::ModelUsageGroup>>, CoreError> {
    // Use calendar boundaries supplied by the client, including 23- and 25-hour days.
    if !(2..=367).contains(&boundaries.len())
        || boundaries
            .windows(2)
            .any(|pair| !(1..=26 * 60 * 60 * 1000).contains(&pair[1].saturating_sub(pair[0])))
        || boundaries
            .last()
            .is_some_and(|end| *end > 8_640_000_000_000_000)
    {
        return Err(CoreError::InvalidInput(
            "invalid usage day boundaries".into(),
        ));
    }
    let mut days = vec![BTreeMap::new(); boundaries.len() - 1];
    store
        .visit_model_usage(
            boundaries[0]..boundaries[days.len()],
            access,
            &mut |event| {
                let index = boundaries.partition_point(|start| *start <= event.completed_at_ms) - 1;
                let group = days[index]
                    .entry((event.provider, event.model, event.purpose))
                    .or_default();
                *group = checked_record_usage(group, event.usage.as_ref())
                    .ok_or_else(|| UsageStoreError("model usage overflow".into()))?;
                Ok(())
            },
        )
        .map_err(|error| CoreError::Journal(error.to_string()))?;
    Ok(days
        .into_iter()
        .map(|day| {
            day.into_iter()
                .map(
                    |((provider, model, purpose), usage)| ash_protocol::ModelUsageGroup {
                        purpose,
                        provider,
                        model,
                        usage,
                    },
                )
                .collect()
        })
        .collect())
}

// Compute both next totals before the reducer commits either state, so overflow
// cannot leave Thread and Turn usage out of sync.
pub(super) fn checked_record_usage(
    summary: &ModelUsageSummary,
    usage: Option<&ModelUsage>,
) -> Option<ModelUsageSummary> {
    Some(ModelUsageSummary {
        model_invocations: summary.model_invocations.checked_add(1)?,
        input_tokens: checked_total(
            &summary.input_tokens,
            usage.and_then(|usage| usage.input_tokens),
        )?,
        output_tokens: checked_total(
            &summary.output_tokens,
            usage.and_then(|usage| usage.output_tokens),
        )?,
        cached_input_tokens: checked_total(
            &summary.cached_input_tokens,
            usage.and_then(|usage| usage.cached_input_tokens),
        )?,
        cache_write_input_tokens: checked_total(
            &summary.cache_write_input_tokens,
            usage.and_then(|usage| usage.cache_write_input_tokens),
        )?,
        reasoning_tokens: checked_total(
            &summary.reasoning_tokens,
            usage.and_then(|usage| usage.reasoning_tokens),
        )?,
    })
}

fn checked_total(total: &ModelUsageTotal, value: Option<u64>) -> Option<ModelUsageTotal> {
    Some(ModelUsageTotal {
        reported: total.reported.checked_add(value.unwrap_or_default())?,
        complete: total.complete && value.is_some(),
    })
}

#[cfg(test)]
#[path = "model_usage_tests.rs"]
mod tests;
