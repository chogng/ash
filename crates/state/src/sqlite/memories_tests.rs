use super::SqliteMemoryStore;
use ash_protocol::CommandId;
use async_utils::CancellationSource;
use async_utils::CancellationToken;
use memories::Memories;
use memories::Memory;
use memories::MemoryError;
use memories::MemoryMutationDisposition;
use memories::MemoryMutationResult;
use memories::MemoryScope;

use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;

#[tokio::test]
async fn failed_memories_migration_rolls_back_the_schema_and_version() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("memories.sqlite3");
    let mut connection = crate::test_connection(&path).await;
    sqlx::query("CREATE TABLE memories (id TEXT PRIMARY KEY)")
        .execute(&mut connection)
        .await
        .unwrap();

    assert!(SqliteMemoryStore::open(&path).await.is_err());

    let tables: String =
        sqlx::query_scalar("SELECT group_concat(name) FROM sqlite_schema WHERE type = 'table'")
            .fetch_one(&mut connection)
            .await
            .unwrap();
    assert_eq!(tables, "memories");
}

#[derive(Clone, Copy)]
enum Writer {
    User,
    Model,
}

struct Fixture {
    _root: tempfile::TempDir,
    store: Arc<SqliteMemoryStore>,
    service: Memories,
}

impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(
            SqliteMemoryStore::open(root.path().join("memories.sqlite"))
                .await
                .unwrap(),
        );
        let service = Memories::new(store.clone());
        service
            .update_policy(memories::UpdateMemoryPolicyRequest {
                command_id: CommandId::new("enable").unwrap(),
                scope: MemoryScope::Profile,
                expected_revision: 0,
                automatic_read: memories::MemoryReadMode::Disabled,
                model_write: memories::MemoryWriteMode::Enabled,
            })
            .await
            .unwrap();
        Self {
            _root: root,
            store,
            service,
        }
    }

    async fn save(
        &self,
        writer: Writer,
        revision: u64,
        cancellation: &CancellationToken,
    ) -> Result<MemoryMutationResult, MemoryError> {
        let command_id = CommandId::new(format!("save-{revision}")).unwrap();
        let memory_id = memories::MemoryId::new("decision").unwrap();
        let title = "Decision".to_owned();
        let body = format!("Revision {}", revision + 1);
        match writer {
            Writer::User if revision == 0 => {
                self.service
                    .add_user_memory(
                        memories::AddMemoryRequest {
                            command_id,
                            memory_id,
                            scope: MemoryScope::Profile,
                            title,
                            body,
                            origin: None,
                        },
                        cancellation,
                    )
                    .await
            }
            Writer::User => {
                self.service
                    .update_user_memory(
                        memories::UpdateMemoryRequest {
                            command_id,
                            memory_id,
                            scope: MemoryScope::Profile,
                            expected_revision: revision,
                            title,
                            body,
                        },
                        cancellation,
                    )
                    .await
            }
            Writer::Model => {
                self.service
                    .save_model_memory(
                        memories::SaveModelMemoryRequest {
                            command_id,
                            scope: MemoryScope::Profile,
                            expected_revision: revision,
                            title,
                            body,
                            session_id: ash_protocol::SessionId::new("session").unwrap(),
                            thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
                            turn_id: ash_protocol::TurnId::new("turn").unwrap(),
                        },
                        cancellation,
                    )
                    .await
            }
        }
    }

    async fn snapshot(&self) -> (u64, Vec<Memory>, i64) {
        let page = self
            .service
            .list(memories::ListMemoriesRequest {
                scope: MemoryScope::Profile,
                cursor: None,
                limit: 10,
            })
            .await
            .unwrap();
        let mut records = Vec::new();
        for memory in page.memories {
            records.push(
                self.service
                    .read(memories::ReadMemoryRequest {
                        scope: memory.scope,
                        memory_id: memory.memory_id,
                    })
                    .await
                    .unwrap(),
            );
        }
        let receipts = sqlx::query_scalar("SELECT COUNT(*) FROM memory_commands")
            .fetch_one(&mut *self.store.connection.lock().await)
            .await
            .unwrap();
        (page.catalog_revision, records, receipts)
    }
}

