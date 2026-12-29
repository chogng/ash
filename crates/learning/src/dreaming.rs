//! Durable work queue. A lease belongs to one profile, scope and policy generation.
//! Model calls and transcript reads never hold the SQLite lock.
use crate::*;
use sqlx::Connection;
use sqlx::Row;
use uuid::Uuid;

const LEASE: i64 = 10 * MINUTE;
pub(crate) const WEEK: i64 = 7 * DAY;
const BATCH: i64 = 6;
const RETENTION: i64 = 2000;

/// A version-specific observation, without the evidence body.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct LearningReference {
    pub source: String,
    pub reference: String,
    pub revision: String,
    pub loaded: bool,
    pub cited: bool,
}

impl LearningReference {
    pub fn memory_key(memory: &memories::Memory) -> Result<String> {
        let id = json(&(memory.scope.namespace(), &memory.scope, &memory.memory_id))?;
        Ok(hash(&format!("memories\0{id}\0{}", memory.revision)))
    }

    pub fn key(&self) -> String {
        let id = match self.source.as_str() {
            "memories" => memories::MemoryCitation::parse(&self.reference)
                .ok()
                .and_then(|c| json(&(c.namespace, c.scope, c.memory_id)).ok()),
            _ => None,
        };
        hash(&format!(
            "{}\0{}\0{}",
            self.source,
            id.as_deref().unwrap_or(&self.reference),
            self.revision
        ))
    }
}

pub struct CompletedWork<'a> {
    pub session: &'a SessionId,
    pub thread: &'a ThreadId,
    pub turn: &'a TurnId,
    /// Only the immediately preceding completed turn in this thread is eligible.
    pub previous: Option<&'a TurnId>,
    pub sequence: u64,
    pub policy_revision: u32,
    pub query: &'a str,
    pub references: Vec<LearningReference>,
}

#[derive(Clone, Debug)]
pub struct WorkItem {
    pub id: i64,
    pub session: SessionId,
    pub thread: ThreadId,
    pub turn: TurnId,
    pub followup: Option<TurnId>,
    pub sequence: u64,
    pub references: Vec<LearningReference>,
    pub vote: i32,
    pub pending: bool,
    pub(crate) topics: Vec<String>,
    pub(crate) generation: i64,
}

#[derive(Debug)]
pub struct LearningJob {
    pub space: LearningSpace,
    pub policy: LearningPolicy,
    pub manual: bool,
    pub maintenance: bool,
    pub items: Vec<WorkItem>,
    pub calls: u32,
    pub remaining_calls: u32,
    pub skill_only: bool,
    lease: String,
    retries: u32,
}

#[derive(Clone, Copy, Debug)]
pub enum Interruption {
    Busy,
    Unavailable,
    Failed,
    Budget,
}

pub(crate) async fn schedule(
    db: &mut Db,
    space: &str,
    now: i64,
    settings: &LearningPolicy,
) -> Result<()> {
    let delay = i64::from(settings.idle_minutes) * MINUTE;
    sqlx::query(
        "UPDATE learning_spaces SET retries=0, scheduled=CASE WHEN manual=1 THEN scheduled ELSE ? END
         WHERE space=?",
    )
    .bind(now + delay)
    .bind(space)
    .execute(db)
    .await?;
    Ok(())
}

