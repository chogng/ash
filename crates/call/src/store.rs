use crate::CallDocumentChange;
use crate::CallError;
use crate::CallMember;
use crate::CallRole;
use crate::CallSnapshot;
use crate::JoinGrant;
use crate::MediaState;
use crate::MemberCredential;
use serde_json::json;
use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::path::Path;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "calls",
    &[ash_sqlite::Migration::sql(
        1,
        include_str!("../migrations/0001_calls.sql"),
    )],
);

pub struct CallStore {
    connection: ash_sqlite::Database,
}

impl CallStore {
    pub async fn open(path: &Path) -> Result<Self, CallError> {
        let db = ash_sqlite::Database::open(path, ash_sqlite::SqliteDurability::Durable)
            .await
            .map_err(storage)?;
        let mut connection = db.lock().await;
        ash_collab::channels::configure_resources(&mut connection)
            .await
            .map_err(storage)?;
        MIGRATOR.run_async(&mut connection).await.map_err(storage)?;
        drop(connection);
        Ok(Self { connection: db })
    }

    /// Joins the channel's existing call, or starts it for an editor/owner. Stable
    /// channel identity plus an immediate transaction makes simultaneous starts converge.
    pub async fn open_channel(
        &self,
        credential: &MemberCredential,
    ) -> Result<CallSnapshot, CallError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let (id, member) = ash_collab::channels::resource_identity(
            &mut tx,
            &credential.digest(),
            ash_collab::channels::ChannelResourceKind::Call,
        )
        .await
        .map_err(channel_error)?
        .ok_or(CallError::Denied)?;
        let existing: bool = sqlx::query("SELECT EXISTS(SELECT 1 FROM media_calls WHERE id=?1)")
            .bind(&id)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_one(&mut *tx)
            .await
            .map_err(storage)?;
        let mut call = if existing {
            {
                let snapshot = read(&mut tx, &id).await?;
                sync_channel(&mut tx, snapshot).await?
            }
        } else {
            CallSnapshot {
                channel_id: id.strip_prefix("channel-call-").map(str::to_owned),
                id,
                revision: 0,
                media_epoch: 0,
                media_room: crate::identifier(),
                media_state: MediaState::Closed,
                members: vec![],
                documents: vec![],
            }
        };
        if call.media_state == MediaState::Closed {
            if member.role == ash_collab::channels::ChannelRole::Viewer {
                return Err(CallError::Denied);
            }
            call.members = channel_members(&mut tx, &call.id)
                .await?
                .ok_or(CallError::Denied)?;
            call.media_room = crate::identifier();
            call.media_epoch = call.media_epoch.checked_add(1).ok_or(CallError::Conflict)?;
            call.revision = call.revision.checked_add(1).ok_or(CallError::Conflict)?;
            call.media_state = MediaState::Preparing;
            call.documents.clear();
            save(&mut tx, &call).await?;
        }
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }

    /// The media ACL is a derived record of issued permissions, never a channel
    /// membership authority. Recovery compares it to current channel membership.
    pub async fn refresh_channels(&self) -> Result<(), CallError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let ids = {
            sqlx::query("SELECT id FROM media_calls WHERE id LIKE 'channel-call-%'")
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
                .fetch_all(&mut *tx)
                .await
                .map_err(storage)?
        };
        for id in ids {
            {
                let snapshot = read(&mut tx, &id).await?;
                sync_channel(&mut tx, snapshot).await?
            };
        }
        tx.commit().await.map_err(storage)
    }

    /// The product host authenticates permission to create calls before invoking this operation.
    pub async fn create(
        &self,
        credential: &MemberCredential,
        operation: &str,
    ) -> Result<CallSnapshot, CallError> {
        crate::validate_id(operation)?;
        let actor = credential.digest();
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        if let Some(call) = replay(&mut tx, &actor, operation, "create").await? {
            return Ok(call);
        }
        let used: bool =
            sqlx::query("SELECT EXISTS(SELECT 1 FROM media_members WHERE credential=?1)")
                .bind(&actor)
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
                .fetch_one(&mut *tx)
                .await
                .map_err(storage)?;
        if used {
            return Err(CallError::Conflict);
        }
        let member = CallMember {
            id: crate::identifier(),
            role: CallRole::Owner,
            name: None,
        };
        let call = CallSnapshot {
            channel_id: None,
            id: crate::identifier(),
            revision: 1,
            media_epoch: 1,
            media_room: crate::identifier(),
            media_state: MediaState::Preparing,
            members: vec![member.clone()],
            documents: Vec::new(),
        };
        save(&mut tx, &call).await?;
        sqlx::query("INSERT INTO media_members VALUES(?1,?2,?3)")
            .bind(&actor)
            .bind(&call.id)
            .bind(&member.id)
            .execute(&mut *tx)
            .await
            .map_err(storage)?;
        record(&mut tx, &actor, operation, "create", &call.id).await?;
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }

    pub async fn read(&self, credential: &MemberCredential) -> Result<CallSnapshot, CallError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let (id, _) = identity(&mut tx, &credential.digest()).await?;
        let call = {
            let snapshot = read(&mut tx, &id).await?;
            sync_channel(&mut tx, snapshot).await?
        };
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }

    pub async fn invite(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        invited: &MemberCredential,
        role: CallRole,
    ) -> Result<CallSnapshot, CallError> {
        if role == CallRole::Owner {
            return Err(CallError::Invalid);
        }
        let invited_hash = invited.digest();
        let request = json!(["invite", revision, invited_hash, role]).to_string();
        self.modify(
            credential,
            operation,
            revision,
            &request,
            async |tx, call, _| {
                if call.media_state != MediaState::Ready {
                    return Err(CallError::NotReady);
                }
                if call.members.len() >= 64 {
                    return Err(CallError::Conflict);
                }
                let used: bool =
                    sqlx::query("SELECT EXISTS(SELECT 1 FROM media_members WHERE credential=?1)")
                        .bind(&invited_hash)
                        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
                        .fetch_one(&mut *tx)
                        .await
                        .map_err(storage)?;
                if used {
                    return Err(CallError::Conflict);
                }
                let member = CallMember {
                    id: crate::identifier(),
                    role,
                    name: None,
                };
                sqlx::query("INSERT INTO media_members VALUES(?1,?2,?3)")
                    .bind(&invited_hash)
                    .bind(&call.id)
                    .bind(&member.id)
                    .execute(&mut *tx)
                    .await
                    .map_err(storage)?;
                call.members.push(member);
                Ok(())
            },
        )
        .await
    }

    /// Changes only the room's shared-resource list; document access remains independent.
    pub async fn update_document(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        change: &CallDocumentChange,
    ) -> Result<CallSnapshot, CallError> {
        let (server_url, room_id) = match change {
            CallDocumentChange::Share { document } => {
                for (value, maximum) in [
                    (document.title.as_str(), 256),
                    (document.schema_id.as_str(), 128),
                    (document.content_type.as_str(), 256),
                ] {
                    if value.trim().is_empty()
                        || value.len() > maximum
                        || value.chars().any(char::is_control)
                    {
                        return Err(CallError::Invalid);
                    }
                }
                (&document.server_url, &document.room_id)
            }
            CallDocumentChange::Unshare {
                server_url,
                room_id,
            } => (server_url, room_id),
        };
        crate::validate_id(room_id)?;
        validate_document_server(server_url)?;
        let request = json!(["document", revision, change]).to_string();
        self.modify(
            credential,
            operation,
            revision,
            &request,
            async |_, call, _| {
                if call.media_state != MediaState::Ready {
                    return Err(CallError::NotReady);
                }
                let index = call.documents.iter().position(|document| {
                    document.server_url == *server_url && document.room_id == *room_id
                });
                match change {
                    CallDocumentChange::Share { document } => {
                        if let Some(index) = index {
                            call.documents[index] = document.clone();
                        } else {
                            if call.documents.len() >= 32 {
                                return Err(CallError::Conflict);
                            }
                            call.documents.push(document.clone());
                        }
                    }
                    CallDocumentChange::Unshare { .. } => {
                        if let Some(index) = index {
                            call.documents.remove(index);
                        }
                    }
                }
                Ok(())
            },
        )
        .await
    }

    pub async fn remove_member(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        member: &str,
    ) -> Result<CallSnapshot, CallError> {
        let request = json!(["remove", revision, member]).to_string();
        self.modify(
            credential,
            operation,
            revision,
            &request,
            async |tx, call, owner| {
                if call.media_state != MediaState::Ready {
                    return Err(CallError::NotReady);
                }
                if member == owner || !call.members.iter().any(|entry| entry.id == member) {
                    return Err(CallError::Invalid);
                }
                call.members.retain(|entry| entry.id != member);
                sqlx::query("DELETE FROM media_members WHERE call_id=?1 AND member_id=?2")
                    .bind(&call.id)
                    .bind(&member)
                    .execute(&mut *tx)
                    .await
                    .map_err(storage)?;
                call.media_state = MediaState::Rotating {
                    previous_room: call.media_room.clone(),
                };
                call.media_room = crate::identifier();
                call.media_epoch = call.media_epoch.checked_add(1).ok_or(CallError::Conflict)?;
                Ok(())
            },
        )
        .await
    }

    pub async fn end(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
    ) -> Result<CallSnapshot, CallError> {
        self.modify(
            credential,
            operation,
            revision,
            &json!(["end", revision]).to_string(),
            async |_, call, _| {
                if call.media_state != MediaState::Ready {
                    return Err(CallError::NotReady);
                }
                call.media_state = MediaState::Closing;
                Ok(())
            },
        )
        .await
    }

    /// Every permission change replaces the media room; previously issued JWTs cannot join it.
    pub async fn set_role(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        member: &str,
        role: CallRole,
    ) -> Result<CallSnapshot, CallError> {
        if matches!(role, CallRole::Owner | CallRole::Agent) {
            return Err(CallError::Invalid);
        }
        self.modify(
            credential,
            operation,
            revision,
            &json!(["role", revision, member, role]).to_string(),
            async |_, call, owner| {
                if call.media_state != MediaState::Ready {
                    return Err(CallError::NotReady);
                }
                if member == owner {
                    return Err(CallError::Invalid);
                }
                let entry = call
                    .members
                    .iter_mut()
                    .find(|entry| entry.id == member)
                    .ok_or(CallError::Invalid)?;
                if entry.role == CallRole::Agent {
                    return Err(CallError::Invalid);
                }
                entry.role = role;
                call.media_state = MediaState::Rotating {
                    previous_room: call.media_room.clone(),
                };
                call.media_room = crate::identifier();
                call.media_epoch = call.media_epoch.checked_add(1).ok_or(CallError::Conflict)?;
                Ok(())
            },
        )
        .await
    }

    /// Called by the media service only after the durable room operation has completed.
    pub async fn media_completed(
        &self,
        id: &str,
        revision: u64,
    ) -> Result<CallSnapshot, CallError> {
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let mut call = read(&mut tx, id).await?;
        if call.revision != revision {
            return Err(CallError::Conflict);
        }
        call.media_state = match call.media_state {
            MediaState::Preparing | MediaState::Rotating { .. } => MediaState::Ready,
            MediaState::Closing => MediaState::Closed,
            _ => return Err(CallError::Conflict),
        };
        call.revision = call.revision.checked_add(1).ok_or(CallError::Conflict)?;
        save(&mut tx, &call).await?;
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }

    /// Pending room operations survive process failure and are reconciled before issuing tickets.
    pub async fn pending_media(&self) -> Result<Vec<CallSnapshot>, CallError> {
        let mut connection = self.connection.lock().await;
        let rows = sqlx::query("SELECT snapshot FROM media_calls")
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            .fetch_all(&mut *connection)
            .await
            .map_err(storage)?;
        let mut pending = Vec::new();
        for row in rows {
            let call: CallSnapshot = serde_json::from_str(&row).map_err(storage)?;
            if !matches!(call.media_state, MediaState::Ready | MediaState::Closed) {
                pending.push(call);
            }
        }
        Ok(pending)
    }

    pub async fn join(
        &self,
        credential: &MemberCredential,
        device_id: &str,
    ) -> Result<JoinGrant, CallError> {
        crate::validate_id(device_id)?;
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let (id, member_id) = identity(&mut tx, &credential.digest()).await?;
        let call = {
            let snapshot = read(&mut tx, &id).await?;
            sync_channel(&mut tx, snapshot).await?
        };
        if call.media_state != MediaState::Ready {
            return Err(CallError::NotReady);
        }
        let member = call
            .members
            .iter()
            .find(|member| member.id == member_id)
            .ok_or(CallError::Denied)?
            .clone();
        let participant_id =
            crate::digest(format!("{}:{}:{}", call.media_epoch, member_id, device_id).as_bytes());
        if member.role.can_publish_audio() {
            sqlx::query("INSERT OR IGNORE INTO media_devices VALUES(?1,?2,?3)")
                .bind(&id)
                .bind(&member_id)
                .bind(&device_id)
                .execute(&mut *tx)
                .await
                .map_err(storage)?;
        }
        let selected: Option<String> =
            sqlx::query("SELECT device_id FROM media_devices WHERE call_id=?1 AND member_id=?2")
                .bind(&id)
                .bind(&member_id)
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
                .fetch_optional(&mut *tx)
                .await
                .map_err(storage)?;
        let microphone = member.role.can_publish_audio() && selected.as_deref() == Some(device_id);
        tx.commit().await.map_err(storage)?;
        Ok(JoinGrant {
            call,
            member,
            participant_id,
            microphone,
        })
    }

    /// Selects this member's sending device and retires every previously issued publishing ticket.
    pub async fn select_device(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        device_id: &str,
    ) -> Result<CallSnapshot, CallError> {
        crate::validate_id(operation)?;
        crate::validate_id(device_id)?;
        let actor = credential.digest();
        let request = json!(["device", revision, device_id]).to_string();
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let (id, member) = identity(&mut tx, &actor).await?;
        let mut call = {
            let snapshot = read(&mut tx, &id).await?;
            sync_channel(&mut tx, snapshot).await?
        };
        // A pending media rotation retains its previous ACL until cleanup completes.
        // Control operations must still use the member's current channel role.
        let members = channel_members(&mut tx, &id)
            .await?
            .unwrap_or_else(|| call.members.clone());
        if !members
            .iter()
            .any(|entry| entry.id == member && entry.role.can_publish_audio())
        {
            return Err(CallError::Denied);
        }
        if let Some(call) = replay(&mut tx, &actor, operation, &request).await? {
            return Ok(call);
        }
        if call.revision != revision {
            return Err(CallError::Conflict);
        }
        if call.media_state != MediaState::Ready {
            return Err(CallError::NotReady);
        }
        sqlx::query(
            "INSERT INTO media_devices VALUES(?1,?2,?3) ON CONFLICT(call_id,member_id) DO UPDATE SET device_id=excluded.device_id",
        ).bind(&id).bind(&member).bind(&device_id).execute(&mut *tx).await.map_err(storage)?;
        call.media_state = MediaState::Rotating {
            previous_room: call.media_room.clone(),
        };
        call.media_room = crate::identifier();
        call.media_epoch = call.media_epoch.checked_add(1).ok_or(CallError::Conflict)?;
        call.revision = call.revision.checked_add(1).ok_or(CallError::Conflict)?;
        save(&mut tx, &call).await?;
        record(&mut tx, &actor, operation, &request, &id).await?;
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }

    async fn modify(
        &self,
        credential: &MemberCredential,
        operation: &str,
        revision: u64,
        request: &str,
        apply: impl AsyncFnOnce(&mut SqliteConnection, &mut CallSnapshot, &str) -> Result<(), CallError>,
    ) -> Result<CallSnapshot, CallError> {
        crate::validate_id(operation)?;
        let actor = credential.digest();
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        let (id, member) = identity(&mut tx, &actor).await?;
        let mut call = {
            let snapshot = read(&mut tx, &id).await?;
            sync_channel(&mut tx, snapshot).await?
        };
        let members = channel_members(&mut tx, &id)
            .await?
            .unwrap_or_else(|| call.members.clone());
        if !members
            .iter()
            .any(|entry| entry.id == member && entry.role == CallRole::Owner)
        {
            return Err(CallError::Denied);
        }
        if id.starts_with("channel-call-")
            && (request.starts_with("[\"invite\"")
                || request.starts_with("[\"role\"")
                || request.starts_with("[\"remove\""))
        {
            return Err(CallError::Denied);
        }
        if let Some(call) = replay(&mut tx, &actor, operation, request).await? {
            return Ok(call);
        }
        if call.revision != revision {
            return Err(CallError::Conflict);
        }
        apply(&mut tx, &mut call, &member).await?;
        call.revision = call.revision.checked_add(1).ok_or(CallError::Conflict)?;
        save(&mut tx, &call).await?;
        record(&mut tx, &actor, operation, request, &id).await?;
        tx.commit().await.map_err(storage)?;
        Ok(call)
    }
}

