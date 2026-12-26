use super::*;
use serde_json::Value;
use serde_json::json;

#[tokio::test]
async fn dictation_policy_cannot_change_credential_bindings_or_budgets() {
    let program = DICTATION.selected().await.unwrap();
    let bytes = program.run(&[], 32 * 1024).await.unwrap();
    let export: Value = serde_json::from_slice(&bytes).unwrap();
    let policy = Dictation::parse(&bytes).unwrap();
    assert_eq!(
        policy
            .cloud(DictationCloudProvider::OpenAi)
            .protocol
            .connection_id(),
        "openai"
    );
    assert_eq!(
        policy
            .cloud(DictationCloudProvider::Xai)
            .protocol
            .connection_id(),
        "xai"
    );
    for (field, invalid) in [
        ("/version", json!(2)),
        ("/xai/protocol", json!("openai")),
        ("/openAi/protocol", json!("xai")),
        ("/openAi/model", json!(" ")),
        ("/codexLanguages", json!(["en", "en"])),
        ("/xai/languages", json!(["zh\n"])),
        ("/cleanup/maxOutputTokens", json!(8193)),
    ] {
        let mut changed = export.clone();
        *changed.pointer_mut(field).unwrap() = invalid;
        assert!(
            Dictation::parse(&serde_json::to_vec(&changed).unwrap()).is_err(),
            "{field}"
        );
    }
}

#[tokio::test]
async fn voice_policy_only_narrates_authorized_completed_summaries() {
    let labels = VoiceTaskLabels {
        queued: "queued".into(),
        running: "running".into(),
        waiting: "waiting".into(),
        completed: "done".into(),
        failed: "failed".into(),
        stopped: "stopped".into(),
        rejected: "rejected".into(),
    };
    let policy = Voice::current().await.unwrap();
    assert!(Arc::ptr_eq(&policy, &Voice::current().await.unwrap()));
    assert_eq!(
        policy.task_text(
            TurnStatus::WaitingForCapability,
            Some("private".into()),
            &labels
        ),
        "waiting"
    );
    assert_eq!(
        policy.task_text(TurnStatus::Completed, Some("ready".into()), &labels),
        "ready"
    );
    assert_eq!(
        policy.task_text(TurnStatus::Completed, None, &labels),
        "done"
    );
    assert_eq!(
        policy.queue_text(QueueStatus::Rejected, &labels).as_deref(),
        Some("failed")
    );
    assert_eq!(policy.queue_text(QueueStatus::Started, &labels), None);
    let text = policy.instructions("zh-CN", &json!({"recentSpeech":[]}), "Use proper names");
    assert!(text.contains("Respond in zh-CN."));
    assert!(text.ends_with("User voice instructions:\nUse proper names"));
}

#[tokio::test]
async fn voice_policy_rejects_excess_history_and_unknown_narration() {
    let program = VOICE.selected().await.unwrap();
    let bytes = program.run(&[], 32 * 1024).await.unwrap();
    let export: Value = serde_json::from_slice(&bytes).unwrap();
    for (field, invalid) in [
        ("/version", json!(0)),
        ("/recentSpeech", json!(17)),
        ("/speechBytes", json!(16385)),
        ("/recentTasks", json!(17)),
        ("/turns/created", json!("summary")),
        ("/queue/rejected", json!("untrusted text")),
    ] {
        let mut changed = export.clone();
        *changed.pointer_mut(field).unwrap() = invalid;
        assert!(
            Voice::parse(&serde_json::to_vec(&changed).unwrap()).is_err(),
            "{field}"
        );
    }
}
