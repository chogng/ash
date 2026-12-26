//! Only the trusted host selects a validator. A validator can accept or reject
//! a single candidate, never supply a replacement verdict or access a thread.
use super::development_publication::invalid;
use super::extension_binary::ExtensionBinary;
use ash_async_utils::CancellationToken;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use std::time::Duration;

static PROGRAM: ExtensionBinary = ExtensionBinary::new("ash-app-tools-verdict");

fn request(evidence: &Value, verdict: &Value) -> Vec<u8> {
    // Exclude the actual answers, paths, instructions and other turn contents.
    let attempts: Vec<_> = evidence["evidence"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|item| json!({"number": item["number"].as_u64(), "status": item["status"].as_str()}))
        .collect();
    json!({"version":1, "role":evidence["role"], "attempts":attempts, "verdict":verdict})
        .to_string()
        .into_bytes()
}

pub(super) async fn validate(
    evidence: &Value,
    verdict: &Value,
    cancellation: &CancellationToken,
) -> Result<(), CoreError> {
    let validate = async {
        let program = PROGRAM.selected().await?;
        let output = program.run(&request(evidence, verdict), 9).await?;
        match output.as_slice() {
            b"accepted\n" => Ok(true),
            b"rejected\n" => Ok(false),
            _ => Err(invalid()),
        }
    };
    tokio::select! {
        biased;
        signal = cancellation.cancelled() => Err(CoreError::Cancelled(signal.reason().to_string())),
        result = tokio::time::timeout(Duration::from_secs(5), validate) => match result {
            Ok(Ok(true)) => Ok(()),
            Ok(Ok(false)) => Err(CoreError::Policy("invalid verdict for this comparison Judge turn".into())),
            Ok(Err(_)) | Err(_) => Err(CoreError::Execution("comparison verdict validator unavailable".into())),
        }
    }
}