pub(crate) async fn metrics(db: &mut Db, space: &str) -> Result<(LearningMetrics, u32)> {
    let work = sqlx::query(
        "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE done=0 OR skill_due IS NOT NULL) AS pending,
             COUNT(*) FILTER (WHERE vote=1) AS up, COUNT(*) FILTER (WHERE vote=-1) AS down
         FROM learning_work
         WHERE space=?",
    )
    .bind(space)
    .fetch_one(&mut *db)
    .await?;
    let rows = sqlx::query(
        "SELECT COUNT(*) AS retrieved,
                COUNT(*) FILTER (WHERE json_extract(r.value,'$.loaded')) AS exposures,
                COUNT(*) FILTER (WHERE json_extract(r.value,'$.cited')) AS citations
         FROM learning_work w, json_each(w.refs) r
         WHERE w.space=?",
    )
    .bind(space)
    .fetch_one(&mut *db)
    .await?;
    let scores = sqlx::query(
        "SELECT COUNT(*) FILTER (WHERE json_extract(a.value,'$.applied')) AS applied,
                COUNT(*) FILTER (WHERE json_extract(a.value,'$.corrected')) AS corrections,
                COUNT(*) FILTER (WHERE json_extract(a.value,'$.value')=1) AS helpful,
                COUNT(*) FILTER (WHERE json_extract(a.value,'$.value')=-1) AS harmful
         FROM learning_work w, json_each(w.assessment) a
         WHERE w.space=?",
    )
    .bind(space)
    .fetch_one(db)
    .await?;
    let exposures: u32 = rows.try_get("exposures")?;
    let helpful = scores.try_get("helpful")?;
    let harmful = scores.try_get("harmful")?;
    Ok((
        LearningMetrics {
            completed: work.try_get("total")?,
            retrieved: rows.try_get("retrieved")?,
            exposures,
            citations: rows.try_get("citations")?,
            applied: scores.try_get("applied")?,
            corrections: scores.try_get("corrections")?,
            helpful,
            harmful,
            unknown: exposures.saturating_sub(helpful + harmful),
            up: work.try_get("up")?,
            down: work.try_get("down")?,
        },
        work.try_get("pending")?,
    ))
}

impl LearningActivity {
    pub(crate) fn empty(outcome: LearningOutcome, now: i64) -> Self {
        Self {
            time: now as u64,
            outcome,
            pages: 0,
            skills: 0,
            memories: 0,
            turns: 0,
            calls: 0,
        }
    }
}

pub(crate) async fn log_activity(
    db: &mut Db,
    space: &str,
    activity: &LearningActivity,
) -> Result<()> {
    sqlx::query("INSERT INTO learning_activity(space,activity) VALUES(?,?)")
        .bind(space)
        .bind(json(activity)?)
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "DELETE
         FROM learning_activity
         WHERE space=? AND id NOT IN (SELECT id
         FROM learning_activity
         WHERE space=?
         ORDER BY id DESC
         LIMIT 100)",
    )
    .bind(space)
    .bind(space)
    .execute(db)
    .await?;
    Ok(())
}

