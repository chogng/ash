use crate::Error;
use crate::Result;
use crate::model::Commit;
use crate::model::Message;
use crate::model::OUTPUT_BYTES;
use crate::model::Scope;
use crate::model::Subscription;
use crate::model::Write;
use crate::model::input;
use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use protocol::SessionId;
use protocol::ThreadId;
use serde_json::json;
use sqlx::Connection;
use sqlx::Row;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

mod read;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "agent-message-board",
    &[
        ash_sqlite::Migration::sql(
            1,
            include_str!("../migrations/0001_agent_message_board.sql"),
        ),
        ash_sqlite::Migration::sql(2, include_str!("../migrations/0002_remote_locations.sql")),
        ash_sqlite::Migration::sql(
            3,
            include_str!("../migrations/0003_remote_cleanup_receipts.sql"),
        ),
    ],
);

/// Owns board data in the profile database, or in memory for an ephemeral session.
/// Writes and their replay receipts commit together; Session deletion closes its boards.
pub struct Store {
    database: Database,
    unread_watches: Mutex<BTreeMap<(Scope, ThreadId), Weak<UnreadWatch>>>,
}

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct Unread {
    pub count: i64,
    pub through: i64,
    pub notices: Vec<serde_json::Value>,
}

/// Identifies remote storage for cleanup. Only the credential's environment name is persisted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteBoardLocation {
    pub endpoint: String,
    pub credential_env: String,
}

/// A live reader invalidated by writes to its own unread records.
pub(crate) struct UnreadWatch {
    dirty: AtomicBool,
    cached: Mutex<Option<(i64, Unread)>>,
}

impl Store {
    pub async fn open(path: &Path) -> Result<Self> {
        Self::initialize(
            Database::open(path, SqliteDurability::Durable)
                .await
                .map_err(Error::Runtime)?,
        )
        .await
    }
    pub async fn in_memory() -> Result<Self> {
        Self::initialize(
            Database::memory(SqliteDurability::Durable)
                .await
                .map_err(Error::Runtime)?,
        )
        .await
    }
    async fn initialize(database: Database) -> Result<Self> {
        database.migrate(&MIGRATOR).await.map_err(Error::Runtime)?;
        Ok(Self {
            database,
            unread_watches: Mutex::default(),
        })
    }
    pub(crate) async fn unread(&self, scope: &Scope, member: &ThreadId) -> Result<Unread> {
        let mut database = self.database.lock().await;
        unread(&mut database, scope, member).await
    }

    pub(crate) fn watch_unread(
        &self,
        scope: &Scope,
        member: &ThreadId,
    ) -> Result<Arc<UnreadWatch>> {
        let mut watches = self.unread_watches.lock().map_err(unread_lock_error)?;
        let key = (scope.clone(), member.clone());
        if let Some(watch) = watches.get(&key).and_then(Weak::upgrade) {
            return Ok(watch);
        }
        watches.retain(|_, watch| watch.strong_count() > 0);
        let watch = Arc::new(UnreadWatch {
            dirty: AtomicBool::new(true),
            cached: Mutex::default(),
        });
        watches.insert(key, Arc::downgrade(&watch));
        Ok(watch)
    }

    pub(crate) async fn watched_unread(
        &self,
        scope: &Scope,
        member: &ThreadId,
        watch: &UnreadWatch,
    ) -> Result<Unread> {
        let mut database = self.database.lock().await;
        // Other connections can write this profile database. Keep the fast path
        // coherent even when those writers have a different Store instance.
        let data_version = sqlx::query_scalar("PRAGMA data_version")
            .fetch_one(&mut *database)
            .await?;
        if !watch.dirty.load(Ordering::Relaxed)
            && let Some((version, unread)) =
                watch.cached.lock().map_err(unread_lock_error)?.as_ref()
            && *version == data_version
        {
            return Ok(unread.clone());
        }
        let unread = unread(&mut database, scope, member).await?;
        *watch.cached.lock().map_err(unread_lock_error)? = Some((data_version, unread.clone()));
        watch.dirty.store(false, Ordering::Relaxed);
        Ok(unread)
    }

