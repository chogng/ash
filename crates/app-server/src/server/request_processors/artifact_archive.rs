//! Connection-scoped archive transfers. Only temporary files and existing
//! resource handles cross phases. The client still owns the final save dialog.
use super::{
    ArtifactCatalogRequestProcessor, ConnectionAuthority, ConnectionState, RpcError, decode,
    permission_required, result,
};
use crate::resource_store::{ResourceStore, SnapshotWriter};
use crate::server::resources_processor::resource_rpc_error;
use ash_app_server_protocol::protocol::artifact_catalog::{
    ArtifactArchiveParams as Request, ArtifactArchivePart as Part, ArtifactArchiveResult as Reply,
};
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::resources::ResourceMetadataResult;
use ash_artifact_catalog::archive;
use ash_async_utils::CancellationToken;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[cfg(test)]
#[path = "artifact_archive_tests.rs"]
mod tests;

const TTL: Duration = Duration::from_secs(300);
const CHUNK: usize = 192 * 1024;
const MAX_ACTIVE: usize = 4;

#[derive(Default)]
pub(super) struct Uploads {
    jobs: Mutex<HashMap<(u64, String), Input>>,
    reaping: AtomicBool,
}

struct Input {
    file: File,
    size: usize,
    offset: usize,
    parts: Option<Vec<archive::Part>>,
    touched: Instant,
}

enum Transfer {
    Reply(Reply),
    Output(Output),
}

struct Output {
    file: File,
    size: usize,
    revision: String,
    parts: Vec<Part>,
}

fn invalid() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::ArtifactCatalogInvalid)
}

fn unavailable() -> RpcError {
    RpcError::new(-32000, AppServerErrorName::ServerOverloaded)
}

impl Uploads {
    pub(super) fn disconnect(&self, owner: u64) {
        self.jobs.lock().unwrap().retain(|(id, _), _| *id != owner);
    }

    fn reap_idle(self: &Arc<Self>) {
        if self.reaping.swap(true, Ordering::AcqRel) {
            return;
        }
        let weak = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(TTL).await;
                let Some(jobs) = weak.upgrade() else { break };
                let mut active = jobs.jobs.lock().unwrap();
                active.retain(|_, input| input.touched.elapsed() < TTL);
                if active.is_empty() {
                    jobs.reaping.store(false, Ordering::Release);
                    break;
                }
            }
        });
    }

    fn start(
        &self,
        owner: u64,
        id: String,
        size: usize,
        parts: Option<Vec<Part>>,
    ) -> Result<Reply, RpcError> {
        if !(1..=128).contains(&id.len())
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || size == 0
            || size as u64 > archive::MAX_BYTES
        {
            return Err(invalid());
        }
        let parts = if let Some(parts) = parts {
            let entries = parts
                .into_iter()
                .map(|p| archive::Part {
                    path: p.path,
                    size: p.size as u64,
                })
                .collect::<Vec<_>>();
            archive::validate(&entries, size as u64).map_err(|_| invalid())?;
            Some(entries)
        } else {
            None
        };
        let file = tempfile::tempfile().map_err(|_| unavailable())?;
        let mut active = self.jobs.lock().unwrap();
        active.retain(|_, item| item.touched.elapsed() < TTL);
        let key = (owner, id);
        if active.len() >= MAX_ACTIVE || active.contains_key(&key) {
            return Err(unavailable());
        }
        active.insert(
            key,
            Input {
                file,
                size,
                parts,
                offset: 0,
                touched: Instant::now(),
            },
        );
        Ok(Reply::Input { offset: 0 })
    }

    fn append(
        &self,
        owner: u64,
        id: String,
        offset: usize,
        data: String,
    ) -> Result<Reply, RpcError> {
        if data.is_empty() || data.len() > CHUNK * 4 / 3 {
            return Err(invalid());
        }
        let bytes = STANDARD.decode(data).map_err(|_| invalid())?;
        let mut active = self.jobs.lock().unwrap();
        let key = (owner, id);
        let input = active.get_mut(&key).ok_or_else(invalid)?;
        if input.touched.elapsed() >= TTL
            || input.offset != offset
            || bytes.len() > input.size - offset
        {
            return Err(invalid());
        }
        if input.file.write_all(&bytes).is_err() {
            active.remove(&key);
            return Err(unavailable());
        }
        input.offset += bytes.len();
        input.touched = Instant::now();
        Ok(Reply::Input {
            offset: input.offset,
        })
    }

    fn finish(
        &self,
        owner: u64,
        id: String,
        cancellation: &CancellationToken,
    ) -> Result<Output, RpcError> {
        let mut input = self
            .jobs
            .lock()
            .unwrap()
            .remove(&(owner, id))
            .ok_or_else(invalid)?;
        if input.touched.elapsed() >= TTL || input.offset != input.size {
            return Err(invalid());
        }
        input.file.rewind().map_err(|_| unavailable())?;
        let mut file = tempfile::tempfile().map_err(|_| unavailable())?;
        let writer = SnapshotWriter {
            file: &mut file,
            cancellation,
        };
        let parts = if let Some(entries) = input.parts {
            archive::pack(input.file, input.size as u64, &entries, writer)
                .map_err(|_| invalid())?;
            vec![]
        } else {
            archive::unpack(input.file, writer)
                .map_err(|_| invalid())?
                .into_iter()
                .map(|p| Part {
                    path: p.path,
                    size: p.size as usize,
                })
                .collect()
        };
        file.rewind().map_err(|_| unavailable())?;
        let mut digest = Sha256::new();
        let mut size = 0;
        let mut buffer = vec![0; CHUNK];
        loop {
            if cancellation.is_cancelled() {
                return Err(invalid());
            }
            let count = file.read(&mut buffer).map_err(|_| unavailable())?;
            if count == 0 {
                break;
            }
            digest.update(&buffer[..count]);
            size += count;
        }
        Ok(Output {
            file,
            size,
            parts,
            revision: format!("{:x}", digest.finalize()),
        })
    }
}

