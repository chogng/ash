use super::semantic_error;
use ash_api::ApiError;
use ash_semantic_model::SemanticModelError;

#[test]
fn semantic_failures_preserve_cancellation_and_retry_policy() {
    let retry_at = std::time::Instant::now();
    assert!(matches!(
        semantic_error(ApiError::RateLimited { retry_at: Some(retry_at) }),
        SemanticModelError::Transient { retry_at: Some(actual), .. } if actual == retry_at
    ));
    assert!(matches!(
        semantic_error(ApiError::Transport("offline".into())),
        SemanticModelError::Transient { retry_at: None, .. }
    ));
    assert_eq!(
        semantic_error(ApiError::Cancelled("stop".into())),
        SemanticModelError::Cancelled("stop".into())
    );
    assert!(matches!(
        semantic_error(ApiError::HttpStatus(400)),
        SemanticModelError::Unavailable(_)
    ));
}
