use std::collections::BTreeMap;
use std::sync::Arc;

use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::PluginActivationAuthority;
use ash_core_plugins::PluginInvocationFence;
use ash_core_plugins::PluginInvocationLease;
use ash_external_ext::ActivateParams;
use ash_external_ext::ActivationAuthority;
use ash_external_ext::ActivationLease;
use ash_external_ext::ExtensionCapability;
use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionLaunchCommand;
use ash_external_ext::PackageBinding;
use ash_plugin::EditorExtensionActivationEvent;
use ash_plugin::EditorExtensionApi;
use ash_plugin::EditorExtensionCapability;

use super::ExtensionHostRuntimeError;
use crate::ExtensionsEditorExtensionAdmission;
use crate::extension_packages_editor_extensions;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct EditorExtensionSourceRevision {
    pub(crate) product: u64,
    pub(crate) plugin: u64,
    pub(crate) extension_packages: u64,
    pub(crate) extension_packages_admission: u64,
}

pub(crate) struct EditorExtensionSourceSnapshot {
    pub(crate) revision: EditorExtensionSourceRevision,
    pub(crate) deployments: Vec<EditorExtensionDeployment>,
}

/// Package permission ceiling, independent of the workspace user's filesystem grant.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum WorkspaceReadAccess {
    Denied,
    Read,
}

