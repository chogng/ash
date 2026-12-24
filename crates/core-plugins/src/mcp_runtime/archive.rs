use std::fs;
use std::io;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;
use std::num::NonZeroUsize;
use std::path::Path;

use ash_http_client::BlockingHttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::UreqHttpClient;
use ash_plugin::PluginPath;
use sha2::Digest;
use sha2::Sha256;

use super::Preparation;
use super::invalid;
use super::lock::Artifact;
use super::lock::Dependency;
use crate::ExtensionsClientError;

pub(crate) const MAX_ARCHIVE: usize = 64 * 1024 * 1024;
const MAX_EXPANDED: u64 = 256 * 1024 * 1024;
pub(super) const BUNDLE_DIR: &str = "mcp-dependencies";

/// Bundled servers have no network or cache fallback, even on first installation.
pub(super) enum Source<'a> {
    Registry { root: &'a Path, mode: Preparation },
    Bundled(&'a Path),
}

#[cfg(test)]
#[path = "archive_tests.rs"]
mod tests;

fn compatible_wheel(wheel: &str, version: &semver::Version) -> bool {
    let Some(stem) = wheel.strip_suffix(".whl") else {
        return false;
    };
    let mut tags = stem.rsplit('-');
    let (Some(platform), Some(abi), Some(python)) = (tags.next(), tags.next(), tags.next()) else {
        return false;
    };
    // A portable wheel may declare multiple interpreter tags, e.g. py2.py3.
    let portable = format!("py{}", version.major);
    let cpython = format!("cp{}{}", version.major, version.minor);
    python.split('.').any(|tag| {
        (tag == cpython && (abi == cpython || matches!(abi, "abi3" | "none")))
            || (platform == "any" && abi == "none" && tag == portable)
    })
}

pub(crate) fn target() -> String {
    let platform = if cfg!(windows) {
        "pc-windows-msvc"
    } else if cfg!(target_os = "macos") {
        "apple-darwin"
    } else if cfg!(all(target_os = "linux", target_env = "musl")) {
        "unknown-linux-musl"
    } else if cfg!(all(target_os = "linux", target_env = "gnu")) {
        "unknown-linux-gnu"
    } else {
        "unsupported"
    };
    format!("{}-{platform}", std::env::consts::ARCH)
}

pub(super) fn install(
    deps: &[Dependency],
    version: &str,
    source: Source<'_>,
    libraries: &Path,
) -> Result<(), ExtensionsClientError> {
    let target = target();
    let mut budget = Budget {
        files: 10000,
        bytes: MAX_EXPANDED,
    };
    let mut compressed = MAX_EXPANDED;
    for dep in deps {
        let file = dep
            .artifacts
            .iter()
            .find(|file| file.target == "any" || file.target == target)
            .ok_or_else(|| invalid("No locked MCP dependency for this platform"))?;
        if let Some(wheel) = &file.wheel {
            let version =
                semver::Version::parse(version).map_err(|_| invalid("Invalid Python version"))?;
            if !compatible_wheel(wheel, &version) {
                return Err(invalid(
                    "The locked wheel does not match the Python interpreter",
                ));
            }
        }
        let bytes = match &source {
            Source::Bundled(package) => {
                let directory = package.join(BUNDLE_DIR);
                if !fs::symlink_metadata(&directory).is_ok_and(|meta| meta.is_dir()) {
                    return Err(ExtensionsClientError::package_untrusted());
                }
                let ext = if file.wheel.is_some() { "whl" } else { "tgz" };
                let path = directory.join(format!("{}.{ext}", file.sha256));
                read_verified(&path, &file.sha256)?
            }
            Source::Registry { root, mode } => registry_bytes(root, file, dep, mode)?,
        };
        compressed = compressed
            .checked_sub(bytes.len() as u64)
            .ok_or_else(ExtensionsClientError::package_untrusted)?;
        let result = if file.wheel.is_some() {
            unpack_wheel(&bytes, libraries, dep, &mut budget)
        } else {
            unpack_node(&bytes, libraries, dep, &mut budget)
        };
        result.map_err(|_| ExtensionsClientError::package_untrusted())?;
    }
    Ok(())
}

pub(crate) fn archive_digest(name: &str) -> bool {
    name.len() == 64
        && name
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub(crate) fn cached(root: &Path, digest: &str) -> bool {
    archive_digest(digest)
        && fs::symlink_metadata(root).is_ok_and(|m| m.is_dir())
        && read_verified(&root.join(digest), digest).is_ok()
}

/// Only regular hash-named files in the dedicated cache are owned by the manager.
/// A failed removal is retried on the next change or restart.
pub(crate) fn prune(root: &Path, retained: &std::collections::BTreeSet<&str>) {
    if !fs::symlink_metadata(root).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(digest) = name.to_str().filter(|name| archive_digest(name)) else {
            continue;
        };
        if !retained.contains(digest) && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn read_verified(path: &Path, digest: &str) -> Result<Vec<u8>, ExtensionsClientError> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_ARCHIVE as u64) {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(MAX_ARCHIVE as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| ExtensionsClientError::storage())?;
    if bytes.len() > MAX_ARCHIVE || format!("{:x}", Sha256::digest(&bytes)) != digest {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(bytes)
}

fn registry_bytes(
    root: &Path,
    file: &Artifact,
    dep: &Dependency,
    mode: &Preparation,
) -> Result<Vec<u8>, ExtensionsClientError> {
    let path = root.join(&file.sha256);
    let cached = read_verified(&path, &file.sha256);
    if cached.is_ok() || matches!(mode, Preparation::Offline) {
        return cached;
    }
    let name = &dep.name;
    let url = if let Some(wheel) = &file.wheel {
        format!("https://files.pythonhosted.org/packages/{wheel}")
    } else {
        let basename = name.rsplit('/').next().unwrap_or(name);
        format!(
            "https://registry.npmjs.org/{name}/-/{basename}-{}.tgz",
            dep.version
        )
    };
    let limit = ResponseBodyLimit::new(NonZeroUsize::new(MAX_ARCHIVE).unwrap())
        .map_err(|_| ExtensionsClientError::unavailable())?;
    let http =
        UreqHttpClient::with_config(HttpClientConfig::default().with_response_body_limit(limit))
            .map_err(|_| ExtensionsClientError::unavailable())?;
    let request = HttpRequest::new(HttpMethod::Get, &url, vec![], vec![])
        .map_err(|_| ExtensionsClientError::package_untrusted())?
        .without_redirects();
    let response = http
        .execute(&request)
        .map_err(|_| ExtensionsClientError::unavailable())?;
    if response.status() != 200 {
        return Err(ExtensionsClientError::unavailable());
    }
    let bytes: &[u8] = response.as_ref();
    if format!("{:x}", Sha256::digest(bytes)) != file.sha256 {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let mut staging =
        tempfile::NamedTempFile::new_in(root).map_err(|_| ExtensionsClientError::storage())?;
    staging
        .write_all(bytes)
        .map_err(|_| ExtensionsClientError::storage())?;
    staging
        .persist(&path)
        .map_err(|_| ExtensionsClientError::storage())?;
    Ok(bytes.to_vec())
}

struct Budget {
    files: usize,
    bytes: u64,
}

fn malformed() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid dependency archive")
}

impl Budget {
    fn extract(&mut self, root: &Path, name: &str, len: u64, input: impl Read) -> io::Result<()> {
        self.files = self.files.checked_sub(1).ok_or_else(malformed)?;
        self.bytes = self.bytes.checked_sub(len).ok_or_else(malformed)?;
        // No links, path aliases, parent traversal, overwrite or install scripts.
        // Wheels can contain literal brackets (e.g. [Content_Types].xml).
        // Check their path structure using safe stand-ins, then keep the real name.
        PluginPath::new(name.replace(['[', ']'], "_")).map_err(|_| malformed())?;
        if name
            .split('/')
            .any(|part| part.ends_with('.') || part.eq_ignore_ascii_case("node_modules"))
        {
            return Err(malformed());
        }
        let dest = root.join(name);
        fs::create_dir_all(dest.parent().ok_or_else(malformed)?)?;
        let mut output = fs::File::create_new(dest)?;
        if io::copy(&mut input.take(len + 1), &mut output)? != len {
            return Err(malformed());
        }
        Ok(())
    }
}

fn unpack_wheel(
    bytes: &[u8],
    root: &Path,
    dep: &Dependency,
    budget: &mut Budget,
) -> io::Result<()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    let distribution = format!("{}-{}", dep.name.replace('-', "_"), dep.version);
    let metadata = format!("{distribution}.dist-info/METADATA");
    let scripts = format!("{distribution}.data/scripts/");
    let mut found = false;
    for index in 0..zip.len() {
        let entry = zip.by_index(index)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name()?.into_owned();
        if !entry.is_file() || entry.is_symlink() || name.ends_with(".pth") {
            return Err(malformed());
        }
        // Some libraries include optional command-line utilities. Only install
        // importable files, never extract or execute the wheel's scripts.
        if let Some(script) = name.strip_prefix(&scripts)
            && !script.contains('/')
            && PluginPath::new(script).is_ok()
        {
            continue;
        }
        if name.contains(".data/") {
            return Err(malformed());
        }
        found |= name == metadata;
        budget.extract(root, &name, entry.size(), entry)?;
    }
    if !found {
        return Err(malformed());
    }
    Ok(())
}

fn unpack_node(bytes: &[u8], root: &Path, dep: &Dependency, budget: &mut Budget) -> io::Result<()> {
    let name = dep.name.trim_start_matches('@');
    PluginPath::new(name).map_err(|_| malformed())?;
    if name
        .split('/')
        .any(|part| part.ends_with('.') || part == "node_modules")
    {
        return Err(malformed());
    }
    let directory = root.join(&dep.name);
    let decoder = flate2::read::GzDecoder::new(bytes);
    let mut tar = tar::Archive::new(decoder.take(MAX_EXPANDED + 1));
    for entry in tar.entries()? {
        let entry = entry?;
        if entry.header().entry_type().is_dir() {
            continue;
        }
        if !entry.header().entry_type().is_file() {
            return Err(malformed());
        }
        let path = entry.path_bytes().into_owned();
        let relative = std::str::from_utf8(&path)
            .map_err(|_| malformed())?
            .strip_prefix("package/")
            .ok_or_else(malformed)?;
        budget.extract(&directory, relative, entry.size(), entry)?;
    }
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(directory.join("package.json"))?)?;
    if manifest["name"] != dep.name || manifest["version"] != dep.version {
        return Err(malformed());
    }
    Ok(())
}
