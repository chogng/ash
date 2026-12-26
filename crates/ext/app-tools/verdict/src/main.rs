//! One comparison per invocation. No conversation, workspace or provider access.
use serde_json::Value;
use std::io::Read;
use std::process::ExitCode;

fn main() -> ExitCode {
    if process_hardening::initialize().is_err() {
        return ExitCode::FAILURE;
    }
    let mut input = Vec::new();
    if std::io::stdin()
        .lock()
        .take(512 * 1024 + 1)
        .read_to_end(&mut input)
        .is_err()
        || input.len() > 512 * 1024
    {
        return ExitCode::FAILURE;
    }
    let Ok(request) = serde_json::from_slice::<Value>(&input) else {
        return ExitCode::FAILURE;
    };
    if request["version"] != 1 || !request["attempts"].is_array() {
        return ExitCode::FAILURE;
    }
    if validate_comparison_verdict(&request, &request["verdict"]) {
        println!("accepted");
    } else {
        println!("rejected");
    }
    ExitCode::SUCCESS
}

fn validate_comparison_verdict(evidence: &Value, verdict: &Value) -> bool {
    let attempts = evidence["attempts"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let completed = |number: &Value| {
        number.is_u64()
            && attempts
                .iter()
                .any(|attempt| attempt["number"] == *number && attempt["status"] == "completed")
    };
    let text = |value: &Value, limit| {
        value
            .as_str()
            .is_some_and(|text| !text.trim().is_empty() && text.encode_utf16().count() <= limit)
    };
    let decisions_valid = verdict.get("decisions").is_none_or(|decisions| {
        decisions.as_array().is_some_and(|decisions| {
            !decisions.is_empty()
                && decisions.len() <= 6
                && decisions.iter().all(|decision| {
                    text(&decision["topic"], 160)
                        && decision["options"].as_array().is_some_and(|options| {
                            let mut numbers = std::collections::BTreeSet::new();
                            options.iter().all(|option| {
                                completed(&option["attempt"])
                                    && numbers.insert(option["attempt"].as_u64())
                                    && text(&option["assessment"], 200)
                            }) && numbers.contains(&decision["recommended"].as_u64())
                                && decision["recommended"].is_u64()
                        })
                })
        })
    });
    evidence["role"] == "judge"
        && completed(&verdict["winner"])
        && decisions_valid
        && ["comparison", "validation", "quality", "solution"]
            .iter()
            .all(|key| text(&verdict[key], 1000))
}

#[cfg(test)]
mod tests;
