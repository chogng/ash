//! A product extension is identified by the delivered resources and executable.
//! Only a host-selected development generation can supply a newer executable.
use std::collections::BTreeMap;
use std::fs;
use std::fs::File;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
use serde_json::Value;
use sha2::Digest;
use sha2::Sha256;

use super::super::development_publication::DevelopmentStore;
use super::super::development_publication::binary_digest;
use super::super::development_publication::bytes;
use super::super::development_publication::directory;
use super::super::development_publication::invalid;
use super::source::BuiltInEditorExtensions;

const PROGRAMS: &[(&str, &str)] = &[
    ("git", "ash-git-extension"),
    ("markdown-math", "ash-markdown-math"),
    ("media-processing", "ash-media-processing"),
    (
        "markdown-language-features",
        "ash-markdown-language-features",
    ),
    ("remote-ssh", "ash-remote-ssh-extension"),
    ("debug-javascript", "ash-debug-javascript"),
    ("debug-lldb", "ash-debug-lldb"),
    ("debug-server-ready", "ash-debug-server-ready"),
];

#[derive(Default)]
pub(super) struct Catalog {
    pub(super) revision: u64,
    pub(super) products: BTreeMap<&'static str, Product>,
}

pub(crate) struct Product {
    pub(super) manifest: Value,
    pub(super) version: String,
    pub(crate) directory: PathBuf,
    pub(super) runtime: PathBuf,
    pub(super) digest: String,
    pub(crate) lease: Option<Arc<File>>,
    resources: String,
    development: Option<Development>,
}

struct Development {
    store: DevelopmentStore,
    binary: String,
}

impl Catalog {
    pub(super) fn load(selection: BuiltInEditorExtensions) -> Self {
        let mut catalog = Self::default();
        if selection == BuiltInEditorExtensions::Omitted {
            return catalog;
        }
        let install = InstallContext::current();
        let Some(layout) = install.package_layout() else {
            #[cfg(test)]
            for &(name, _) in PROGRAMS {
                catalog.products.insert(name, fixture(name));
            }
            return catalog;
        };
        let runtime = layout.package_directory();
        let development = install.method() == InstallMethod::Development;
        for &(name, program) in PROGRAMS {
            match Product::open(runtime, name, program, development) {
                Ok(product) => {
                    catalog.products.insert(name, product);
                }
                Err(error) => log::warn!("Built-in extension {name} unavailable: {error}"),
            }
        }
        catalog.refresh();
        catalog
    }

    pub(super) fn watches_development(&self) -> bool {
        self.products
            .values()
            .any(|product| product.development.is_some())
    }

    pub(super) fn refresh(&mut self) {
        for (name, product) in &mut self.products {
            match product.refresh() {
                Ok(true) => self.revision += 1,
                Ok(false) => {}
                Err(error) => log::warn!("Ignoring {name} development update: {error}"),
            }
        }
    }
}

fn resources(root: &Path, hash: &mut Sha256) -> io::Result<()> {
    directory(root)?;
    let mut entries = fs::read_dir(root)?.collect::<io::Result<Vec<_>>>()?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let name = entry.file_name().into_string().map_err(|_| invalid())?;
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        if entry.file_type()?.is_dir() {
            hash.update(b"dir");
            resources(&path, hash)?;
            hash.update(b"end");
        } else {
            hash.update(b"file");
            hash.update(binary_digest(&path)?);
        }
    }
    Ok(())
}

