use super::*;
use crate::Message;
use crate::ReasoningEffort;

#[test]
fn hosted_web_search_is_not_a_function_and_survives_token_preflight() {
    let mut request = ModelRequest::text("Look it up");
    request.hosted_web_search = true;
    for endpoint in [
        ApiEndpoint::OpenAiResponses,
        ApiEndpoint::ChatGptResponses,
        ApiEndpoint::ChatGptPlanResponses,
    ] {
        let body = build_request(endpoint, "test", &request).unwrap();
        assert_eq!(body["tools"], json!([{"type": "web_search"}]));
        assert_eq!(body["tool_choice"], "auto");
    }
    request.tools.push(ToolDefinition {
        name: ToolName::new("read_file").unwrap(),
        parameters: json!({"type":"object"}),
        description: "Read a file".into(),
        strict: false,
    });
    let body = build_count_request("test", &request).unwrap();
    assert_eq!(body["tools"][0]["name"], "read_file");
    assert_eq!(body["tools"][1], json!({"type":"web_search"}));
    let plan = build_request(ApiEndpoint::ChatGptPlanResponses, "test", &request).unwrap();
    assert_eq!(plan["tools"], json!([{"type":"web_search"}]));
    assert_eq!(plan["input"][0]["type"], "additional_tools");
    assert_eq!(plan["input"][0]["tools"], json!([body["tools"][0]]));
    request.tool_choice = ToolChoice::None;
    assert!(build_request(ApiEndpoint::OpenAiResponses, "test", &request).is_err());
    request.tool_choice = ToolChoice::Auto;
    request.tools[0].name = ToolName::new("web_search").unwrap();
    assert!(build_request(ApiEndpoint::OpenAiResponses, "test", &request).is_err());
}

#[test]
fn hosted_web_search_stream_keeps_sources_without_dispatching_a_local_call() {
    let mut decoder = ResponsesEventDecoder::new();
    let search = json!({"type":"web_search_call", "id":"ws_1", "status":"completed",
        "action":{"type":"search","query":"test"}});
    let message = json!({"type":"message","id":"m1","content":[{
        "type":"output_text","text":"Answer","annotations":[
            {"type":"url_citation","url":"https://example.org/page"}
        ]
    }]});
    for (index, item) in [search, message].into_iter().enumerate() {
        decoder
            .decode_json(
                &json!({"type":"response.output_item.done","output_index":index,"item":item}),
            )
            .unwrap();
    }
    decoder
        .decode_json(&json!({"type":"response.completed","response":{"status":"completed"}}))
        .unwrap();
    let result = parse_response(decoder.finish_response().unwrap()).unwrap();
    let [OutputItem::Message(message)] = result.output.as_slice() else {
        panic!("expected only an assistant message");
    };
    assert_eq!(
        message.citations.as_deref(),
        Some(
            [ash_protocol::ResponseCitation::Web {
                url: "https://example.org/page".into(),
                title: "https://example.org/page".into(),
            }]
            .as_slice()
        )
    );
}

#[test]
fn compatible_apis_encode_the_same_levels_in_protocol_specific_fields() {
    let mut request = ModelRequest::text("hello");
    let chat = super::super::chat_completions::build_request;
    assert!(
        chat("test", &request)
            .unwrap()
            .get("reasoning_effort")
            .is_none()
    );
    for (effort, wire) in [
        (ReasoningEffort::None, "none"),
        (ReasoningEffort::Minimal, "minimal"),
        (ReasoningEffort::Low, "low"),
        (ReasoningEffort::Medium, "medium"),
        (ReasoningEffort::High, "high"),
        (ReasoningEffort::ExtraHigh, "xhigh"),
        (ReasoningEffort::Max, "max"),
    ] {
        request.reasoning = Some(crate::ReasoningConfig {
            effort,
            summary: false,
        });
        let body = chat("test", &request).unwrap();
        assert_eq!(body["reasoning_effort"], wire);
        assert!(body.get("reasoning").is_none());
        for endpoint in [ApiEndpoint::OpenAiResponses, ApiEndpoint::ChatGptResponses] {
            let body = build_request(endpoint, "test", &request).unwrap();
            assert_eq!(body["reasoning"], json!({"effort":wire}));
            assert!(body.get("reasoning_effort").is_none());
        }
    }
}

#[test]
fn chatgpt_subscription_omits_temperature_for_review_and_chat() {
    let mut request = ModelRequest::text("review");
    for (model, temperature) in [("codex-auto-review", 0.0), ("gpt-6-astra", 0.5)] {
        request.temperature = Some(temperature);
        let body = build_request(ApiEndpoint::ChatGptResponses, model, &request).unwrap();
        assert!(body.get("temperature").is_none());
    }
}

