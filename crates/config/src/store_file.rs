use crate::document_migration::DecodedDocument;
use crate::{ConfigError, HooksConfig, UserConfigDocument};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

// Only reuse the parse of the exact current bytes. File timestamps cannot
// distinguish rapid edits, and the separate Hooks file can change independently.
#[derive(Default)]
pub(crate) struct DocumentCache(std::sync::Mutex<Option<(String, UserConfigDocument)>>);

pub(crate) fn read_document(path: &Path) -> Result<DecodedDocument, ConfigError> {
    read_config(path, None)
}

fn read_config(path: &Path, cache: Option<&DocumentCache>) -> Result<DecodedDocument, ConfigError> {
    let source = match fs::read_to_string(path) {
        Ok(source) => source,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(DecodedDocument {
                document: UserConfigDocument::default(),
                rewrite_required: false,
            });
        }
        Err(error) => return Err(io_error(error)),
    };
    if let Some(cache) = cache
        && let Some((previous, document)) = cache.0.lock().unwrap().as_ref()
        && previous == &source
    {
        return Ok(DecodedDocument {
            document: document.clone(),
            rewrite_required: false,
        });
    }
    let decoded = crate::document_migration::decode(&source).map_err(|error| {
        ConfigError(format!(
            "invalid user configuration '{}': {error}",
            path.display()
        ))
    })?;
    if let Some(cache) = cache
        && !decoded.rewrite_required
    {
        *cache.0.lock().unwrap() = Some((source, decoded.document.clone()));
    }
    Ok(decoded)
}

pub(crate) fn write_document(
    path: &Path,
    document: &UserConfigDocument,
) -> Result<(), ConfigError> {
    document.validate()?;
    let encoded = crate::document_migration::encode(document)?;
    write_text(path, &encoded)
}

pub(crate) fn write_hooks(path: &Path, hooks: &HooksConfig) -> Result<(), ConfigError> {
    hooks.validate_for_namespace("user")?;
    let encoded = crate::hooks::encode_document(hooks)?;
    write_text(path, &encoded)
}

pub(crate) fn read_authority_document(path: &Path) -> Result<DecodedDocument, ConfigError> {
    read_with_cache(path, None)
}

pub(crate) fn read_with_cache(
    path: &Path,
    cache: Option<&DocumentCache>,
) -> Result<DecodedDocument, ConfigError> {
    ash_async_utils::runtime::blocking(|| {
        let mut decoded = match cache {
            Some(cache) => read_config(path, Some(cache))?,
            None => read_document(path)?,
        };
        let hooks_path = crate::hooks::document_path(path);
        decoded.document.hooks = crate::hooks::read_document(&hooks_path, "user")?;
        Ok(decoded)
    })
}

pub(crate) enum StagedDocument {
    Config(Box<UserConfigDocument>),
    Hooks(HooksConfig),
}

pub(crate) fn read_staged_document(path: &Path) -> Result<StagedDocument, ConfigError> {
    ash_async_utils::runtime::blocking(|| {
        let source = fs::read_to_string(path).map_err(io_error)?;
        // Config stages have always encoded a version. Standalone Hook stages are keyed by
        // namespaced Hook ID. Keep one pending filename so rename is the recovery marker.
        let table = toml::from_str::<toml::Table>(&source).map_err(io_error)?;
        if table.contains_key("schemaVersion") {
            let document = crate::document_migration::decode(&source)?.document;
            Ok(StagedDocument::Config(Box::new(document)))
        } else {
            crate::hooks::decode_document(&source, "user").map(StagedDocument::Hooks)
        }
    })
}

fn write_text(path: &Path, encoded: &str) -> Result<(), ConfigError> {
    ash_async_utils::runtime::blocking(|| {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent).map_err(io_error)?;
        }
        let temporary = temporary_path(path);
        let result = write_and_replace(path, &temporary, encoded.as_bytes());
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    })
}

pub(crate) fn staged_document_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".pending");
    path.with_file_name(name)
}

pub(crate) fn document_digest(document: &UserConfigDocument) -> Result<String, ConfigError> {
    // TOML round trips and serde_json's preserve_order feature can reorder nested
    // objects. Hash the complete document in a canonical order, including HashMaps.
    let mut canonical =
        serde_json::to_value(document).map_err(|error| ConfigError(error.to_string()))?;
    // Reconcile both files against the same revision without serializing Hooks into config.toml.
    canonical["hooks"] = serde_json::to_value(&document.hooks).map_err(io_error)?;
    canonical.sort_all_objects();
    let encoded = serde_json::to_vec(&canonical).map_err(|error| ConfigError(error.to_string()))?;
    Ok(format!("sha256:{:x}", Sha256::digest(encoded)))
}

pub(crate) fn is_legacy_digest(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(crate) fn document_matches_digest(
    document: &UserConfigDocument,
    digest: &str,
) -> Result<bool, ConfigError> {
    if is_legacy_digest(digest) {
        if document.hooks != HooksConfig::default() {
            return Ok(false);
        }
        let encoded =
            serde_json::to_vec(document).map_err(|error| ConfigError(error.to_string()))?;
        Ok(format!("{:x}", Sha256::digest(encoded)) == digest)
    } else {
        Ok(document_digest(document)? == digest)
    }
}

fn write_and_replace(path: &Path, temporary: &Path, contents: &[u8]) -> Result<(), ConfigError> {
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(temporary).map_err(io_error)?;
    file.write_all(contents).map_err(io_error)?;
    file.sync_all().map_err(io_error)?;
    drop(file);
    publish_staged_document(path, temporary)
}

pub(crate) fn publish_staged_document(path: &Path, staged: &Path) -> Result<(), ConfigError> {
    fs::rename(staged, path).map_err(io_error)?;
    sync_document_directory(path)
}

pub(crate) fn sync_document_directory(_path: &Path) -> Result<(), ConfigError> {
    ash_async_utils::runtime::blocking(|| {
        #[cfg(unix)]
        if let Some(parent) = _path.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::File::open(parent)
                .and_then(|directory| directory.sync_all())
                .map_err(io_error)?;
        }
        Ok(())
    })
}

fn temporary_path(path: &Path) -> PathBuf {
    let sequence = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("config.toml");
    path.with_file_name(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        sequence
    ))
}

fn io_error(error: impl std::fmt::Display) -> ConfigError {
    ConfigError(error.to_string())
}
