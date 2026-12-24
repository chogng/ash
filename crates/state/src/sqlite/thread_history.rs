use super::connection::from_sql_integer;
use super::connection::sql_error;
use super::connection::to_sql_integer;
use ash_protocol::ContentDigest;
use ash_protocol::ThreadId;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_thread_store::ThreadHistoryIndexMode;
use ash_thread_store::ThreadHistoryIndexUpdate;
use ash_thread_store::ThreadHistoryPage;
use ash_thread_store::ThreadHistoryWindow;
use ash_thread_store::ThreadStoreError;
use ash_thread_store::ThreadTranscriptMetadata;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Row;
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize)]
struct Header {
    thread: ash_protocol::Thread,
    turn_count: usize,
    pending_interactions: Vec<ash_protocol::AgentRequestEnvelope>,
    #[serde(default)]
    agent_tree: Option<ash_thread_store::ThreadAgentTreeFacts>,
    #[serde(default)]
    voice_transcripts: Option<Vec<ash_protocol::VoiceTranscript>>,
}

#[derive(Serialize, Deserialize)]
struct TurnHeader {
    turn: ash_protocol::Turn,
    message_times: BTreeMap<ash_protocol::ItemId, u64>,
}

fn error(value: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(sql_error(value))
}

const MIGRATOR: Migrator<'_> = Migrator::new(
    "thread-history-index",
    &[
        Migration::baseline(2, |tx, v| Box::pin(upgrade_to_v2(tx, v))),
        Migration::sql(
            3,
            include_str!("../../migrations/thread-history-index/0003_message_search.sql"),
        ),
    ],
);

pub(super) async fn create_schema(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    MIGRATOR
        .run_async(connection)
        .await
        .map_err(ThreadStoreError::Storage)
}