#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub(crate) enum BuiltInEditorExtensions {
    #[default]
    Omitted,
    Product,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum EditorExtensionScope {
    Workspace,
    Profile,
    Product,
    // Installed first-party runtime: no workspace IO grant, but exact package consent
    // and Manager leases remain authoritative for its entire process lifetime.
    ProductPackage,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum WorkspaceTrustRequirement {
    Required,
    NotRequired,
}

impl WorkspaceTrustRequirement {
    pub(crate) fn from_manifest(manifest: &serde_json::Value) -> Self {
        match &manifest["capabilities"]["untrustedWorkspaces"]["supported"] {
            serde_json::Value::Bool(true) => Self::NotRequired,
            serde_json::Value::String(value) if value == "limited" => Self::NotRequired,
            _ => Self::Required,
        }
    }
}

#[derive(Clone)]
pub(crate) struct EditorExtensionDeployment {
    pub(crate) scope: EditorExtensionScope,
    pub(crate) workspace_trust: WorkspaceTrustRequirement,
    pub(crate) id: String,
    pub(crate) version: String,
    pub(crate) package_digest: String,
    pub(crate) command: ExtensionLaunchCommand,
    pub(crate) workspace_read: WorkspaceReadAccess,
    pub(crate) credential_providers: Vec<String>,
    pub(crate) backend_channels: BTreeMap<String, String>,
    pub(crate) protocol_limits: Option<external_ext_protocol::ProtocolLimits>,
    pub(crate) params: ActivateParams,
    pub(crate) authority: Arc<dyn ActivationAuthority>,
    pub(crate) activation: Option<ActivationPlan>,
    pub(crate) activation_failure: Option<String>,
}

impl EditorExtensionDeployment {
    pub(super) fn is_window_scoped(&self) -> bool {
        self.command.is_node_host()
            || self.params.capabilities.iter().any(|capability| {
                matches!(
                    capability,
                    ExtensionCapability::SourceControl | ExtensionCapability::DebugAdapter
                )
            })
    }

    /// Reuse requires identical launch facts and both live authority fences.
    /// A package revocation must never be hidden by an unchanged digest.
    pub(super) fn can_reuse(&self, next: &Self) -> bool {
        self.scope == next.scope
            && self.workspace_trust == next.workspace_trust
            && self.id == next.id
            && self.version == next.version
            && self.package_digest == next.package_digest
            && self.command == next.command
            && self.workspace_read == next.workspace_read
            && self.credential_providers == next.credential_providers
            && self.backend_channels == next.backend_channels
            && self.protocol_limits == next.protocol_limits
            && self.params == next.params
            && self.activation == next.activation
            && self.activation_failure == next.activation_failure
            && self.authority.authorizes()
            && next.authority.authorizes()
    }
}

pub(super) fn built_in_deployments(
    products: &super::product::Catalog,
    admission: Option<Arc<dyn crate::ExtensionsEditorExtensionAdmission>>,
    debug: Option<&super::super::desktop_capabilities::DebugAccess>,
) -> Vec<EditorExtensionDeployment> {
    let mut deployments = Vec::new();
    for (&name, product) in &products.products {
        let result = match name {
            "git" => product_git_deployment(product),
            "remote-ssh" => product_ssh_deployment(product),
            "markdown-math" => product_markdown_math_deployment(product),
            "media-processing" => product_data_channel_deployment(
                product,
                "ash.media-processing",
                "ash-media-processing",
                &["media.motion.v1", "media.still.v1"],
            ),
            "markdown-language-features" => product_markdown_deployment(product),
            "debug-lldb" => product_lldb_deployment(product),
            "debug-javascript" | "debug-server-ready" => {
                product_debug_workflow_deployment(product, name)
            }
            _ => continue,
        };
        let Ok(mut deployment) = result else {
            log::warn!("Skipping invalid product extension {name}");
            continue;
        };
        // A fresh profile acquires auto-attach only on an explicit debug action.
        if is_debugger(&deployment.id) && debug.is_some_and(|access| !access.downloaded()) {
            let keep = |event: &String| event != "onStartupFinished";
            deployment.params.activation_events.retain(keep);
            if let Some(plan) = &mut deployment.activation {
                plan.events.retain(keep);
            }
        }
        deployment.authority = Arc::new(ProductPolicyAuthority {
            id: deployment.id.clone(),
            admission: admission.clone(),
            _lease: product.lease.clone(),
        });
        deployments.push(deployment);
    }
    deployments
}

pub(super) fn is_debugger(id: &str) -> bool {
    matches!(
        id,
        "ash.debug-lldb" | "ash.debug-javascript" | "ash.debug-server-ready"
    )
}

fn product_debug_workflow_deployment(
    product: &super::product::Product,
    name: &str,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    let events: Vec<String> = serde_json::from_value(manifest["activationEvents"].clone())
        .map_err(|_| ExtensionHostRuntimeError::Internal)?;
    let id = format!("ash.{name}");
    let executable = format!("ash-{name}{}", std::env::consts::EXE_SUFFIX);
    let mut environment = BTreeMap::new();
    if name == "debug-javascript" {
        environment.extend(
            exec_server::terminal::safe_process_environment()
                .into_iter()
                .filter(|(key, _)| {
                    // The adapter needs OS helpers to terminate launched targets.
                    // Do not transfer the whole host environment to the provider.
                    matches!(
                        key.to_ascii_uppercase().as_str(),
                        "PATH"
                            | "HOME"
                            | "USERPROFILE"
                            | "SYSTEMROOT"
                            | "WINDIR"
                            | "COMSPEC"
                            | "PATHEXT"
                            | "TEMP"
                            | "TMP"
                            | "TMPDIR"
                    )
                })
                .map(|(key, value)| (key.into(), value.into())),
        );
        if let Some(node) = std::env::var_os("ASH_ELECTRON_RUN_AS_NODE_PATH") {
            environment.insert("ASH_DEBUG_NODE_PATH".into(), node);
            environment.insert("ASH_DEBUG_ELECTRON".into(), "1".into());
        } else {
            let root = &product.runtime;
            environment.insert(
                "ASH_DEBUG_NODE_PATH".into(),
                root.join("ash-resources/node/bin")
                    .join(format!("node{}", std::env::consts::EXE_SUFFIX))
                    .into_os_string(),
            );
        }
    }
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: id.clone(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(&executable),
            std::iter::empty::<String>(),
            directory,
            environment,
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Denied,
        credential_providers: Vec::new(),
        backend_channels: BTreeMap::new(),
        protocol_limits: None,
        params: ActivateParams {
            initialization: None,
            extension_id: id.clone(),
            package: PackageBinding {
                package_id: format!("{id}@{version}"),
                package_digest: digest,
                entrypoint: executable,
            },
            runtime_api_version: 1,
            activation_events: events.clone(),
            capabilities: if name == "debug-javascript" {
                vec![
                    ExtensionCapability::DebugAdapter,
                    ExtensionCapability::TerminalProfileProvider,
                    ExtensionCapability::Command,
                    ExtensionCapability::StatusBar,
                ]
            } else {
                vec![ExtensionCapability::DebugAdapter]
            },
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan {
            events,
            commands: manifest["contributes"]["commands"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|command| {
                    command["command"]
                        .as_str()
                        .zip(command["title"].as_str())
                        .map(|(id, title)| (id.to_owned(), title.to_owned()))
                })
                .collect(),
        }),
        activation_failure: None,
    })
}

