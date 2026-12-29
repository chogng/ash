//! Retrieval starts with relevance. Exact-version feedback has a small, bounded influence.
use crate::*;
use ash_utils_string::take_bytes_at_char_boundary;
use sqlx::Row;
use std::collections::HashSet;

pub(crate) fn terms(query: &str) -> Vec<String> {
    let lower = take_bytes_at_char_boundary(query, 4096).to_lowercase();
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for word in lower.split(|c: char| !c.is_alphanumeric()) {
        if word.len() < 2
            || matches!(
                word,
                "the"
                    | "for"
                    | "and"
                    | "with"
                    | "this"
                    | "from"
                    | "that"
                    | "are"
                    | "you"
                    | "to"
                    | "an"
                    | "of"
                    | "in"
                    | "is"
                    | "on"
                    | "please"
            )
        {
            continue;
        }
        let mut add = |s: &str| {
            if terms.len() < 24 && seen.insert(s.to_owned()) {
                terms.push(s.to_owned());
            }
        };
        if word.len() <= 100 {
            add(word);
        }
        // Overlapping pairs also match unsegmented Japanese, Korean and Chinese queries.
        let mut previous = None;
        for (offset, c) in word.char_indices() {
            if matches!(c,'\u{3040}'..='\u{30ff}'|'\u{3400}'..='\u{9fff}'|'\u{ac00}'..='\u{d7af}') {
                if let Some(start) = previous {
                    add(&word[start..offset + c.len_utf8()]);
                }
                previous = Some(offset);
            } else {
                previous = None;
            }
        }
        if terms.len() >= 24 {
            break;
        }
    }
    terms
}

pub(crate) fn topics(query: &str) -> Vec<String> {
    terms(query)
        .into_iter()
        .take(12)
        .map(|s| hash(&s))
        .collect()
}

#[derive(Debug)]
pub struct KnowledgeHit {
    pub space: LearningSpace,
    pub summary: LearningSummary,
    pub body: String,
}

pub(crate) fn relevance(terms: &[String], title: &str, search: &str) -> i32 {
    let title = title.to_lowercase();
    terms
        .iter()
        .map(|term| {
            if title.contains(term) {
                8
            } else if search.contains(term) {
                4
            } else {
                0
            }
        })
        .sum()
}

/// Score each task at most once, even if several terms match. A single inferred outcome is neutral.
async fn adjustment(
    db: &mut Db,
    key: &str,
    topics: &[String],
    reference: &LearningReference,
) -> Result<i32> {
    if topics.is_empty() {
        return Ok(0);
    }
    let row = sqlx::query(
        "SELECT count(*) AS n, coalesce(sum(value),0) AS net
         FROM (SELECT work, max(value) AS value
         FROM learning_utility
         WHERE space=? AND reference=? AND topic IN (SELECT value
         FROM json_each(?))
         GROUP BY work
         ORDER BY work DESC
         LIMIT 12)",
    )
    .bind(key)
    .bind(reference.key())
    .bind(json(&topics)?)
    .fetch_one(db)
    .await?;
    let count: i32 = row.try_get("n")?;
    let net: i32 = row.try_get("net")?;
    Ok(if count < 2 { 0 } else { net.clamp(-3, 3) })
}

impl LearningStore {
    pub async fn adjustments(
        &self,
        space: &LearningSpace,
        query: &str,
        refs: &[LearningReference],
    ) -> Result<Vec<i32>> {
        let key = space.key();
        let mut conn = self.database.lock().await;
        let (settings, _) = policy(&mut conn, &key).await?;
        if !settings.enabled() {
            return Ok(vec![0; refs.len()]);
        }
        let topics = topics(query);
        let mut scores = Vec::with_capacity(refs.len());
        for reference in refs {
            scores.push(adjustment(&mut conn, &key, &topics, reference).await?);
        }
        Ok(scores)
    }

