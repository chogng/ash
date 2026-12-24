use super::*;
use crate::SqliteThreadStore;
use serde_json::json;
use sqlx::Connection as SqlxConnection;

fn completed_turn() -> Turn {
    serde_json::from_value(json!({
        "turnId":"turn", "status":"completed", "kind":"coding", "items":[
            {"type":"agentMessage", "turnId":"turn", "itemId":"reply", "text":"Immutable completion"}
        ]
    })).unwrap()
}

#[tokio::test]
async fn completion_delivery_is_transactional_persistent_and_acknowledged_independently() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("state.sqlite");
    let store = SqliteThreadStore::open(&path).await.unwrap();
    let mut connection = crate::test_connection(&path).await;
    let mut writer = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&path),
    )
    .await
    .unwrap();
    let session = SessionId::new("session").unwrap();
    let thread = ThreadId::new("thread").unwrap();
    let turn = completed_turn();
    {
        let mut transaction = writer.begin().await.unwrap();
        stage(&mut transaction, &session, &thread, 10, &turn)
            .await
            .unwrap();
        transaction.rollback().await.unwrap();
    }
    assert!(store.pending_turn_completions(0).await.unwrap().is_empty());
    {
        let mut transaction = writer.begin().await.unwrap();
        stage(&mut transaction, &session, &thread, 10, &turn)
            .await
            .unwrap();
        stage(&mut transaction, &session, &thread, 10, &turn)
            .await
            .unwrap();
        transaction.commit().await.unwrap();
    }
    let reopened = SqliteThreadStore::open(&path).await.unwrap();
    let pending = reopened.pending_turn_completions(0).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].turn, turn);
    assert_eq!(pending[0].session_id, session);
    assert_eq!(pending[0].thread_id, thread);
    reopened
        .acknowledge_turn_completion(pending[0].id)
        .await
        .unwrap();
    store
        .acknowledge_turn_completion(pending[0].id)
        .await
        .unwrap();
    assert!(store.pending_turn_completions(0).await.unwrap().is_empty());
    let product_tables: u32 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name LIKE 'generated_file%'",
    )
    .fetch_one(&mut connection)
    .await
    .unwrap();
    assert_eq!(
        product_tables, 0,
        "Opening Thread storage does not install document business schemas"
    );
}

#[tokio::test]
async fn completion_pages_advance_past_unacknowledged_work_and_reject_corrupt_payloads() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("state.sqlite");
    let store = SqliteThreadStore::open(&path).await.unwrap();
    let mut connection = crate::test_connection(&path).await;
    let mut writer = sqlx::SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new().filename(&path),
    )
    .await
    .unwrap();
    for sequence in 1..=70 {
        stage(
            &mut writer,
            &SessionId::new("session").unwrap(),
            &ThreadId::new("thread").unwrap(),
            sequence,
            &completed_turn(),
        )
        .await
        .unwrap();
    }
    let first = store.pending_turn_completions(0).await.unwrap();
    assert_eq!(first.len(), 64);
    let last = store
        .pending_turn_completions(first.last().unwrap().id)
        .await
        .unwrap();
    assert_eq!(last.len(), 6);
    for completion in last {
        store
            .acknowledge_turn_completion(completion.id)
            .await
            .unwrap();
    }
    assert_eq!(store.pending_turn_completions(0).await.unwrap().len(), 64);
    sqlx::query("UPDATE pending_thread_completions SET turn_json = '{}' WHERE id = ?1")
        .bind(first[0].id)
        .execute(&mut connection)
        .await
        .unwrap();
    assert!(
        store
            .pending_turn_completions(0)
            .await
            .unwrap_err()
            .to_string()
            .contains("digest mismatch")
    );
}
