//! ChatGPT reports absolute reset times and separate server decisions for each model family.
use ash_account_usage::Credits;
use ash_account_usage::Limit;
use ash_account_usage::Usage;
use ash_account_usage::Window;
use serde::Deserialize;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    plan: String,
    limits: Vec<Limit<ReportedWindow>>,
    credits: Option<Credits>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReportedWindow {
    used_percent: u32,
    window_seconds: u32,
    resets_at: u64,
}

fn window(value: ReportedWindow) -> Window {
    Window {
        used_percent: value.used_percent,
        window_seconds: value.window_seconds,
        resets_at: Some(value.resets_at),
    }
}

fn convert(input: Input) -> Usage {
    Usage::ChatGpt {
        plan: input.plan,
        credits: input.credits,
        limits: input
            .limits
            .into_iter()
            .map(|limit| Limit {
                id: limit.id,
                name: limit.name,
                model: limit.model,
                allowed: limit.allowed,
                limit_reached: limit.limit_reached,
                primary: limit.primary.map(window),
                secondary: limit.secondary.map(window),
            })
            .collect(),
    }
}

fn main() -> ExitCode {
    ash_account_usage::run(|input| Some(convert(input)))
}

#[cfg(test)]
mod tests;
