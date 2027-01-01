//! Only a trusted desktop client can share a selection. Grants stay in this
//! profile, expire independently of the issuing window, and bind once to an
//! admitted turn. Tool arguments never select a directory or a library file.
use super::super::ConnectionAuthority;
use super::super::ConnectionState;
use super::super::RpcError;
use super::Action;
use super::CanvasRuntime;
use super::Reply;
use super::Request;
use super::canvas_kind;
use ash_app_server_protocol::protocol::artifact_catalog::CanvasAssetSource;
use ash_app_server_protocol::protocol::artifact_catalog::CanvasGrantAsset as Entry;
use ash_app_server_protocol::protocol::artifact_catalog::CanvasGrantParams as Params;
use ash_app_server_protocol::protocol::artifact_catalog::CanvasGrantTarget as Target;
use ash_app_server_protocol::protocol::artifact_catalog::CanvasLibraryChange as Change;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_protocol::ArtifactIntent;
use ash_protocol::ArtifactOrigin;
use ash_protocol::TurnId;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

#[cfg(test)]
mod tests;

const TTL: Duration = Duration::from_secs(15 * 60);
const MAX_BYTES: usize = 64 * 1024 * 1024;
const MAX_GRANTS: usize = 64;
const MAX_ENTRIES: usize = 256;

#[derive(Default)]
pub(super) struct Grants {
    entries: Mutex<BTreeMap<String, Arc<Grant>>>,
    // Order revocations after earlier in-flight validation, including the
    // asynchronous selection lookup and image decode.
    issuance: tokio::sync::RwLock<()>,
}

struct Grant {
    target: Target,
    assignment: Mutex<Assignment>,
    revoked: AtomicBool,
    expires: Instant,
    cost: usize,
    data: Data,
}

enum Assignment {
    Available,
    Reserved,
    Admitted(TurnId),
}

/// Reserve before submitting a turn. If admission fails, the issuer may retry.
/// A successful turn consumes the grant even when it never calls a tool.
pub(in crate::server) struct Reservation(Arc<Grant>);

impl Reservation {
    pub(in crate::server) fn admit(self, turn: &TurnId) {
        *self.0.assignment.lock().unwrap() = Assignment::Admitted(turn.clone());
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        let mut state = self.0.assignment.lock().unwrap();
        if matches!(*state, Assignment::Reserved) {
            *state = Assignment::Available;
        }
    }
}

enum Data {
    Assets(Vec<Asset>, Option<CanvasAssetSource>),
    Design(Value),
}

enum Content {
    Image {
        version: Value,
        bytes: Vec<u8>,
        preview: String,
    },
    Text(String),
}
struct Asset {
    id: String,
    title: String,
    collections: Vec<String>,
    content: Content,
}

#[derive(Default, Clone)]
pub(super) struct Selection {
    assets: Option<Arc<Grant>>,
    libraries: Vec<Arc<Grant>>,
}

fn denied() -> RpcError {
    RpcError::new(-32001, AppServerErrorName::PermissionRequired)
}

fn invalid() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::ArtifactCatalogInvalid)
}

fn expired() -> CoreError {
    CoreError::Policy(
        "Canvas selection is unavailable, revoked or expired. Select it again.".into(),
    )
}

impl Grant {
    fn valid(&self) -> bool {
        self.expires > Instant::now() && !self.revoked.load(Ordering::Acquire)
    }

    fn allows(&self, target: &Target, turn: &TurnId) -> bool {
        self.target == *target
            && self.valid()
            && matches!(&*self.assignment.lock().unwrap(), Assignment::Admitted(id) if id == turn)
    }
}

