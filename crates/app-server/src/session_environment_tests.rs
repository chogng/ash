use super::*;

#[test]
fn environment_snapshot_is_scoped_and_immutable() {
    let store = Arc::new(ash_secrets::MemorySecretStore::default());
    let first = SessionId::new("configured").unwrap();
    let second = SessionId::new("plain").unwrap();
    let values = BTreeMap::from([("MODE".into(), "first\nsecond".into())]);
    let environments = SessionEnvironments::default();
    environments.bind(store.clone());
    environments.validate(&values).unwrap();
    environments.install(&first, Some(values.clone())).unwrap();
    environments.install(&first, Some(values.clone())).unwrap();
    assert!(matches!(
        environments.install(
            &first,
            Some(BTreeMap::from([("MODE".into(), "other".into())]))
        ),
        Err(CoreError::CommandConflict)
    ));
    assert!(matches!(
        environments.install(&first, None),
        Err(CoreError::CommandConflict)
    ));

    let reopened = SessionEnvironments::default();
    reopened.bind(store);
    assert_eq!(reopened.load(Some(&first)).unwrap().variables, values);
    assert!(reopened.load(Some(&second)).unwrap().variables.is_empty());
    reopened.delete(&first).unwrap();
    assert!(reopened.load(Some(&first)).unwrap().variables.is_empty());
}

#[test]
fn invalid_and_host_owned_variables_are_rejected_without_disclosing_values() {
    let environments = SessionEnvironments::default();
    for name in [
        "",
        "a=b",
        "DYLD_INSERT_LIBRARIES",
        "ash_home",
        "https_proxy",
    ] {
        let values = BTreeMap::from([(name.into(), "synthetic-secret".into())]);
        let error = environments.validate(&values).unwrap_err();
        assert!(matches!(error, CoreError::InvalidInput(_)));
        assert!(!error.to_string().contains("synthetic-secret"));
    }
}

#[test]
fn profile_configuration_survives_reopening_and_uses_a_separate_secret_namespace() {
    let store = Arc::new(ash_secrets::MemorySecretStore::default());
    let id = "sessions.environment.profile.12345678-1234-1234-1234-123456789abc";
    let values = BTreeMap::from([("MODE".into(), "test".into())]);
    let environments = SessionEnvironments::default();
    environments.bind(store.clone());
    environments.save_profile(id, &values).unwrap();
    let reopened = SessionEnvironments::default();
    reopened.bind(store);
    assert_eq!(reopened.read_profile(id).unwrap(), Some(values));
    assert!(
        reopened
            .load(Some(&SessionId::new(id).unwrap()))
            .unwrap()
            .variables
            .is_empty()
    );
    assert!(reopened.read_profile("arbitrary-secret-key").is_err());
}

#[test]
fn resource_protection_lives_on_the_host_even_without_session_secrets() {
    let profile = Arc::new(UpdateBroker::default());
    let directory = Arc::new(profile.fork_scope());
    let environments = SessionEnvironments::new(&profile);
    let moved = SessionEnvironments::new(&directory);
    let id = SessionId::new("first").unwrap();
    let other = SessionId::new("second").unwrap();
    let thread = ThreadId::new("root").unwrap();
    let command = environments
        .command_environment(Some(&id), Some(&thread))
        .unwrap();
    assert!(command.variables.is_empty());
    assert!(
        environments
            .command_environment(None, None)
            .unwrap()
            .protection
            .is_none()
    );
    assert!(environments.resource_stops(&id).is_none());
    assert!(!environments.allow_high_memory(&id, &thread, 123));
    if host_warn_only() {
        assert!(command.protection.is_none());
        return;
    }
    let live = command.protection.unwrap();
    profile.record_resource_stop(&id, &thread, &live, 33 << 30, 16 << 30);
    let at = moved.resource_stops(&id).unwrap()[0].stopped_at_unix_ms;
    assert!(!moved.allow_high_memory(&other, &thread, at));
    assert!(!moved.allow_high_memory(&id, &ThreadId::new("wrong").unwrap(), at));
    assert!(moved.allow_high_memory(&id, &thread, at));
    assert!(!live.enabled());
    assert!(
        !environments
            .command_environment(Some(&id), Some(&thread))
            .unwrap()
            .protection
            .unwrap()
            .enabled()
    );
    assert!(
        environments
            .command_environment(Some(&other), Some(&thread))
            .unwrap()
            .protection
            .unwrap()
            .enabled()
    );
    assert!(SessionEnvironments::default().resource_stops(&id).is_none());
    moved.delete(&id).unwrap();
    assert!(live.enabled());
    environments
        .command_environment(Some(&id), Some(&thread))
        .unwrap();
    profile.record_resource_stop(&id, &thread, &live, 35 << 30, 16 << 30);
    assert!(environments.resource_stops(&id).is_none());
}
