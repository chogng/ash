//! SQLite is the single authority for space membership and its inherited channel permissions.
use ash_secrets::SecretValue;
pub use contract::channels::*;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest;
use sha2::Sha256;
use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::path::Path;

#[path = "channel_messages.rs"]
mod messages;
pub(crate) use messages::validate_page;
use messages::validate_participants;
use messages::visible_to;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChannelError {
    Invalid,
    Denied,
    Conflict,
    Storage,
    Transport,
}
impl std::fmt::Display for ChannelError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Channel operation failed: {self:?}")
    }
}
impl std::error::Error for ChannelError {}
impl From<sqlx::Error> for ChannelError {
    fn from(_: sqlx::Error) -> Self {
        Self::Storage
    }
}

/// A member credential is never stored in the room database or included in snapshots.
#[derive(Debug)]
pub struct ChannelCredential(SecretValue);
impl ChannelCredential {
    pub fn generate() -> Result<Self, ChannelError> {
        Self::parse(identifier()?)
    }
    pub fn parse(value: String) -> Result<Self, ChannelError> {
        if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(ChannelError::Invalid);
        }
        Ok(Self(SecretValue::new(value.into_bytes())))
    }
    pub fn expose(&self) -> &str {
        std::str::from_utf8(self.0.expose()).expect("hexadecimal credential")
    }
    fn digest(&self) -> String {
        format!("{:x}", Sha256::digest(self.0.expose()))
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Space {
    id: String,
    name: String,
    revision: u64,
    channels: Vec<Channel>,
    members: Vec<ChannelMember>,
}
impl Space {
    async fn snapshot(
        mut self,
        tx: &mut SqliteConnection,
        member_id: String,
    ) -> Result<ChannelSnapshot, ChannelError> {
        self.channels.retain(|c| visible_to(c, &member_id));
        messages::summarize(tx, &mut self.channels, &self.members, &member_id).await?;
        Ok(self.full_snapshot(member_id))
    }
    fn full_snapshot(self, member_id: String) -> ChannelSnapshot {
        ChannelSnapshot {
            id: self.id,
            name: self.name,
            revision: self.revision,
            channels: self.channels,
            members: self.members,
            member_id,
        }
    }
}

pub struct ChannelStore {
    connection: ash_sqlite::Database,
}
impl ChannelStore {
    pub async fn open(path: impl AsRef<Path>) -> Result<Self, ChannelError> {
        let db = ash_sqlite::Database::open(path.as_ref(), ash_sqlite::SqliteDurability::Durable)
            .await
            .map_err(|_| ChannelError::Storage)?;
        let mut connection = db.lock().await;
        configure_resources(&mut connection).await?;
        drop(connection);
        Ok(Self { connection: db })
    }

    /// Issues a credential restricted to one channel resource. Membership is checked again
    /// by every resource operation; a saved grant never outlives channel access.
    pub async fn resource(
        &self,
        credential: &ChannelCredential,
        params: ChannelResourceParams,
        kind: ChannelResourceKind,
    ) -> Result<ChannelResourceAccess, ChannelError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection.begin_with("BEGIN IMMEDIATE").await?;
        let (space, member) = load(&mut tx, credential).await?;
        if space.id != params.space_id
            || !space
                .channels
                .iter()
                .any(|c| c.id == params.channel_id && visible_to(c, &member))
        {
            return Err(ChannelError::Denied);
        }
        let resource = format!("{}{}", kind.prefix(), params.channel_id);
        // Domain separation makes a leaked resource token unusable as an account token
        // or as a grant for a different channel/resource. Only its hash is persisted.
        let token = format!(
            "{:x}",
            Sha256::digest(
                format!("ash-channel-resource-v1:{}:{resource}", credential.expose()).as_bytes()
            )
        );
        sqlx::query("INSERT OR IGNORE INTO collaboration_channel_resources VALUES(?1,?2,?3)")
            .bind(&resource)
            .bind(&space.id)
            .bind(&params.channel_id)
            .execute(&mut *tx)
            .await
            .map(|result| result.rows_affected())?;
        sqlx::query("INSERT OR IGNORE INTO collaboration_resource_grants VALUES(?1,?2,?3)")
            .bind(ChannelCredential::parse(token.clone())?.digest())
            .bind(&resource)
            .bind(&member)
            .execute(&mut *tx)
            .await
            .map(|result| result.rows_affected())?;
        tx.commit().await?;
        Ok(ChannelResourceAccess {
            server_url: String::new(),
            resource_id: resource,
            credential: token,
        })
    }

    /// Reusing the same owner credential recovers a create whose response was lost.
    pub async fn create(
        &self,
        credential: &ChannelCredential,
        name: &str,
        member_name: &str,
    ) -> Result<ChannelSnapshot, ChannelError> {
        let name = validate_name(name)?;
        let member_name = validate_name(member_name)?;
        let mut connection = self.connection.lock().await;
        let mut tx = connection.begin_with("BEGIN IMMEDIATE").await?;
        if identity(&mut tx, credential).await?.is_some() {
            let (space, member) = load(&mut tx, credential).await?;
            if space.name != name
                || !space.members.iter().any(|m| {
                    m.id == member && m.name == member_name && m.role == ChannelRole::Owner
                })
            {
                return Err(ChannelError::Conflict);
            }
            return space.snapshot(&mut tx, member).await;
        }
        let member = ChannelMember {
            id: identifier()?,
            name: member_name,
            role: ChannelRole::Owner,
        };
        let member_id = member.id.clone();
        let space = Space {
            id: identifier()?,
            name,
            revision: 0,
            channels: vec![],
            members: vec![member],
        };
        save(&mut tx, &space).await?;
        sqlx::query("INSERT INTO collaboration_channel_members VALUES (?1,?2,?3)")
            .bind(credential.digest())
            .bind(&space.id)
            .bind(&member_id)
            .execute(&mut *tx)
            .await
            .map(|result| result.rows_affected())?;
        let result = space.snapshot(&mut tx, member_id).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn read(
        &self,
        credential: &ChannelCredential,
    ) -> Result<ChannelSnapshot, ChannelError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection.begin().await?;
        let (space, member) = load(&mut tx, credential).await?;
        space.snapshot(&mut tx, member).await
    }

    pub async fn edit(
        &self,
        credential: &ChannelCredential,
        edit: ChannelEditParams,
    ) -> Result<ChannelSnapshot, ChannelError> {
        let mut connection = self.connection.lock().await;
        // Role checks, revision checks and writes share one write transaction, including across hosts.
        let mut tx = connection.begin_with("BEGIN IMMEDIATE").await?;
        let (mut space, actor) = load(&mut tx, credential).await?;
        let role = space
            .members
            .iter()
            .find(|m| m.id == actor)
            .ok_or(ChannelError::Denied)?
            .role;
        let managing = matches!(
            edit.change,
            ChannelChange::SetRole { .. } | ChannelChange::RemoveMember { .. }
        );
        if role == ChannelRole::Viewer || (managing && role != ChannelRole::Owner) {
            return Err(ChannelError::Denied);
        }
        if space.id != edit.space_id || space.revision != edit.revision {
            return Err(ChannelError::Conflict);
        }
        match &edit.change {
            ChannelChange::Rename { channel_id, .. }
            | ChannelChange::Remove { channel_id }
            | ChannelChange::SetParticipants { channel_id, .. } => {
                if space.channels.iter().any(|c| {
                    c.id == *channel_id && (!visible_to(c, &actor) || c.direct == Some(true))
                }) {
                    return Err(ChannelError::Denied);
                }
            }
            ChannelChange::Create { .. }
            | ChannelChange::StartDiscussion { .. }
            | ChannelChange::StartDirect { .. }
            | ChannelChange::SetRole { .. }
            | ChannelChange::RemoveMember { .. } => {}
        }
        match edit.change {
            ChannelChange::StartDirect { member_id } => {
                let peer = space
                    .members
                    .iter()
                    .find(|m| m.id == member_id && m.id != actor)
                    .ok_or(ChannelError::Invalid)?;
                if space.channels.iter().any(|c| {
                    c.direct == Some(true) && visible_to(c, &actor) && visible_to(c, &member_id)
                }) {
                    return space.snapshot(&mut tx, actor).await;
                }
                if space.channels.len() >= 1000 {
                    return Err(ChannelError::Invalid);
                }
                space.channels.push(Channel {
                    id: identifier()?,
                    name: peer.name.clone(),
                    parent_id: None,
                    member_ids: Some(vec![actor.clone(), member_id]),
                    bots: None,
                    direct: Some(true),
                    latest: None,
                });
            }
            ChannelChange::StartDiscussion {
                name,
                member_ids,
                bots,
            } => {
                if space.channels.len() >= 1000 || !member_ids.contains(&actor) {
                    return Err(ChannelError::Invalid);
                }
                let channel = Channel {
                    id: identifier()?,
                    name: validate_name(&name)?,
                    parent_id: None,
                    member_ids: Some(member_ids),
                    bots: Some(bots),
                    direct: None,
                    latest: None,
                };
                validate_participants(&channel, &space.members)?;
                space.channels.push(channel);
            }
            ChannelChange::SetParticipants {
                channel_id,
                member_ids,
                bots,
            } => {
                let channel = space
                    .channels
                    .iter_mut()
                    .find(|c| c.id == channel_id)
                    .ok_or(ChannelError::Conflict)?;
                // Never broaden a restricted conversation to the whole space, or hide a public channel.
                if channel.member_ids.is_some() != member_ids.is_some()
                    || member_ids.as_ref().is_some_and(|ids| !ids.contains(&actor))
                {
                    return Err(ChannelError::Invalid);
                }
                channel.member_ids = member_ids;
                channel.bots = Some(bots);
                validate_participants(channel, &space.members)?;
            }
            ChannelChange::Create { name, parent_id } => {
                let name = validate_name(&name)?;
                validate_sibling(&space, &name, parent_id.as_deref(), None)?;
                let mut parent = parent_id.as_deref();
                let mut depth = 0;
                while let Some(id) = parent {
                    let channel = space
                        .channels
                        .iter()
                        .find(|c| c.id == id)
                        .ok_or(ChannelError::Invalid)?;
                    if channel.member_ids.is_some() {
                        return Err(ChannelError::Invalid);
                    }
                    depth += 1;
                    if depth >= 16 {
                        return Err(ChannelError::Invalid);
                    }
                    parent = channel.parent_id.as_deref();
                }
                if space.channels.len() >= 1000 {
                    return Err(ChannelError::Invalid);
                }
                space.channels.push(Channel {
                    id: identifier()?,
                    name,
                    parent_id,
                    member_ids: None,
                    direct: None,
                    latest: None,
                    bots: None,
                });
            }
            ChannelChange::Rename { channel_id, name } => {
                let name = validate_name(&name)?;
                let channel = space
                    .channels
                    .iter()
                    .find(|c| c.id == channel_id)
                    .ok_or(ChannelError::Conflict)?;
                if channel.member_ids.is_none() {
                    validate_sibling(
                        &space,
                        &name,
                        channel.parent_id.as_deref(),
                        Some(&channel_id),
                    )?;
                }
                space
                    .channels
                    .iter_mut()
                    .find(|c| c.id == channel_id)
                    .ok_or(ChannelError::Conflict)?
                    .name = name;
            }
            ChannelChange::Remove { channel_id } => {
                if !space.channels.iter().any(|c| c.id == channel_id) {
                    return Err(ChannelError::Conflict);
                }
                let mut removed = std::collections::HashSet::from([channel_id]);
                loop {
                    let count = removed.len();
                    for channel in &space.channels {
                        if channel
                            .parent_id
                            .as_ref()
                            .is_some_and(|id| removed.contains(id))
                        {
                            removed.insert(channel.id.clone());
                        }
                    }
                    if removed.len() == count {
                        break;
                    }
                }
                for id in &removed {
                    sqlx::query("DELETE FROM collaboration_channel_messages WHERE channel_id=?1")
                        .bind(&id)
                        .execute(&mut *tx)
                        .await
                        .map(|result| result.rows_affected())?;
                }
                space.channels.retain(|c| !removed.contains(&c.id));
            }
            ChannelChange::SetRole { member_id, role } => {
                let index = protect_owner(&space, &member_id, Some(role))?;
                space.members[index].role = role;
            }
            ChannelChange::RemoveMember { member_id } => {
                let index = protect_owner(&space, &member_id, None)?;
                // Self-removal would make the response inaccessible. Disconnect is a separate local action.
                if member_id == actor {
                    return Err(ChannelError::Invalid);
                }
                let removed = space.members.remove(index);
                for channel in &mut space.channels {
                    if let Some(ids) = &mut channel.member_ids {
                        if channel.direct == Some(true) && ids.contains(&member_id) {
                            // Keep the history private to the remaining member, labeled with the former peer.
                            channel.name.clone_from(&removed.name);
                        }
                        ids.retain(|id| id != &member_id);
                        if ids.is_empty() {
                            sqlx::query(
                                "DELETE FROM collaboration_channel_messages WHERE channel_id=?1",
                            )
                            .bind(&channel.id)
                            .execute(&mut *tx)
                            .await
                            .map(|result| result.rows_affected())?;
                        }
                    }
                }
                space
                    .channels
                    .retain(|c| !c.member_ids.as_ref().is_some_and(Vec::is_empty));
                sqlx::query(
                    "DELETE FROM collaboration_channel_members WHERE space_id=?1 AND member_id=?2",
                )
                .bind(&space.id)
                .bind(&member_id)
                .execute(&mut *tx)
                .await
                .map(|result| result.rows_affected())?;
            }
        }
        if space.revision >= 9_007_199_254_740_991 {
            return Err(ChannelError::Invalid);
        }
        space.revision += 1;
        save(&mut tx, &space).await?;
        let result = space.snapshot(&mut tx, actor).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn invite(
        &self,
        credential: &ChannelCredential,
        invite: ChannelInvite,
    ) -> Result<ChannelSnapshot, ChannelError> {
        let member_credential = ChannelCredential::parse(invite.credential)?;
        let name = validate_name(&invite.params.name)?;
        let mut connection = self.connection.lock().await;
        let mut tx = connection.begin_with("BEGIN IMMEDIATE").await?;
        let (mut space, actor) = load(&mut tx, credential).await?;
        if !space
            .members
            .iter()
            .any(|m| m.id == actor && m.role == ChannelRole::Owner)
        {
            return Err(ChannelError::Denied);
        }
        if space.id != invite.params.space_id || space.revision != invite.params.revision {
            return Err(ChannelError::Conflict);
        }
        if space.members.len() >= 256 || identity(&mut tx, &member_credential).await?.is_some() {
            return Err(ChannelError::Invalid);
        }
        let member = ChannelMember {
            id: identifier()?,
            name,
            role: invite.params.role,
        };
        sqlx::query("INSERT INTO collaboration_channel_members VALUES (?1,?2,?3)")
            .bind(member_credential.digest())
            .bind(&space.id)
            .bind(&member.id)
            .execute(&mut *tx)
            .await
            .map(|result| result.rows_affected())?;
        space.members.push(member);
        if space.revision >= 9_007_199_254_740_991 {
            return Err(ChannelError::Invalid);
        }
        space.revision += 1;
        save(&mut tx, &space).await?;
        let result = space.snapshot(&mut tx, actor).await?;
        tx.commit().await?;
        Ok(result)
    }
}

fn protect_owner(
    space: &Space,
    id: &str,
    role: Option<ChannelRole>,
) -> Result<usize, ChannelError> {
    let index = space
        .members
        .iter()
        .position(|m| m.id == id)
        .ok_or(ChannelError::Conflict)?;
    if space.members[index].role == ChannelRole::Owner
        && role != Some(ChannelRole::Owner)
        && space
            .members
            .iter()
            .filter(|m| m.role == ChannelRole::Owner)
            .count()
            == 1
    {
        return Err(ChannelError::Invalid);
    }
    Ok(index)
}
fn validate_sibling(
    space: &Space,
    name: &str,
    parent: Option<&str>,
    except: Option<&str>,
) -> Result<(), ChannelError> {
    if space.channels.iter().any(|c| {
        c.member_ids.is_none()
            && c.parent_id.as_deref() == parent
            && Some(c.id.as_str()) != except
            && c.name.to_lowercase() == name.to_lowercase()
    }) {
        return Err(ChannelError::Conflict);
    }
    Ok(())
}
pub(crate) fn validate_name(name: &str) -> Result<String, ChannelError> {
    let name = name.trim();
    if !crate::room::valid_display_name(name, 80) || name.contains('/') {
        return Err(ChannelError::Invalid);
    }
    Ok(name.into())
}
fn identifier() -> Result<String, ChannelError> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| ChannelError::Storage)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
async fn identity(
    connection: &mut SqliteConnection,
    credential: &ChannelCredential,
) -> Result<Option<(String, String)>, ChannelError> {
    Ok(sqlx::query(
        "SELECT space_id, member_id FROM collaboration_channel_members WHERE credential=?1",
    )
    .bind(credential.digest())
    .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
    .fetch_optional(&mut *connection)
    .await?)
}
async fn load(
    connection: &mut SqliteConnection,
    credential: &ChannelCredential,
) -> Result<(Space, String), ChannelError> {
    let (id, member) = identity(connection, credential)
        .await?
        .ok_or(ChannelError::Denied)?;
    let data: String = sqlx::query("SELECT data FROM collaboration_spaces WHERE id=?1")
        .bind(&id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_one(&mut *connection)
        .await?;
    if data.len() > 1_048_576 {
        return Err(ChannelError::Storage);
    }
    let space: Space = serde_json::from_str(&data).map_err(|_| ChannelError::Storage)?;
    if !space.members.iter().any(|m| m.id == member) {
        return Err(ChannelError::Denied);
    }
    validate_snapshot(&space.clone().full_snapshot(member.clone()))
        .map_err(|_| ChannelError::Storage)?;
    Ok((space, member))
}
async fn save(connection: &mut SqliteConnection, space: &Space) -> Result<(), ChannelError> {
    let data = serde_json::to_string(space).map_err(|_| ChannelError::Storage)?;
    if data.len() > 1_048_576 {
        return Err(ChannelError::Invalid);
    }
    sqlx::query(
        "INSERT INTO collaboration_spaces VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
    ).bind(&space.id).bind(&data).execute(&mut *connection).await.map(|result| result.rows_affected())?;
    Ok(())
}

#[cfg(test)]
#[path = "channels_tests.rs"]
mod tests;

// Bound persisted and remote trees and reject cycles before they reach UI recursion.
pub(crate) fn validate_snapshot(snapshot: &ChannelSnapshot) -> Result<(), ChannelError> {
    if snapshot.channels.len() > 1000
        || snapshot.members.is_empty()
        || snapshot.members.len() > 256
        || snapshot.revision > 9_007_199_254_740_991
        || !snapshot
            .members
            .iter()
            .any(|m| m.role == ChannelRole::Owner)
        || !snapshot.members.iter().any(|m| m.id == snapshot.member_id)
    {
        return Err(ChannelError::Invalid);
    }
    let mut ids = std::collections::HashSet::new();
    for channel in &snapshot.channels {
        validate_participants(channel, &snapshot.members)?;
        if !ids.insert(&channel.id)
            || !valid_id(&channel.id)
            || validate_name(&channel.name).is_err()
        {
            return Err(ChannelError::Invalid);
        }
        let mut parent = channel.parent_id.as_deref();
        let mut depth = 0;
        while let Some(id) = parent {
            depth += 1;
            if depth >= 16 {
                return Err(ChannelError::Invalid);
            }
            parent = snapshot
                .channels
                .iter()
                .find(|c| c.id == id)
                .ok_or(ChannelError::Invalid)?
                .parent_id
                .as_deref();
        }
    }
    let mut ids = std::collections::HashSet::new();
    if !valid_id(&snapshot.id) || validate_name(&snapshot.name).is_err() {
        return Err(ChannelError::Invalid);
    }
    for member in &snapshot.members {
        if !ids.insert(&member.id) || !valid_id(&member.id) || validate_name(&member.name).is_err()
        {
            return Err(ChannelError::Invalid);
        }
    }
    Ok(())
}
fn valid_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Resource kinds have distinct identities and credentials, even within the same channel.
#[derive(Clone, Copy)]
pub enum ChannelResourceKind {
    Notes,
    Call,
}
impl ChannelResourceKind {
    pub(crate) fn prefix(self) -> &'static str {
        match self {
            Self::Notes => "channel-notes-md-",
            Self::Call => "channel-call-",
        }
    }
}

