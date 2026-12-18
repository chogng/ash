use crate::Delivery;
use crate::QueueError;
use crate::QueueInput;
use crate::QueueStatus;
use crate::QueuedMessage;
use crate::ReferenceReadScope;
use protocol::CommandId;
use protocol::SessionId;
use protocol::ThreadId;
use rusqlite::Connection;
use rusqlite::ErrorCode;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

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

fn enable_wal(connection: &Connection) -> rusqlite::Result<()> {
    // The first WAL switch can report contention before SQLite invokes its busy handler.
    let retry_until = Instant::now() + Duration::from_secs(1);
    loop {
        match connection.pragma_update(None, "journal_mode", "WAL") {
            Err(rusqlite::Error::SqliteFailure(error, _))
                if Instant::now() < retry_until
                    && matches!(
                        error.code,
                        ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked
                    ) =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            result => return result,
        }
    }
}

pub struct QueueStore {
    connection: Mutex<Connection>,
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

    pub fn open(path: &Path) -> Result<Self, QueueError> {
        let mut connection = Connection::open(path)?;
        connection.busy_timeout(Duration::from_secs(5))?;
        enable_wal(&connection)?;
        connection.pragma_update(None, "synchronous", "FULL")?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        transaction.execute_batch(
            "CREATE TABLE IF NOT EXISTS queue_metadata (
                 id INTEGER PRIMARY KEY CHECK(id = 1), version INTEGER NOT NULL, revision INTEGER NOT NULL
             );",
        )?;
        let version: Option<u32> = transaction
            .query_row(
                "SELECT version FROM queue_metadata WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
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
            transaction.execute_batch(sql)?;
        }
        if version != Some(QUEUE_SCHEMA_VERSION) {
            transaction.execute(
                "INSERT INTO queue_metadata (id, version, revision) VALUES (1, ?1, 0)
                 ON CONFLICT(id) DO UPDATE SET version = excluded.version",
                [QUEUE_SCHEMA_VERSION],
            )?;
        }
        transaction.commit()?;
        Ok(Self {
            connection: Mutex::new(connection),
            wake: std::sync::Condvar::new(),
            signal: Mutex::new(0),
        })
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>, QueueError> {
        self.connection
            .lock()
            .map_err(|_| QueueError::Storage("queue lock poisoned".into()))
    }

