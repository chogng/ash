use crate::ActivationSpec;
use crate::CapabilityDescriptor;
use crate::CapabilityKind;
use crate::ConnectorActivationSpec;
use crate::ExecutableActivationSpec;
use crate::ExecutableRuntime;
use crate::LanguageActivationSpec;
use crate::LocalizationActivationSpec;
use crate::McpActivationSpec;
use crate::McpTransportSpec;
use crate::PackageRef;
use crate::ResourceContent;
use crate::ResourceRef;
use crate::SkillActivationSpec;
use crate::ThemeActivationSpec;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use url::Url;

use crate::ExtensionsClientError;
use crate::extension_packages_store::Store;
use crate::extension_packages_store::opaque_id;
use crate::manager::CapabilityRecord;
use crate::manager::InstallationRecord;
use crate::mcp_runtime::RuntimeLock;

/// Keep the review for signed listings and verified package contents identical.
/// Only the selected transport determines which process can be launched.
pub(crate) fn stdio_permissions(command: &str, requests: &[ash_plugin::Permission]) -> Vec<String> {
    use ash_plugin::{DirectoryAccess, Permission};
    let mut permissions = vec![format!("process:{command}")];
    for request in requests {
        match request {
            Permission::Process { .. } => {}
            Permission::Directory { access } => permissions.push(match access {
                DirectoryAccess::Read => "directory:read".into(),
                DirectoryAccess::Write => "directory:write".into(),
            }),
            Permission::Network { hosts } => {
                permissions.extend(hosts.iter().map(ToString::to_string))
            }
        }
    }
    permissions.sort();
    permissions.dedup();
    permissions
}

/// Match the exact permission set derived from the verified transport. The
/// caller also checks the publisher pin on installation, discovery and use.
pub(crate) fn reviewed_file_runtime(
    package: &str,
    capability: &CapabilityDescriptor,
) -> Option<&'static str> {
    if package != "ash.pdf@ash" || capability.kind != CapabilityKind::Mcp {
        return None;
    }
    let command = match capability.id.as_str() {
        "pdf" => "process:server/pdf.mjs",
        "pdf-files" => "process:server/files.py",
        _ => return None,
    };
    (capability.permissions == ["directory:read", "directory:write", command]).then_some("pdfium")
}

pub(crate) fn descriptor(
    store: &Store,
    package: &PackageRef,
    record: &CapabilityRecord,
) -> Result<(CapabilityDescriptor, Option<RuntimeLock>), ExtensionsClientError> {
    let mut lock = None;
    let (permissions, authentication_provider) = match record.descriptor.kind {
        CapabilityKind::Mcp => {
            let definition = parse_mcp(store, package, &record.path, &record.descriptor.id)?;
            let requests = match definition {
                McpDefinition::Http {
                    schema_version,
                    url,
                } if schema_version == 1 && url.starts_with("https://") => Url::parse(&url)
                    .ok()
                    .and_then(|url| url.host_str().map(str::to_owned))
                    .into_iter()
                    .collect(),
                McpDefinition::Stdio {
                    schema_version: 1,
                    runtime,
                    command,
                    args,
                    requests,
                    ..
                } => {
                    validate_mcp_command(&command, &args)?;
                    store.read_package_file(package, &command)?;
                    if let Some(runtime) = runtime {
                        runtime
                            .validate(&command)
                            .map_err(crate::mcp_runtime::invalid)?;
                        lock = Some(runtime);
                    }
                    stdio_permissions(&command, &requests)
                }
                _ => return Err(unsupported()),
            };
            (requests, None)
        }
        CapabilityKind::Cli => {
            if !matches!(record.runtime.as_deref(), Some("direct" | "node"))
                || !record.path.starts_with("cli/")
            {
                return Err(unsupported());
            }
            store.read_package_file(package, &record.path)?;
            (vec!["process".into()], None)
        }
        CapabilityKind::Connector => {
            let connector = parse_connector(store, package, &record.path, &record.descriptor.id)?;
            let provider = (connector.authentication.as_deref() == Some("oauth")).then(|| {
                connector
                    .provider
                    .unwrap_or_else(|| record.descriptor.id.clone())
            });
            (Vec::new(), provider)
        }
        _ => (Vec::new(), None),
    };
    let mut descriptor = record.descriptor.clone();
    descriptor.permissions = permissions;
    descriptor.authentication_provider = authentication_provider;
    Ok((descriptor, lock))
}

