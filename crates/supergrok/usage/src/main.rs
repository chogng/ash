//! Keep the provider's fractional consumption, billing periods and exact USD cents.
use ash_account_usage::Usage;
use ash_account_usage::Xai;
use backend_models::supergrok::Billing;
use backend_models::supergrok::Settings;
use serde::Deserialize;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    plan: Option<String>,
    settings: Settings,
    billing: Option<Billing>,
}

fn convert(input: Input) -> Usage {
    let billing = input.billing.as_ref();
    let period = billing.and_then(|billing| billing.current_period.as_ref());
    Usage::SuperGrok {
        plan: input.plan,
        xai: Xai {
            allowed: input.settings.allow_access,
            message: input.settings.gate_message,
            used_percent: billing.and_then(|billing| billing.credit_usage_percent),
            period_type: period.and_then(|period| period.period_type.clone()),
            period_start: period.and_then(|period| period.start.clone()),
            period_end: period.and_then(|period| period.end.clone()),
            prepaid_cents: billing
                .and_then(|billing| billing.prepaid_balance.as_ref())
                .map(|value| value.val.to_string()),
            on_demand_enabled: input.settings.on_demand_enabled,
            on_demand_used_cents: billing
                .and_then(|billing| billing.on_demand_used.as_ref())
                .map(|value| value.val.to_string()),
            on_demand_cap_cents: billing
                .and_then(|billing| billing.on_demand_cap.as_ref())
                .map(|value| value.val.to_string()),
            unified_billing: billing.and_then(|billing| billing.is_unified_billing_user),
        },
    }
}

fn main() -> ExitCode {
    ash_account_usage::run(|input| Some(convert(input)))
}

#[cfg(test)]
mod tests;
