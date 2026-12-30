use super::*;
use crate::AuditImage;
use ash_protocol::ImageDetail;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::ToolResult;

#[test]
fn an_audit_is_scoped_to_the_exact_existing_image_and_model_capability() {
    let mut original = ModelRequest::text("private conversation");
    original.hosted_web_search = true;
    original.instructions = Some("private instructions".into());
    original.prompt_cache_key = Some("session".into());
    let id = ToolCallId::new("preview").unwrap();
    let image = |url: &str| ContentPart::ImageUrl {
        url: url.into(),
        detail: ImageDetail::High,
    };
    original.input.push(InputItem::ToolResult(ToolResult {
        call_id: id.clone(),
        name: ToolName::new("pictures").unwrap(),
        content: vec![
            ContentPart::Text("unrelated metadata".into()),
            image("data:image/png;base64,AAAA"),
            image("data:image/png;base64,BBBB"),
            image("https://example.com/not-fetched.png"),
        ],
        is_error: false,
    }));
    let mut audit = AnswerAudit {
        instructions: "check evidence",
        format_retry: "fix the format",
        input: "one claim".into(),
        images: vec![AuditImage {
            result_id: id,
            index: 2,
            passage: 7,
        }],
        evaluate: Box::new(|_| unreachable!()),
        fallback: "unavailable",
    };
    let supported = CapabilitySupport::Supported;
    let request = audit_request(&original, &audit, supported).unwrap();
    assert!(request.tools.is_empty() && !request.hosted_web_search);
    assert!(request.prompt_cache_key.is_none());
    assert_eq!(request.input.len(), 1);
    let InputItem::Message(message) = &request.input[0] else {
        panic!()
    };
    assert_eq!(
        message.content,
        [
            ContentPart::Text("one claim".into()),
            ContentPart::Text("Image for passage 7".into()),
            image("data:image/png;base64,BBBB")
        ]
    );
    assert!(audit_request(&original, &audit, CapabilitySupport::Unsupported).is_none());
    for index in [0, 3, 4] {
        audit.images[0].index = index;
        assert!(audit_request(&original, &audit, supported).is_none());
    }
    audit.images[0].index = 2;
    audit.images[0].result_id = ToolCallId::new("another").unwrap();
    assert!(audit_request(&original, &audit, supported).is_none());
}

#[tokio::test]
async fn transient_audit_failure_retries_the_isolated_request_without_a_format_warning() {
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;
    let attempts = AtomicUsize::default();
    let audit = AnswerAudit {
        instructions: "check evidence",
        format_retry: "fix the format",
        input: "one claim".into(),
        images: Vec::new(),
        evaluate: Box::new(|response| {
            assert_eq!(response, "verified");
            AuditVerdict::Supported
        }),
        fallback: "unavailable",
    };
    let decision = verify(
        &ModelRequest::text("private dialog"),
        &audit,
        CapabilitySupport::Unsupported,
        &ash_async_utils::CancellationSource::new().token(),
        |request| {
            assert_eq!(request.instructions.as_deref(), Some("check evidence"));
            assert!(request.tools.is_empty());
            let n = attempts.fetch_add(1, Ordering::Relaxed);
            async move {
                Ok(if n == 0 {
                    Err(CoreError::ModelTransient {
                        failure: ash_protocol::StableTurnError::connection_failed(),
                        retry_at: Some(std::time::Instant::now()),
                    })
                } else {
                    Ok(ModelResponse {
                        output: vec![ash_protocol::ResponseItem::Text("verified".into())],
                        usage: None,
                        billing: None,
                        stop_reason: StopReason::Completed,
                    })
                })
            }
        },
    )
    .await;
    assert!(matches!(decision, Ok(AuditVerdict::Supported)));
    assert_eq!(attempts.load(Ordering::Relaxed), 2);
}
