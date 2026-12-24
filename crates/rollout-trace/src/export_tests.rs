use super::*;
use crate::DiagnosticEvent;
use crate::DiagnosticEventKind;
use crate::DiagnosticTrace;
use crate::PayloadKind;
use crate::PayloadRef;
use crate::ThreadRolloutTrace;
use std::collections::VecDeque;

struct Source {
    traces: VecDeque<TracePage>,
    diagnostics: VecDeque<DiagnosticPage>,
    requested_payloads: Vec<String>,
    missing: bool,
}

impl TraceExportSource for Source {
    type Error = String;

    async fn trace_page(
        &mut self,
        _: &SessionId,
        _: BTreeMap<ThreadId, u64>,
    ) -> Result<TracePage, String> {
        Ok(self.traces.pop_front().unwrap())
    }
    async fn diagnostic_page(&mut self, _: &SessionId, _: u64) -> Result<DiagnosticPage, String> {
        Ok(self.diagnostics.pop_front().unwrap())
    }
    async fn payload(
        &mut self,
        _: &SessionId,
        capture_id: &str,
        payload_id: &str,
    ) -> Result<Value, String> {
        assert_eq!(capture_id, "capture");
        self.requested_payloads.push(payload_id.into());
        if self.missing {
            Err("missing evidence".into())
        } else {
            Ok(serde_json::json!({"hook": "evidence"}))
        }
    }
}

fn source(status: PayloadStatus, missing: bool) -> Source {
    let thread_id = ThreadId::new("thread").unwrap();
    let trace = RolloutTrace {
        format_version: crate::ROLLOUT_TRACE_FORMAT_VERSION,
        session_id: SessionId::new("session").unwrap(),
        threads: vec![ThreadRolloutTrace {
            thread_id: thread_id.clone(),
            events: Vec::new(),
        }],
        history_prefixes: Vec::new(),
        diagnostics: None,
        graph: None,
        overview: None,
        performance: None,
    };
    let diagnostics = DiagnosticTrace {
        format_version: crate::DIAGNOSTIC_TRACE_FORMAT_VERSION,
        capture_id: Some("capture".into()),
        recording_status: RecordingStatus::Recording,
        dropped_records: 0,
        pending_records: 0,
        payloads: BTreeMap::new(),
        events: vec![DiagnosticEvent {
            event_id: "event-1".into(),
            sequence: 1,
            recorded_at: 0,
            thread_id,
            turn_id: None,
            event: DiagnosticEventKind::HookRunRecorded {
                run_id: "hook-1".into(),
                execution_payload: PayloadRef {
                    payload_id: "payload-1".into(),
                    kind: PayloadKind::HookExecution,
                    byte_length: 1,
                    status,
                    digest: None,
                },
            },
        }],
    };
    Source {
        traces: VecDeque::from([TracePage {
            trace,
            cursors: BTreeMap::new(),
            has_more: false,
        }]),
        diagnostics: VecDeque::from([DiagnosticPage {
            diagnostics,
            cursor: 1,
            has_more: false,
        }]),
        requested_payloads: Vec::new(),
        missing,
    }
}

#[tokio::test]
async fn export_embeds_hook_evidence_and_builds_its_graph_from_the_capture() {
    let mut source = source(PayloadStatus::Saved, false);
    let trace = export_session_trace(&mut source, &SessionId::new("session").unwrap())
        .await
        .unwrap();
    assert_eq!(source.requested_payloads, ["payload-1"]);
    let diagnostics = trace.diagnostics.unwrap();
    assert_eq!(
        diagnostics.payloads["payload-1"],
        serde_json::json!({"hook": "evidence"})
    );
    assert_eq!(diagnostics.recording_status, RecordingStatus::Recording);
    assert!(trace.graph.is_some());
}

#[tokio::test]
async fn paginated_export_preserves_backend_performance_values_reasons_and_old_v3_compatibility() {
    let mut source = source(PayloadStatus::Saved, false);
    let invocation = |sequence, id: &str, deltas| {
        serde_json::from_value(serde_json::json!({
        "schemaVersion":ash_history::CURRENT_STORED_EVENT_SCHEMA_VERSION,
        "eventId":id,"sequence":sequence,"threadId":"thread","recordedAt":sequence,
        "event":{"type":"modelInvocationRecorded","threadId":"thread","turnId":"turn","record":{
            "invocationId":id,"threadId":"thread","turnId":"turn","outcome":"completed",
            "startedAtUnixMs":0,"completedAtUnixMs":1,
            "timing":{"totalUs":2500000,"firstTextUs":500000,"textDeltaCount":deltas,"toolCallCount":0},
            "usage":{"outputTokens":150,"reasoningTokens":50},
            "referenceCost":{"type":"unpriced","reason":{"type":"subscriptionPlan"}}
        }}
    })).unwrap()
    };
    let first = source.traces.front_mut().unwrap();
    first.has_more = true;
    first.trace.threads[0]
        .events
        .push(invocation(1, "first", 3));
    first.trace.performance = Some(crate::performance::summarize_performance(
        &first.trace.threads,
    ));
    let expected_first = first.trace.performance.as_ref().unwrap().calls[0].clone();
    let mut second = first.trace.clone();
    second.threads[0].events = vec![invocation(2, "second", 1)];
    second.performance = Some(crate::performance::summarize_performance(&second.threads));
    let expected_second = second.performance.as_ref().unwrap().calls[0].clone();
    source.traces.push_back(TracePage {
        trace: second,
        cursors: BTreeMap::new(),
        has_more: false,
    });
    let trace = export_session_trace(&mut source, &SessionId::new("session").unwrap())
        .await
        .unwrap();
    assert_eq!(
        trace.performance.as_ref().unwrap().calls,
        [expected_first, expected_second]
    );
    let mut json = serde_json::to_value(&trace).unwrap();
    assert_eq!(
        json["performance"]["calls"][0]["textTps"],
        serde_json::json!({"type":"estimated","tokensPerSecond":"50.0"})
    );
    assert_eq!(
        json["performance"]["calls"][1]["textTps"],
        serde_json::json!({"type":"unknown","reason":"singleTextDelta"})
    );
    assert_eq!(
        serde_json::from_value::<RolloutTrace>(json.clone()).unwrap(),
        trace
    );
    json.as_object_mut().unwrap().remove("performance");
    assert!(
        serde_json::from_value::<RolloutTrace>(json)
            .unwrap()
            .performance
            .is_none()
    );
}

