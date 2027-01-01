//! Capability-scoped package I/O. The mount is supplied by the desktop
//! storage owner. No model argument can provide a filesystem path.
use std::io::ErrorKind;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use cap_fs_ext::DirExt;
use cap_fs_ext::FollowSymlinks;
use cap_fs_ext::OpenOptionsFollowExt;
use cap_std::ambient_authority;
use cap_std::fs::Dir;
use cap_std::fs::OpenOptions;
use serde_json::Value;
use serde_json::json;

use crate::Document;
use crate::Error;
use crate::Plan;
use crate::Result;
use crate::digest;
use crate::package;
use crate::valid_digest;
use crate::valid_id;
use crate::valid_kind;

pub(super) const MEDIA_LIMIT: usize = 512 * 1024 * 1024;

pub struct Mount {
    home: Dir,
    directory: Dir,
    kind: String,
    id: String,
}

fn child(dir: &Dir, name: &str) -> Result<Dir> {
    match dir.create_dir(name) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    Ok(dir.open_dir_nofollow(name)?)
}

fn read(dir: &Dir, name: &str, max: usize) -> Result<Vec<u8>> {
    let file = dir.open_with(
        name,
        OpenOptions::new().read(true).follow(FollowSymlinks::No),
    )?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > max as u64 {
        return Err(Error::Invalid);
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max || bytes.len() as u64 != meta.len() {
        return Err(Error::Invalid);
    }
    Ok(bytes)
}

fn immutable(dir: &Dir, name: &str, bytes: &[u8]) -> Result<bool> {
    // Link a fully flushed sibling. A reader never sees a half-written block.
    let tmp = format!(".{}.tmp", uuid::Uuid::new_v4());
    let mut file = dir.open_with(
        &tmp,
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No),
    )?;
    let result = (|| -> Result<bool> {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        match dir.hard_link(&tmp, dir, name) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                if read(dir, name, bytes.len())? != bytes {
                    return Err(Error::Conflict);
                }
                Ok(false)
            }
            Err(e) => Err(e.into()),
        }
    })();
    let _ = dir.remove_file(tmp);
    result
}

/// Records only immutable objects linked by this attempt. Shared objects are
/// never rolled back. Once publication may be in the queue, cleanup is unsafe
/// until a barrier and the previous manifest both confirm that it lost.
#[must_use]
pub struct Staging {
    directory: Dir,
    expected: String,
    created: Vec<Created>,
    pending: bool,
}

struct Created {
    folder: &'static str,
    name: String,
    hash: String,
    size: usize,
}

impl Staging {
    fn install(&mut self, folder: &'static str, dir: &Dir, key: &str, bytes: &[u8]) -> Result<()> {
        if immutable(dir, key, bytes)? {
            self.created.push(Created {
                folder,
                name: key.into(),
                size: bytes.len(),
                hash: if folder == "receipts" {
                    digest(bytes)
                } else {
                    key.into()
                },
            });
        }
        Ok(())
    }

    /// Fence cleanup before submitting a conditional write to the desktop.
    pub fn publishing(&mut self) {
        self.pending = true;
    }

    pub fn rejected_after_barrier(&mut self) {
        self.pending = false;
    }

    /// Only the resulting manifest can confirm a receipt after a lost reply.
    pub fn record(
        &mut self,
        operation: &str,
        request: &str,
        plan: &Plan,
        result: &Value,
    ) -> Result<()> {
        let receipts = child(&self.directory, "receipts")?;
        let record =
            json!({"request":digest(request),"manifest":digest(&plan.manifest),"result":result})
                .to_string();
        self.install("receipts", &receipts, &digest(operation), record.as_bytes())
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.pending
            || self.created.is_empty()
            || !read(&self.directory, "manifest.json", package::LIMIT)
                .is_ok_and(|bytes| digest(bytes) == self.expected)
        {
            return;
        }
        for item in self.created.iter().rev() {
            if let Ok(dir) = self.directory.open_dir_nofollow(item.folder)
                && read(&dir, &item.name, item.size).is_ok_and(|bytes| digest(bytes) == item.hash)
            {
                let _ = dir.remove_file(&item.name);
            }
        }
    }
}

impl Mount {
    pub fn open(home: &Path, kind: &str, id: &str) -> Result<Self> {
        if !home.is_absolute() || !valid_kind(kind) || !valid_id(id) {
            return Err(Error::Invalid);
        }
        let home = Dir::open_ambient_dir(home, ambient_authority())?;
        let directory = home
            .open_dir_nofollow(kind)
            .and_then(|d| d.open_dir_nofollow(id))
            .map_err(|_| Error::Unavailable)?;
        Ok(Self {
            home,
            directory,
            kind: kind.into(),
            id: id.into(),
        })
    }

    pub fn resource(&self) -> String {
        format!("ash-artifacts:/{}/{}", self.kind, self.id)
    }

    pub fn disk_revision(&self) -> Result<String> {
        Ok(digest(read(
            &self.directory,
            "manifest.json",
            package::LIMIT,
        )?))
    }