pub(crate) fn acquire_spec(
    store: &Store,
    installation: &InstallationRecord,
    capability: &CapabilityRecord,
) -> Result<ActivationSpec, ExtensionsClientError> {
    match capability.descriptor.kind {
        CapabilityKind::Skill => Ok(ActivationSpec::Skill(SkillActivationSpec {
            contract_version: "1".into(),
            resource: resource_ref(&capability.descriptor.reference.id),
        })),
        CapabilityKind::Mcp => {
            let definition = parse_mcp(
                store,
                &installation.package,
                &capability.path,
                &capability.descriptor.id,
            )?;
            let (transport, network_hosts) = match definition {
                McpDefinition::Stdio {
                    schema_version: 1,
                    command,
                    args,
                    ..
                } => {
                    validate_mcp_command(&command, &args)?;
                    store.read_package_file(&installation.package, &command)?;
                    (
                        McpTransportSpec::Stdio {
                            executable: mcp_executable_resource(
                                &capability.descriptor.reference.id,
                            ),
                            args,
                        },
                        Vec::new(),
                    )
                }
                McpDefinition::Http {
                    schema_version: 1,
                    url,
                } => {
                    if !url.starts_with("https://") {
                        return Err(unsupported());
                    }
                    let endpoint = Url::parse(&url).map_err(|_| unsupported())?;
                    let host = endpoint.host_str().ok_or_else(unsupported)?.to_owned();
                    (McpTransportSpec::StreamableHttp { url }, vec![host])
                }
                _ => return Err(unsupported()),
            };
            Ok(ActivationSpec::Mcp(McpActivationSpec {
                contract_version: "1".into(),
                transport,
                network_hosts,
            }))
        }
        CapabilityKind::Connector => {
            let connector = parse_connector(
                store,
                &installation.package,
                &capability.path,
                &capability.descriptor.id,
            )?;
            let authentication_provider = (connector.authentication.as_deref() == Some("oauth"))
                .then(|| {
                    connector
                        .provider
                        .unwrap_or_else(|| capability.descriptor.id.clone())
                });
            let mcp = connector.mcp_server.and_then(|mcp_id| {
                installation
                    .capabilities
                    .iter()
                    .find(|candidate| {
                        candidate.descriptor.kind == CapabilityKind::Mcp
                            && candidate.descriptor.id == mcp_id
                    })
                    .map(|candidate| candidate.descriptor.reference.clone())
            });
            Ok(ActivationSpec::Connector(ConnectorActivationSpec {
                contract_version: "1".into(),
                authentication_provider,
                mcp,
            }))
        }
        CapabilityKind::Theme => Ok(ActivationSpec::Theme(ThemeActivationSpec {
            contract_version: "1".into(),
            manifest: resource_ref(&capability.descriptor.reference.id),
        })),
        CapabilityKind::Language => Ok(ActivationSpec::Language(LanguageActivationSpec {
            contract_version: "1".into(),
            manifest: resource_ref(&capability.descriptor.reference.id),
        })),
        CapabilityKind::Localization => {
            Ok(ActivationSpec::Localization(LocalizationActivationSpec {
                contract_version: "1".into(),
                catalog: resource_ref(&capability.descriptor.reference.id),
            }))
        }
        CapabilityKind::Executable | CapabilityKind::Cli => {
            let runtime = match capability.runtime.as_deref() {
                Some("direct") => ExecutableRuntime::Direct,
                Some("node") => ExecutableRuntime::Node,
                None if capability.descriptor.kind == CapabilityKind::Executable => {
                    ExecutableRuntime::Node
                }
                _ => return Err(unsupported()),
            };
            let spec = ExecutableActivationSpec {
                contract_version: "1".into(),
                runtime,
                entrypoint: resource_ref(&capability.descriptor.reference.id),
            };
            Ok(if capability.descriptor.kind == CapabilityKind::Cli {
                ActivationSpec::Cli(spec)
            } else {
                ActivationSpec::Executable(spec)
            })
        }
        // Editor packages are consumed by the catalog; installation never grants script execution.
        CapabilityKind::EditorExtension | CapabilityKind::Asset => Err(unsupported()),
    }
}

