//! Request-independent, bounded state for a single authorized Git preview scope.
//! No credentials, running Git processes, pack mappings or worktree snapshots are retained.

use crate::GitClient;
use crate::GitPreviewDelta;
use crate::GitRepository;
use crate::GitRepositoryKind;
use crate::GitResult;
use gix_hash::ObjectId;
use gix_object::FindExt;
use gix_object::Kind;
use gix_odb::HeaderExt;
use sha2::Digest;
use sha2::Sha256;
use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;

const BLOB_BYTES: usize = 2 * 1024 * 1024;
const EDIT_BYTES: usize = 1024 * 1024;
const MAX_ENTRIES: usize = 128;

struct Entry<K, V> {
    key: K,
    value: Arc<V>,
    bytes: usize,
}

struct Lru<K, V, const LIMIT: usize> {
    items: VecDeque<Entry<K, V>>,
    bytes: usize,
}

impl<K, V, const LIMIT: usize> Default for Lru<K, V, LIMIT> {
    fn default() -> Self {
        Self {
            items: VecDeque::new(),
            bytes: 0,
        }
    }
}

impl<K: Eq, V, const LIMIT: usize> Lru<K, V, LIMIT> {
    fn get(&mut self, key: &K) -> Option<Arc<V>> {
        let position = self.items.iter().position(|item| item.key == *key)?;
        let item = self.items.remove(position)?;
        let value = Arc::clone(&item.value);
        self.items.push_back(item);
        Some(value)
    }

    fn insert(&mut self, key: K, value: Arc<V>, bytes: usize) {
        if bytes > LIMIT || self.get(&key).is_some() {
            return;
        }
        while self.items.len() >= MAX_ENTRIES || self.bytes + bytes > LIMIT {
            let Some(old) = self.items.pop_front() else {
                break;
            };
            self.bytes -= old.bytes;
        }
        self.bytes += bytes;
        self.items.push_back(Entry { key, value, bytes });
    }
}

/// Fingerprint of the mutable Git inputs to an ordinary checkout preview.
/// Events can arrive after a request, especially immediately after staging.
#[derive(PartialEq, Eq)]
pub struct GitPreviewVersion {
    index: crate::working_copy::IndexVersion,
    metadata: [u8; 32],
}

impl GitPreviewVersion {
    pub fn capture(root: &Path) -> Option<Self> {
        let git = root.join(".git");
        if !git.symlink_metadata().ok()?.is_dir()
            || [
                "commondir",
                "reftable",
                "index.lock",
                "HEAD.lock",
                "config.worktree",
            ]
            .iter()
            .any(|name| git.join(name).try_exists().unwrap_or(true))
            || [
                "GIT_INDEX_FILE",
                "GIT_DIR",
                "GIT_WORK_TREE",
                "GIT_COMMON_DIR",
            ]
            .iter()
            .any(|name| std::env::var_os(name).is_some())
        {
            return None;
        }
        let index = crate::working_copy::index_version_at(&git, &git)?;
        let mut digest = Sha256::new();
        let mut record = |path: &Path| -> Option<Vec<u8>> {
            let mut bytes = Vec::new();
            match path.symlink_metadata() {
                Ok(meta) if meta.is_file() => {
                    fs::File::open(path)
                        .ok()?
                        .take(65537)
                        .read_to_end(&mut bytes)
                        .ok()?;
                    if bytes.len() > 65536 {
                        return None;
                    }
                    digest.update(bytes.len().to_le_bytes());
                    digest.update(&bytes);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    digest.update(usize::MAX.to_le_bytes())
                }
                _ => return None,
            }
            Some(bytes)
        };
        let head = record(&git.join("HEAD"))?;
        let head = std::str::from_utf8(&head).ok()?.trim_end();
        if let Some(name) = head.strip_prefix("ref: refs/heads/") {
            let mut branch = git.join("refs/heads");
            for component in name.split('/') {
                if component.is_empty()
                    || matches!(component, "." | "..")
                    || component.contains(['\\', ':'])
                {
                    return None;
                }
                branch.push(component);
            }
            record(&branch)?;
        } else if !matches!(head.len(), 40 | 64) || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        for name in ["config", "info/exclude", "info/attributes"] {
            record(&git.join(name))?;
        }
        Some(Self {
            index,
            metadata: digest.finalize().into(),
        })
    }
}

/// One preview scope. Callers recheck authorization and load current status on every request.
#[derive(Default)]
pub struct GitPreviewStore {
    repository: Mutex<Option<GitRepository>>,
    blobs: Mutex<Lru<ObjectId, Vec<u8>, BLOB_BYTES>>,
    edits: Mutex<Lru<[u8; 32], GitPreviewDelta, EDIT_BYTES>>,
}

