use super::*;
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn extension_state_reopens_preserves_null_deletes_and_migrates_previous_schema() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let mut old = crate::test_connection(&path).await;
    sqlx::raw_sql("CREATE TABLE ash_schema_migrations (component TEXT PRIMARY KEY, version INTEGER NOT NULL); INSERT INTO ash_schema_migrations VALUES ('extension_state',1); CREATE TABLE extension_state (namespace TEXT PRIMARY KEY, revision INTEGER NOT NULL, values_json TEXT NOT NULL); INSERT INTO extension_state VALUES ('first', 9, '{\"kept\":true}');").execute(&mut old).await.unwrap();
    drop(old);
    let store = SqliteExtensionStateStore::open(&path).await.unwrap();
    assert_eq!(store.get("first", "kept").await.unwrap(), Some(json!(true)));
    store
        .update("first", "nothing", Some(&Value::Null), || true)
        .await
        .unwrap();
    assert_eq!(
        store.get("first", "nothing").await.unwrap(),
        Some(Value::Null)
    );
    assert_eq!(store.get("second", "nothing").await.unwrap(), None);
    store.update("first", "kept", None, || true).await.unwrap();
    drop(store);
    let reopened = SqliteExtensionStateStore::open(&path).await.unwrap();
    assert_eq!(
        reopened.get("first", "nothing").await.unwrap(),
        Some(Value::Null)
    );
    assert_eq!(reopened.get("first", "kept").await.unwrap(), None);
    let other = SqliteExtensionStateStore::open(&root.path().join("other.sqlite3"))
        .await
        .unwrap();
    assert_eq!(other.get("first", "nothing").await.unwrap(), None);
}

#[tokio::test]
async fn extension_state_concurrent_connections_do_not_overwrite_other_keys() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let first = Arc::new(SqliteExtensionStateStore::open(&path).await.unwrap());
    let second = Arc::new(SqliteExtensionStateStore::open(&path).await.unwrap());
    let (one, two) = (json!("one"), json!("two"));
    let (left, right) = tokio::join!(
        first.update("shared", "one", Some(&one), || true),
        second.update("shared", "two", Some(&two), || true),
    );
    left.unwrap();
    right.unwrap();
    assert_eq!(
        first.get("shared", "one").await.unwrap(),
        Some(json!("one"))
    );
    assert_eq!(
        second.get("shared", "two").await.unwrap(),
        Some(json!("two"))
    );
    second
        .update("shared", "one", Some(&json!("new")), || true)
        .await
        .unwrap();
    assert_eq!(
        first.get("shared", "one").await.unwrap(),
        Some(json!("new"))
    );
}

#[tokio::test]
async fn extension_state_quota_and_retirement_keep_committed_values() {
    let root = tempfile::tempdir().unwrap();
    let store = SqliteExtensionStateStore::open(&root.path().join("state.sqlite3"))
        .await
        .unwrap();
    store
        .update("extension", "kept", Some(&json!("value")), || true)
        .await
        .unwrap();
    let calls = std::cell::Cell::new(0);
    assert!(matches!(
        store
            .update("extension", "kept", None, || {
                calls.set(calls.get() + 1);
                calls.get() == 1
            })
            .await,
        Err(ExtensionStateError::Retired)
    ));
    assert_eq!(
        store.get("extension", "kept").await.unwrap(),
        Some(json!("value"))
    );
    assert!(matches!(
        store
            .update(
                "extension",
                "kept",
                Some(&json!("x".repeat(MAX_BYTES))),
                || true
            )
            .await,
        Err(ExtensionStateError::QuotaExceeded)
    ));
    assert!(matches!(
        store.update("extension", "bad\0key", None, || true).await,
        Err(ExtensionStateError::Invalid)
    ));
    assert!(matches!(
        store.update("extension", "kept", None, || false).await,
        Err(ExtensionStateError::Retired)
    ));
    let accepted = (0..64).fold(Value::Null, |value, _| json!({"value":value}));
    store
        .update("depth", "value", Some(&accepted), || true)
        .await
        .unwrap();
    assert!(matches!(
        store
            .update("depth", "value", Some(&json!({"value":accepted})), || true)
            .await,
        Err(ExtensionStateError::Invalid)
    ));
    for i in 0..MAX_KEYS {
        store
            .update("keys", &i.to_string(), Some(&json!(i)), || true)
            .await
            .unwrap();
    }
    assert!(matches!(
        store
            .update("keys", "overflow", Some(&Value::Null), || true)
            .await,
        Err(ExtensionStateError::QuotaExceeded)
    ));
}

#[tokio::test]
async fn extension_state_rejects_invalid_persisted_values_before_read_or_update() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let store = SqliteExtensionStateStore::open(&path).await.unwrap();
    let mut database = crate::test_connection(&path).await;
    let too_deep = (0..65).fold(Value::Null, |value, _| json!({"value":value}));
    for invalid in [json!({"bad\u{0}key":true}), json!({"value":too_deep})] {
        sqlx::query(
            "INSERT INTO extension_state VALUES ('extension', ?1) ON CONFLICT(namespace) DO UPDATE SET values_json=excluded.values_json",
        ).bind(invalid.to_string()).execute(&mut database).await.unwrap();
        assert!(matches!(
            store.get("extension", "value").await,
            Err(ExtensionStateError::Invalid)
        ));
        assert!(matches!(
            store
                .update("extension", "new", Some(&Value::Null), || true)
                .await,
            Err(ExtensionStateError::Invalid)
        ));
    }
}
