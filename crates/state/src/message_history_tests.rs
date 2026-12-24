use super::SqliteMessageHistory;
use message_history::MAX_PAGE_BYTES;
use message_history::MessageHistoryKind as InputKind;
use message_history::MessageHistoryQuery as Query;
use message_history::MessageHistoryRetention as Retention;
use message_history::MessageHistoryStore;
use message_history::MessageHistorySubmission as Submission;
use std::sync::Arc;

fn input(text: &str) -> Submission {
    Submission {
        text: text.into(),
        kind: InputKind::Agent,
        thread_id: Some("remote-thread".into()),
        scope: None,
    }
}

#[tokio::test]
async fn reopening_a_profile_recalls_inputs_across_threads_and_searches_literal_unicode() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let store = SqliteMessageHistory::open(&path, Retention::default())
        .await
        .unwrap();
    let first = store.append(input("Ältere 提问_%")).await.unwrap();
    let second = store
        .append(Submission {
            thread_id: Some("another-thread".into()),
            scope: None,
            ..input("new input")
        })
        .await
        .unwrap();
    drop(store);
    let store = SqliteMessageHistory::open(&path, Retention::default())
        .await
        .unwrap();
    assert_eq!(
        store.read(&Query::default()).await.unwrap().entries,
        [second, first.clone()]
    );
    assert_eq!(
        store
            .read(&Query {
                text: "äLTERE 提问_%".into(),
                ..Query::default()
            })
            .await
            .unwrap()
            .entries,
        [first]
    );
    assert!(
        store
            .read(&Query {
                text: "%_".into(),
                ..Query::default()
            })
            .await
            .unwrap()
            .entries
            .is_empty()
    );
}

#[tokio::test]
async fn pagination_survives_other_writers_trimming_and_clearing_without_reusing_ids() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let retention = Retention {
        max_entries: 3,
        ..Retention::default()
    };
    let store = SqliteMessageHistory::open(&path, retention).await.unwrap();
    for text in ["first", "second", "third"] {
        store.append(input(text)).await.unwrap();
    }
    let page = store
        .read(&Query {
            limit: 1,
            ..Query::default()
        })
        .await
        .unwrap();
    let other = SqliteMessageHistory::open(&path, retention).await.unwrap();
    let newest = other.append(input("fourth")).await.unwrap();
    let older = store
        .read(&Query {
            before: page.next_before,
            ..Query::default()
        })
        .await
        .unwrap();
    assert_eq!(
        older
            .entries
            .iter()
            .map(|entry| entry.submission.text.as_str())
            .collect::<Vec<_>>(),
        ["second"]
    );
    other.clear().await.unwrap();
    let after_clear = other.append(input("after clear")).await.unwrap();
    assert!(after_clear.id > newest.id);
    assert!(
        store
            .read(&Query {
                before: page.next_before,
                ..Query::default()
            })
            .await
            .unwrap()
            .entries
            .is_empty()
    );
}

#[tokio::test]
async fn pages_bound_bytes_and_large_entries_still_advance() {
    let root = tempfile::tempdir().unwrap();
    let store =
        SqliteMessageHistory::open(&root.path().join("state.sqlite3"), Retention::default())
            .await
            .unwrap();
    let oldest = store.append(input("oldest")).await.unwrap();
    let large = store
        .append(input(&"x".repeat(MAX_PAGE_BYTES + 1)))
        .await
        .unwrap();
    let newest = store.append(input("newest")).await.unwrap();
    let page = store.read(&Query::default()).await.unwrap();
    assert_eq!(page.entries, [newest]);
    let page = store
        .read(&Query {
            before: page.next_before,
            ..Query::default()
        })
        .await
        .unwrap();
    assert_eq!(page.entries, [large]);
    let page = store
        .read(&Query {
            before: page.next_before,
            ..Query::default()
        })
        .await
        .unwrap();
    assert_eq!(page.entries, [oldest]);
    assert_eq!(page.next_before, None);
}

#[tokio::test]
async fn retention_is_atomic_and_keeps_an_oversized_newest_entry() {
    let root = tempfile::tempdir().unwrap();
    let store = SqliteMessageHistory::open(
        &root.path().join("state.sqlite3"),
        Retention {
            max_entries: 10,
            max_bytes: 5,
        },
    )
    .await
    .unwrap();
    for text in ["one", "two", "larger than the limit"] {
        store.append(input(text)).await.unwrap();
    }
    assert_eq!(
        store.read(&Query::default()).await.unwrap().entries.len(),
        1
    );
    store.append(input("new")).await.unwrap();
    assert_eq!(
        store.read(&Query::default()).await.unwrap().entries[0]
            .submission
            .text,
        "new"
    );
}

