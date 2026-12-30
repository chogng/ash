use crate::AshExtensionSourceConfig;
use crate::ExtensionSourceDescription;
use crate::ExtensionSourcesSnapshot;
use crate::sources::source_provider;
use ash_utils_plugins::ExtensionSourceId;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use crate::AcquireCapabilityRequest;
use crate::AcquiredCapability;
use crate::ArtifactHandle;
use crate::CapabilityDescriptor;
use crate::CapabilityKind;
use crate::CapabilityLease;
use crate::CapabilityRef;
use crate::DownloadPackageRequest;
use crate::ExtensionPackagePayload;
use crate::ExtensionPackageService;
use crate::ExtensionSources;
use crate::ExtensionsClientError;
use crate::ExtensionsErrorCode;
use crate::GetPackageRequest;
use crate::InstallPackageRequest;
use crate::InstallationState;
use crate::InstalledPackage;
use crate::ListInstalledRequest;
use crate::OpenResourceRequest;
use crate::PackageDetails;
use crate::PackageRef;
use crate::ReleaseCapabilityRequest;
use crate::ResourceContent;
use crate::SearchPackagesRequest;
use crate::SearchPackagesResult;
use crate::UninstallMode;
use crate::UninstallPackageRequest;
use crate::UpdatePackageRequest;
use serde::Deserialize;
use serde::Serialize;

use crate::extension_packages_activation as activation;
use crate::extension_packages_store::Store;
use crate::extension_packages_store::opaque_id;
use crate::mcp_runtime::Environment;
use crate::mcp_runtime::McpInterpreter;
use crate::mcp_runtime::McpLaunch;
use crate::mcp_runtime::Preparation;
use crate::mcp_runtime::Resolver;
use crate::mcp_runtime::RuntimeKind;
use crate::registry::catalog::OfflineRelease;

/// Ash's local owner for installed Plugin packages and capability leases.
///
/// The manager receives named providers for source discovery and verified packages. All
/// artifact storage, installation state, update/uninstall behavior, resource access, and leases
/// remain local to the Ash profile.
pub struct ExtensionPackageManager {
    interpreters: Box<Resolver>,
    offline: Box<dyn Fn() -> Arc<OfflinePluginCatalog> + Send + Sync>,
    providers: Mutex<ExtensionSources>,
    store: Store,
    runtime: Mutex<RuntimeState>,
    update_check: Mutex<()>,
    lease_sequence: AtomicU64,
    session_nonce: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct DurableState {
    #[serde(default)]
    update_policy: ExtensionUpdatePolicy,
    #[serde(default)]
    update_policy_revision: u64,
    #[serde(default)]
    sources: BTreeMap<ash_utils_plugins::ExtensionSourceId, crate::AshExtensionSourceConfig>,
    #[serde(default)]
    source_revision: u64,
    installations: BTreeMap<String, InstallationRecord>,
}

/// Profile-wide registry update policy; bundled product packages follow product updates.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionUpdatePolicy {
    pub auto_check_updates: bool,
    pub auto_update: bool,
}

impl Default for ExtensionUpdatePolicy {
    fn default() -> Self {
        Self {
            auto_check_updates: true,
            auto_update: false,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AvailableExtensionUpdate {
    pub installation_id: String,
    pub current: PackageRef,
    pub available: PackageRef,
}

/// A reconstructable check result plus the authoritative persisted policy and revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExtensionUpdatesSnapshot {
    pub revision: u64,
    pub policy: ExtensionUpdatePolicy,
    pub checking: bool,
    pub last_checked_at: Option<u64>,
    pub available: Vec<AvailableExtensionUpdate>,
    pub updated: Vec<PackageRef>,
    pub failures: Vec<String>,
}

#[derive(Default)]
struct UpdateCheckState {
    checking: bool,
    last_checked_at: Option<u64>,
    available: Vec<AvailableExtensionUpdate>,
    updated: Vec<PackageRef>,
    failures: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InstallationRecord {
    // Unknown for installations made before the manager recorded this timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_installed_at: Option<u64>,
    #[serde(default)]
    payload_bytes: Option<u64>,
    // Rebuild from the verified locks on startup, including for pre-existing installations.
    #[serde(skip)]
    cache_keys: Option<BTreeSet<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<crate::PackageSummary>,
    pub installation_id: String,
    pub package: PackageRef,
    pub state: InstallationState,
    pub capabilities: Vec<CapabilityRecord>,
    #[serde(default)]
    product_runtime_authority: Option<String>,
    // A scoped file service is still an updatable plugin. Never interpret its
    // publisher pin as authority for an editor, skill or another MCP server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file_runtime_authority: Option<String>,
    // Content-derived installation IDs can be reused after uninstall/reinstall. In-flight
    // updates must retain this process-local incarnation; no update survives a restart.
    #[serde(skip)]
    generation: u64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CapabilityRecord {
    pub descriptor: CapabilityDescriptor,
    pub path: String,
    #[serde(default)]
    pub runtime: Option<String>,
    #[serde(default)]
    pub language_ids: Vec<String>,
}

/// A locally verified capability source for trusted in-process runtime adapters.
///
/// This handle is never serialized or projected through App Server. Product runtimes may use its
/// host path only to construct their own validated, read-only source handles; remote clients must
/// continue to use capability leases and opaque resources.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalCapabilitySource {
    first_installed_at: Option<u64>,
    installation_generation: u64,
    package: PackageRef,
    capability: CapabilityRef,
    kind: CapabilityKind,
    id: String,
    runtime: Option<String>,
    language_ids: Vec<String>,
    package_root: PathBuf,
    data_root: PathBuf,
    relative_path: String,
    host_path: PathBuf,
    product_runtime: bool,
    file_runtime: Option<&'static str>,
    editor_extension_root: Option<PathBuf>,
}

/// Independently verified sources. A damaged package cannot hide healthy installations or
/// prevent a consumer from retiring a source that has been removed or disabled.
pub struct LocalCapabilitySourceSnapshot {
    pub sources: Vec<LocalCapabilitySource>,
    pub failures: Vec<(PackageRef, ExtensionsClientError)>,
}

impl LocalCapabilitySource {
    /// Stable across upgrades and scoped to the profile and source-qualified package ID.
    pub fn data_root(&self) -> &std::path::Path {
        &self.data_root
    }

    /// Describes an exact Skill without exposing package naming conventions to its consumer.
    pub fn skill_root(&self) -> Option<ash_utils_plugins::PluginSkillRoot> {
        (self.kind == CapabilityKind::Skill).then(|| ash_utils_plugins::PluginSkillRoot {
            path: self.host_path.clone(),
            source: ash_utils_plugins::PluginSkillSource::Extensions,
            first_installed_at: self.first_installed_at,
            plugin_id: self.package.id.clone(),
            skill_name: self.id.clone(),
        })
    }

    /// True only for exact installed bytes downloaded under a product-pinned
    /// publisher delegation whose trust authority is still selected by this host.
    pub fn is_product_runtime(&self) -> bool {
        self.product_runtime
    }

    /// A reviewed file service may use only its designated host worker. The
    /// transport must also validate the managed server and its access requests.
    pub fn allows_file_runtime(&self, runtime: &str) -> bool {
        self.is_product_runtime() || self.file_runtime == Some(runtime)
    }

    /// Exact editor asset root declared by the same verified package. Executable
    /// consumers may read their sidecar here without guessing a directory layout.
    pub fn editor_extension_root(&self) -> Option<&std::path::Path> {
        self.editor_extension_root.as_deref()
    }

    pub fn package(&self) -> &PackageRef {
        &self.package
    }

    pub fn installation_id(&self) -> String {
        installation_id(&self.package)
    }

    pub fn capability(&self) -> &CapabilityRef {
        &self.capability
    }

    pub fn kind(&self) -> CapabilityKind {
        self.kind
    }

    pub fn id(&self) -> &str {
        &self.id
    }

    pub fn runtime(&self) -> Option<&str> {
        self.runtime.as_deref()
    }

    pub fn language_ids(&self) -> &[String] {
        &self.language_ids
    }

    /// Returns the verified immutable artifact root for trusted in-process adapters.
    pub fn package_root(&self) -> &std::path::Path {
        &self.package_root
    }

    /// Returns this capability's signed package-relative path.
    pub fn relative_path(&self) -> &str {
        &self.relative_path
    }

    pub fn host_path(&self) -> &std::path::Path {
        &self.host_path
    }
}

#[derive(Default)]
struct RuntimeState {
    preparing: usize,
    retired_artifacts: BTreeSet<String>,
    environments: BTreeMap<String, Arc<Environment>>,
    durable: DurableState,
    update_check: UpdateCheckState,
    leases: BTreeMap<String, LeaseRecord>,
    generation: u64,
    subscribers: Vec<mpsc::Sender<u64>>,
}

struct LeaseRecord {
    lease: CapabilityLease,
}

// Preparing a package may populate the cache before it commits. Do not collect any
// entries until all concurrent attempts have either committed or rolled back.
struct Preparing<'a>(&'a ExtensionPackageManager);

impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.runtime.lock() {
            state.preparing -= 1;
            if state.preparing == 0 {
                state.prune_cache(&self.0.store);
            }
        }
    }
}