/// Shared-database initialization allows notes and media to authorize inside their own
/// SQLite transactions, rather than checking a stale membership snapshot over an RPC.
pub async fn configure_resources(connection: &mut SqliteConnection) -> Result<(), ChannelError> {
    RESOURCE_MIGRATOR
        .run_async(connection)
        .await
        .map_err(|_| ChannelError::Storage)
}

const RESOURCE_MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "channel-resources",
    &[
        ash_sqlite::Migration::sql(
            1,
            include_str!("../migrations/channel-resources/0001_resources.sql"),
        ),
        ash_sqlite::Migration::sql(
            2,
            include_str!("../migrations/channel-resources/0002_messages.sql"),
        ),
    ],
);

/// Resolves the current inherited membership for a resource. None means an independent
/// resource; an empty list means a channel was deleted and all access has been revoked.
pub async fn resource_members(
    connection: &mut SqliteConnection,
    resource: &str,
) -> Result<Option<Vec<ChannelMember>>, ChannelError> {
    let binding: Option<(String, String)> =
        sqlx::query("SELECT space_id,channel_id FROM collaboration_channel_resources WHERE id=?1")
            .bind(&resource)
            .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
            .fetch_optional(&mut *connection)
            .await?;
    let Some((space_id, channel_id)) = binding else {
        return Ok(None);
    };
    let data: String = sqlx::query("SELECT data FROM collaboration_spaces WHERE id=?1")
        .bind(&space_id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_one(&mut *connection)
        .await?;
    if data.len() > 1_048_576 {
        return Err(ChannelError::Storage);
    }
    let space: Space = serde_json::from_str(&data).map_err(|_| ChannelError::Storage)?;
    let member = space
        .members
        .first()
        .ok_or(ChannelError::Storage)?
        .id
        .clone();
    validate_snapshot(&space.clone().full_snapshot(member)).map_err(|_| ChannelError::Storage)?;
    Ok(Some(
        if let Some(channel) = space.channels.iter().find(|c| c.id == channel_id) {
            space
                .members
                .into_iter()
                .filter(|m| visible_to(channel, &m.id))
                .collect()
        } else {
            vec![]
        },
    ))
}

/// Authenticate a scoped credential in the caller's resource transaction.
pub async fn resource_identity(
    connection: &mut SqliteConnection,
    digest: &str,
    kind: ChannelResourceKind,
) -> Result<Option<(String, ChannelMember)>, ChannelError> {
    let binding: Option<(String, String)> = sqlx::query(
        "SELECT resource_id,member_id FROM collaboration_resource_grants WHERE credential=?1",
    )
    .bind(&digest)
    .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
    .fetch_optional(&mut *connection)
    .await?;
    let Some((resource, member_id)) = binding else {
        return Ok(None);
    };
    if !resource.starts_with(kind.prefix()) {
        return Err(ChannelError::Denied);
    }
    let member = resource_members(connection, &resource)
        .await?
        .unwrap_or_default()
        .into_iter()
        .find(|m| m.id == member_id)
        .ok_or(ChannelError::Denied)?;
    Ok(Some((resource, member)))
}
