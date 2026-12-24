use crate::RoomAuditEvent;
use crate::RoomInvite;
use crate::RoomMember;
use crate::RoomOpenParams;
use crate::RoomOpenResult;
use crate::RoomPresence;
use crate::RoomPresenceReplay;
use crate::RoomPrincipal;
use crate::RoomRole;
use crate::RoomSubmitParams;
use crate::RoomSubmitResult;
use crate::RoomUpdate;
use crate::room::MAX_JAVASCRIPT_SAFE_INTEGER;
use crate::room::MAX_ROOM_HISTORY;
use crate::room::RoomReplay;
use crate::room::random_access_token;
use crate::room::random_principal_id;
use crate::room::random_room_id;
use crate::room::replay;
use crate::room::replay_submit_result;
use crate::room::snapshot;
use crate::room::validate_identifier;
use crate::room::validate_javascript_safe_integer;
use crate::room::validate_presence_selection;
use sha2::Digest;
use sha2::Sha256;
use sqlx::Connection;
use sqlx::Row;
use sqlx::SqliteConnection;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// SQLite-backed collaboration authority that survives remote-host restarts.
pub struct SqliteRoomStore {
    connection: ash_sqlite::Database,
}

struct PersistedRoom {
    epoch: String,
    checkpoint: u64,
    schema_id: String,
    document: String,
    version: u64,
    presence_generation: u64,
}

impl SqliteRoomStore {
    /// Opens or creates the collaboration authority at an explicit SQLite path.
    pub async fn open_at(path: impl AsRef<Path>) -> Result<Self, String> {
        let db = ash_sqlite::Database::open(path.as_ref(), ash_sqlite::SqliteDurability::Durable)
            .await?;
        let mut connection = db.lock().await;
        ROOM_MIGRATOR.run_async(&mut connection).await?;
        crate::channels::configure_resources(&mut connection)
            .await
            .map_err(|e| e.to_string())?;
        drop(connection);
        Ok(Self { connection: db })
    }

    pub async fn open(&self, params: RoomOpenParams) -> Result<RoomOpenResult, String> {
        self.open_inner(None, params).await
    }

    /// Opens or creates a room while requiring the principal to be a room member.
    pub async fn open_as(
        &self,
        principal: &RoomPrincipal,
        params: RoomOpenParams,
    ) -> Result<RoomOpenResult, String> {
        validate_principal(principal)?;
        self.open_inner(Some(principal), params).await
    }