impl Grants {
    fn insert(self: &Arc<Self>, id: String, grant: Grant) -> Result<(), RpcError> {
        let mut map = self.entries.lock().unwrap();
        map.retain(|_, existing| existing.valid());
        if map.contains_key(&id)
            || map.len() >= MAX_GRANTS
            || map
                .values()
                .map(|g| g.cost)
                .sum::<usize>()
                .saturating_add(grant.cost)
                > MAX_BYTES
        {
            return Err(invalid());
        }
        let expires = grant.expires;
        map.insert(id.clone(), Arc::new(grant));
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep_until(expires.into()).await;
            if let Some(registry) = weak.upgrade() {
                let mut map = registry.entries.lock().unwrap();
                if map.get(&id).is_some_and(|item| item.expires == expires) {
                    map.remove(&id);
                }
            }
        });
        Ok(())
    }

    pub(super) fn clear(&self) {
        let mut map = self.entries.lock().unwrap();
        for grant in map.values() {
            grant.revoked.store(true, Ordering::Release);
        }
        map.clear();
    }

    fn invalidate(&self, change: &Change) {
        self.entries.lock().unwrap().retain(|_, grant| {
            let Data::Assets(entries, source) = &grant.data else {
                return true;
            };
            let affected = match change {
                Change::Asset { id } => entries.iter().any(|entry| entry.id == *id),
                Change::Collection { id } => {
                    source.as_ref().is_some_and(|s| s.collections.contains(id))
                }
                Change::Pin { document_id } => {
                    grant.target.document_id == *document_id
                        && source.as_ref().is_some_and(|s| s.pinned)
                }
            };
            if affected {
                grant.revoked.store(true, Ordering::Release);
            }
            !affected
        });
    }

    fn revoke(&self, id: &str) {
        if let Some(grant) = self.entries.lock().unwrap().remove(id) {
            grant.revoked.store(true, Ordering::Release);
        }
    }

    pub(super) fn reserve(
        &self,
        request: &Request,
        document_id: Option<&str>,
        intent: &ArtifactIntent,
    ) -> Result<Option<Reservation>, CoreError> {
        let Some(id) = intent.asset_grant() else {
            return Ok(None);
        };
        let map = self.entries.lock().unwrap();
        let Some(grant) = map.get(id) else {
            // A live window may own a selection that cannot be mirrored.
            // A native-only turn must have a verified saved target and grant.
            return if document_id.is_none() {
                Ok(None)
            } else {
                Err(expired())
            };
        };
        let target = &grant.target;
        let mut state = grant.assignment.lock().unwrap();
        if !matches!(grant.data, Data::Assets(..))
            || !grant.valid()
            || !matches!(*state, Assignment::Available)
            || request.session_id != target.session_id
            || request.thread_id != target.thread_id
            || request.binding_id != target.binding_id
            || request.kind != target.kind
            || document_id.is_some_and(|id| id != target.document_id)
        {
            return Err(expired());
        }
        *state = Assignment::Reserved;
        Ok(Some(Reservation(grant.clone())))
    }

    pub(super) fn selection(
        &self,
        request: &Request,
        document_id: &str,
        intent: &ArtifactIntent,
    ) -> Result<Selection, CoreError> {
        let ArtifactIntent::Bound {
            origin: ArtifactOrigin::Chat,
            asset_grant,
            ..
        } = intent
        else {
            return Ok(Selection::default());
        };
        let turn = request.turn_id.as_ref().ok_or_else(expired)?;
        let target = Target {
            session_id: request.session_id.clone(),
            thread_id: request.thread_id.clone(),
            binding_id: request.binding_id.clone(),
            kind: request.kind,
            document_id: document_id.to_string(),
        };
        let map = self.entries.lock().unwrap();
        let assets = asset_grant
            .as_ref()
            .map(|id| {
                map.get(id)
                    .filter(|grant| {
                        matches!(grant.data, Data::Assets(..)) && grant.allows(&target, turn)
                    })
                    .cloned()
                    .ok_or_else(expired)
            })
            .transpose()?;
        let libraries = map
            .values()
            .filter(|g| matches!(g.data, Data::Design(_)) && g.allows(&target, turn))
            .cloned()
            .collect();
        Ok(Selection { assets, libraries })
    }
}