pub(super) fn product_lldb_deployment(
    product: &super::product::Product,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    let events: Vec<String> = serde_json::from_value(manifest["activationEvents"].clone())
        .map_err(|_| ExtensionHostRuntimeError::Internal)?;
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: "ash.debug-lldb".into(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(format!("ash-debug-lldb{}", std::env::consts::EXE_SUFFIX)),
            std::iter::empty::<String>(),
            directory,
            BTreeMap::new(),
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Denied,
        credential_providers: Vec::new(),
        backend_channels: BTreeMap::new(),
        protocol_limits: None,
        params: ActivateParams {
            initialization: None,
            extension_id: "ash.debug-lldb".into(),
            package: PackageBinding {
                package_id: format!("ash.debug-lldb@{version}"),
                package_digest: digest,
                entrypoint: "ash-debug-lldb".into(),
            },
            runtime_api_version: 1,
            activation_events: events.clone(),
            capabilities: vec![
                ExtensionCapability::DebugAdapter,
                ExtensionCapability::Command,
                ExtensionCapability::StatusBar,
            ],
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan {
            events,
            commands: manifest["contributes"]["commands"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|command| {
                    command["command"]
                        .as_str()
                        .zip(command["title"].as_str())
                        .map(|(id, title)| (id.to_owned(), title.to_owned()))
                })
                .collect(),
        }),
        activation_failure: None,
    })
}

fn product_ssh_deployment(
    product: &super::product::Product,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    let id = "ash.remote-ssh".to_string();
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: id.clone(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(format!(
                "ash-remote-ssh-extension{}",
                std::env::consts::EXE_SUFFIX
            )),
            std::iter::empty::<String>(),
            directory,
            BTreeMap::new(),
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Denied,
        credential_providers: Vec::new(),
        backend_channels: BTreeMap::new(),
        protocol_limits: None,
        params: ActivateParams {
            initialization: None,
            extension_id: id,
            package: PackageBinding {
                package_id: format!("ash.remote-ssh@{version}"),
                package_digest: digest,
                entrypoint: "ash-remote-ssh-extension".into(),
            },
            runtime_api_version: 1,
            activation_events: vec!["onResolveRemoteAuthority:ssh".into()],
            capabilities: vec![
                ExtensionCapability::RemoteAuthorityResolver,
                ExtensionCapability::ProductRemoteAuthorityResolver,
            ],
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan {
            events: vec!["onResolveRemoteAuthority:ssh".into()],
            commands: Vec::new(),
        }),
        activation_failure: None,
    })
}

pub(super) fn product_markdown_math_deployment(
    product: &super::product::Product,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    product_data_channel_deployment(
        product,
        "ash.markdown-math",
        "ash-markdown-math",
        &["math.render.v2"],
    )
}

fn product_data_channel_deployment(
    product: &super::product::Product,
    id: &str,
    program: &str,
    channels: &[&str],
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    let events: Vec<_> = channels
        .iter()
        .map(|channel| format!("onCapability:{channel}"))
        .collect();
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: id.into(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(format!("{program}{}", std::env::consts::EXE_SUFFIX)),
            std::iter::empty::<String>(),
            directory,
            if id == "ash.media-processing" {
                // A hot-reloaded extension still uses the serving package's signed codec.
                // The child has an empty environment. In particular, Windows
                // otherwise resolves its temporary directory to the system root.
                let temporary = if cfg!(windows) { "TMP" } else { "TMPDIR" };
                BTreeMap::from([
                    (temporary.into(), std::env::temp_dir().into_os_string()),
                    (
                        "ASH_MEDIA_FFMPEG".into(),
                        product
                            .runtime
                            .join("bin")
                            .join(format!("ffmpeg{}", std::env::consts::EXE_SUFFIX))
                            .into_os_string(),
                    ),
                ])
            } else {
                BTreeMap::new()
            },
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Denied,
        credential_providers: Vec::new(),
        backend_channels: BTreeMap::new(),
        protocol_limits: None,
        params: ActivateParams {
            initialization: None,
            extension_id: id.into(),
            package: PackageBinding {
                package_id: format!("{id}@{version}"),
                package_digest: digest,
                entrypoint: program.into(),
            },
            runtime_api_version: 1,
            activation_events: events.clone(),
            capabilities: vec![ExtensionCapability::DataChannel],
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan {
            events,
            commands: Vec::new(),
        }),
        activation_failure: None,
    })
}

