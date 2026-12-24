use super::Store;
use super::board_id;
use super::channel_id;
use super::check_session;
use crate::Result;
use crate::model::Message;
use crate::model::OUTPUT_BYTES;
use crate::model::Read;
use crate::model::Scope;
use crate::model::channel_name;
use crate::model::input;
use crate::model::post_id;
use crate::model::search_term;
use base64::Engine;
use base64::prelude::BASE64_URL_SAFE_NO_PAD;
use protocol::ThreadId;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;
use sqlx::Connection;
use sqlx::Row;

const POSTS: &str = "SELECT p.id, COALESCE(p.topic,p.id), c.name, p.author, p.created_at, p.body,
    (SELECT COUNT(*) FROM agent_board_posts replies WHERE replies.topic=p.id)
    FROM agent_board_posts p JOIN agent_board_channels c ON c.id=p.channel";

#[derive(Serialize, Deserialize)]
struct Position {
    filter: String,
    before: i64,
}

impl Store {
    pub(crate) async fn read(
        &self,
        scope: &Scope,
        member: &ThreadId,
        request: &Read,
    ) -> Result<Value> {
        let mut database = self.database.lock().await;
        let mut transaction = database.begin().await?;
        check_session(&mut transaction, scope).await?;
        let board = board_id(&mut transaction, scope).await?;
        if let Read::Post { id, offset, chars } = request {
            post_id(*id)?;
            let chars = chars.unwrap_or(1000) as usize;
            if !(1..=4000).contains(&chars) {
                return Err(input("chars must be between 1 and 4000"));
            }
            let message = sqlx::query(sqlx::AssertSqlSafe(format!(
                "{POSTS} WHERE c.board=?1 AND p.id=?2"
            )))
            .bind(board)
            .bind(id)
            .try_map(message)
            .fetch_optional(&mut *transaction)
            .await?
            .ok_or_else(|| input("post does not exist in this board"))?;
            return body(message, *offset, chars);
        }
        let (cursor, limit) = match request {
            Read::Channels { cursor, limit, .. }
            | Read::Topics { cursor, limit, .. }
            | Read::Posts { cursor, limit, .. }
            | Read::Unread { cursor, limit } => (cursor, limit.unwrap_or(20) as usize),
            Read::Post { .. } => unreachable!(),
        };
        if !(1..=50).contains(&limit) {
            return Err(input("limit must be between 1 and 50"));
        }
        let mut filters = serde_json::to_value(request)?;
        let object = filters.as_object_mut().expect("tagged read request");
        object.remove("cursor");
        object.remove("limit");
        let fingerprint = if matches!(request, Read::Unread { .. }) {
            format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(scope, member, filters))?)
            )
        } else {
            format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(scope, filters))?)
            )
        };
        let before = match cursor {
            None => None,
            Some(cursor) => {
                if cursor.len() > 512 {
                    return Err(input("cursor exceeds its maximum length"));
                }
                let bytes = BASE64_URL_SAFE_NO_PAD
                    .decode(cursor)
                    .map_err(|_| input("invalid cursor"))?;
                let position: Position =
                    serde_json::from_slice(&bytes).map_err(|_| input("invalid cursor"))?;
                if position.filter != fingerprint || position.before <= 0 {
                    return Err(input("cursor does not belong to this board and query"));
                }
                Some(position.before)
            }
        };
        let take = (limit + 1) as i64;
        let rows = match request {
            Read::Channels { query, .. } => {
                let query = search_term(query)?;
                sqlx::query(
                    "SELECT c.id,c.name,c.creator,c.created_at,
                     (SELECT COUNT(*) FROM agent_board_posts p WHERE p.channel=c.id),
                     (SELECT MAX(id) FROM agent_board_posts p WHERE p.channel=c.id)
                     FROM agent_board_channels c WHERE board=?1 AND instr(search_name,?2)>0
                     AND (?3 IS NULL OR c.id<?3) ORDER BY c.id DESC LIMIT ?4",
                )
                .bind(board)
                .bind(query)
                .bind(before)
                .bind(take)
                .try_map(|row: sqlx::sqlite::SqliteRow| {
                    Ok((
                        row.try_get(0)?,
                        json!({
                            "channel": row.try_get::<String,_>(1)?,
                            "creator": row.try_get::<String,_>(2)?,
                            "created_at": row.try_get::<i64,_>(3)?,
                            "posts": row.try_get::<i64,_>(4)?,
                            "last_post": row.try_get::<Option<i64>,_>(5)?,
                        }),
                    ))
                })
                .fetch_all(&mut *transaction)
                .await?
            }
            Read::Topics { channel, .. } => {
                channel_name(channel)?;
                let board = board.ok_or_else(|| input("channel does not exist in this board"))?;
                let channel = channel_id(&mut transaction, board, channel).await?;
                sqlx::query(sqlx::AssertSqlSafe(topics_sql(before)))
                    .bind(board)
                    .bind(channel)
                    .bind(before)
                    .bind(take)
                    .try_map(summary)
                    .fetch_all(&mut *transaction)
                    .await?
            }
            Read::Posts {
                channel,
                topic,
                author,
                query,
                ..
            } => {
                if let Some(channel) = channel {
                    channel_name(channel)?;
                    channel_id(
                        &mut transaction,
                        board.ok_or_else(|| input("channel does not exist in this board"))?,
                        channel,
                    )
                    .await?;
                }
                if let Some(topic) = topic {
                    post_id(*topic)?;
                    let exists: bool = sqlx::query_scalar(
                        "SELECT EXISTS(SELECT 1 FROM agent_board_posts p JOIN
                         agent_board_channels c ON c.id=p.channel
                         WHERE c.board=?1 AND p.id=?2 AND p.topic IS NULL)",
                    )
                    .bind(board)
                    .bind(topic)
                    .fetch_one(&mut *transaction)
                    .await?;
                    if !exists {
                        return Err(input("topic does not exist in this board"));
                    }
                }
                let query = search_term(query)?;
                sqlx::query(sqlx::AssertSqlSafe(posts_sql(
                    channel.as_deref(),
                    *topic,
                    author.as_ref(),
                    &query,
                    before,
                )))
                .bind(board)
                .bind(channel)
                .bind(topic)
                .bind(author.as_ref().map(ThreadId::as_str))
                .bind(query)
                .bind(before)
                .bind(take)
                .try_map(summary)
                .fetch_all(&mut *transaction)
                .await?
            }
            Read::Unread { .. } => {
                sqlx::query(sqlx::AssertSqlSafe(format!(
                    "{POSTS} JOIN agent_board_unread u ON u.post=p.id
                     WHERE u.board=?1 AND u.member=?2 AND (?3 IS NULL OR u.post<?3)
                     ORDER BY u.post DESC LIMIT ?4"
                )))
                .bind(board)
                .bind(member.as_str())
                .bind(before)
                .bind(take)
                .try_map(summary)
                .fetch_all(&mut *transaction)
                .await?
            }
            Read::Post { .. } => unreachable!(),
        };
        page(rows, limit, fingerprint)
    }
}