impl CanvasRuntime {
    pub(in crate::server) async fn grant(
        &self,
        connection: &ConnectionState,
        params: Params,
    ) -> Result<(), RpcError> {
        if connection.authority != ConnectionAuthority::ProductHost || connection.is_closed() {
            return Err(denied());
        }
        let id = connection.connection_id;
        let storage = {
            let hosts = self.hosts.lock().unwrap();
            let storage = hosts.storage.clone().ok_or_else(denied)?;
            if !hosts.windows.contains_key(&id) && !hosts.tasks.contains(&id) && storage.id != id {
                return Err(denied());
            }
            storage
        };
        let (target, grant_id, turn) = match &params {
            Params::Invalidate { change } => {
                let _issued = self.grants.issuance.write().await;
                self.grants.invalidate(change);
                return Ok(());
            }
            Params::Revoke { grant_id } => {
                let _issued = self.grants.issuance.write().await;
                self.grants.revoke(grant_id);
                return Ok(());
            }
            Params::Assets {
                target, grant_id, ..
            } => (target.clone(), grant_id.clone(), None),
            Params::Design {
                target,
                grant_id,
                turn_id,
                ..
            } => (target.clone(), grant_id.clone(), Some(turn_id.clone())),
        };
        if canvas_kind(target.kind).is_none()
            || grant_id.is_empty()
            || grant_id.len() > 128
            || !grant_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(invalid());
        }
        let _issuing = self.grants.issuance.read().await;
        let request = Request {
            session_id: target.session_id.clone(),
            thread_id: target.thread_id.clone(),
            kind: target.kind,
            binding_id: target.binding_id.clone(),
            turn_id: turn.clone(),
            action: Action::Locate {},
        };
        let location = storage
            .request(&request, &storage.lifetime.token())
            .await
            .map_err(|_| denied())?;
        if !matches!(location, Reply::Located {document_id, ..} if document_id == target.document_id)
        {
            return Err(denied());
        }
        let (cost, data) = tokio::task::spawn_blocking(move || prepare(params))
            .await
            .map_err(|_| invalid())??;
        let hosts = self.hosts.lock().unwrap();
        if connection.is_closed() || hosts.storage.as_ref().map(|s| s.id) != Some(storage.id) {
            return Err(denied());
        }
        self.grants.insert(
            grant_id,
            Grant {
                target,
                assignment: Mutex::new(turn.map_or(Assignment::Available, Assignment::Admitted)),
                revoked: AtomicBool::new(false),
                expires: Instant::now() + TTL,
                cost,
                data,
            },
        )
    }
}

fn prepare(params: Params) -> Result<(usize, Data), RpcError> {
    match params {
        Params::Assets {
            entries, source, ..
        } => {
            if entries.is_empty() || entries.len() > MAX_ENTRIES {
                return Err(invalid());
            }
            let mut cost = 0;
            if let Some(origin) = &source {
                if origin.collections.len() > MAX_ENTRIES
                    || origin
                        .collections
                        .iter()
                        .any(|id| id.is_empty() || id.len() > 128)
                    || (origin.pinned && origin.collections.len() != 1)
                {
                    return Err(invalid());
                }
                cost = origin.collections.iter().map(String::len).sum();
            }
            let mut seen = HashSet::new();
            let mut assets = Vec::new();
            for entry in entries {
                let (id, title, collections, content) = match entry {
                    Entry::Text {
                        id,
                        title,
                        collections,
                        text,
                    } => {
                        cost += text.len();
                        (id, title, collections, Content::Text(text))
                    }
                    Entry::Image {
                        id,
                        title,
                        collections,
                        base64,
                    } => {
                        if base64.len() > assets::MAX_ASSET_BYTES.div_ceil(3) * 4 {
                            return Err(invalid());
                        }
                        let bytes = STANDARD.decode(base64).map_err(|_| invalid())?;
                        let (format, image) =
                            assets::decode_image(&bytes).map_err(|_| invalid())?;
                        let hash = ash_canvas_host::digest(&bytes);
                        let version = json!({ "id":id, "width":image.width(), "height":image.height(),
                            "mediaType":format.as_str(), "sha256":hash, "path":format!("assets/{hash}") });
                        let preview = preview(image)?;
                        cost += bytes.len() + preview.len();
                        (
                            id,
                            title,
                            collections,
                            Content::Image {
                                version,
                                bytes,
                                preview,
                            },
                        )
                    }
                };
                if id.len() > 128
                    || id.is_empty()
                    || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || !seen.insert(id.clone())
                    || title.len() > 4096
                    || collections.len() > 256
                    || collections.iter().any(|s| s.len() > 4096)
                {
                    return Err(invalid());
                }
                cost += id.len() + title.len() + collections.iter().map(String::len).sum::<usize>();
                if cost > MAX_BYTES {
                    return Err(invalid());
                }
                assets.push(Asset {
                    id,
                    title,
                    collections,
                    content,
                });
            }
            Ok((cost, Data::Assets(assets, source)))
        }
        Params::Design {
            library, target, ..
        } => {
            if library.len() > 2 * 1024 * 1024
                || !matches!(
                    target.kind,
                    ash_protocol::ArtifactKind::Design | ash_protocol::ArtifactKind::Slides
                )
            {
                return Err(invalid());
            }
            let system: Value = serde_json::from_str(&library).map_err(|_| invalid())?;
            ash_canvas_host::validate_library(&system).map_err(|_| invalid())?;
            Ok((library.len(), Data::Design(system)))
        }
        Params::Revoke { .. } | Params::Invalidate { .. } => Err(invalid()),
    }
}

