use super::CanvasTurn;

#[test]
fn a_window_handoff_checks_content_and_file_revisions_independently() {
    let turn = CanvasTurn::native();
    let resource = "ash-artifacts:/design/11223344-1234-4888-9555-123456789014";
    assert!(turn.check(resource, "read", "first").is_err());
    turn.remember(resource, "read", Some("first".into()));
    assert!(turn.check(resource, "read", "first").is_ok());
    assert!(turn.check(resource, "changed", "first").is_err());
    assert!(turn.check(resource, "read", "repacked").is_err());
    assert!(turn.check("other", "read", "first").is_err());

    // The saved revision may change even when the editor undoes to exactly
    // the same layers. A new read authorizes only the new file.
    turn.remember(resource, "read", Some("repacked".into()));
    assert!(turn.check(resource, "read", "repacked").is_ok());
    assert!(turn.check(resource, "read", "first").is_err());
    turn.remember(resource, "read", None);
    assert!(turn.check(resource, "read", "repacked").is_err());
}
