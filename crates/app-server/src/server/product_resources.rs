//! Trusted, immutable product documents. A reader pins the parsed data for one
//! operation. No directory, filename or digest comes from an extension or RPC.
use super::development_publication::DevelopmentStore;
use super::development_publication::directory;
use super::development_publication::invalid;
use ash_core_plugins::OfflinePluginCatalog;
use ash_file_identity::FileInformation;
use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
use cap_fs_ext::DirExt;
use cap_fs_ext::FollowSymlinks;
use cap_fs_ext::OpenOptionsFollowExt;
use cap_std::fs::Dir;
use cap_std::fs::OpenOptions;
use serde::Deserialize;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::io;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;

const MAX_DOCUMENT: u64 = 1024 * 1024;
const MAX_METADATA: u64 = 16 * 1024 * 1024;

// Derive the sibling stores from the physical host location. An alias for
// "generations" must not let a different parent supply product documents.
fn running_root(root: &Path, executable: &Path) -> io::Result<PathBuf> {
    if !root.is_absolute() {
        return Err(invalid());
    }
    directory(root)?;
    let root = root.canonicalize()?;
    if executable.canonicalize()?.parent() != Some(root.join("bin").as_path()) {
        return Err(invalid());
    }
    Ok(root)
}

pub(crate) fn offline_plugins() -> Arc<OfflinePluginCatalog> {
    static CATALOG: Resource<OfflinePluginCatalog> = Resource::new(
        "offline-plugins",
        "ash-resources/product-services/offline-plugins.json",
        |data| OfflinePluginCatalog::parse(data).map_err(|_| invalid()),
    );
    CATALOG.current()
}

pub(super) struct Resource<T> {
    name: &'static str,
    file: &'static str,
    parse: fn(&[u8]) -> io::Result<T>,
    state: Mutex<Option<State<T>>>,
}

struct State<T> {
    value: Arc<T>,
    store: Option<DevelopmentStore>,
}

impl<T: Default> Resource<T> {
    pub(super) const fn new(
        name: &'static str,
        file: &'static str,
        parse: fn(&[u8]) -> io::Result<T>,
    ) -> Self {
        Self {
            name,
            file,
            parse,
            state: Mutex::new(None),
        }
    }

    pub(super) fn current(&self) -> Arc<T> {
        let Ok(mut state) = self.state.lock() else {
            return Arc::default();
        };
        let state = state.get_or_insert_with(|| {
            let install = InstallContext::current();
            let Some(layout) = install.package_layout() else {
                return State {
                    value: Arc::default(),
                    store: None,
                };
            };
            let load = || {
                let root = running_root(layout.package_directory(), &std::env::current_exe()?)?;
                self.base(&root, install.method())
            };
            load().unwrap_or_else(|_| {
                log::warn!("Unavailable product resource: {}", self.name);
                State {
                    value: Arc::default(),
                    store: None,
                }
            })
        });
        if let Err(error) = self.refresh(state) {
            log::warn!("Ignoring {} publication: {error}", self.name);
        }
        Arc::clone(&state.value)
    }

    fn base(&self, root: &Path, method: InstallMethod) -> io::Result<State<T>> {
        #[derive(Deserialize)]
        struct Package {
            files: BTreeMap<String, String>,
        }
        #[derive(Deserialize)]
        struct Development {
            version: u32,
            binaries: BTreeMap<String, String>,
        }
        let (files, store) = match method {
            InstallMethod::Package => {
                let package: Package =
                    serde_json::from_slice(&read(root, "ash-package.json", MAX_METADATA)?)?;
                (package.files, None)
            }
            InstallMethod::Development => {
                let store = DevelopmentStore::new(root, self.name).ok_or_else(invalid)?;
                let data = read(root, "ash-development.json", MAX_METADATA)?;
                let identity = data
                    .strip_suffix(b"\r\n")
                    .or_else(|| data.strip_suffix(b"\n"))
                    .ok_or_else(invalid)?;
                let metadata: Development = serde_json::from_slice(identity)?;
                if metadata.version != 1
                    || root.file_name().and_then(|n| n.to_str())
                        != Some(&format!("{:x}", Sha256::digest(identity)))
                {
                    return Err(invalid());
                }
                (metadata.binaries, Some(store))
            }
            InstallMethod::Other => return Err(invalid()),
        };
        // A trusted development base can receive a corrected document even
        // when its first snapshot was invalid. Grant nothing until then.
        let value = match self.load(root, &files) {
            Err(_) if store.is_some() => {
                log::warn!("Invalid development resource: {}", self.name);
                Arc::default()
            }
            result => result?,
        };
        Ok(State { value, store })
    }

    fn refresh(&self, state: &mut State<T>) -> io::Result<()> {
        if let Some(store) = &mut state.store
            && let Some(generation) = store.poll(4096)?
        {
            if generation.files.len() != 1 {
                return Err(invalid());
            }
            // Generation owns the lease until validation and parsing complete.
            state.value = self.load(&generation.root, &generation.files)?;
        }
        Ok(())
    }

    fn load(&self, root: &Path, files: &BTreeMap<String, String>) -> io::Result<Arc<T>> {
        let expected = files.get(self.file).ok_or_else(invalid)?;
        let bytes = read(root, self.file, MAX_DOCUMENT)?;
        if format!("{:x}", Sha256::digest(&bytes)) != *expected {
            return Err(invalid());
        }
        (self.parse)(&bytes).map(Arc::new)
    }
}

fn read(root: &Path, relative: &'static str, max: u64) -> io::Result<Vec<u8>> {
    directory(root)?;
    let mut dir = Dir::open_ambient_dir(root, cap_std::ambient_authority())?;
    let mut parts = relative.split('/');
    let name = parts.next_back().ok_or_else(invalid)?;
    for part in parts {
        dir = dir.open_dir_nofollow(part)?;
    }
    if !dir.symlink_metadata(name)?.is_file() {
        return Err(invalid());
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32);
    }
    let stream = dir.open_with(name, &options)?.into_std();
    let meta = stream.metadata()?;
    if !meta.is_file()
        || meta.len() > max
        || FileInformation::from_file(&stream)?.has_multiple_links()
    {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    stream.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != meta.len() {
        return Err(invalid());
    }
    Ok(bytes)
}

#[cfg(test)]
#[path = "product_resources_tests.rs"]
mod tests;
