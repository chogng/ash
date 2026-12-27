//! Kimi Code subscription windows and the separate Desktop membership view.
use ash_account_usage::Limit;
use ash_account_usage::Monthly;
use ash_account_usage::Usage;
use ash_account_usage::Window;
use backend_models::kimi::MonthlyBalance;
use backend_models::kimi::QuotaWindow;
use backend_models::kimi::QuotaWindows;
use serde::Deserialize;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
enum Input {
    Subscription {
        plan: Option<String>,
        windows: QuotaWindows,
    },
    Desktop {
        total: Option<QuotaWindow>,
        monthly: Option<MonthlyBalance>,
    },
}

fn limit(id: &str, name: Option<&str>, window_seconds: u32, window: QuotaWindow) -> Limit {
    Limit {
        id: id.into(),
        name: name.map(str::to_owned),
        model: None,
        allowed: None,
        limit_reached: Some(window.used_ratio >= 1.0),
        primary: Some(Window {
            used_percent: (window.used_ratio * 100.0).ceil() as u32,
            window_seconds,
            resets_at: window
                .reset_time
                .and_then(|time| time.timestamp().try_into().ok()),
        }),
        secondary: None,
    }
}

fn convert(input: Input) -> Usage {
    match input {
        Input::Subscription { plan, windows } => Usage::Kimi {
            plan: plan.filter(|value| !value.trim().is_empty()),
            limits: [
                ("five-hour", "5-hour limit", 18_000, windows.limit_5h),
                ("weekly", "Weekly limit", 604_800, windows.limit_7d),
                ("monthly", "Monthly limit", 0, windows.limit_month_total),
            ]
            .into_iter()
            .filter_map(|(id, name, seconds, window)| {
                window.map(|window| limit(id, Some(name), seconds, window))
            })
            .collect(),
        },
        Input::Desktop { total, monthly } => Usage::KimiDesktop {
            limits: total
                .into_iter()
                .map(|window| limit("kimi-total", None, 0, window))
                .collect(),
            monthly: monthly.map(|balance| Monthly {
                used_percent: balance.amount_used_ratio * 100.0,
                code_used_percent: balance.kimi_code_used_ratio.map(|ratio| ratio * 100.0),
                expires_at: balance
                    .expire_time
                    .and_then(|time| time.timestamp().try_into().ok()),
            }),
        },
    }
}

fn main() -> ExitCode {
    ash_account_usage::run(|input| Some(convert(input)))
}

#[cfg(test)]
mod tests;
