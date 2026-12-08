use super::*;

#[test]
fn rejects_empty_environment_id() {
    assert_eq!(EnvironmentId::new("  "), Err(EnvironmentIdError));
}

#[test]
fn local_environment_has_stable_identity() {
    assert_eq!(EnvironmentId::local().as_str(), "local");
}
