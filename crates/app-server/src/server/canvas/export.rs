//! Render an exact snapshot. Output authority comes from the turn's local
//! directory grant and is rechecked by the filesystem on create-only publication.
use super::Action;
use super::CanvasRuntime;
use super::CanvasTurn;
use super::Reply;
use super::Request;
use super::canvas_kind;
use super::conflict;
use super::transaction::Task;
use super::transaction::blocking;
use super::transaction::failed;
use super::unavailable;
use app_tools::AppToolContext;
use ash_app_server_protocol::protocol::app_tools::AppHostOperation;
use ash_artifact_catalog::ArtifactWriter;
use ash_async_utils::CancellationToken;
use ash_canvas_host::Mount;
use ash_canvas_host::digest;
use ash_file_system::FileSystem;
use ash_file_system::FileWriteCondition;
use ash_file_system::FileWriteMode;
use ash_file_system::LocalFileSystem;
use ash_protocol::ArtifactIntent;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

pub(in crate::server) struct Export {
    pub(in crate::server) revision: String,
    pub(in crate::server) filename: String,
    pub(in crate::server) frame: Option<String>,
    pub(in crate::server) scale: f64,
    pub(in crate::server) authorization: ash_file_access::Authorization,
}

impl CanvasRuntime {
    pub(in crate::server) async fn export(
        &self,
        turn: &CanvasTurn,
        intent: &ArtifactIntent,
        context: &AppToolContext,
        output: Export,
        cancellation: &CancellationToken,
    ) -> Result<Value, CoreError> {
        let ArtifactIntent::Bound {
            kind, binding_id, ..
        } = intent
        else {
            return Err(unavailable());
        };
        let mode = canvas_kind(*kind).ok_or_else(unavailable)?;
        let storage = self
            .hosts
            .lock()
            .unwrap()
            .storage
            .clone()
            .ok_or_else(unavailable)?;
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
            resource,
            directory,
            document_id,
            ..
        } = location.clone()
        else {
            return Err(unavailable());
        };
        let selection = self.grants.selection(&request, &document_id, intent)?;
        let writer = self.writers.owner(&resource);
        let _task = match writer {
            Some(ArtifactWriter::Native) => return Err(conflict()),
            Some(ArtifactWriter::Connection(_)) => {
                // Refuse a stale disk export while a window owns dirty state. The
                // current window and the pinned disk snapshot must both agree.
                let read = AppHostOperation::ReadBoundArtifact {
                    object_id: None,
                    sheet: None,
                };
                let snapshot = self
                    .route(&CanvasTurn::native(), intent, &read, context, cancellation)
                    .await?
                    .ok_or_else(conflict)?;
                if snapshot["revision"] != output.revision {
                    return Err(conflict());
                }
                None
            }
            None => {
                let lease = self
                    .writers
                    .claim_native(&resource)
                    .map_err(|_| unavailable())?
                    .ok_or_else(conflict)?;
                let task = Task::new(
                    storage.clone(),
                    request.clone(),
                    lease,
                    location.clone(),
                    mode,
                    selection.clone(),
                )?;
                task.reserve(&self.backups, cancellation).await?;
                Some(task)
            }
        };
        let Export {
            revision,
            filename,
            frame,
            scale,
            authorization,
        } = output;
        let archive = filename.ends_with(".ash");
        let observed = turn.clone();
        let expected = revision.clone();
        let lifetime = storage.lifetime.token();
        let token = cancellation.clone();
        let (bytes, hash) = blocking(move || {
            let mount = Mount::open(Path::new(&directory), mode, &document_id).map_err(failed)?;
            let doc = mount
                .load(|| token.is_cancelled() || lifetime.is_cancelled())
                .map_err(failed)?;
            observed.check(&resource, &expected, doc.disk_revision())?;
            doc.check_revision(&expected).map_err(failed)?;
            let bytes = if archive {
                doc.archive(&mount)
            } else {
                doc.png(&mount, frame.as_deref(), scale)
            }
            .map_err(failed)?;
            if mount.disk_revision().map_err(failed)? != doc.disk_revision() {
                return Err(conflict());
            }
            let hash = digest(&bytes);
            Ok((bytes, hash))
        })
        .await?;
        if storage.request(&request, cancellation).await? != location
            || storage.lifetime.token().is_cancelled()
        {
            return Err(conflict());
        }
        selection.check()?;
        let size = bytes.len();
        let files = Arc::new(LocalFileSystem::from_authorization(authorization));
        files
            .write_file_with_condition_async(
                filename.clone().into(),
                bytes,
                ash_file_system::MAX_FILE_TRANSFER_BYTES,
                FileWriteCondition::Options {
                    mode: FileWriteMode::Create,
                    expected_revision: None,
                },
                cancellation.clone(),
            )
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        Ok(json!({ "filename": filename, "bytes":size, "sha256":hash, "revision":revision }))
    }
}