#[test]
fn other_responses_endpoints_keep_their_temperature_contracts() {
    let mut request = ModelRequest::text("hello");
    request.temperature = Some(0.5);
    for endpoint in [
        ApiEndpoint::OpenAiResponses,
        ApiEndpoint::XaiSubscriptionResponses,
    ] {
        let body = build_request(endpoint, "test", &request).unwrap();
        assert_eq!(body["temperature"], 0.5);
    }
    assert!(matches!(
        build_request(ApiEndpoint::ChatGptPlanResponses, "test", &request),
        Err(ApiError::InvalidRequest(message)) if message.contains("temperature")
    ));
}

#[test]
fn persistent_uses_the_connection_contract_and_never_sends_a_literal_preset() {
    let mut request = ModelRequest::text("hello");
    request.reasoning = Some(crate::ReasoningConfig {
        effort: ReasoningEffort::Persistent,
        summary: false,
    });
    let model = "gpt-6.3-astra";
    let public = build_request(ApiEndpoint::OpenAiResponses, model, &request).unwrap();
    assert_eq!(
        public["reasoning"],
        json!({"experimental":{"persistent":{"deadline":"24h"}}})
    );
    assert_eq!(public["tools"], json!([{"type":"clock"}]));
    let subscription = build_request(ApiEndpoint::ChatGptResponses, model, &request).unwrap();
    assert_eq!(subscription["reasoning"], json!({"effort":"disabled"}));
    assert!(subscription.get("tools").is_none());
    assert!(build_request(ApiEndpoint::XaiSubscriptionResponses, model, &request).is_err());
    assert!(super::super::chat_completions::build_request(model, &request).is_err());
    request.reasoning.as_mut().unwrap().effort = ReasoningEffort::Ultra;
    assert!(build_request(ApiEndpoint::OpenAiResponses, model, &request).is_err());
}

#[test]
fn completed_response_preserves_safe_web_citations_from_all_text_parts() {
    let source = json!({
        "type": "url_citation", "url": "https://example.test/docs",
        "title": "Documentation", "start_index": 0, "end_index": 5
    });
    let item = json!({
        "type":"message", "id":"msg1", "role":"assistant",
        "content": [
            {"type":"output_text", "text":"First", "annotations":[source]},
            {"type":"output_text", "text":" and second", "annotations":[source,
                {"type":"url_citation", "url":"https://example.test/second", "title":"Second"},
                {"type":"url_citation", "url":"javascript:alert(1)", "title":"Invalid"},
                {"type":"url_citation", "url":"https://name:secret@example.test", "title":"Invalid"},
                {"type":"file_citation", "file_id":"file1", "filename":"example.rs"}
            ]}
        ]
    });
    let mut events = ResponsesEventDecoder::new();
    events
        .decode_json(&json!({
            "type":"response.output_item.done", "output_index":0, "item":item
        }))
        .unwrap();
    events
        .decode_json(&json!({
            "type":"response.completed", "response":{"status":"completed"}
        }))
        .unwrap();
    let response = parse_response(events.finish_response().unwrap()).unwrap();
    let [OutputItem::Message(message)] = response.output.as_slice() else {
        panic!("expected the completed assistant message");
    };
    assert_eq!(message.text, "First and second");
    assert_eq!(
        message.citations.as_ref().unwrap(),
        &[
            ash_protocol::ResponseCitation::Web {
                url: "https://example.test/docs".into(),
                title: "Documentation".into()
            },
            ash_protocol::ResponseCitation::Web {
                url: "https://example.test/second".into(),
                title: "Second".into()
            },
        ]
    );
}

