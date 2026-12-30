//! Read an Agent Plugins 1.1.0 package into the same validated model used by the
//! activation authority. Discovery uses only the files captured by the package scan.
use super::ConnectorContribution;
use super::ContributionKind;
use super::ContributionReference;
use super::CredentialKind;
use super::CredentialSlot;
use super::ExtensionUiTarget;
use super::MAX_MANIFEST_BYTES;
use super::ManifestLocalId;
use super::McpServerContribution;
use super::NetworkHost;
use super::Permission;
use super::PluginCompatibility;
use super::PluginContributions;
use super::PluginManifest;
use super::SkillContribution;
use crate::PluginError;
use crate::PluginErrorKind;
use crate::PluginPackageDigest;
use crate::PluginPackageId;
use crate::PluginPath;
use crate::PluginVersion;
use ash_utils_plugins::plugin_namespace::PLUGIN_MANIFEST_PATH;
use serde::Deserialize;
use serde_json::Value;

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use url::Url;

pub const PLUGIN_SCHEMA: &str = "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json";
const MCP_SCHEMA: &str = "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json";
const ASH: &str = "io.github.chogng.ash";
pub const AGENT_MCP_PATH: &str = "mcp.json";
pub const MAX_MCP_DEFINITION_BYTES: u64 = 64 * 1024;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct AshSettings {
    id: Option<PluginPackageId>,
    #[serde(rename = "icon")]
    _icon: Option<PluginPath>,
    servers: Option<serde::de::IgnoredAny>,
    compatibility: Option<PluginCompatibility>,
    updated_at: Option<String>,
    #[serde(rename = "supported_windows", alias = "uiTargets")]
    ui_targets: Option<Vec<ExtensionUiTarget>>,
    contributions: PluginContributions,
    permissions: Vec<Permission>,
    credential_slots: Vec<CredentialSlot>,
    metadata: BTreeMap<String, Value>,
}

fn invalid(message: impl Into<String>) -> PluginError {
    PluginError::new(PluginErrorKind::ManifestInvalid, message)
}

fn valid_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    (1..=64).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes[bytes.len() - 1].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'.'))
        && !name.contains("--")
        && !name.contains("..")
}

// Ash package IDs cannot contain periods. Keep dotted names in a separate
// namespace so that a.b and a-b can never acquire each other's identity.
fn default_id(name: &str) -> String {
    if name.contains('.') {
        format!(
            "agent-dot/{}",
            &PluginPackageDigest::sha256(name).as_str()[7..]
        )
    } else {
        format!("agent/{name}")
    }
}

// Apply the same portable checks before local and signed MCP discovery.
fn validate_manifest(root: &Value) -> Result<&str, PluginError> {
    if root["$schema"] != PLUGIN_SCHEMA {
        return Err(invalid(
            "plugin.json requires the Agent Plugins 1.1.0 $schema",
        ));
    }
    let name = root["name"]
        .as_str()
        .filter(|s| valid_name(s))
        .ok_or_else(|| invalid("invalid Agent Plugins name"))?;
    for (key, value) in root.as_object().expect("schema requires an object") {
        let valid = match key.as_str() {
            "$schema" | "name" | "displayName" | "privacyPolicyUrl" | "termsOfServiceUrl"
            | "version" | "description" | "license" | "homepage" | "repository" => {
                value.is_string()
            }
            "keywords" => value
                .as_array()
                .is_some_and(|items| items.iter().all(Value::is_string)),
            "author" => value.as_object().is_some_and(|fields| {
                fields
                    .iter()
                    .all(|(k, v)| matches!(k.as_str(), "name" | "email" | "url") && v.is_string())
            }),
            "extensions" => valid_extensions(value),
            _ => {
                tracing::warn!(field = %key, "Ignoring unsupported plugin.json field");
                continue;
            }
        };
        if !valid {
            return Err(invalid(format!("invalid plugin.json field: {key}")));
        }
    }
    Ok(name)
}

