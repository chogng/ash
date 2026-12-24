#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_recap_presence_waits_for_every_view_and_restarts_after_a_turn() {
    use super::RecapPresence;
    use super::RecapTurnChange;
    use ash_protocol::ThreadId;
    use std::sync::Arc;

    let profile = tempfile::tempdir().unwrap();
    let server = crate::tests::server().await.with_config_store(Arc::new(
        ash_config::ConfigStore::open(profile.path().join("config.sqlite3")).unwrap(),
    ));
    let worker = server.thread_recaps.as_ref().unwrap();

    let presence = Arc::new(RecapPresence::default());
    let thread = ThreadId::new("conversation").unwrap();
    let report = |connection, surface: &str, focused| {
        presence.set(
            Arc::downgrade(worker),
            thread.clone(),
            connection,
            surface.into(),
            focused,
        );
    };
    let job = || presence.watches.lock().unwrap()[&thread].job.clone();

    report(1, "ide", Some(true));
    report(2, "agents", Some(true));
    report(1, "ide", Some(false));
    assert!(job().is_none());
    presence.close_connection(2);
    let first = job().unwrap();
    report(1, "ide", Some(false));
    assert_eq!(job().unwrap().id(), first.id());
    presence.turn_changed(&thread, 4, RecapTurnChange::Started);
    assert!(first.token().is_cancelled());
    assert!(job().is_none());
    presence.turn_changed(&thread, 6, RecapTurnChange::Finished);
    presence.turn_changed(&thread, 4, RecapTurnChange::Started);
    let after_turn = job().unwrap();
    report(3, "agents", Some(true));
    assert!(after_turn.token().is_cancelled());
    assert!(job().is_none());
    report(3, "agents", None);
    assert!(job().is_some());
    presence.turn_changed(&thread, 8, RecapTurnChange::Started);
}
