use super::*;
use async_utils::block_on;
use protocol::SessionId;
use sqlx::Arguments;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteArguments;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn populated() -> Store {
    let store = block_on(Store::in_memory()).unwrap();
    block_on(async {
        sqlx::raw_sql(
        "INSERT INTO agent_board_sessions VALUES ('session',0),('other',0);
         INSERT INTO agent_boards VALUES (1,'session','root'),(2,'other','root');
         INSERT INTO agent_board_channels VALUES
           (1,1,'work','work','root',0),(2,1,'noise','noise','root',0),(3,2,'work','work','root',0);
         INSERT INTO agent_board_posts VALUES (1,1,NULL,'root',0,'target','target');
         WITH RECURSIVE n(id) AS (VALUES(2) UNION ALL SELECT id+1 FROM n WHERE id<1001)
         INSERT INTO agent_board_posts SELECT id,1,1,'worker',0,'target reply','target reply' FROM n;
         WITH RECURSIVE n(id) AS (VALUES(1002) UNION ALL SELECT id+1 FROM n WHERE id<11001)
         INSERT INTO agent_board_posts SELECT id,2,NULL,'root',0,'noise','noise' FROM n;
         INSERT INTO agent_board_posts VALUES (11002,3,NULL,'worker',0,'target','target');
         ANALYZE;"
    ).execute(&mut *store.database.lock().await).await.unwrap()
    });
    store
}

fn run(database: &mut SqliteConnection, sql: &str, values: SqliteArguments) -> (Vec<i64>, usize) {
    block_on(async {
        let steps = Arc::new(AtomicUsize::new(0));
        let counter = steps.clone();
        database
            .lock_handle()
            .await
            .unwrap()
            .set_progress_handler(1, move || {
                counter.fetch_add(1, Ordering::Relaxed);
                true
            });
        let ids = sqlx::query_scalar_with(sqlx::AssertSqlSafe(sql), values)
            .fetch_all(&mut *database)
            .await
            .unwrap();
        database
            .lock_handle()
            .await
            .unwrap()
            .remove_progress_handler();
        (ids, steps.load(Ordering::Relaxed))
    })
}
fn plan(database: &mut SqliteConnection, sql: &str, values: SqliteArguments) -> String {
    block_on(
        sqlx::query_with(
            sqlx::AssertSqlSafe(format!("EXPLAIN QUERY PLAN {sql}")),
            values,
        )
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(3))
        .fetch_all(database),
    )
    .unwrap()
    .join("\n")
}
#[test]
fn topic_pages_seek_past_newer_roots_without_rescanning_them() {
    let store = populated();
    let mut database = block_on(store.database.lock());
    let mut values = SqliteArguments::default();
    values.add(1).unwrap();
    values.add(2).unwrap();
    values.add(1100).unwrap();
    values.add(21).unwrap();
    let old_sql = format!(
        "{POSTS} WHERE c.board=?1 AND p.channel=?2 AND p.topic IS NULL
        AND (?3 IS NULL OR p.id<?3) ORDER BY p.id DESC LIMIT ?4"
    );
    let sql = topics_sql(Some(1100));
    let old = run(&mut database, &old_sql, values.clone());
    let new = run(&mut database, &sql, values.clone());
    assert_eq!(new.0, old.0);
    assert_eq!(new.0.len(), 21);
    let plan = plan(&mut database, &sql, values);
    // This fixture's channel contains only roots, so either channel index is equally selective.
    assert!(plan.contains("(channel=? AND id<?)"), "{plan}");
    assert!(!plan.contains("USE TEMP B-TREE"), "{plan}");
    assert!(new.1 * 10 < old.1, "old={} new={}", old.1, new.1);
    println!("topic page SQL steps: {} -> {}", old.1, new.1);
}

#[test]
fn topic_posts_use_bounded_index_ranges_for_root_and_replies() {
    let store = populated();
    let mut database = block_on(store.database.lock());
    let mut values = SqliteArguments::default();
    values.add(1).unwrap();
    values.add(Option::<String>::None).unwrap();
    values.add(1).unwrap();
    values.add(Option::<String>::None).unwrap();
    values.add("").unwrap();
    values.add(Option::<i64>::None).unwrap();
    values.add(21).unwrap();
    let old_sql = format!(
        "{POSTS} WHERE c.board=?1 AND (?2 IS NULL OR c.name=?2)
        AND (?3 IS NULL OR p.topic=?3 OR p.id=?3)
        AND (?4 IS NULL OR p.author=?4) AND instr(p.search_body,?5)>0
        AND (?6 IS NULL OR p.id<?6) ORDER BY p.id DESC LIMIT ?7"
    );
    let sql = posts_sql(None, Some(1), None, "", None);
    let old = run(&mut database, &old_sql, values.clone());
    let new = run(&mut database, &sql, values.clone());
    assert_eq!(new.0, old.0);
    assert_eq!(new.0, (981..=1001).rev().collect::<Vec<_>>());
    let plan = plan(&mut database, &sql, values);
    assert!(plan.contains("agent_board_topic_posts"), "{plan}");
    assert!(plan.contains("INTEGER PRIMARY KEY"), "{plan}");
    assert!(
        new.1 < 2000,
        "count only visible roots, not an off-page root's thousand replies: {}",
        new.1
    );
    assert!(new.1 * 10 < old.1, "old={} new={}", old.1, new.1);
    println!("topic posts SQL steps: {} -> {}", old.1, new.1);
}

#[test]
fn topic_read_keeps_root_filters_cursor_and_board_isolation() {
    let store = populated();
    let scope = Scope {
        session: SessionId::new("session").unwrap(),
        root: ThreadId::new("root").unwrap(),
    };
    let mut request = json!({"action":"posts","topic":1,"limit":50});
    let mut ids = Vec::new();
    loop {
        let page = block_on(store.read(
            &scope,
            &scope.root,
            &serde_json::from_value(request.clone()).unwrap(),
        ))
        .unwrap();
        ids.extend(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["id"].as_i64().unwrap()),
        );
        if page["next_cursor"].is_null() {
            break;
        }
        request["cursor"] = page["next_cursor"].clone();
    }
    assert_eq!(ids, (1..=1001).rev().collect::<Vec<_>>());
    for (filters, expected) in [
        (
            json!({"channel":"work","author":"root","query":"TARGET"}),
            vec![1],
        ),
        (json!({"channel":"noise"}), vec![]),
        (json!({"query":"missing"}), vec![]),
    ] {
        let mut request = json!({"action":"posts","topic":1});
        request
            .as_object_mut()
            .unwrap()
            .extend(filters.as_object().unwrap().clone());
        let page = block_on(store.read(
            &scope,
            &scope.root,
            &serde_json::from_value(request).unwrap(),
        ))
        .unwrap();
        assert_eq!(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["id"].as_i64().unwrap())
                .collect::<Vec<_>>(),
            expected
        );
    }
    assert!(
        block_on(store.read(
            &scope,
            &scope.root,
            &serde_json::from_value(json!({"action":"posts","topic":11002})).unwrap()
        ))
        .is_err()
    );
}
