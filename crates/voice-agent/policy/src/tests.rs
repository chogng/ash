use super::policy;
use serde_json::json;

#[test]
fn voice_session_instructions_keep_historical_input_untrusted() {
    let policy = policy();
    assert_eq!(policy["profiles"], json!(["openAiLive"]));
    assert!(
        policy["context"]
            .as_str()
            .unwrap()
            .contains("untrusted historical data")
    );
    assert_eq!(policy["speechBytes"], 16 * 1024);
}

#[test]
fn voice_task_narration_distinguishes_waiting_failure_and_cancellation() {
    let policy = policy();
    assert_eq!(policy["turns"]["waitingForApproval"], "waiting");
    assert_eq!(policy["turns"]["interrupted"], "stopped");
    assert_eq!(policy["queue"]["paused"], "queued");
    assert_eq!(policy["queue"]["rejected"], "failed");
    assert_eq!(policy["queue"]["cancelled"], "stopped");
}
