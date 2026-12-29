use super::*;

#[test]
fn important_messages_require_nonempty_text_in_the_current_conversation() {
    assert_eq!(
        message_text(&json!({"message":"  Ready  "})).unwrap(),
        "Ready"
    );
    for invalid in [
        json!({}),
        json!({"message":"  "}),
        json!({"message":"a","recipient":"other"}),
    ] {
        assert!(message_text(&invalid).is_err());
    }
}

#[test]
fn choice_accepts_short_labels_and_rejects_ambiguous_or_unbounded_input() {
    assert!(
        Choice::parse(&json!({"question":"简报采用哪种布局？","options":["列表","摘要"]})).is_ok()
    );
    for options in [
        json!(["only"]),
        json!(["a", "a"]),
        json!(["a", " b"]),
        json!(["a", ""]),
        json!(["a", "b", "c", "d", "e"]),
        json!(["a", "x".repeat(61)]),
    ] {
        assert!(Choice::parse(&json!({"question":"Which?", "options":options})).is_err());
    }
    for question in ["", " ", "a\nb", &"x".repeat(241)] {
        assert!(Choice::parse(&json!({"question":question, "options":["a","b"]})).is_err());
    }
    assert!(Choice::parse(&json!({"question":"Which?","options":["a","b"],"id":"other"})).is_err());
}

#[test]
fn answers_are_scoped_to_the_question_and_cancel_is_distinct() {
    use ash_protocol::InteractionCancelReason;
    use ash_protocol::RequestUserInputResponse;
    use ash_protocol::UserInputAnswer;
    let response = |value: &str| {
        ToolUserInputOutcome::Answered(RequestUserInputResponse {
            answers: [(
                CHOICE.to_string(),
                UserInputAnswer {
                    value: value.to_string(),
                },
            )]
            .into(),
        })
    };
    let q = Choice::parse(&json!({"question":"Which?", "options":["A","B"]})).unwrap();
    assert_eq!(answer(&q, response("B")).unwrap(), json!({"answer":"B"}));
    assert!(answer(&q, response("C")).is_err());
    assert_eq!(
        answer(
            &q,
            ToolUserInputOutcome::Cancelled(InteractionCancelReason::UserCancelled)
        )
        .unwrap(),
        json!({"cancelled":true})
    );
    let text = Choice::parse(&json!({"question":"What name?", "options":[]})).unwrap();
    assert!(text.allow_free_form);
    assert_eq!(
        answer(&text, response("Jade")).unwrap(),
        json!({"answer":"Jade"})
    );
    assert!(answer(&text, response(" ")).is_err());
}

#[tokio::test]
async fn async_choice_commits_a_typed_request_without_waiting_on_the_interaction_port() {
    let mut call = ToolCall {
        id: ash_protocol::ToolCallId::new("choice-1").unwrap(),
        name: ToolName::new(ASYNC_NAME).unwrap(),
        arguments: json!({"question":"Which?","options":[
            {"label":"A","description":"Preview","preview":{"kind":"markdown","value":"**A**"}},
            "B"
        ]}),
    };
    let port = ash_core::test_support::TestToolPort;
    let ToolExecutionOutput::Success(result) = ask(&call, &port).await.unwrap() else {
        panic!()
    };
    let receipt: Value = serde_json::from_str(&result).unwrap();
    assert_eq!(receipt["accepted"], true);
    assert_eq!(receipt["id"], "choice-1");
    assert!(receipt.get("answer").is_none());
    let request: RequestUserInput = serde_json::from_value(receipt["request"].clone()).unwrap();
    assert_eq!(request.questions, [Choice::parse(&call.arguments).unwrap()]);
    call.name = ToolName::new(NAME).unwrap();
    assert!(ask(&call, &port).await.is_err());
    for invalid in [
        json!({"kind":"../bad","value":"A"}),
        json!({"kind":"markdown","value":"x".repeat(1025)}),
        json!({"kind":"markdown","value":"A","url":"external"}),
    ] {
        call.arguments["options"][0]["preview"] = invalid;
        assert!(Choice::parse(&call.arguments).is_err());
    }
}
