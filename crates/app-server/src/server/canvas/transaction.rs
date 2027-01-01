//! Native operations pin one generation through inspection, staging and
//! acknowledgement. Only the desktop file queue can publish a manifest.
use super::Action;
use super::CanvasTurn;
use super::Reply;
use super::Request;
use super::Storage;
use super::check_backup;
use super::conflict;
use super::unavailable;
use app_tools::AppToolContext;
use ash_app_server_protocol::protocol::app_tools::AppHostOperation;
use ash_app_server_protocol::protocol::artifact_catalog::ArtifactReleaseWriteParams;
use ash_app_server_protocol::protocol::registry::host_requests;
use ash_artifact_catalog::NativeLease;
use ash_async_utils::CancellationToken;
use ash_canvas_host::Mount;
use ash_canvas_host::digest;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

pub(super) struct Task {
    storage: Storage,
    request: Request,
    lease: NativeLease,
    resource: String,
    directory: String,
    document_id: String,
    mount: String,
    kind: &'static str,
    selection: super::grants::Selection,
}

impl Drop for Task {
    fn drop(&mut self) {
        self.lease.release();
        if let Some(client) = self.storage.client.upgrade() {
            let _ = client.send_cleanup(
                self.storage.id,
                host_requests::ArtifactStorageRelease,
                &ArtifactReleaseWriteParams {
                    resource: self.resource.clone(),
                    generation: self.lease.generation().into(),
                },
            );
        }
    }
}

struct Outcome {
    response: Value,
    revision: String,
    disk: String,
    publication: Option<Publication>,
}

struct Publication {
    mount: Mount,
    staging: ash_canvas_host::Staging,
    content: String,
    expected: String,
    manifest: String,
    collect: Vec<String>,
    operation: String,
    request: String,
}

pub(super) fn failed(e: ash_canvas_host::Error) -> CoreError {
    if matches!(e, ash_canvas_host::Error::Cancelled) {
        CoreError::Cancelled(e.to_string())
    } else {
        CoreError::Execution(e.to_string())
    }
}

pub(super) async fn blocking<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, CoreError> + Send + 'static,
) -> Result<T, CoreError> {
    tokio::task::spawn_blocking(run)
        .await
        .map_err(|_| CoreError::Execution("Canvas worker stopped".into()))?
}

impl Task {
    pub(super) fn new(
        storage: Storage,
        request: Request,
        lease: NativeLease,
        location: Reply,
        kind: &'static str,
        selection: super::grants::Selection,
    ) -> Result<Arc<Self>, CoreError> {
        let Reply::Located {
            resource,
            directory,
            document_id,
            mount,
        } = location
        else {
            return Err(unavailable());
        };
        Ok(Arc::new(Self {
            storage,
            request,
            lease,
            resource,
            directory,
            document_id,
            mount,
            kind,
            selection,
        }))
    }

    fn check(&self, cancellation: &CancellationToken) -> Result<(), CoreError> {
        self.selection.check()?;
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if self.storage.lifetime.token().is_cancelled() || !self.lease.is_current() {
            return Err(conflict());
        }
        Ok(())
    }

    async fn send(
        &self,
        action: Action,
        cancellation: &CancellationToken,
    ) -> Result<Reply, CoreError> {
        self.check(cancellation)?;
        self.storage
            .request(
                &Request {
                    action,
                    ..self.request.clone()
                },
                cancellation,
            )
            .await
    }