    /// Records a possible external write before sending it, even if its response is lost.
    pub async fn remember_remote(
        &self,
        session: &SessionId,
        location: &RemoteBoardLocation,
    ) -> Result<()> {
        let mut database = self.database.lock().await;
        let mut transaction = database.begin_with("BEGIN IMMEDIATE").await?;
        require_open_session(&mut transaction, session).await?;
        sqlx::query("INSERT OR IGNORE INTO agent_board_sessions(session) VALUES (?1)")
            .bind(session.as_str())
            .execute(&mut *transaction)
            .await?;
        sqlx::query(
            "INSERT INTO agent_board_remote_locations(session, endpoint, credential_env)
                 VALUES (?1, ?2, ?3) ON CONFLICT(session, endpoint) DO UPDATE
                 SET credential_env=excluded.credential_env WHERE
                 credential_env<>excluded.credential_env",
        )
        .bind(session.as_str())
        .bind(&location.endpoint)
        .bind(&location.credential_env)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(())
    }

    /// Atomically discards local data and makes every recorded remote location eligible for retry.
    /// The fallback preserves deletion of boards created before location tracking existed.
    pub async fn close_session(
        &self,
        session: &SessionId,
        legacy_location: Option<&RemoteBoardLocation>,
    ) -> Result<bool> {
        let mut database = self.database.lock().await;
        let mut transaction = database.begin_with("BEGIN IMMEDIATE").await?;
        if let Some(location) = legacy_location {
            sqlx::query("INSERT OR IGNORE INTO agent_board_sessions(session) VALUES (?1)")
                .bind(session.as_str())
                .execute(&mut *transaction)
                .await?;
            sqlx::query(
                "INSERT INTO agent_board_remote_locations(session, endpoint,
                     credential_env) SELECT session, ?2, ?3 FROM
                     agent_board_sessions WHERE session=?1 AND deleted=0
                     AND NOT EXISTS (SELECT 1 FROM agent_board_remote_locations WHERE
                     session=?1)",
            )
            .bind(session.as_str())
            .bind(&location.endpoint)
            .bind(&location.credential_env)
            .execute(&mut *transaction)
            .await?;
        }
        close_local_board(&mut transaction, session).await?;
        let pending = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM agent_board_remote_locations WHERE session=?1
                 AND cleaned=0)",
        )
        .bind(session.as_str())
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        self.invalidate_unread(|scope, _| &scope.session == session);
        Ok(pending)
    }

    /// Restores a known route after the Session owner has confirmed the Session is gone.
    /// A cleanup receipt prevents a retained recovery configuration from reopening the job.
    pub async fn recover_remote_deletion(
        &self,
        session: &SessionId,
        location: &RemoteBoardLocation,
    ) -> Result<()> {
        let mut database = self.database.lock().await;
        let mut transaction = database.begin_with("BEGIN IMMEDIATE").await?;
        close_local_board(&mut transaction, session).await?;
        sqlx::query(
            "INSERT INTO agent_board_remote_locations(session, endpoint, credential_env)
                 VALUES (?1, ?2, ?3) ON CONFLICT(session, endpoint) DO UPDATE
                 SET credential_env=excluded.credential_env WHERE cleaned=0 AND
                 credential_env<>excluded.credential_env",
        )
        .bind(session.as_str())
        .bind(&location.endpoint)
        .bind(&location.credential_env)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        self.invalidate_unread(|scope, _| &scope.session == session);
        Ok(())
    }

    pub async fn pending_remote_deletions(&self) -> Result<Vec<(SessionId, RemoteBoardLocation)>> {
        let mut database = self.database.lock().await;
        let jobs = sqlx::query_as::<_, (String, String, String)>(
            "SELECT r.session, r.endpoint, r.credential_env FROM
                 agent_board_remote_locations r JOIN agent_board_sessions s USING(session)
                 WHERE s.deleted=1 AND r.cleaned=0 ORDER BY r.session, r.endpoint",
        )
        .fetch_all(&mut *database)
        .await?;
        jobs.into_iter()
            .map(|(session, endpoint, credential_env)| {
                let location = RemoteBoardLocation {
                    endpoint,
                    credential_env,
                };
                let session =
                    SessionId::new(session).map_err(|error| Error::Runtime(error.to_string()))?;
                Ok((session, location))
            })
            .collect()
    }

    pub async fn confirm_remote_deletion(
        &self,
        session: &SessionId,
        location: &RemoteBoardLocation,
    ) -> Result<()> {
        sqlx::query(
            "UPDATE agent_board_remote_locations SET cleaned=1 WHERE session=?1 AND
                 endpoint=?2 AND credential_env=?3 AND EXISTS (SELECT 1 FROM
                 agent_board_sessions WHERE session=?1 AND deleted=1)",
        )
        .bind(session.as_str())
        .bind(&location.endpoint)
        .bind(&location.credential_env)
        .execute(&mut *self.database.lock().await)
        .await?;
        Ok(())
    }

    pub(crate) async fn write(
        &self,
        scope: &Scope,
        actor: &ThreadId,
        call: &str,
        time: i64,
        command: &Write,
    ) -> Result<Commit> {
        let request = serde_json::to_string(command)?;
        let mut database = self.database.lock().await;
        let mut transaction = database.begin_with("BEGIN IMMEDIATE").await?;
        check_session(&mut transaction, scope).await?;
        sqlx::query("INSERT OR IGNORE INTO agent_board_sessions(session) VALUES (?1)")
            .bind(scope.session.as_str())
            .execute(&mut *transaction)
            .await?;
        sqlx::query("INSERT OR IGNORE INTO agent_boards(session, root) VALUES (?1, ?2)")
            .bind(scope.session.as_str())
            .bind(scope.root.as_str())
            .execute(&mut *transaction)
            .await?;
        let board = board_id(&mut transaction, scope)
            .await?
            .expect("board inserted in this transaction");
        let previous: Option<(String, String)> = sqlx::query_as(
            "SELECT request, response FROM agent_board_commands WHERE board=?1 AND actor=?2
             AND call=?3",
        )
        .bind(board)
        .bind(actor.as_str())
        .bind(call)
        .fetch_optional(&mut *transaction)
        .await?;
        if let Some((original, response)) = previous {
            if original != request {
                return Err(input(
                    "this operation already committed different arguments",
                ));
            }
            return Ok(Commit {
                output: serde_json::from_str(&response)?,
            });
        }

        let mut changed = BTreeSet::new();
        let commit = match command {
            Write::CreateChannel { channel } => {
                let exists: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM agent_board_channels WHERE board=?1 AND
                     name=?2)",
                )
                .bind(board)
                .bind(channel)
                .fetch_one(&mut *transaction)
                .await?;
                if exists {
                    return Err(input("channel already exists"));
                }
                let id = sqlx::query(
                    "INSERT INTO agent_board_channels(board, name, search_name, creator,
                     created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                )
                .bind(board)
                .bind(channel)
                .bind(caseless::default_case_fold_str(channel))
                .bind(actor.as_str())
                .bind(time)
                .execute(&mut *transaction)
                .await?
                .last_insert_rowid();
                subscription(
                    &mut transaction,
                    Target::Channel(id),
                    actor,
                    Follow::Automatic,
                )
                .await?;
                Commit {
                    output: json!({"channel": channel, "creator": actor, "created_at": time}),
                }
            }
            Write::Post {
                channel,
                topic,
                text,
                notify,
            } => {
                let channel_id = channel_id(&mut transaction, board, channel).await?;
                if let Some(topic) = topic {
                    check_topic(&mut transaction, channel_id, *topic).await?;
                }
                let id = sqlx::query(
                    "INSERT INTO agent_board_posts(channel, topic, author, created_at, body,
                     search_body) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .bind(channel_id)
                .bind(topic)
                .bind(actor.as_str())
                .bind(time)
                .bind(text)
                .bind(caseless::default_case_fold_str(text))
                .execute(&mut *transaction)
                .await?
                .last_insert_rowid();
                let root = topic.unwrap_or(id);
                subscription(
                    &mut transaction,
                    Target::Topic(root),
                    actor,
                    Follow::Automatic,
                )
                .await?;
                let mut recipients: BTreeSet<ThreadId> = notify.iter().cloned().collect();
                let (sql, opt_out_sql, target) = match topic {
                    Some(id) => (
                        "SELECT member FROM agent_board_topic_members WHERE topic=?1",
                        "SELECT member FROM agent_board_topic_opt_outs WHERE topic=?1",
                        *id,
                    ),
                    None => (
                        "SELECT member FROM agent_board_channel_members WHERE channel=?1",
                        "SELECT member FROM agent_board_channel_opt_outs WHERE channel=?1",
                        channel_id,
                    ),
                };
                for member in sqlx::query_scalar::<_, String>(sql)
                    .bind(target)
                    .fetch_all(&mut *transaction)
                    .await?
                {
                    recipients.insert(
                        ThreadId::new(member).map_err(|error| Error::Runtime(error.to_string()))?,
                    );
                }
                for member in sqlx::query_scalar::<_, String>(opt_out_sql)
                    .bind(target)
                    .fetch_all(&mut *transaction)
                    .await?
                {
                    recipients.remove(
                        &ThreadId::new(member)
                            .map_err(|error| Error::Runtime(error.to_string()))?,
                    );
                }
                recipients.remove(actor);
                let target_kind = i64::from(topic.is_some());
                for recipient in &recipients {
                    sqlx::query(
                        "INSERT INTO agent_board_unread(board, member, post, target_kind,
                         target) VALUES (?1, ?2, ?3, ?4, ?5)",
                    )
                    .bind(board)
                    .bind(recipient.as_str())
                    .bind(id)
                    .bind(target_kind)
                    .bind(target)
                    .execute(&mut *transaction)
                    .await?;
                }
                changed = recipients;
                let message = Message {
                    id,
                    topic: root,
                    channel: channel.clone(),
                    author: actor.clone(),
                    time,
                    text: text.clone(),
                    replies: 0,
                };
                Commit {
                    output: message.receipt(),
                }
            }
            Write::Subscription {
                channel,
                topic,
                state,
            } => {
                let channel_id = channel_id(&mut transaction, board, channel).await?;
                let target = match topic {
                    Some(id) => {
                        check_topic(&mut transaction, channel_id, *id).await?;
                        Target::Topic(*id)
                    }
                    None => Target::Channel(channel_id),
                };
                subscription(&mut transaction, target, actor, Follow::Explicit(*state)).await?;
                if matches!(state, Subscription::Off) {
                    changed.insert(actor.clone());
                }
                Commit {
                    output: json!({"channel": channel, "topic": topic, "member": actor, "state": state}),
                }
            }
            Write::Acknowledge { through } => {
                let removed = sqlx::query(
                    "DELETE FROM agent_board_unread WHERE board=?1 AND member=?2 AND
                     post<=?3",
                )
                .bind(board)
                .bind(actor.as_str())
                .bind(through)
                .execute(&mut *transaction)
                .await?
                .rows_affected();
                if removed > 0 {
                    changed.insert(actor.clone());
                }
                Commit {
                    output: json!({"through": through, "acknowledged": removed}),
                }
            }
        };
        let response = serde_json::to_string(&commit.output)?;
        if response.len() > OUTPUT_BYTES {
            return Err(input("receipt exceeds the message-board response limit"));
        }
        sqlx::query(
            "INSERT INTO agent_board_commands(board, actor, call, request, response) VALUES
             (?1, ?2, ?3, ?4, ?5)",
        )
        .bind(board)
        .bind(actor.as_str())
        .bind(call)
        .bind(request)
        .bind(response)
        .execute(&mut *transaction)
        .await?;
        transaction.commit().await?;
        if !changed.is_empty() {
            self.invalidate_unread(|board, member| board == scope && changed.contains(member));
        }
        Ok(commit)
    }

    fn invalidate_unread(&self, affected: impl Fn(&Scope, &ThreadId) -> bool) {
        let mut watches = self
            .unread_watches
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        watches.retain(|(scope, member), watch| {
            let Some(watch) = watch.upgrade() else {
                return false;
            };
            if affected(scope, member) {
                watch.dirty.store(true, Ordering::Relaxed);
            }
            true
        });
    }
}

