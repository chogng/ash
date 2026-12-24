use super::*;
use ash_protocol::StopReason;
use core_api::ModelSelection;
use core_api::ModelService;

#[test]
fn titles_are_two_bounded_plain_lines() {
    assert_eq!(
        parse_title(" 检查构建配置\n已检查构建配置 "),
        Some(ActivityTitle {
            active: "检查构建配置".into(),
            completed: "已检查构建配置".into()
        })
    );
    for invalid in [
        "",
        "one",
        "one\n\ntwo",
        "a\nb\nc",
        "a\nb\tc",
        &format!("a\n{}", "x".repeat(49)),
    ] {
        assert_eq!(parse_title(invalid), None);
    }
}

#[test]
fn input_only_uses_public_context_and_requested_operation_hints() {
    let turn = TurnId::new("turn").unwrap();
    let id = ItemId::new("tool").unwrap();
    let items = [
        ThreadItem::AgentMessage {
            item_id: ItemId::new("message").unwrap(),
            turn_id: turn.clone(),
            text: "Verify build".into(),
            phase: Some(MessagePhase::Commentary),
            citations: None,
        },
        ThreadItem::Reasoning {
            item_id: ItemId::new("thought").unwrap(),
            turn_id: turn.clone(),
            text: "excluded".into(),
            state: Vec::new(),
        },
        ThreadItem::ToolCall {
            item_id: id.clone(),
            turn_id: turn.clone(),
            tool_call_id: ash_protocol::ToolCallId::new("call").unwrap(),
            name: ash_protocol::ToolName::new("shell-command").unwrap(),
            arguments_json: "excluded".into(),
            binding: None,
        },
    ];
    let ids = std::slice::from_ref(&id);
    let input = title_input(&items, &turn, ids, "zh-CN").unwrap();
    assert!(input.contains("Verify build") && input.contains("shell-command"));
    assert!(!input.contains("excluded"));
    assert!(title_input(&items, &TurnId::new("other").unwrap(), ids, "en").is_none());
    assert!(title_input(&items, &turn, &[], "en").is_none());
    assert!(title_input(&items, &turn, ids, "en\n").is_none());
}

#[tokio::test]
async fn activity_inference_is_tool_free_and_discards_cancelled_replies() {
    struct TitleModel;
    impl ModelService for TitleModel {
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            request: &'a ash_protocol::ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                assert!(request.tools.is_empty());
                assert_eq!(request.tool_choice, ash_protocol::ToolChoice::None);
                assert!(!request.parallel_tool_calls);
                assert_eq!(request.max_output_tokens, Some(160));
                Ok(ash_protocol::ModelResponse {
                    output: vec![ash_protocol::ResponseItem::Text(
                        "Checking files\nChecked files".into(),
                    )],
                    stop_reason: StopReason::Completed,
                    usage: None,
                    billing: None,
                })
            })
        }
    }
    let model = ModelRef::new(
        ash_protocol::ProviderId::new("provider").unwrap(),
        ash_protocol::ModelId::new("title").unwrap(),
    );
    let source = ash_async_utils::CancellationSource::new();
    let threads = crate::ThreadController::with_store(std::sync::Arc::new(
        crate::InMemoryThreadStore::default(),
    ));
    let thread_id = crate::tests::create_thread(&threads, "activity").await;
    let generate = async || {
        PreparedActivityTitle {
            thread_id: thread_id.clone(),
            conversation_model: model.clone(),
            input: "{}".into(),
        }
        .generate(
            &threads,
            &LightweightModelService::new(&TitleModel, model.clone(), None),
            &source.token(),
        )
        .await
        .unwrap()
    };
    assert_eq!(
        generate().await,
        Some(ActivityTitle {
            active: "Checking files".into(),
            completed: "Checked files".into()
        })
    );
    source.cancel();
    assert_eq!(generate().await, None);
}