    pub(super) async fn reserve(
        &self,
        backups: &ash_state::SqliteBackupStore,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError> {
        let generation = self.lease.generation().to_owned();
        let reserve = Action::Reserve {
            document_id: self.document_id.clone(),
            mount: self.mount.clone(),
            generation: generation.clone(),
        };
        if !matches!(self.send(reserve, cancellation).await?, Reply::Reserved {}) {
            return Err(unavailable());
        }
        check_backup(backups, self.kind, &self.document_id).await?;
        Ok(())
    }

    pub(super) async fn run(
        self: Arc<Self>,
        turn: &CanvasTurn,
        operation: &AppHostOperation,
        context: &AppToolContext,
        backups: &ash_state::SqliteBackupStore,
        cancellation: &CancellationToken,
    ) -> Result<Value, CoreError> {
        self.reserve(backups, cancellation).await?;
        let operation_id = json!([
            context.session_id,
            context.thread_id,
            context.turn_id,
            context.call_id
        ])
        .to_string();
        let task = self.clone();
        let work = operation.clone();
        let observed = turn.clone();
        let cancelled = cancellation.clone();
        let result =
            blocking(move || task.prepare(&observed, &work, operation_id, &cancelled)).await?;
        check_backup(backups, self.kind, &self.document_id).await?;
        if let Some(publication) = result.publication {
            // Once dispatched, keep the writer alive until the desktop queue
            // has settled even if the tool's caller stops waiting.
            let task = self.clone();
            let disk = result.disk.clone();
            let cancellation = cancellation.clone();
            tokio::spawn(async move { task.publish(publication, disk, &cancellation).await })
                .await
                .map_err(|_| unavailable())??;
        } else {
            let location = self.send(Action::Locate {}, cancellation).await?;
            if !matches!(location, Reply::Located { document_id, resource, mount, directory }
                if document_id == self.document_id && resource == self.resource && mount == self.mount && directory == self.directory)
            {
                return Err(unavailable());
            }
        }
        if result.response.get("revision").is_some() {
            turn.remember(&self.resource, &result.revision, Some(result.disk));
        }
        Ok(result.response)
    }

    async fn publish(
        &self,
        publication: Publication,
        disk: String,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError> {
        let generation = self.lease.generation().to_owned();
        let Publication {
            mount,
            mut staging,
            content,
            expected,
            manifest,
            collect,
            operation,
            request,
        } = publication;
        let publish = Action::Publish {
            document_id: self.document_id.clone(),
            generation,
            expected_revision: expected,
            manifest,
            collect,
        };
        self.check(cancellation)?;
        staging.publishing();
        let reply = self.send(publish, cancellation).await;
        let acknowledged = matches!(&reply, Ok(Reply::Published { revision }) if revision == &disk);
        if !acknowledged {
            // A cancelled reverse request can return before its queued
            // manifest write. A lookup on the same queue is a read barrier.
            if self
                .storage
                .request(&self.request, &self.storage.lifetime.token())
                .await
                .is_ok()
            {
                staging.rejected_after_barrier();
            }
        }
        // The publication can race cancellation or a broken reply. Reconcile
        // the receipt before reporting an error. Never replay the command.
        blocking(move || {
            let _staging = staging;
            if !acknowledged && mount.recover(&operation, &request).ok().flatten().is_none() {
                return Err(reply.err().unwrap_or_else(conflict));
            }
            if let Err(error) = mount.archive_saved(&content) {
                log::warn!("Failed to archive saved canvas version: {error}");
            }
            Ok(())
        })
        .await
    }

    fn prepare(
        &self,
        turn: &CanvasTurn,
        operation: &AppHostOperation,
        operation_id: String,
        cancellation: &CancellationToken,
    ) -> Result<Outcome, CoreError> {
        self.check(cancellation)?;
        let mount = Mount::open(Path::new(&self.directory), self.kind, &self.document_id)
            .map_err(failed)?;
        let stopped =
            || cancellation.is_cancelled() || self.storage.lifetime.token().is_cancelled();
        let mut document = mount.load(stopped).map_err(failed)?;
        let disk = document.disk_revision().to_owned();
        let kind = self.kind;
        let title = document.name().to_owned();
        let outcome = match operation {
            AppHostOperation::ListDesignSystems { offset } => {
                let response = document
                    .systems(*offset as usize, &self.selection.libraries())
                    .map_err(failed)?;
                Outcome {
                    response,
                    revision: document.revision(),
                    disk,
                    publication: None,
                }
            }
            AppHostOperation::ReadBoundArtifact { object_id, .. } => {
                let view = document.inspect(object_id.as_deref()).map_err(failed)?;
                let revision = view.revision;
                Outcome {
                    response: json!({ "kind":kind, "title":title, "revision":revision,
                    "content":view.content, "format":view.format }),
                    revision,
                    disk,
                    publication: None,
                }
            }
            AppHostOperation::EditBoundCanvas { revision, edits } => {
                let request = json!([self.request.binding_id, revision, edits]).to_string();
                if let Some(response) = mount.recover(&operation_id, &request).map_err(failed)? {
                    let revision = document.revision();
                    if response["revision"] != revision {
                        return Err(conflict());
                    }
                    let _ = mount.archive_saved(&document.content());
                    return Ok(Outcome {
                        response,
                        revision,
                        disk,
                        publication: None,
                    });
                }
                turn.check(&self.resource, revision, &disk)?;
                let before = document.content();
                let edits = json!(edits);
                let mut media = Default::default();
                let images = self.selection.images(&edits, &mut media)?;
                let resources = document
                    .resources_for_edit(&edits, &self.selection.libraries())
                    .map_err(failed)?;
                let changed = document
                    .edit(revision, &edits, &images, resources)
                    .map_err(failed)?;
                let revision = document.revision();
                let response =
                    json!({ "saved":true, "kind":kind, "title":title, "revision":revision });
                if !changed {
                    return Ok(Outcome {
                        response,
                        revision,
                        disk,
                        publication: None,
                    });
                }
                self.check(cancellation)?;
                let plan = document.plan().map_err(failed)?;
                let mut staging = mount
                    .stage(&document, &plan, &media, stopped)
                    .map_err(failed)?;
                self.check(cancellation)?;
                mount.archive_before(&before).map_err(failed)?;
                staging
                    .record(&operation_id, &request, &plan, &response)
                    .map_err(failed)?;
                let publication = Publication {
                    mount,
                    staging,
                    content: document.content(),
                    expected: disk,
                    manifest: plan.manifest,
                    collect: plan.collect,
                    operation: operation_id,
                    request,
                };
                return Ok(Outcome {
                    response,
                    revision,
                    disk: digest(&publication.manifest),
                    publication: Some(publication),
                });
            }
            _ => return Err(unavailable()),
        };
        if mount.disk_revision().map_err(failed)? != outcome.disk {
            return Err(conflict());
        }
        Ok(outcome)
    }
}