async fn upgrade_to_v2(
    transaction: &mut sqlx::SqliteConnection,
    version: Option<u32>,
) -> Result<(), String> {
    if version == Some(1) {
        sqlx::raw_sql(include_str!(
            "../../migrations/thread-history-index/0002_reset_whole_turn_cache.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())
        .map_err(sql_error)?;
    }
    sqlx::raw_sql(include_str!(
        "../../migrations/thread-history-index/0002_item_index.sql"
    ))
    .execute(&mut *transaction)
    .await
    .map(|_| ())
    .map_err(sql_error)
}

pub(super) async fn sequence(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
) -> Result<Option<u64>, ThreadStoreError> {
    sqlx::query("SELECT sequence FROM thread_history_index WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
        .fetch_optional(&mut *connection)
        .await
        .map_err(error)?
        .map(|sequence| from_sql_integer(sequence).map_err(error))
        .transpose()
}

pub(super) async fn write(
    connection: &mut sqlx::SqliteConnection,
    index: &ThreadHistoryIndexUpdate,
    expected: u64,
) -> Result<(), ThreadStoreError> {
    let thread_id = &index.thread.thread_id;
    if index.mode == ThreadHistoryIndexMode::Update
        && sqlx::query_scalar::<_, i64>(
            "SELECT sequence FROM thread_history_index WHERE thread_id = ?1",
        )
        .bind(thread_id.as_str())
        .fetch_optional(&mut *connection)
        .await
        .map_err(error)?
        .map(|seq| from_sql_integer(seq).map_err(error))
        .transpose()?
            != Some(expected)
    {
        return Err(error("Thread history index update has no matching base"));
    }
    let header = Header {
        thread: index.thread.clone(),
        turn_count: index.turn_count,
        pending_interactions: index.pending_interactions.clone(),
        agent_tree: Some(index.agent_tree.clone()),
        voice_transcripts: Some(index.voice_transcripts.clone()),
    };
    let json = serde_json::to_string(&header).map_err(error)?;
    sqlx::query(
        "INSERT INTO thread_history_index(thread_id, sequence, header_json,
            header_digest) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(thread_id) DO UPDATE SET sequence=excluded.sequence,
            header_json=excluded.header_json, header_digest=excluded.header_digest",
    )
    .bind(thread_id.as_str())
    .bind(to_sql_integer(index.thread.sequence).map_err(error)?)
    .bind(&json)
    .bind(ContentDigest::sha256(json.as_bytes()).as_str())
    .execute(&mut *connection)
    .await
    .map_err(error)?;
    if index.mode == ThreadHistoryIndexMode::Replace {
        sqlx::query("DELETE FROM thread_history_turns WHERE thread_id = ?1")
            .bind(thread_id.as_str())
            .execute(&mut *connection)
            .await
            .map_err(error)?;
    }
    for entry in &index.turns {
        let old_count = sqlx::query_scalar::<_, i64>(
            "SELECT item_count FROM thread_history_turns WHERE thread_id = ?1 AND turn_id = ?2",
        )
        .bind(thread_id.as_str())
        .bind(entry.turn.turn_id.as_str())
        .fetch_optional(&mut *connection)
        .await
        .map_err(error)?
        .unwrap_or(0);
        let old_count = usize::try_from(old_count).map_err(error)?;
        if old_count > entry.turn.items.len() {
            return Err(error("Thread history items are not append-only"));
        }
        let json = serde_json::to_string(&TurnHeader {
            turn: turn_metadata(&entry.turn),
            message_times: entry.message_times.clone(),
        })
        .map_err(error)?;
        sqlx::query(
            "INSERT INTO thread_history_turns(thread_id, turn_id, ordinal, turn_json,
                turn_digest, item_count) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(thread_id, turn_id) DO UPDATE SET ordinal=excluded.ordinal,
                turn_json=excluded.turn_json, turn_digest=excluded.turn_digest,
                item_count=excluded.item_count",
        )
        .bind(thread_id.as_str())
        .bind(entry.turn.turn_id.as_str())
        .bind(i64::try_from(entry.ordinal).map_err(error)?)
        .bind(&json)
        .bind(ContentDigest::sha256(json.as_bytes()).as_str())
        .bind(i64::try_from(entry.turn.items.len()).map_err(error)?)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
        // Completed items are immutable. Metadata changes and new items never rewrite old bodies.
        for (ordinal, item) in entry.turn.items.iter().enumerate().skip(old_count) {
            let json = serde_json::to_string(item).map_err(error)?;
            sqlx::query(
                "INSERT INTO thread_history_items(thread_id, turn_id, ordinal, item_json,
                    item_digest) VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(thread_id.as_str())
            .bind(entry.turn.turn_id.as_str())
            .bind(i64::try_from(ordinal).map_err(error)?)
            .bind(&json)
            .bind(ContentDigest::sha256(json.as_bytes()).as_str())
            .execute(&mut *connection)
            .await
            .map_err(error)?;
            if let ash_protocol::ThreadItem::UserMessage { text, .. } = item {
                let key = sqlx::query(
                    "INSERT INTO session_search_keys(thread_id, turn_id, ordinal)
                     VALUES (?1, ?2, ?3)",
                )
                .bind(thread_id.as_str())
                .bind(entry.turn.turn_id.as_str())
                .bind(i64::try_from(ordinal).map_err(error)?)
                .execute(&mut *connection)
                .await
                .map_err(error)?;
                sqlx::query("INSERT INTO session_message_search(rowid, body) VALUES (?1, ?2)")
                    .bind(key.last_insert_rowid())
                    .bind(text)
                    .execute(&mut *connection)
                    .await
                    .map_err(error)?;
            }
        }
    }
    Ok(())
}

async fn read_header(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
) -> Result<Option<Header>, ThreadStoreError> {
    let row = sqlx::query(
        "SELECT cache.sequence, cache.header_json, cache.header_digest, streams.current_sequence
         FROM thread_history_index AS cache JOIN thread_streams AS streams USING(thread_id) WHERE thread_id = ?1",
    ).bind(thread_id.as_str()).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get::<i64,_>(0)?, row.try_get::<String,_>(1)?, row.try_get::<String,_>(2)?, row.try_get::<i64,_>(3)?))).fetch_optional(&mut *connection).await.map_err(error)?;
    let Some((sequence, json, digest, current)) = row else {
        return Ok(None);
    };
    if sequence != current || ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Ok(None);
    }
    let Ok(header) = serde_json::from_str::<Header>(&json) else {
        return Ok(None);
    };
    if header.thread.sequence != from_sql_integer(current).map_err(error)?
        || header.thread.thread_id != *thread_id
        || !header.thread.turns.is_empty()
    {
        return Ok(None);
    }
    Ok(Some(header))
}

pub(super) async fn read_item(
    connection: &mut sqlx::SqliteConnection,
    session_id: &ash_protocol::SessionId,
    thread_id: &ThreadId,
    turn_id: &ash_protocol::TurnId,
    ordinal: u32,
) -> Result<Option<Option<ash_protocol::ThreadItem>>, ThreadStoreError> {
    let Some(header) = read_header(connection, thread_id).await? else {
        return Ok(None);
    };
    if header.thread.session_id != *session_id {
        return Ok(Some(None));
    }
    let row = sqlx::query(
        "SELECT item_json, item_digest FROM thread_history_items WHERE thread_id = ?1 AND turn_id = ?2 AND ordinal = ?3",
    ).bind(thread_id.as_str()).bind(turn_id.as_str()).bind(&ordinal).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get::<String,_>(0)?, row.try_get::<String,_>(1)?))).fetch_optional(&mut *connection).await.map_err(error)?;
    let Some((json, digest)) = row else {
        return Ok(Some(None));
    };
    let Ok(item) = serde_json::from_str::<ash_protocol::ThreadItem>(&json) else {
        return Ok(None);
    };
    if item.turn_id() != turn_id || ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Ok(None);
    }
    Ok(Some(Some(item)))
}