#[tokio::test]
async fn independent_connections_append_concurrently_without_losing_inputs() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let mut workers = tokio::task::JoinSet::new();
    let barrier = Arc::new(tokio::sync::Barrier::new(3));
    for worker in 0..3 {
        let path = path.clone();
        let barrier = barrier.clone();
        workers.spawn(async move {
            let store = SqliteMessageHistory::open(&path, Retention::default())
                .await
                .unwrap();
            barrier.wait().await;
            for index in 0..10 {
                store
                    .append(input(&format!("{worker}/{index}")))
                    .await
                    .unwrap();
            }
        });
    }
    workers.join_all().await;
    let store = SqliteMessageHistory::open(&path, Retention::default())
        .await
        .unwrap();
    let entries = store.read(&Query::default()).await.unwrap().entries;
    assert_eq!(entries.len(), 30);
    assert!(entries.windows(2).all(|pair| pair[0].id > pair[1].id));
}

#[tokio::test]
async fn clear_does_not_touch_conversation_storage_and_profiles_are_isolated() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite3");
    let store = SqliteMessageHistory::open(&path, Retention::default())
        .await
        .unwrap();
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql("CREATE TABLE conversation_test(value TEXT); INSERT INTO conversation_test VALUES ('keep');").execute(&mut connection).await.unwrap();
    store.append(input("private input")).await.unwrap();
    let other = SqliteMessageHistory::open(
        &root.path().join("other/state.sqlite3"),
        Retention::default(),
    )
    .await
    .unwrap();
    assert!(
        other
            .read(&Query::default())
            .await
            .unwrap()
            .entries
            .is_empty()
    );
    store.clear().await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM conversation_test")
            .fetch_one(&mut connection)
            .await
            .unwrap(),
        "keep"
    );
    assert!(store.append(input(" ")).await.is_err());
    assert!(
        store
            .read(&Query {
                limit: 0,
                ..Query::default()
            })
            .await
            .is_err()
    );
}

#[tokio::test]
async fn scoped_history_filters_before_pagination_and_keeps_global_history() {
    let directory = tempfile::tempdir().unwrap();
    let store =
        SqliteMessageHistory::open(&directory.path().join("history.sqlite"), Default::default())
            .await
            .unwrap();
    let first = store
        .append(Submission {
            scope: Some("host-a/session".into()),
            ..input("first")
        })
        .await
        .unwrap();
    store
        .append(Submission {
            scope: Some("host-b/session".into()),
            ..input("other host")
        })
        .await
        .unwrap();
    store.append(input("older format")).await.unwrap();
    let second = store
        .append(Submission {
            scope: Some("host-a/session".into()),
            ..input("second")
        })
        .await
        .unwrap();
    let mut query = Query {
        scope: Some("host-a/session".into()),
        limit: 1,
        ..Query::default()
    };
    let page = store.read(&query).await.unwrap();
    assert_eq!(page.entries, [second]);
    query.before = page.next_before;
    assert_eq!(store.read(&query).await.unwrap().entries, [first]);
    assert_eq!(
        store.read(&Query::default()).await.unwrap().entries.len(),
        4
    );
}

#[tokio::test]
async fn legacy_profile_history_migrates_without_assigning_entries_to_a_session() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history.sqlite");
    let legacy = {
        let store = SqliteMessageHistory::open(&path, Retention::default())
            .await
            .unwrap();
        store.append(input("legacy")).await.unwrap()
    };
    let mut connection = crate::test_connection(&path).await;
    sqlx::raw_sql(
        "DROP INDEX message_history_scope;
             ALTER TABLE message_history DROP COLUMN scope;
             UPDATE ash_schema_migrations SET version = 1 WHERE component = 'message-history';",
    )
    .execute(&mut connection)
    .await
    .unwrap();
    drop(connection);

    let store = SqliteMessageHistory::open(&path, Retention::default())
        .await
        .unwrap();
    assert_eq!(
        store.read(&Query::default()).await.unwrap().entries,
        [legacy]
    );
    assert!(
        store
            .read(&Query {
                scope: Some("session".into()),
                ..Query::default()
            })
            .await
            .unwrap()
            .entries
            .is_empty()
    );
}