#[test]
fn reasoning_replay_estimates_partition_usage_and_preserve_effective_context() {
    let response = parse_response(json!({
        "status": "completed",
        "reasoning": {"context": "all_turns"},
        "output": [
            {"type": "reasoning", "id": "r1", "encrypted_content": "first", "summary": []},
            {"type": "reasoning", "id": "r2", "encrypted_content": "second", "summary": []}
        ],
        "usage": {"input_tokens": 900, "output_tokens": 11, "output_tokens_details": {"reasoning_tokens": 11}}
    })).unwrap();
    let states = response
        .output
        .iter()
        .filter_map(|item| match item {
            OutputItem::ReasoningState(state) => Some(state),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(states.len(), 2);
    assert_eq!(
        states
            .iter()
            .map(|state| state.token_estimate.unwrap())
            .sum::<u64>(),
        11
    );
    assert!(
        states
            .iter()
            .all(|state| state.context == Some(ash_protocol::ReasoningReplayContext::AllTurns))
    );

    let mut request = ModelRequest::text("continue");
    request.input.splice(
        0..0,
        states
            .iter()
            .map(|state| InputItem::Reasoning((*state).clone())),
    );
    let body = build_count_request("test", &request).unwrap();
    for (wire, state) in body["input"].as_array().unwrap().iter().zip(states) {
        // Accounting metadata is local. Both preflight and invocation replay only the wire item.
        assert_eq!(wire, &state.item);
        assert!(wire.get("tokenEstimate").is_none());
    }
    assert_eq!(response.usage.unwrap().input_tokens, Some(900));
}

#[test]
fn reasoning_replay_does_not_guess_a_missing_effective_mode_or_usage() {
    for (wire, expected) in [
        (
            json!("current_turn"),
            Some(ash_protocol::ReasoningReplayContext::CurrentTurn),
        ),
        (json!("auto"), None),
        (Value::Null, None),
    ] {
        let response = parse_response(json!({
            "status": "completed", "reasoning": {"context": wire},
            "output": [{"type": "reasoning", "encrypted_content": "opaque", "summary": []}]
        }))
        .unwrap();
        let OutputItem::ReasoningState(state) = &response.output[0] else {
            panic!("expected replay state")
        };
        assert_eq!(state.context, expected);
        assert_eq!(state.token_estimate, None);
    }
}

#[test]
fn responses_encode_explicit_verbosity_and_summary_without_enabling_effort() {
    let mut request = ModelRequest::text("hello");
    request.verbosity = Some(ash_protocol::ModelVerbosity::High);
    request.reasoning_summary = Some(ash_protocol::ModelReasoningSummary::Detailed);
    for endpoint in [ApiEndpoint::OpenAiResponses, ApiEndpoint::ChatGptResponses] {
        let body = build_request(endpoint, "test", &request).unwrap();
        assert_eq!(body["text"], json!({"verbosity":"high"}));
        assert_eq!(body["reasoning"], json!({"summary":"detailed"}));
        request.reasoning = Some(crate::ReasoningConfig {
            effort: ReasoningEffort::Low,
            summary: true,
        });
        request.reasoning_summary = Some(ash_protocol::ModelReasoningSummary::None);
        let body = build_request(endpoint, "test", &request).unwrap();
        assert_eq!(body["reasoning"], json!({"effort":"low"}));
        request.reasoning = None;
        request.reasoning_summary = Some(ash_protocol::ModelReasoningSummary::Detailed);
    }
    assert!(super::super::chat_completions::build_request("test", &request).is_err());
}

#[test]
fn priority_service_tier_preserves_its_id_and_is_omitted_from_token_counting() {
    let mut request = ModelRequest::text("hello");
    for (endpoint, tier) in [
        (ApiEndpoint::OpenAiResponses, "priority"),
        (ApiEndpoint::ChatGptResponses, "priority"),
    ] {
        request.service_tier = Some("priority".into());
        let body = build_request(endpoint, "gpt-6-astra", &request).unwrap();
        assert_eq!(body["service_tier"], tier);
        assert!(
            build_count_request("gpt-6-astra", &request)
                .unwrap()
                .get("service_tier")
                .is_none()
        );
        request.service_tier = Some("default".into());
        let body = build_request(endpoint, "gpt-6-astra", &request).unwrap();
        if endpoint == ApiEndpoint::OpenAiResponses {
            assert_eq!(body["service_tier"], "default");
        } else {
            assert!(body.get("service_tier").is_none());
        }
    }
    request.service_tier = Some("priority".into());
    assert_eq!(
        build_request(ApiEndpoint::OpenAiResponses, "grok-4.7", &request).unwrap()["service_tier"],
        "priority"
    );
    assert!(
        build_count_request("grok-4.7", &request)
            .unwrap()
            .get("service_tier")
            .is_none()
    );
}

#[test]
fn xai_replays_complete_encrypted_reasoning_and_requests_it_without_a_summary() {
    let item = json!({"id":"reasoning-1","type":"reasoning","summary":[],"encrypted_content":"opaque-ciphertext","provider_extension":{"revision":2}});
    let mut events = ResponsesEventDecoder::new();
    events
        .decode_json(&json!({"type":"response.output_item.done","output_index":0,"item":item}))
        .unwrap();
    events
        .decode_json(
            &json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
        )
        .unwrap();
    let response = parse_response(events.finish_response().unwrap()).unwrap();
    let OutputItem::ReasoningState(state) = &response.output[0] else {
        panic!("missing encrypted reasoning");
    };
    let mut request = ModelRequest::text("continue");
    request.input.insert(0, InputItem::Reasoning(state.clone()));
    let body = build_request(ApiEndpoint::XaiSubscriptionResponses, "grok-test", &request).unwrap();
    assert_eq!(body["input"][0], item);
    assert_eq!(body["store"], false);
    assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));
    assert!(body.get("reasoning").is_none());
}