pub(super) async fn read(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
    window: &ThreadHistoryWindow,
) -> Result<Option<ThreadHistoryPage>, ThreadStoreError> {
    let Some(mut header) = read_header(connection, thread_id).await? else {
        return Ok(None);
    };
    let (end, limit) = match window {
        ThreadHistoryWindow::Latest { turn_limit } => {
            (header.turn_count, turn_limit.get() as usize)
        }
        ThreadHistoryWindow::Before {
            turn_id,
            turn_limit,
        } => {
            let ordinal = sqlx::query(
                "SELECT ordinal FROM thread_history_turns WHERE thread_id = ?1 AND turn_id = ?2",
            )
            .bind(thread_id.as_str())
            .bind(turn_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(error)?;
            let Some(ordinal) = ordinal else {
                // Only the canonical history can distinguish an unknown Turn from a missing index row.
                return Ok(None);
            };
            (
                usize::try_from(ordinal).map_err(error)?,
                turn_limit.get() as usize,
            )
        }
    };
    if end > header.turn_count {
        return Ok(None);
    }
    let start = end.saturating_sub(limit);

    let rows = sqlx::query(
        "SELECT ordinal, turn_id, turn_json, turn_digest, item_count FROM thread_history_turns
         WHERE thread_id = ?1 AND ordinal >= ?2 AND ordinal < ?3 ORDER BY ordinal",
    )
    .bind(thread_id.as_str())
    .bind(i64::try_from(start).map_err(error)?)
    .bind(i64::try_from(end).map_err(error)?)
    .fetch_all(&mut *connection)
    .await
    .map(|rows| {
        rows.into_iter()
            .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                Ok((
                    row.try_get::<i64, _>(0)?,
                    row.try_get::<String, _>(1)?,
                    row.try_get::<String, _>(2)?,
                    row.try_get::<String, _>(3)?,
                    row.try_get::<i64, _>(4)?,
                ))
            })
    })
    .map_err(error)?;
    let mut transcript =
        header
            .voice_transcripts
            .take()
            .map(|voice_transcripts| ThreadTranscriptMetadata {
                voice_transcripts,
                message_times: BTreeMap::new(),
            });
    for row in rows {
        let (ordinal, turn_id, json, digest, item_count) = row.map_err(error)?;
        let mut turn = match serde_json::from_str::<TurnHeader>(&json) {
            Ok(row) => {
                if let Some(transcript) = &mut transcript {
                    transcript.message_times.extend(row.message_times);
                }
                row.turn
            }
            Err(_) => {
                // Older rows stored just the Turn and did not index message times.
                transcript = None;
                let Ok(turn) = serde_json::from_str::<ash_protocol::Turn>(&json) else {
                    return Ok(None);
                };
                turn
            }
        };
        if ContentDigest::sha256(json.as_bytes()).as_str() != digest
            || turn.turn_id.as_str() != turn_id
            || usize::try_from(ordinal).map_err(error)? != start + header.thread.turns.len()
            || !turn.items.is_empty()
        {
            return Ok(None);
        }

        let rows = sqlx::query(
            "SELECT ordinal, item_json, item_digest FROM thread_history_items WHERE thread_id = ?1 AND turn_id = ?2 ORDER BY ordinal",
        ).bind(thread_id.as_str()).bind(&turn_id).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((
                    row.try_get::<i64,_>(0)?,
                    row.try_get::<String,_>(1)?,
                    row.try_get::<String,_>(2)?,
                ))
            }))
            .map_err(error)?;
        for row in rows {
            let (ordinal, json, digest) = row.map_err(error)?;
            let Ok(item) = serde_json::from_str::<ash_protocol::ThreadItem>(&json) else {
                return Ok(None);
            };
            if ContentDigest::sha256(json.as_bytes()).as_str() != digest
                || item.turn_id() != &turn.turn_id
                || usize::try_from(ordinal).ok() != Some(turn.items.len())
            {
                return Ok(None);
            }
            turn.items.push(item);
        }
        if usize::try_from(item_count).ok() != Some(turn.items.len()) {
            return Ok(None);
        }
        header.thread.turns.push(turn);
    }
    if header.thread.turns.len() != end - start {
        return Ok(None);
    }
    Ok(Some(ThreadHistoryPage {
        thread: header.thread,
        has_older_turns: start > 0,
        pending_interactions: header.pending_interactions,
        agent_tree: header.agent_tree,
        transcript,
    }))
}

fn turn_metadata(turn: &ash_protocol::Turn) -> ash_protocol::Turn {
    ash_protocol::Turn {
        turn_id: turn.turn_id.clone(),
        status: turn.status,
        kind: turn.kind,

        instructions: turn.instructions.clone(),
        directory: turn.directory.clone(),
        model: turn.model.clone(),
        model_routing: turn.model_routing,
        reasoning_effort: turn.reasoning_effort,
        advisor: turn.advisor.clone(),
        tool_profile: turn.tool_profile.clone(),
        tool_mode: turn.tool_mode,
        approval_mode: turn.approval_mode,
        usage: turn.usage.clone(),
        context_usage: turn.context_usage.clone(),
        items: Vec::new(),
        plan: turn.plan.clone(),
        pending_interaction: turn.pending_interaction.clone(),
        started_tool_call_ids: turn.started_tool_call_ids.clone(),
        skill_loads: turn.skill_loads.clone(),
        error: turn.error.clone(),
    }
}
