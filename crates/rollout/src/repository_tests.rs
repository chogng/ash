use super::*;
use ash_core::CreateThreadRequest;
use ash_protocol::{SessionId, ThreadId};
use ash_state::StateRuntime;

#[tokio::test]
async fn repository_reads_idle_history_without_retaining_an_execution_projection() {
    let root = tempfile::tempdir().unwrap();
    let state = StateRuntime::open(root.path()).unwrap();
    let repository = LocalStateRepository::open(&state).await.unwrap();
    let threads = repository.recover_threads().await.unwrap();
    let session_id = SessionId::new("session-1").expect("test ID is non-empty");
    let thread_id = ThreadId::new("thread-1").expect("test ID is non-empty");
    let created = threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Primary branch".into(),
        })
        .await
        .unwrap();

    let recovered = LocalStateRepository::open(&state)
        .await
        .unwrap()
        .recover_threads()
        .await
        .unwrap();
    assert!(recovered.list_loaded_threads().unwrap().is_empty());
    assert_eq!(recovered.list_thread_catalog().await.unwrap().len(), 1);
    sqlx::query("UPDATE session_catalog SET record_json = 'invalid' WHERE session_id = ?1")
        .bind(session_id.as_str())
        .execute(
            &mut *ash_sqlite::Database::open(
                state.database_path(),
                ash_sqlite::SqliteDurability::Durable,
            )
            .await
            .unwrap()
            .lock()
            .await,
        )
        .await
        .unwrap();
    assert_eq!(
        recovered.list_sessions().await.unwrap()[0].title,
        "Primary branch"
    );
    assert!(recovered.list_loaded_threads().unwrap().is_empty());
    sqlx::query("UPDATE session_catalog SET record_json = 'invalid' WHERE session_id = ?1")
        .bind(session_id.as_str())
        .execute(
            &mut *ash_sqlite::Database::open(
                state.database_path(),
                ash_sqlite::SqliteDurability::Durable,
            )
            .await
            .unwrap()
            .lock()
            .await,
        )
        .await
        .unwrap();
    assert_eq!(
        recovered
            .read_session_catalog(&session_id)
            .await
            .unwrap()
            .unwrap()
            .title,
        "Primary branch"
    );
    assert!(recovered.list_loaded_threads().unwrap().is_empty());

    let restored = recovered.read_thread(&thread_id).await.unwrap();

    assert_eq!(restored.session_id, session_id);
    assert_eq!(restored.thread_id, thread_id);
    assert_eq!(restored.title, "Primary branch");
    assert_eq!(restored.sequence, created.sequence);
    assert!(recovered.list_loaded_threads().unwrap().is_empty());
    drop(recovered);
    drop(threads);
    drop(repository);
    drop(state);
}

#[tokio::test]
async fn repository_rebuilds_an_outdated_catalog_row_from_thread_history() {
    let root = tempfile::tempdir().unwrap();
    let state = StateRuntime::open(root.path()).unwrap();
    let repository = LocalStateRepository::open(&state).await.unwrap();
    let threads = repository.recover_threads().await.unwrap();
    let session_id = SessionId::new("session-rebuild").unwrap();
    let thread_id = ThreadId::new("thread-rebuild").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Recovered title".into(),
        })
        .await
        .unwrap();
    drop(threads);
    drop(repository);
    sqlx::query(
        "UPDATE thread_catalog SET record_version = 0, record_json = 'invalid'
             WHERE thread_id = ?1",
    )
    .bind(thread_id.as_str())
    .execute(
        &mut *ash_sqlite::Database::open(
            state.database_path(),
            ash_sqlite::SqliteDurability::Durable,
        )
        .await
        .unwrap()
        .lock()
        .await,
    )
    .await
    .unwrap();

    let recovered = LocalStateRepository::open(&state)
        .await
        .unwrap()
        .recover_threads()
        .await
        .unwrap();
    let catalog = recovered.session_thread_catalog(&session_id).await.unwrap();
    assert_eq!(catalog.len(), 1);
    assert_eq!(catalog[0].thread.title, "Recovered title");
    sqlx::query("UPDATE thread_catalog SET record_json = 'invalid' WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .execute(
            &mut *ash_sqlite::Database::open(
                state.database_path(),
                ash_sqlite::SqliteDurability::Durable,
            )
            .await
            .unwrap()
            .lock()
            .await,
        )
        .await
        .unwrap();
    let repaired = recovered.list_thread_catalog().await.unwrap();
    assert_eq!(repaired.len(), 1);
    assert_eq!(repaired[0].thread.title, "Recovered title");
    drop(recovered);
    drop(state);
}
