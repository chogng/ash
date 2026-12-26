//! Apply narrowly scoped language updates to the serving built-in catalog. Reuse the
//! normal acquisition and retirement paths so no connection can keep a revoked route.
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;

use ash_external_ext::packages::ExtensionPackagesSnapshot;
use ash_external_ext::packages::ExtensionSourceKind;
use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
use ash_lsp_server_provider::LanguageServerAcquisition;
use serde_json::Value;

use super::super::development_publication::DevelopmentStore;
use super::super::development_publication::Generation;
use super::super::development_publication::binary_digest;
use super::super::development_publication::bytes;
use super::super::development_publication::directory;
use super::super::development_publication::invalid;
use super::CatalogLanguageServer;

#[derive(Default)]
pub(super) struct LanguageUpdates {
    packages: Vec<Package>,
}

struct Package {
    owner: &'static str,
    store: DevelopmentStore,
    fields: &'static [&'static str],
    selected: Option<CatalogLanguageServer>,
}

impl LanguageUpdates {
    pub(super) fn current() -> Self {
        let install = InstallContext::current();
        if install.method() == InstallMethod::Development
            && let Some(layout) = install.package_layout()
        {
            return Self::new(layout.package_directory());
        }
        Self::default()
    }

    pub(super) fn new(runtime: &Path) -> Self {
        let mut packages = Vec::new();
        for (owner, name, fields) in [
            (
                "ash.rust",
                "rust",
                &["initializeFromSettings", "initializationOptions"][..],
            ),
            (
                "vscode.typescript",
                "typescript-basics",
                &["entrypoint"][..],
            ),
        ] {
            if let Some(store) = DevelopmentStore::new(runtime, &format!("language-{name}")) {
                packages.push(Package {
                    owner,
                    store,
                    fields,
                    selected: None,
                });
            }
        }
        Self { packages }
    }

    pub(super) fn poll(
        &mut self,
        snapshot: &ExtensionPackagesSnapshot,
        policy: Option<&ash_core_plugins::EditorExtensionPolicy>,
    ) -> bool {
        let mut updated = false;
        for package in &mut self.packages {
            if policy.is_some_and(|policy| !policy.is_extension_enabled(package.owner)) {
                continue;
            }
            let Some(extension) = snapshot
                .extensions
                .iter()
                .find(|e| e.id == package.owner && e.source_kind == ExtensionSourceKind::BuiltIn)
            else {
                continue;
            };
            let result = package.store.poll(1024 * 1024).and_then(|next| {
                next.map(|generation| package.load(&extension.manifest_json, generation))
                    .transpose()
            });
            match result {
                Ok(Some(server)) => {
                    package.selected = Some(server);
                    updated = true;
                }
                Ok(None) => {}
                Err(error) => log::warn!("Ignoring {} language update: {error}", package.owner),
            }
        }
        updated
    }

    pub(super) fn apply(&self, catalog: &mut BTreeMap<String, CatalogLanguageServer>) {
        for package in &self.packages {
            if let Some(server) = &package.selected
                && let Some(entry) = catalog.get_mut(&server.acquisition.id)
            {
                *entry = server.clone();
            }
        }
    }
}

impl Package {
    fn load(&self, manifest: &str, generation: Generation) -> io::Result<CatalogLanguageServer> {
        let manifest: Value = serde_json::from_str(manifest)?;
        let mut contribution = manifest["ashLanguageServers"].clone();
        let [server] = contribution["servers"]
            .as_array_mut()
            .ok_or_else(invalid)?
            .as_mut_slice()
        else {
            return Err(invalid());
        };
        let server = server.as_object_mut().ok_or_else(invalid)?;
        let root = generation.root.join("ash-resources");
        let mut files = generation.files;
        if files.len() > 4096 || !files.contains_key("ash-resources/language.json") {
            return Err(invalid());
        }
        verify_tree(&root, "ash-resources", &mut files, &mut (64 * 1024 * 1024))?;
        if !files.is_empty() {
            return Err(invalid());
        }
        let patch: BTreeMap<String, Value> =
            serde_json::from_slice(&bytes(&root.join("language.json"), 256 * 1024)?)?;
        if !patch.keys().all(|key| self.fields.contains(&key.as_str())) {
            return Err(invalid());
        }
        // Missing keys restore the declaration's defaults. No update may change
        // language routes, probes, environment, release pins or product authorities.
        for key in self.fields {
            server.remove(*key);
        }
        if patch
            .get("initializationOptions")
            .is_some_and(|value| !value.is_object())
        {
            return Err(invalid());
        }
        let bundled = self.fields.contains(&"entrypoint");
        if bundled
            && !patch
                .get("entrypoint")
                .and_then(Value::as_str)
                .is_some_and(|path| path.ends_with(".mjs") || path.ends_with(".cjs"))
        {
            return Err(invalid());
        }
        server.extend(patch);
        let mut acquisition = LanguageServerAcquisition::from_contribution(contribution)
            .map_err(io::Error::other)?
            .remove(0);
        acquisition.bind_package(&root).map_err(io::Error::other)?;
        Ok(CatalogLanguageServer {
            acquisition,
            package: None,
            development_lease: bundled.then(|| Arc::new(generation.lease)),
        })
    }
}

// Verify the entire Node dependency tree, including unexpected files that could
// shadow an allowed module. Never follow a link into the mutable workspace.
fn verify_tree(
    root: &Path,
    prefix: &str,
    files: &mut BTreeMap<String, String>,
    budget: &mut u64,
) -> io::Result<()> {
    directory(root)?;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name().into_string().map_err(|_| invalid())?;
        let key = format!("{prefix}/{name}");
        if entry.file_type()?.is_dir() {
            if key.len() > 1024
                || !files
                    .keys()
                    .any(|path| path.starts_with(&format!("{key}/")))
            {
                return Err(invalid());
            }
            verify_tree(&entry.path(), &key, files, budget)?;
        } else {
            let expected = files.remove(&key).ok_or_else(invalid)?;
            *budget = budget
                .checked_sub(entry.metadata()?.len())
                .ok_or_else(invalid)?;
            if binary_digest(&entry.path())? != expected {
                return Err(invalid());
            }
        }
    }
    Ok(())
}