impl RuntimeState {
    fn commit_installations(
        &mut self,
        store: &Store,
        durable: DurableState,
    ) -> Result<(), ExtensionsClientError> {
        store.write_state(&durable)?;
        for (id, record) in &self.durable.installations {
            if !durable.installations.contains_key(id) {
                self.retired_artifacts.insert(record.package.digest.clone());
            }
        }
        self.durable = durable;
        if self.preparing == 0 {
            self.prune_cache(store);
        }
        Ok(())
    }

    fn prune_cache(&mut self, store: &Store) {
        // Sources and versions can share a payload. Pending removals still own it.
        for record in self.durable.installations.values() {
            self.retired_artifacts.remove(&record.package.digest);
        }
        for digest in std::mem::take(&mut self.retired_artifacts) {
            store.remove_artifact(&digest);
        }
        let mut retained = BTreeSet::new();
        for record in self.durable.installations.values() {
            // A missing or damaged lock must not cost another offline installation its cache.
            let Some(keys) = &record.cache_keys else {
                return;
            };
            retained.extend(keys.iter().map(String::as_str));
        }
        crate::mcp_runtime::prune(&store.runtime_root(), &retained);
    }
}

enum InstallationOperation<'a> {
    Install,
    Update(&'a InstallationRecord, UpdateMode),
}

#[derive(Clone, Copy)]
enum UpdateMode {
    Manual,
    Automatic,
}

/// A completely validated snapshot of detached product release metadata.
/// No archive, workspace or registry input can add entries to it.
#[derive(Default)]
pub struct OfflinePluginCatalog(BTreeMap<String, OfflineRelease>);

impl OfflinePluginCatalog {
    pub fn parse(bytes: &[u8]) -> Result<Self, ExtensionsClientError> {
        OfflineRelease::catalog(bytes).map(Self)
    }

    fn release(&self, package: &PackageRef) -> Option<&OfflineRelease> {
        self.0
            .get(&package.digest)
            .filter(|release| release.matches(package))
    }
}

impl ExtensionPackageManager {
    pub fn with_offline_plugins(self, catalog: &[u8]) -> Result<Self, ExtensionsClientError> {
        let snapshot = Arc::new(OfflinePluginCatalog::parse(catalog)?);
        Ok(self.with_offline_catalog(move || Arc::clone(&snapshot)))
    }

    /// Only the product host supplies this source. Pin one snapshot per operation,
    /// including the conflict check at the point an installation becomes visible.
    pub fn with_offline_catalog(
        mut self,
        source: impl Fn() -> Arc<OfflinePluginCatalog> + Send + Sync + 'static,
    ) -> Self {
        self.offline = Box::new(source);
        self
    }

    pub fn install_offline(
        &self,
        archive: crate::PluginArchive,
    ) -> Result<InstalledPackage, ExtensionsClientError> {
        let (digest, contents) = archive.into_bundle()?;
        let catalog = (self.offline)();
        let release = catalog
            .0
            .get(digest.as_str())
            .ok_or_else(ExtensionsClientError::package_untrusted)?;
        let payload = release.payload(contents);
        self.install_downloaded(&payload, InstallationOperation::Install, &catalog)
    }

