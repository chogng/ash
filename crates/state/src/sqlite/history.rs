use ash_history::HistoryPrefix;
use ash_history::StoredEvent;
use ash_protocol::ContentDigest;
use ash_protocol::HistoryPrefixRef;
use ash_thread_store::ThreadStoreError;
use sqlx::Row;

pub(super) fn error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(error.to_string())
}

pub(super) async fn write_record(
    connection: &mut sqlx::SqliteConnection,
    record: &StoredEvent,
) -> Result<String, ThreadStoreError> {
    let existing = sqlx::query_scalar::<_, String>(
        "SELECT record_digest FROM thread_events WHERE event_id = ?1 AND thread_id = ?2
            AND sequence = ?3
         UNION SELECT links.record_digest FROM history_prefix_records links JOIN
            history_prefixes prefixes ON prefixes.digest = links.prefix_digest
         WHERE prefixes.source_thread_id = ?2 AND links.sequence = ?3 LIMIT 1",
    )
    .bind(&record.event_id.0)
    .bind(record.thread_id.as_str())
    .bind(i64::try_from(record.sequence).map_err(error)?)
    .fetch_optional(&mut *connection)
    .await
    .map_err(error)?;
    if let Some(digest) = existing {
        let json: String = sqlx::query_scalar::<_, String>(
            "SELECT record_json FROM history_records WHERE digest = ?1",
        )
        .bind(&digest)
        .fetch_one(&mut *connection)
        .await
        .map_err(error)?;
        if decode_record(&json, &digest)? != *record {
            return Err(error("retained event identity has conflicting content"));
        }
        return Ok(digest);
    }
    let json = serde_json::to_string(record).map_err(error)?;
    insert_blob(connection, record, &json).await
}

async fn migrate_blob(
    connection: &mut sqlx::SqliteConnection,
    json: &str,
) -> Result<String, ThreadStoreError> {
    let digest = ContentDigest::sha256(json.as_bytes()).as_str().to_string();
    sqlx::query("INSERT OR IGNORE INTO history_records (digest, record_json) VALUES (?1, ?2)")
        .bind(&digest)
        .bind(&json)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
    let record: StoredEvent = serde_json::from_str(json).map_err(error)?;
    for checkpoint in ash_history::repository_checkpoints(&record.event) {
        sqlx::query(
            "INSERT OR IGNORE INTO history_workspace_refs (record_digest, reference, git_directory, checkpoint_json) VALUES (?1, ?2, ?3, ?4)",
        ).bind(&digest).bind(&checkpoint.reference).bind(&checkpoint.git_directory).bind(serde_json::to_string(checkpoint).map_err(error)?).execute(&mut *connection).await.map_err(error)?;
    }
    Ok(digest)
}

async fn insert_blob(
    connection: &mut sqlx::SqliteConnection,
    record: &StoredEvent,
    json: &str,
) -> Result<String, ThreadStoreError> {
    let digest = ContentDigest::sha256(json.as_bytes()).as_str().to_string();
    sqlx::query("INSERT OR IGNORE INTO history_records (digest, record_json) VALUES (?1, ?2)")
        .bind(&digest)
        .bind(json)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
    for checkpoint in ash_history::repository_checkpoints(&record.event) {
        sqlx::query(
            "INSERT OR IGNORE INTO history_workspace_refs (record_digest, reference,
                git_directory, checkpoint_json) VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(&digest)
        .bind(&checkpoint.reference)
        .bind(&checkpoint.git_directory)
        .bind(serde_json::to_string(checkpoint).map_err(error)?)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
    }
    Ok(digest)
}

pub(super) async fn write_prefix(
    connection: &mut sqlx::SqliteConnection,
    prefix: &HistoryPrefix,
) -> Result<(), ThreadStoreError> {
    let reference = prefix.reference().map_err(error)?;
    sqlx::query(
        "INSERT OR IGNORE INTO history_prefixes (digest, source_thread_id,
            source_sequence) VALUES (?1, ?2, ?3)",
    )
    .bind(reference.digest.as_str())
    .bind(reference.source_thread_id.as_str())
    .bind(i64::try_from(reference.source_sequence).map_err(error)?)
    .execute(&mut *connection)
    .await
    .map_err(error)?;
    for event in &prefix.events {
        let record_digest = write_record(connection, event).await?;
        sqlx::query(
            "INSERT OR IGNORE INTO history_prefix_records (prefix_digest, sequence,
                record_digest) VALUES (?1, ?2, ?3)",
        )
        .bind(reference.digest.as_str())
        .bind(i64::try_from(event.sequence).map_err(error)?)
        .bind(record_digest)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
        for prefix in event.event.history_prefixes() {
            verify_prefix(connection, prefix).await?;
            sqlx::query(
                "INSERT OR IGNORE INTO history_prefix_links (prefix_digest, child_digest) VALUES
                    (?1, ?2)",
            )
            .bind(reference.digest.as_str())
            .bind(prefix.digest.as_str())
            .execute(&mut *connection)
            .await
            .map_err(error)?;
        }
    }
    verify_prefix(connection, &reference).await?;
    Ok(())
}

