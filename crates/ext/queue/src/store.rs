use crate::Delivery;
use crate::QueueError;
use crate::QueueInput;
use crate::QueueStatus;
use crate::QueuedMessage;
use crate::ReferenceReadScope;
use ash_sqlite::Database;
use protocol::CommandId;
use protocol::SessionId;
use protocol::ThreadId;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

// Version 5 is already recorded in current profiles. Its request rewrite has been removed.
const QUEUE_SCHEMA_VERSION: u32 = 6;
const MIGRATIONS: &[(u32, &str)] = &[
    (1, include_str!("../migrations/0001_queue.sql")),
    (2, include_str!("../migrations/0002_approval_modes.sql")),
    (
        3,
        include_str!("../migrations/0003_reference_read_scope.sql"),
    ),
    (
        4,
        include_str!("../migrations/0004_scoped_invalidations.sql"),
    ),
    (6, include_str!("../migrations/0006_active_messages.sql")),
];

/// A worker owns its place in the cross-thread scan. Edits can give different
/// threads the same sort key, so the immutable position breaks ties.
#[derive(Clone, Copy)]
pub(crate) struct CandidateCursor {
    sort_key: i64,
    position: i64,
}

pub(crate) struct CandidatePage {
    pub messages: Vec<QueuedMessage>,
    /// None wraps the worker to the first head on its next scan.
    pub next: Option<CandidateCursor>,
}

const INVALIDATION_HISTORY: i64 = 2048;

/// A persisted queue change, including deletion of all queue entries for a Session.
pub struct QueueChange {
    pub session_id: SessionId,
    pub thread_id: Option<ThreadId>,
}

pub struct QueueStore {
    connection: Database,
    wake: std::sync::Condvar,
    signal: Mutex<u64>,
}

impl QueueStore {
    pub fn wake(&self) {
        let mut signal = self.signal.lock().expect("queue wake lock poisoned");
        *signal = signal.wrapping_add(1);
        self.wake.notify_all();
    }
    pub(crate) fn wake_generation(&self) -> u64 {
        *self.signal.lock().expect("queue wake lock poisoned")
    }

    pub(crate) fn wait(&self, observed: u64, timeout: Duration) {
        let signal = self.signal.lock().expect("queue wake lock poisoned");
        drop(
            self.wake
                .wait_timeout_while(signal, timeout, |signal| *signal == observed)
                .expect("queue wake lock poisoned"),
        );
    }

