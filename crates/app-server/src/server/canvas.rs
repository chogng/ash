//! Profile-wide routing for an admitted, bound canvas operation. Window
//! requests are never retried against disk, even if the window goes away.
use super::app_tools_operations::host_error;
use crate::client_host::ClientHost;
use app_tools::AppToolContext;
use ash_app_server_protocol::protocol::app_tools::AppHostOperation;
use ash_app_server_protocol::protocol::app_tools::AppHostRequestParams;
use ash_app_server_protocol::protocol::artifact_catalog::ArtifactStorageAction as Action;
use ash_app_server_protocol::protocol::artifact_catalog::ArtifactStorageRequestParams as Request;
use ash_app_server_protocol::protocol::artifact_catalog::ArtifactStorageResult as Reply;
use ash_app_server_protocol::protocol::registry::host_requests;
use ash_artifact_catalog::ArtifactWriter;
use ash_artifact_catalog::ArtifactWriters;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_protocol::ArtifactIntent;
use ash_protocol::ArtifactKind;
use core_api::CoreError;
use serde_json::Value;
use std::collections::HashMap;
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;

mod export;
mod grants;
#[cfg(test)]
mod tests;
mod transaction;
pub(super) use export::Export;
pub(super) use grants::Reservation;

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum CanvasAccess {
    None,
    Window,
    Native,
}

#[derive(Clone, Default)]
pub(crate) struct CanvasTurn {
    // Retained by ClientHost only for the lifetime of this admitted turn.
    pub(crate) native_only: bool,
    observed: Arc<Mutex<Option<Baseline>>>,
}

struct Baseline {
    resource: String,
    revision: String,
    disk: String,
}

#[derive(Clone)]
struct Storage {
    id: u64,
    client: Weak<ClientHost>,
    lifetime: CancellationSource,
}

#[derive(Default)]
struct Hosts {
    storage: Option<Storage>,
    windows: HashMap<u64, Weak<ClientHost>>,
    tasks: HashSet<u64>,
}

pub(crate) struct CanvasRuntime {
    pub(super) writers: Arc<ArtifactWriters>,
    backups: Arc<ash_state::SqliteBackupStore>,
    hosts: Mutex<Hosts>,
    grants: Arc<grants::Grants>,
}

fn conflict() -> CoreError {
    CoreError::Execution("Canvas ownership or revision changed. Read the canvas again.".into())
}

fn unavailable() -> CoreError {
    CoreError::Execution("The saved canvas binding is unavailable. Reopen the canvas.".into())
}

fn recovery_required() -> CoreError {
    CoreError::Execution(
        "The canvas has an unsaved backup. Restore it in a window before continuing.".into(),
    )
}

async fn check_backup(
    backups: &ash_state::SqliteBackupStore,
    kind: &str,
    document_id: &str,
) -> Result<(), CoreError> {
    let resource = format!("ash-artifacts:/{kind}/{document_id}");
    if backups
        .has_resource("ash-sessions", &resource)
        .await
        .map_err(|_| unavailable())?
    {
        return Err(recovery_required());
    }
    Ok(())
}

fn canvas_kind(kind: ArtifactKind) -> Option<&'static str> {
    match kind {
        ArtifactKind::Design => Some("design"),
        ArtifactKind::Slides => Some("slides"),
        ArtifactKind::Whiteboard => Some("whiteboard"),
        ArtifactKind::Motion => Some("motion"),
        _ => None,
    }
}

impl CanvasRuntime {
    pub(crate) fn new(backups: Arc<ash_state::SqliteBackupStore>) -> Self {
        Self {
            writers: Arc::default(),
            backups,
            hosts: Mutex::default(),
            grants: Arc::default(),
        }
    }

    pub(super) fn attach(&self, id: u64, client: &Arc<ClientHost>) -> bool {
        let mut hosts = self.hosts.lock().unwrap();
        if hosts.storage.is_some() {
            return false;
        }
        hosts.storage = Some(Storage {
            id,
            client: Arc::downgrade(client),
            lifetime: CancellationSource::new(),
        });
        true
    }