#[test]
fn codex_usage_attribution_exclusion_is_backend_specific_and_additive() {
    let request = ModelRequest::text("hello");
    let target = ResolvedApiTarget::new(
        "https://chatgpt.com/backend-api/codex",
        vec![ash_http_client::HttpHeader::new(
            "x-codex-exclude",
            "example",
        )],
        ash_client::RequestBinding::new(
            ash_client::RequestPurpose::Model,
            ash_client::RequestIdentity::Anonymous,
        ),
    );
    let excluded = |endpoint: ApiEndpoint| {
        endpoint
            .headers(&target, "gpt-test", &request)
            .unwrap()
            .into_iter()
            .find(|header| header.name().eq_ignore_ascii_case("x-codex-exclude"))
            .unwrap()
            .value()
            .to_owned()
    };
    assert_eq!(
        excluded(ApiEndpoint::ChatGptResponses),
        "example,usage.attribution"
    );
    assert_eq!(excluded(ApiEndpoint::OpenAiResponses), "example");
    assert_eq!(excluded(ApiEndpoint::ChatGptPlanResponses), "example");
    assert_eq!(excluded(ApiEndpoint::XaiSubscriptionResponses), "example");
}

#[test]
fn xai_requests_use_conversation_affinity_and_fresh_request_ids() {
    let mut request = ModelRequest::text("hello");
    request.prompt_cache_key = Some("ash-thread-1".into());
    let target = ResolvedApiTarget::new(
        "https://cli-chat-proxy.grok.com/v1",
        Vec::new(),
        ash_client::RequestBinding::new(
            ash_client::RequestPurpose::Model,
            ash_client::RequestIdentity::Anonymous,
        ),
    );
    let first = request_target(
        ApiEndpoint::XaiSubscriptionResponses,
        &target,
        "grok-test",
        &request,
    )
    .unwrap();
    let second = request_target(
        ApiEndpoint::XaiSubscriptionResponses,
        &target,
        "grok-test",
        &request,
    )
    .unwrap();
    let header = |target: &ResolvedApiTarget, name: &str| {
        target
            .headers()
            .iter()
            .find(|header| header.name() == name)
            .unwrap()
            .value()
            .to_owned()
    };
    assert_eq!(header(&first, "x-grok-conv-id"), "ash-thread-1");
    assert_eq!(header(&first, "x-grok-session-id"), "ash-thread-1");
    assert_eq!(header(&first, "x-grok-model-override"), "grok-test");
    assert_ne!(
        header(&first, "x-grok-req-id"),
        header(&second, "x-grok-req-id")
    );
    assert!(
        request_target(ApiEndpoint::OpenAiResponses, &target, "grok-test", &request)
            .unwrap()
            .headers()
            .is_empty()
    );
}

#[test]
fn stable_prefix_breakpoint_precedes_the_changing_environment_suffix() {
    let mut request = ModelRequest::text("stable inherited history".repeat(500));
    request.prompt_cache_key = Some("session".into());
    request.input.push(InputItem::Message(Message::text(
        MessageRole::User,
        "branch environment",
    )));
    let original = request.clone();
    let first = build_request(ApiEndpoint::OpenAiResponses, "gpt-5.6-sol", &request).unwrap();
    request.input[1] =
        InputItem::Message(Message::text(MessageRole::User, "different environment"));
    let second = build_request(ApiEndpoint::OpenAiResponses, "gpt-5.6-sol", &request).unwrap();
    assert_eq!(first["input"][0], second["input"][0]);
    assert_eq!(
        first["input"][0]["content"][0]["prompt_cache_breakpoint"],
        json!({"mode":"explicit"})
    );
    assert!(
        second["input"][1]["content"][0]
            .get("prompt_cache_breakpoint")
            .is_none()
    );
    assert_eq!(first["prompt_cache_key"], second["prompt_cache_key"]);
    assert_eq!(original.input[0], request.input[0]);
    assert!(
        build_count_request("gpt-5.6-sol", &request).unwrap()["input"][0]["content"][0]
            .get("prompt_cache_breakpoint")
            .is_none()
    );
}

#[test]
fn older_and_unrecognized_model_families_keep_automatic_caching() {
    for model in ["gpt-5.5", "gpt-4.1", "other-model", "gpt-invalid"] {
        let request = build_request(
            ApiEndpoint::OpenAiResponses,
            model,
            &ModelRequest::text("history"),
        )
        .unwrap();
        assert!(
            request["input"][0]["content"][0]
                .get("prompt_cache_breakpoint")
                .is_none()
        );
    }
    assert_eq!(cache_support("gpt-6-astra"), CacheSupport::Breakpoints);
}