    /// Claims an older unowned room for the authenticated deployment bootstrap principal.
    ///
    /// This migration bridge is intentionally narrow: it only inserts an owner
    /// when the room has no member records at all, so it cannot elevate access
    /// to a room that already has persistent membership.
    pub async fn initialize_owner_if_unowned(
        &self,
        room_id: &str,
        principal: &RoomPrincipal,
    ) -> Result<(), String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(principal)?;
        let mut connection = self.connection.lock().await;
        if load_room(&mut connection, room_id).await?.is_none() {
            return Err("The collaboration room does not exist".into());
        }
        let member_count = count_room_members(&mut connection, room_id).await?;
        if member_count > 0 {
            return Ok(());
        }
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        if load_room(&mut transaction, room_id).await?.is_none() {
            return Err("The collaboration room does not exist".into());
        }
        if count_room_members(&mut transaction, room_id).await? == 0 {
            insert_room_member(&mut transaction, room_id, principal, RoomRole::Owner, None).await?;
            record_audit(
                &mut transaction,
                room_id,
                &principal.id,
                "room.owner_initialized",
                &principal.id,
            )
            .await?;
        }
        transaction.commit().await.map_err(sqlite_error)
    }

    async fn open_inner(
        &self,
        principal: Option<&RoomPrincipal>,
        mut params: RoomOpenParams,
    ) -> Result<RoomOpenResult, String> {
        validate_identifier(&params.client_id, "clientId")?;
        crate::markdown::validate_schema(&params.schema_id)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        let room_id = match params.room_id {
            Some(room_id) => {
                validate_identifier(&room_id, "roomId")?;
                room_id
            }
            None => create_room_id(&mut transaction).await?,
        };
        let channel_notes = room_id.starts_with("channel-notes-");
        if channel_notes {
            let principal = principal.ok_or("Channel notes require a channel member")?;
            require_room_role(&mut transaction, &room_id, &principal.id).await?;
            params.document = crate::markdown::EMPTY.into();
        }
        if let Some(room) = load_room(&mut transaction, &room_id).await? {
            if room.schema_id != params.schema_id {
                return Err("The collaboration room uses a different document schema".into());
            }
            if let Some(principal) = principal {
                require_room_role(&mut transaction, &room_id, &principal.id).await?;
            }
            if params.lease == Some(true) {
                renew_lease(&mut transaction, &room_id, &params.client_id).await?;
            }
            let result = RoomOpenResult {
                client_id: params.client_id.clone(),
                schema_id: room.schema_id.clone(),
                snapshot: persisted_snapshot(&room_id, &room),
            };
            transaction.commit().await.map_err(sqlite_error)?;
            return Ok(result);
        }
        crate::markdown::validate_document(&params.document)?;
        sqlx::query(
            "INSERT INTO document_collaboration_rooms (room_id, schema_id, document, version, epoch) VALUES (?1, ?2, ?3, 0, lower(hex(randomblob(16))))",
        ).bind(&room_id).bind(&params.schema_id).bind(&params.document).execute(&mut *transaction).await
            .map_err(sqlite_error)?;
        if let Some(principal) = principal.filter(|_| !channel_notes) {
            insert_room_member(&mut transaction, &room_id, principal, RoomRole::Owner, None)
                .await?;
            record_audit(
                &mut transaction,
                &room_id,
                &principal.id,
                "room.created",
                &principal.id,
            )
            .await?;
        }
        if params.lease == Some(true) {
            renew_lease(&mut transaction, &room_id, &params.client_id).await?;
        }
        let mut initial = snapshot(&room_id, 0, params.document);
        initial.epoch = Some(room_epoch(&mut transaction, &room_id).await?);
        let result = RoomOpenResult {
            client_id: params.client_id.clone(),
            schema_id: params.schema_id,
            snapshot: initial,
        };
        transaction.commit().await.map_err(sqlite_error)?;
        Ok(result)
    }

    pub async fn submit(&self, params: RoomSubmitParams) -> Result<RoomSubmitResult, String> {
        self.submit_inner(None, params).await
    }

    /// Submits one update only when the principal has owner or editor authority.
    pub async fn submit_as(
        &self,
        principal: &RoomPrincipal,
        params: RoomSubmitParams,
    ) -> Result<RoomSubmitResult, String> {
        validate_principal(principal)?;
        self.submit_inner(Some(principal), params).await
    }

    /// Resolves the current room role for an authenticated principal.
    pub async fn room_role_as(
        &self,
        principal: &RoomPrincipal,
        room_id: &str,
    ) -> Result<RoomRole, String> {
        validate_principal(principal)?;
        validate_identifier(room_id, "roomId")?;
        let mut connection = self.connection.lock().await;
        require_room_role(&mut connection, room_id, &principal.id).await
    }

    async fn submit_inner(
        &self,
        principal: Option<&RoomPrincipal>,
        params: RoomSubmitParams,
    ) -> Result<RoomSubmitResult, String> {
        validate_identifier(&params.room_id, "roomId")?;
        validate_identifier(&params.client_id, "clientId")?;
        validate_javascript_safe_integer(params.sequence, "sequence", 1)?;
        validate_javascript_safe_integer(params.base_version, "baseVersion", 0)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        let Some(room) = load_room(&mut transaction, &params.room_id).await? else {
            return Err("The collaboration room does not exist".into());
        };
        if let Some(principal) = principal {
            let role = require_room_role(&mut transaction, &params.room_id, &principal.id).await?;
            if !role.can_submit() {
                return Err("The collaboration room member is read-only".into());
            }
        }
        if params
            .epoch
            .as_deref()
            .is_some_and(|epoch| epoch != room.epoch)
        {
            return Ok(RoomSubmitResult::Resync {
                snapshot: persisted_snapshot(&params.room_id, &room),
            });
        }
        let lease = sqlx::query(
            "SELECT expires, last_sequence FROM collaboration_clients WHERE room_id=?1 AND client_id=?2",
        ).bind(&params.room_id).bind(&params.client_id).try_map(|row:sqlx::sqlite::SqliteRow| Ok((from_sql_integer(row.try_get(0)?)?,from_sql_integer(row.try_get(1)?)?))).fetch_optional(&mut *transaction).await.map_err(sqlite_error)?;
        let now = crate::room::now_millis()?;
        if lease.is_some_and(|(expires, _)| expires <= now) {
            return Err("collab.leaseExpired".into());
        }
        if let Some(update) = load_client_update(&mut transaction, &params).await? {
            transaction.commit().await.map_err(sqlite_error)?;
            return Ok(RoomSubmitResult::Accepted { update });
        }
        if lease.is_some_and(|(_, sequence)| params.sequence <= sequence) {
            return Err("collab.leaseExpired".into());
        }
        if params.base_version > room.version {
            return Err("baseVersion cannot be newer than the collaboration room".into());
        }
        if params.base_version != room.version {
            let replay =
                replay_room(&mut transaction, &params.room_id, room, params.base_version).await?;
            transaction.commit().await.map_err(sqlite_error)?;
            return Ok(replay_submit_result(replay));
        }
        let canonical_document =
            crate::markdown::submit(&room.document, &params.transaction, &params.document)?;
        let version = room
            .version
            .checked_add(1)
            .filter(|version| *version <= MAX_JAVASCRIPT_SAFE_INTEGER)
            .ok_or_else(|| {
                "The collaboration room version exceeded JavaScript's safe integer range"
                    .to_string()
            })?;
        let update = RoomUpdate {
            epoch: Some(room.epoch.clone()),
            room_id: params.room_id.clone(),
            client_id: params.client_id.clone(),
            sequence: params.sequence,
            base_version: params.base_version,
            version,
            transaction: params.transaction.clone(),
        };
        let checkpoint = version % 64 == 0;
        sqlx::query(
            "UPDATE document_collaboration_rooms SET document=CASE WHEN ?4 THEN ?2 ELSE document END, checkpoint_version=CASE WHEN ?4 THEN ?3 ELSE checkpoint_version END, version=?3 WHERE room_id=?1",
        ).bind(&update.room_id).bind(&canonical_document).bind(to_sql_integer(version)?).bind(&checkpoint).execute(&mut *transaction).await.map_err(sqlite_error)?;
        if let Some(principal) = principal {
            record_audit(
                &mut transaction,
                &update.room_id,
                &principal.id,
                "document.submitted",
                &update.client_id,
            )
            .await?;
        }
        sqlx::query(
            "INSERT INTO document_collaboration_updates (room_id, version, client_id, sequence, base_version, transaction_json) VALUES (?1,?2,?3,?4,?5,?6)",
        ).bind(&update.room_id).bind(to_sql_integer(version)?).bind(&update.client_id).bind(to_sql_integer(update.sequence)?).bind(to_sql_integer(update.base_version)?).bind(&update.transaction).execute(&mut *transaction).await.map_err(sqlite_error)?;
        sqlx::query("INSERT INTO collaboration_receipts VALUES (?1,?2,?3,?4,?5)")
            .bind(&update.room_id)
            .bind(&update.client_id)
            .bind(to_sql_integer(update.sequence)?)
            .bind(to_sql_integer(version)?)
            .bind(crate::room::request_digest(&params))
            .execute(&mut *transaction)
            .await
            .map_err(sqlite_error)?;
        if lease.is_some() {
            sqlx::query(
                "UPDATE collaboration_clients SET last_sequence=?3, expires=?4 WHERE room_id=?1 AND client_id=?2",
            ).bind(&update.room_id).bind(&update.client_id).bind(to_sql_integer(update.sequence)?).bind(unix_millis()? + crate::room::LEASE_MILLIS as i64).execute(&mut *transaction).await.map_err(sqlite_error)?;
            sqlx::query(
                "DELETE FROM collaboration_receipts WHERE room_id=?1 AND client_id=?2 AND sequence <= ?3",
            ).bind(&update.room_id).bind(&update.client_id).bind(to_sql_integer(update.sequence.saturating_sub(crate::room::RECEIPTS_PER_CLIENT))?).execute(&mut *transaction).await.map_err(sqlite_error)?;
        }
        sqlx::query(
            "DELETE FROM document_collaboration_updates WHERE room_id=?1 AND version <= ?2",
        )
        .bind(&update.room_id)
        .bind(to_sql_integer(
            version.saturating_sub(MAX_ROOM_HISTORY as u64),
        )?)
        .execute(&mut *transaction)
        .await
        .map_err(sqlite_error)?;
        transaction.commit().await.map_err(sqlite_error)?;
        Ok(RoomSubmitResult::Accepted { update })
    }

    pub async fn status_as(
        &self,
        principal: Option<&RoomPrincipal>,
        params: crate::RoomStatusParams,
    ) -> Result<crate::RoomStatus, String> {
        validate_identifier(&params.room_id, "roomId")?;
        validate_identifier(&params.client_id, "clientId")?;
        let mut connection = self.connection.lock().await;
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        let can_edit = if let Some(principal) = principal {
            require_room_role(&mut tx, &params.room_id, &principal.id)
                .await?
                .can_submit()
        } else {
            true
        };
        let (epoch, version) =
            sqlx::query("SELECT epoch, version FROM document_collaboration_rooms WHERE room_id=?1")
                .bind(&params.room_id)
                .try_map(|row: sqlx::sqlite::SqliteRow| {
                    Ok((
                        row.try_get::<String, _>(0)?,
                        from_sql_integer(row.try_get(1)?)?,
                    ))
                })
                .fetch_optional(&mut *tx)
                .await
                .map_err(sqlite_error)?
                .ok_or("The collaboration room does not exist")?;
        let leased: bool = sqlx::query(
            "SELECT EXISTS(SELECT 1 FROM collaboration_clients WHERE room_id=?1 AND client_id=?2)",
        )
        .bind(&params.room_id)
        .bind(&params.client_id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_one(&mut *tx)
        .await
        .map_err(sqlite_error)?;
        if leased {
            renew_lease(&mut tx, &params.room_id, &params.client_id).await?;
        }
        tx.commit().await.map_err(sqlite_error)?;
        Ok(crate::RoomStatus {
            room_id: params.room_id,
            epoch,
            version,
            can_edit,
        })
    }

    pub async fn replay(&self, room_id: &str, after_version: u64) -> Result<RoomReplay, String> {
        self.replay_inner(None, room_id, after_version).await
    }

    /// Reads room replay state only when the principal is a current member.
    pub async fn replay_as(
        &self,
        principal: &RoomPrincipal,
        room_id: &str,
        after_version: u64,
    ) -> Result<RoomReplay, String> {
        validate_principal(principal)?;
        self.replay_inner(Some(principal), room_id, after_version)
            .await
    }

    async fn replay_inner(
        &self,
        principal: Option<&RoomPrincipal>,
        room_id: &str,
        after_version: u64,
    ) -> Result<RoomReplay, String> {
        validate_identifier(room_id, "roomId")?;
        validate_javascript_safe_integer(after_version, "afterVersion", 0)?;
        let mut connection = self.connection.lock().await;
        let Some(room) = load_room(&mut connection, room_id).await? else {
            return Err("The collaboration room does not exist".into());
        };
        if let Some(principal) = principal {
            require_room_role(&mut connection, room_id, &principal.id).await?;
        }
        if after_version > room.version {
            return Err("afterVersion cannot be newer than the collaboration room".into());
        }
        replay_room(&mut connection, room_id, room, after_version).await
    }

    /// Creates a per-member room access token. Only owners may invite members.
    pub async fn create_invite(
        &self,
        room_id: &str,
        owner: &RoomPrincipal,
        display_name: &str,
        role: RoomRole,
    ) -> Result<RoomInvite, String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(owner)?;
        validate_display_name(display_name)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        let owner_role = require_room_role(&mut transaction, room_id, &owner.id).await?;
        if owner_role != RoomRole::Owner {
            return Err("Only collaboration room owners may invite members".into());
        }
        let principal_id = create_principal_id(&mut transaction, room_id).await?;
        let access_token = random_access_token()?;
        let principal = RoomPrincipal {
            id: principal_id.clone(),
            display_name: display_name.into(),
        };
        insert_room_member(
            &mut transaction,
            room_id,
            &principal,
            role,
            Some(&access_token),
        )
        .await?;
        record_audit(
            &mut transaction,
            room_id,
            &owner.id,
            "member.invited",
            &principal_id,
        )
        .await?;
        transaction.commit().await.map_err(sqlite_error)?;
        Ok(RoomInvite {
            room_id: room_id.into(),
            principal_id,
            display_name: display_name.into(),
            role,
            access_token,
        })
    }

    /// Resolves a room-scoped bearer credential to its persistent member identity.
    pub async fn principal_for_access_token(
        &self,
        room_id: &str,
        access_token: &str,
    ) -> Result<Option<RoomPrincipal>, String> {
        validate_identifier(room_id, "roomId")?;
        if access_token.is_empty() {
            return Ok(None);
        }
        let mut connection = self.connection.lock().await;
        if room_id.starts_with("channel-notes-") {
            return crate::channels::resource_identity(
                &mut connection,
                &token_hash(access_token),
                crate::channels::ChannelResourceKind::Notes,
            )
            .await
            .map(|identity| {
                identity
                    .filter(|(id, _)| id == room_id)
                    .map(|(_, member)| RoomPrincipal {
                        id: member.id,
                        display_name: member.name,
                    })
            })
            .or_else(|error| match error {
                crate::channels::ChannelError::Denied => Ok(None),
                _ => Err(format!("Collaboration database error: {error}")),
            });
        }
        sqlx::query(
            "SELECT principal_id, display_name FROM document_collaboration_room_members WHERE room_id = ?1 AND token_hash = ?2 AND revoked_at_ms IS NULL",
        ).bind(&room_id).bind(token_hash(access_token)).try_map(|row:sqlx::sqlite::SqliteRow| Ok(RoomPrincipal { id: row.try_get(0)?, display_name: row.try_get(1)? })).fetch_optional(&mut *connection).await.map_err(sqlite_error)
    }

    /// Lists the room's active members. Only owners may inspect membership.
    pub async fn list_members(
        &self,
        room_id: &str,
        owner: &RoomPrincipal,
    ) -> Result<Vec<RoomMember>, String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(owner)?;
        let mut connection = self.connection.lock().await;
        if require_room_role(&mut connection, room_id, &owner.id).await? != RoomRole::Owner {
            return Err("Only collaboration room owners may inspect members".into());
        }
        let records = sqlx::query(
            "SELECT principal_id, display_name, role FROM document_collaboration_room_members WHERE room_id = ?1 AND revoked_at_ms IS NULL ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 WHEN 'viewer' THEN 2 ELSE 3 END, created_at_ms, principal_id",
        ).bind(&room_id).try_map(|row:sqlx::sqlite::SqliteRow| {
                Ok((
                    row.try_get::<String,_>(0)?,
                    row.try_get::<String,_>(1)?,
                    row.try_get::<String,_>(2)?,
                ))
            }).fetch_all(&mut *connection).await
            .map_err(sqlite_error)?;
        records
            .into_iter()
            .map(|(principal_id, display_name, role)| {
                Ok(RoomMember {
                    principal_id,
                    display_name,
                    role: role_from_sql(&role)?,
                })
            })
            .collect()
    }

    /// Revokes one member credential and preserves an auditable membership history.
    pub async fn revoke_member(
        &self,
        room_id: &str,
        owner: &RoomPrincipal,
        principal_id: &str,
    ) -> Result<(), String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(owner)?;
        validate_identifier(principal_id, "principalId")?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        if require_room_role(&mut transaction, room_id, &owner.id).await? != RoomRole::Owner {
            return Err("Only collaboration room owners may revoke members".into());
        }
        if principal_id == owner.id {
            return Err("Collaboration room owners cannot revoke themselves".into());
        }
        let changed = sqlx::query(
            "UPDATE document_collaboration_room_members SET revoked_at_ms = ?3 WHERE room_id = ?1 AND principal_id = ?2 AND revoked_at_ms IS NULL",
        ).bind(&room_id).bind(&principal_id).bind(unix_millis()?).execute(&mut *transaction).await.map(|result| result.rows_affected()).map_err(sqlite_error)?;
        if changed == 0 {
            return Err("The collaboration room member does not exist".into());
        }
        record_audit(
            &mut transaction,
            room_id,
            &owner.id,
            "member.revoked",
            principal_id,
        )
        .await?;
        transaction.commit().await.map_err(sqlite_error)
    }

    /// Replaces a member's bearer credential without changing its room identity or role.
    pub async fn rotate_member_access_token(
        &self,
        room_id: &str,
        owner: &RoomPrincipal,
        principal_id: &str,
    ) -> Result<RoomInvite, String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(owner)?;
        validate_identifier(principal_id, "principalId")?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        if require_room_role(&mut transaction, room_id, &owner.id).await? != RoomRole::Owner {
            return Err("Only collaboration room owners may rotate member credentials".into());
        }
        let (display_name, role) = sqlx::query(
            "SELECT display_name, role FROM document_collaboration_room_members WHERE room_id = ?1 AND principal_id = ?2 AND revoked_at_ms IS NULL",
        ).bind(&room_id).bind(&principal_id).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get::<String,_>(0)?, row.try_get::<String,_>(1)?))).fetch_optional(&mut *transaction).await.map_err(sqlite_error)?
            .ok_or_else(|| "The collaboration room member does not exist".to_string())?;
        let role = role_from_sql(&role)?;
        let access_token = random_access_token()?;
        sqlx::query(
            "UPDATE document_collaboration_room_members SET token_hash = ?3 WHERE room_id = ?1 AND principal_id = ?2",
        ).bind(&room_id).bind(&principal_id).bind(token_hash(&access_token)).execute(&mut *transaction).await.map_err(sqlite_error)?;
        record_audit(
            &mut transaction,
            room_id,
            &owner.id,
            "member.token_rotated",
            principal_id,
        )
        .await?;
        transaction.commit().await.map_err(sqlite_error)?;
        Ok(RoomInvite {
            room_id: room_id.into(),
            principal_id: principal_id.into(),
            display_name,
            role,
            access_token,
        })
    }

    /// Lists immutable security events for a room. Only owners may inspect the audit log.
    pub async fn audit_events(
        &self,
        room_id: &str,
        owner: &RoomPrincipal,
    ) -> Result<Vec<RoomAuditEvent>, String> {
        validate_identifier(room_id, "roomId")?;
        validate_principal(owner)?;
        let mut connection = self.connection.lock().await;
        if require_room_role(&mut connection, room_id, &owner.id).await? != RoomRole::Owner {
            return Err("Only collaboration room owners may inspect the audit log".into());
        }
        let events = sqlx::query(
            "SELECT event_id, actor_principal_id, event_type, subject_principal_id, occurred_at_ms FROM document_collaboration_audit_events WHERE room_id = ?1 ORDER BY event_id",
        ).bind(&room_id).try_map(|row:sqlx::sqlite::SqliteRow| {
                Ok(RoomAuditEvent {
                    room_id: room_id.into(),
                    event_id: from_sql_integer(row.try_get(0)?)?,
                    actor_principal_id: row.try_get(1)?,
                    event_type: row.try_get(2)?,
                    subject_principal_id: row.try_get(3)?,
                    occurred_at_ms: from_sql_integer(row.try_get(4)?)?,
                })
            }).fetch_all(&mut *connection).await
            .map_err(sqlite_error)?;
        Ok(events)
    }

    /// Publishes or clears one client selection without affecting document history.
    pub async fn update_presence_as(
        &self,
        principal: &RoomPrincipal,
        room_id: &str,
        client_id: &str,
        selection: Option<&str>,
    ) -> Result<u64, String> {
        validate_principal(principal)?;
        validate_identifier(room_id, "roomId")?;
        validate_identifier(client_id, "clientId")?;
        if let Some(selection) = selection {
            validate_presence_selection(selection)?;
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(sqlite_error)?;
        let Some(room) = load_room(&mut transaction, room_id).await? else {
            return Err("The collaboration room does not exist".into());
        };
        require_room_role(&mut transaction, room_id, &principal.id).await?;
        let generation = room.presence_generation.checked_add(1)
            .filter(|generation| *generation <= MAX_JAVASCRIPT_SAFE_INTEGER)
            .ok_or_else(|| "The collaboration room presence generation exceeded JavaScript's safe integer range".to_string())?;
        sqlx::query(
            "UPDATE document_collaboration_rooms SET presence_generation = ?2 WHERE room_id = ?1",
        )
        .bind(&room_id)
        .bind(to_sql_integer(generation)?)
        .execute(&mut *transaction)
        .await
        .map_err(sqlite_error)?;
        match selection {
            Some(selection) => {
                sqlx::query(
                    "INSERT INTO document_collaboration_presence (room_id, client_id, principal_id, selection_json, updated_at_ms) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(room_id, client_id) DO UPDATE SET principal_id = excluded.principal_id, selection_json = excluded.selection_json, updated_at_ms = excluded.updated_at_ms",
                ).bind(&room_id).bind(&client_id).bind(&principal.id).bind(&selection).bind(unix_millis()?).execute(&mut *transaction).await.map_err(sqlite_error)?;
            }
            None => {
                sqlx::query(
                    "DELETE FROM document_collaboration_presence WHERE room_id = ?1 AND client_id = ?2 AND principal_id = ?3",
                ).bind(&room_id).bind(&client_id).bind(&principal.id).execute(&mut *transaction).await.map_err(sqlite_error)?;
            }
        }
        transaction.commit().await.map_err(sqlite_error)?;
        Ok(generation)
    }

    /// Replays the current ephemeral selection set when its generation changed.
    pub async fn replay_presence_as(
        &self,
        principal: &RoomPrincipal,
        room_id: &str,
        after_generation: u64,
    ) -> Result<RoomPresenceReplay, String> {
        validate_principal(principal)?;
        validate_identifier(room_id, "roomId")?;
        validate_javascript_safe_integer(after_generation, "afterGeneration", 0)?;
        let mut connection = self.connection.lock().await;
        let Some(room) = load_room(&mut connection, room_id).await? else {
            return Err("The collaboration room does not exist".into());
        };
        require_room_role(&mut connection, room_id, &principal.id).await?;
        if after_generation > room.presence_generation {
            return Err(
                "afterGeneration cannot be newer than the collaboration room presence".into(),
            );
        }
        let stale_before = unix_millis()?.saturating_sub(PRESENCE_TTL_MILLIS);
        let presences = sqlx::query(
            "SELECT client_id, selection_json FROM document_collaboration_presence WHERE room_id = ?1 AND updated_at_ms >= ?2 ORDER BY client_id",
        ).bind(&room_id).bind(&stale_before).try_map(|row:sqlx::sqlite::SqliteRow| {
                Ok(RoomPresence {
                    client_id: row.try_get(0)?,
                    selection: row.try_get(1)?,
                })
            }).fetch_all(&mut *connection).await
            .map_err(sqlite_error)?;
        Ok(RoomPresenceReplay {
            generation: room.presence_generation,
            presences,
        })
    }
}