    fn installed_release(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<PackageRef>, ExtensionsClientError> {
        Ok(self
            .lock_runtime()?
            .durable
            .installations
            .values()
            .find(|record| {
                record.package.id == id
                    && record.package.version == version
                    && record.state == InstallationState::Installed
            })
            .map(|record| record.package.clone()))
    }

    /// Only product composition supplies interpreters. Other embeddings fail closed
    /// on managed definitions, without searching the user's PATH.
    pub fn with_mcp_interpreters(
        mut self,
        resolve: impl Fn(RuntimeKind) -> Option<McpInterpreter> + Send + Sync + 'static,
    ) -> Self {
        self.interpreters = Box::new(resolve);
        self
    }

    /// Rebind to the currently enabled interpreter. After a restart only locally
    /// verified archives may be used to recreate a private environment.
    pub fn mcp_launch(
        &self,
        source: &LocalCapabilitySource,
    ) -> Result<McpLaunch, ExtensionsClientError> {
        let cached = {
            let state = self.lock_runtime()?;
            self.validate_local_source(&state.durable, source)?;
            state.environments.get(&source.capability.id).cloned()
        };
        if source.kind != CapabilityKind::Mcp {
            return Err(capability_not_found());
        }
        let crate::McpDefinition::Stdio {
            schema_version: 1,
            command,
            runtime: Some(lock),
            ..
        } = activation::parse_mcp(
            &self.store,
            &source.package,
            &source.relative_path,
            &source.id,
        )?
        else {
            return Err(capability_not_found());
        };
        lock.validate(&command)
            .map_err(crate::mcp_runtime::invalid)?;
        let interpreter = lock.interpreter(&self.interpreters)?;
        let environment = if let Some(environment) = cached.filter(|env| env.matches(&interpreter))
        {
            environment
        } else {
            let environment = lock.prepare(
                &self.store.runtime_root(),
                source.package_root(),
                &interpreter,
                Preparation::Offline,
            )?;
            let mut state = self.lock_runtime()?;
            self.validate_local_source(&state.durable, source)?;
            state
                .environments
                .insert(source.capability.id.clone(), Arc::clone(&environment));
            environment
        };
        Ok(McpLaunch {
            environment,
            _lease: interpreter.lease,
        })
    }

    fn source_providers(&self) -> Result<ExtensionSources, ExtensionsClientError> {
        self.providers
            .lock()
            .map(|sources| sources.clone())
            .map_err(|_| ExtensionsClientError::storage())
    }

    /// Pins an exact verified source for a trusted product consumer. This grants package
    /// retention only; executable admission is checked by that consumer's separate authority.
    pub fn acquire_local_source(
        &self,
        source: &LocalCapabilitySource,
    ) -> Result<CapabilityLease, ExtensionsClientError> {
        let mut runtime = self.lock_runtime()?;
        let installation_id = self.validate_local_source(&runtime.durable, source)?;
        Ok(self.insert_lease(&mut runtime, source.capability.clone(), installation_id))
    }

    /// Checks the exact retained artifact before a product consumer admits new work.
    pub fn local_source_is_current(&self, source: &LocalCapabilitySource) -> bool {
        self.lock_runtime()
            .is_ok_and(|runtime| self.validate_local_source(&runtime.durable, source).is_ok())
    }

    /// Check the live installation without cloning the whole catalog for each tool.
    /// Dispatch still acquires and verifies the actual capability.
    pub fn is_installed_mcp(&self, installation: &str, source: &LocalCapabilitySource) -> bool {
        self.lock_runtime().is_ok_and(|runtime| {
            runtime
                .durable
                .installations
                .get(installation)
                .is_some_and(|entry| {
                    entry.state == InstallationState::Installed
                        && entry.generation == source.installation_generation
                        && entry.package == source.package
                        && entry.capabilities.iter().any(|item| {
                            item.descriptor.reference == source.capability
                                && item.descriptor.kind == CapabilityKind::Mcp
                                && self
                                    .validate_runtime_authority(
                                        &runtime.durable,
                                        entry,
                                        item,
                                        source,
                                    )
                                    .is_ok()
                        })
                })
        })
    }

    fn validate_local_source(
        &self,
        durable: &DurableState,
        source: &LocalCapabilitySource,
    ) -> Result<String, ExtensionsClientError> {
        let (installation, capability) = find_capability(durable, &source.capability)?;
        self.ensure_supported_package(&installation.package)?;
        if installation.state != InstallationState::Installed
            || installation.generation != source.installation_generation
            || installation.package != source.package
            || capability.descriptor.id != source.id
            || capability.descriptor.kind != source.kind
            || capability.path != source.relative_path
            || self
                .store
                .verified_package_path(&installation.package, &capability.path)?
                != source.host_path
        {
            return Err(installation_in_use());
        }
        self.validate_runtime_authority(durable, installation, capability, source)?;
        Ok(installation.installation_id.clone())
    }

    fn validate_runtime_authority(
        &self,
        durable: &DurableState,
        installation: &InstallationRecord,
        capability: &CapabilityRecord,
        source: &LocalCapabilitySource,
    ) -> Result<(), ExtensionsClientError> {
        let product_runtime = installation.product_runtime_authority.is_some()
            && installation.product_runtime_authority
                == self.product_runtime_authority(&installation.package.id, durable)?;
        if source.product_runtime != product_runtime
            || source.file_runtime != self.file_runtime(installation, capability, durable)?
        {
            return Err(ExtensionsClientError::package_untrusted());
        }
        Ok(())
    }

    fn insert_lease(
        &self,
        runtime: &mut RuntimeState,
        capability: CapabilityRef,
        installation_id: String,
    ) -> CapabilityLease {
        let sequence = self
            .lease_sequence
            .fetch_add(1, Ordering::Relaxed)
            .to_string();
        let lease = CapabilityLease {
            id: opaque_id("lease", &[&self.session_nonce, &sequence, &capability.id]),
            capability,
            installation_id,
        };
        runtime.leases.insert(
            lease.id.clone(),
            LeaseRecord {
                lease: lease.clone(),
            },
        );
        lease
    }

    /// Opens one profile-owned installation store over its explicitly registered sources.
    pub fn open(
        state_root: impl Into<PathBuf>,
        mut providers: ExtensionSources,
    ) -> Result<Self, ExtensionsClientError> {
        let store = Store::open(state_root.into())?;
        let mut durable: DurableState = store.read_state()?;
        if durable.update_policy.auto_update && !durable.update_policy.auto_check_updates {
            return Err(ExtensionsClientError::local_storage(
                "invalid persisted extension update policy",
            ));
        }
        crate::sources::restore_sources(&mut providers, &durable.sources, &store)?;
        let mut retired = BTreeSet::new();
        durable.installations.retain(|_, installation| {
            if installation.state == InstallationState::PendingRemoval {
                retired.insert(installation.package.digest.clone());
                return false;
            }
            true
        });
        let mut installations = BTreeMap::new();
        for (key, mut installation) in durable.installations {
            if key != installation.installation_id
                || key != installation_id(&installation.package)
                || crate::PluginVersion::new(&installation.package.version).is_err()
                || crate::PluginPackageDigest::new(&installation.package.digest).is_err()
            {
                return Err(ExtensionsClientError::storage());
            }
            if !installation.package.id.contains('@') {
                installation.package.id =
                    providers.legacy_id(&installation.package.id)?.to_string();
                installation.installation_id = installation_id(&installation.package);
            } else {
                ash_utils_plugins::PluginId::parse(&installation.package.id)
                    .map_err(|_| ExtensionsClientError::storage())?;
            }
            if installations
                .insert(installation.installation_id.clone(), installation)
                .is_some()
            {
                return Err(ExtensionsClientError::storage());
            }
        }
        durable.installations = installations;
        for installation in durable.installations.values_mut() {
            if installation.payload_bytes.is_none() {
                installation.payload_bytes = store
                    .verified_package_root(&installation.package)
                    .ok()
                    .and_then(|path| crate::mcp_runtime::directory_bytes(&path));
            }
            let mut keys = Some(BTreeSet::new());
            for capability in &mut installation.capabilities {
                if capability.descriptor.kind == CapabilityKind::Mcp {
                    match activation::descriptor(&store, &installation.package, capability) {
                        Ok((_, Some(lock))) => {
                            if let Some(keys) = &mut keys {
                                keys.extend(lock.cache_keys());
                            }
                        }
                        Ok((_, None)) => {}
                        Err(_) => keys = None,
                    }
                }
                // Refresh product review metadata for existing installations, including
                // releases which predate the desktop channel or lost their grant.
                crate::desktop_access::add_review_permission(
                    &installation.package,
                    capability.descriptor.kind,
                    &capability.descriptor.id,
                    &mut capability.descriptor.permissions,
                );
                capability.descriptor.reference = capability_reference(
                    &installation.installation_id,
                    capability.descriptor.kind,
                    &capability.descriptor.id,
                );
            }
            installation.cache_keys = keys;
        }
        store.write_state(&durable)?;
        let mut runtime = RuntimeState {
            durable,
            retired_artifacts: retired,
            generation: 1,
            ..RuntimeState::default()
        };
        runtime.prune_cache(&store);
        let session_nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| ExtensionsClientError::storage())?
            .as_nanos()
            .to_string();
        Ok(Self {
            interpreters: Box::new(|_| None),
            offline: Box::new(Arc::default),
            providers: Mutex::new(providers),
            store,
            runtime: Mutex::new(runtime),
            update_check: Mutex::new(()),
            lease_sequence: AtomicU64::new(1),
            session_nonce,
        })
    }

