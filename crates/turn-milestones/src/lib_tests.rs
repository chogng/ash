use super::*;
use std::sync::Barrier;
use std::sync::mpsc;
use std::time::Duration;

fn binding(caller: ToolCallCaller) -> ToolCallBinding {
    ToolCallBinding {
        registry_incarnation: None,
        registry_generation: 1,
        definition_digest: "weather-v1".into(),
        source_chain: vec![ToolSourceProvenance::System {
            id: "weather".into(),
        }],
        activity: None,
        caller,
    }
}

#[test]
fn only_published_matches_count_and_each_turn_starts_fresh() {
    let (sender, receiver) = mpsc::channel();
    let watches = Arc::new(
        MilestoneWatches::new(move |event| sender.send(event).unwrap())
            .with_assistant_text(|candidate| candidate.text == "answer"),
    );
    let thread = ThreadId::new("thread").unwrap();
    let item = ItemId::new("item").unwrap();
    for id in ["first", "second"] {
        let turn_id = TurnId::new(id).unwrap();
        let start = Instant::now();
        let turn = watches.start(&thread, &turn_id, TurnKind::Coding);
        let candidate = |text| AssistantTextCandidate {
            text,
            item_id: &item,
            stream_id: None,
        };
        assert!(turn.match_assistant_text(candidate("ignored")).is_none());
        assert!(turn.match_assistant_text(candidate("answer")).is_some());
        assert!(receiver.try_recv().is_err());
        turn.match_assistant_text(candidate("answer"))
            .unwrap()
            .record();
        assert!(turn.match_assistant_text(candidate("answer")).is_none());
        let event = receiver.try_recv().unwrap();
        assert_eq!(event.thread_id, thread);
        assert_eq!(event.turn_id, turn_id);
        assert!(event.snapshot.cutoff.duration_since(start) >= event.snapshot.durations.elapsed());
        assert_eq!(
            event.source,
            MilestoneSource::AssistantText {
                item_id: item.clone(),
                stream_id: None
            }
        );
    }
}

#[test]
fn simultaneous_direct_calls_share_one_claim_and_leave_text_pending() {
    let (sender, receiver) = mpsc::channel();
    let watches = Arc::new(
        MilestoneWatches::new(move |event| sender.send(event).unwrap())
            .with_assistant_text(|_| true)
            .with_direct_tool_start(|name, sources| {
                name.as_str() == "weather"
                    && matches!(sources, [ToolSourceProvenance::System { id }] if id == "weather")
            }),
    );
    let turn = watches.start(
        &ThreadId::new("thread").unwrap(),
        &TurnId::new("turn").unwrap(),
        TurnKind::Coding,
    );
    let name = ToolName::new("weather").unwrap();
    let call_id = ToolCallId::new("call").unwrap();
    let nested = binding(ToolCallCaller::CodeMode {
        parent_tool_call_id: call_id.clone(),
        cell_id: "cell".into(),
        runtime_call_id: "nested".into(),
    });
    assert!(
        turn.match_direct_tool_start(&call_id, &name, &nested)
            .is_none()
    );
    let direct = binding(ToolCallCaller::Direct);
    assert!(
        turn.match_direct_tool_start(&call_id, &ToolName::new("other").unwrap(), &direct)
            .is_none()
    );
    let barrier = Barrier::new(2);
    let attempt = |id| {
        let invocation = turn.start_direct_call();
        let _review = invocation.path().measure(Work::AutoReview);
        let found = turn
            .match_direct_tool_start(&ToolCallId::new(id).unwrap(), &name, &direct)
            .unwrap();
        barrier.wait();
        found.record_direct(&invocation);
    };
    std::thread::scope(|scope| {
        scope.spawn(|| attempt("a"));
        attempt("b");
    });
    assert!(
        turn.match_direct_tool_start(&call_id, &name, &direct)
            .is_none()
    );
    let item_id = ItemId::new("item").unwrap();
    let text = |text| AssistantTextCandidate {
        text,
        item_id: &item_id,
        stream_id: None,
    };
    assert!(turn.match_assistant_text(text("")).is_none());
    turn.match_assistant_text(text("visible")).unwrap().record();
    let dispatch = receiver.try_recv().unwrap();
    assert!(matches!(
        dispatch.source,
        MilestoneSource::DirectToolStart { .. }
    ));
    assert!(dispatch.snapshot.durations.auto_review > Duration::ZERO);
    assert!(matches!(
        receiver.try_recv().unwrap().source,
        MilestoneSource::AssistantText { .. }
    ));
    assert!(receiver.try_recv().is_err());
}

#[test]
fn finishing_stops_active_work_and_rejects_late_matches() {
    let watches = Arc::new(
        MilestoneWatches::new(|_| panic!("late publication")).with_assistant_text(|_| true),
    );
    let thread = ThreadId::new("thread").unwrap();
    let id = TurnId::new("turn").unwrap();
    let item = ItemId::new("item").unwrap();
    let candidate = AssistantTextCandidate {
        text: "message",
        item_id: &item,
        stream_id: None,
    };
    let turn = watches.start(&thread, &id, TurnKind::Review);
    let _sampling = turn.path().measure(Work::Sampling);
    let matched = turn.match_assistant_text(candidate).unwrap();
    let snapshot = turn.finish().unwrap();
    matched.record();
    assert!(turn.finish().is_none());
    assert_eq!(snapshot.durations.sampling_requests, 1);
}

#[test]
fn dynamic_call_wait_is_tool_execution_and_is_excluded_from_agent_milestones() {
    let watches = Arc::new(
        MilestoneWatches::new(|_| panic!("model-free tool")).with_direct_tool_start(|_, _| true),
    );
    let turn = watches.start(
        &ThreadId::new("thread").unwrap(),
        &TurnId::new("turn").unwrap(),
        TurnKind::Tool,
    );
    let call = ash_protocol::DynamicToolCall {
        call_id: ToolCallId::new("call").unwrap(),
        name: ToolName::new("dynamic").unwrap(),
        definition_digest: "test".into(),
        arguments: Default::default(),
    };
    assert!(
        turn.match_direct_tool_start(&call.call_id, &call.name, &binding(ToolCallCaller::Direct))
            .is_none()
    );
    turn.interaction_started(None, &ash_protocol::AgentRequest::DynamicTool { call });
    turn.interaction_ended();
    let path = turn.finish().unwrap().durations;
    assert_eq!(path.user_wait, Duration::ZERO);
    assert!(path.tools > Duration::ZERO);
}