async fn count_room_members(
    connection: &mut SqliteConnection,
    room_id: &str,
) -> Result<i64, String> {
    sqlx::query("SELECT COUNT(*) FROM document_collaboration_room_members WHERE room_id = ?1")
        .bind(&room_id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_one(&mut *connection)
        .await
        .map_err(sqlite_error)
}

const PRESENCE_TTL_MILLIS: i64 = 60_000;

const ROOM_MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "document-rooms",
    &[ash_sqlite::Migration::baseline(2, |tx, version| {
        Box::pin(adopt_rooms_v2(tx, version))
    })],
);

async fn adopt_rooms_v2(
    transaction: &mut SqliteConnection,
    _version: Option<u32>,
) -> Result<(), String> {
    adopt_rooms_schema(transaction)
        .await
        .map_err(sqlite_error)?;
    upgrade_rooms_v2(transaction).await
}

async fn adopt_rooms_schema(transaction: &mut SqliteConnection) -> sqlx::Result<()> {
    sqlx::raw_sql(include_str!("../migrations/document-rooms/0001_rooms.sql"))
        .execute(&mut *transaction)
        .await
        .map(|_| ())?;
    let has_presence_generation = sqlx::query(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('document_collaboration_rooms')
         WHERE name = 'presence_generation')",
    )
    .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<bool, _>(0))
    .fetch_one(&mut *transaction)
    .await?;
    if !has_presence_generation {
        sqlx::raw_sql(include_str!(
            "../migrations/document-rooms/legacy/add_presence_generation.sql"
        ))
        .execute(&mut *transaction)
        .await
        .map(|_| ())?;
    }
    Ok(())
}