    /// Subscribes to committed installation-state changes for local domain adapters.
    pub fn subscribe(&self) -> Result<mpsc::Receiver<u64>, ExtensionsClientError> {
        let (sender, receiver) = mpsc::channel();
        self.lock_runtime()?.subscribers.push(sender);
        Ok(receiver)
    }

    /// Returns the current process-local installation generation.
    pub fn generation(&self) -> Result<u64, ExtensionsClientError> {
        Ok(self.lock_runtime()?.generation)
    }

    /// Identifies this process-local change stream for profile-level notification deduplication.
    pub fn change_source_id(&self) -> &str {
        &self.session_nonce
    }

    pub fn updates(&self) -> Result<ExtensionUpdatesSnapshot, ExtensionsClientError> {
        let runtime = self.lock_runtime()?;
        Ok(ExtensionUpdatesSnapshot {
            revision: runtime.durable.update_policy_revision,
            policy: runtime.durable.update_policy.clone(),
            checking: runtime.update_check.checking,
            last_checked_at: runtime.update_check.last_checked_at,
            available: runtime.update_check.available.clone(),
            updated: runtime.update_check.updated.clone(),
            failures: runtime.update_check.failures.clone(),
        })
    }

    pub fn set_update_policy(
        &self,
        policy: ExtensionUpdatePolicy,
        expected_revision: u64,
    ) -> Result<ExtensionUpdatesSnapshot, ExtensionsClientError> {
        if policy.auto_update && !policy.auto_check_updates {
            return Err(ExtensionsClientError::invalid_request(
                "automatic updates require automatic checks",
            ));
        }
        let mut runtime = self.lock_runtime()?;
        if runtime.durable.update_policy_revision != expected_revision {
            return Err(ExtensionsClientError::invalid_request(
                "extension update policy revision conflict",
            ));
        }
        let mut durable = runtime.durable.clone();
        durable.update_policy = policy;
        durable.update_policy_revision = durable
            .update_policy_revision
            .checked_add(1)
            .ok_or_else(ExtensionsClientError::storage)?;
        self.store.write_state(&durable)?;
        runtime.durable = durable;
        publish_change(&mut runtime)?;
        drop(runtime);
        self.updates()
    }

    /// Checks signed registries without granting execution to a new package identity.
    pub fn check_for_updates(&self) -> Result<ExtensionUpdatesSnapshot, ExtensionsClientError> {
        let _check = self
            .update_check
            .lock()
            .map_err(|_| ExtensionsClientError::storage())?;
        self.check_updates_now(|| false)
    }

