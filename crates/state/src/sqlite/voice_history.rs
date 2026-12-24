//! A rebuildable voice index and canonical, snapshot-bounded reads.
use ash_history::StoredEvent;
use ash_protocol::ThreadId;
use ash_protocol::VoiceHistoryFilter;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_thread_store::ThreadEventPage;
use ash_thread_store::ThreadStoreError;
use sqlx::Connection;
use sqlx::Row;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "thread-voice-index",
    &[Migration::sql(
        1,
        include_str!("../../migrations/thread-voice-index/0001_voice_events.sql"),
    )],
);

pub(super) async fn migrate(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    MIGRATOR
        .run_async(connection)
        .await
        .map_err(ThreadStoreError::Storage)
}
fn error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(error.to_string())
}
fn integer(value: u64) -> Result<i64, ThreadStoreError> {
    i64::try_from(value).map_err(error)
}

pub(super) async fn read(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
    after: u64,
    through: Option<u64>,
    filter: &VoiceHistoryFilter,
    limit: usize,
) -> Result<ThreadEventPage, ThreadStoreError> {
    let mut transaction = connection.begin().await.map_err(error)?;
    let current: Option<i64> =
        sqlx::query("SELECT current_sequence FROM thread_streams WHERE thread_id = ?1")
            .bind(thread_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_optional(&mut *transaction)
            .await
            .map_err(error)?;
    let current = u64::try_from(current.unwrap_or(0)).map_err(error)?;
    let mut sql = String::from(
        "SELECT records.record_json, records.digest, events.sequence, events.event_id FROM thread_voice_events AS voice JOIN thread_events AS events USING(thread_id, sequence) JOIN history_records AS records ON records.digest = events.record_digest WHERE voice.thread_id = ? AND voice.sequence > ? AND voice.sequence <= ?",
    );
    use sqlx::Arguments;
    let mut values = sqlx::sqlite::SqliteArguments::default();
    values.add(thread_id.to_string()).map_err(error)?;
    values.add(integer(after)?).map_err(error)?;
    values
        .add(integer(through.unwrap_or(current))?)
        .map_err(error)?;
    if let Some(id) = &filter.voice_session_id {
        sql.push_str(" AND voice.voice_session_id = ?");
        values.add(id.clone()).map_err(error)?;
    }
    if let Some(id) = &filter.event_id {
        sql.push_str(" AND events.event_id = ?");
        values.add(id.clone()).map_err(error)?;
    }
    if let Some(from) = filter.from_recorded_at_ms {
        sql.push_str(" AND voice.recorded_at_ms >= ?");
        values.add(integer(from)?).map_err(error)?;
    }
    if let Some(to) = filter.to_recorded_at_ms {
        sql.push_str(" AND voice.recorded_at_ms < ?");
        values.add(integer(to)?).map_err(error)?;
    }
    sql.push_str(" ORDER BY voice.sequence LIMIT ?");
    values
        .add(i64::try_from(limit).map_err(error)?)
        .map_err(error)?;
    let events = {
        let rows = sqlx::query_with(sqlx::AssertSqlSafe(sql), values)
            .fetch_all(&mut *transaction)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                        Ok((
                            row.try_get::<String, _>(0)?,
                            row.try_get::<String, _>(1)?,
                            row.try_get::<i64, _>(2)?,
                            row.try_get::<String, _>(3)?,
                        ))
                    })
            })
            .map_err(error)?;
        rows.map(|row| {
            let (json, digest, sequence, event_id) = row.map_err(error)?;
            let event: StoredEvent = super::history::decode_record(&json, &digest)?;
            if event.thread_id != *thread_id
                || event.event.thread_id() != thread_id
                || event.sequence != u64::try_from(sequence).map_err(error)?
                || event.event_id.0 != event_id
                || !ash_thread_store::voice_event_matches(&event, filter)
            {
                return Err(error("voice index disagrees with its canonical record"));
            }
            Ok(event)
        })
        .collect::<Result<Vec<_>, _>>()?
    };
    transaction.commit().await.map_err(error)?;
    Ok(ThreadEventPage {
        events,
        current_sequence: current,
    })
}