    pub async fn open(path: &Path) -> Result<Self, QueueError> {
        let db = Database::open(path, ash_sqlite::SqliteDurability::Durable)
            .await
            .map_err(QueueError::Storage)?;
        let mut connection = db.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::raw_sql(
            "CREATE TABLE IF NOT EXISTS queue_metadata (
                 id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL, revision INTEGER NOT NULL
             );",
        ).execute(&mut *transaction).await?;
        let version: Option<u32> =
            sqlx::query_scalar("SELECT version FROM queue_metadata WHERE id = 1")
                .fetch_optional(&mut *transaction)
                .await?;
        if let Some(version) = version
            && !(1..=QUEUE_SCHEMA_VERSION).contains(&version)
        {
            return Err(QueueError::Storage(format!(
                "unsupported queue schema {version}"
            )));
        }
        let installed_version = version.unwrap_or(0);
        for &(_, sql) in MIGRATIONS
            .iter()
            .skip_while(|(target, _)| *target <= installed_version)
        {
            sqlx::raw_sql(sql).execute(&mut *transaction).await?;
        }
        if version != Some(QUEUE_SCHEMA_VERSION) {
            sqlx::query(
                "INSERT INTO queue_metadata (id, version, revision) VALUES (1, ?1, 0) ON
                 CONFLICT(id) DO UPDATE SET version = excluded.version",
            )
            .bind(QUEUE_SCHEMA_VERSION)
            .execute(&mut *transaction)
            .await?;
        }
        transaction.commit().await?;
        drop(connection);
        Ok(Self {
            connection: db,
            wake: std::sync::Condvar::new(),
            signal: Mutex::new(0),
        })
    }

    pub async fn delete_session(&self, session: &SessionId) -> Result<(), QueueError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        if sqlx::query("DELETE FROM queued_messages WHERE session_id=?1")
            .bind(session.as_str())
            .execute(&mut *transaction)
            .await?
            .rows_affected()
            > 0
        {
            next_revision(&mut transaction, session, None).await?;
        }
        transaction.commit().await?;
        self.wake();
        Ok(())
    }

    pub async fn get(&self, id: &CommandId) -> Result<Option<QueuedMessage>, QueueError> {
        read(&mut *self.connection.lock().await, id).await
    }

    /// Read the authority stored with this exact revision, including after a worker restart.
    pub async fn reference_read_scope(
        &self,
        message: &QueuedMessage,
    ) -> Result<Option<ReferenceReadScope>, QueueError> {
        Ok(sqlx::query_scalar::<_, bool>(
            "SELECT profile_reference_reads FROM queued_messages WHERE id=?1 AND revision=?2",
        )
        .bind(message.request.command_id.as_str())
        .bind(message.revision)
        .fetch_optional(&mut *self.connection.lock().await)
        .await?
        .map(|profile| {
            if profile {
                ReferenceReadScope::Profile
            } else {
                ReferenceReadScope::Workspace
            }
        }))
    }

    pub async fn edit(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandId,
        expected_revision: i64,
        edit: &crate::QueueEdit,
    ) -> Result<QueuedMessage, QueueError> {
        self.edit_scoped(
            session,
            thread,
            id,
            expected_revision,
            edit,
            ReferenceReadScope::Workspace,
        )
        .await
    }

    pub async fn edit_scoped(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandId,
        expected_revision: i64,
        edit: &crate::QueueEdit,
        scope: ReferenceReadScope,
    ) -> Result<QueuedMessage, QueueError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let mut message = read(&mut transaction, id)
            .await?
            .ok_or(QueueError::NotFound)?;
        if &message.request.session_id != session || &message.request.thread_id != thread {
            return Err(QueueError::NotFound);
        }
        if message.revision != expected_revision {
            return Err(QueueError::Conflict);
        }
        if !matches!(
            message.status,
            QueueStatus::Pending | QueueStatus::Paused | QueueStatus::Rejected
        ) {
            return Err(QueueError::Busy);
        }
        let revision = next_revision(&mut transaction, session, Some(thread)).await?;
        let mut status = match message.status {
            QueueStatus::Paused => "paused",
            QueueStatus::Rejected => "rejected",
            _ => "pending",
        };
        match edit {
            crate::QueueEdit::Pause => status = "paused",
            crate::QueueEdit::Resume => {
                if message.status != QueueStatus::Paused {
                    return Err(QueueError::Invalid(
                        "only paused messages can resume".into(),
                    ));
                }
                status = "pending";
            }
            crate::QueueEdit::ReplaceText {
                text,
                task_command,
                command_interpretation,
            }
            | crate::QueueEdit::ReplaceTextWithDelivery {
                text,
                task_command,
                command_interpretation,
                ..
            } => {
                if message.status != QueueStatus::Paused || text.trim().is_empty() {
                    return Err(QueueError::Invalid(
                        "pause the message before editing nonempty text".into(),
                    ));
                }
                let mut replaced = false;
                message.request.input.retain_mut(|item| {
                    if let protocol::UserInput::Text { text: previous } = item {
                        if replaced {
                            return false;
                        }
                        *previous = text.clone();
                        replaced = true;
                    }
                    true
                });
                if !replaced {
                    message
                        .request
                        .input
                        .push(protocol::UserInput::Text { text: text.clone() });
                }
                message.request.task_command = *task_command;
                if let Some(interpretation) = command_interpretation {
                    message.request.command_interpretation = *interpretation;
                }
                if let crate::QueueEdit::ReplaceTextWithDelivery { delivery, .. } = edit {
                    message.request.steer_turn = match delivery {
                        crate::QueueDelivery::Queued => None,
                        crate::QueueDelivery::Immediate => None,
                        crate::QueueDelivery::Steering { turn_id } => Some(turn_id.clone()),
                    };
                }
                status = "pending";
            }
            crate::QueueEdit::Replace {
                input,
                task_command,
                command_interpretation,
            } => {
                if message.status != QueueStatus::Paused || input.is_empty() {
                    return Err(QueueError::Invalid(
                        "pause the message before editing".into(),
                    ));
                }
                message.request.input = input.clone();
                message.request.task_command = *task_command;
                if let Some(interpretation) = command_interpretation {
                    message.request.command_interpretation = *interpretation;
                }
                message.request.steer_turn = None;
                status = "pending";
            }
            crate::QueueEdit::Send { turn_id } => {
                message.request.steer_turn = turn_id.clone();
                status = "pending";
            }
            crate::QueueEdit::Move { direction } => {
                let position: i64 =
                    sqlx::query_scalar("SELECT sort_key FROM queued_messages WHERE id=?1")
                        .bind(id.as_str())
                        .fetch_one(&mut *transaction)
                        .await?;
                let query = match direction {
                    crate::QueueMove::Up => {
                        "SELECT id,sort_key FROM queued_messages WHERE thread_id=?1 AND sort_key<?2 AND status IN ('pending','paused','rejected') ORDER BY sort_key DESC LIMIT 1"
                    }
                    crate::QueueMove::Down => {
                        "SELECT id,sort_key FROM queued_messages WHERE thread_id=?1 AND sort_key>?2 AND status IN ('pending','paused','rejected') ORDER BY sort_key LIMIT 1"
                    }
                };
                if let Some((other, key)) = sqlx::query_as::<_, (String, i64)>(query)
                    .bind(thread.as_str())
                    .bind(position)
                    .fetch_optional(&mut *transaction)
                    .await?
                {
                    sqlx::query("UPDATE queued_messages SET sort_key=?2,revision=?3 WHERE id=?1")
                        .bind(other)
                        .bind(position)
                        .bind(revision)
                        .execute(&mut *transaction)
                        .await?;
                    sqlx::query("UPDATE queued_messages SET sort_key=?2 WHERE id=?1")
                        .bind(id.as_str())
                        .bind(key)
                        .execute(&mut *transaction)
                        .await?;
                }
            }
        }
        if message.request.task_command.is_some() && message.request.steer_turn.is_some() {
            return Err(QueueError::Invalid(
                "task commands require a new request".into(),
            ));
        }
        // Replacements carry the editor's scope. Resuming or editing text can only
        // narrow the scope of retained references.
        if matches!(edit, crate::QueueEdit::Replace { .. })
            || (matches!(scope, ReferenceReadScope::Workspace)
                && matches!(
                    edit,
                    crate::QueueEdit::Resume
                        | crate::QueueEdit::Send { .. }
                        | crate::QueueEdit::ReplaceText { .. }
                        | crate::QueueEdit::ReplaceTextWithDelivery { .. }
                ))
        {
            sqlx::query("UPDATE queued_messages SET profile_reference_reads=?2 WHERE id=?1")
                .bind(id.as_str())
                .bind(matches!(scope, ReferenceReadScope::Profile))
                .execute(&mut *transaction)
                .await?;
        }
        // Steering targets the active Turn, so an older queued Turn must not block it.
        // Move it with its frozen text and delivery target in the same transaction.
        if matches!(
            edit,
            crate::QueueEdit::Send { .. }
                | crate::QueueEdit::ReplaceTextWithDelivery {
                    delivery: crate::QueueDelivery::Immediate
                        | crate::QueueDelivery::Steering { .. },
                    ..
                }
        ) {
            let first: i64 =
                sqlx::query_scalar("SELECT min(sort_key) FROM queued_messages WHERE thread_id=?1")
                    .bind(thread.as_str())
                    .fetch_one(&mut *transaction)
                    .await?;
            let position = first
                .checked_sub(1)
                .ok_or_else(|| QueueError::Storage("queue ordering exhausted".into()))?;
            sqlx::query("UPDATE queued_messages SET sort_key=?2 WHERE id=?1")
                .bind(id.as_str())
                .bind(position)
                .execute(&mut *transaction)
                .await?;
        }
        let encoded = serde_json::to_string(&message.request)?;
        if encoded.len() > 1024 * 1024 {
            return Err(QueueError::Invalid("input exceeds 1 MiB".into()));
        }
        sqlx::query(
            "UPDATE queued_messages SET
             request=?2,status=?3,revision=?4,error=NULL,ready_at=0 WHERE id=?1",
        )
        .bind(id.as_str())
        .bind(encoded)
        .bind(status)
        .bind(revision)
        .execute(&mut *transaction)
        .await?;
        let result = read(&mut transaction, id)
            .await?
            .ok_or(QueueError::NotFound)?;
        transaction.commit().await?;
        self.wake();
        Ok(result)
    }

    pub async fn enqueue(&self, input: &QueueInput) -> Result<QueuedMessage, QueueError> {
        self.enqueue_scoped(input, ReferenceReadScope::Workspace)
            .await
    }

    pub async fn enqueue_scoped(
        &self,
        input: &QueueInput,
        scope: ReferenceReadScope,
    ) -> Result<QueuedMessage, QueueError> {
        let encoded = serde_json::to_string(input)?;
        if input.command_id.as_str().len() > 128
            || input.input.is_empty()
            || input.directory.as_ref().is_some_and(String::is_empty)
            || encoded.len() > 1024 * 1024
        {
            return Err(QueueError::Invalid(
                "input must be nonempty and at most 1 MiB".into(),
            ));
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        if let Some(existing) = read(&mut transaction, &input.command_id).await? {
            return if existing.request == *input {
                Ok(existing)
            } else {
                Err(QueueError::Conflict)
            };
        }
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM queued_messages WHERE thread_id=?1 AND status IN
             ('pending','paused','rejected','delivering')",
        )
        .bind(input.thread_id.as_str())
        .fetch_one(&mut *transaction)
        .await?;
        if count >= 128 {
            return Err(QueueError::Invalid(
                "a Thread can retain at most 128 pending messages".into(),
            ));
        }
        let revision =
            next_revision(&mut transaction, &input.session_id, Some(&input.thread_id)).await?;
        sqlx::query(
            "INSERT INTO
             queued_messages(id,session_id,thread_id,request,status,revision,profile_reference_reads)
             VALUES(?1,?2,?3,?4,'pending',?5,?6)",
        ).bind(input.command_id.as_str()).bind(input.session_id.as_str()).bind(input.thread_id.as_str()).bind(encoded).bind(revision).bind(matches!(scope, ReferenceReadScope::Profile)).execute(&mut *transaction).await?;
        sqlx::query("UPDATE queued_messages SET sort_key=position WHERE id=?1")
            .bind(input.command_id.as_str())
            .execute(&mut *transaction)
            .await?;
        let result = read(&mut transaction, &input.command_id)
            .await?
            .ok_or(QueueError::NotFound)?;
        transaction.commit().await?;
        self.wake();
        Ok(result)
    }

    pub async fn list(
        &self,
        session: &SessionId,
        thread: &ThreadId,
    ) -> Result<Vec<QueuedMessage>, QueueError> {
        let mut connection = self.connection.lock().await;
        // Select the bounded window by key before reading potentially large requests.
        let query = sqlx::query(
            "SELECT request,status,turn_id,error,revision FROM queued_messages WHERE
             position IN ( SELECT position FROM queued_messages WHERE session_id=?1 AND
             thread_id=?2 ORDER BY CASE WHEN status IN
             ('pending','paused','rejected','delivering') THEN 0 ELSE 1 END, position DESC
             LIMIT 256) ORDER BY sort_key,position",
        );
        query
            .bind(session.as_str())
            .bind(thread.as_str())
            .fetch_all(&mut *connection)
            .await?
            .iter()
            .map(decode_message)
            .collect()
    }
    pub async fn revision(&self) -> Result<i64, QueueError> {
        Ok(
            sqlx::query_scalar("SELECT revision FROM queue_metadata WHERE id=1")
                .fetch_one(&mut *self.connection.lock().await)
                .await?,
        )
    }
    /// None requests a full refresh when a reader has fallen behind the retained history.
    pub(crate) async fn changes_since(
        &self,
        previous: i64,
        revision: i64,
    ) -> Result<Option<Vec<QueueChange>>, QueueError> {
        if previous < revision.saturating_sub(INVALIDATION_HISTORY) {
            return Ok(None);
        }
        let mut connection = self.connection.lock().await;
        // Include newer external changes even if they committed after the revision sample.
        sqlx::query_as::<_, (String, String)>(
            "SELECT session_id, thread_id FROM queue_invalidations WHERE revision > ?1",
        )
        .bind(previous)
        .fetch_all(&mut *connection)
        .await?
        .into_iter()
        .map(|(session, thread)| {
            let session_id =
                SessionId::new(session).map_err(|error| QueueError::Storage(error.to_string()))?;
            let thread_id = if thread.is_empty() {
                None
            } else {
                Some(
                    ThreadId::new(thread)
                        .map_err(|error| QueueError::Storage(error.to_string()))?,
                )
            };
            Ok(QueueChange {
                session_id,
                thread_id,
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
    }

    pub async fn needs_host(&self) -> Result<bool, QueueError> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM queued_messages WHERE status IN
             ('pending','delivering'))",
        )
        .fetch_one(&mut *self.connection.lock().await)
        .await?)
    }

    pub async fn cancel(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandId,
        expected_revision: Option<i64>,
    ) -> Result<QueuedMessage, QueueError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let message = read(&mut transaction, id)
            .await?
            .ok_or(QueueError::NotFound)?;
        if &message.request.session_id != session || &message.request.thread_id != thread {
            return Err(QueueError::NotFound);
        }
        if expected_revision.is_some_and(|revision| revision != message.revision) {
            return Err(QueueError::Conflict);
        }
        match message.status {
            QueueStatus::Cancelled => return Ok(message),
            QueueStatus::Delivering | QueueStatus::Started => return Err(QueueError::Busy),
            QueueStatus::Rejected | QueueStatus::Paused | QueueStatus::Pending => {}
        }
        let revision = next_revision(&mut transaction, session, Some(thread)).await?;
        sqlx::query("UPDATE queued_messages SET status='cancelled', revision=?2 WHERE id=?1")
            .bind(id.as_str())
            .bind(revision)
            .execute(&mut *transaction)
            .await?;
        let result = read(&mut transaction, id)
            .await?
            .ok_or(QueueError::NotFound)?;
        transaction.commit().await?;
        self.wake();
        Ok(result)
    }

    pub(crate) async fn candidate_page(
        &self,
        now: i64,
        after: Option<CandidateCursor>,
    ) -> Result<CandidatePage, QueueError> {
        const PAGE_SIZE: usize = 128;
        let mut connection = self.connection.lock().await;
        let query = sqlx::query(concat!(
            "SELECT request,status,turn_id,error,revision,sort_key,position
             FROM queued_messages q
             WHERE (q.sort_key,q.position) > (?2,?3) AND ",
            include_str!("delivery_eligibility.sql"),
            " ORDER BY q.sort_key,q.position LIMIT ?4",
        ));
        let (key, position) = after.map_or((i64::MIN, 0), |c| (c.sort_key, c.position));
        let rows = query
            .bind(now)
            .bind(key)
            .bind(position)
            .bind((PAGE_SIZE + 1) as i64)
            .fetch_all(&mut *connection)
            .await?;
        let mut rows = rows.iter();
        let mut messages = Vec::new();
        while let Some(row) = rows.next() {
            messages.push(decode_message(row)?);
            // Probe the extra row without deserializing it or advancing past it.
            if messages.len() == PAGE_SIZE {
                let last = CandidateCursor {
                    sort_key: row.try_get(5)?,
                    position: row.try_get(6)?,
                };
                let next = rows.next().map(|_| last);
                return Ok(CandidatePage { messages, next });
            }
        }
        Ok(CandidatePage {
            messages,
            next: None,
        })
    }

    pub(crate) async fn claim(
        &self,
        message: &QueuedMessage,
        now: i64,
    ) -> Result<Option<QueuedMessage>, QueueError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        // A second connection can promote a different message while the executor
        // checks readiness. The former head's own revision does not change in that case.
        let changed = sqlx::query(concat!(
            "UPDATE queued_messages AS q SET status='delivering', lease_until=?4
                 WHERE q.id=?2 AND q.revision=?3 AND ",
            include_str!("delivery_eligibility.sql"),
        ))
        .bind(now)
        .bind(message.request.command_id.as_str())
        .bind(message.revision)
        .bind(now.saturating_add(60_000))
        .execute(&mut *transaction)
        .await?;
        if changed.rows_affected() == 0 {
            return Ok(None);
        }
        let revision = next_revision(
            &mut transaction,
            &message.request.session_id,
            Some(&message.request.thread_id),
        )
        .await?;
        sqlx::query("UPDATE queued_messages SET revision=?2 WHERE id=?1")
            .bind(message.request.command_id.as_str())
            .bind(revision)
            .execute(&mut *transaction)
            .await?;
        let result = read(&mut transaction, &message.request.command_id).await?;
        transaction.commit().await?;
        Ok(result)
    }

    pub(crate) async fn finish(
        &self,
        message: &QueuedMessage,
        delivery: &Delivery,
        now: i64,
    ) -> Result<(), QueueError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin_with("BEGIN IMMEDIATE").await?;
        let (status, turn, error) = match delivery {
            Delivery::Waiting => ("pending", None, None),
            Delivery::Started(id) => ("started", Some(id.as_str()), None),
            Delivery::Rejected(reason) => ("rejected", None, Some(reason.as_str())),
        };
        let changed = sqlx::query(
            "UPDATE queued_messages SET
             status=?3,turn_id=?4,error=?5,lease_until=0,ready_at=?6 WHERE id=?1 AND
             revision=?2 AND status='delivering'",
        )
        .bind(message.request.command_id.as_str())
        .bind(message.revision)
        .bind(status)
        .bind(turn)
        .bind(error)
        .bind(now.saturating_add(500))
        .execute(&mut *transaction)
        .await?;
        if changed.rows_affected() == 1 {
            let revision = next_revision(
                &mut transaction,
                &message.request.session_id,
                Some(&message.request.thread_id),
            )
            .await?;
            sqlx::query("UPDATE queued_messages SET revision=?2 WHERE id=?1")
                .bind(message.request.command_id.as_str())
                .bind(revision)
                .execute(&mut *transaction)
                .await?;
        }
        transaction.commit().await?;
        Ok(())
    }
}