    /// Called by the single profile worker. Failed sources are retried at the next hourly check.
    pub fn check_for_updates_if_due(
        &self,
        cancelled: &std::sync::atomic::AtomicBool,
    ) -> Result<(), ExtensionsClientError> {
        let _check = match self.update_check.try_lock() {
            Ok(check) => check,
            Err(std::sync::TryLockError::WouldBlock) => return Ok(()),
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err(ExtensionsClientError::storage());
            }
        };
        let runtime = self.lock_runtime()?;
        let now = unix_millis()?;
        if cancelled.load(Ordering::Acquire)
            || !runtime.durable.update_policy.auto_check_updates
            || runtime
                .update_check
                .last_checked_at
                .is_some_and(|last| now.saturating_sub(last) < 3_600_000)
        {
            return Ok(());
        }
        drop(runtime);
        self.check_updates_now(|| cancelled.load(Ordering::Acquire))
            .map(|_| ())
    }

    fn check_updates_now(
        &self,
        cancelled: impl Fn() -> bool,
    ) -> Result<ExtensionUpdatesSnapshot, ExtensionsClientError> {
        let installations = {
            let mut runtime = self.lock_runtime()?;
            runtime.update_check = UpdateCheckState {
                checking: true,
                last_checked_at: Some(unix_millis()?),
                ..Default::default()
            };
            publish_change(&mut runtime)?;
            runtime
                .durable
                .installations
                .values()
                .filter(|record| {
                    record.state == InstallationState::Installed
                        && record.product_runtime_authority.is_none()
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        let mut available = Vec::new();
        let mut updated = Vec::new();
        let mut failures = Vec::new();
        for installation in installations {
            if cancelled() {
                break;
            }
            let candidate = match self.get(GetPackageRequest {
                force_refresh: false,
                package_id: update_id(&installation.package.id).to_owned(),
                version: None,
            }) {
                Ok(details) => details,
                Err(_) => {
                    failures.push(installation.package.id.clone());
                    continue;
                }
            };
            let (Ok(current), Ok(next)) = (
                semver::Version::parse(&installation.package.version),
                semver::Version::parse(&candidate.package.version),
            ) else {
                failures.push(installation.package.id.clone());
                continue;
            };
            if next <= current || !next.pre.is_empty() {
                continue;
            }
            let apply = {
                let runtime = self.lock_runtime()?;
                // A concurrent uninstall or manual update retires this exact installation.
                let current = runtime
                    .durable
                    .installations
                    .get(&installation.installation_id);
                if !current.is_some_and(|record| {
                    record.package == installation.package
                        && record.generation == installation.generation
                        && record.state == InstallationState::Installed
                }) {
                    continue;
                }
                runtime.durable.update_policy.auto_update
            };
            let update = AvailableExtensionUpdate {
                installation_id: installation.installation_id.clone(),
                current: installation.package.clone(),
                available: candidate.package.clone(),
            };
            let review = candidate.capabilities.iter().any(|cap| {
                (cap.kind == CapabilityKind::Mcp && cap.permissions.is_empty())
                    || installation.needs_review(cap.kind, &cap.id, &cap.permissions)
            });
            if apply && !review && !cancelled() {
                match self.update_installation(
                    &installation,
                    Some(candidate.package.version),
                    UpdateMode::Automatic,
                ) {
                    Ok(installed) => updated.push(installed.package),
                    Err(_) => {
                        failures.push(installation.package.id);
                        available.push(update);
                    }
                }
            } else {
                available.push(update);
            }
        }
        let mut runtime = self.lock_runtime()?;
        runtime.update_check.checking = false;
        runtime.update_check.available = available;
        runtime.update_check.updated = updated;
        runtime.update_check.failures = failures;
        publish_change(&mut runtime)?;
        drop(runtime);
        self.updates()
    }

    /// Returns verified sources of one capability kind for trusted local runtime composition.
    ///
    /// The ordinary Extensions service contract intentionally exposes no filesystem paths. This
    /// local-only adapter revalidates the complete immutable artifact before returning a host
    /// handle and must not be used by transports or Renderer code.
    pub fn local_capability_sources(
        &self,
        kind: CapabilityKind,
    ) -> Result<Vec<LocalCapabilitySource>, ExtensionsClientError> {
        let snapshot = self.local_capability_source_snapshot(kind)?;
        if let Some((_, error)) = snapshot.failures.into_iter().next() {
            return Err(error);
        }
        Ok(snapshot.sources)
    }

    /// Verifies each installation independently for consumers that must reconcile revocations
    /// even when another package is unavailable. Storage failures still fail the whole snapshot.
    pub fn local_capability_source_snapshot(
        &self,
        kind: CapabilityKind,
    ) -> Result<LocalCapabilitySourceSnapshot, ExtensionsClientError> {
        self.local_capability_sources_for_kinds(&[kind])
    }

    /// Read related capabilities from one installation revision. In particular a change
    /// between loading a tool and its account binding must never expose it as standalone.
    pub fn local_capability_sources_for_kinds(
        &self,
        kinds: &[CapabilityKind],
    ) -> Result<LocalCapabilitySourceSnapshot, ExtensionsClientError> {
        let durable = self
            .runtime
            .lock()
            .map_err(|_| ExtensionsClientError::storage())?
            .durable
            .clone();
        let mut sources = Vec::new();
        let mut failures = Vec::new();
        for installation in durable
            .installations
            .values()
            .filter(|installation| installation.state == InstallationState::Installed)
            .filter(|installation| {
                installation
                    .capabilities
                    .iter()
                    .any(|entry| kinds.contains(&entry.descriptor.kind))
            })
        {
            match self.store.is_retired_package(&installation.package) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => {
                    failures.push((installation.package.clone(), error));
                    continue;
                }
            }
            for capability in installation
                .capabilities
                .iter()
                .filter(|capability| kinds.contains(&capability.descriptor.kind))
            {
                let source = (|| {
                    let mut editor_assets = installation
                        .capabilities
                        .iter()
                        .filter(|entry| entry.descriptor.kind == CapabilityKind::EditorExtension);
                    let editor_extension_root = editor_assets
                        .next()
                        .map(|entry| {
                            self.store
                                .verified_package_path(&installation.package, &entry.path)
                        })
                        .transpose()?;
                    if editor_assets.next().is_some() {
                        return Err(ExtensionsClientError::package_untrusted());
                    }
                    Ok(LocalCapabilitySource {
                        first_installed_at: installation.first_installed_at,
                        installation_generation: installation.generation,
                        editor_extension_root,
                        file_runtime: self.file_runtime(installation, capability, &durable)?,
                        product_runtime: installation.product_runtime_authority.is_some()
                            && installation.product_runtime_authority
                                == self.product_runtime_authority(
                                    &installation.package.id,
                                    &durable,
                                )?,
                        package: installation.package.clone(),
                        capability: capability.descriptor.reference.clone(),
                        kind: capability.descriptor.kind,
                        id: capability.descriptor.id.clone(),
                        runtime: capability.runtime.clone(),
                        language_ids: capability.language_ids.clone(),
                        package_root: self.store.verified_package_root(&installation.package)?,
                        data_root: self.store.data_root(&installation.package),
                        relative_path: capability.path.clone(),
                        host_path: self
                            .store
                            .verified_package_path(&installation.package, &capability.path)?,
                    })
                })();
                match source {
                    Ok(source) => sources.push(source),
                    Err(error) => failures.push((installation.package.clone(), error)),
                }
            }
        }
        sources.sort_by(|left, right| {
            (
                &left.package.id,
                &left.package.version,
                &left.id,
                &left.capability.id,
            )
                .cmp(&(
                    &right.package.id,
                    &right.package.version,
                    &right.id,
                    &right.capability.id,
                ))
        });
        Ok(LocalCapabilitySourceSnapshot { sources, failures })
    }

    fn file_runtime(
        &self,
        installation: &InstallationRecord,
        capability: &CapabilityRecord,
        durable: &DurableState,
    ) -> Result<Option<&'static str>, ExtensionsClientError> {
        let Some(pin) = &installation.file_runtime_authority else {
            return Ok(None);
        };
        let current = self.product_runtime_authority(&installation.package.id, durable)?;
        Ok(installation
            .reviewed_file_runtime(capability)
            .filter(|_| current.as_ref() == Some(pin)))
    }

    fn product_runtime_authority(
        &self,
        package_id: &str,
        durable: &DurableState,
    ) -> Result<Option<String>, ExtensionsClientError> {
        let id = ash_utils_plugins::PluginId::parse(package_id)
            .map_err(|_| ExtensionsClientError::package_untrusted())?;
        if durable.sources.contains_key(id.source_id()) {
            return Ok(None);
        }
        Ok(self
            .source_providers()?
            .product_runtime_authority(package_id))
    }

    fn begin_preparation(&self) -> Result<Preparing<'_>, ExtensionsClientError> {
        self.lock_runtime()?.preparing += 1;
        Ok(Preparing(self))
    }

    fn install_downloaded(
        &self,
        downloaded: &dyn ExtensionPackagePayload,
        operation: InstallationOperation<'_>,
        offline: &OfflinePluginCatalog,
    ) -> Result<InstalledPackage, ExtensionsClientError> {
        let _preparing = self.begin_preparation()?;
        let artifact = self.store.materialize(downloaded)?;
        self.ensure_supported_package(&artifact.package)?;
        let installation_id = installation_id(&artifact.package);
        let capabilities = downloaded
            .capabilities()
            .iter()
            .map(|capability| CapabilityRecord {
                descriptor: CapabilityDescriptor {
                    reference: capability_reference(
                        &installation_id,
                        capability.kind,
                        &capability.id,
                    ),
                    kind: capability.kind,
                    id: capability.id.clone(),
                    contract_version: "1".into(),
                    permissions: Vec::new(),
                    authentication_provider: None,
                },
                path: capability.path.clone(),
                runtime: capability.runtime.clone(),
                language_ids: capability.language_ids.clone(),
            })
            .collect::<Vec<_>>();
        let mut installation = InstallationRecord {
            first_installed_at: None,
            payload_bytes: Some(downloaded.expected_size_bytes()),
            cache_keys: Some(BTreeSet::new()),
            // Bind the display metadata to the same source-qualified identity as the payload.
            summary: downloaded.summary().map(|summary| crate::PackageSummary {
                id: artifact.package.id.clone(),
                version: artifact.package.version.clone(),
                ..summary.clone()
            }),
            product_runtime_authority: None,
            file_runtime_authority: None,
            generation: 0,
            installation_id: installation_id.clone(),
            package: artifact.package,
            state: InstallationState::Installed,
            capabilities,
        };
        let mut locks = Vec::new();
        for capability in &mut installation.capabilities {
            let (mut descriptor, lock) =
                activation::descriptor(&self.store, &installation.package, capability)?;
            if descriptor.kind == CapabilityKind::Mcp
                && downloaded
                    .mcp_permissions(&descriptor.id)
                    .is_some_and(|signed| signed != descriptor.permissions)
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
            // Product grants are independent of the registry's signed requests.
            crate::desktop_access::add_review_permission(
                &installation.package,
                descriptor.kind,
                &descriptor.id,
                &mut descriptor.permissions,
            );
            // Recheck the actual package before preparing or running any dependencies.
            if let InstallationOperation::Update(previous, UpdateMode::Automatic) = &operation
                && previous.needs_review(descriptor.kind, &descriptor.id, &descriptor.permissions)
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
            if let Some(lock) = lock {
                installation
                    .cache_keys
                    .get_or_insert_default()
                    .extend(lock.cache_keys());
                let interpreter = lock.interpreter(&self.interpreters)?;
                locks.push((descriptor.reference.id.clone(), lock, interpreter));
            }
            capability.descriptor = descriptor;
        }
        // Prepare outside the state lock. Any failure leaves the previous version active.
        let mut environments = BTreeMap::new();
        for (id, lock, interpreter) in locks {
            let package = self.store.verified_package_root(&installation.package)?;
            let environment = lock.prepare(
                &self.store.runtime_root(),
                &package,
                &interpreter,
                Preparation::Install,
            )?;
            environments.insert(id, environment);
        }
        let mut runtime = self.lock_runtime()?;
        // Online and bundled variants of the same release can differ by their
        // dependency files. A second install must not activate both variants.
        if matches!(operation, InstallationOperation::Install)
            && runtime.durable.installations.values().any(|current| {
                current.package.id == installation.package.id
                    && current.package.version == installation.package.version
                    && current.package.digest != installation.package.digest
                    && (offline.release(&current.package).is_some()
                        || offline.release(&installation.package).is_some())
            })
        {
            return Err(installation_in_use());
        }
        // Revalidate and retire the old installation in the same transaction that publishes
        // its replacement. Downloading or materializing bytes alone never reinstalls a package.
        if let InstallationOperation::Update(expected, _) = &operation {
            let current = runtime
                .durable
                .installations
                .get(&expected.installation_id)
                .ok_or_else(installation_not_found)?;
            if current.package != expected.package || current.generation != expected.generation {
                return Err(installation_not_found());
            }
            if current.state != InstallationState::Installed {
                return Err(installation_in_use());
            }
        }
        // Plugins and skills use normal activation and permission checks even
        // when their publisher also distributes trusted editor runtimes.
        if !installation
            .summary
            .as_ref()
            .is_some_and(|summary| matches!(summary.package_type.as_str(), "plugin" | "skill"))
        {
            installation.product_runtime_authority =
                self.product_runtime_authority(&installation.package.id, &runtime.durable)?;
        } else if installation
            .capabilities
            .iter()
            .any(|capability| installation.reviewed_file_runtime(capability).is_some())
        {
            installation.file_runtime_authority =
                self.product_runtime_authority(&installation.package.id, &runtime.durable)?;
        }
        // Stamp the commit, not the download. Updates can replace both the ID and the digest.
        installation.first_installed_at = match operation {
            InstallationOperation::Install => Some(unix_millis()?),
            InstallationOperation::Update(previous, _) => previous.first_installed_at,
        };
        installation.generation = runtime.generation;
        let mut durable = runtime.durable.clone();
        let installation = durable
            .installations
            .entry(installation_id)
            .or_insert(installation)
            .clone();
        if let InstallationOperation::Update(previous, _) = operation
            && previous.installation_id != installation.installation_id
        {
            let in_use = runtime
                .leases
                .values()
                .any(|lease| lease.lease.installation_id == previous.installation_id);
            if in_use {
                durable
                    .installations
                    .get_mut(&previous.installation_id)
                    .expect("update source was checked under the same lock")
                    .state = InstallationState::PendingRemoval;
            } else {
                durable.installations.remove(&previous.installation_id);
            }
        }
        runtime.commit_installations(&self.store, durable)?;
        runtime.environments.extend(environments);
        publish_change(&mut runtime)?;
        Ok(installation.public(&runtime))
    }

    fn update_installation(
        &self,
        installation: &InstallationRecord,
        version: Option<String>,
        mode: UpdateMode,
    ) -> Result<InstalledPackage, ExtensionsClientError> {
        if installation.state != InstallationState::Installed {
            return Err(installation_in_use());
        }
        let downloaded = self.source_providers()?.download(DownloadPackageRequest {
            package_id: update_id(&installation.package.id).to_owned(),
            version,
        })?;
        self.install_downloaded(
            downloaded.as_ref(),
            InstallationOperation::Update(installation, mode),
            &(self.offline)(),
        )
    }

    fn lock_runtime(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, RuntimeState>, ExtensionsClientError> {
        self.runtime.lock().map_err(|_| {
            ExtensionsClientError::business(
                ExtensionsErrorCode::ServiceUnavailable,
                "Extensions Manager is unavailable",
                true,
            )
        })
    }

    /// Exports verified payload files only. Registry signatures and runtime authority
    /// cannot be transferred through a user-provided archive.
    pub fn export_archive(&self, installation_id: &str) -> Result<Vec<u8>, ExtensionsClientError> {
        let package = self
            .lock_runtime()?
            .durable
            .installations
            .get(installation_id)
            .filter(|record| record.state == InstallationState::Installed)
            .ok_or_else(installation_not_found)?
            .package
            .clone();
        self.ensure_supported_package(&package)?;
        self.store.export_archive(&package)
    }

    fn ensure_supported_package(&self, package: &PackageRef) -> Result<(), ExtensionsClientError> {
        if self.store.is_retired_package(package)? {
            return Err(ExtensionsClientError::business(
                ExtensionsErrorCode::PackageUntrusted,
                "retired extension package format",
                false,
            ));
        }
        Ok(())
    }
}