async fn close_local_board(
    transaction: &mut sqlx::SqliteConnection,
    session: &SessionId,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO agent_board_sessions(session, deleted) VALUES (?1, 1) ON
         CONFLICT(session) DO UPDATE SET deleted=1 WHERE deleted=0",
    )
    .bind(session.as_str())
    .execute(&mut *transaction)
    .await?;
    sqlx::query("DELETE FROM agent_boards WHERE session=?1")
        .bind(session.as_str())
        .execute(&mut *transaction)
        .await?;
    Ok(())
}

fn unread_lock_error<T>(_: std::sync::PoisonError<T>) -> Error {
    Error::Runtime("board unread lock poisoned".into())
}

async fn unread(
    database: &mut sqlx::SqliteConnection,
    scope: &Scope,
    member: &ThreadId,
) -> Result<Unread> {
    let mut transaction = database.begin().await?;
    check_session(&mut transaction, scope).await?;
    let Some(board) = board_id(&mut transaction, scope).await? else {
        return Ok(Unread::default());
    };
    let (count, through): (i64, Option<i64>) = sqlx::query_as(
        "SELECT COUNT(*), MAX(post) FROM agent_board_unread WHERE board=?1 AND member=?2",
    )
    .bind(board)
    .bind(member.as_str())
    .fetch_one(&mut *transaction)
    .await?;
    let notices = sqlx::query(
        "SELECT p.id, COALESCE(p.topic,p.id), c.name, p.author, p.created_at,
         substr(p.body,1,150), length(p.body) FROM agent_board_unread u
         JOIN agent_board_posts p ON p.id=u.post JOIN agent_board_channels c ON
         c.id=p.channel WHERE u.board=?1 AND u.member=?2 ORDER BY u.post DESC LIMIT
         8",
    )
    .bind(board)
    .bind(member.as_str())
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok(json!({
            "id": row.try_get::<i64,_>(0)?,
            "topic": row.try_get::<i64,_>(1)?,
            "channel": row.try_get::<String,_>(2)?,
            "author": row.try_get::<String,_>(3)?,
            "created_at": row.try_get::<i64,_>(4)?,
            "preview": row.try_get::<String,_>(5)?,
            "total_chars": row.try_get::<i64,_>(6)?,
            "replies": 0,
        }))
    })
    .fetch_all(&mut *transaction)
    .await?;
    Ok(Unread {
        count,
        through: through.unwrap_or(0),
        notices,
    })
}