pub(super) async fn read_prefix(
    connection: &mut sqlx::SqliteConnection,
    reference: &HistoryPrefixRef,
) -> Result<HistoryPrefix, ThreadStoreError> {
    let header = sqlx::query(
        "SELECT source_thread_id, source_sequence FROM history_prefixes WHERE digest = ?1",
    )
    .bind(reference.digest.as_str())
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok((row.try_get::<String, _>(0)?, row.try_get::<i64, _>(1)?))
    })
    .fetch_optional(&mut *connection)
    .await
    .map_err(error)?
    .ok_or_else(|| error("retained history prefix is missing"))?;
    if header.0 != reference.source_thread_id.as_str()
        || u64::try_from(header.1).map_err(error)? != reference.source_sequence
    {
        return Err(error(
            "history prefix source metadata disagrees with its reference",
        ));
    }

    let events = sqlx::query(
        "SELECT records.record_json, records.digest FROM history_prefix_records AS links JOIN history_records AS records ON records.digest = links.record_digest WHERE links.prefix_digest = ?1 ORDER BY links.sequence",
    ).bind(reference.digest.as_str()).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
            Ok((row.try_get::<String,_>(0)?, row.try_get::<String,_>(1)?))
        }))
        .map_err(error)?
        .map(|row| {
            let (json, digest) = row.map_err(error)?;
            decode_record(&json, &digest)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let prefix = HistoryPrefix { events };
    prefix.validate(reference).map_err(error)?;
    Ok(prefix)
}

pub(super) async fn verify_prefix(
    connection: &mut sqlx::SqliteConnection,
    reference: &HistoryPrefixRef,
) -> Result<(), ThreadStoreError> {
    let header = sqlx::query_as::<_, (String, i64)>(
        "SELECT source_thread_id, source_sequence FROM history_prefixes WHERE digest = ?1",
    )
    .bind(reference.digest.as_str())
    .fetch_optional(&mut *connection)
    .await
    .map_err(error)?
    .ok_or_else(|| error("retained history prefix is missing"))?;
    if header.0 != reference.source_thread_id.as_str()
        || u64::try_from(header.1).map_err(error)? != reference.source_sequence
    {
        return Err(error(
            "history prefix source metadata disagrees with its reference",
        ));
    }
    let events = sqlx::query_as::<_, (String, String)>(
        "SELECT records.record_json, records.digest FROM history_prefix_records AS links
            JOIN history_records AS records ON records.digest = links.record_digest WHERE
            links.prefix_digest = ?1 ORDER BY links.sequence",
    )
    .bind(reference.digest.as_str())
    .fetch_all(connection)
    .await
    .map_err(error)?
    .into_iter()
    .map(|(json, digest)| decode_record(&json, &digest))
    .collect::<Result<Vec<_>, _>>()?;
    HistoryPrefix { events }.validate(reference).map_err(error)
}

pub(super) fn decode_record(json: &str, digest: &str) -> Result<StoredEvent, ThreadStoreError> {
    if ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Err(error("retained history record digest mismatch"));
    }
    serde_json::from_str(json).map_err(error)
}

pub(super) async fn bind_prefix(
    connection: &mut sqlx::SqliteConnection,
    event: &StoredEvent,
) -> Result<(), ThreadStoreError> {
    for prefix in event.event.history_prefixes() {
        verify_prefix(connection, prefix).await?;
        sqlx::query(
            "INSERT OR IGNORE INTO thread_history_prefixes (thread_id, prefix_digest) VALUES
                (?1, ?2)",
        )
        .bind(event.thread_id.as_str())
        .bind(prefix.digest.as_str())
        .execute(&mut *connection)
        .await
        .map_err(error)?;
    }
    Ok(())
}