impl LearningStore {
    pub fn changed(&self) -> impl std::future::Future<Output = ()> + '_ {
        // Register before querying the next deadline, even if the future is polled later.
        self.changed.notified()
    }

    /// Record only completed tasks in a space with active consent. Redelivery is a no-op.
    pub async fn record(&self, space: &LearningSpace, work: CompletedWork<'_>) -> Result<bool> {
        let key = space.key();
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let (settings, revision) = policy(&mut tx, &key).await?;
        if !settings.enabled() || revision != work.policy_revision {
            return Ok(false);
        }
        let now = now_ms();
        let mut refs = work.references;
        refs.retain(|r| {
            r.reference.len() <= 4096
                && r.revision.len() <= 256
                && matches!(r.source.as_str(), "knowledge" | "skills" | "memories")
        });
        refs.sort_by_key(|r| (!r.loaded, !r.cited));
        let mut seen = std::collections::HashSet::new();
        refs.retain(|r| seen.insert(r.key()));
        refs.truncate(64);
        let added = sqlx::query(
            "INSERT OR IGNORE INTO learning_work(space, session, thread, turn, sequence, created, refs, topics)
                 VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&key)
        .bind(work.session.as_str())
        .bind(work.thread.as_str())
        .bind(work.turn.as_str())
        .bind(work.sequence as i64)
        .bind(now)
        .bind(json(&refs)?)
        .bind(json(&crate::recall::topics(work.query))?)
        .execute(&mut *tx)
        .await?;
        if added.rows_affected() == 0 {
            return Ok(false);
        }
        crate::impact::index(&mut tx, added.last_insert_rowid(), &refs).await?;
        if let Some(previous) = work.previous {
            // A later reply may carry the first evidence that a reference helped or harmed.
            // Reassess once, only for an adjacent, consented pair in the same space.
            sqlx::query(
                "UPDATE learning_work SET followup=?, generation=generation+1, done=CASE WHEN EXISTS (SELECT 1
                 FROM json_each(refs)
                 WHERE json_extract(value,'$.loaded')) THEN 0 ELSE done END
                 WHERE space=? AND session=? AND thread=? AND turn=? AND sequence<? AND followup IS NULL",
            )
            .bind(work.turn.as_str())
            .bind(&key)
            .bind(work.session.as_str())
            .bind(work.thread.as_str())
            .bind(previous.as_str())
            .bind(work.sequence as i64)
            .execute(&mut *tx)
            .await?;
        }
        // A new foreground turn resets the idle window, including a running lease.
        sqlx::query(
            "UPDATE learning_spaces SET lease=NULL,lease_until=NULL,manual=0 WHERE space=?",
        )
        .bind(&key)
        .execute(&mut *tx)
        .await?;
        schedule(&mut tx, &key, now, &settings).await?;
        tx.commit().await?;
        self.changed.notify_waiters();
        Ok(true)
    }

    pub async fn forget_session(&self, session: &SessionId) -> Result<()> {
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(
            "UPDATE learning_spaces SET lease=NULL, lease_until=NULL
             WHERE space IN (SELECT space
             FROM learning_work
             WHERE session=?)",
        )
        .bind(session.as_str())
        .execute(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM learning_work WHERE session=?")
            .bind(session.as_str())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        self.changed.notify_waiters();
        Ok(())
    }

    /// Bound wakeups across profile hosts. A notification can always wake the worker sooner.
    pub async fn next_delay(&self) -> Result<std::time::Duration> {
        let deadline: Option<i64> = sqlx::query_scalar(
            "SELECT min(max(scheduled, coalesce(lease_until,0)))
             FROM learning_spaces
             WHERE scheduled IS NOT NULL",
        )
        .fetch_one(&mut *self.database.lock().await)
        .await?;
        let delay = deadline.map_or(MINUTE, |ms| ms.saturating_sub(now_ms()).clamp(0, MINUTE));
        Ok(std::time::Duration::from_millis(delay as u64))
    }

    /// Expired leases (including an interrupted process) are claimable without re-enqueueing.
    pub async fn claim(&self, now: i64) -> Result<Option<LearningJob>> {
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "SELECT *
             FROM learning_spaces
             WHERE scheduled<=? AND COALESCE(lease_until,0)<=?
             ORDER BY manual DESC, scheduled
             LIMIT 1",
        )
        .bind(now)
        .bind(now)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else { return Ok(None) };
        let key: &str = row.try_get("space")?;
        let mut policy: LearningPolicy = serde_json::from_str(row.try_get("policy")?)?;
        let manual = row.try_get("manual")?;
        let previous: i64 = row.try_get("last_maintenance")?;
        sqlx::query("DELETE FROM learning_work WHERE space=? AND created<?")
            .bind(key)
            .bind(now - 90 * DAY)
            .execute(&mut *tx)
            .await?;
        let due: Option<i64> =
            sqlx::query_scalar("SELECT min(skill_due) FROM learning_work WHERE space=? AND done=1")
                .bind(key)
                .fetch_one(&mut *tx)
                .await?;
        let skill_only = policy.suggest_skills && due.is_some_and(|t| t <= now);
        if skill_only {
            // Re-run only Skill synthesis. Page edits, memory writes and outcomes already committed.
            policy.organize = false;
            policy.maintain_memory = false;
        }
        let maintenance = !skill_only && (manual || previous == 0 || previous + WEEK <= now);
        let items = read_work(&mut tx, key, skill_only, now).await?;
        let review = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM learning_pages p
                JOIN learning_versions v ON v.page=p.id AND v.revision=p.head
                WHERE p.space=? AND (p.review_due=1 OR (? AND v.updated>?))
                AND json_extract(v.summary,'$.status')<>'archived'
                AND ((? AND json_extract(v.summary,'$.kind')='page')
                  OR (? AND json_extract(v.summary,'$.kind')='skill')))",
        )
        .bind(key)
        .bind(maintenance)
        .bind(previous)
        .bind(policy.organize)
        .bind(policy.suggest_skills)
        .fetch_one(&mut *tx)
        .await?;
        let remaining_calls = if row.try_get::<i64, _>("call_day")? == now / DAY {
            policy
                .daily_calls
                .saturating_sub(row.try_get::<u32, _>("calls")?)
        } else {
            policy.daily_calls
        };
        let exhausted = remaining_calls == 0;
        if !policy.enabled()
            || items.is_empty()
            || (!manual && !review && !items.iter().any(|i| i.pending))
            || exhausted
        {
            let next = if exhausted && policy.enabled() {
                Some((now / DAY + 1) * DAY)
            } else {
                due.filter(|t| policy.suggest_skills && *t > now)
            };
            sqlx::query(
                "UPDATE learning_spaces SET scheduled=?, manual=0, lease=NULL, lease_until=NULL
                 WHERE space=?",
            )
            .bind(next)
            .bind(key)
            .execute(&mut *tx)
            .await?;
            if exhausted || manual {
                let outcome = if exhausted {
                    LearningOutcome::BudgetReached
                } else {
                    LearningOutcome::NoEvidence
                };
                log_activity(&mut tx, key, &LearningActivity::empty(outcome, now)).await?;
            }
            tx.commit().await?;
            self.changed.notify_waiters();
            return Ok(None);
        }
        let lease = Uuid::new_v4().to_string();
        sqlx::query("UPDATE learning_spaces SET lease=?,lease_until=? WHERE space=?")
            .bind(&lease)
            .bind(now + LEASE)
            .bind(key)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let job = LearningJob {
            space: LearningSpace::from_key(key)?,
            policy,
            manual,
            maintenance,
            items,
            lease,
            retries: row.try_get("retries")?,
            calls: 0,
            remaining_calls,
            skill_only,
        };
        self.changed.notify_waiters();
        Ok(Some(job))
    }

    pub async fn valid(&self, job: &LearningJob) -> Result<bool> {
        valid(&mut *self.database.lock().await, job, now_ms()).await
    }

    /// Reserve before dispatch, including attempts which time out or fail to parse.
    pub async fn reserve_call(&self, job: &mut LearningJob) -> Result<bool> {
        let now = now_ms();
        let day = now / DAY;
        let result = sqlx::query(
            "UPDATE learning_spaces SET calls=CASE WHEN call_day=? THEN calls+1 ELSE 1 END, call_day=?,
                 lease_until=?
             WHERE space=? AND lease=? AND lease_until>? AND (call_day<>? OR calls<?)",
        )
        .bind(day)
        .bind(day)
        .bind(now + LEASE)
        .bind(job.space.key())
        .bind(&job.lease)
        .bind(now)
        .bind(day)
        .bind(job.policy.daily_calls)
        .execute(&mut *self.database.lock().await)
        .await?;
        if result.rows_affected() == 0 {
            return Ok(false);
        }
        job.calls += 1;
        job.remaining_calls = job.remaining_calls.saturating_sub(1);
        Ok(true)
    }

    pub async fn interrupt(&self, job: &LearningJob, why: Interruption) -> Result<()> {
        let now = now_ms();
        let key = job.space.key();
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        if !valid(&mut tx, job, now).await? {
            return Ok(());
        }
        let (next, retries, outcome) = match why {
            Interruption::Busy => (Some(now + MINUTE), job.retries, None),
            Interruption::Unavailable => (None, 0, Some(LearningOutcome::Unavailable)),
            Interruption::Budget => (
                Some((now / DAY + 1) * DAY),
                0,
                Some(LearningOutcome::BudgetReached),
            ),
            Interruption::Failed if job.retries < 3 => (
                Some(now + MINUTE * 5_i64.pow(job.retries + 1)),
                job.retries + 1,
                Some(LearningOutcome::Retrying),
            ),
            Interruption::Failed => (None, 0, Some(LearningOutcome::Failed)),
        };
        sqlx::query(
            "UPDATE learning_spaces SET lease=NULL, lease_until=NULL, scheduled=?, retries=?, manual=0
             WHERE space=?",
        )
        .bind(next)
        .bind(retries)
        .bind(&key)
        .execute(&mut *tx)
        .await?;
        if let Some(outcome) = outcome {
            let mut entry = LearningActivity::empty(outcome, now);
            entry.calls = job.calls;
            log_activity(&mut tx, &key, &entry).await?;
        }
        tx.commit().await?;
        self.changed.notify_waiters();
        Ok(())
    }
}