fn topics_sql(before: Option<i64>) -> String {
    let page = if before.is_some() { " AND p.id<?3" } else { "" };
    format!(
        "{POSTS} WHERE c.board=?1 AND p.channel=?2 AND p.topic IS NULL{page} ORDER BY p.id DESC LIMIT ?4"
    )
}

fn posts_sql(
    channel: Option<&str>,
    topic: Option<i64>,
    author: Option<&ThreadId>,
    query: &str,
    before: Option<i64>,
) -> String {
    let mut filters = String::from("c.board=?1");
    if channel.is_some() {
        filters.push_str(" AND c.name=?2");
    }
    if author.is_some() {
        filters.push_str(" AND p.author=?4");
    }
    if !query.is_empty() {
        filters.push_str(" AND instr(p.search_body,?5)>0");
    }
    if before.is_some() {
        filters.push_str(" AND p.id<?6");
    }
    if topic.is_some() {
        // Select one bounded page before loading bodies or counting replies on a root.
        // Replies use (topic, id); the root uses its primary key. The two sets are disjoint.
        let ids =
            "SELECT p.id FROM agent_board_posts p JOIN agent_board_channels c ON c.id=p.channel";
        format!(
            "WITH page AS (
            {ids} WHERE {filters} AND p.topic=?3 UNION ALL
            {ids} WHERE {filters} AND p.id=?3 ORDER BY 1 DESC LIMIT ?7
        ) {POSTS} JOIN page ON page.id=p.id ORDER BY p.id DESC"
        )
    } else {
        format!("{POSTS} WHERE {filters} ORDER BY p.id DESC LIMIT ?7")
    }
}

fn message(row: sqlx::sqlite::SqliteRow) -> sqlx::Result<Message> {
    let author = ThreadId::new(row.try_get::<String, _>(3)?)
        .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
    Ok(Message {
        id: row.try_get(0)?,
        topic: row.try_get(1)?,
        channel: row.try_get(2)?,
        author,
        time: row.try_get(4)?,
        text: row.try_get(5)?,
        replies: row.try_get(6)?,
    })
}

fn summary(row: sqlx::sqlite::SqliteRow) -> sqlx::Result<(i64, Value)> {
    let record = message(row)?;
    Ok((record.id, record.summary(200)))
}
fn page(mut rows: Vec<(i64, Value)>, limit: usize, fingerprint: String) -> Result<Value> {
    let mut more = rows.len() > limit;
    rows.truncate(limit);
    loop {
        let cursor = if more {
            let last = rows
                .last()
                .ok_or_else(|| input("one result exceeds the response limit"))?
                .0;
            Some(BASE64_URL_SAFE_NO_PAD.encode(serde_json::to_vec(&Position {
                filter: fingerprint.clone(),
                before: last,
            })?))
        } else {
            None
        };
        let value = json!({"items": rows.iter().map(|row| &row.1).collect::<Vec<_>>(), "next_cursor": cursor});
        if serde_json::to_vec(&value)?.len() <= OUTPUT_BYTES {
            return Ok(value);
        }
        rows.pop();
        more = true;
    }
}

fn body(message: Message, offset: usize, limit: usize) -> Result<Value> {
    let total = message.text.chars().count();
    if offset > total {
        return Err(input("offset is past the end of the post"));
    }
    let mut output = message.receipt();
    output["total_chars"] = total.into();
    output["next_offset"] = offset.into();
    output["text"] = "".into();
    // Reserve space for the final offset; charge every character its actual JSON escape cost.
    let overhead = serde_json::to_vec(&output)?.len() + 32;
    let mut budget = OUTPUT_BYTES
        .checked_sub(overhead)
        .ok_or_else(|| input("post metadata exceeds the response limit"))?;
    let mut text = String::new();
    let mut consumed = 0;
    for character in message.text.chars().skip(offset).take(limit) {
        let cost = serde_json::to_string(&character.to_string())?.len() - 2;
        if cost > budget {
            break;
        }
        text.push(character);
        budget -= cost;
        consumed += 1;
    }
    if consumed == 0 && offset < total {
        return Err(input("post metadata leaves no space for content"));
    }
    output["text"] = text.into();
    output["next_offset"] = if offset + consumed == total {
        Value::Null
    } else {
        (offset + consumed).into()
    };
    Ok(output)
}

#[cfg(test)]
#[path = "read_tests.rs"]
mod tests;