pub(crate) fn open_resource(
    store: &Store,
    installation: &InstallationRecord,
    capability: &CapabilityRecord,
    requested: &ResourceRef,
) -> Result<ResourceContent, ExtensionsClientError> {
    let (path, media_type) = match capability.descriptor.kind {
        CapabilityKind::Skill
            if &resource_ref(&capability.descriptor.reference.id) == requested =>
        {
            (
                format!("{}/SKILL.md", capability.path),
                "text/markdown; charset=utf-8",
            )
        }
        CapabilityKind::Theme | CapabilityKind::Language
            if &resource_ref(&capability.descriptor.reference.id) == requested =>
        {
            (
                format!("{}/package.json", capability.path),
                "application/json; charset=utf-8",
            )
        }
        CapabilityKind::Localization
            if &resource_ref(&capability.descriptor.reference.id) == requested =>
        {
            (
                format!("{}/package.json", capability.path),
                "application/json; charset=utf-8",
            )
        }
        CapabilityKind::Executable | CapabilityKind::Cli
            if &resource_ref(&capability.descriptor.reference.id) == requested =>
        {
            (capability.path.clone(), "application/octet-stream")
        }
        CapabilityKind::Mcp
            if &mcp_executable_resource(&capability.descriptor.reference.id) == requested =>
        {
            let McpDefinition::Stdio {
                schema_version: 1,
                command,
                args,
                ..
            } = parse_mcp(
                store,
                &installation.package,
                &capability.path,
                &capability.descriptor.id,
            )?
            else {
                return Err(resource_not_found());
            };
            validate_mcp_command(&command, &args)?;
            (command, "application/octet-stream")
        }
        _ => return Err(resource_not_found()),
    };
    let bytes = store.read_package_file(&installation.package, &path)?;
    Ok(ResourceContent {
        media_type: media_type.into(),
        data_base64: STANDARD.encode(bytes),
    })
}

fn resource_ref(capability_id: &str) -> ResourceRef {
    ResourceRef {
        id: opaque_id("res", &[capability_id]),
    }
}

fn mcp_executable_resource(capability_id: &str) -> ResourceRef {
    ResourceRef {
        id: opaque_id("res", &[capability_id, "executable"]),
    }
}

fn resource_not_found() -> ExtensionsClientError {
    ExtensionsClientError::business(
        crate::ExtensionsErrorCode::ResourceNotFound,
        "Extensions resource was not found",
        false,
    )
}

fn validate_mcp_command(command: &str, args: &[String]) -> Result<(), ExtensionsClientError> {
    if command.trim().is_empty()
        || command != command.trim()
        || args.len() > 128
        || args.iter().map(String::len).sum::<usize>() > 16 * 1024
        || args
            .iter()
            .any(|argument| argument.contains('\0') || argument.contains(['\r', '\n']))
    {
        return Err(unsupported());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "transport", rename_all = "camelCase", deny_unknown_fields)]
pub enum McpDefinition {
    Stdio {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        #[serde(rename = "command")]
        command: String,
        #[serde(default, rename = "args")]
        args: Vec<String>,
        #[serde(skip)]
        options: ash_plugin::AgentStdioOptions,
        #[serde(skip)]
        requests: Vec<ash_plugin::Permission>,
        #[serde(default)]
        runtime: Option<RuntimeLock>,
    },
    Http {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        url: String,
    },
}