async fn check_session(database: &mut sqlx::SqliteConnection, scope: &Scope) -> Result<()> {
    require_open_session(database, &scope.session).await
}

async fn require_open_session(
    database: &mut sqlx::SqliteConnection,
    session: &SessionId,
) -> Result<()> {
    let deleted: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM agent_board_sessions WHERE session=?1 AND deleted=1)",
    )
    .bind(session.as_str())
    .fetch_one(&mut *database)
    .await?;
    if deleted {
        return Err(input("the message-board Session was deleted"));
    }
    Ok(())
}

async fn board_id(database: &mut sqlx::SqliteConnection, scope: &Scope) -> Result<Option<i64>> {
    Ok(
        sqlx::query_scalar("SELECT id FROM agent_boards WHERE session=?1 AND root=?2")
            .bind(scope.session.as_str())
            .bind(scope.root.as_str())
            .fetch_optional(&mut *database)
            .await?,
    )
}

async fn channel_id(database: &mut sqlx::SqliteConnection, board: i64, name: &str) -> Result<i64> {
    sqlx::query_scalar("SELECT id FROM agent_board_channels WHERE board=?1 AND name=?2")
        .bind(board)
        .bind(name)
        .fetch_optional(&mut *database)
        .await?
        .ok_or_else(|| input("channel does not exist in this board"))
}