impl ArtifactCatalogRequestProcessor {
    pub(in crate::server) async fn archive(
        &self,
        connection: &ConnectionState,
        params: &Value,
        resources: &Mutex<ResourceStore>,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        if connection.authority != ConnectionAuthority::ProductHost
            || self.store.is_none()
            || connection.is_closed()
        {
            return Err(permission_required());
        }
        let owner = connection.connection_id;
        let request: Request = decode(params)?;
        let jobs = self.archives.clone();
        let cancel = cancellation.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let reply = match request {
                Request::Pack {
                    job_id,
                    size,
                    parts,
                } => jobs.start(owner, job_id, size, Some(parts))?,
                Request::Unpack { job_id, size } => jobs.start(owner, job_id, size, None)?,
                Request::Append {
                    job_id,
                    offset,
                    data_base64,
                } => jobs.append(owner, job_id, offset, data_base64)?,
                Request::Release { job_id } => {
                    jobs.jobs.lock().unwrap().remove(&(owner, job_id));
                    Reply::Released {}
                }
                Request::Finish { job_id } => {
                    return jobs.finish(owner, job_id, &cancel).map(Transfer::Output);
                }
            };
            Ok(Transfer::Reply(reply))
        })
        .await
        .map_err(|_| unavailable())??;
        if connection.is_closed() {
            self.archives.disconnect(owner);
            return Err(permission_required());
        }
        match outcome {
            Transfer::Reply(reply) => {
                if matches!(reply, Reply::Input { offset: 0 }) {
                    self.archives.reap_idle();
                }
                result(&reply)
            }
            Transfer::Output(output) => {
                let resource = resources
                    .lock()
                    .map_err(|_| unavailable())?
                    .create_file_snapshot(
                        owner,
                        "application/octet-stream".into(),
                        output.file,
                        output.size,
                        &output.revision,
                        TTL,
                        true,
                    )
                    .map_err(resource_rpc_error)?;
                result(&Reply::Output {
                    resource: ResourceMetadataResult {
                        resource_id: resource.resource_id,
                        size: resource.size,
                        sha256: resource.sha256,
                        mime_type: resource.mime_type,
                    },
                    parts: output.parts,
                })
            }
        }
    }
}