    pub fn load(&self, cancelled: impl Fn() -> bool) -> Result<Document> {
        let manifest = read(&self.directory, "manifest.json", package::LIMIT)?;
        let mut blocks = None;
        let doc = package::decode(&self.kind, &self.id, &manifest, false, |digest, size| {
            if cancelled() {
                return Err(Error::Cancelled);
            }
            if blocks.is_none() {
                blocks = Some(self.directory.open_dir_nofollow("blocks")?);
            }
            read(blocks.as_ref().ok_or(Error::Invalid)?, digest, size)
        })?;
        if cancelled() {
            return Err(Error::Cancelled);
        }
        if self.disk_revision()? != doc.disk_revision {
            return Err(Error::Conflict);
        }
        Ok(doc)
    }

    pub(super) fn media(&self, key: &str) -> Result<Vec<u8>> {
        if !valid_digest(key) {
            return Err(Error::Media);
        }
        let bytes = read(
            &self.directory.open_dir_nofollow("assets")?,
            key,
            MEDIA_LIMIT,
        )?;
        if digest(&bytes) != key {
            return Err(Error::Media);
        }
        Ok(bytes)
    }

    pub fn stage(
        &self,
        doc: &Document,
        plan: &Plan,
        media: &std::collections::BTreeMap<String, Vec<u8>>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Staging> {
        if doc.resource != self.resource() || doc.disk_revision != self.disk_revision()? {
            return Err(Error::Conflict);
        }
        let mut stage = Staging {
            directory: self.directory.try_clone()?,
            expected: doc.disk_revision.clone(),
            created: Vec::new(),
            pending: false,
        };
        let blocks = child(&self.directory, "blocks")?;
        for (key, data) in &plan.blocks {
            if cancelled() {
                return Err(Error::Cancelled);
            }
            if digest(data) != *key {
                return Err(Error::Invalid);
            }
            stage.install("blocks", &blocks, key, data)?;
        }
        for key in doc.media_keys()? {
            if cancelled() {
                return Err(Error::Cancelled);
            }
            if let Some(bytes) = media.get(&key) {
                if bytes.len() > MEDIA_LIMIT || digest(bytes) != key {
                    return Err(Error::Media);
                }
                stage.install("assets", &child(&self.directory, "assets")?, &key, bytes)?;
            } else {
                self.media(&key)?;
            }
        }
        Ok(stage)
    }

    fn archive(&self, content: &str, origin: &str) -> Result<()> {
        let directory = child(&child(&self.home, "history")?, &digest(self.resource()))?;
        let hash = digest(content);
        let mut last = 0;
        let mut latest = None;
        for entry in directory.entries()? {
            let entry = entry?;
            let Some(name) = entry.file_name().into_string().ok() else {
                continue;
            };
            let Some(stem) = name.strip_suffix(".txt") else {
                continue;
            };
            let mut parts = stem.split('-');
            let (Some(time), Some(source), Some(key), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if time.len() != 13
                || !valid_digest(key)
                || !matches!(
                    source,
                    "published" | "before" | "chat" | "restore" | "manual"
                )
            {
                continue;
            }
            if let Ok(value) = time.parse::<u64>()
                && value > last
            {
                last = value;
                latest = Some((key == hash, name));
            }
        }
        if let Some((true, name)) = latest
            && read(&directory, &name, content.len()).is_ok_and(|data| data == content.as_bytes())
        {
            return Ok(());
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Invalid)?
            .as_millis() as u64;
        immutable(
            &directory,
            &format!("{}-{origin}-{hash}.txt", now.max(last + 1)),
            content.as_bytes(),
        )
        .map(|_| ())
    }

    pub fn archive_before(&self, content: &str) -> Result<()> {
        self.archive(content, "before")
    }

    pub fn archive_saved(&self, content: &str) -> Result<()> {
        self.archive(content, "chat")
    }

    pub fn recover(&self, operation: &str, request: &str) -> Result<Option<Value>> {
        let data = self
            .directory
            .open_dir_nofollow("receipts")
            .map_err(Error::from)
            .and_then(|dir| read(&dir, &digest(operation), 64 * 1024));
        let bytes = match data {
            Ok(bytes) => bytes,
            Err(Error::Storage(e)) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let receipt: Value = serde_json::from_slice(&bytes)?;
        if receipt["request"] != digest(request)
            || receipt["manifest"] != self.disk_revision()?
            || receipt["result"]["saved"] != true
        {
            return Err(Error::Conflict);
        }
        Ok(Some(receipt["result"].clone()))
    }
}

impl Document {
    pub(super) fn media_keys(&self) -> Result<std::collections::BTreeSet<String>> {
        let mut keys = std::collections::BTreeSet::new();
        for asset in self.store.checkpoint().manifest()["assets"]
            .as_object()
            .ok_or(Error::Invalid)?
            .values()
        {
            for version in asset["versions"].as_array().ok_or(Error::Invalid)? {
                for source in std::iter::once(version).chain(version.get("video")) {
                    let hash = source["sha256"]
                        .as_str()
                        .filter(|key| valid_digest(key))
                        .ok_or(Error::Media)?;
                    if source["path"] != format!("assets/{hash}") {
                        return Err(Error::Media);
                    }
                    keys.insert(hash.to_string());
                }
            }
        }
        Ok(keys)
    }
}