#[tokio::test]
async fn cancelled_memory_writes_do_not_wait_for_sqlite() {
    for writer in [Writer::User, Writer::Model] {
        for revision in [0, 1] {
            let fixture = Fixture::new().await;
            let active = CancellationSource::new();
            if revision == 1 {
                fixture.save(writer, 0, &active.token()).await.unwrap();
            }
            let before = fixture.snapshot().await;
            let mut lock = crate::test_connection(fixture.store.path()).await;
            sqlx::raw_sql("BEGIN IMMEDIATE")
                .execute(&mut lock)
                .await
                .unwrap();
            sqlx::query("PRAGMA busy_timeout=0")
                .execute(&mut *fixture.store.connection.lock().await)
                .await
                .unwrap();
            let cancelled = CancellationSource::new();
            cancelled.cancel();
            assert!(matches!(
                fixture.save(writer, revision, &cancelled.token()).await,
                Err(MemoryError::Cancelled(_))
            ));
            sqlx::raw_sql("ROLLBACK").execute(&mut lock).await.unwrap();
            assert_eq!(fixture.snapshot().await, before);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_while_waiting_for_sqlite_leaves_no_memory_or_receipt_changes() {
    for writer in [Writer::User, Writer::Model] {
        for revision in [0, 1] {
            let fixture = Fixture::new().await;
            let active = CancellationSource::new();
            if revision == 1 {
                fixture.save(writer, 0, &active.token()).await.unwrap();
            }
            let before = fixture.snapshot().await;
            let mut lock = crate::test_connection(fixture.store.path()).await;
            sqlx::raw_sql("BEGIN IMMEDIATE")
                .execute(&mut lock)
                .await
                .unwrap();
            let cancellation = CancellationSource::new();
            let source = cancellation.clone();
            let (release, waiting) = mpsc::channel();
            let locker = tokio::spawn(async move {
                waiting.recv_timeout(Duration::from_secs(5)).unwrap();
                sqlx::raw_sql("ROLLBACK").execute(&mut lock).await.unwrap();
            });
            let mut release = Some(release);
            fixture
                .store
                .connection
                .lock()
                .await
                .lock_handle()
                .await
                .unwrap()
                .set_progress_handler(1, move || {
                    if let Some(release) = release.take() {
                        source.cancel();
                        release.send(()).unwrap();
                    }
                    true
                });
            let result = fixture.save(writer, revision, &cancellation.token()).await;
            locker.await.unwrap();
            assert!(cancellation.token().is_cancelled());
            assert!(matches!(result, Err(MemoryError::Cancelled(_))));
            assert_eq!(fixture.snapshot().await, before);
            let saved = fixture
                .save(writer, revision, &active.token())
                .await
                .unwrap();
            assert_eq!(saved.disposition, MemoryMutationDisposition::Committed);
            assert_eq!(saved.memory.revision, revision + 1);
            assert_eq!(
                fixture
                    .save(writer, revision, &active.token())
                    .await
                    .unwrap()
                    .disposition,
                MemoryMutationDisposition::Replayed
            );
        }
    }
}

#[tokio::test]
async fn cancellation_during_transaction_preserves_the_memory_result_and_retry_receipt() {
    for writer in [Writer::User, Writer::Model] {
        for revision in [0, 1] {
            let fixture = Fixture::new().await;
            let active = CancellationSource::new();
            if revision == 1 {
                fixture.save(writer, 0, &active.token()).await.unwrap();
            }
            let before = fixture.snapshot().await;
            let cancellation = CancellationSource::new();
            let source = cancellation.clone();
            fixture
                .store
                .connection
                .lock()
                .await
                .lock_handle()
                .await
                .unwrap()
                .set_update_hook(move |update| {
                    if update.table == "memory_catalog" {
                        source.cancel();
                    }
                });
            let result = fixture
                .save(writer, revision, &cancellation.token())
                .await
                .unwrap();
            assert!(cancellation.token().is_cancelled());
            assert_eq!(result.disposition, MemoryMutationDisposition::Committed);
            assert_eq!(result.catalog_revision, before.0 + 1);
            assert_eq!(
                fixture.snapshot().await,
                (
                    result.catalog_revision,
                    vec![result.memory.clone()],
                    before.2 + 1
                )
            );
            let replay = fixture
                .save(writer, revision, &active.token())
                .await
                .unwrap();
            assert_eq!(replay.disposition, MemoryMutationDisposition::Replayed);
            assert_eq!(replay.memory, result.memory);
            assert_eq!(replay.catalog_revision, result.catalog_revision);
        }
    }
}