impl PluginManifest {
    /// Resolve portable metadata and fixed component locations before applying
    /// Ash's contribution, path and permission checks. Never fetch remote schemas.
    pub fn from_agent_plugin<'a>(
        bytes: &[u8],
        files: impl Iterator<Item = &'a str>,
        mcp: Option<&[u8]>,
    ) -> Result<Self, PluginError> {
        Self::discover_agent_plugin(bytes, files, mcp).map(|(manifest, _)| manifest)
    }

    /// Return the length of the declared permission prefix. The remaining
    /// requests belong to discovered transports, never to sibling processes.
    pub fn discover_agent_plugin<'a>(
        bytes: &[u8],
        files: impl Iterator<Item = &'a str>,
        mcp: Option<&[u8]>,
    ) -> Result<(Self, usize), PluginError> {
        if bytes.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(invalid("plugin.json exceeds the 1 MiB size limit"));
        }
        let root: Value =
            serde_json::from_slice(bytes).map_err(|_| invalid("invalid plugin.json"))?;
        let name = validate_manifest(&root)?.to_owned();
        let mut servers = mcp.map(agent_mcp_servers).unwrap_or_default();
        let files: BTreeSet<_> = files.collect();
        servers.retain(|id, server| {
            if let AgentMcpServer::Stdio { executable, .. } = server
                && !files.contains(executable.as_str())
            {
                tracing::warn!(server = %id, "Ignoring MCP command missing from the package");
                return false;
            }
            true
        });
        let inline = InlineMcp::from_validated(&root, &mut servers)?.unwrap_or_default();
        let mut ash = match root["extensions"].get(ASH) {
            None => AshSettings::default(),
            Some(fields) => AshSettings::deserialize(fields)
                .map_err(|e| invalid(format!("invalid Ash extension: {e}")))?,
        };
        let version = root["version"].as_str().unwrap_or("0.0.0");
        let version = PluginVersion::new(version).unwrap_or_else(|_| {
            let digest = PluginPackageDigest::sha256(version);
            ash.metadata
                .insert("agent-plugins/version".into(), Value::from(version));
            PluginVersion::new(format!("0.0.0+{}", &digest.as_str()[7..]))
                .expect("hexadecimal build metadata")
        });
        let mut contributions = ash.contributions;
        let inline_connectors = !inline.connectors.is_empty() || ash.servers.is_some();
        contributions.connectors.extend(inline.connectors);
        ash.credential_slots.extend(inline.credential_slots);
        if !contributions.skills.is_empty()
            || contributions
                .mcp_servers
                .iter()
                .any(|s| matches!(s.definition.as_str(), AGENT_MCP_PATH | PLUGIN_MANIFEST_PATH))
        {
            return Err(invalid("skills/ and mcp.json are discovered automatically"));
        }
        for file in files {
            if inline_connectors && file.starts_with("connectors/") {
                return Err(invalid(
                    "inline connectors and connectors/ cannot be combined",
                ));
            }
            if let Some(folder) = file.strip_suffix("/SKILL.md")
                && let Some(name) = folder.strip_prefix("skills/")
                && let Ok(id) = ManifestLocalId::new(name)
                && let Ok(path) = PluginPath::new(folder)
            {
                contributions.skills.push(SkillContribution { id, path });
            }
        }
        let mut permissions = ash.permissions;
        let declared_permissions = permissions.len();
        let servers = if ash.servers.is_some() {
            inline.servers
        } else {
            servers
        };
        if !servers.is_empty() {
            let mut hosts = BTreeSet::new();
            for (id, server) in servers {
                match server {
                    AgentMcpServer::Http(url) => {
                        let host = NetworkHost::new(url.host_str().expect("validated endpoint"))
                            .expect("validated host");
                        if !permissions.iter().any(
                            |p| matches!(p, Permission::Network { hosts } if hosts.contains(&host)),
                        ) {
                            hosts.insert(host);
                        }
                    }
                    AgentMcpServer::Stdio { executable, .. } => {
                        let request = Permission::Process { executable };
                        if !permissions.contains(&request) {
                            permissions.push(request);
                        }
                    }
                }
                contributions.mcp_servers.push(McpServerContribution {
                    id,
                    definition: PluginPath::new(AGENT_MCP_PATH).expect("fixed path"),
                });
            }
            if !hosts.is_empty() {
                permissions.push(Permission::Network {
                    hosts: hosts.into_iter().collect(),
                });
            }
        }
        let text = |value: &Value| {
            value
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        };
        let manifest = Self {
            schema_version: super::validation::SUPPORTED_SCHEMA_VERSION,
            id: ash.id.unwrap_or_else(|| {
                PluginPackageId::new(default_id(&name)).expect("validated plugin name")
            }),
            version,
            display_name: text(&root["displayName"])
                .filter(|s| super::validation::valid_display_name(s))
                .unwrap_or(name),
            developer: text(&root["author"]["name"])
                .filter(|s| super::validation::validate_release_metadata(Some(s), None).is_ok()),
            description: text(&root["description"])
                .filter(|s| super::validation::validate_description(s).is_ok()),
            license: text(&root["license"]).filter(|s| super::validation::valid_license(s)),
            compatibility: ash.compatibility.unwrap_or_else(|| PluginCompatibility {
                ash: super::AshVersionRequirement::new("*").expect("any host version"),
            }),
            updated_at: ash.updated_at,
            ui_targets: ash.ui_targets,
            contributions,
            permissions,
            credential_slots: ash.credential_slots,
            metadata: ash.metadata,
        };
        manifest.validate()?;
        Ok((manifest, declared_permissions))
    }
}

