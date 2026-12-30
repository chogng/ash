use super::*;
use ash_protocol::ModelStreamEvent;
use ash_protocol::ThreadItem;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

#[derive(Default)]
struct Updates(Mutex<String>);
impl core_api::ThreadUpdateSink for Updates {
    fn publish(&self, event: ash_protocol::ThreadUpdateEnvelope) {
        self.0
            .lock()
            .unwrap()
            .push_str(&serde_json::to_string(&event).unwrap());
    }
}

struct Drafts {
    attempts: AtomicUsize,
    correct: bool,
}

impl core_api::ModelService for Drafts {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        stream: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let attempt = self.attempts.fetch_add(1, Ordering::Relaxed);
            let open = |id, url| {
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(id).unwrap(),
                    name: ToolName::new(read::NAME).unwrap(),
                    arguments: json!({"url":url}),
                })
            };
            let input = serde_json::to_string(&request.input).unwrap();
            assert!(!input.contains("unsupported.example"));
            assert_eq!(
                input.matches("[Answer verification]").count(),
                usize::from(matches!(attempt, 2 | 4 | 5))
            );
            let item = match attempt {
                0 => open("index", GUIDE),
                // The model is still responsible for choosing the tool and getting approval.
                2 => open("details", LINK),
                4 if self.correct => ResponseItem::Text(format!("[Source]({FINAL})")),
                n if n <= 5 => {
                    let text = "[Guess](https://unsupported.example/bad)";
                    let sink = stream.unwrap();
                    if n == 1 {
                        sink.emit(ModelStreamEvent::TextDelta(text.into()))?;
                        ResponseItem::Text(text.into())
                    } else {
                        let message = ash_protocol::AssistantMessage {
                            id: "draft".into(),
                            text: text.into(),
                            phase: Some(ash_protocol::MessagePhase::FinalAnswer),
                            citations: None,
                        };
                        sink.emit(ModelStreamEvent::MessageStarted {
                            id: message.id.clone(),
                            phase: message.phase.clone(),
                        })?;
                        sink.emit(ModelStreamEvent::MessageDelta {
                            id: message.id.clone(),
                            text: text.into(),
                        })?;
                        sink.emit(ModelStreamEvent::MessageCompleted(message.clone()))?;
                        ResponseItem::Message(message)
                    }
                }
                _ => panic!("unbounded correction loop"),
            };
            Ok(ModelResponse {
                output: vec![item],
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_keeps_drafts_private_and_reuses_the_turn_budget_across_tool_calls() {
    for correct in [true, false] {
        let model = Arc::new(Drafts {
            attempts: AtomicUsize::new(0),
            correct,
        });
        let client = Arc::new(Pages::default());
        let updates = Arc::new(Updates::default());
        let mut approvals = 0;
        let state = drive_turn(
            Arc::new(Reader::new(client.clone())),
            model.clone(),
            "Read the guide, follow the link and cite the source.",
            SearchMode::Standard,
            updates.clone(),
            Duration::from_secs(10),
            |_| {
                approvals += 1;
                true
            },
        )
        .await;
        assert_eq!(
            model.attempts.load(Ordering::Relaxed),
            if correct { 5 } else { 6 }
        );
        assert_eq!(approvals, 3);
        assert_eq!(*client.0.lock().unwrap(), [GUIDE, LINK, FINAL]);
        let items = serde_json::to_string(&state.items).unwrap();
        assert!(!items.contains("unsupported.example") && !items.contains("[Answer verification]"));
        assert!(!updates.0.lock().unwrap().contains("unsupported.example"));
        let messages: Vec<_> = state
            .items
            .iter()
            .filter_map(|item| match item {
                ThreadItem::AgentMessage { text, .. } => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(messages.len(), 1);
        if correct {
            assert_eq!(messages[0], &format!("[Source]({FINAL})"));
        } else {
            assert!(messages[0].contains("couldn't verify"));
        }
    }
}

struct SemanticDrafts {
    mode: SearchMode,
    calls: AtomicUsize,
    malformed: bool,
}

impl core_api::ModelService for SemanticDrafts {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        stream: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let n = self.calls.fetch_add(1, Ordering::Relaxed);
            if n == 0 {
                assert_eq!(
                    request
                        .instructions
                        .as_deref()
                        .is_some_and(|text| text.contains("Deep search")),
                    self.mode == SearchMode::Deep,
                );
            }
            let input = serde_json::to_string(&request.input).unwrap();
            let item = if request.tools.is_empty() {
                assert!(!request.hosted_web_search && !request.parallel_tool_calls);
                assert_eq!(request.tool_choice, ash_protocol::ToolChoice::None);
                assert!(request.prompt_cache_key.is_none());
                assert_eq!(request.input.len(), 1);
                assert!(!input.contains("private query") && !input.contains("Answer verification"));
                assert!(input.contains("Read this passage."));
                let instructions = request.instructions.as_deref().unwrap();
                assert!(
                    !instructions.contains("private query")
                        && !instructions.contains("passage says")
                );
                assert_eq!(
                    instructions
                        .contains(ash_web_search_extension::verification::Audit::FORMAT_RETRY),
                    self.malformed && n == 3
                );
                let verdict = match n {
                    2 if self.malformed => {
                        // A review model has no authority to run tools.
                        return Ok(output(ResponseItem::ToolCall(ToolCall {
                            id: ToolCallId::new("blocked").unwrap(),
                            name: ToolName::new(read::NAME).unwrap(),
                            arguments: json!({"url":GUIDE}),
                        })));
                    }
                    3 if self.malformed => "broken internal review",
                    2 => {
                        assert!(input.contains("invented"));
                        r#"[{"id":1,"verdict":"contradicted","evidence":[1],"reason":"reviewer correction"}]"#
                    }
                    4 => {
                        assert!(!input.contains("invented"));
                        r#"[{"id":1,"verdict":"supported","evidence":[1]}]"#
                    }
                    _ => panic!("unbounded audit"),
                };
                stream
                    .unwrap()
                    .emit(ModelStreamEvent::TextDelta(verdict.into()))?;
                ResponseItem::Text(verdict.into())
            } else {
                match n {
                    0 => ResponseItem::ToolCall(ToolCall {
                        id: ToolCallId::new("source").unwrap(),
                        name: ToolName::new(read::NAME).unwrap(),
                        arguments: json!({"url":FINAL}),
                    }),
                    1 => {
                        let draft =
                            format!("The passage says something invented. [Source]({FINAL})");
                        stream
                            .unwrap()
                            .emit(ModelStreamEvent::TextDelta(draft.clone()))?;
                        ResponseItem::Text(draft)
                    }
                    3 => {
                        assert!(input.contains("Answer verification"));
                        assert!(input.contains("invented"));
                        assert!(input.contains("Read this passage."));
                        assert!(!input.contains("reviewer correction"));
                        assert!(
                            !request
                                .instructions
                                .as_deref()
                                .unwrap()
                                .contains("reviewer correction")
                        );
                        ResponseItem::Text(format!(
                            "It asks us to read this passage. [Source]({FINAL})"
                        ))
                    }
                    _ => panic!("unexpected generation"),
                }
            };
            Ok(output(item))
        })
    }
}

fn output(item: ResponseItem) -> ModelResponse {
    ModelResponse {
        output: vec![item],
        usage: Some(ash_protocol::ModelUsage {
            output_tokens: Some(10),
            ..Default::default()
        }),
        billing: None,
        stop_reason: ash_protocol::StopReason::Completed,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn semantic_checks_are_private_accounted_and_unable_to_invoke_tools() {
    for (mode, malformed) in [
        (SearchMode::Standard, false),
        (SearchMode::Deep, false),
        (SearchMode::Deep, true),
    ] {
        let model = Arc::new(SemanticDrafts {
            mode,
            calls: AtomicUsize::new(0),
            malformed,
        });
        let client = Arc::new(Pages::default());
        let updates = Arc::new(Updates::default());
        let state = drive_turn(
            Arc::new(Reader::new(client.clone())),
            model.clone(),
            "Read the source. This is a private query.",
            mode,
            updates.clone(),
            Duration::from_secs(12),
            |_| true,
        )
        .await;
        assert_eq!(*client.0.lock().unwrap(), [FINAL]);
        if mode == SearchMode::Standard {
            // A structurally valid citation does not spend an extra model call in standard mode.
            assert_eq!(model.calls.load(Ordering::Relaxed), 2);
            assert_eq!(state.usage.model_invocations, 2);
            assert!(
                serde_json::to_string(&state.items)
                    .unwrap()
                    .contains("invented")
            );
            continue;
        }
        let calls = if malformed { 4 } else { 5 };
        assert_eq!(model.calls.load(Ordering::Relaxed), calls);
        assert_eq!(state.usage.model_invocations, calls as u64);
        assert_eq!(state.usage.output_tokens.reported, calls as u64 * 10);
        let items = serde_json::to_string(&state.items).unwrap();
        let published = updates.0.lock().unwrap();
        for private in [
            "reviewer correction",
            "invented",
            "broken internal review",
            "blocked",
            "verdict",
        ] {
            assert!(
                !items.contains(private) && !published.contains(private),
                "{private}"
            );
        }
        assert!(items.contains(if malformed {
            "withheld"
        } else {
            "It asks us to read"
        }));
    }
}