impl McpDefinition {
    /// Select a server by the verified capability ID. Only the signed registry
    /// can supply a managed runtime for a packaged command.
    pub fn from_agent_plugin(
        config: &[u8],
        plugin: &[u8],
        id: &str,
    ) -> Result<Self, ExtensionsClientError> {
        if config.len() > 64 * 1024 || plugin.len() > 1024 * 1024 {
            return Err(unsupported());
        }
        let plugin: serde_json::Value =
            serde_json::from_slice(plugin).map_err(|_| unsupported())?;
        let key = ash_plugin::ManifestLocalId::new(id).map_err(|_| unsupported())?;
        let (mut servers, runtimes) = match ash_plugin::InlineMcp::from_package(&plugin, config)
            .map_err(|_| unsupported())?
        {
            Some(bindings) => (bindings.servers, bindings.runtimes),
            None => (ash_plugin::agent_mcp_servers(config), Default::default()),
        };
        let listing = &plugin["extensions"]["io.github.chogng.extensions"];
        let flat = listing.get("mcp_runtimes");
        let server = servers.remove(&key).ok_or_else(unsupported)?;
        if flat.is_some()
            && (!servers.is_empty()
                || !matches!(server, ash_plugin::AgentMcpServer::Stdio { .. })
                || listing.get("mcpRuntimes").is_some())
        {
            return Err(unsupported());
        }
        match server {
            ash_plugin::AgentMcpServer::Http(url) => Ok(Self::Http {
                schema_version: 1,
                url: url.to_string(),
            }),
            ash_plugin::AgentMcpServer::Stdio {
                executable,
                args,
                options,
            } => {
                let command = executable.as_str();
                let runtime = runtimes
                    .get(&key)
                    .or(flat)
                    .or_else(|| listing["mcpRuntimes"].get(id))
                    .map(|value| serde_json::from_value(value.clone()))
                    .transpose()
                    .map_err(|_| unsupported())?;
                let requests = plugin["extensions"]["io.github.chogng.ash"]
                    .get("permissions")
                    .map(Vec::<ash_plugin::Permission>::deserialize)
                    .transpose()
                    .map_err(|_| unsupported())?
                    .unwrap_or_default();
                Ok(Self::Stdio {
                    requests,
                    schema_version: 1,
                    command: command.to_owned(),
                    args,
                    options,
                    runtime,
                })
            }
        }
    }
}

pub(crate) fn parse_mcp(
    store: &Store,
    package: &PackageRef,
    path: &str,
    id: &str,
) -> Result<McpDefinition, ExtensionsClientError> {
    let bytes = store.read_package_file(package, path)?;
    if bytes.len() > 64 * 1024 {
        return Err(unsupported());
    }
    if path == "mcp.json" {
        return McpDefinition::from_agent_plugin(
            &bytes,
            &store.read_package_file(package, "plugin.json")?,
            id,
        );
    }
    // Published archives keep their original per-server definitions.
    serde_json::from_slice(&bytes).map_err(|_| unsupported())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectorDefinition {
    schema_version: u32,
    id: String,
    display_name: String,
    // Connector catalog validation and presentation own this optional text.
    #[serde(default, rename = "description")]
    _description: Option<String>,
    #[serde(default)]
    authentication: Option<String>,
    #[serde(default)]
    provider: Option<String>,
    #[serde(default)]
    mcp_server: Option<String>,
}

fn parse_connector(
    store: &Store,
    package: &PackageRef,
    path: &str,
    id: &str,
) -> Result<ConnectorDefinition, ExtensionsClientError> {
    let bytes = store.read_package_file(package, path)?;
    let definition: ConnectorDefinition = if path == "plugin.json" {
        let config = store.read_package_file(package, ash_plugin::AGENT_MCP_PATH)?;
        let declaration = ash_plugin::InlineMcp::connector_declaration(&bytes, &config, id)
            .map_err(|_| unsupported())?;
        serde_json::from_value(declaration)
    } else {
        serde_json::from_slice(&bytes)
    }
    .map_err(|_| unsupported())?;
    if definition.schema_version != 1
        || definition.id.is_empty()
        || definition.display_name.is_empty()
    {
        return Err(unsupported());
    }
    Ok(definition)
}

fn unsupported() -> ExtensionsClientError {
    ExtensionsClientError::business(
        crate::ExtensionsErrorCode::CapabilityUnsupported,
        "Extensions capability contract is unsupported",
        false,
    )
}
