use crate::*;
use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use sha2::Digest;
use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use uuid::Uuid;

const MIGRATIONS: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "learning",
    &[
        ash_sqlite::Migration::sql(1, include_str!("../migrations/0001_learning.sql")),
        ash_sqlite::Migration::sql(2, include_str!("../migrations/0002_reference_index.sql")),
    ],
);
pub(crate) const MINUTE: i64 = 60_000;
pub(crate) const DAY: i64 = 1440 * MINUTE;
pub(crate) type Db = SqliteConnection;
pub(crate) type Result<T> = std::result::Result<T, LearningError>;

#[derive(Debug, thiserror::Error)]
pub enum LearningError {
    #[error("The earlier revision is no longer current.")]
    Conflict,
    #[error("The analysis could not be verified.")]
    Unverified,
    #[error("Invalid learning action or scope.")]
    Invalid,
    #[error("The learning record is unavailable.")]
    Missing,
    #[error("Learning storage could not be opened: {0}")]
    Open(String),
    #[error("Learning storage failed: {0}")]
    Storage(#[from] sqlx::Error),
    #[error("Invalid learning data: {0}")]
    Data(#[from] serde_json::Error),
}

pub struct LearningStore {
    pub(crate) database: Database,
    pub(crate) changed: tokio::sync::Notify,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub(crate) fn json(value: &impl Serialize) -> Result<String> {
    Ok(serde_json::to_string(value)?)
}

pub(crate) fn hash(key: &str) -> String {
    format!("{:x}", sha2::Sha256::digest(key))
}

pub(crate) fn title_key(kind: LearningKind, title: &str) -> String {
    format!(
        "{kind:?}:{}",
        title
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase()
    )
}

impl LearningSpace {
    pub fn key(&self) -> String {
        let namespace = match self.mode {
            LearningMode::Chat => "chat",
            LearningMode::Code => "code",
        };
        match &self.project {
            Some(id) => format!("{namespace}/{}", id.as_str()),
            None => namespace.to_owned(),
        }
    }

    pub fn from_key(key: &str) -> Result<Self> {
        let (name, project) = match key.split_once('/') {
            None => (key, None),
            Some((mode, project)) => (
                mode,
                Some(ProjectId::new(project).map_err(|_| LearningError::Invalid)?),
            ),
        };
        let mode = match name {
            "chat" => LearningMode::Chat,
            "code" => LearningMode::Code,
            _ => return Err(LearningError::Invalid),
        };
        Ok(Self { mode, project })
    }

    pub fn memory_scope(&self) -> Option<memories::MemoryScope> {
        let project_id = self.project.clone();
        match (self.mode, project_id) {
            (LearningMode::Code, Some(project_id)) => {
                Some(memories::MemoryScope::Project { project_id })
            }
            (LearningMode::Chat, Some(project_id)) => {
                Some(memories::MemoryScope::ChatProject { project_id })
            }
            (LearningMode::Code, None) => Some(memories::MemoryScope::Profile),
            (LearningMode::Chat, None) => None,
        }
    }
}

impl LearningPolicy {
    pub fn enabled(&self) -> bool {
        self.organize || self.maintain_memory || self.suggest_skills
    }

    fn validate(&self) -> Result<()> {
        if !(1..=1440).contains(&self.idle_minutes)
            || !(1..=100).contains(&self.daily_calls)
            || (self.suggest_skills && self.daily_calls < 5)
        {
            return Err(LearningError::Invalid);
        }
        Ok(())
    }
}

pub(crate) async fn policy(db: &mut Db, space: &str) -> Result<(LearningPolicy, u32)> {
    let row = sqlx::query("SELECT policy,revision FROM learning_spaces WHERE space=?")
        .bind(space)
        .fetch_optional(db)
        .await?;
    if let Some(row) = row {
        Ok((
            serde_json::from_str(row.try_get("policy")?)?,
            row.try_get("revision")?,
        ))
    } else {
        Ok((
            LearningPolicy {
                daily_calls: 12,
                idle_minutes: 30,
                ..Default::default()
            },
            0,
        ))
    }
}

pub(crate) fn validate_text(title: &str, body: &str, collection: &str) -> Result<()> {
    if title.trim().is_empty()
        || title.len() > 256
        || title.contains(['\n', '\r'])
        || body.trim().is_empty()
        || body.len() > 65536
        || collection.len() > 160
        || [title, body, collection].iter().any(|s| s.contains('\0'))
    {
        return Err(LearningError::Invalid);
    }
    Ok(())
}

pub(crate) async fn page(
    db: &mut Db,
    space: &str,
    id: &str,
    revision: Option<u32>,
) -> Result<LearningPage> {
    let row = sqlx::query(
        "SELECT p.head, p.suggestion, p.vote, v.summary, v.content
         FROM learning_pages p
         JOIN learning_versions v ON v.page=p.id AND v.revision=COALESCE(?, p.head)
         WHERE p.space=? AND p.id=?",
    )
    .bind(revision)
    .bind(space)
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(LearningError::Missing)?;
    let mut summary: LearningSummary = serde_json::from_str(row.try_get("summary")?)?;
    let content = serde_json::from_str(row.try_get("content")?)?;
    let suggestion = if summary.revision == row.try_get::<u32, _>("head")? {
        row.try_get::<Option<&str>, _>("suggestion")?
            .map(serde_json::from_str)
            .transpose()?
    } else {
        None
    };
    summary.pending = suggestion.is_some();
    let history = sqlx::query_scalar::<_, String>(
        "SELECT summary FROM learning_versions WHERE page=? ORDER BY revision DESC LIMIT 100",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .map(|s| serde_json::from_str(&s))
    .collect::<std::result::Result<_, _>>()?;
    let shared_with = sqlx::query_scalar::<_, String>(
        "SELECT destination FROM learning_connections WHERE page=? ORDER BY destination",
    )
    .bind(id)
    .fetch_all(db)
    .await?
    .into_iter()
    .map(|s| LearningSpace::from_key(&s))
    .collect::<Result<_>>()?;
    let vote = match row.try_get::<i32, _>("vote")?.signum() {
        _ if summary.revision != row.try_get::<u32, _>("head")? => None,
        1 => Some(LearningVote::Up),
        -1 => Some(LearningVote::Down),
        _ => None,
    };
    Ok(LearningPage {
        impact: LearningImpact::default(),
        summary,
        content,
        suggestion,
        history,
        shared_with,
        vote,
    })
}

pub(crate) async fn append(
    db: &mut Db,
    space: &str,
    summary: &mut LearningSummary,
    content: &LearningContent,
    now: i64,
) -> Result<()> {
    validate_text(&summary.title, &content.body, &summary.collection)?;
    let key = title_key(summary.kind, &summary.title);
    let duplicate: Option<String> =
        sqlx::query_scalar("SELECT id FROM learning_pages WHERE space=? AND title_key=? AND id<>?")
            .bind(space)
            .bind(&key)
            .bind(&summary.id)
            .fetch_optional(&mut *db)
            .await?;
    if duplicate.is_some() {
        return Err(LearningError::Conflict);
    }
    if summary.revision == 0 {
        sqlx::query("INSERT INTO learning_pages(id,space,head,title_key) VALUES(?,?,1,?)")
            .bind(&summary.id)
            .bind(space)
            .bind(&key)
            .execute(&mut *db)
            .await?;
    } else {
        let rows = sqlx::query(
            "UPDATE learning_pages SET head=head+1, title_key=?, vote=0, review_due=0, suggestion=NULL
             WHERE space=? AND id=? AND head=?",
        )
        .bind(&key)
        .bind(space)
        .bind(&summary.id)
        .bind(summary.revision)
        .execute(&mut *db)
        .await?;
        if rows.rows_affected() != 1 {
            return Err(LearningError::Conflict);
        }
    }
    summary.revision += 1;
    summary.pending = false;
    summary.updated_at = now as u64;
    let search = format!(
        "{}\n{}\n{}\n{}",
        summary.title, summary.collection, content.description, content.body
    )
    .to_lowercase();
    sqlx::query(
        "INSERT INTO learning_versions(page, revision, summary, content, searchable, updated)
         VALUES(?, ?, ?, ?, ?, ?)",
    )
    .bind(&summary.id)
    .bind(summary.revision)
    .bind(json(summary)?)
    .bind(json(content)?)
    .bind(search)
    .bind(now)
    .execute(db)
    .await?;
    Ok(())
}

pub(crate) fn new_summary(
    kind: LearningKind,
    title: String,
    collection: String,
) -> LearningSummary {
    LearningSummary {
        id: Uuid::new_v4().to_string(),
        title,
        collection,
        kind,
        status: LearningStatus::Exploring,
        owner: LearningOwner::Agent,
        revision: 0,
        updated_at: 0,
        pending: false,
    }
}

pub(crate) async fn validate_links(
    db: &mut Db,
    space: &str,
    id: &str,
    links: &[String],
) -> Result<()> {
    if links.len() > 64 {
        return Err(LearningError::Invalid);
    }
    for other in links {
        if other == id
            || sqlx::query_scalar::<_, i64>("SELECT 1 FROM learning_pages WHERE space=? AND id=?")
                .bind(space)
                .bind(other)
                .fetch_optional(&mut *db)
                .await?
                .is_none()
        {
            return Err(LearningError::Invalid);
        }
    }
    Ok(())
}

impl LearningStore {
    pub async fn open(path: &Path) -> Result<Self> {
        let database = Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(LearningError::Open)?;
        database
            .migrate(&MIGRATIONS)
            .await
            .map_err(LearningError::Open)?;
        crate::impact::backfill(&mut *database.lock().await).await?;
        Ok(Self {
            database,
            changed: tokio::sync::Notify::new(),
        })
    }

    pub async fn policy(&self, space: &LearningSpace) -> Result<(LearningPolicy, u32)> {
        policy(&mut *self.database.lock().await, &space.key()).await
    }

    pub async fn view(&self, req: &LearningReadParams) -> Result<LearningView> {
        if req.query.len() > 1024 {
            return Err(LearningError::Invalid);
        }
        let space = req.space.key();
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin().await?;
        let db = &mut *tx;
        let (policy, policy_revision) = policy(db, &space).await?;
        let mut pages = Vec::new();
        let query = req.query.trim().to_lowercase();
        let total = sqlx::query_scalar(
            "SELECT COUNT(*)
             FROM learning_pages p
             JOIN learning_versions v ON p.id=v.page AND p.head=v.revision
             WHERE p.space=? AND instr(v.searchable, ?)>0",
        )
        .bind(&space)
        .bind(&query)
        .fetch_one(&mut *db)
        .await?;
        for row in sqlx::query(
            "SELECT v.summary, p.suggestion IS NOT NULL AS pending
             FROM learning_pages p
             JOIN learning_versions v ON p.id=v.page AND p.head=v.revision
             WHERE p.space=? AND instr(v.searchable, ?)>0
             ORDER BY v.updated DESC, p.id
             LIMIT 50 OFFSET ?",
        )
        .bind(&space)
        .bind(&query)
        .bind(req.offset)
        .fetch_all(&mut *db)
        .await?
        {
            let mut item: LearningSummary = serde_json::from_str(row.try_get("summary")?)?;
            item.pending = row.try_get("pending")?;
            pages.push(item);
        }
        let mut connected = Vec::new();
        if req.offset == 0 && req.page.is_none() {
            for row in sqlx::query(
                "SELECT p.space,p.id,p.vote,json_extract(v.summary,'$.title') AS title
                FROM learning_connections c JOIN learning_pages p ON c.page=p.id
                JOIN learning_versions v ON p.id=v.page AND p.head=v.revision
                WHERE c.destination=? AND json_extract(v.summary,'$.status')='current' AND instr(v.searchable,?)>0
                ORDER BY v.updated DESC,p.id LIMIT 100",
            )
            .bind(&space)
            .bind(&query)
            .fetch_all(&mut *db)
            .await?
            {
                connected.push(LearningConnection {
                    space: LearningSpace::from_key(row.try_get("space")?)?,
                    page: row.try_get("id")?,
                    title: row.try_get("title")?,
                    paused: row.try_get::<i32, _>("vote")? < 0,
                });
            }
        }
        let page = match &req.page {
            Some(id) => {
                let mut page = page(db, &space, id, req.revision).await?;
                let key = crate::impact::entry_key(&page.summary, &page.content)?;
                page.impact = crate::impact::read(db, &space, &key).await?;
                Some(page)
            }
            None => None,
        };
        let activity = sqlx::query_scalar::<_, String>(
            "SELECT activity FROM learning_activity WHERE space=? ORDER BY id DESC LIMIT 30",
        )
        .bind(&space)
        .fetch_all(&mut *db)
        .await?
        .into_iter()
        .map(|s| serde_json::from_str(&s))
        .collect::<std::result::Result<_, _>>()?;
        let (metrics, queued) = crate::dreaming::metrics(db, &space).await?;
        let now = now_ms();
        let state = sqlx::query(
            "SELECT lease_until>? AS busy, CASE WHEN call_day=? THEN calls ELSE 0 END AS calls
             FROM learning_spaces
             WHERE space=?",
        )
        .bind(now)
        .bind(now / DAY)
        .bind(&space)
        .fetch_optional(&mut *db)
        .await?;
        let running = state
            .as_ref()
            .is_some_and(|row| row.get::<Option<bool>, _>("busy").unwrap_or_default());
        let calls_today = state.map_or(0, |row| row.get("calls"));
        tx.commit().await?;
        Ok(LearningView {
            memory_ready: None,
            connected,
            projects: vec![],
            policy,
            policy_revision,
            pages,
            total,
            page,
            activity,
            metrics,
            queued,
            running,
            calls_today,
        })
    }

    pub async fn feedback(
        &self,
        space: &LearningSpace,
        request: &LearningFeedbackParams,
    ) -> Result<()> {
        let key = space.key();
        let mut conn = self.database.lock().await;
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let (settings, _) = policy(&mut tx, &key).await?;
        if !settings.enabled() {
            return Ok(());
        }
        let fingerprint = hash(&json(request)?);
        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO learning_receipts(command,fingerprint,receipt) VALUES(?,?,'{}')",
        )
        .bind(request.command_id.as_str())
        .bind(&fingerprint)
        .execute(&mut *tx)
        .await?;
        if inserted.rows_affected() == 0 {
            let existing: String =
                sqlx::query_scalar("SELECT fingerprint FROM learning_receipts WHERE command=?")
                    .bind(request.command_id.as_str())
                    .fetch_one(&mut *tx)
                    .await?;
            return if existing == fingerprint {
                Ok(())
            } else {
                Err(LearningError::Conflict)
            };
        }
        let changed = sqlx::query_scalar::<_, i64>(
            "UPDATE learning_work SET vote=?, done=0, assessment=NULL, generation=generation+1
             WHERE space=? AND session=? AND thread=? AND turn=? AND vote<>?
             RETURNING id",
        )
        .bind(request.vote.value())
        .bind(&key)
        .bind(request.session.as_str())
        .bind(request.thread.as_str())
        .bind(request.turn.as_str())
        .bind(request.vote.value())
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(work) = changed {
            sqlx::query("DELETE FROM learning_utility WHERE work=?")
                .bind(work)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE learning_spaces SET lease=NULL,lease_until=NULL WHERE space=?")
                .bind(&key)
                .execute(&mut *tx)
                .await?;
            crate::dreaming::schedule(&mut tx, &key, now_ms(), &settings).await?;
            tx.commit().await?;
            self.changed.notify_waiters();
        }
        Ok(())
    }

    pub async fn write(&self, req: &LearningWriteParams) -> Result<LearningReceipt> {
        let mut db = self.database.lock().await;
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        let fingerprint = hash(&json(req)?);
        if let Some(row) =
            sqlx::query("SELECT fingerprint,receipt FROM learning_receipts WHERE command=?")
                .bind(req.command_id.as_str())
                .fetch_optional(&mut *tx)
                .await?
        {
            if row.try_get::<&str, _>("fingerprint")? != fingerprint {
                return Err(LearningError::Conflict);
            }
            return Ok(serde_json::from_str(row.try_get("receipt")?)?);
        }
        let receipt = mutate(&mut tx, req, now_ms()).await?;
        // A draft, a deletion or a feedback change must invalidate any in-flight analysis.
        if !matches!(
            req.action,
            LearningAction::Configure { .. } | LearningAction::Organize | LearningAction::Cancel
        ) {
            sqlx::query(
                "UPDATE learning_spaces SET lease=NULL, lease_until=NULL, generation=generation+1
                 WHERE space=?",
            )
            .bind(req.space.key())
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("INSERT INTO learning_receipts(command,fingerprint,receipt) VALUES(?,?,?)")
            .bind(req.command_id.as_str())
            .bind(fingerprint)
            .bind(json(&receipt)?)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        self.changed.notify_waiters();
        Ok(receipt)
    }
}

async fn mutate(db: &mut Db, req: &LearningWriteParams, now: i64) -> Result<LearningReceipt> {
    use LearningAction::*;
    let key = req.space.key();
    let space = key.as_str();
    let (settings, revision) = policy(db, space).await?;
    let expected = req.expected_revision;
    let mut receipt = LearningReceipt {
        page: None,
        revision,
    };
    let id = match &req.action {
        Configure { policy: next } => {
            next.validate()?;
            if revision != expected {
                return Err(LearningError::Conflict);
            }
            if next.maintain_memory && req.space.memory_scope().is_none() {
                return Err(LearningError::Invalid);
            }
            sqlx::query(
                "INSERT INTO learning_spaces(space, policy, revision) VALUES(?, ?,1)
                 ON CONFLICT(space) DO UPDATE SET policy=excluded.policy, revision=revision+1,
                     generation=generation+1, lease=NULL, lease_until=NULL, retries=0, manual=0, scheduled=?",
            )
            .bind(space)
            .bind(json(next)?)
            .bind(next.enabled().then_some(now + i64::from(next.idle_minutes) * MINUTE))
            .execute(&mut *db)
            .await?;
            if !next.suggest_skills {
                sqlx::query(
                    "UPDATE learning_work SET skill_due=NULL
                     WHERE space=? AND skill_due IS NOT NULL",
                )
                .bind(space)
                .execute(&mut *db)
                .await?;
            }
            if !next.enabled() {
                sqlx::query("DELETE FROM learning_work WHERE space=? AND done=0")
                    .bind(space)
                    .execute(&mut *db)
                    .await?;
            }
            receipt.revision += 1;
            return Ok(receipt);
        }
        ClearHistory => {
            if revision != expected {
                return Err(LearningError::Conflict);
            }
            // Keep the allowance already spent, explicit page ratings and saved revisions.
            // Incrementing revision also excludes foreground turns started before the reset.
            sqlx::query(
                "UPDATE learning_spaces SET revision=revision+1,manual=0,scheduled=NULL,
                        lease=NULL,lease_until=NULL,retries=0,last_run=0,last_maintenance=0 WHERE space=?",
            )
            .bind(space)
            .execute(&mut *db)
            .await?;
            sqlx::query("DELETE FROM learning_work WHERE space=?")
                .bind(space)
                .execute(&mut *db)
                .await?;
            sqlx::query("DELETE FROM learning_activity WHERE space=?")
                .bind(space)
                .execute(&mut *db)
                .await?;
            receipt.revision = if revision == 0 { 0 } else { revision + 1 };
            return Ok(receipt);
        }
        Organize | Cancel => {
            if revision != expected {
                return Err(LearningError::Conflict);
            }
            if !settings.enabled() {
                return Err(LearningError::Invalid);
            }
            let manual = matches!(req.action, Organize);
            if manual
                && sqlx::query_scalar::<_, bool>(
                    "SELECT EXISTS(SELECT 1 FROM learning_spaces WHERE space=? AND lease_until>?)",
                )
                .bind(space)
                .bind(now)
                .fetch_one(&mut *db)
                .await?
            {
                return Err(LearningError::Conflict);
            }
            sqlx::query(
                "UPDATE learning_spaces SET generation=generation+1, lease=NULL, lease_until=NULL, manual=?,
                     scheduled=?, retries=0
                 WHERE space=?",
            )
            .bind(manual)
            .bind(manual.then_some(now))
            .bind(space)
            .execute(&mut *db)
            .await?;
            if !manual {
                crate::dreaming::log_activity(
                    db,
                    space,
                    &LearningActivity::empty(LearningOutcome::Cancelled, now),
                )
                .await?;
            }
            return Ok(receipt);
        }
        Save {
            origin,
            id,
            title,
            collection,
            body,
            links,
        } => {
            if let Some(origin) = origin
                && (id.is_some()
                    || origin.id.trim().is_empty()
                    || origin.id.len() > 256
                    || origin.title.trim().is_empty()
                    || origin.title.len() > 1024
                    || origin.id.chars().any(char::is_control)
                    || origin.title.chars().any(char::is_control)
                    || (origin.kind == LearningOriginKind::ProjectText
                        && req.space.project.is_none()))
            {
                return Err(LearningError::Invalid);
            }
            let (mut summary, mut content) = if let Some(id) = id {
                let old = page(db, space, id, None).await?;
                if old.summary.kind != LearningKind::Page {
                    return Err(LearningError::Invalid);
                }
                (old.summary, old.content)
            } else {
                (
                    new_summary(LearningKind::Page, String::new(), String::new()),
                    LearningContent {
                        origin: origin.clone(),
                        body: String::new(),
                        reason: String::new(),
                        description: String::new(),
                        sources: Vec::new(),
                        links: Vec::new(),
                        evaluation: None,
                    },
                )
            };
            if summary.revision != expected {
                return Err(LearningError::Conflict);
            }
            validate_links(db, space, &summary.id, links).await?;
            summary.title = title.trim().to_owned();
            summary.collection = collection.trim().to_owned();
            summary.owner = LearningOwner::User;
            summary.status = LearningStatus::Current;
            content.body = body.clone();
            content.links = links.clone();
            content.reason = String::new();
            append(db, space, &mut summary, &content, now).await?;
            if settings.organize {
                // Resume weekly maintenance after an earlier week had no changes.
                // Manual pages alone do not authorize reading a past conversation.
                sqlx::query(
                    "UPDATE learning_spaces SET scheduled=max(last_maintenance+?,?)
                             WHERE space=? AND scheduled IS NULL AND last_maintenance>0
                             AND EXISTS(SELECT 1 FROM learning_work WHERE space=? AND done=1)",
                )
                .bind(crate::dreaming::WEEK)
                .bind(now + i64::from(settings.idle_minutes) * MINUTE)
                .bind(space)
                .bind(space)
                .execute(&mut *db)
                .await?;
            }
            return Ok(LearningReceipt {
                page: Some(summary.id),
                revision: summary.revision,
            });
        }
        Restore { id, .. }
        | Accept { id, .. }
        | Dismiss { id }
        | Archive { id }
        | Remove { id }
        | Connect { id, .. }
        | Rate { id, .. } => id,
    };
    let current = page(db, space, id, None).await?;
    let mut summary = current.summary;
    if summary.revision != expected {
        return Err(LearningError::Conflict);
    }
    let mut content = current.content;
    receipt.page = Some(id.clone());
    receipt.revision = expected;
    match &req.action {
        Restore { revision, .. } => {
            let prior = page(db, space, id, Some(*revision)).await?;
            summary.title = prior.summary.title;
            summary.collection = prior.summary.collection;
            summary.status = prior.summary.status;
            content = prior.content;
            summary.owner = LearningOwner::User;
        }
        Accept { pending, .. } => {
            if *pending != current.suggestion.is_some() {
                return Err(LearningError::Conflict);
            }
            if let Some(replacement) = current.suggestion {
                content = replacement;
            } else if !matches!(
                summary.status,
                LearningStatus::Exploring | LearningStatus::Suggested | LearningStatus::Archived
            ) {
                return Err(LearningError::Invalid);
            }
            summary.status = match summary.kind {
                LearningKind::Page => LearningStatus::Current,
                LearningKind::Skill => {
                    if !content.evaluation.as_ref().is_some_and(|e| e.passed) {
                        return Err(LearningError::Invalid);
                    }
                    LearningStatus::Enabled
                }
            };
            summary.owner = LearningOwner::User;
        }
        Dismiss { .. } if current.suggestion.is_some() => {
            // Keep the accepted version. Advancing the head invalidates concurrent reviews.
        }
        Dismiss { .. } | Archive { .. } => {
            summary.status = LearningStatus::Archived;
        }
        Remove { .. } => {
            let titles = sqlx::query_scalar::<_, String>(
                "SELECT summary FROM learning_versions WHERE page=?",
            )
            .bind(id)
            .fetch_all(&mut *db)
            .await?;
            for record in titles {
                let version: LearningSummary = serde_json::from_str(&record)?;
                sqlx::query(
                    "INSERT OR IGNORE INTO learning_tombstones(space,fingerprint) VALUES(?,?)",
                )
                .bind(space)
                .bind(hash(&title_key(version.kind, &version.title)))
                .execute(&mut *db)
                .await?;
            }
            for sql in [
                "DELETE FROM learning_connections WHERE page=?",
                "DELETE FROM learning_versions WHERE page=?",
                "DELETE FROM learning_pages WHERE id=?",
            ] {
                sqlx::query(sql).bind(id).execute(&mut *db).await?;
            }
            receipt.page = None;
            return Ok(receipt);
        }
        Connect {
            destination,
            connected,
            ..
        } => {
            if destination == &req.space
                || summary.kind != LearningKind::Page
                || (*connected && summary.status != LearningStatus::Current)
            {
                return Err(LearningError::Invalid);
            }
            let sql = if *connected {
                "INSERT OR IGNORE INTO learning_connections(page,destination) VALUES(?,?)"
            } else {
                "DELETE FROM learning_connections WHERE page=? AND destination=?"
            };
            sqlx::query(sql)
                .bind(id)
                .bind(destination.key())
                .execute(&mut *db)
                .await?;
            return Ok(receipt);
        }
        Rate { vote, .. } => {
            sqlx::query("UPDATE learning_pages SET vote=?,review_due=1 WHERE id=?")
                .bind(vote.value())
                .bind(id)
                .execute(&mut *db)
                .await?;
            if settings.enabled() {
                crate::dreaming::schedule(db, space, now, &settings).await?;
            }
            return Ok(receipt);
        }
        Configure { .. } | Organize | Cancel | ClearHistory | Save { .. } => {
            return Err(LearningError::Invalid);
        }
    }
    if summary.status != LearningStatus::Current {
        sqlx::query("DELETE FROM learning_connections WHERE page=?")
            .bind(id)
            .execute(&mut *db)
            .await?;
    }
    append(db, space, &mut summary, &content, now).await?;
    if matches!(req.action, Dismiss { .. })
        && let Some(vote) = current.vote
    {
        sqlx::query("UPDATE learning_pages SET vote=? WHERE id=?")
            .bind(vote.value())
            .bind(id)
            .execute(&mut *db)
            .await?;
    }
    receipt.revision = summary.revision;
    Ok(receipt)
}

impl LearningVote {
    pub(crate) fn value(self) -> i32 {
        match self {
            Self::Up => 1,
            Self::Down => -1,
        }
    }
}