fn product_markdown_deployment(
    product: &super::product::Product,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    let backend_channels: BTreeMap<String, String> =
        serde_json::from_value(manifest["ashRuntime"]["requires"].clone())
            .map_err(|_| ExtensionHostRuntimeError::Internal)?;
    if backend_channels
        .iter()
        .any(|(channel, provider)| channel != "math.render.v2" || provider != "ash.markdown-math")
    {
        return Err(ExtensionHostRuntimeError::Internal);
    }
    let commands = manifest["contributes"]["commands"]
        .as_array()
        .ok_or(ExtensionHostRuntimeError::Internal)?
        .iter()
        .filter_map(|entry| {
            entry["command"]
                .as_str()
                .map(|id| (id.to_owned(), id.to_owned()))
        })
        .collect::<Vec<_>>();
    let mut events = manifest["activationEvents"]
        .as_array()
        .ok_or(ExtensionHostRuntimeError::Internal)?
        .iter()
        .filter_map(|event| event.as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    // Contributed commands must be callable before startup restoration completes,
    // matching the manifest-derived activation facts used by the client.
    events.extend(
        commands
            .iter()
            .map(|(command, _)| format!("onCommand:{command}")),
    );
    // Restore custom-editor tabs from their declarations without starting the provider.
    // Resolving the first document activates the matching view through the same capability gate.
    events.extend(
        manifest["contributes"]["customEditors"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|editor| editor["viewType"].as_str())
            .map(|view| format!("onCapability:customEditor:{view}")),
    );
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: "ash.markdown-language-features".into(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(format!(
                "ash-markdown-language-features{}",
                std::env::consts::EXE_SUFFIX
            )),
            std::iter::empty::<String>(),
            directory,
            BTreeMap::new(),
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Read,
        credential_providers: Vec::new(),
        backend_channels,
        protocol_limits: Some(external_ext_protocol::ProtocolLimits {
            maximum_frame_bytes: 32 * 1024 * 1024,
            maximum_payload_bytes: 24 * 1024 * 1024,
            ..Default::default()
        }),
        params: ActivateParams {
            initialization: None,
            extension_id: "ash.markdown-language-features".into(),
            package: PackageBinding {
                package_id: format!("ash.markdown-language-features@{version}"),
                package_digest: digest,
                entrypoint: "ash-markdown-language-features".into(),
            },
            runtime_api_version: 1,
            activation_events: events.clone(),
            capabilities: vec![
                ExtensionCapability::Command,
                ExtensionCapability::CustomTextEditor,
                ExtensionCapability::LanguageProvider,
                ExtensionCapability::DataChannel,
            ],
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan { events, commands }),
        activation_failure: None,
    })
}

