//! Self-contained .ash files use the public artifact descriptor, never
//! on-disk deltas, previous generations, transaction receipts or history.
use std::collections::BTreeMap;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;

use serde_json::Value;
use serde_json::json;
use zip::CompressionMethod;
use zip::ZipArchive;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

use crate::Document;
use crate::Error;
use crate::Mount;
use crate::Result;
use crate::digest;
use crate::disk::MEDIA_LIMIT;
use crate::package;
use crate::valid_digest;

const MAX: usize = 1024 * 1024 * 1024;

impl From<zip::result::ZipError> for Error {
    fn from(_: zip::result::ZipError) -> Self {
        Self::Invalid
    }
}

pub struct Source {
    pub document: Document,
    pub media: BTreeMap<String, Vec<u8>>,
}

impl Document {
    pub fn archive(&self, mount: &Mount) -> Result<Vec<u8>> {
        if self.resource != mount.resource() {
            return Err(Error::Invalid);
        }
        let plan = package::encode(&self.store.checkpoint(), &self.kind, &self.name, None)?;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut remaining = MAX;
        let mut write = |name: &str, bytes: &[u8]| -> Result<()> {
            remaining = remaining.checked_sub(bytes.len()).ok_or(Error::TooLarge)?;
            zip.start_file(
                name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )?;
            zip.write_all(bytes)?;
            Ok(())
        };
        write(
            "artifact.json",
            json!({"version":1,"kind":self.kind}).to_string().as_bytes(),
        )?;
        write("manifest.json", plan.manifest.as_bytes())?;
        for (key, block) in plan.blocks {
            write(&format!("blocks/{key}"), &block)?;
        }
        for key in self.media_keys()? {
            write(&format!("assets/{key}"), &mount.media(&key)?)?;
        }
        Ok(zip.finish()?.into_inner())
    }
}

impl Source {
    pub fn read(input: &[u8]) -> Result<Self> {
        if input.len() > MAX {
            return Err(Error::TooLarge);
        }
        let mut zip = ZipArchive::new(Cursor::new(input))?;
        if zip.len() > 16384 {
            return Err(Error::TooLarge);
        }
        zip.validate_header_consistency()?;
        let mut files = BTreeMap::new();
        let mut remaining = MAX;
        for i in 0..zip.len() {
            let item = zip.by_index(i)?;
            let path = item.name()?.into_owned();
            let bound = match path.as_str() {
                "artifact.json" => 1024,
                "manifest.json" => package::MANIFEST_LIMIT,
                _ if path.strip_prefix("blocks/").is_some_and(valid_digest) => package::LIMIT,
                _ if path.strip_prefix("assets/").is_some_and(valid_digest) => MEDIA_LIMIT,
                _ => return Err(Error::Invalid),
            };
            if !item.is_file()
                || item.enclosed_name().is_none()
                || item.is_symlink()
                || item.size() > item.compressed_size().saturating_mul(100)
                || item.size() > remaining.min(bound) as u64
            {
                return Err(Error::Invalid);
            }
            let size = item.size();
            let mut bytes = vec![];
            item.take(size + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 != size || files.insert(path, bytes).is_some() {
                return Err(Error::Invalid);
            }
            remaining -= size as usize;
        }
        let descriptor: Value =
            serde_json::from_slice(&files.remove("artifact.json").ok_or(Error::Invalid)?)?;
        if descriptor["version"] != 1 {
            return Err(Error::Invalid);
        }
        let kind = descriptor["kind"].as_str().ok_or(Error::Invalid)?;
        let manifest = files.remove("manifest.json").ok_or(Error::Invalid)?;
        let index: Value = serde_json::from_slice(&manifest)?;
        let id = index["documentId"].as_str().ok_or(Error::Invalid)?;
        let mut used = std::collections::BTreeSet::new();
        let document = package::decode(kind, id, &manifest, true, |hash, size| {
            let name = format!("blocks/{hash}");
            let bytes = files
                .get(&name)
                .filter(|b| b.len() == size)
                .ok_or(Error::Invalid)?;
            used.insert(name);
            Ok(bytes.clone())
        })?;
        let mut media = BTreeMap::new();
        for key in document.media_keys()? {
            let bytes = files.remove(&format!("assets/{key}")).ok_or(Error::Media)?;
            if digest(&bytes) != key {
                return Err(Error::Media);
            }
            media.insert(key, bytes);
        }
        if files.len() != used.len() {
            return Err(Error::Invalid);
        }
        Ok(Self { document, media })
    }
}
