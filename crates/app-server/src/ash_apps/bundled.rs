//! Local stdio servers shipped in the product. Package manifests cannot grant
//! this authority. Only the product catalog selects the extension directory.
use ash_config::McpServerId;
use ash_core_plugins::EditorExtensionPolicy;
use ash_external_ext::BuiltInExtensionRuntime;
use ash_install_context::HostExecutableName;
use ash_install_context::InstallContext;
use ash_install_context::SystemExecutables;
use ash_mcp_extension::BuiltInToolOwner;
use ash_mcp_extension::RuntimeInvocationFence;
use ash_mcp_extension::RuntimeInvocationLease;
use ash_mcp_extension::StandaloneMcpServer;
use sha2::Digest;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;

pub(crate) struct BundledPlugin {
    pub(super) app: &'static ash_connectors::App,
    root: PathBuf,
    home: PathBuf,
    policy: Arc<EditorExtensionPolicy>,
    servers: Vec<String>,
    skills: Vec<String>,
    digest: String,
    generation: AtomicU64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Contributions {
    mcp_servers: Vec<String>,
    skills: Vec<String>,
}

impl BundledPlugin {
    pub(super) fn open(
        app: &'static ash_connectors::App,
        home: &Path,
        policy: Arc<EditorExtensionPolicy>,
    ) -> Option<Arc<Self>> {
        let name = app.id.strip_prefix("ash.")?;
        let root = InstallContext::current()
            .bundled_resource_directory(Path::new("extensions").join(name))?;
        Self::load(app, root, home, policy)
    }

    fn load(
        app: &'static ash_connectors::App,
        root: PathBuf,
        home: &Path,
        policy: Arc<EditorExtensionPolicy>,
    ) -> Option<Arc<Self>> {
        let manifest = std::fs::read(root.join("package.json")).ok()?;
        let value: serde_json::Value = serde_json::from_slice(&manifest).ok()?;
        if value["publisher"] != "ash" || value["name"] != app.id.strip_prefix("ash.")? {
            return None;
        }
        let declarations: Contributions =
            serde_json::from_value(value["ashAgentPlugin"].clone()).ok()?;
        for id in declarations.mcp_servers.iter().chain(&declarations.skills) {
            ash_config::SkillName::new(id.as_str()).ok()?;
        }
        let root = root.join("server");
        if !root.symlink_metadata().ok()?.is_dir() {
            return None;
        }
        let mut digest = sha2::Sha256::new();
        digest.update(manifest);
        let mut files = std::fs::read_dir(&root)
            .ok()?
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        files.sort_by_key(|entry| entry.file_name());
        for file in files {
            if !file.file_type().ok()?.is_file() {
                return None;
            }
            digest.update(file.file_name().as_encoded_bytes());
            digest.update(sha2::Sha256::digest(std::fs::read(file.path()).ok()?));
        }
        Some(Arc::new(Self {
            app,
            root,
            home: home.to_owned(),
            policy,
            servers: declarations.mcp_servers,
            skills: declarations.skills,
            digest: format!("{:x}", digest.finalize()),
            generation: AtomicU64::new(0),
        }))
    }

    pub(crate) fn project_skills(
        &self,
        config: &mut ash_config::SkillsConfig,
    ) -> Result<(), String> {
        for name in &self.skills {
            let skill = ash_config::SkillName::new(name.as_str()).map_err(|e| e.to_string())?;
            let mut disable = |source: &str| -> Result<(), String> {
                let id = ash_config::SkillSourceId::new(source).map_err(|e| e.to_string())?;
                config
                    .enablement
                    .entry(id)
                    .or_default()
                    .insert(skill.clone(), ash_config::SkillEnablement::Disabled);
                Ok(())
            };
            if !self.policy.is_extension_enabled(self.app.id) {
                disable("builtin:skill-source:ash-release")?;
            }
            for package in self.app.packages {
                disable(&format!("extension_packages-{package}:skill-source:{name}"))?;
            }
        }
        Ok(())
    }

    pub(crate) fn servers(self: &Arc<Self>) -> Vec<StandaloneMcpServer> {
        if !self.policy.is_extension_enabled(self.app.id) {
            return Vec::new();
        }
        let (python, lease) = match ash_package_store::tools::resolve(&self.home, "python") {
            Ok(runtime) => (runtime.path, Some(runtime.lease)),
            Err(_) if cfg!(unix) => {
                let name = HostExecutableName::new("python3").expect("fixed executable name");
                let Ok(path) = SystemExecutables::current().find(&name) else {
                    return Vec::new();
                };
                (path, None)
            }
            Err(_) => return Vec::new(),
        };
        let fence = Arc::new(Fence {
            plugin: self.clone(),
            generation: self.generation.load(Ordering::Acquire),
            _lease: lease,
        });
        self.servers
            .iter()
            .filter_map(|name| {
                let script = self.root.join(format!("{name}.py"));
                if !script.symlink_metadata().ok()?.is_file() {
                    return None;
                }
                let id = McpServerId::new(format!("builtin:{}:mcp:{name}", self.app.id)).ok()?;
                StandaloneMcpServer::bundled_python(id, name, &python, &script, fence.clone()).ok()
            })
            .collect()
    }
}

impl BuiltInExtensionRuntime for BundledPlugin {
    fn id(&self) -> &str {
        self.app.id
    }
    // MCP owns process state. There is no separate extension host process.
    fn is_running(&self) -> bool {
        false
    }
    fn reconcile_enablement(&self) -> Result<(), ash_external_ext::ExtensionHostError> {
        self.generation.fetch_add(1, Ordering::AcqRel);
        Ok(())
    }
}

struct Fence {
    plugin: Arc<BundledPlugin>,
    generation: u64,
    _lease: Option<ash_package_store::PackageLease>,
}

struct Invocation;
impl RuntimeInvocationLease for Invocation {}

impl RuntimeInvocationFence for Fence {
    fn built_in_connector(&self) -> Option<BuiltInToolOwner<'_>> {
        Some(BuiltInToolOwner {
            extension_id: self.plugin.app.id,
            policy: &self.plugin.policy,
            revision: &self.plugin.digest,
        })
    }
    fn authorizes(&self) -> bool {
        self.plugin.generation.load(Ordering::Acquire) == self.generation
            && self.plugin.policy.is_extension_enabled(self.plugin.app.id)
    }
    fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>> {
        self.authorizes()
            .then(|| Box::new(Invocation) as Box<dyn RuntimeInvocationLease>)
    }
}

#[cfg(test)]
#[path = "bundled_tests.rs"]
mod tests;