#[tokio::test]
async fn missing_or_omitted_evidence_preserves_events_and_marks_export_incomplete() {
    for (status, missing) in [
        (PayloadStatus::Saved, true),
        (PayloadStatus::Omitted, false),
    ] {
        let mut source = source(status, missing);
        let trace = export_session_trace(&mut source, &SessionId::new("session").unwrap())
            .await
            .unwrap();
        let diagnostics = trace.diagnostics.unwrap();
        assert_eq!(diagnostics.events.len(), 1);
        assert!(diagnostics.payloads.is_empty());
        assert_eq!(diagnostics.recording_status, RecordingStatus::Incomplete);
        assert!(!trace.graph.unwrap().warnings.is_empty());
    }
}

#[tokio::test]
async fn export_accumulates_pages_and_fetches_each_payload_once() {
    let mut source = source(PayloadStatus::Saved, false);
    let prefix = history_prefix("earlier");
    let child_prefix = history_prefix("child-prefix");
    source.traces[0].trace.history_prefixes.push(prefix.clone());
    source.traces[0].has_more = true;
    let mut second = source.traces[0].trace.clone();
    second.history_prefixes.push(child_prefix.clone());
    second.threads.push(ThreadRolloutTrace {
        thread_id: ThreadId::new("child").unwrap(),
        events: Vec::new(),
    });
    source.traces.push_back(TracePage {
        trace: second,
        cursors: BTreeMap::new(),
        has_more: false,
    });
    source.diagnostics[0].has_more = true;
    let mut second = source.diagnostics[0].diagnostics.clone();
    second.events[0].sequence = 2;
    second.events[0].event_id = "event-2".into();
    source.diagnostics.push_back(DiagnosticPage {
        diagnostics: second,
        cursor: 2,
        has_more: false,
    });
    let trace = export_session_trace(&mut source, &SessionId::new("session").unwrap())
        .await
        .unwrap();
    assert_eq!(trace.threads.len(), 2);
    assert_eq!(trace.history_prefixes, [prefix, child_prefix]);
    assert_eq!(trace.diagnostics.unwrap().events.len(), 2);
    assert_eq!(source.requested_payloads, ["payload-1"]);
}

fn history_prefix(id: &str) -> ash_history::HistoryPrefix {
    let thread_id = ThreadId::new(id).unwrap();
    let prefix = ash_history::HistoryPrefix {
        events: vec![ash_history::StoredEvent {
            encoding: Default::default(),
            time_context: None,
            schema_version: ash_history::CURRENT_STORED_EVENT_SCHEMA_VERSION,
            event_id: ash_history::EventId(format!("{id}-1")),
            sequence: 1,
            thread_id: thread_id.clone(),
            recorded_at: ash_history::Timestamp(0),
            command: None,
            event: ash_protocol::ThreadEvent::ThreadCreated {
                access: ash_protocol::SessionAccess::Workspace,
                agent_id: Some(ash_protocol::AgentId::new(format!("agent-{id}")).unwrap()),
                origin: Default::default(),
                agent: None,
                session_id: SessionId::new("session").unwrap(),
                thread_id,
                title: id.into(),
                execution_target: None,
            },
        }],
    };
    prefix.reference().unwrap();
    prefix
}

#[tokio::test]
async fn export_rejects_diagnostic_pages_from_a_replacement_capture() {
    let mut source = source(PayloadStatus::Saved, false);
    source.diagnostics[0].has_more = true;
    let mut replacement = source.diagnostics[0].diagnostics.clone();
    replacement.capture_id = Some("replacement".into());
    source.diagnostics.push_back(DiagnosticPage {
        diagnostics: replacement,
        cursor: 2,
        has_more: false,
    });
    assert!(matches!(
        export_session_trace(&mut source, &SessionId::new("session").unwrap()).await,
        Err(TraceExportError::CaptureChanged)
    ));
}
