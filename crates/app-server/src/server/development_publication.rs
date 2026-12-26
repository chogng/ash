//! Readers for the immutable, base-bound development store shared with the Desktop publisher.
use serde::Deserialize;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::fs::File;
use std::io;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;

pub(super) struct DevelopmentStore {
    store: PathBuf,
    base: String,
    selected: String,
}

pub(super) struct Generation {
    pub(super) root: PathBuf,
    pub(super) files: BTreeMap<String, String>,
    pub(super) lease: File,
}

pub(super) fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid product extension")
}

pub(super) fn directory(path: &Path) -> io::Result<()> {
    if !path.symlink_metadata()?.is_dir() {
        return Err(invalid());
    }
    Ok(())
}

pub(super) fn file(path: &Path) -> io::Result<File> {
    if !path.symlink_metadata()?.is_file() {
        return Err(invalid());
    }
    File::open(path)
}

pub(super) fn bytes(path: &Path, max: u64) -> io::Result<Vec<u8>> {
    let mut data = Vec::new();
    file(path)?.take(max + 1).read_to_end(&mut data)?;
    if data.len() as u64 > max {
        return Err(invalid());
    }
    Ok(data)
}

pub(super) fn binary_digest(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut file(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn generation(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pointer {
    version: u32,
    runtime: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Publication {
    base_runtime: String,
    binaries: BTreeMap<String, String>,
}

impl DevelopmentStore {
    pub(super) fn new(runtime: &Path, name: &str) -> Option<Self> {
        let base = runtime.file_name()?.to_str()?;
        let parent = runtime.parent()?;
        if !generation(base) || parent.file_name()? != "generations" {
            return None;
        }
        Some(Self {
            store: parent.parent()?.join(name),
            base: base.to_owned(),
            selected: String::new(),
        })
    }

    /// Select each immutable publication once. The caller validates its payload before
    /// replacing the last known good selection. A busy publisher is retried on the next poll.
    pub(super) fn poll(&mut self, metadata_limit: u64) -> io::Result<Option<Generation>> {
        let pointer = self.store.join("current.json");
        let data = match bytes(&pointer, 4096) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        let next: Pointer = serde_json::from_slice(&data)?;
        let id = next
            .runtime
            .strip_prefix("generations/")
            .filter(|id| generation(id))
            .ok_or_else(invalid)?;
        if next.version != 3 {
            return Err(invalid());
        }
        if id == self.selected {
            return Ok(None);
        }
        directory(&self.store)?;
        let publication = file(&self.store.join("publish.lock"))?;
        if publication.try_lock_shared().is_err() || bytes(&pointer, 4096)? != data {
            return Ok(None);
        }
        let generations = self.store.join("generations");
        directory(&generations)?;
        let root = generations.join(id);
        directory(&root)?;
        let metadata = bytes(&root.join("ash-development.json"), metadata_limit)?;
        if format!(
            "{:x}",
            Sha256::digest(
                metadata
                    .strip_suffix(b"\r\n")
                    .or_else(|| metadata.strip_suffix(b"\n"))
                    .ok_or_else(invalid)?
            )
        ) != id
        {
            return Err(invalid());
        }
        let published: Publication = serde_json::from_slice(&metadata)?;
        if published.base_runtime != self.base {
            self.selected = id.to_owned();
            return Ok(None);
        }
        let lease = file(&root.join(".lease"))?;
        if lease.try_lock_shared().is_err() {
            return Ok(None);
        }
        drop(publication);
        self.selected = id.to_owned();
        Ok(Some(Generation {
            root,
            files: published.binaries,
            lease,
        }))
    }
}