impl ExtensionPackageManager {
    pub fn sources(&self) -> Result<ExtensionSourcesSnapshot, ExtensionsClientError> {
        let runtime = self.lock_runtime()?;
        let providers = self.source_providers()?;
        Ok(ExtensionSourcesSnapshot {
            revision: runtime.durable.source_revision,
            sources: providers
                .providers
                .keys()
                .map(|id| ExtensionSourceDescription {
                    id: id.clone(),
                    kind: crate::ExtensionRegistryKind::Ash,
                    enabled: !providers.disabled.contains(id),
                    product_owned: !runtime.durable.sources.contains_key(id),
                })
                .collect(),
        })
    }

    /// Adds a new immutable source identity. Reusing an ID cannot replace its trust root.
    pub fn add_source(
        &self,
        config: AshExtensionSourceConfig,
        expected_revision: u64,
    ) -> Result<ExtensionSourcesSnapshot, ExtensionsClientError> {
        let provider = source_provider(&config, &self.store.source_cache_root(&config.id))?;
        {
            let mut runtime = self.lock_runtime()?;
            let mut providers = self
                .providers
                .lock()
                .map_err(|_| ExtensionsClientError::storage())?;
            if runtime.durable.source_revision != expected_revision
                || providers.providers.contains_key(&config.id)
                || providers.providers.len() >= 32
            {
                return Err(ExtensionsClientError::invalid_request(
                    "extension source revision or identity conflict",
                ));
            }
            let mut durable = runtime.durable.clone();
            durable.source_revision = durable
                .source_revision
                .checked_add(1)
                .ok_or_else(ExtensionsClientError::storage)?;
            durable.sources.insert(config.id.clone(), config.clone());
            self.store.write_state(&durable)?;
            if !config.enabled {
                providers.disabled.insert(config.id.clone());
            }
            providers.providers.insert(config.id, provider);
            runtime.durable = durable;
            publish_change(&mut runtime)?;
        }
        self.sources()
    }

