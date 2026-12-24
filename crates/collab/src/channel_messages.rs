//! Shared discussions use the same membership transaction as channel resources.
use super::*;
use std::collections::HashSet;

const PAGE_SIZE: usize = 40;
const MAX_SEQUENCE: u64 = 9_007_199_254_740_991;

pub(super) fn visible_to(channel: &Channel, actor: &str) -> bool {
    channel
        .member_ids
        .as_ref()
        .is_none_or(|ids| ids.iter().any(|id| id == actor))
}

pub(super) fn validate_participants(
    channel: &Channel,
    members: &[ChannelMember],
) -> Result<(), ChannelError> {
    if channel.direct == Some(true)
        && (!matches!(channel.member_ids.as_ref().map(Vec::len), Some(1 | 2))
            || channel.bots.is_some())
    {
        return Err(ChannelError::Invalid);
    }
    if let Some(ids) = &channel.member_ids {
        if channel.parent_id.is_some()
            || ids.is_empty()
            || ids.len() > members.len()
            || ids.iter().collect::<HashSet<_>>().len() != ids.len()
            || ids
                .iter()
                .any(|id| !members.iter().any(|member| member.id == *id))
        {
            return Err(ChannelError::Invalid);
        }
    }
    if let Some(bots) = &channel.bots {
        if bots.len() > 16
            || bots.iter().collect::<HashSet<_>>().len() != bots.len()
            || bots.iter().any(|bot| !valid_bot(bot))
        {
            return Err(ChannelError::Invalid);
        }
    }
    Ok(())
}

fn archived_direct(channel: &Channel) -> bool {
    channel.direct == Some(true)
        && channel
            .member_ids
            .as_ref()
            .is_some_and(|ids| ids.len() == 1)
}

fn valid_bot(name: &str) -> bool {
    crate::room::valid_display_name(name, 80)
        && !name.contains('@')
        && name == name.trim()
        && !name.is_empty()
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= 16_384 && !text.contains('\0')
}

pub(crate) fn validate_page(page: &ChannelMessagePage) -> Result<(), ChannelError> {
    if page.messages.len() > PAGE_SIZE
        || (page.has_more && page.messages.len() != PAGE_SIZE)
        || page
            .messages
            .windows(2)
            .any(|w| w[0].sequence >= w[1].sequence)
        || page.messages.iter().any(|m| {
            !valid_id(&m.member_id)
                || validate_name(&m.author).is_err()
                || m.sequence == 0
                || m.sequence > MAX_SEQUENCE
                || m.timestamp > MAX_SEQUENCE
                || !valid_text(&m.text)
                || m.bot.as_ref().is_some_and(|name| !valid_bot(name))
        })
    {
        return Err(ChannelError::Invalid);
    }
    Ok(())
}

fn message(row: sqlx::sqlite::SqliteRow) -> sqlx::Result<ChannelMessage> {
    Ok(ChannelMessage {
        sequence: row.try_get::<i64, _>(0)?.cast_unsigned(),
        member_id: row.try_get(1)?,
        author: row.try_get(2)?,
        bot: row.try_get(3)?,
        text: row.try_get(4)?,
        timestamp: row.try_get::<i64, _>(5)?.cast_unsigned(),
    })
}

/// One indexed lookup per visible channel in the existing snapshot transaction.
/// Sending messages does not advance the revision used for membership edits.
pub(super) async fn summarize(
    tx: &mut SqliteConnection,
    channels: &mut [Channel],
    members: &[ChannelMember],
    actor: &str,
) -> Result<(), ChannelError> {
    let last = "SELECT sequence,member_id,author,bot,substr(body,1,120),timestamp
        FROM collaboration_channel_messages WHERE channel_id=?1 ORDER BY sequence DESC LIMIT 1";
    for channel in channels {
        if channel.direct == Some(true) && !archived_direct(channel) {
            let peer = members
                .iter()
                .find(|m| m.id != actor && visible_to(channel, &m.id))
                .ok_or(ChannelError::Storage)?;
            channel.name.clone_from(&peer.name);
        }
        channel.latest = sqlx::query(last)
            .bind(&channel.id)
            .try_map(message)
            .fetch_optional(&mut *tx)
            .await?;
    }
    Ok(())
}

