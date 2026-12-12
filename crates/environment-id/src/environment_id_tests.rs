use super::*;

#[test]
fn pairs_keep_their_registered_identity_and_model_alias_across_restore() {
    let mut ids = EnvironmentIdMap::default();
    let registered = RegisteredEnvironmentId::new("remote").unwrap();
    let id = ids.get_or_assign(registered.clone());
    assert_eq!(id.registered(), &registered);
    assert_eq!(id.model().to_string().len(), 6);
    assert!(id.model().to_string().starts_with("env"));
    let mut restored: EnvironmentIdMap =
        serde_json::from_value(serde_json::to_value(&ids).unwrap()).unwrap();
    let second = restored.get_or_assign(RegisteredEnvironmentId::local());
    assert_ne!(second.model(), id.model());
    assert_eq!(restored.get_or_assign(registered), id);
    assert_eq!(ids.get_or_assign(RegisteredEnvironmentId::local()), second);
}

#[test]
fn rejects_duplicate_or_invalid_stored_bindings() {
    for keys in [vec!["remote", "remote"], vec![" "]] {
        let saved = serde_json::json!({"seed": 42, "keys": keys});
        assert!(serde_json::from_value::<EnvironmentIdMap>(saved).is_err());
    }
}

#[test]
fn restoring_a_fork_keeps_positions_and_read_only_lookups_do_not_allocate() {
    let record = serde_json::json!({"seed": 42, "keys": ["z", "a"]});
    let mut source: EnvironmentIdMap = serde_json::from_value(record.clone()).unwrap();
    for (name, expected) in [("z", "env097"), ("a", "env422")] {
        let key = RegisteredEnvironmentId::new(name).unwrap();
        assert_eq!(source.lookup(&key).unwrap().model().to_string(), expected);
    }
    let mut fork = source.clone();
    let extra = RegisteredEnvironmentId::new("test-machine").unwrap();
    assert!(source.lookup(&extra).is_none());
    let assigned = fork.get_or_assign(extra.clone());
    assert_eq!(serde_json::to_value(&source).unwrap(), record);
    assert_eq!(assigned.model().to_string(), "env950");
    assert_eq!(fork.lookup(&extra), Some(assigned.clone()));
    assert_eq!(source.get_or_assign(extra), assigned);
}