    /// Pausing discovery leaves exact installed packages and their domain policies intact.
    pub fn set_source_enabled(
        &self,
        id: &ExtensionSourceId,
        enabled: bool,
        expected_revision: u64,
    ) -> Result<ExtensionSourcesSnapshot, ExtensionsClientError> {
        {
            let mut runtime = self.lock_runtime()?;
            let mut providers = self
                .providers
                .lock()
                .map_err(|_| ExtensionsClientError::storage())?;
            if runtime.durable.source_revision != expected_revision {
                return Err(ExtensionsClientError::invalid_request(
                    "extension source revision conflict",
                ));
            }
            let mut durable = runtime.durable.clone();
            let source = durable.sources.get_mut(id).ok_or_else(|| {
                ExtensionsClientError::invalid_request(
                    "product extension sources cannot be changed",
                )
            })?;
            source.enabled = enabled;
            durable.source_revision = durable
                .source_revision
                .checked_add(1)
                .ok_or_else(ExtensionsClientError::storage)?;
            self.store.write_state(&durable)?;
            if enabled {
                providers.disabled.remove(id);
            } else {
                providers.disabled.insert(id.clone());
            }
            runtime.durable = durable;
            publish_change(&mut runtime)?;
        }
        self.sources()
    }
}

impl ExtensionPackageService for ExtensionPackageManager {
    fn lookup(
        &self,
        package_ids: &[String],
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        self.source_providers()?.lookup(package_ids)
    }

    fn search_page(
        &self,
        request: crate::SearchPackagesPageRequest,
    ) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
        self.source_providers()?.search_page(request)
    }

    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        self.source_providers()?.search(request)
    }

    fn icon(
        &self,
        id: &str,
        version: &str,
    ) -> Result<Option<crate::ResourceContent>, ExtensionsClientError> {
        use base64::Engine;
        let installed = self.installed_release(id, version)?;
        let offline = (self.offline)();
        let bytes = if let Some(release) = installed
            .as_ref()
            .and_then(|package| offline.release(package))
        {
            release.icon(&self.store)?
        } else {
            self.source_providers()?
                .icon(id, version, &|digest, path| {
                    let package = installed
                        .as_ref()
                        .filter(|package| package.digest == digest)?;
                    self.store.read_package_file(package, path).ok()
                })?
        };
        Ok(bytes.map(|bytes| crate::ResourceContent {
            media_type: "image/svg+xml".into(),
            data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        }))
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        let offline = (self.offline)();
        if let Some(version) = request.version.as_deref()
            && !offline.0.is_empty()
            && let Some(package) = self.installed_release(&request.package_id, version)?
            && let Some(release) = offline.release(&package)
        {
            return Ok(release.details());
        }
        let root = self.store.runtime_root();
        self.source_providers()?
            .get(request, &|digest| crate::mcp_runtime::cached(&root, digest))
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<ArtifactHandle, ExtensionsClientError> {
        let downloaded = self.source_providers()?.download(request)?;
        let _preparing = self.begin_preparation()?;
        let artifact = self.store.materialize(downloaded.as_ref())?;
        self.ensure_supported_package(&artifact.package)?;
        Ok(artifact)
    }

    fn install(
        &self,
        request: InstallPackageRequest,
    ) -> Result<InstalledPackage, ExtensionsClientError> {
        let downloaded = self.source_providers()?.download(DownloadPackageRequest {
            package_id: request.package_id,
            version: request.version,
        })?;
        self.install_downloaded(
            downloaded.as_ref(),
            InstallationOperation::Install,
            &(self.offline)(),
        )
    }

    fn update(
        &self,
        request: UpdatePackageRequest,
    ) -> Result<InstalledPackage, ExtensionsClientError> {
        let installation = {
            let runtime = self.lock_runtime()?;
            runtime
                .durable
                .installations
                .get(&request.installation_id)
                .ok_or_else(installation_not_found)?
                .clone()
        };
        self.update_installation(&installation, request.version, UpdateMode::Manual)
    }

    fn uninstall(&self, request: UninstallPackageRequest) -> Result<(), ExtensionsClientError> {
        let mut runtime = self.lock_runtime()?;
        if !runtime
            .durable
            .installations
            .contains_key(&request.installation_id)
        {
            return Err(installation_not_found());
        }
        let in_use = runtime
            .leases
            .values()
            .any(|lease| lease.lease.installation_id == request.installation_id);
        let mut durable = runtime.durable.clone();
        match (request.mode, in_use) {
            (UninstallMode::IfUnused, true) => return Err(installation_in_use()),
            (UninstallMode::WhenUnused, true) => {
                durable
                    .installations
                    .get_mut(&request.installation_id)
                    .expect("installation existence was checked")
                    .state = InstallationState::PendingRemoval;
            }
            (UninstallMode::IfUnused | UninstallMode::WhenUnused, false) => {
                durable.installations.remove(&request.installation_id);
            }
        }
        runtime.commit_installations(&self.store, durable)?;
        publish_change(&mut runtime)
    }

    fn list_installed(
        &self,
        _: ListInstalledRequest,
    ) -> Result<Vec<InstalledPackage>, ExtensionsClientError> {
        let runtime = self.lock_runtime()?;
        Ok(runtime
            .durable
            .installations
            .values()
            .map(|record| record.public(&runtime))
            .collect())
    }

    fn acquire_capability(
        &self,
        request: AcquireCapabilityRequest,
    ) -> Result<AcquiredCapability, ExtensionsClientError> {
        let mut runtime = self.lock_runtime()?;
        let (installation, capability) = find_capability(&runtime.durable, &request.capability)?;
        let installation = installation.clone();
        self.ensure_supported_package(&installation.package)?;
        let capability = capability.clone();
        if installation.state == InstallationState::PendingRemoval {
            return Err(installation_in_use());
        }
        let spec = activation::acquire_spec(&self.store, &installation, &capability)?;
        let lease = self.insert_lease(
            &mut runtime,
            request.capability,
            installation.installation_id,
        );
        Ok(AcquiredCapability { lease, spec })
    }

    fn release_capability(
        &self,
        request: ReleaseCapabilityRequest,
    ) -> Result<crate::ReleaseCapabilityOutcome, ExtensionsClientError> {
        let mut runtime = self.lock_runtime()?;
        let lease = runtime
            .leases
            .get(&request.lease_id)
            .ok_or_else(lease_not_found)?;
        let installation_id = &lease.lease.installation_id;
        let installation_changed = runtime
            .durable
            .installations
            .get(installation_id)
            .is_some_and(|installation| installation.state == InstallationState::PendingRemoval)
            && !runtime.leases.iter().any(|(id, other)| {
                id != &request.lease_id && &other.lease.installation_id == installation_id
            });
        if installation_changed {
            // A failed write must leave the last lease available for a retry.
            let mut durable = runtime.durable.clone();
            durable.installations.remove(installation_id);
            runtime.commit_installations(&self.store, durable)?;
            publish_change(&mut runtime)?;
        }
        runtime.leases.remove(&request.lease_id);
        Ok(crate::ReleaseCapabilityOutcome {
            installation_changed,
        })
    }

    fn open_resource(
        &self,
        request: OpenResourceRequest,
    ) -> Result<ResourceContent, ExtensionsClientError> {
        let runtime = self.lock_runtime()?;
        let lease = runtime
            .leases
            .get(&request.lease_id)
            .ok_or_else(lease_not_found)?;
        let installation = runtime
            .durable
            .installations
            .get(&lease.lease.installation_id)
            .ok_or_else(installation_not_found)?;
        let capability = installation
            .capabilities
            .iter()
            .find(|capability| capability.descriptor.reference == lease.lease.capability)
            .ok_or_else(capability_not_found)?;
        activation::open_resource(&self.store, installation, capability, &request.resource)
    }
}