pub(crate) async fn valid(db: &mut Db, job: &LearningJob, now: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM learning_spaces WHERE space=? AND lease=? AND lease_until>?)",
    )
    .bind(job.space.key())
    .bind(&job.lease)
    .bind(now)
    .fetch_one(db)
    .await?)
}

async fn read_work(db: &mut Db, key: &str, skill_only: bool, now: i64) -> Result<Vec<WorkItem>> {
    // Include distinct prior examples by topic overlap, using only the hashes in the queue.
    let rows = sqlx::query(
        "WITH batch AS (
            SELECT *,1 AS fresh FROM learning_work
            WHERE space=?1 AND ((?2 AND done=1 AND skill_due<=?3) OR (NOT ?2 AND done=0))
            ORDER BY id LIMIT ?4
         ), terms AS (
            SELECT DISTINCT t.value FROM batch b, json_each(b.topics) t
         ), examples AS (
            SELECT *,0 AS fresh FROM learning_work w
            WHERE space=?1 AND done=1 AND id NOT IN (SELECT id FROM batch)
              AND (NOT EXISTS(SELECT 1 FROM batch)
                  OR EXISTS(SELECT 1 FROM json_each(w.topics) t WHERE t.value IN (SELECT value FROM terms)))
            ORDER BY (SELECT count(*) FROM json_each(w.topics) t WHERE t.value IN (SELECT value FROM terms)) DESC, id DESC
            LIMIT 4
         ) SELECT * FROM batch UNION ALL SELECT * FROM examples",
    )
    .bind(key)
    .bind(skill_only)
    .bind(now)
    .bind(BATCH)
    .fetch_all(db)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(WorkItem {
                id: row.try_get("id")?,
                session: SessionId::new(row.try_get::<&str, _>("session")?)
                    .map_err(|_| LearningError::Invalid)?,
                thread: ThreadId::new(row.try_get::<&str, _>("thread")?)
                    .map_err(|_| LearningError::Invalid)?,
                turn: TurnId::new(row.try_get::<&str, _>("turn")?)
                    .map_err(|_| LearningError::Invalid)?,
                followup: row
                    .try_get::<Option<&str>, _>("followup")?
                    .map(TurnId::new)
                    .transpose()
                    .map_err(|_| LearningError::Invalid)?,
                sequence: row.try_get::<i64, _>("sequence")? as u64,
                references: serde_json::from_str(row.try_get("refs")?)?,
                topics: serde_json::from_str(row.try_get("topics")?)?,
                pending: row.try_get("fresh")?,
                vote: row.try_get("vote")?,
                generation: row.try_get("generation")?,
            })
        })
        .collect()
}