async fn insert_room_member(
    connection: &mut SqliteConnection,
    room_id: &str,
    principal: &RoomPrincipal,
    role: RoomRole,
    access_token: Option<&str>,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO document_collaboration_room_members (room_id, principal_id, display_name, role, token_hash, created_at_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    ).bind(&room_id).bind(&principal.id).bind(&principal.display_name).bind(role_to_sql(role)).bind(access_token.map(token_hash)).bind(unix_millis()?).execute(&mut *connection).await.map_err(sqlite_error)?;
    Ok(())
}

async fn require_room_role(
    connection: &mut SqliteConnection,
    room_id: &str,
    principal_id: &str,
) -> Result<RoomRole, String> {
    if room_id.starts_with("channel-notes-") {
        let member = crate::channels::resource_members(connection, room_id)
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_default()
            .into_iter()
            .find(|m| m.id == principal_id)
            .ok_or("The collaboration principal is not a room member")?;
        // Channel owners administer membership through the channel authority. A note
        // must never mint an independent invitation that bypasses channel revocation.
        return Ok(match member.role {
            crate::channels::ChannelRole::Owner | crate::channels::ChannelRole::Editor => {
                RoomRole::Editor
            }
            crate::channels::ChannelRole::Viewer => RoomRole::Viewer,
        });
    }
    sqlx::query(
        "SELECT role FROM document_collaboration_room_members WHERE room_id = ?1 AND principal_id = ?2 AND revoked_at_ms IS NULL",
    ).bind(&room_id).bind(&principal_id).try_map(|row:sqlx::sqlite::SqliteRow| row.try_get::<String,_>(0)).fetch_optional(&mut *connection).await.map_err(sqlite_error)?
        .ok_or_else(|| "The collaboration principal is not a room member".to_string())
        .and_then(|role| role_from_sql(&role))
}