async fn check_topic(
    database: &mut sqlx::SqliteConnection,
    channel: i64,
    topic: i64,
) -> Result<()> {
    let root: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM agent_board_posts WHERE id=?1 AND channel=?2 AND topic
         IS NULL)",
    )
    .bind(topic)
    .bind(channel)
    .fetch_one(&mut *database)
    .await?;
    if !root {
        return Err(input(
            "topic must identify a root post in the selected channel",
        ));
    }
    Ok(())
}

enum Target {
    Channel(i64),
    Topic(i64),
}

enum Follow {
    Automatic,
    Explicit(Subscription),
}

async fn subscription(
    database: &mut sqlx::SqliteConnection,
    target: Target,
    member: &ThreadId,
    follow: Follow,
) -> Result<()> {
    let (members, opt_outs, column, kind, id) = match target {
        Target::Channel(id) => (
            "agent_board_channel_members",
            "agent_board_channel_opt_outs",
            "channel",
            0,
            id,
        ),
        Target::Topic(id) => (
            "agent_board_topic_members",
            "agent_board_topic_opt_outs",
            "topic",
            1,
            id,
        ),
    };
    match follow {
        Follow::Automatic => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT OR IGNORE INTO {members}({column}, member)
                     SELECT ?1, ?2 WHERE NOT EXISTS (
                         SELECT 1 FROM {opt_outs} WHERE {column}=?1 AND member=?2
                     )"
            )))
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
        }
        Follow::Explicit(Subscription::On) => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "DELETE FROM {opt_outs} WHERE {column}=?1 AND member=?2"
            )))
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT OR IGNORE INTO {members}({column}, member) VALUES (?1, ?2)"
            )))
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
        }
        Follow::Explicit(Subscription::Off) => {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "DELETE FROM {members} WHERE {column}=?1 AND member=?2"
            )))
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT OR IGNORE INTO {opt_outs}({column}, member) VALUES (?1, ?2)"
            )))
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
            sqlx::query(
                "DELETE FROM agent_board_unread WHERE target_kind=?1 AND target=?2 AND
                 member=?3",
            )
            .bind(kind)
            .bind(id)
            .bind(member.as_str())
            .execute(&mut *database)
            .await?;
        }
    }
    Ok(())
}