impl GitPreviewStore {
    /// Only reuse a simple checkout whose metadata directory remains directly underneath
    /// the requested root. Gitfiles, linked worktrees and enclosing repos are rediscovered.
    pub async fn repository(&self, client: &GitClient, root: &Path) -> GitResult<GitRepository> {
        let cached = self
            .repository
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        if let Some(repository) = cached
            && client.uses_system_executable()
            && repository.worktree_root() == root
            && repository.git_dir() == root.join(".git")
            && repository
                .git_dir()
                .symlink_metadata()
                .is_ok_and(|meta| meta.is_dir())
            && !repository
                .git_dir()
                .join("commondir")
                .try_exists()
                .unwrap_or(true)
            && repository.git_dir().join("HEAD").is_file()
        {
            return Ok(repository);
        }
        let repository = client.open_repository(root).await?;
        if client.uses_system_executable() && repository.kind() == GitRepositoryKind::Standard {
            *self
                .repository
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(repository.clone());
        }
        Ok(repository)
    }

    /// Use both exact byte strings, including line endings. No path, timestamp or
    /// mutable revision name is sufficient to prove a cached alignment still holds.
    pub fn delta(&self, before: &str, after: &str) -> Option<Arc<GitPreviewDelta>> {
        let baseline_id = GitPreviewDelta::baseline_id(before);
        let key: [u8; 32] = Sha256::new()
            .chain_update(baseline_id.as_bytes())
            .chain_update(after.as_bytes())
            .finalize()
            .into();
        let previous = {
            let mut edits = self
                .edits
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(hit) = edits.get(&key) {
                return Some(hit);
            }
            edits
                .items
                .iter()
                .rev()
                .find(|item| item.value.baseline_id == baseline_id)
                .map(|item| Arc::clone(&item.value))
        };
        let value = Arc::new(
            previous
                .and_then(|delta| delta.refresh(before, after))
                .or_else(|| GitPreviewDelta::for_baseline(baseline_id, before, after))?,
        );
        let bytes = size_of::<GitPreviewDelta>()
            + value.baseline_id.capacity()
            + value.edits.capacity() * size_of::<crate::GitPreviewEdit>()
            + value
                .edits
                .iter()
                .map(|edit| edit.replacement.as_ref().map_or(0, String::capacity))
                .sum::<usize>();
        self.edits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(key, Arc::clone(&value), bytes);
        Some(value)
    }

    /// Only full object names from the scoped porcelain response reach the ODB.
    /// Drop the handle (and any mapped packs) before returning to the event loop.
    pub(crate) fn read_blobs(
        &self,
        repository: &GitRepository,
        ids: &[ObjectId],
        limit: usize,
        mut budget: usize,
    ) -> Option<Vec<Arc<Vec<u8>>>> {
        let hash = ids.first()?.kind();
        if !direct_objects_allowed(repository) {
            return None;
        }
        let mut odb = None;
        let mut blobs = Vec::with_capacity(ids.len());
        for id in ids {
            let hit = self
                .blobs
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(id);
            let bytes = if let Some(hit) = hit {
                hit
            } else {
                if odb.is_none() {
                    odb = Some(
                        gix_odb::at_opts(
                            repository.common_dir().join("objects"),
                            hash,
                            None,
                            gix_odb::store::init::Options {
                                alloc_limit_bytes: Some(8 * 1024 * 1024),
                                ..Default::default()
                            },
                        )
                        .ok()?,
                    );
                }
                let store = odb.as_ref()?;
                let header = store.header(id).ok()?;
                if header.kind() != Kind::Blob || header.size() > limit.min(budget) as u64 {
                    return None;
                }
                let mut buffer = Vec::new();
                let object = store.find(id, &mut buffer).ok()?;
                if object.kind != Kind::Blob || object.data.len() as u64 != header.size() {
                    return None;
                }
                object.verify_checksum(id).ok()?;
                let bytes = Arc::new(buffer);
                self.blobs
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(*id, Arc::clone(&bytes), bytes.capacity());
                bytes
            };
            if bytes.len() > limit {
                return None;
            }
            budget = budget.checked_sub(bytes.len())?;
            blobs.push(bytes);
        }
        Some(blobs)
    }
}

fn direct_objects_allowed(repository: &GitRepository) -> bool {
    let common = repository.common_dir();
    if [
        "GIT_REPLACE_REF_BASE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some())
        || ["refs/replace", "reftable"]
            .iter()
            .any(|path| common.join(path).try_exists().unwrap_or(true))
    {
        return false;
    }
    match fs::File::open(common.join("packed-refs")) {
        Ok(file) => {
            // Bail out conservatively for huge packed ref tables.
            let mut data = Vec::new();
            let limit = 1024 * 1024;
            file.take(limit + 1).read_to_end(&mut data).is_ok()
                && data.len() <= limit as usize
                && !data
                    .windows(b"refs/replace/".len())
                    .any(|s| s == b"refs/replace/")
        }
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

#[cfg(test)]
#[path = "preview_store_tests.rs"]
mod tests;
