//! Coding Plan monitors report percentages and milliseconds. Start Plan
//! returns integer units and authorization-filtered buckets in Unix seconds.
use ash_account_usage::Limit;
use ash_account_usage::Usage;
use ash_account_usage::Window;
use backend_models::coding_plan::QuotaLimit;
use serde::Deserialize;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
enum Input {
    Coding(Vec<QuotaLimit>),
    Start {
        plans: Vec<String>,
        limits: Vec<Bucket>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bucket {
    id: String,
    name: String,
    models: Vec<String>,
    total_units: u64,
    used_units: u64,
    available_units: u64,
    period_start: u64,
    period_end: u64,
}

fn coding_limit((index, limit): (usize, QuotaLimit)) -> Option<Limit> {
    let (name, window_seconds) = match (limit.kind.as_str(), limit.unit, limit.number) {
        ("TOKENS_LIMIT" | "CREDIT_LIMIT", Some(3), Some(5)) => ("5-hour limit", 18_000),
        ("TOKENS_LIMIT" | "CREDIT_LIMIT", Some(6), Some(1)) => ("Weekly limit", 604_800),
        ("TOKENS_LIMIT" | "CREDIT_LIMIT", _, _) => ("Coding Plan limit", 0),
        ("TIME_LIMIT", _, _) => ("MCP limit", 0),
        _ => return None,
    };
    let percent = limit
        .percentage
        .filter(|value| value.is_finite() && *value >= 0.0)?;
    Some(Limit {
        id: format!("glm-{index}"),
        name: Some(name.into()),
        model: None,
        allowed: None,
        limit_reached: Some(percent >= 100.0),
        primary: Some(Window {
            used_percent: percent.ceil() as u32,
            window_seconds,
            resets_at: limit
                .next_reset_time
                .filter(|time| *time >= 1_000_000_000_000)
                .map(|time| time / 1000),
        }),
        secondary: None,
    })
}

fn start_limit(limit: Bucket) -> Option<Limit> {
    let window_seconds = limit
        .period_end
        .checked_sub(limit.period_start)?
        .try_into()
        .ok()?;
    let primary = if limit.total_units == 0 {
        None
    } else {
        let percent = (u128::from(limit.used_units) * 100).div_ceil(u128::from(limit.total_units));
        Some(Window {
            used_percent: percent.try_into().ok()?,
            window_seconds,
            resets_at: Some(limit.period_end),
        })
    };
    Some(Limit {
        id: limit.id,
        name: Some(limit.name),
        model: (limit.models.len() == 1).then(|| limit.models[0].clone()),
        allowed: Some(limit.available_units > 0),
        limit_reached: Some(limit.available_units == 0),
        primary,
        secondary: None,
    })
}

fn convert(input: Input) -> Option<Usage> {
    Some(match input {
        Input::Coding(limits) => Usage::Glm {
            plan: None,
            limits: limits
                .into_iter()
                .enumerate()
                .filter_map(coding_limit)
                .collect(),
        },
        Input::Start { plans, limits } => Usage::Glm {
            plan: (!plans.is_empty()).then(|| plans.join(", ")),
            limits: limits.into_iter().map(start_limit).collect::<Option<_>>()?,
        },
    })
}

fn main() -> ExitCode {
    ash_account_usage::run(convert)
}

#[cfg(test)]
mod tests;