fn product_git_deployment(
    product: &super::product::Product,
) -> Result<EditorExtensionDeployment, ExtensionHostRuntimeError> {
    let directory = &product.directory;
    let digest = product.digest.clone();
    let manifest = &product.manifest;
    let version = product.version.as_str();
    // Preserve the package's eager activation: deferring this to startupFinished
    // serializes Git discovery behind unrelated Workbench restoration.
    let events: Vec<String> = serde_json::from_value(manifest["activationEvents"].clone())
        .map_err(|_| ExtensionHostRuntimeError::Internal)?;
    let commands = manifest["contributes"]["commands"]
        .as_array()
        .ok_or(ExtensionHostRuntimeError::Internal)?
        .iter()
        .filter_map(|entry| {
            entry["command"]
                .as_str()
                .map(|command| (command.to_owned(), command.to_owned()))
        })
        .collect();
    Ok(EditorExtensionDeployment {
        scope: EditorExtensionScope::Product,
        workspace_trust: WorkspaceTrustRequirement::from_manifest(manifest),
        id: "ash.git".into(),
        version: version.into(),
        package_digest: digest.clone(),
        command: ExtensionLaunchCommand::new(
            directory.join(format!("ash-git-extension{}", std::env::consts::EXE_SUFFIX)),
            std::iter::empty::<String>(),
            directory,
            BTreeMap::new(),
        )
        .map_err(ExtensionHostRuntimeError::Host)?,
        workspace_read: WorkspaceReadAccess::Read,
        credential_providers: vec!["github".into()],
        backend_channels: BTreeMap::new(),
        protocol_limits: Some(external_ext_protocol::ProtocolLimits {
            maximum_frame_bytes: 32 * 1024 * 1024,
            maximum_payload_bytes: 24 * 1024 * 1024,
            ..Default::default()
        }),
        params: ActivateParams {
            initialization: None,
            extension_id: "ash.git".into(),
            package: PackageBinding {
                package_id: format!("ash.git@{version}"),
                package_digest: digest,
                entrypoint: "ash-git-extension".into(),
            },
            runtime_api_version: 1,
            activation_events: events.clone(),
            capabilities: vec![
                ExtensionCapability::Command,
                ExtensionCapability::SourceControl,
                ExtensionCapability::TerminalProfileProvider,
            ],
        },
        authority: Arc::new(ProductAuthority),
        activation: Some(ActivationPlan { events, commands }),
        activation_failure: None,
    })
}

struct ProductPolicyAuthority {
    _lease: Option<Arc<std::fs::File>>,
    id: String,
    admission: Option<Arc<dyn crate::ExtensionsEditorExtensionAdmission>>,
}
impl ActivationAuthority for ProductPolicyAuthority {
    fn authorizes(&self) -> bool {
        self.admission
            .as_ref()
            .is_none_or(|admission| admission.is_product_extension_enabled(&self.id))
    }
    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        self.authorizes()
            .then(|| Box::new(ProductLease) as Box<dyn ActivationLease>)
    }
}

// This authority admits only the extension shipped in the product installation. Fleet retirement
// owns process cancellation; a release update replaces the bytes on the next backend start.
struct ProductAuthority;
struct ProductLease;
impl ActivationLease for ProductLease {}
impl ActivationAuthority for ProductAuthority {
    fn authorizes(&self) -> bool {
        true
    }
    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        Some(Box::new(ProductLease))
    }
}

/// Manifest facts are distinct from process-owned registrations. Waiting never holds a process lease.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ActivationPlan {
    pub(crate) events: Vec<String>,
    pub(crate) commands: Vec<(String, String)>,
}

#[derive(Clone, Debug)]
pub(in crate::server) enum ActivationEvent {
    Capability(String),
    Command(String),
    Language(String),
    TaskType(Option<String>),
    TerminalProfile(String),
    Debug {
        phase: DebugActivationPhase,
        debug_type: Option<String>,
    },
    StartupFinished,
    Speech,
    ResolveAuthority(String),
}

#[derive(Clone, Copy, Debug)]
pub(in crate::server) enum DebugActivationPhase {
    Start,
    InitialConfigurations,
    DynamicConfigurations,
    ResolveConfiguration,
}

impl DebugActivationPhase {
    fn event_name(self) -> &'static str {
        match self {
            Self::Start => "onDebug",
            Self::InitialConfigurations => "onDebugInitialConfigurations",
            Self::DynamicConfigurations => "onDebugDynamicConfigurations",
            Self::ResolveConfiguration => "onDebugResolve",
        }
    }
}

