use super::*;

#[test]
fn receipt_matches_only_the_original_delivery_and_source_thread() {
    let owner = ThreadId::new("source-thread").unwrap();
    let id = digest(b"original");
    let receipt = TaskReceipt {
        delivery_id: id.clone(),
        source: SourceTask {
            profile_id: digest(b"source-profile"),
            session_id: SessionId::new("source-session").unwrap(),
            thread_id: owner.clone(),
        },
        session_id: SessionId::new("remote-session").unwrap(),
        thread_id: ThreadId::new("remote-thread").unwrap(),
        directory: "/work".into(),
        head: "a".repeat(40),
        tree: "b".repeat(40),
    };
    assert!(receipt.matches_link(&id, &owner));
    assert!(!receipt.matches_link(&digest(b"other"), &owner));
    assert!(!receipt.matches_link(&id, &receipt.thread_id));
}
