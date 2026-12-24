//! Materializes a renderer's immutable context before it enters durable Turn or queue state.

use crate::client_host::ClientHost;
use crate::client_host::ClientHostError;
use ash_app_server_protocol::protocol::host_resource::HostResourceReadParams;
use ash_app_server_protocol::protocol::host_resource::HostResourceReadResult;
use ash_app_server_protocol::protocol::host_resource::HostResourceRef;
use ash_app_server_protocol::protocol::host_resource::HostResourceReleaseParams;
use ash_app_server_protocol::protocol::registry::host_requests;
use ash_async_utils::CancellationSource;
use base64::Engine;
use sha2::Digest;
use sha2::Sha256;
use std::time::Duration;
use std::time::Instant;

const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 256 * 1024;

pub(crate) async fn read_context(
    host: &ClientHost,
    owner: u64,
    resource: &HostResourceRef,
) -> Result<String, ClientHostError> {
    read_context_with_timeout(host, owner, resource, Duration::from_secs(30)).await
}

async fn read_context_with_timeout(
    host: &ClientHost,
    owner: u64,
    resource: &HostResourceRef,
    timeout: Duration,
) -> Result<String, ClientHostError> {
    // A slow peer gets one admission budget, not a new timeout for every chunk.
    let deadline = Instant::now() + timeout;
    let cancellation = CancellationSource::new();
    let mut lease = SnapshotLease {
        host,
        owner,
        release: (!resource.handle.is_empty() && resource.handle.len() <= 128).then(|| {
            HostResourceReleaseParams {
                handle: resource.handle.clone(),
            }
        }),
    };
    let token = &cancellation.token();
    let result = materialize(resource, |offset, max_bytes| async move {
        host.request_with_timeout_async(
            owner,
            host_requests::HostResourceRead,
            &HostResourceReadParams {
                handle: resource.handle.clone(),
                offset,
                max_bytes,
            },
            token,
            deadline.saturating_duration_since(Instant::now()),
        )
        .await
    })
    .await;
    // Cleanup always addresses the same connection, even after a corrupt chunk or failed read.
    // A closed connection already owns teardown; never reroute a handle to a replacement.
    let Some(params) = lease.release.take() else {
        return result;
    };
    let release = host
        .request_with_timeout_async(
            owner,
            host_requests::HostResourceRelease,
            &params,
            token,
            deadline.saturating_duration_since(Instant::now()),
        )
        .await;
    match result {
        Ok(content) => release.map(|()| content),
        Err(error) => Err(error),
    }
}

// A cancelled admission can disappear mid-chunk. Drop forwards cleanup to the
// same connection without waiting. Normal admission awaits the acknowledgement.
struct SnapshotLease<'a> {
    host: &'a ClientHost,
    owner: u64,
    release: Option<HostResourceReleaseParams>,
}

impl Drop for SnapshotLease<'_> {
    fn drop(&mut self) {
        if let Some(params) = self.release.take() {
            let _ = self
                .host
                .send_cleanup(self.owner, host_requests::HostResourceRelease, &params);
        }
    }
}

async fn materialize<F: Future<Output = Result<HostResourceReadResult, ClientHostError>> + Send>(
    resource: &HostResourceRef,
    mut read: impl FnMut(usize, usize) -> F,
) -> Result<String, ClientHostError> {
    let invalid = || ClientHostError::Failed("Invalid renderer context snapshot".into());
    if resource.handle.is_empty()
        || resource.handle.len() > 128
        || !(1..=MAX_SNAPSHOT_BYTES).contains(&resource.byte_length)
        || resource.sha256.len() != 71
    {
        return Err(invalid());
    }
    let mut bytes = Vec::with_capacity(resource.byte_length);
    while bytes.len() < resource.byte_length {
        let offset = bytes.len();
        let maximum = MAX_CHUNK_BYTES.min(resource.byte_length - offset);
        let chunk = read(offset, maximum).await?;
        if chunk.handle != resource.handle
            || chunk.offset != offset
            || chunk.data_base64.len() > MAX_CHUNK_BYTES.div_ceil(3) * 4
        {
            return Err(invalid());
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&chunk.data_base64)
            .map_err(|_| invalid())?;
        if decoded.is_empty()
            || decoded.len() > maximum
            || chunk.decoded_length != decoded.len()
            || chunk.eof != (offset + decoded.len() == resource.byte_length)
        {
            return Err(invalid());
        }
        bytes.extend_from_slice(&decoded);
    }
    if format!("sha256:{:x}", Sha256::digest(&bytes)) != resource.sha256 {
        return Err(invalid());
    }
    String::from_utf8(bytes).map_err(|_| invalid())
}

#[cfg(test)]
#[path = "host_resource_host_tests.rs"]
mod tests;
