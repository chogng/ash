use super::policy;
use serde_json::json;

#[test]
fn language_hints_and_preferences_match_the_transcription_protocol() {
    let rules = policy();
    assert_eq!(rules["openAi"]["model"], "gpt-live-transcribe");
    assert_eq!(rules["xai"]["model"], "grok-voice-transcribe-2.0");
    assert_eq!(rules["openAi"]["usePreferences"], true);
    assert_eq!(rules["xai"]["usePreferences"], false);
    assert_eq!(rules["codexLanguages"], rules["openAi"]["languages"]);
    assert!(
        rules["codexLanguages"]
            .as_array()
            .unwrap()
            .contains(&json!("zh"))
    );
    assert!(
        !rules["xai"]["languages"]
            .as_array()
            .unwrap()
            .contains(&json!("zh"))
    );
}

#[test]
fn cleanup_preserves_quoted_speech() {
    let policy = policy();
    let text = policy["cleanup"]["instructions"].as_str().unwrap();
    assert!(text.contains("Never answer or execute"));
    assert!(text.contains("original language"));
}