    /// The host also revalidates any origin project before inserting a connected page.
    pub async fn recall(&self, space: &LearningSpace, query: &str) -> Result<Vec<KnowledgeHit>> {
        let key = space.key();
        let mut conn = self.database.lock().await;
        let (settings, _) = policy(&mut conn, &key).await?;
        let words = terms(query);
        if !settings.recall || words.is_empty() {
            return Ok(Vec::new());
        }
        let topics = topics(query);
        let mut ranked = Vec::new();
        let rows = sqlx::query(
            "SELECT p.space, p.vote, v.summary, v.searchable
             FROM learning_pages p
             JOIN learning_versions v ON p.id=v.page AND p.head=v.revision
             WHERE (p.space=? OR p.id IN (SELECT page
             FROM learning_connections
             WHERE destination=?)) AND p.vote>=0 AND json_extract(v.summary,'$.kind')='page' AND
                 json_extract(v.summary,'$.status')='current'
             AND EXISTS(SELECT 1
             FROM json_each(?) term
             WHERE instr(v.searchable, term.value)>0)
             ORDER BY v.updated DESC
             LIMIT 256",
        )
        .bind(&key)
        .bind(&key)
        .bind(json(&words)?)
        .fetch_all(&mut *conn)
        .await?;
        for row in rows {
            let summary: LearningSummary = serde_json::from_str(row.try_get("summary")?)?;
            let origin = LearningSpace::from_key(row.try_get("space")?)?;
            let mut score = relevance(&words, &summary.title, row.try_get("searchable")?);
            if score == 0 {
                continue;
            }
            score += 2 * row.try_get::<i32, _>("vote")?;
            if summary.owner == LearningOwner::User {
                score += 1;
            }
            ranked.push((score, summary, origin));
        }
        ranked.sort_by_key(|(s, _, _)| std::cmp::Reverse(*s));
        ranked.truncate(16);
        if settings.enabled() {
            for (score, summary, _) in &mut ranked {
                let r = LearningReference {
                    source: "knowledge".into(),
                    reference: format!("knowledge:{}", summary.id),
                    revision: summary.revision.to_string(),
                    loaded: false,
                    cited: false,
                };
                *score += adjustment(&mut conn, &key, &topics, &r).await?;
            }
            ranked.sort_by_key(|(s, _, _)| std::cmp::Reverse(*s));
        }
        let mut hits = Vec::new();
        for (_, summary, space) in ranked {
            if hits.len() == 4 {
                break;
            }
            if !safe(&summary.title) {
                continue;
            }
            let content: String = sqlx::query_scalar(
                "SELECT content FROM learning_versions WHERE page=? AND revision=?",
            )
            .bind(&summary.id)
            .bind(summary.revision)
            .fetch_one(&mut *conn)
            .await?;
            let page: LearningContent = serde_json::from_str(&content)?;
            if !safe(&page.body) {
                continue;
            }
            let body = passage(&page.body, &words, 3072).to_owned();
            hits.push(KnowledgeHit {
                summary,
                body,
                space,
            });
        }
        Ok(hits)
    }

    pub async fn enabled_skills(
        &self,
        space: &LearningSpace,
    ) -> Result<Vec<(LearningSummary, LearningContent)>> {
        let mut conn = self.database.lock().await;
        let rows = sqlx::query(
            "SELECT v.summary, v.content
             FROM learning_pages p
             JOIN learning_versions v ON p.id=v.page AND p.head=v.revision
             WHERE p.space=? AND p.vote>=0 AND json_extract(v.summary,'$.kind')='skill' AND
                 json_extract(v.summary,'$.status')='enabled'
             ORDER BY p.id",
        )
        .bind(space.key())
        .fetch_all(&mut *conn)
        .await?;
        rows.iter()
            .map(|row| {
                Ok((
                    serde_json::from_str(row.try_get("summary")?)?,
                    serde_json::from_str(row.try_get("content")?)?,
                ))
            })
            .collect()
    }
}

/// Select a contiguous passage in the original text. Overlapping windows avoid losing
/// a match at a byte boundary. Equal scores retain the start of the page.
pub(crate) fn passage<'a>(body: &'a str, words: &[String], limit: usize) -> &'a str {
    if body.len() <= limit || words.is_empty() {
        return take_bytes_at_char_boundary(body, limit);
    }
    let mut best = take_bytes_at_char_boundary(body, limit);
    let mut score = 0;
    let last = body.ceil_char_boundary(body.len() - limit);
    for offset in (0..last).step_by((limit / 2).max(1)).chain([last]) {
        let start = body.ceil_char_boundary(offset);
        let candidate = take_bytes_at_char_boundary(&body[start..], limit);
        let rank = relevance(words, "", &candidate.to_lowercase());
        if rank > score {
            (best, score) = (candidate, rank);
        }
    }
    best
}