    pub(super) fn register_task_client(&self, id: u64) {
        self.hosts.lock().unwrap().tasks.insert(id);
    }

    pub(super) fn is_task_client(&self, id: u64) -> bool {
        self.hosts.lock().unwrap().tasks.contains(&id)
    }

    pub(super) fn storage_id(&self) -> Option<u64> {
        self.hosts.lock().unwrap().storage.as_ref().map(|s| s.id)
    }

    pub(super) fn access(
        &self,
        connection: Option<u64>,
        intent: Option<&ArtifactIntent>,
    ) -> CanvasAccess {
        let (Some(id), Some(ArtifactIntent::Bound { kind, .. })) = (connection, intent) else {
            return CanvasAccess::None;
        };
        if canvas_kind(*kind).is_none() {
            return CanvasAccess::None;
        }
        let hosts = self.hosts.lock().unwrap();
        if hosts.windows.contains_key(&id) {
            CanvasAccess::Window
        } else if hosts.tasks.contains(&id) || hosts.storage.as_ref().is_some_and(|s| s.id == id) {
            CanvasAccess::Native
        } else {
            CanvasAccess::None
        }
    }

    pub(super) async fn reserve_selection(
        &self,
        session: &ash_protocol::SessionId,
        thread: &ash_protocol::ThreadId,
        intent: &ArtifactIntent,
        access: CanvasAccess,
    ) -> Result<Option<Reservation>, CoreError> {
        let ArtifactIntent::Bound {
            kind, binding_id, ..
        } = intent
        else {
            return Err(unavailable());
        };
        let kind_name = canvas_kind(*kind).ok_or_else(unavailable)?;
        if !intent.is_valid() {
            return Err(unavailable());
        }
        let request = Request {
            session_id: session.clone(),
            thread_id: thread.clone(),
            turn_id: None,
            binding_id: binding_id.clone(),
            kind: *kind,
            action: Action::Locate {},
        };
        if access == CanvasAccess::Window {
            return self.grants.reserve(&request, None, intent);
        }
        let storage = self
            .hosts
            .lock()
            .unwrap()
            .storage
            .clone()
            .ok_or_else(unavailable)?;
        let Reply::Located {
            document_id,
            resource,
            ..
        } = storage.request(&request, &storage.lifetime.token()).await?
        else {
            return Err(unavailable());
        };
        if self.writers.owner(&resource).is_none() {
            check_backup(&self.backups, kind_name, &document_id).await?;
        }
        self.grants.reserve(&request, Some(&document_id), intent)
    }

    pub(super) fn register_window(&self, id: u64, client: &Arc<ClientHost>) {
        self.hosts
            .lock()
            .unwrap()
            .windows
            .insert(id, Arc::downgrade(client));
    }

    pub(super) fn disconnect(&self, id: u64) {
        let mut hosts = self.hosts.lock().unwrap();
        hosts.windows.remove(&id);
        hosts.tasks.remove(&id);
        if hosts.storage.as_ref().is_some_and(|s| s.id == id)
            && let Some(storage) = hosts.storage.take()
        {
            storage.lifetime.cancel();
            self.grants.clear();
        }
    }

