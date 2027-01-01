//! Bounded, streaming ZIP execution for editable .ash files. Paths are
//! metadata only. Neither the ZIP nor a client chooses an extraction path.
use std::collections::HashSet;
use std::io::{self, Read, Seek, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const MAX_BYTES: u64 = 1024 * 1024 * 1024;
pub const MAX_PARTS: usize = 16384;

#[derive(Debug, Eq, PartialEq)]
pub struct Part {
    pub path: String,
    pub size: u64,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid artifact archive")
}

#[derive(Default)]
struct Directory {
    names: HashSet<String>,
    bytes: u64,
}

impl Directory {
    fn accept(&mut self, path: &str, size: u64) -> io::Result<()> {
        if self.names.len() >= MAX_PARTS
            || path.encode_utf16().count() >= 500
            || path.contains(['\\', ':', '\0'])
            || path.split('/').any(|p| matches!(p, "" | "." | ".."))
            || !self.names.insert(path.to_lowercase())
            || size > MAX_BYTES - self.bytes
        {
            return Err(invalid());
        }
        self.bytes += size;
        Ok(())
    }
}

pub fn validate(parts: &[Part], length: u64) -> io::Result<()> {
    if parts.is_empty() || parts.len() > MAX_PARTS {
        return Err(invalid());
    }
    let mut directory = Directory::default();
    for part in parts {
        directory.accept(&part.path, part.size)?;
    }
    if directory.bytes != length {
        return Err(invalid());
    }
    Ok(())
}

/// Stored entries retain original media bytes. Output is only returned after
/// finalization, so an upload error cannot expose a partially valid archive.
pub fn pack(
    mut input: impl Read,
    length: u64,
    parts: &[Part],
    output: impl Write + Seek,
) -> io::Result<()> {
    validate(parts, length)?;
    let mut zip = ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for part in parts {
        zip.start_file(&part.path, options)?;
        if io::copy(&mut input.by_ref().take(part.size), &mut zip)? != part.size {
            return Err(invalid());
        }
    }
    if input.read(&mut [0])? != 0 {
        return Err(invalid());
    }
    zip.finish()?;
    Ok(())
}

/// Flatten the verified payload into one private file. The receiver slices it
/// by the announced lengths after all CRC and central directory checks pass.
pub fn unpack(mut input: impl Read + Seek, mut output: impl Write) -> io::Result<Vec<Part>> {
    if input.seek(io::SeekFrom::End(0))? > MAX_BYTES {
        return Err(invalid());
    }
    input.rewind()?;
    let mut archive = ZipArchive::new(input)?;
    if archive.len() > MAX_PARTS || archive.is_empty() {
        return Err(invalid());
    }
    archive.validate_header_consistency()?;
    let mut directory = Directory::default();
    let mut parts = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive.by_index(index)?;
        let name = std::str::from_utf8(file.name_raw()).map_err(|_| invalid())?;
        let size = file.size();
        if file.enclosed_name().is_none()
            || file.is_symlink()
            || file.encrypted()
            || !matches!(
                file.compression(),
                CompressionMethod::Stored | CompressionMethod::Deflated
            )
            || (file.compression() == CompressionMethod::Stored && size != file.compressed_size())
            || size > file.compressed_size().saturating_mul(100)
        {
            return Err(invalid());
        }
        directory.accept(name.strip_suffix('/').unwrap_or(name), size)?;
        if file.is_dir() && size == 0 {
            continue;
        }
        if !file.is_file() {
            return Err(invalid());
        }
        let path = name.to_owned();
        // A final read past the advertised size is required to verify the CRC
        // and reject a deflated stream whose actual length exceeds its header.
        if io::copy(&mut file.take(size + 1), &mut output)? != size {
            return Err(invalid());
        }
        parts.push(Part { path, size });
    }
    Ok(parts)
}

#[cfg(test)]
mod tests;
