use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

use crate::Attachments;
use ash_protocol::AttachmentRef;
use ash_protocol::AudioMediaType;
use ash_protocol::ImageMediaType;

pub const MAX_ATTACHMENT_UPLOAD_CHUNK_BYTES: usize = 192 * 1024;
const MAX_CONCURRENT_ATTACHMENT_UPLOADS: usize = 16;
const MAX_ATTACHMENT_UPLOADS_PER_CONNECTION: usize = 4;
const MAX_BUFFERED_ATTACHMENT_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
const MAX_BUFFERED_ATTACHMENT_UPLOAD_BYTES_PER_CONNECTION: usize = 32 * 1024 * 1024;
const ATTACHMENT_UPLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// In-flight attachment bytes for one host. Owners release only their own unfinished uploads.
#[derive(Default)]
pub struct AttachmentUploads {
    state: Mutex<UploadState>,
}

#[derive(Default)]
struct UploadState {
    next_id: u64,
    uploads: BTreeMap<String, AttachmentUpload>,
}

#[derive(Clone, Copy, Debug)]
pub enum AttachmentUploadContent {
    Image { media_type: ImageMediaType },
    Audio { media_type: AudioMediaType },
}

#[derive(Debug)]
struct AttachmentUpload {
    owner_connection_id: u64,
    content: AttachmentUploadContent,
    expected_bytes: usize,
    bytes: Vec<u8>,
    last_activity: Instant,
}

impl AttachmentUploads {
    pub fn start(
        &self,
        owner_connection_id: u64,
        content: AttachmentUploadContent,
        expected_bytes: usize,
    ) -> Result<String, AttachmentUploadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| AttachmentUploadError::Unavailable)?;
        state.expire_stale();
        if expected_bytes == 0 || expected_bytes > attachment_store::MAX_ATTACHMENT_BYTES {
            return Err(AttachmentUploadError::InvalidSize);
        }
        if state.uploads.len() >= MAX_CONCURRENT_ATTACHMENT_UPLOADS
            || state
                .uploads
                .values()
                .filter(|upload| upload.owner_connection_id == owner_connection_id)
                .count()
                >= MAX_ATTACHMENT_UPLOADS_PER_CONNECTION
        {
            return Err(AttachmentUploadError::ResourceLimit);
        }
        state.next_id = state.next_id.saturating_add(1);
        let upload_id = format!("attachment-upload_{:016x}", state.next_id);
        state.uploads.insert(
            upload_id.clone(),
            AttachmentUpload {
                owner_connection_id,
                content,
                expected_bytes,
                bytes: Vec::new(),
                last_activity: Instant::now(),
            },
        );
        Ok(upload_id)
    }

    pub fn write(
        &self,
        owner_connection_id: u64,
        upload_id: &str,
        offset: usize,
        chunk: &[u8],
    ) -> Result<usize, AttachmentUploadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| AttachmentUploadError::Unavailable)?;
        state.expire_stale();
        let upload = state.upload_ref(owner_connection_id, upload_id)?;
        if chunk.is_empty()
            || chunk.len() > MAX_ATTACHMENT_UPLOAD_CHUNK_BYTES
            || offset != upload.bytes.len()
            || upload.bytes.len().saturating_add(chunk.len()) > upload.expected_bytes
        {
            return Err(AttachmentUploadError::InvalidChunk);
        }
        let total_buffered = state
            .uploads
            .values()
            .map(|upload| upload.bytes.len())
            .sum::<usize>();
        let owner_buffered = state
            .uploads
            .values()
            .filter(|upload| upload.owner_connection_id == owner_connection_id)
            .map(|upload| upload.bytes.len())
            .sum::<usize>();
        if total_buffered.saturating_add(chunk.len()) > MAX_BUFFERED_ATTACHMENT_UPLOAD_BYTES
            || owner_buffered.saturating_add(chunk.len())
                > MAX_BUFFERED_ATTACHMENT_UPLOAD_BYTES_PER_CONNECTION
        {
            return Err(AttachmentUploadError::ResourceLimit);
        }
        let upload = state.upload_mut(owner_connection_id, upload_id)?;
        upload.bytes.extend_from_slice(chunk);
        upload.last_activity = Instant::now();
        Ok(upload.bytes.len())
    }

    /// Remove the completed buffer under the lock, then validate and persist it outside the lock.
    pub fn finish(
        &self,
        owner_connection_id: u64,
        upload_id: &str,
        attachments: &Attachments,
    ) -> Result<AttachmentRef, AttachmentUploadError> {
        let upload = self.take_complete(owner_connection_id, upload_id)?;
        match upload.content {
            AttachmentUploadContent::Image { media_type } => attachments
                .import_bytes(upload.bytes, media_type)
                .map(AttachmentRef::Image),
            AttachmentUploadContent::Audio { media_type } => attachments
                .import_audio_bytes(upload.bytes, media_type)
                .map(AttachmentRef::Audio),
        }
        .map_err(|_| AttachmentUploadError::InvalidContent)
    }

    fn take_complete(
        &self,
        owner_connection_id: u64,
        upload_id: &str,
    ) -> Result<AttachmentUpload, AttachmentUploadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| AttachmentUploadError::Unavailable)?;
        state.expire_stale();
        let upload = state.upload_ref(owner_connection_id, upload_id)?;
        if upload.bytes.len() != upload.expected_bytes {
            return Err(AttachmentUploadError::Incomplete);
        }
        Ok(state
            .uploads
            .remove(upload_id)
            .expect("checked under the same lock"))
    }

    pub fn cancel(
        &self,
        owner_connection_id: u64,
        upload_id: &str,
    ) -> Result<(), AttachmentUploadError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| AttachmentUploadError::Unavailable)?;
        state.expire_stale();
        state.upload_ref(owner_connection_id, upload_id)?;
        state.uploads.remove(upload_id);
        Ok(())
    }

    pub fn release_owner(&self, owner_connection_id: u64) {
        if let Ok(mut state) = self.state.lock() {
            state
                .uploads
                .retain(|_, upload| upload.owner_connection_id != owner_connection_id);
        }
    }
}

impl UploadState {
    fn upload_ref(
        &self,
        owner_connection_id: u64,
        upload_id: &str,
    ) -> Result<&AttachmentUpload, AttachmentUploadError> {
        let upload = self
            .uploads
            .get(upload_id)
            .ok_or(AttachmentUploadError::NotFound)?;
        if upload.owner_connection_id != owner_connection_id {
            return Err(AttachmentUploadError::NotOwner);
        }
        Ok(upload)
    }

    fn upload_mut(
        &mut self,
        owner_connection_id: u64,
        upload_id: &str,
    ) -> Result<&mut AttachmentUpload, AttachmentUploadError> {
        let upload = self
            .uploads
            .get_mut(upload_id)
            .ok_or(AttachmentUploadError::NotFound)?;
        if upload.owner_connection_id != owner_connection_id {
            return Err(AttachmentUploadError::NotOwner);
        }
        Ok(upload)
    }

    fn expire_stale(&mut self) {
        let now = Instant::now();
        self.uploads.retain(|_, upload| {
            now.saturating_duration_since(upload.last_activity) < ATTACHMENT_UPLOAD_IDLE_TIMEOUT
        });
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttachmentUploadError {
    NotFound,
    NotOwner,
    InvalidSize,
    InvalidChunk,
    Incomplete,
    InvalidContent,
    Unavailable,
    ResourceLimit,
}

#[cfg(test)]
#[path = "uploads_tests.rs"]
mod tests;
