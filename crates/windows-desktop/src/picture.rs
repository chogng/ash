//! PowerPoint's AddPicture opens a filename in the Office process. Only the
//! host creates that name. Neither sandbox receives filesystem permissions.
use super::Interface;
use super::Target;
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::ImageFormat;
use image::ImageReader;
use image::Limits;
use serde_json::Value;
use serde_json::json;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Component;
use std::path::Prefix;
use tempfile::TempPath;
use windows::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;

/// Kept by the host until the matching native reply or channel closure.
#[must_use]
pub struct RequestFiles {
    _picture: Option<Picture>,
}

struct Picture {
    // Drop the read lock before TempPath removes the file.
    _lock: File,
    path: TempPath,
}

fn decode(encoded: &str) -> Result<(Vec<u8>, u32, u32)> {
    ensure!(encoded.len() <= 122880, "oversized PNG");
    let bytes = STANDARD.decode(encoded)?;
    ensure!(bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82"), "invalid PNG");
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    let mut reader = ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Png);
    reader.limits(limits);
    let image = reader.decode()?;
    Ok((bytes, image.width(), image.height()))
}

fn stage(bytes: &[u8]) -> Result<Picture> {
    let dir = std::env::temp_dir();
    ensure!(
        matches!(dir.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
            && dir.is_absolute(),
        "expected a local temporary directory"
    );
    let mut file = tempfile::Builder::new()
        .prefix("ash-picture-")
        .rand_bytes(16)
        .suffix(".png")
        .tempfile_in(dir)?;
    file.write_all(bytes)?;
    let path = file.into_temp_path();
    // Office can open a reader, but the file cannot be replaced or modified.
    // Check the contents again after changing from write to read-only access.
    let lock = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(&path)?;
    let mut actual = Vec::new();
    (&lock)
        .take(bytes.len() as u64 + 1)
        .read_to_end(&mut actual)?;
    ensure!(actual == bytes, "changed picture");
    Ok(Picture { _lock: lock, path })
}

impl Target {
    /// Build a private bridge frame from the original authorized invocation.
    pub fn prepare_request(
        &self,
        mut call: Value,
        stamp: Option<&str>,
    ) -> Result<(Value, RequestFiles)> {
        let mut files = RequestFiles { _picture: None };
        let mut message = json!({"stamp":stamp});
        if matches!(self.interface, Interface::PowerPointPresentationV1)
            && call["name"] == "add_image"
            && let Some(args) = call["arguments"].as_object_mut()
            && let Some(Value::String(encoded)) = args.remove("png")
            && let Ok((bytes, width, height)) = decode(&encoded)
        {
            let picture = stage(&bytes)?;
            let path = picture.path.to_str().context("invalid picture path")?;
            message["attachment"] = json!({"path":path,"width":width,"height":height});
            files._picture = Some(picture);
        }
        message["call"] = call;
        Ok((message, files))
    }
}

#[cfg(test)]
#[path = "picture_tests.rs"]
mod tests;
