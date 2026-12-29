//! An index into the immutable observations and their replaceable assessments.
//! Ranking, the Library inspector and Dreaming all use the same revision identity.
use crate::*;
use sqlx::Row;

pub(super) async fn index(db: &mut Db, work: i64, refs: &[LearningReference]) -> Result<()> {
    if refs.is_empty() {
        return Ok(());
    }
    let keys = refs.iter().map(LearningReference::key).collect::<Vec<_>>();
    sqlx::query(
        "INSERT OR IGNORE INTO learning_reference_index(work, position, identity)
         SELECT ?, key, value FROM json_each(?)",
    )
    .bind(work)
    .bind(json(&keys)?)
    .execute(db)
    .await?;
    Ok(())
}

/// Repair any missing index entries after an upgrade or an interrupted rebuild.
pub(super) async fn backfill(db: &mut Db) -> Result<()> {
    let mut cursor = 0_i64;
    loop {
        let rows = sqlx::query(
            "SELECT id, refs FROM learning_work w WHERE id>? AND refs<>'[]'
               AND NOT EXISTS (SELECT 1 FROM learning_reference_index i WHERE i.work=w.id)
             ORDER BY id LIMIT 100",
        )
        .bind(cursor)
        .fetch_all(&mut *db)
        .await?;
        if rows.is_empty() {
            return Ok(());
        }
        for row in rows {
            cursor = row.try_get("id")?;
            let references: Vec<LearningReference> = serde_json::from_str(row.try_get("refs")?)?;
            index(db, cursor, &references).await?;
        }
    }
}

pub(super) fn entry_key(summary: &LearningSummary, content: &LearningContent) -> Result<String> {
    let (source, reference, revision) = match summary.kind {
        LearningKind::Page => (
            "knowledge",
            format!("knowledge:{}", summary.id),
            summary.revision.to_string(),
        ),
        LearningKind::Skill => {
            let method = ash_skills::ManagedSkill::new(
                &summary.id,
                summary.title.clone(),
                content.description.clone(),
                content.body.clone(),
            )
            .map_err(|_| LearningError::Invalid)?;
            let entry = method.entry();
            (
                "skills",
                format!("{}:{}", entry.id().source, entry.id().name),
                entry.content_digest().to_string(),
            )
        }
    };
    Ok(LearningReference {
        source: source.into(),
        reference,
        revision,
        loaded: false,
        cited: false,
    }
    .key())
}

pub(super) async fn read(db: &mut Db, space: &str, key: &str) -> Result<LearningImpact> {
    let row = sqlx::query(
        "WITH matches AS (
            SELECT json_extract(w.refs,'$['||i.position||']') AS r, a.value AS signal
            FROM learning_reference_index i JOIN learning_work w ON w.id=i.work
            LEFT JOIN json_each(w.assessment) a ON json_extract(a.value,'$.index')=i.position
            WHERE w.space=? AND i.identity=?
         )
         SELECT count(*) FILTER (WHERE json_extract(r,'$.loaded')) AS exposures,
                count(*) FILTER (WHERE json_extract(r,'$.cited')) AS citations,
                count(*) FILTER (WHERE json_extract(signal,'$.applied')) AS applied,
                count(*) FILTER (WHERE json_extract(signal,'$.value')=1) AS helpful,
                count(*) FILTER (WHERE json_extract(signal,'$.value')=-1) AS harmful,
                count(*) FILTER (WHERE json_extract(signal,'$.corrected')) AS corrections
         FROM matches",
    )
    .bind(space)
    .bind(key)
    .fetch_one(db)
    .await?;
    Ok(LearningImpact {
        exposures: row.try_get("exposures")?,
        citations: row.try_get("citations")?,
        applied: row.try_get("applied")?,
        helpful: row.try_get("helpful")?,
        harmful: row.try_get("harmful")?,
        corrections: row.try_get("corrections")?,
    })
}