impl ActivationPlan {
    pub(super) fn matches(&self, event: &ActivationEvent) -> bool {
        if self.events.iter().any(|event| event == "*") {
            return true;
        }
        match event {
            ActivationEvent::Capability(channel) => self.events.iter().any(|event| {
                event == &format!("onCapability:{channel}")
                    || event == &format!("onDemand:{channel}")
            }),
            ActivationEvent::Command(command) => self
                .events
                .iter()
                .any(|event| event == &format!("onCommand:{command}")),
            ActivationEvent::Language(language) => self
                .events
                .iter()
                .any(|event| event == "onLanguage" || event == &format!("onLanguage:{language}")),
            ActivationEvent::TerminalProfile(id) => self.events.iter().any(|event| {
                event == &format!("onTerminalProfile:{id}")
                    || event == "onDemand:terminalProfileProvider"
            }),
            ActivationEvent::TaskType(task_type) => self.events.iter().any(|event| {
                event == "onTaskType"
                    || event == "onDemand:taskProvider"
                    || task_type
                        .as_ref()
                        .is_some_and(|task_type| event == &format!("onTaskType:{task_type}"))
            }),
            ActivationEvent::Debug { phase, debug_type } => self.events.iter().any(|event| {
                event == phase.event_name()
                    || event == "onDemand:debugAdapter"
                    || debug_type.as_ref().is_some_and(|debug_type| {
                        event == &format!("{}:{debug_type}", phase.event_name())
                            || event == &format!("onDebugType:{debug_type}")
                    })
            }),
            ActivationEvent::ResolveAuthority(prefix) => self.events.iter().any(|event| {
                event == "onDemand:remoteAuthorityResolver"
                    || event == &format!("onResolveRemoteAuthority:{prefix}")
            }),
            ActivationEvent::Speech => self
                .events
                .iter()
                .any(|event| event == "onSpeech" || event == "onDemand:speechProvider"),
            ActivationEvent::StartupFinished => {
                self.events.iter().any(|event| event == "onStartupFinished")
            }
        }
    }
}

pub(super) fn plugin_deployments(
    authority: &PluginActivationAuthority,
) -> Result<EditorExtensionSourceSnapshot, ExtensionHostRuntimeError> {
    let snapshot = authority.snapshot();
    let activation = snapshot.activation();
    let mut deployments = Vec::new();
    for package in activation.packages() {
        let fence = authority
            .invocation_fence(activation, package)
            .ok_or(ExtensionHostRuntimeError::Internal)?;
        for contribution in &package.manifest().contributions.editor_extensions {
            // Old package metadata remains readable for management and uninstall. It
            // cannot select the Ash runtime merely because the package is still enabled.
            if contribution.runtime == ash_plugin::EditorExtensionRuntime::JavaScript
                && contribution.api == EditorExtensionApi::Retired
            {
                continue;
            }
            let id = stable_extension_id(package.manifest().id.as_str(), contribution.id.as_str());
            let entry = package
                .resolve_file(&contribution.entrypoint)
                .map_err(|_| ExtensionHostRuntimeError::Host(ExtensionHostError::SpawnFailed))?;
            let command = match contribution.runtime {
                ash_plugin::EditorExtensionRuntime::HostRpc => ExtensionLaunchCommand::new(
                    entry,
                    Vec::<String>::new(),
                    package.package_root(),
                    BTreeMap::new(),
                ),
                ash_plugin::EditorExtensionRuntime::JavaScript => {
                    let root = package
                        .package_root()
                        .to_str()
                        .ok_or(ExtensionHostRuntimeError::Internal)?
                        .to_string();
                    let arguments = {
                        let mut arguments = vec![
                            "--extension-id".into(),
                            id.clone(),
                            "--package".into(),
                            root,
                            "--entry".into(),
                            contribution.entrypoint.as_str().into(),
                        ];
                        arguments.extend(["--api".into(), "ash".into()]);
                        arguments
                    };
                    ExtensionLaunchCommand::ash(arguments, package.package_root())
                }
            }
            .map_err(ExtensionHostRuntimeError::Host)?;
            let (activation, activation_failure) = match contribution.runtime {
                ash_plugin::EditorExtensionRuntime::JavaScript => {
                    match extension_packages_editor_extensions::javascript_activation_plan(
                        package.package_root(),
                    ) {
                        Ok(plan) => (Some(plan), None),
                        Err(message) => (None, Some(message)),
                    }
                }
                ash_plugin::EditorExtensionRuntime::HostRpc => (None, None),
            };
            deployments.push(EditorExtensionDeployment {
                workspace_trust: WorkspaceTrustRequirement::NotRequired,
                scope: if contribution.runtime == ash_plugin::EditorExtensionRuntime::JavaScript
                    && contribution
                        .capabilities
                        .contains(&EditorExtensionCapability::RemoteAuthorityResolver)
                {
                    EditorExtensionScope::Profile
                } else {
                    EditorExtensionScope::Workspace
                },
                id: id.clone(),
                version: package.manifest().version.to_string(),
                package_digest: package.package_digest().as_str().to_string(),
                command,
                credential_providers: Vec::new(),
                backend_channels: BTreeMap::new(),
                protocol_limits: None,
                workspace_read: if package.manifest().permissions.iter().any(|permission| {
                    matches!(
                        permission,
                        ash_plugin::Permission::Directory {
                            access: ash_plugin::DirectoryAccess::Read
                        }
                    )
                }) {
                    WorkspaceReadAccess::Read
                } else {
                    WorkspaceReadAccess::Denied
                },
                params: ActivateParams {
                    initialization: None,
                    extension_id: id,
                    package: PackageBinding {
                        package_id: format!(
                            "{}@{}",
                            package.manifest().id,
                            package.manifest().version
                        ),
                        package_digest: package.package_digest().as_str().to_string(),
                        entrypoint: contribution.entrypoint.as_str().to_string(),
                    },
                    runtime_api_version: contribution.runtime_api_version.as_u16(),
                    activation_events: activation
                        .as_ref()
                        .map(|plan| plan.events.clone())
                        .unwrap_or_else(|| {
                            contribution
                                .activation_events
                                .iter()
                                .map(activation_event)
                                .collect()
                        }),
                    capabilities: contribution
                        .capabilities
                        .iter()
                        .copied()
                        .map(extension_capability)
                        .collect(),
                },
                activation,
                activation_failure,
                authority: Arc::new(PluginPackageAuthority {
                    fence: fence.clone(),
                }),
            });
        }
    }
    deployments.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(EditorExtensionSourceSnapshot {
        revision: EditorExtensionSourceRevision {
            product: 0,
            plugin: activation.generation(),
            extension_packages: 0,
            extension_packages_admission: 0,
        },
        deployments,
    })
}