/// A single Windows application requested by this stdio service. The launcher
/// must independently authorize the target application and desktop adapter.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopAccess {
    pub application: String,
    pub modules: Vec<String>,
}

/// Non-secret process settings from the standard stdio component.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AgentStdioOptions {
    pub env: BTreeMap<String, String>,
    pub cwd: Option<String>,
    pub desktop_access: Option<DesktopAccess>,
}

pub enum AgentMcpServer {
    Http(Url),
    Stdio {
        executable: PluginPath,
        args: Vec<String>,
        options: AgentStdioOptions,
    },
}

/// Transports and explicit account bindings in a source or published plugin.
#[derive(Default)]
pub struct InlineMcp {
    pub servers: BTreeMap<ManifestLocalId, AgentMcpServer>,
    pub oauth: BTreeMap<ManifestLocalId, ManifestLocalId>,
    pub runtimes: BTreeMap<ManifestLocalId, Value>,
    connectors: Vec<ConnectorContribution>,
    credential_slots: Vec<CredentialSlot>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct InlineConnector {
    id: Option<ManifestLocalId>,
    name: Option<String>,
    description: Option<String>,
}

fn valid_extensions(value: &Value) -> bool {
    value.as_object().is_some_and(|map| {
        map.iter().all(|(namespace, data)| {
            namespace.split('.').count() >= 2
                && namespace.split('.').all(|part| {
                    !part.is_empty()
                        && !part.starts_with('-')
                        && !part.ends_with('-')
                        && part
                            .bytes()
                            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                })
                && data.is_object()
        })
    })
}

fn address(source: &Value) -> Result<Option<(&str, &Value)>, PluginError> {
    match (source.get("urlType"), source.get("url")) {
        (None, None) => Ok(None),
        (Some(Value::String(kind)), Some(raw @ Value::String(text)))
            if matches!(kind.as_str(), "api" | "mcp") =>
        {
            let url = Url::parse(text).map_err(|_| invalid("invalid server URL"))?;
            if !text.starts_with("https://")
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || url.host_str().is_none()
                || text.chars().any(char::is_whitespace)
            {
                return Err(invalid("expected a public HTTPS server URL"));
            }
            Ok(Some((kind, raw)))
        }
        _ => Err(invalid("url and urlType must be specified together")),
    }
}

// The host alone owns the product account. A package can describe it for display,
// but this entry never creates an executable server, permission or credential.
fn native_account(id: &str, source: &Value, github: bool) -> Result<bool, PluginError> {
    if source["auth"] != "github" {
        return Ok(false);
    }
    if !github
        || id != "github-api"
        || source["urlType"] != "api"
        || source["url"] != "https://api.github.com"
        || !source.as_object().is_some_and(|v| {
            v.keys().all(|k| {
                matches!(
                    k.as_str(),
                    "name" | "url" | "urlType" | "auth" | "description" | "label"
                )
            })
        })
    {
        return Err(invalid("invalid GitHub product account declaration"));
    }
    Ok(true)
}

impl InlineMcp {
    /// Search terms for one verified capability. Exclude transport, account and sibling metadata.
    pub fn search_label(plugin: &Value, id: &str) -> Option<String> {
        let server = &plugin["extensions"][ASH]["servers"][id];
        let mut names = Vec::new();
        for value in [&plugin["displayName"], &server["name"]] {
            if let Some(name) = value.as_str().map(str::trim)
                && super::validation::valid_display_name(name)
                && !names.contains(&name)
            {
                names.push(name);
            }
        }
        (!names.is_empty()).then(|| names.join(" "))
    }

    /// Join the Ash settings to the exact transports in mcp.json by server ID.
    /// Packages without server settings still use their original declarations.
    pub fn from_package(plugin: &Value, mcp: &[u8]) -> Result<Option<Self>, PluginError> {
        validate_manifest(plugin)?;
        Self::from_validated(plugin, &mut agent_mcp_servers(mcp))
    }

