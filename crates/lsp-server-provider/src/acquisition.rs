use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::process::Stdio;
use std::time::Duration;
use std::time::Instant;

use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use ash_lsp::LanguageServerCommand;
use ash_package_store::CapabilityInstallError;
use ash_package_store::ExecutableRelease;
use ash_package_store::InstalledExecutable;

use crate::LanguageServerDefinition;
use crate::LanguageServerExecutableCandidates;
use crate::LanguageServerProvider;
use crate::LspServerLaunch;
use crate::ManagedNodeRuntime;
use crate::NodePackageLanguageServerProvider;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;

/// One verified launch and, for managed binaries, its package lifetime.
pub struct ManagedLanguageServer {
    definition: LanguageServerDefinition,
}

impl ManagedLanguageServer {
    /// Keeps the exact acquired language-server generation available to the process.
    pub fn with_lease(self, lease: impl Send + Sync + 'static) -> Self {
        Self {
            definition: self.definition.with_lease(lease),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ManagedLanguageServerError {
    #[error("language server is not runnable at {0}")]
    Unavailable(PathBuf),
    #[error("language-server installation is unavailable: {0}")]
    Installation(String),
    #[error(transparent)]
    Package(#[from] ash_package_store::CapabilityInstallError),
    #[error(transparent)]
    Definition(#[from] crate::LspServerResolverError),
    #[error(transparent)]
    Provider(#[from] crate::LanguageServerProviderError),
}

/// A product extension owns executable selection and acquisition policy. Only trusted built-in
/// packages may supply this declaration; discovery does not execute probes or download assets.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageServerAcquisition {
    pub id: String,
    pub languages: Vec<String>,
    /// An uninstalled marketplace route is discoverable, but never starts or downloads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marketplace_package: Option<String>,
    /// Yields to another enabled server for the declared language.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fallback: bool,
    #[serde(flatten)]
    launch: AcquisitionLaunch,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
enum AcquisitionLaunch {
    Executable(ExecutableAcquisition),
    BundledNode(BundledNodeAcquisition),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExecutableAcquisition {
    executable: String,
    /// Forward only the settings section named by this server's own id.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    initialize_from_settings: bool,
    /// Empty skips PATH discovery and uses an explicit executable or the pinned release.
    #[serde(default)]
    probe_args: Vec<String>,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initialization_options: Option<serde_json::Value>,
    #[serde(default)]
    environment: BTreeMap<String, String>,
    // Accept legacy v1 declarations without letting project markers affect activation or
    // launch identity. Current declarations omit this metadata.
    #[serde(default, skip_serializing)]
    workspace_files: Vec<String>,
    releases: Vec<ExecutableRelease>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BundledNodeAcquisition {
    runtime: BundledRuntime,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    desktop_capability: Option<String>,
    #[serde(default)]
    entrypoint: String,
    #[serde(default)]
    runtime_packages: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initialization_options: Option<serde_json::Value>,
    #[serde(default)]
    settings: BTreeMap<String, serde_json::Value>,
    #[serde(skip)]
    bound_entrypoint: Option<PathBuf>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum BundledRuntime {
    Node,
}

impl LanguageServerAcquisition {
    /// Compares normalized declarations, including every pinned release and launch option.
    pub fn same_policy(&self, other: &Self) -> bool {
        match (serde_json::to_value(self), serde_json::to_value(other)) {
            (Ok(left), Ok(right)) => {
                left == right && self.bound_entrypoint() == other.bound_entrypoint()
            }
            _ => false,
        }
    }

    /// Decodes and validates the versioned contribution at the extension package boundary.
    pub fn from_contribution(
        value: serde_json::Value,
    ) -> Result<Vec<Self>, ManagedLanguageServerError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Contribution {
            version: u32,
            servers: Vec<LanguageServerAcquisition>,
        }
        let contribution: Contribution = serde_json::from_value(value)
            .map_err(|error| ManagedLanguageServerError::Installation(error.to_string()))?;
        let valid_name = |name: &str| {
            !name.is_empty()
                && name.len() <= 128
                && name
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        };
        if !matches!(contribution.version, 1 | 2)
            || contribution.servers.is_empty()
            || contribution.servers.len() > 32
        {
            return Err(ManagedLanguageServerError::Installation(
                "unsupported language-server contribution".into(),
            ));
        }
        let mut ids = std::collections::BTreeSet::new();
        for server in &contribution.servers {
            if !valid_name(&server.id)
                || server.marketplace_package.as_deref().is_some_and(|id| {
                    !id.split_once('@').is_some_and(|(plugin, registry)| {
                        valid_name(registry)
                            && plugin.split_once('.').is_some_and(|(publisher, name)| {
                                valid_name(publisher) && valid_name(name)
                            })
                    })
                })
                || !ids.insert(&server.id)
                || server.languages.is_empty()
                || server.languages.len() > 32
                || (server.fallback && server.languages.len() != 1)
                || server.languages.iter().any(|id| !valid_name(id))
            {
                return Err(ManagedLanguageServerError::Installation(
                    "invalid language-server contribution".into(),
                ));
            }
            let valid_launch = match &server.launch {
                AcquisitionLaunch::Executable(recipe) => {
                    contribution.version == 1
                        && valid_name(&recipe.executable)
                        && recipe.probe_args.len() <= 16
                        && !recipe
                            .probe_args
                            .iter()
                            .any(|arg| arg.len() > 1024 || arg.contains('\0'))
                        && recipe.args.len() <= 16
                        && !recipe
                            .args
                            .iter()
                            .any(|arg| arg.len() > 1024 || arg.contains('\0'))
                        && recipe.environment.len() <= 32
                        && !recipe.environment.iter().any(|(key, value)| {
                            key.is_empty()
                                || key.contains(['=', '\0'])
                                || value.contains('\0')
                                || value.len() > 4096
                        })
                        && recipe.workspace_files.len() <= 16
                        && !recipe.workspace_files.iter().any(|name| {
                            name.is_empty()
                                || name.contains(['/', '\\', '\0'])
                                || name == "."
                                || name == ".."
                        })
                        && !recipe.releases.is_empty()
                        && recipe.releases.len() <= 32
                }
                AcquisitionLaunch::BundledNode(recipe) => {
                    contribution.version == 2
                        && recipe.desktop_capability.as_deref().is_none_or(valid_name)
                        && !(recipe.desktop_capability.is_some()
                            && server.marketplace_package.is_some())
                        && recipe.entrypoint.len() <= 1024
                        && !recipe.entrypoint.contains(['\\', ':', '\0'])
                        && ((recipe.entrypoint.is_empty() && server.marketplace_package.is_some())
                            || recipe
                                .entrypoint
                                .split('/')
                                .all(|part| !matches!(part, "" | "." | "..")))
                        && recipe.runtime_packages.len() <= 16
                        && recipe.runtime_packages.iter().all(|name| {
                            !name.is_empty()
                                && name.len() <= 128
                                && !name.contains("..")
                                && name.bytes().all(|b| {
                                    b.is_ascii_lowercase()
                                        || b.is_ascii_digit()
                                        || b"@/._-".contains(&b)
                                })
                        })
                }
            };
            if !valid_launch {
                return Err(ManagedLanguageServerError::Installation(
                    "invalid language-server contribution".into(),
                ));
            }
        }
        Ok(contribution.servers)
    }

    /// A logical product capability. Only the host may authorize its owner and location.
    pub fn desktop_capability(&self) -> Option<&str> {
        match &self.launch {
            AcquisitionLaunch::BundledNode(recipe) => recipe.desktop_capability.as_deref(),
            AcquisitionLaunch::Executable(_) => None,
        }
    }

    /// Whether the server is supplied by the built-in extension instead of a native release.
    pub fn bundled(&self) -> bool {
        matches!(self.launch, AcquisitionLaunch::BundledNode(_))
    }

    /// Apply the product's protocol defaults to the signed server or its local override.
    pub fn apply_node_defaults(
        &self,
        mut definition: LanguageServerDefinition,
    ) -> LanguageServerDefinition {
        if let AcquisitionLaunch::BundledNode(recipe) = &self.launch {
            if let Some(options) = &recipe.initialization_options {
                definition = definition.with_initialization_options(options.clone());
            }
            definition = definition.with_settings(recipe.settings.clone());
        }
        definition
    }

    /// Binds a bundled script to the immutable, product-owned package selected by discovery.
    pub fn bind_package(&mut self, package_root: &Path) -> Result<(), ManagedLanguageServerError> {
        if let AcquisitionLaunch::BundledNode(recipe) = &mut self.launch {
            let root = package_root
                .canonicalize()
                .map_err(|error| ManagedLanguageServerError::Installation(error.to_string()))?;
            let entrypoint = crate::provider::canonical_regular_file(
                &root.join(&recipe.entrypoint),
                "bundled language server",
            )?;
            if !entrypoint.starts_with(&root) {
                return Err(ManagedLanguageServerError::Unavailable(entrypoint));
            }
            recipe.bound_entrypoint = Some(entrypoint);
        }
        Ok(())
    }

    fn bound_entrypoint(&self) -> Option<&Path> {
        match &self.launch {
            AcquisitionLaunch::Executable(_) => None,
            AcquisitionLaunch::BundledNode(recipe) => recipe.bound_entrypoint.as_deref(),
        }
    }

    /// Explicit overrides are authoritative. Otherwise probe PATH in the workspace's toolchain
    /// context before invoking the managed installer. Merely listing languages never calls this.
    pub async fn resolve(
        &self,
        dir_root: &Path,
        explicit: Option<(&Path, &[String])>,
        candidates: &(dyn LanguageServerExecutableCandidates + Sync),
        environment: &BTreeMap<String, String>,
        install: impl AsyncFnOnce() -> Result<InstalledExecutable, ManagedLanguageServerError>,
        node_runtime: impl FnOnce() -> Result<ManagedNodeRuntime, ManagedLanguageServerError>,
    ) -> Result<ManagedLanguageServer, ManagedLanguageServerError> {
        let recipe = match &self.launch {
            AcquisitionLaunch::Executable(recipe) => recipe,
            AcquisitionLaunch::BundledNode(recipe) => {
                let definition = if let Some((path, _)) = explicit {
                    // A configured executable needs neither the downloaded bundle nor Node.
                    crate::resolve_executable(&self.id, &self.languages, path, dir_root)?
                } else {
                    let entrypoint = recipe.bound_entrypoint.as_ref().ok_or_else(|| {
                        ManagedLanguageServerError::Installation(
                            "bundled language server has no package binding".into(),
                        )
                    })?;
                    let provider = NodePackageLanguageServerProvider::new(
                        &self.id,
                        self.languages.iter().cloned(),
                        entrypoint,
                        node_runtime()?,
                    )?;
                    provider.definition(dir_root, LspServerLaunch::Packaged)?
                };
                let definition = self.apply_node_defaults(definition);
                return Ok(ManagedLanguageServer {
                    definition: definition.with_launch_options(&[], environment),
                });
            }
        };
        // User overrides have the same precedence during probing and the eventual launch.
        let mut effective_environment = recipe.environment.clone();
        effective_environment.extend(environment.clone());
        let paths = match explicit {
            Some((path, _)) => vec![path.to_path_buf()],
            None if recipe.probe_args.is_empty() => Vec::new(),
            None => candidates.candidates(&recipe.executable)?,
        };
        // A custom executable with arguments owns its entire command. Use the recipe's
        // arguments for automatic selection and for a path override without arguments.
        let args = if explicit.is_some_and(|(_, args)| !args.is_empty()) {
            &[]
        } else {
            recipe.args.as_slice()
        };
        for path in paths {
            let Some(canonical) =
                crate::provider::canonical_executable(&path, "language server").ok()
            else {
                continue;
            };
            let Ok(path) = std::path::absolute(path) else {
                continue;
            };
            if recipe.probe_args.is_empty()
                || Self::probe(&path, &recipe.probe_args, dir_root, &effective_environment)
            {
                let command = LanguageServerCommand::new(canonical);
                #[cfg(unix)]
                let command = command.with_argv0(path);
                let definition = self.native_definition(
                    recipe,
                    command,
                    dir_root,
                    args,
                    &effective_environment,
                )?;
                return Ok(ManagedLanguageServer { definition });
            }
        }
        if let Some((path, _)) = explicit {
            return Err(ManagedLanguageServerError::Unavailable(path.to_path_buf()));
        }
        let installed = install().await?;
        // The store verified the exact binary. LSP initialization already verifies it can run.
        let definition = self.native_definition(
            recipe,
            LanguageServerCommand::new(installed.path),
            dir_root,
            args,
            &effective_environment,
        )?;
        Ok(ManagedLanguageServer {
            definition: definition.with_lease(installed.lease),
        })
    }

    /// Uses a product-pinned upstream release, with no GitHub API or latest-version lookup.
    /// Cache reuse is silent; `on_download` runs only when the store must fetch the release.
    pub async fn install(
        &self,
        home: &Path,
        download: impl AsyncFnOnce(&HttpRequest) -> Result<HttpResponse, CapabilityInstallError>,
    ) -> Result<InstalledExecutable, ManagedLanguageServerError> {
        let AcquisitionLaunch::Executable(recipe) = &self.launch else {
            return Err(ManagedLanguageServerError::Installation(
                "bundled language servers do not require acquisition".into(),
            ));
        };
        let suffix = match std::env::consts::OS {
            "macos" => "apple-darwin",
            "linux" => "unknown-linux-gnu",
            "windows" => "pc-windows-msvc",
            _ => {
                return Err(ManagedLanguageServerError::Installation(
                    "unsupported operating system".into(),
                ));
            }
        };
        let target = format!("{}-{suffix}", std::env::consts::ARCH);
        let release = recipe
            .releases
            .iter()
            .find(|release| release.target == target)
            .ok_or_else(|| {
                ManagedLanguageServerError::Installation(format!("unsupported target {target}"))
            })?;
        Ok(ash_package_store::install_executable(
            home,
            &self.id,
            &recipe.executable,
            release,
            download,
        )
        .await?)
    }

    fn probe(
        path: &Path,
        args: &[String],
        dir_root: &Path,
        environment: &BTreeMap<String, String>,
    ) -> bool {
        // Preserve the invocation name for toolchain proxies that dispatch using argv[0].
        let Ok(mut child) = Command::new(path)
            .args(args)
            .current_dir(dir_root)
            .envs(environment)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(status)) => break status.success(),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Ok(None) | Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
            }
        }
    }

    fn native_definition(
        &self,
        recipe: &ExecutableAcquisition,
        command: LanguageServerCommand,
        dir_root: &Path,
        args: &[String],
        environment: &BTreeMap<String, String>,
    ) -> Result<LanguageServerDefinition, ManagedLanguageServerError> {
        let mut definition = LanguageServerDefinition::new(
            &self.id,
            self.languages.iter().cloned(),
            command.with_current_dir(dir_root),
        )?
        .with_launch_options(args, environment);
        if recipe.initialize_from_settings {
            definition = definition.with_initialization_from_settings();
        }
        if let Some(options) = &recipe.initialization_options {
            definition = definition.with_initialization_options(options.clone());
        }
        Ok(definition)
    }
}

impl ManagedLanguageServer {
    pub fn definition(&self) -> &LanguageServerDefinition {
        &self.definition
    }
}

#[cfg(test)]
#[path = "acquisition_tests.rs"]
mod tests;