async fn record_audit(
    connection: &mut SqliteConnection,
    room_id: &str,
    actor_principal_id: &str,
    event_type: &str,
    subject_principal_id: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO document_collaboration_audit_events (room_id, actor_principal_id, event_type, subject_principal_id, occurred_at_ms) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind(&room_id).bind(&actor_principal_id).bind(&event_type).bind(&subject_principal_id).bind(unix_millis()?).execute(&mut *connection).await.map_err(sqlite_error)?;
    Ok(())
}

async fn create_principal_id(
    connection: &mut SqliteConnection,
    room_id: &str,
) -> Result<String, String> {
    loop {
        let principal_id = random_principal_id()?;
        let exists = sqlx::query(
            "SELECT 1 FROM document_collaboration_room_members WHERE room_id = ?1 AND principal_id = ?2",
        ).bind(&room_id).bind(&principal_id).try_map(|_| Ok(())).fetch_optional(&mut *connection).await.map_err(sqlite_error)?;
        if exists.is_none() {
            return Ok(principal_id);
        }
    }
}

fn token_hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn validate_principal(principal: &RoomPrincipal) -> Result<(), String> {
    validate_identifier(&principal.id, "principalId")?;
    validate_display_name(&principal.display_name)
}

fn validate_display_name(value: &str) -> Result<(), String> {
    if !crate::room::valid_display_name(value, 128) {
        return Err("displayName must contain between 1 and 128 non-control characters".into());
    }
    Ok(())
}