pub(crate) async fn complete(
    db: &mut Db,
    job: &LearningJob,
    activity: &LearningActivity,
    now: i64,
) -> Result<()> {
    let key = job.space.key();
    let pending: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM learning_work WHERE space=? AND done=0)")
            .bind(&key)
            .fetch_one(&mut *db)
            .await?;
    let skill_due: Option<i64> =
        sqlx::query_scalar("SELECT min(skill_due) FROM learning_work WHERE space=? AND done=1")
            .bind(&key)
            .fetch_one(&mut *db)
            .await?;
    let maintenance = if job.maintenance {
        now
    } else {
        sqlx::query_scalar("SELECT last_maintenance FROM learning_spaces WHERE space=?")
            .bind(&key)
            .fetch_one(&mut *db)
            .await?
    };
    // Frequent incremental jobs must not push the weekly review into the future.
    let next = if pending {
        now + MINUTE
    } else {
        (maintenance + WEEK).max(now + MINUTE)
    };
    sqlx::query(
        "UPDATE learning_spaces SET lease=NULL, lease_until=NULL, retries=0, manual=0, scheduled=?,
             last_run=?, last_maintenance=max(last_maintenance, ?)
         WHERE space=?",
    )
    .bind(next.min(skill_due.unwrap_or(next)))
    .bind(now)
    .bind(maintenance)
    .bind(&key)
    .execute(&mut *db)
    .await?;
    sqlx::query(
        "DELETE
         FROM learning_work
         WHERE space=? AND done=1 AND skill_due IS NULL AND (created<? OR id NOT IN (SELECT id
         FROM learning_work
         WHERE space=? AND done=1
         ORDER BY id DESC
         LIMIT ?))",
    )
    .bind(&key)
    .bind(now - 90 * DAY)
    .bind(&key)
    .bind(RETENTION)
    .execute(&mut *db)
    .await?;
    log_activity(db, &key, activity).await
}