pub(super) fn combined_deployments(
    plugin: Option<&PluginActivationAuthority>,
    extension_packages: Option<&Arc<ExtensionPackageManager>>,
    extension_packages_admission: Option<&Arc<dyn ExtensionsEditorExtensionAdmission>>,
) -> Result<EditorExtensionSourceSnapshot, ExtensionHostRuntimeError> {
    let mut snapshot = match plugin {
        Some(plugin) => plugin_deployments(plugin)?,
        None => EditorExtensionSourceSnapshot {
            revision: EditorExtensionSourceRevision::default(),
            deployments: Vec::new(),
        },
    };
    if let Some(admission) = extension_packages_admission {
        snapshot.revision.extension_packages_admission = admission.generation();
    }
    if let (Some(manager), Some(admission)) = (extension_packages, extension_packages_admission) {
        snapshot.revision.extension_packages = manager
            .generation()
            .map_err(|_| ExtensionHostRuntimeError::Internal)?;
        snapshot.deployments.extend(
            extension_packages_editor_extensions::deployments(manager, admission)
                .map_err(|_| ExtensionHostRuntimeError::Internal)?,
        );
    }
    snapshot
        .deployments
        .sort_by(|left, right| left.id.cmp(&right.id));
    if snapshot
        .deployments
        .windows(2)
        .any(|pair| pair[0].id == pair[1].id)
    {
        return Err(ExtensionHostRuntimeError::Internal);
    }
    Ok(snapshot)
}

pub(super) fn stable_extension_id(plugin_id: &str, contribution_id: &str) -> String {
    format!("{plugin_id}:{contribution_id}")
}

fn activation_event(event: &EditorExtensionActivationEvent) -> String {
    match event {
        EditorExtensionActivationEvent::Startup => "startup".into(),
        EditorExtensionActivationEvent::OnCommand { id } => format!("onCommand:{id}"),
        EditorExtensionActivationEvent::OnLanguage { id } => format!("onLanguage:{id}"),
        EditorExtensionActivationEvent::OnDemand { capability } => {
            format!("onDemand:{}", capability_name(*capability))
        }
        EditorExtensionActivationEvent::OnDebugType { debug_type } => {
            format!("onDebugType:{debug_type}")
        }
        EditorExtensionActivationEvent::OnTerminalProfile { profile_id } => {
            format!("onTerminalProfile:{profile_id}")
        }
        EditorExtensionActivationEvent::OnTaskType { task_type } => {
            format!("onTaskType:{task_type}")
        }
        EditorExtensionActivationEvent::OnTestProfile { profile_id } => {
            format!("onTestProfile:{profile_id}")
        }
    }
}