fn unix_millis() -> Result<i64, String> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "System clock is before the Unix epoch".to_string())?;
    i64::try_from(duration.as_millis())
        .map_err(|_| "System clock exceeds SQLite timestamp range".into())
}

// SQLite's stored role spelling belongs to storage, not the shared wire contract.
fn role_to_sql(role: RoomRole) -> &'static str {
    match role {
        RoomRole::Owner => "owner",
        RoomRole::Editor => "editor",
        RoomRole::Viewer => "viewer",
    }
}

fn role_from_sql(value: &str) -> Result<RoomRole, String> {
    match value {
        "owner" => Ok(RoomRole::Owner),
        "editor" => Ok(RoomRole::Editor),
        "viewer" => Ok(RoomRole::Viewer),
        _ => Err("The collaboration room contains an invalid member role".into()),
    }
}

async fn create_room_id(transaction: &mut SqliteConnection) -> Result<String, String> {
    loop {
        let room_id = random_room_id()?;
        if load_room(transaction, &room_id).await?.is_none() {
            return Ok(room_id);
        }
    }
}

async fn load_room(
    connection: &mut SqliteConnection,
    room_id: &str,
) -> Result<Option<PersistedRoom>, String> {
    let mut room = sqlx::query(
        "SELECT schema_id, document, version, presence_generation, epoch, checkpoint_version FROM document_collaboration_rooms WHERE room_id=?1",
    ).bind(&room_id).try_map(|row:sqlx::sqlite::SqliteRow| Ok(PersistedRoom { schema_id: row.try_get(0)?, document: row.try_get(1)?, version: from_sql_integer(row.try_get(2)?)?, presence_generation: from_sql_integer(row.try_get(3)?)?, epoch: row.try_get(4)?, checkpoint: from_sql_integer(row.try_get(5)?)? })).fetch_optional(&mut *connection).await.map_err(sqlite_error)?;
    if let Some(room) = &mut room {
        crate::markdown::validate_schema(&room.schema_id)?;
        if room.checkpoint < room.version {
            let updates = sqlx::query(
                "SELECT transaction_json FROM document_collaboration_updates WHERE room_id=?1 AND version>?2 ORDER BY version",
            ).bind(&room_id).bind(to_sql_integer(room.checkpoint)?).try_map(|row:sqlx::sqlite::SqliteRow| {
                    row.try_get::<String,_>(0)
                }).fetch_all(&mut *connection).await
                .map_err(sqlite_error)?;
            for update in updates {
                room.document = crate::markdown::merge(&room.document, &update)?;
            }
        }
    }
    Ok(room)
}