fn resource_digest(root: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    hash.update(b"ash-editor-extension-v1");
    resources(root, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn identity(resources: &str, executable: &str) -> String {
    let hash = Sha256::new()
        .chain_update(resources.as_bytes())
        .chain_update(executable.as_bytes());
    format!("sha256:{:x}", hash.finalize())
}

impl Product {
    pub(crate) fn open(
        runtime: &Path,
        name: &str,
        program: &str,
        development: bool,
    ) -> io::Result<Self> {
        let root = runtime.join("ash-resources/extensions").join(name);
        directory(&root)?;
        let manifest: Value =
            serde_json::from_slice(&bytes(&root.join("package.json"), 1024 * 1024)?)?;
        // SSH predates ashRuntime. Only its fixed product launcher has this exception.
        let legacy_ssh = name == "remote-ssh" && manifest.get("ashRuntime").is_none();
        if manifest["publisher"] != "ash"
            || manifest["name"] != name
            || (!legacy_ssh
                && (manifest["ashRuntime"]["kind"] != "rust"
                    || manifest["ashRuntime"]["entrypoint"] != program))
        {
            return Err(invalid());
        }
        let version = manifest["version"]
            .as_str()
            .filter(|v| !v.is_empty())
            .ok_or_else(invalid)?
            .to_owned();
        let hash = resource_digest(&root)?;
        let directory = runtime.join("bin");
        let binary = format!("{program}{}", std::env::consts::EXE_SUFFIX);
        // A declared debugger is acquired lazily by DebugLauncher. Its pinned
        // capability describes the executable even before the first download.
        let debug = runtime.join("ash-resources/capabilities/desktop-debug.json");
        let deferred = program.starts_with("ash-debug-") && debug.is_file();
        let executable = if deferred {
            debug
        } else {
            directory.join(&binary)
        };
        let digest = identity(&hash, &binary_digest(&executable)?);
        let development = if development && !deferred {
            DevelopmentStore::new(runtime, program).map(|store| Development { store, binary })
        } else {
            None
        };
        Ok(Self {
            manifest,
            version,
            runtime: runtime.to_owned(),
            directory,
            digest,
            lease: None,
            resources: hash,
            development,
        })
    }

    fn refresh(&mut self) -> io::Result<bool> {
        self.refresh_with(None, |_| Ok(()))
    }

    /// Admit the immutable program and its optional companion as one generation.
    /// Validation must finish before replacing the selected program or dropping its lease.
    pub(crate) fn refresh_with(
        &mut self,
        companion: Option<&str>,
        mut validate: impl FnMut(&[u8]) -> io::Result<()>,
    ) -> io::Result<bool> {
        let Some(dev) = &mut self.development else {
            return Ok(false);
        };
        let Some(generation) = dev.store.poll(4096)? else {
            return Ok(false);
        };
        let root = generation.root;
        let bin = root.join("bin");
        directory(&bin)?;
        let executable = binary_digest(&bin.join(&dev.binary))?;
        if generation.files.len() != 1 + usize::from(companion.is_some())
            || generation.files.get(&format!("bin/{}", dev.binary)) != Some(&executable)
        {
            return Err(invalid());
        }
        // The JS adapter reads its bootstrap relative to the executable.
        // Its frozen copy must match the serving package.
        if self.manifest["name"] == "debug-javascript"
            && resource_digest(&root.join("ash-resources/extensions/debug-javascript"))?
                != self.resources
        {
            return Err(invalid());
        }
        let digest = if let Some(name) = companion {
            let mut parent = root.clone();
            let mut components = name.split('/').peekable();
            while let Some(component) = components.next() {
                parent.push(component);
                if components.peek().is_some() {
                    directory(&parent)?;
                }
            }
            let data = bytes(&parent, 256 * 1024)?;
            let hash = format!("{:x}", Sha256::digest(&data));
            if generation.files.get(name) != Some(&hash) {
                return Err(invalid());
            }
            validate(&data)?;
            identity(&hash, &executable)
        } else {
            identity(&self.resources, &executable)
        };
        if self.digest == digest {
            return Ok(false);
        }
        self.directory = bin;
        self.lease = Some(Arc::new(generation.lease));
        self.digest = digest;
        Ok(true)
    }
}

#[cfg(test)]
fn fixture_extensions() -> PathBuf {
    if std::env::var_os("TEST_SRCDIR").is_some() {
        PathBuf::from("extensions")
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../extensions")
    }
}

#[cfg(test)]
pub(crate) fn fixture_manifest(name: &str) -> Value {
    let root = fixture_extensions();
    serde_json::from_slice(&fs::read(root.join(name).join("package.json")).unwrap()).unwrap()
}

#[cfg(test)]
pub(super) fn fixture(name: &str) -> Product {
    let root = fixture_extensions();
    let manifest = fixture_manifest(name);
    Product {
        version: manifest["version"].as_str().unwrap().to_owned(),
        manifest,
        runtime: root,
        directory: std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .to_owned(),
        digest: identity("", name),
        lease: None,
        resources: String::new(),
        development: None,
    }
}

#[cfg(test)]
#[path = "product_tests.rs"]
mod tests;