fn extension_capability(capability: EditorExtensionCapability) -> ExtensionCapability {
    match capability {
        EditorExtensionCapability::RemoteAuthorityResolver => {
            ExtensionCapability::RemoteAuthorityResolver
        }
        EditorExtensionCapability::StatusBar => ExtensionCapability::StatusBar,
        EditorExtensionCapability::Command => ExtensionCapability::Command,
        EditorExtensionCapability::SourceControl => ExtensionCapability::SourceControl,
        EditorExtensionCapability::LanguageProvider => ExtensionCapability::LanguageProvider,
        EditorExtensionCapability::CustomTextEditor => ExtensionCapability::CustomTextEditor,
        EditorExtensionCapability::DebugAdapter => ExtensionCapability::DebugAdapter,
        EditorExtensionCapability::TaskProvider => ExtensionCapability::TaskProvider,
        EditorExtensionCapability::TerminalProfileProvider => {
            ExtensionCapability::TerminalProfileProvider
        }
        EditorExtensionCapability::TerminalCompletionProvider => {
            ExtensionCapability::TerminalCompletionProvider
        }
        EditorExtensionCapability::TerminalQuickFixProvider => {
            ExtensionCapability::TerminalQuickFixProvider
        }
        EditorExtensionCapability::TerminalLinkProvider => {
            ExtensionCapability::TerminalLinkProvider
        }
        EditorExtensionCapability::TestProfileProvider => ExtensionCapability::TestProfileProvider,
        EditorExtensionCapability::DataChannel => ExtensionCapability::DataChannel,
        EditorExtensionCapability::SpeechProvider => ExtensionCapability::SpeechProvider,
        EditorExtensionCapability::TreeView => ExtensionCapability::TreeView,
        EditorExtensionCapability::LinkPresentationProvider => {
            ExtensionCapability::LinkPresentationProvider
        }
        EditorExtensionCapability::ExternalUriOpener => ExtensionCapability::ExternalUriOpener,
    }
}

fn capability_name(capability: EditorExtensionCapability) -> &'static str {
    match capability {
        EditorExtensionCapability::RemoteAuthorityResolver => "remoteAuthorityResolver",
        EditorExtensionCapability::StatusBar => "statusBar",
        EditorExtensionCapability::Command => "command",
        EditorExtensionCapability::SourceControl => "sourceControl",
        EditorExtensionCapability::LanguageProvider => "languageProvider",
        EditorExtensionCapability::CustomTextEditor => "customTextEditor",
        EditorExtensionCapability::DebugAdapter => "debugAdapter",
        EditorExtensionCapability::TaskProvider => "taskProvider",
        EditorExtensionCapability::TerminalProfileProvider => "terminalProfileProvider",
        EditorExtensionCapability::TerminalLinkProvider => "terminalLinkProvider",
        EditorExtensionCapability::TerminalCompletionProvider => "terminalCompletionProvider",
        EditorExtensionCapability::TerminalQuickFixProvider => "terminalQuickFixProvider",
        EditorExtensionCapability::TestProfileProvider => "testProfileProvider",
        EditorExtensionCapability::DataChannel => "dataChannel",
        EditorExtensionCapability::SpeechProvider => "speechProvider",
        EditorExtensionCapability::TreeView => "treeView",
        EditorExtensionCapability::LinkPresentationProvider => "linkPresentationProvider",
        EditorExtensionCapability::ExternalUriOpener => "externalUriOpener",
    }
}

struct PluginPackageAuthority {
    fence: PluginInvocationFence,
}

impl ActivationAuthority for PluginPackageAuthority {
    fn authorizes(&self) -> bool {
        self.fence.authorizes()
    }

    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        Some(Box::new(PluginPackageLease {
            _lease: self.fence.acquire()?,
        }))
    }
}

struct PluginPackageLease {
    _lease: PluginInvocationLease,
}

impl ActivationLease for PluginPackageLease {}

#[cfg(test)]
#[path = "source_tests.rs"]
mod tests;