fn preview(image: image::DynamicImage) -> Result<String, RpcError> {
    let thumb = if image.width().max(image.height()) > 256 {
        image.thumbnail(256, 256)
    } else {
        image
    };
    let mut output =
        image::RgbImage::from_pixel(thumb.width(), thumb.height(), image::Rgb([255, 255, 255]));
    for (x, y, source) in thumb.to_rgba8().enumerate_pixels() {
        let a = u32::from(source[3]);
        let pixel = output.get_pixel_mut(x, y);
        for i in 0..3 {
            pixel[i] = ((u32::from(source[i]) * a + 255 * (255 - a) + 127) / 255) as u8;
        }
    }
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 75)
        .encode_image(&output)
        .map_err(|_| invalid())?;
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

impl Selection {
    pub(super) fn check(&self) -> Result<(), CoreError> {
        if self.assets.iter().chain(&self.libraries).all(|g| g.valid()) {
            Ok(())
        } else {
            Err(expired())
        }
    }

    fn entries(&self) -> Result<&[Asset], CoreError> {
        self.check()?;
        match &self.assets.as_ref().ok_or_else(expired)?.data {
            Data::Assets(entries, _) => Ok(entries),
            _ => Err(expired()),
        }
    }

    pub(super) fn libraries(&self) -> Vec<&Value> {
        self.libraries
            .iter()
            .filter_map(|g| match &g.data {
                Data::Design(library) => Some(library),
                _ => None,
            })
            .collect()
    }

    pub(super) fn images(
        &self,
        edits: &Value,
        media: &mut BTreeMap<String, Vec<u8>>,
    ) -> Result<Value, CoreError> {
        let mut images = json!({});
        for edit in edits.as_array().into_iter().flatten() {
            if edit["type"] != "add" || edit["shape"]["kind"] != "libraryImage" {
                continue;
            }
            let key = edit["shape"]["asset"].as_str().ok_or_else(expired)?;
            let asset = self
                .entries()?
                .iter()
                .find(|a| a.id == key)
                .ok_or_else(expired)?;
            let Content::Image { version, bytes, .. } = &asset.content else {
                return Err(expired());
            };
            media
                .entry(version["sha256"].as_str().ok_or_else(expired)?.to_owned())
                .or_insert_with(|| bytes.clone());
            images[key] = json!({"id":key,"name":asset.title,"versions":[version]});
        }
        Ok(images)
    }

    pub(super) fn search(&self, query: &str, offset: u32) -> Result<Value, CoreError> {
        let needle = query.trim().to_lowercase();
        let mut index = 0;
        let mut results = Vec::new();
        let mut more = false;
        for asset in self.entries()? {
            let text = match &asset.content {
                Content::Text(s) => Some(s),
                _ => None,
            };
            if !needle.is_empty()
                && !std::iter::once(&asset.title)
                    .chain(&asset.collections)
                    .chain(text)
                    .any(|word| word.to_lowercase().contains(&needle))
            {
                continue;
            }
            let mut chars = text.map_or("", String::as_str).chars().peekable();
            let mut part = 0;
            loop {
                let mut row =
                    json!({"id":asset.id, "title":asset.title,"collections":asset.collections});
                match &asset.content {
                    Content::Text(_) => {
                        if chars.peek().is_none() {
                            break;
                        }
                        let value: String = chars.by_ref().take(4000).collect();
                        part += 1;
                        row["text"] = json!(value);
                        row["kind"] = json!("text");
                        if part > 1 || chars.peek().is_some() {
                            row["part"] = json!(part);
                        }
                    }
                    Content::Image {
                        preview, version, ..
                    } => {
                        row["kind"] = json!("image");
                        row["width"] = version["width"].clone();
                        row["height"] = version["height"].clone();
                        row["preview"] = json!(preview);
                    }
                }
                if index >= offset {
                    if results.len() == 4 {
                        more = true;
                        break;
                    }
                    results.push(row);
                }
                index += 1;
                if text.is_none() {
                    break;
                }
            }
            if more {
                break;
            }
        }
        let mut result = json!({"items":results});
        if more {
            result["nextOffset"] = json!(index);
        }
        if result.to_string().len() > 512 * 1024 {
            return Err(CoreError::Execution("Asset page exceeds 512 KiB".into()));
        }
        Ok(result)
    }
}