fn validate_document_server(value: &str) -> Result<(), CallError> {
    if value.len() > 2048 {
        return Err(CallError::Invalid);
    }
    let parsed = url::Url::parse(value).map_err(|_| CallError::Invalid)?;
    let loopback = match parsed.host() {
        Some(url::Host::Domain("localhost")) => true,
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        _ => false,
    };
    if parsed.host().is_none()
        || !matches!(parsed.scheme(), "http" | "https")
        || (parsed.scheme() == "http" && !loopback)
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
        || parsed.origin().ascii_serialization() != value
    {
        return Err(CallError::Invalid);
    }
    Ok(())
}

async fn identity(
    connection: &mut SqliteConnection,
    actor: &str,
) -> Result<(String, String), CallError> {
    if let Some((id, member)) = ash_collab::channels::resource_identity(
        connection,
        actor,
        ash_collab::channels::ChannelResourceKind::Call,
    )
    .await
    .map_err(channel_error)?
    {
        return Ok((id, member.id));
    }
    sqlx::query("SELECT call_id,member_id FROM media_members WHERE credential=?1")
        .bind(&actor)
        .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage)?
        .ok_or(CallError::Denied)
}
async fn read(connection: &mut SqliteConnection, id: &str) -> Result<CallSnapshot, CallError> {
    let json: String = sqlx::query("SELECT snapshot FROM media_calls WHERE id=?1")
        .bind(&id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage)?
        .ok_or(CallError::Denied)?;
    serde_json::from_str(&json).map_err(storage)
}
async fn save(connection: &mut SqliteConnection, call: &CallSnapshot) -> Result<(), CallError> {
    sqlx::query(
        "INSERT INTO media_calls VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot",
    ).bind(&call.id).bind(serde_json::to_string(call).map_err(storage)?).execute(&mut *connection).await.map_err(storage)?;
    Ok(())
}
async fn record(
    tx: &mut SqliteConnection,
    actor: &str,
    operation: &str,
    request: &str,
    id: &str,
) -> Result<(), CallError> {
    sqlx::query("INSERT INTO media_operations VALUES(?1,?2,?3,?4)")
        .bind(&actor)
        .bind(&operation)
        .bind(&request)
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
    Ok(())
}
async fn replay(
    tx: &mut SqliteConnection,
    actor: &str,
    operation: &str,
    request: &str,
) -> Result<Option<CallSnapshot>, CallError> {
    let previous: Option<(String, String)> =
        sqlx::query("SELECT request,call_id FROM media_operations WHERE actor=?1 AND operation=?2")
            .bind(&actor)
            .bind(&operation)
            .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
            .fetch_optional(&mut *tx)
            .await
            .map_err(storage)?;
    match previous {
        Some((stored, id)) if stored == request => Ok(Some(read(tx, &id).await?)),
        Some(_) => Err(CallError::Conflict),
        None => Ok(None),
    }
}
fn storage(_: impl std::fmt::Display) -> CallError {
    CallError::Storage
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;

fn channel_error(error: ash_collab::channels::ChannelError) -> CallError {
    match error {
        ash_collab::channels::ChannelError::Denied => CallError::Denied,
        ash_collab::channels::ChannelError::Invalid => CallError::Invalid,
        ash_collab::channels::ChannelError::Conflict => CallError::Conflict,
        ash_collab::channels::ChannelError::Storage => CallError::Storage,
        ash_collab::channels::ChannelError::Transport => CallError::Transport,
    }
}
async fn channel_members(
    connection: &mut SqliteConnection,
    id: &str,
) -> Result<Option<Vec<CallMember>>, CallError> {
    Ok(ash_collab::channels::resource_members(connection, id)
        .await
        .map_err(channel_error)?
        .map(|members| {
            members
                .into_iter()
                .map(|m| CallMember {
                    id: m.id,
                    role: match m.role {
                        ash_collab::channels::ChannelRole::Owner => CallRole::Owner,
                        ash_collab::channels::ChannelRole::Editor => CallRole::Speaker,
                        ash_collab::channels::ChannelRole::Viewer => CallRole::Listener,
                    },
                    name: Some(m.name),
                })
                .collect()
        }))
}
async fn sync_channel(
    connection: &mut SqliteConnection,
    mut call: CallSnapshot,
) -> Result<CallSnapshot, CallError> {
    if !call.id.starts_with("channel-call-") {
        return Ok(call);
    }
    let members = channel_members(connection, &call.id)
        .await?
        .unwrap_or_default();
    if call.members == members
        || matches!(call.media_state, MediaState::Closing | MediaState::Closed)
    {
        return Ok(call);
    }
    // Finish an existing rotation first, then compare again before issuing a ticket.
    // Keeping its previous_room preserves the durable cleanup obligation after a crash.
    if !matches!(call.media_state, MediaState::Ready) {
        return Ok(call);
    }
    let reduced = call
        .members
        .iter()
        .any(|old| !members.iter().any(|m| m.id == old.id && m.role == old.role));
    call.members = members;
    if call.members.is_empty() {
        call.media_state = MediaState::Closing;
    } else if reduced {
        call.media_state = MediaState::Rotating {
            previous_room: call.media_room.clone(),
        };
        call.media_room = crate::identifier();
        call.media_epoch = call.media_epoch.checked_add(1).ok_or(CallError::Conflict)?;
    }
    call.revision = call.revision.checked_add(1).ok_or(CallError::Conflict)?;
    save(connection, &call).await?;
    Ok(call)
}