/// Reclaims only prefixes and original record blobs unreachable from every remaining Thread.
pub(super) async fn collect(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    sqlx::raw_sql("CREATE TEMP TABLE retained_prefixes AS
        WITH RECURSIVE retained(digest) AS (
            SELECT prefix_digest FROM thread_history_prefixes
            UNION SELECT links.child_digest FROM history_prefix_links links JOIN retained ON links.prefix_digest = retained.digest
        ) SELECT digest FROM retained;
        DELETE FROM history_prefix_links WHERE prefix_digest NOT IN (SELECT digest FROM retained_prefixes);
        DELETE FROM history_prefix_records WHERE prefix_digest NOT IN (SELECT digest FROM retained_prefixes);
        DELETE FROM history_prefixes WHERE digest NOT IN (SELECT digest FROM retained_prefixes);
        DROP TABLE retained_prefixes;
        CREATE TEMP TABLE unused_history AS SELECT digest FROM history_records WHERE digest NOT IN (SELECT record_digest FROM thread_events)
            AND digest NOT IN (SELECT record_digest FROM history_prefix_records);").execute(&mut *connection).await.map(|_|()).map_err(error)?;
    let checkpoints = {
        sqlx::query(
            "SELECT DISTINCT checkpoint_json FROM history_workspace_refs WHERE record_digest IN (SELECT digest FROM unused_history)",
        ).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow|  row.try_get::<String,_>(0)))
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?
    };
    sqlx::raw_sql("DELETE FROM history_workspace_refs WHERE record_digest IN (SELECT digest FROM unused_history);
        DELETE FROM history_records WHERE digest IN (SELECT digest FROM unused_history); DROP TABLE unused_history;").execute(&mut *connection).await.map(|_|()).map_err(error)?;
    for json in checkpoints {
        let checkpoint: ash_protocol::RepositoryCheckpoint =
            serde_json::from_str(&json).map_err(error)?;
        let retained = sqlx::query(
            "SELECT 1 FROM history_workspace_refs WHERE reference = ?1 AND git_directory = ?2 LIMIT 1",
        ).bind(&checkpoint.reference).bind(&checkpoint.git_directory).try_map(|_| Ok(())).fetch_optional(&mut *connection).await.map_err(error)?.is_some();
        if !retained {
            sqlx::query(
                "INSERT OR IGNORE INTO history_checkpoint_cleanup (cleanup_key, checkpoint_json) VALUES (?1, ?2)",
            ).bind(ContentDigest::sha256(json.as_bytes()).as_str()).bind(&json).execute(&mut *connection).await.map_err(error)?;
        }
    }
    Ok(())
}

pub(super) async fn create_schema(connection: &mut sqlx::SqliteConnection) -> Result<(), String> {
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/0007_history_prefixes.sql"
    ))
    .execute(&mut *connection)
    .await
    .map(|_| ())
    .map_err(|error| error.to_string())
}

/// Moves existing immutable bytes into shared record storage without rewriting their envelopes.
pub(super) async fn migrate_records(connection: &mut sqlx::SqliteConnection) -> Result<(), String> {
    let rows = {
        sqlx::query(
            "SELECT thread_id, sequence, event_id, schema_version, envelope_json FROM thread_events",
        ).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((
                    row.try_get::<String,_>(0)?,
                    row.try_get::<i64,_>(1)?,
                    row.try_get::<String,_>(2)?,
                    row.try_get::<i64,_>(3)?,
                    row.try_get::<String,_>(4)?,
                ))
            }))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/0007_thread_event_refs.sql"
    ))
    .execute(&mut *connection)
    .await
    .map(|_| ())
    .map_err(|error| error.to_string())?;
    for (thread, sequence, event, version, json) in rows {
        let digest = migrate_blob(connection, &json)
            .await
            .map_err(|error| error.to_string())?;
        sqlx::query("INSERT INTO thread_event_refs VALUES (?1, ?2, ?3, ?4, ?5)")
            .bind(&thread)
            .bind(&sequence)
            .bind(&event)
            .bind(&version)
            .bind(&digest)
            .execute(&mut *connection)
            .await
            .map_err(|error| error.to_string())?;
    }
    sqlx::raw_sql(include_str!(
        "../../migrations/event-store/legacy/0007_replace_thread_events.sql"
    ))
    .execute(&mut *connection)
    .await
    .map(|_| ())
    .map_err(|error| error.to_string())
}