impl ChannelStore {
    pub async fn messages(
        &self,
        credential: &ChannelCredential,
        params: ChannelMessagesParams,
    ) -> Result<ChannelMessagePage, ChannelError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with(
                if matches!(params.action, ChannelMessageAction::Send { .. }) {
                    "BEGIN IMMEDIATE"
                } else {
                    "BEGIN"
                },
            )
            .await?;
        let (space, actor) = load(&mut tx, credential).await?;
        if space.id != params.space_id || actor != params.member_id {
            return Err(ChannelError::Denied);
        }
        let channel = space
            .channels
            .iter()
            .find(|c| c.id == params.channel_id && visible_to(c, &actor))
            .ok_or(ChannelError::Denied)?;
        let (after, sequence) = match params.action {
            ChannelMessageAction::Latest => (false, MAX_SEQUENCE),
            ChannelMessageAction::Before { sequence } => (false, sequence),
            ChannelMessageAction::After { sequence } => (true, sequence),
            ChannelMessageAction::Send {
                request_id,
                text,
                bot,
            } => {
                let member = space
                    .members
                    .iter()
                    .find(|m| m.id == actor)
                    .ok_or(ChannelError::Denied)?;
                if member.role == ChannelRole::Viewer
                    || archived_direct(channel)
                    || bot.as_ref().is_some_and(|name| {
                        !channel
                            .bots
                            .as_ref()
                            .is_some_and(|bots| bots.contains(name))
                    })
                {
                    return Err(ChannelError::Denied);
                }
                if !valid_text(&text) || request_id.is_empty() || request_id.len() > 80 {
                    return Err(ChannelError::Invalid);
                }
                // A retried send must return the original receipt, even after a lost HTTP response.
                sqlx::query(
                    "INSERT INTO collaboration_channel_messages(channel_id,member_id,request_id,author,bot,body,timestamp)
                    VALUES(?1,?2,?3,?4,?5,?6,CAST(unixepoch('subsec') * 1000 AS INTEGER))
                    ON CONFLICT(channel_id,member_id,request_id) DO NOTHING",
                ).bind(&channel.id).bind(&actor).bind(&request_id).bind(&member.name).bind(&bot).bind(&text).execute(&mut *tx).await.map(|result| result.rows_affected())?;
                let sent = sqlx::query(
                    "SELECT sequence,member_id,author,bot,body,timestamp FROM collaboration_channel_messages
                    WHERE channel_id=?1 AND member_id=?2 AND request_id=?3",
                ).bind(&channel.id).bind(&actor).bind(&request_id).try_map(message).fetch_one(&mut *tx).await?;
                if sent.text != text || sent.bot != bot {
                    return Err(ChannelError::Conflict);
                }
                tx.commit().await?;
                return Ok(ChannelMessagePage {
                    messages: vec![sent],
                    has_more: false,
                });
            }
        };
        if sequence > MAX_SEQUENCE {
            return Err(ChannelError::Invalid);
        }
        let mut messages = sqlx::query(if after {
            "SELECT sequence,member_id,author,bot,body,timestamp FROM collaboration_channel_messages
             WHERE channel_id=?1 AND sequence>?2 ORDER BY sequence LIMIT ?3"
        } else {
            "SELECT sequence,member_id,author,bot,body,timestamp FROM collaboration_channel_messages
             WHERE channel_id=?1 AND sequence<?2 ORDER BY sequence DESC LIMIT ?3"
        })
        .bind(&channel.id)
        .bind(sequence as i64)
        .bind((PAGE_SIZE + 1) as i64)
        .try_map(message)
        .fetch_all(&mut *tx)
        .await?;
        let has_more = messages.len() > PAGE_SIZE;
        messages.truncate(PAGE_SIZE);
        if !after {
            messages.reverse();
        }
        Ok(ChannelMessagePage { messages, has_more })
    }
}