    pub fn delete_session(&self, session: &SessionId) -> Result<(), QueueError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if transaction.execute(
            "DELETE FROM queued_messages WHERE session_id=?1",
            [session.as_str()],
        )? > 0
        {
            next_revision(&transaction, session, None)?;
        }
        transaction.commit()?;
        self.wake();
        Ok(())
    }

    pub fn get(&self, id: &CommandId) -> Result<Option<QueuedMessage>, QueueError> {
        read(&*self.lock()?, id)
    }

    /// Read the authority stored with this exact revision, including after a worker restart.
    pub fn reference_read_scope(
        &self,
        message: &QueuedMessage,
    ) -> Result<Option<ReferenceReadScope>, QueueError> {
        self.lock()?
            .query_row(
                "SELECT profile_reference_reads FROM queued_messages WHERE id=?1 AND revision=?2",
                params![message.request.command_id.as_str(), message.revision],
                |row| {
                    Ok(if row.get(0)? {
                        ReferenceReadScope::Profile
                    } else {
                        ReferenceReadScope::Workspace
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn edit(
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
    }

    pub fn edit_scoped(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandId,
        expected_revision: i64,
        edit: &crate::QueueEdit,
        scope: ReferenceReadScope,
    ) -> Result<QueuedMessage, QueueError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut message = read(&transaction, id)?.ok_or(QueueError::NotFound)?;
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
        let revision = next_revision(&transaction, session, Some(thread))?;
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
                let position: i64 = transaction.query_row(
                    "SELECT sort_key FROM queued_messages WHERE id=?1",
                    [id.as_str()],
                    |row| row.get(0),
                )?;
                let query = match direction {
                    crate::QueueMove::Up => {
                        "SELECT id,sort_key FROM queued_messages WHERE thread_id=?1 AND sort_key<?2 AND status IN ('pending','paused','rejected') ORDER BY sort_key DESC LIMIT 1"
                    }
                    crate::QueueMove::Down => {
                        "SELECT id,sort_key FROM queued_messages WHERE thread_id=?1 AND sort_key>?2 AND status IN ('pending','paused','rejected') ORDER BY sort_key LIMIT 1"
                    }
                };
                if let Some((other, key)) = transaction
                    .query_row(query, params![thread.as_str(), position], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                    })
                    .optional()?
                {
                    transaction.execute(
                        "UPDATE queued_messages SET sort_key=?2,revision=?3 WHERE id=?1",
                        params![other, position, revision],
                    )?;
                    transaction.execute(
                        "UPDATE queued_messages SET sort_key=?2 WHERE id=?1",
                        params![id.as_str(), key],
                    )?;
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
            transaction.execute(
                "UPDATE queued_messages SET profile_reference_reads=?2 WHERE id=?1",
                params![id.as_str(), matches!(scope, ReferenceReadScope::Profile)],
            )?;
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
            let first: i64 = transaction.query_row(
                "SELECT min(sort_key) FROM queued_messages WHERE thread_id=?1",
                [thread.as_str()],
                |row| row.get(0),
            )?;
            let position = first
                .checked_sub(1)
                .ok_or_else(|| QueueError::Storage("queue ordering exhausted".into()))?;
            transaction.execute(
                "UPDATE queued_messages SET sort_key=?2 WHERE id=?1",
                params![id.as_str(), position],
            )?;
        }
        let encoded = serde_json::to_string(&message.request)?;
        if encoded.len() > 1024 * 1024 {
            return Err(QueueError::Invalid("input exceeds 1 MiB".into()));
        }
        transaction.execute("UPDATE queued_messages SET request=?2,status=?3,revision=?4,error=NULL,ready_at=0 WHERE id=?1", params![id.as_str(),encoded,status,revision])?;
        let result = read(&transaction, id)?.ok_or(QueueError::NotFound)?;
        transaction.commit()?;
        self.wake();
        Ok(result)
    }

    pub fn enqueue(&self, input: &QueueInput) -> Result<QueuedMessage, QueueError> {
        self.enqueue_scoped(input, ReferenceReadScope::Workspace)
    }

    pub fn enqueue_scoped(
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
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(existing) = read(&transaction, &input.command_id)? {
            return if existing.request == *input {
                Ok(existing)
            } else {
                Err(QueueError::Conflict)
            };
        }
        let count: i64 = transaction.query_row("SELECT count(*) FROM queued_messages WHERE thread_id=?1 AND status IN ('pending','paused','rejected','delivering')", [input.thread_id.as_str()], |row| row.get(0))?;
        if count >= 128 {
            return Err(QueueError::Invalid(
                "a Thread can retain at most 128 pending messages".into(),
            ));
        }
        let revision = next_revision(&transaction, &input.session_id, Some(&input.thread_id))?;
        transaction.execute("INSERT INTO queued_messages(id,session_id,thread_id,request,status,revision,profile_reference_reads) VALUES(?1,?2,?3,?4,'pending',?5,?6)",
            params![input.command_id.as_str(), input.session_id.as_str(), input.thread_id.as_str(), encoded, revision, matches!(scope, ReferenceReadScope::Profile)])?;
        transaction.execute(
            "UPDATE queued_messages SET sort_key=position WHERE id=?1",
            [input.command_id.as_str()],
        )?;
        let result = read(&transaction, &input.command_id)?.ok_or(QueueError::NotFound)?;
        transaction.commit()?;
        self.wake();
        Ok(result)
    }

    pub fn list(
        &self,
        session: &SessionId,
        thread: &ThreadId,
    ) -> Result<Vec<QueuedMessage>, QueueError> {
        let connection = self.lock()?;
        // Select the bounded window by key before reading potentially large requests.
        let mut statement = connection.prepare_cached(
            "SELECT request,status,turn_id,error,revision FROM queued_messages
             WHERE position IN (
                 SELECT position FROM queued_messages WHERE session_id=?1 AND thread_id=?2
                 ORDER BY CASE WHEN status IN ('pending','paused','rejected','delivering')
                    THEN 0 ELSE 1 END, position DESC LIMIT 256)
             ORDER BY sort_key,position",
        )?;
        let mut rows = statement.query(params![session.as_str(), thread.as_str()])?;
        let mut messages = Vec::new();
        while let Some(row) = rows.next()? {
            messages.push(decode_message(row)?);
        }
        Ok(messages)
    }

    pub fn revision(&self) -> Result<i64, QueueError> {
        Ok(self
            .lock()?
            .prepare_cached("SELECT revision FROM queue_metadata WHERE id=1")?
            .query_row([], |row| row.get(0))?)
    }

    /// None requests a full refresh when a reader has fallen behind the retained history.
    pub(crate) fn changes_since(
        &self,
        previous: i64,
        revision: i64,
    ) -> Result<Option<Vec<QueueChange>>, QueueError> {
        if previous < revision.saturating_sub(INVALIDATION_HISTORY) {
            return Ok(None);
        }
        let connection = self.lock()?;
        let mut statement = connection.prepare_cached(
            "SELECT session_id, thread_id FROM queue_invalidations WHERE revision > ?1",
        )?;
        // A newer external writer can update a matching scope between reading the
        // revision and querying the index. Include it now rather than skip it.
        let changes = statement.query_map([previous], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        changes
            .map(|value| {
                let (session, thread) = value?;
                let session_id = SessionId::new(session)
                    .map_err(|error| QueueError::Storage(error.to_string()))?;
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

    pub fn needs_host(&self) -> Result<bool, QueueError> {
        Ok(self.lock()?.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM queued_messages WHERE status IN ('pending','delivering'))",
        )?.query_row([], |row| row.get(0))?)
    }

    pub fn cancel(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        id: &CommandId,
        expected_revision: Option<i64>,
    ) -> Result<QueuedMessage, QueueError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let message = read(&transaction, id)?.ok_or(QueueError::NotFound)?;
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
        let revision = next_revision(&transaction, session, Some(thread))?;
        transaction.execute(
            "UPDATE queued_messages SET status='cancelled', revision=?2 WHERE id=?1",
            params![id.as_str(), revision],
        )?;
        let result = read(&transaction, id)?.ok_or(QueueError::NotFound)?;
        transaction.commit()?;
        self.wake();
        Ok(result)
    }

    pub(crate) fn candidate_page(
        &self,
        now: i64,
        after: Option<CandidateCursor>,
    ) -> Result<CandidatePage, QueueError> {
        const PAGE_SIZE: usize = 128;
        let connection = self.lock()?;
        let mut statement = connection.prepare_cached(concat!(
            "SELECT request,status,turn_id,error,revision,sort_key,position
             FROM queued_messages q
             WHERE (q.sort_key,q.position) > (?2,?3) AND ",
            include_str!("delivery_eligibility.sql"),
            " ORDER BY q.sort_key,q.position LIMIT ?4",
        ))?;
        let (key, position) = after.map_or((i64::MIN, 0), |c| (c.sort_key, c.position));
        let mut rows = statement.query(params![now, key, position, (PAGE_SIZE + 1) as i64])?;
        let mut messages = Vec::new();
        while let Some(row) = rows.next()? {
            messages.push(decode_message(row)?);
            // Probe the extra row without deserializing it or advancing past it.
            if messages.len() == PAGE_SIZE {
                let last = CandidateCursor {
                    sort_key: row.get(5)?,
                    position: row.get(6)?,
                };
                let next = rows.next()?.map(|_| last);
                return Ok(CandidatePage { messages, next });
            }
        }
        Ok(CandidatePage {
            messages,
            next: None,
        })
    }

    pub(crate) fn claim(
        &self,
        message: &QueuedMessage,
        now: i64,
    ) -> Result<Option<QueuedMessage>, QueueError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // A second connection can promote a different message while the executor
        // checks readiness. The former head's own revision does not change in that case.
        let changed = transaction.execute(
            concat!(
                "UPDATE queued_messages AS q SET status='delivering', lease_until=?4
                 WHERE q.id=?2 AND q.revision=?3 AND ",
                include_str!("delivery_eligibility.sql"),
            ),
            params![
                now,
                message.request.command_id.as_str(),
                message.revision,
                now.saturating_add(60_000),
            ],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let revision = next_revision(
            &transaction,
            &message.request.session_id,
            Some(&message.request.thread_id),
        )?;
        transaction.execute(
            "UPDATE queued_messages SET revision=?2 WHERE id=?1",
            params![message.request.command_id.as_str(), revision],
        )?;
        let result = read(&transaction, &message.request.command_id)?;
        transaction.commit()?;
        Ok(result)
    }

    pub(crate) fn finish(
        &self,
        message: &QueuedMessage,
        delivery: &Delivery,
        now: i64,
    ) -> Result<(), QueueError> {
        let mut connection = self.lock()?;
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (status, turn, error) = match delivery {
            Delivery::Waiting => ("pending", None, None),
            Delivery::Started(id) => ("started", Some(id.as_str()), None),
            Delivery::Rejected(reason) => ("rejected", None, Some(reason.as_str())),
        };
        let changed = transaction.execute("UPDATE queued_messages SET status=?3,turn_id=?4,error=?5,lease_until=0,ready_at=?6 WHERE id=?1 AND revision=?2 AND status='delivering'",
            params![message.request.command_id.as_str(), message.revision, status, turn, error, now.saturating_add(500)])?;
        if changed == 1 {
            let revision = next_revision(
                &transaction,
                &message.request.session_id,
                Some(&message.request.thread_id),
            )?;
            transaction.execute(
                "UPDATE queued_messages SET revision=?2 WHERE id=?1",
                params![message.request.command_id.as_str(), revision],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }
}

fn next_revision(
    connection: &Connection,
    session: &SessionId,
    thread: Option<&ThreadId>,
) -> Result<i64, QueueError> {
    connection.execute(
        "UPDATE queue_metadata SET revision=revision+1 WHERE id=1",
        [],
    )?;
    let revision: i64 = connection.query_row(
        "SELECT revision FROM queue_metadata WHERE id=1",
        [],
        |row| row.get(0),
    )?;
    connection.execute(
        "INSERT INTO queue_invalidations(session_id, thread_id, revision) VALUES(?1, ?2, ?3)
         ON CONFLICT(session_id, thread_id) DO UPDATE SET revision = excluded.revision",
        params![
            session.as_str(),
            thread.map_or("", ThreadId::as_str),
            revision
        ],
    )?;
    if revision % 256 == 0 {
        connection.execute(
            "DELETE FROM queue_invalidations WHERE revision <= ?1",
            [revision - INVALIDATION_HISTORY],
        )?;
    }
    Ok(revision)
}
fn read(connection: &Connection, id: &CommandId) -> Result<Option<QueuedMessage>, QueueError> {
    let mut statement = connection.prepare_cached(
        "SELECT request,status,turn_id,error,revision FROM queued_messages WHERE id=?1",
    )?;
    let mut rows = statement.query([id.as_str()])?;
    rows.next()?.map(decode_message).transpose()
}

fn decode_message(row: &rusqlite::Row<'_>) -> Result<QueuedMessage, QueueError> {
    let status: String = row.get(1)?;
    Ok(QueuedMessage {
        request: serde_json::from_str(&row.get::<_, String>(0)?)?,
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
            .get::<_, Option<String>>(2)?
            .map(protocol::TurnId::new)
            .transpose()
            .map_err(|error| QueueError::Storage(format!("{error}")))?,
        error: row.get(3)?,
        revision: row.get(4)?,
    })
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