    fn from_validated(
        plugin: &Value,
        servers: &mut BTreeMap<ManifestLocalId, AgentMcpServer>,
    ) -> Result<Option<Self>, PluginError> {
        let ash = &plugin["extensions"][ASH];
        let Some(entries) = ash.get("servers") else {
            return Ok(None);
        };
        if ash.get("credentialSlots").is_some()
            || ash["contributions"].get("connectors").is_some()
            || ash["contributions"].get("mcpServers").is_some()
            || plugin["extensions"]
                .get("io.github.chogng.extensions")
                .is_some()
        {
            return Err(invalid("conflicting server declarations"));
        }
        let entries = entries
            .as_object()
            .filter(|v| !v.is_empty())
            .ok_or_else(|| invalid("expected named servers"))?;
        if servers.is_empty() {
            // A missing or incompatible MCP component cannot disable independent skills.
            return Ok(Some(Self::default()));
        }
        let mut result = Self::default();
        for (id, entry) in entries {
            if native_account(
                id,
                entry,
                plugin["name"] == "github" && ash["id"] == "ash/github",
            )? {
                continue;
            }
            let id = ManifestLocalId::new(id).map_err(|_| invalid("invalid server id"))?;
            let Some(server) = servers.remove(&id) else {
                tracing::warn!(server = %id, "Skipping settings for unavailable MCP transport");
                continue;
            };
            let name = entry["name"]
                .as_str()
                .filter(|n| !n.trim().is_empty())
                .ok_or_else(|| invalid("missing server name"))?;
            if !entry.as_object().is_some_and(|v| {
                v.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "name" | "url" | "urlType" | "auth" | "runtime" | "tools" | "connector"
                    )
                })
            }) || (address(entry)?.is_some()
                && (entry["urlType"] != "api" || !matches!(server, AgentMcpServer::Stdio { .. })))
            {
                return Err(invalid("transport must be declared only in mcp.json"));
            }
            result.bind(id, entry, name, server)?;
        }
        if !servers.is_empty() {
            return Err(invalid("undeclared MCP transport"));
        }
        Ok(Some(result))
    }

    /// Resolve a signed connector capability from a compact package.
    pub fn connector_declaration(
        plugin: &[u8],
        mcp: &[u8],
        id: &str,
    ) -> Result<Value, PluginError> {
        if plugin.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(invalid("oversized plugin.json"));
        }
        let plugin = serde_json::from_slice(plugin).map_err(|_| invalid("invalid plugin.json"))?;
        let bindings =
            Self::from_package(&plugin, mcp)?.ok_or_else(|| invalid("missing servers"))?;
        let c = bindings
            .connectors
            .iter()
            .find(|c| c.id.as_str() == id)
            .ok_or_else(|| invalid("missing connector binding"))?;
        Ok(
            serde_json::json!({"schemaVersion":1,"id":id,"displayName":c.display_name,"description":c.description,
            "mcpServer":c.mcp_server.as_str(), "authentication": if bindings.oauth.contains_key(&c.id) {"oauth"} else {"none"}}),
        )
    }

    fn bind(
        &mut self,
        id: ManifestLocalId,
        source: &Value,
        name: &str,
        server: AgentMcpServer,
    ) -> Result<(), PluginError> {
        let name = source["name"].as_str().unwrap_or(name);
        if let Some(lock) = source.get("runtime") {
            if !matches!(server, AgentMcpServer::Stdio { .. })
                || !matches!(lock["type"].as_str(), Some("python" | "node"))
                || !lock["version"]
                    .as_str()
                    .is_some_and(|v| semver::VersionReq::parse(v).is_ok())
                || lock
                    .get("dependencies")
                    .is_some_and(|deps| !deps.is_array())
            {
                return Err(invalid("expected a local Node or Python runtime"));
            }
            self.runtimes.insert(id.clone(), lock.clone());
        }
        let oauth = match source.get("auth") {
            None | Some(Value::Null) => false,
            Some(Value::String(auth))
                if auth == "oauth" && matches!(server, AgentMcpServer::Http(_)) =>
            {
                true
            }
            _ => return Err(invalid("auth must be null or oauth on an HTTPS server")),
        };
        if oauth || source.get("connector").is_some() {
            let connector: InlineConnector = source
                .get("connector")
                .map(|v| serde_json::from_value(v.clone()))
                .transpose()
                .map_err(|_| invalid("invalid inline connector"))?
                .unwrap_or_default();
            let key = connector.id.unwrap_or_else(|| id.clone());
            if self.connectors.iter().any(|c| c.id == key) {
                return Err(invalid("duplicate connector id"));
            }
            let display_name = connector.name.unwrap_or_else(|| name.to_owned());
            self.connectors.push(ConnectorContribution {
                id: key.clone(),
                mcp_server: id.clone(),
                description: connector
                    .description
                    .unwrap_or_else(|| display_name.clone()),
                display_name,
            });
            if oauth {
                self.oauth.insert(key.clone(), id.clone());
                self.credential_slots.push(CredentialSlot {
                    name: key.clone(),
                    kind: CredentialKind::SecretText,
                    required_for: vec![
                        ContributionReference {
                            kind: ContributionKind::Connector,
                            id: key,
                        },
                        ContributionReference {
                            kind: ContributionKind::Mcp,
                            id: id.clone(),
                        },
                    ],
                });
            }
        }
        self.servers.insert(id, server);
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", deny_unknown_fields)]
enum Server {
    #[serde(rename = "streamable-http")]
    Http {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
    #[serde(rename = "stdio")]
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: BTreeMap<String, String>,
        cwd: Option<String>,
    },
}

fn parse_server(mut value: Value) -> Option<AgentMcpServer> {
    let fields = value.as_object_mut()?;
    let extensions = fields.remove("extensions");
    if extensions.as_ref().is_some_and(|v| !valid_extensions(v))
        || fields.get("cwd").is_some_and(|v| !v.is_string())
    {
        return None;
    }
    let desktop_access = extensions
        .as_ref()
        .and_then(|ext| ext[ASH].get("desktopAccess"))
        .map(DesktopAccess::deserialize)
        .transpose()
        .ok()?;
    match serde_json::from_value(value).ok()? {
        Server::Http { url, headers } => {
            if desktop_access.is_some() {
                return None;
            }
            let url = Url::parse(&url).ok()?;
            (headers.is_empty()
                && url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none()
                && url
                    .host_str()
                    .is_some_and(|host| NetworkHost::new(host).is_ok()))
            .then_some(AgentMcpServer::Http(url))
        }
        Server::Stdio {
            command,
            args,
            env,
            cwd,
        } => {
            let executable = PluginPath::new(command.strip_prefix("./")?).ok()?;
            if args.len() > 128
                || args.iter().map(String::len).sum::<usize>() > 16 * 1024
                || args.iter().any(|arg| arg.contains(['\0', '\n', '\r']))
                || env.iter().any(|(key, value)| {
                    key.is_empty()
                        || key.contains(['=', '\0'])
                        || value.contains('\0')
                        || key.eq_ignore_ascii_case("PLUGIN_ROOT")
                        || key.eq_ignore_ascii_case("PLUGIN_DATA")
                })
                || cwd.as_ref().is_some_and(|v| {
                    v.contains('\0')
                        || !(v.starts_with("./")
                            || ["${PLUGIN_ROOT}", "${PLUGIN_DATA}"].iter().any(|prefix| {
                                v.strip_prefix(prefix)
                                    .is_some_and(|tail| tail.is_empty() || tail.starts_with('/'))
                            }))
                })
            {
                return None;
            }
            Some(AgentMcpServer::Stdio {
                executable,
                args,
                options: AgentStdioOptions {
                    env,
                    cwd,
                    desktop_access,
                },
            })
        }
    }
}

/// Parse the transport subset shared by signed packages and local development.
/// Invalid entries never suppress a sibling server or a portable skill.
pub fn agent_mcp_servers(bytes: &[u8]) -> BTreeMap<ManifestLocalId, AgentMcpServer> {
    let mut result = BTreeMap::new();
    let Ok(Value::Object(mut config)) = serde_json::from_slice(bytes) else {
        tracing::warn!("Ignoring invalid mcp.json");
        return result;
    };
    let servers = config.remove("mcpServers");
    let Some(Value::Object(servers)) = servers.filter(|_| {
        bytes.len() as u64 <= MAX_MCP_DEFINITION_BYTES
            && config.len() == 1
            && config.get("$schema").and_then(Value::as_str) == Some(MCP_SCHEMA)
    }) else {
        tracing::warn!("Ignoring unsupported mcp.json");
        return result;
    };
    for (key, value) in servers {
        if let Ok(id) = ManifestLocalId::new(&key)
            && let Some(server) = parse_server(value)
        {
            result.insert(id, server);
        } else {
            tracing::warn!(server = %key, "Ignoring unsupported MCP server");
        }
    }
    result
}
