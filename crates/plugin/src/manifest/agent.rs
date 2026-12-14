//! Read an Agent Plugins 1.0 package into the same validated model used by the
//! activation authority. Discovery uses only the files captured by the package scan.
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
use serde::Deserialize;
use serde_json::Value;

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use url::Url;

const PLUGIN_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const MCP_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const ASH: &str = "io.github.chogng.ash";
pub const AGENT_MCP_PATH: &str = "mcp.json";
pub const MAX_MCP_DEFINITION_BYTES: u64 = 64 * 1024;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct AshSettings {
    id: Option<PluginPackageId>,
    display_name: Option<String>,
    compatibility: Option<PluginCompatibility>,
    updated_at: Option<String>,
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

impl PluginManifest {
    /// Resolve portable metadata and fixed component locations before applying
    /// Ash's contribution, path and permission checks. Never fetch remote schemas.
    pub fn from_agent_plugin<'a>(
        bytes: &[u8],
        files: impl Iterator<Item = &'a str>,
        mcp: Option<&[u8]>,
    ) -> Result<Self, PluginError> {
        if bytes.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(invalid("plugin.json exceeds the 1 MiB size limit"));
        }
        let root: Value =
            serde_json::from_slice(bytes).map_err(|_| invalid("invalid plugin.json"))?;
        if root["$schema"] != PLUGIN_SCHEMA {
            return Err(invalid(
                "plugin.json requires the Agent Plugins 1.0.0 $schema",
            ));
        }
        let name = root["name"]
            .as_str()
            .filter(|s| valid_name(s))
            .ok_or_else(|| invalid("invalid Agent Plugins name"))?
            .to_owned();
        for (key, value) in root.as_object().expect("schema requires an object") {
            let valid = match key.as_str() {
                "$schema" | "name" | "version" | "description" | "license" | "homepage"
                | "repository" => value.is_string(),
                "keywords" => value
                    .as_array()
                    .is_some_and(|items| items.iter().all(Value::is_string)),
                "author" => value.as_object().is_some_and(|fields| {
                    fields.iter().all(|(k, v)| {
                        matches!(k.as_str(), "name" | "email" | "url") && v.is_string()
                    })
                }),
                "extensions" if value.is_object() => true,
                _ => {
                    tracing::warn!(field = %key, "Ignoring unsupported plugin.json field");
                    continue;
                }
            };
            if !valid {
                return Err(invalid(format!("invalid plugin.json field: {key}")));
            }
        }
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
        if !contributions.skills.is_empty()
            || contributions
                .mcp_servers
                .iter()
                .any(|s| s.definition.as_str() == AGENT_MCP_PATH)
        {
            return Err(invalid("skills/ and mcp.json are discovered automatically"));
        }
        for file in files {
            if let Some(folder) = file.strip_suffix("/SKILL.md")
                && let Some(name) = folder.strip_prefix("skills/")
                && let Ok(id) = ManifestLocalId::new(name)
                && let Ok(path) = PluginPath::new(folder)
            {
                contributions.skills.push(SkillContribution { id, path });
            }
        }
        let mut permissions = ash.permissions;
        if let Some(bytes) = mcp {
            let mut hosts = BTreeSet::new();
            for (id, server) in agent_mcp_servers(bytes) {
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
                        // Discovery must never add a process grant to a local package.
                        if !permissions.iter().any(|p| matches!(p,Permission::Process{executable:allowed} if *allowed==executable)) {
                            tracing::warn!(server=%id,"Ignoring MCP server without a matching process permission");
                            continue;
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
            display_name: ash.display_name.unwrap_or(name),
            developer: text(&root["author"]["name"]),
            description: text(&root["description"]),
            license: text(&root["license"]),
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
        Ok(manifest)
    }
}

pub enum AgentMcpServer {
    Http(Url),
    Stdio {
        executable: PluginPath,
        args: Vec<String>,
    },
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
    },
}

fn parse_server(value: Value) -> Option<AgentMcpServer> {
    match serde_json::from_value(value).ok()? {
        Server::Http { url, headers } => {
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
        Server::Stdio { command, args } => {
            let executable = PluginPath::new(command.strip_prefix("./")?).ok()?;
            if args.len() > 128
                || args.iter().map(String::len).sum::<usize>() > 16 * 1024
                || args.iter().any(|arg| {
                    arg.contains(['\r', '\n', '\0'])
                        || arg.contains("${PLUGIN_ROOT}")
                        || arg.contains("${PLUGIN_DATA}")
                })
            {
                return None;
            }
            Some(AgentMcpServer::Stdio { executable, args })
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