async fn next_revision(
    connection: &mut sqlx::SqliteConnection,
    session: &SessionId,
    thread: Option<&ThreadId>,
) -> Result<i64, QueueError> {
    sqlx::query("UPDATE queue_metadata SET revision=revision+1 WHERE id=1")
        .execute(&mut *connection)
        .await?;
    let revision: i64 = sqlx::query_scalar("SELECT revision FROM queue_metadata WHERE id=1")
        .fetch_one(&mut *connection)
        .await?;
    sqlx::query(
        "INSERT INTO queue_invalidations(session_id, thread_id, revision) VALUES(?1, ?2, ?3)
         ON CONFLICT(session_id, thread_id) DO UPDATE SET revision = excluded.revision",
    )
    .bind(session.as_str())
    .bind(thread.map_or("", ThreadId::as_str))
    .bind(revision)
    .execute(&mut *connection)
    .await?;
    if revision % 256 == 0 {
        sqlx::query("DELETE FROM queue_invalidations WHERE revision <= ?1")
            .bind(revision - INVALIDATION_HISTORY)
            .execute(&mut *connection)
            .await?;
    }
    Ok(revision)
}
async fn read(
    connection: &mut sqlx::SqliteConnection,
    id: &CommandId,
) -> Result<Option<QueuedMessage>, QueueError> {
    sqlx::query("SELECT request,status,turn_id,error,revision FROM queued_messages WHERE id=?1")
        .bind(id.as_str())
        .fetch_optional(connection)
        .await?
        .as_ref()
        .map(decode_message)
        .transpose()
}
fn decode_message(row: &sqlx::sqlite::SqliteRow) -> Result<QueuedMessage, QueueError> {
    let status: String = row.try_get(1)?;
    Ok(QueuedMessage {
        request: serde_json::from_str(&row.try_get::<String, _>(0)?)?,
        status: match status.as_str() {
            "pending" => QueueStatus::Pending,
            "paused" => QueueStatus::Paused,
            "delivering" => QueueStatus::Delivering,
            "started" => QueueStatus::Started,
            "rejected" => QueueStatus::Rejected,
            "cancelled" => QueueStatus::Cancelled,
            _ => return Err(QueueError::Storage("unknown queue status".into())),
        },
        turn_id: row
            .try_get::<Option<String>, _>(2)?
            .map(protocol::TurnId::new)
            .transpose()
            .map_err(|error| QueueError::Storage(format!("{error}")))?,
        error: row.try_get(3)?,
        revision: row.try_get(4)?,
    })
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