async fn load_client_update(
    connection: &mut SqliteConnection,
    params: &RoomSubmitParams,
) -> Result<Option<RoomUpdate>, String> {
    let receipt = sqlx::query(
        "SELECT version, digest FROM collaboration_receipts WHERE room_id=?1 AND client_id=?2 AND sequence=?3",
    ).bind(&params.room_id).bind(&params.client_id).bind(to_sql_integer(params.sequence)?).try_map(|row:sqlx::sqlite::SqliteRow| Ok((from_sql_integer(row.try_get(0)?)?,row.try_get::<String,_>(1)?))).fetch_optional(&mut *connection).await.map_err(sqlite_error)?;
    match receipt {
        None => Ok(None),
        Some((version, digest)) => {
            if digest != crate::room::request_digest(params) {
                return Err("sequence has already been used by this collaboration client".into());
            }
            Ok(Some(RoomUpdate {
                epoch: Some(room_epoch(connection, &params.room_id).await?),
                room_id: params.room_id.clone(),
                client_id: params.client_id.clone(),
                sequence: params.sequence,
                base_version: params.base_version,
                version,
                transaction: params.transaction.clone(),
            }))
        }
    }
}

async fn replay_room(
    connection: &mut SqliteConnection,
    room_id: &str,
    room: PersistedRoom,
    after_version: u64,
) -> Result<RoomReplay, String> {
    let updates = load_updates(connection, room_id).await?;
    Ok(replay(
        room_id,
        room.version,
        room.document,
        updates,
        after_version,
    ))
}