impl InstallationRecord {
    fn reviewed_file_runtime(&self, capability: &CapabilityRecord) -> Option<&'static str> {
        if self.summary.as_ref()?.package_type != "plugin" || capability.path != "mcp.json" {
            return None;
        }
        activation::reviewed_file_runtime(&self.package.id, &capability.descriptor)
    }

    fn needs_review(&self, kind: CapabilityKind, id: &str, permissions: &[String]) -> bool {
        !permissions.is_empty()
            && !self.capabilities.iter().any(|cap| {
                let old = &cap.descriptor;
                old.kind == kind
                    && old.id == id
                    && permissions.iter().all(|p| old.permissions.contains(p))
            })
    }

    fn public(&self, runtime: &RuntimeState) -> InstalledPackage {
        let installed_size_bytes = self.payload_bytes.and_then(|payload| {
            self.capabilities
                .iter()
                .filter_map(|c| runtime.environments.get(&c.descriptor.reference.id))
                .try_fold(payload, |total, env| total.checked_add(env.size_bytes?))
        });
        InstalledPackage {
            first_installed_at: self.first_installed_at,
            installed_size_bytes,
            summary: self.summary.clone(),
            installation_id: self.installation_id.clone(),
            package: self.package.clone(),
            state: self.state,
            capabilities: self
                .capabilities
                .iter()
                .map(|capability| capability.descriptor.clone())
                .collect(),
        }
    }
}

fn find_capability<'a>(
    state: &'a DurableState,
    reference: &CapabilityRef,
) -> Result<(&'a InstallationRecord, &'a CapabilityRecord), ExtensionsClientError> {
    state
        .installations
        .values()
        .find_map(|installation| {
            installation
                .capabilities
                .iter()
                .find(|capability| capability.descriptor.reference == *reference)
                .map(|capability| (installation, capability))
        })
        .ok_or_else(capability_not_found)
}

/// Only these publisher changes were released by the official registry.
/// The original identity remains authoritative for leases, grants and uninstall.
pub fn plugin_successor(id: &str) -> Option<&'static str> {
    match id {
        "marketplace.docs@ash" => Some("ash.docs@ash"),
        "marketplace.linear@ash" => Some("ash.linear@ash"),
        "marketplace.chatgpt-web@ash" => Some("ash.chatgpt-web@ash"),
        "marketplace.github@ash" => Some("ash.github@ash"),
        _ => None,
    }
}

pub(crate) fn update_id(id: &str) -> &str {
    plugin_successor(id).unwrap_or(id)
}

fn installation_id(package: &PackageRef) -> String {
    opaque_id("ins", &[&package.id, &package.version, &package.digest])
}

fn capability_reference(
    installation_id: &str,
    kind: CapabilityKind,
    capability_id: &str,
) -> CapabilityRef {
    CapabilityRef {
        id: opaque_id(
            "cap",
            &[installation_id, capability_kind_tag(kind), capability_id],
        ),
    }
}

fn capability_kind_tag(kind: CapabilityKind) -> &'static str {
    match kind {
        CapabilityKind::Skill => "skill",
        CapabilityKind::Mcp => "mcp",
        CapabilityKind::Connector => "connector",
        CapabilityKind::Cli => "cli",
        CapabilityKind::Theme => "theme",
        CapabilityKind::Language => "language",
        CapabilityKind::Localization => "localization",
        CapabilityKind::Executable => "executable",
        CapabilityKind::EditorExtension => "editorExtension",
        CapabilityKind::Asset => "asset",
    }
}

fn installation_not_found() -> ExtensionsClientError {
    ExtensionsClientError::business(
        ExtensionsErrorCode::InstallationNotFound,
        "Extensions installation was not found",
        false,
    )
}

pub(crate) fn unix_millis() -> Result<u64, ExtensionsClientError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|duration| u64::try_from(duration.as_millis()).ok())
        .ok_or_else(ExtensionsClientError::storage)
}

fn publish_change(runtime: &mut RuntimeState) -> Result<(), ExtensionsClientError> {
    runtime.environments.retain(|id, _| {
        runtime.durable.installations.values().any(|installation| {
            installation
                .capabilities
                .iter()
                .any(|capability| &capability.descriptor.reference.id == id)
        })
    });
    runtime.generation = runtime
        .generation
        .checked_add(1)
        .ok_or_else(ExtensionsClientError::storage)?;
    let generation = runtime.generation;
    runtime
        .subscribers
        .retain(|subscriber| subscriber.send(generation).is_ok());
    Ok(())
}

fn installation_in_use() -> ExtensionsClientError {
    ExtensionsClientError::business(
        ExtensionsErrorCode::InstallationInUse,
        "Extensions installation is in use",
        false,
    )
}

fn capability_not_found() -> ExtensionsClientError {
    ExtensionsClientError::business(
        ExtensionsErrorCode::CapabilityNotFound,
        "Extensions capability was not found",
        false,
    )
}

fn lease_not_found() -> ExtensionsClientError {
    ExtensionsClientError::business(
        ExtensionsErrorCode::LeaseNotFound,
        "Extensions capability lease was not found",
        false,
    )
}