    pub(super) async fn route(
        &self,
        turn: &CanvasTurn,
        intent: &ArtifactIntent,
        operation: &AppHostOperation,
        context: &AppToolContext,
        cancellation: &CancellationToken,
    ) -> Result<Option<Value>, CoreError> {
        let ArtifactIntent::Bound {
            kind, binding_id, ..
        } = intent
        else {
            return Ok(None);
        };
        let Some(kind_name) = canvas_kind(*kind) else {
            return Ok(None);
        };
        if !matches!(
            operation,
            AppHostOperation::ReadBoundArtifact { .. }
                | AppHostOperation::EditBoundCanvas { .. }
                | AppHostOperation::ListDesignSystems { .. }
                | AppHostOperation::SearchArtifactAssets { .. }
        ) {
            return Ok(None);
        }
        if !intent.is_valid() {
            return Err(CoreError::Policy("Invalid canvas binding".into()));
        }
        if matches!(
            operation,
            AppHostOperation::ReadBoundArtifact { sheet: Some(_), .. }
        ) {
            return Err(CoreError::Policy("A canvas does not have sheets".into()));
        }
        let Some(storage) = self.hosts.lock().unwrap().storage.clone() else {
            if turn.native_only {
                return Err(unavailable());
            }
            return Ok(None);
        };
        let request = Request {
            session_id: context.session_id.clone(),
            thread_id: context.thread_id.clone(),
            turn_id: Some(context.turn_id.clone()),
            binding_id: binding_id.clone(),
            kind: *kind,
            action: Action::Locate {},
        };
        let location = storage.request(&request, cancellation).await?;
        let Reply::Located {
            ref resource,
            ref document_id,
            ..
        } = location
        else {
            // An ephemeral draft has no saved binding. Only its original window
            // can authorize it. Never turn a failed disk operation into a retry.
            if matches!(location, Reply::Unavailable {}) && !turn.native_only {
                return Ok(None);
            }
            return Err(conflict());
        };
        let selection = self.grants.selection(&request, document_id, intent)?;
        if let AppHostOperation::SearchArtifactAssets { query, offset } = operation {
            return selection.search(query, *offset).map(Some);
        }
        if let Some(owner) = self.writers.owner(resource) {
            let ArtifactWriter::Connection(id) = owner else {
                return Err(conflict());
            };
            let window = self
                .hosts
                .lock()
                .unwrap()
                .windows
                .get(&id)
                .and_then(Weak::upgrade)
                .ok_or_else(conflict)?;
            let response = window
                .request_async(
                    id,
                    host_requests::AppHostRequest,
                    &AppHostRequestParams {
                        session_id: context.session_id.clone(),
                        thread_id: context.thread_id.clone(),
                        turn_id: context.turn_id.clone(),
                        artifact: Some(intent.clone()),
                        operation: operation.clone(),
                    },
                    cancellation,
                )
                .await
                .map_err(host_error)?;
            if response.json.len() > 1_048_576 {
                return Err(CoreError::Execution(
                    "Application host response exceeds 1 MiB".into(),
                ));
            }
            let value: Value = serde_json::from_str(&response.json)
                .map_err(|e| CoreError::Execution(e.to_string()))?;
            if let Some(revision) = value["revision"].as_str() {
                turn.remember(resource, revision, response.artifact_file_revision);
            }
            return Ok(Some(value));
        }
        let lease = self
            .writers
            .claim_native(resource)
            .map_err(|_| unavailable())?
            .ok_or_else(conflict)?;
        let task = transaction::Task::new(storage, request, lease, location, kind_name, selection)?;
        task.run(turn, operation, context, &self.backups, cancellation)
            .await
            .map(Some)
    }
}

impl Storage {
    async fn request(
        &self,
        params: &Request,
        cancellation: &CancellationToken,
    ) -> Result<Reply, CoreError> {
        if self.lifetime.token().is_cancelled() {
            return Err(unavailable());
        }
        match self
            .client
            .upgrade()
            .ok_or_else(unavailable)?
            .request_async(
                self.id,
                host_requests::ArtifactStorageRequest,
                params,
                cancellation,
            )
            .await
            .map_err(host_error)?
        {
            Reply::Conflict {} => Err(conflict()),
            Reply::RecoveryRequired {} => Err(recovery_required()),
            result => Ok(result),
        }
    }
}

impl CanvasTurn {
    pub(crate) fn native() -> Self {
        Self {
            native_only: true,
            ..Self::default()
        }
    }

    fn remember(&self, resource: &str, revision: &str, disk: Option<String>) {
        // A draft or an older writer without a saved file revision can
        // still edit locally. It cannot transfer write authority to disk.
        *self.observed.lock().unwrap() = disk.map(|disk| Baseline {
            resource: resource.into(),
            revision: revision.into(),
            disk,
        });
    }

    fn check(&self, resource: &str, revision: &str, disk: &str) -> Result<(), CoreError> {
        if self.observed.lock().unwrap().as_ref().is_some_and(|entry| {
            entry.resource == resource && entry.revision == revision && entry.disk == disk
        }) {
            Ok(())
        } else {
            Err(conflict())
        }
    }
}