async fn load_updates(
    connection: &mut SqliteConnection,
    room_id: &str,
) -> Result<Vec<RoomUpdate>, String> {
    let rows = sqlx::query(
        "SELECT version, client_id, sequence, base_version, transaction_json FROM document_collaboration_updates WHERE room_id = ?1 ORDER BY version DESC LIMIT ?2",
    ).bind(&room_id).bind(MAX_ROOM_HISTORY as i64).try_map(|row:sqlx::sqlite::SqliteRow| {
            Ok(RoomUpdate {
                epoch: None,
                room_id: room_id.into(),
                version: from_sql_integer(row.try_get(0)?)?,
                client_id: row.try_get(1)?,
                sequence: from_sql_integer(row.try_get(2)?)?,
                base_version: from_sql_integer(row.try_get(3)?)?,
                transaction: row.try_get(4)?,
            })
        }).fetch_all(&mut *connection).await
        .map_err(sqlite_error)?;
    let mut updates = rows;
    updates.reverse();
    Ok(updates)
}

fn to_sql_integer(value: u64) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "Collaboration version exceeded SQLite's integer range".into())
}

fn from_sql_integer(value: i64) -> sqlx::Result<u64> {
    u64::try_from(value)
        .map_err(|_| sqlx::Error::Decode(format!("negative integer {value}").into()))
}

fn sqlite_error(error: sqlx::Error) -> String {
    format!("Collaboration database error: {error}")
}

fn persisted_snapshot(id: &str, room: &PersistedRoom) -> crate::RoomSnapshot {
    crate::RoomSnapshot {
        room_id: id.into(),
        epoch: Some(room.epoch.clone()),
        version: room.version,
        document: room.document.clone(),
    }
}
async fn room_epoch(connection: &mut SqliteConnection, id: &str) -> Result<String, String> {
    sqlx::query("SELECT epoch FROM document_collaboration_rooms WHERE room_id=?1")
        .bind(&id)
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
        .fetch_one(&mut *connection)
        .await
        .map_err(sqlite_error)
}
async fn renew_lease(
    connection: &mut SqliteConnection,
    room: &str,
    client: &str,
) -> Result<(), String> {
    let now = unix_millis()?;
    let expires =
        sqlx::query("SELECT expires FROM collaboration_clients WHERE room_id=?1 AND client_id=?2")
            .bind(&room)
            .bind(&client)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(sqlite_error)?;
    if expires.is_some_and(|expires| expires <= now) {
        return Err("collab.leaseExpired".into());
    }
    if expires.is_some_and(|expires| expires - now > crate::room::LEASE_MILLIS as i64 / 2) {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO collaboration_clients VALUES (?1,?2,?3,0) ON CONFLICT(room_id,client_id) DO UPDATE SET expires=excluded.expires",
    ).bind(&room).bind(&client).bind(now + crate::room::LEASE_MILLIS as i64).execute(&mut *connection).await.map_err(sqlite_error)?;
    // Expired clients can never reuse their identities, so their receipts can be reclaimed.
    sqlx::query(
        "DELETE FROM collaboration_receipts WHERE room_id=?1 AND client_id IN (SELECT client_id FROM collaboration_clients WHERE room_id=?1 AND expires<=?2)",
    ).bind(&room).bind(&now).execute(&mut *connection).await.map_err(sqlite_error)?;
    Ok(())
}
async fn upgrade_rooms_v2(tx: &mut SqliteConnection) -> Result<(), String> {
    let upgraded: bool = sqlx::query(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('document_collaboration_rooms') WHERE name='epoch')",
    ).try_map(|row:sqlx::sqlite::SqliteRow| row.try_get(0)).fetch_one(&mut *tx).await.map_err(sqlite_error)?;
    if upgraded {
        return Ok(());
    }
    sqlx::raw_sql(include_str!(
        "../migrations/document-rooms/0002_checkpoints.sql"
    ))
    .execute(&mut *tx)
    .await
    .map(|_| ())
    .map_err(sqlite_error)?;
    let rows = sqlx::query(
        "SELECT room_id,client_id,sequence,version,base_version,transaction_json,document FROM document_collaboration_updates",
    ).try_map(|row:sqlx::sqlite::SqliteRow| {
            Ok((
                RoomSubmitParams {
                    epoch: None,
                    room_id: row.try_get(0)?,
                    client_id: row.try_get(1)?,
                    sequence: from_sql_integer(row.try_get(2)?)?,
                    base_version: from_sql_integer(row.try_get(4)?)?,
                    transaction: row.try_get(5)?,
                    document: row.try_get(6)?,
                },
                from_sql_integer(row.try_get(3)?)?,
            ))
        }).fetch_all(&mut *tx).await
        .map_err(sqlite_error)?;
    for row in rows {
        let (params, version) = row;
        sqlx::query("INSERT INTO collaboration_receipts VALUES (?1,?2,?3,?4,?5)")
            .bind(&params.room_id)
            .bind(&params.client_id)
            .bind(to_sql_integer(params.sequence)?)
            .bind(to_sql_integer(version)?)
            .bind(crate::room::request_digest(&params))
            .execute(&mut *tx)
            .await
            .map_err(sqlite_error)?;
    }

    sqlx::raw_sql("ALTER TABLE document_collaboration_updates DROP COLUMN document;")
        .execute(&mut *tx)
        .await
        .map(|_| ())
        .map_err(sqlite_error)
}
