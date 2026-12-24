use crate::ModelUsageEvent;
use ash_protocol::ModelUsage;
use ash_protocol::ModelUsagePurpose;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;

#[test]
fn legacy_usage_preserves_unknown_identity_and_partial_reports() {
    let usage = ModelUsage {
        input_tokens: Some(17),
        ..Default::default()
    };
    let event = ThreadEvent::ModelUsageRecorded {
        thread_id: ThreadId::new("test").unwrap(),
        turn_id: TurnId::new("test").unwrap(),
        usage: Some(usage.clone()),
        input_estimate: None,
    };
    assert_eq!(
        ModelUsageEvent::from_conversation_event(&event, 45).unwrap(),
        Some(ModelUsageEvent {
            invocation_id: None,
            label: None,
            reference_cost: None,
            completed_at_ms: 45,
            purpose: ModelUsagePurpose::Conversation,
            provider: None,
            model: None,
            usage: Some(usage),
        })
    );
    assert!(ModelUsageEvent::from_conversation_event(&event, u128::MAX).is_err());
}

#[test]
fn unrelated_events_do_not_add_calls() {
    let event = ThreadEvent::ThreadCreated {
        thread_id: ThreadId::new("test").unwrap(),
        agent_id: None,
        origin: Default::default(),
        agent: None,
        session_id: ash_protocol::SessionId::new("test").unwrap(),
        title: String::new(),
        access: ash_protocol::SessionAccess::Profile,
        execution_target: None,
    };
    assert_eq!(
        ModelUsageEvent::from_conversation_event(&event, 0).unwrap(),
        None
    );
}
