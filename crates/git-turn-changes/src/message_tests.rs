#[test]
fn commit_message_context_redacts_credentials_line_by_line() {
    assert_eq!(
        super::redact_sensitive_text("safe\nAuthorization: Bearer value\nstill safe"),
        "safe\n[redacted sensitive line]\nstill safe"
    );
}
