use std::collections::BTreeMap;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

use crate::ConnectorMcpRuntimeError;
use ash_core_plugins::LocalCapabilitySource;
use ash_core_plugins::McpDefinition;
use ash_mcp::McpServerTransport;
use ash_rmcp_client::BearerToken;
use ash_rmcp_client::StdioServerCommand;
use ash_rmcp_client::StreamableHttpServer;
use url::Url;

use super::runtime_error;

const MAX_DEFINITION_BYTES: u64 = 64 * 1024;
const MAX_ARGUMENTS: usize = 128;
const MAX_ARGUMENT_BYTES: usize = 16 * 1024;

pub(super) enum ExtensionsMcpTransport {
    Stdio {
        executable: PathBuf,
        args: Vec<String>,
        current_dir: PathBuf,
        data_root: PathBuf,
        options: ash_plugin::AgentStdioOptions,
        managed: Option<Box<LocalCapabilitySource>>,
        sandbox: Option<crate::stdio_server_launcher::PluginSandbox>,
    },
    StreamableHttp {
        url: String,
    },
}

impl ExtensionsMcpTransport {
    pub(super) fn materialize(
        &self,
        credential: Option<&str>,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError> {
        match self {
            Self::Stdio {
                executable,
                args,
                current_dir,
                data_root,
                options,
                managed,
                ..
            } => {
                if managed.is_some() {
                    return Err(runtime_error("A managed MCP requires its private runtime"));
                }
                if credential.is_some() {
                    return Err(runtime_error(
                        "Extensions stdio MCP does not declare a credential injection slot",
                    ));
                }
                Ok(McpServerTransport::Stdio(crate::plugin_process::configure(
                    StdioServerCommand::new(executable),
                    current_dir,
                    data_root,
                    args,
                    options,
                )?))
            }
            Self::StreamableHttp { url } => {
                let endpoint = StreamableHttpServer::new(url)
                    .map_err(|error| runtime_error(error.to_string()))?;
                let endpoint = match credential {
                    Some(credential) => endpoint.with_bearer_token(
                        BearerToken::new(credential.to_string())
                            .map_err(|error| runtime_error(error.to_string()))?,
                    ),
                    None => endpoint,
                };
                Ok(McpServerTransport::StreamableHttp(endpoint))
            }
        }
    }
}

/// Only the immutable product package can opt a local server into file mediation.
/// MCP tool annotations and model arguments are never a source of authority.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FileTools {
    version: u32,
    pub(super) runtime: String,
    /// Optional managed helper in the same immutable product package.
    pub(super) companion: Option<String>,
    pub(super) tools: BTreeMap<String, ash_plugin::DirectoryAccess>,
}

fn file_tools(manifest: &serde_json::Value, id: &str) -> Result<Option<FileTools>, String> {
    let metadata = &manifest["extensions"]["io.github.chogng.ash"]["metadata"];
    let Some(servers) = metadata.get("ash/file-tools") else {
        return Ok(None);
    };
    let servers = servers.as_object().ok_or("Invalid file tool servers")?;
    let Some(declaration) = servers.get(id) else {
        return Ok(None);
    };
    let files: FileTools =
        serde_json::from_value(declaration.clone()).map_err(|e| e.to_string())?;
    if files.version != 1
        || files.runtime.is_empty()
        || files
            .companion
            .as_ref()
            .is_some_and(|other| other.is_empty() || other == id)
        || files.tools.is_empty()
        || files.tools.keys().any(|name| name.is_empty())
    {
        return Err("Invalid file tool contract".into());
    }
    Ok(Some(files))
}

pub(super) struct ParsedServer {
    pub(super) transport: ExtensionsMcpTransport,
    pub(super) file_tools: Option<FileTools>,
    pub(super) search_label: Option<String>,
}

pub(super) fn parse_transport(source: &LocalCapabilitySource) -> Result<ParsedServer, String> {
    let mut files = None;
    let mut label = None;
    let bytes = read_definition(source.host_path(), MAX_DEFINITION_BYTES)?;
    let definition: McpDefinition = if source.relative_path() == "mcp.json" {
        let plugin = read_definition(&source.package_root().join("plugin.json"), 1024 * 1024)?;
        let manifest = serde_json::from_slice(&plugin).map_err(|e| e.to_string())?;
        files = file_tools(&manifest, source.id())?;
        label = ash_plugin::InlineMcp::search_label(&manifest, source.id());
        McpDefinition::from_agent_plugin(&bytes, &plugin, source.id())
            .map_err(|_| "Invalid Agent Plugins MCP server".to_owned())?
    } else {
        serde_json::from_slice(&bytes)
            .map_err(|_| "Extensions capability definition is invalid".to_string())?
    };
    if let Some(declaration) = &files {
        let McpDefinition::Stdio {
            runtime: Some(_),
            requests,
            args,
            ..
        } = &definition
        else {
            return Err("File tools require managed stdio".into());
        };
        let allowed = |access| requests.contains(&ash_plugin::Permission::Directory { access });
        if !source.allows_file_runtime(&declaration.runtime)
            || (!source.is_product_runtime() && !args.is_empty())
            || !allowed(ash_plugin::DirectoryAccess::Read)
            || !declaration.tools.values().copied().all(allowed)
        {
            return Err("File tools require product trust and declared directory access".into());
        }
    }
    let transport: Result<_, String> = match definition {
        McpDefinition::Stdio {
            schema_version: 1,
            command,
            args,
            options,
            runtime,
            requests,
        } => Ok(ExtensionsMcpTransport::Stdio {
            executable: resolve_executable(source.package_root(), &command)?,
            args: validate_args(args)?,
            options,
            data_root: source.data_root().to_path_buf(),
            current_dir: source.package_root().to_path_buf(),
            managed: runtime.map(|_| Box::new(source.clone())),
            // Only a validated, host-authorized file declaration can use the
            // product file transport. Other servers in the plugin stay isolated.
            sandbox: (!source.is_product_runtime() && files.is_none()).then(|| {
                crate::stdio_server_launcher::PluginSandbox::new(
                    source.package_root(),
                    source.data_root(),
                    &requests,
                )
            }),
        }),
        McpDefinition::Http {
            schema_version: 1,
            url,
        } => {
            let endpoint =
                Url::parse(&url).map_err(|_| "Extensions MCP endpoint is invalid".to_string())?;
            if !url.starts_with("https://")
                || url.contains(['\r', '\n'])
                || endpoint.scheme() != "https"
                || !endpoint.username().is_empty()
                || endpoint.password().is_some()
                || endpoint.fragment().is_some()
                || endpoint.host_str().is_none()
            {
                return Err("Extensions MCP endpoint must be credential-free HTTPS".into());
            }
            Ok(ExtensionsMcpTransport::StreamableHttp { url })
        }
        _ => Err("Extensions MCP contract version is unsupported".into()),
    };
    Ok(ParsedServer {
        transport: transport?,
        file_tools: files,
        search_label: label,
    })
}

fn read_definition(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|_| "Extensions capability definition is unavailable".to_string())?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err("Extensions capability definition exceeds its file contract".into());
    }
    std::fs::read(path).map_err(|_| "Extensions capability definition is unavailable".to_string())
}

fn resolve_executable(package_root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if relative.trim().is_empty()
        || path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Extensions MCP executable path is invalid".into());
    }
    let executable = package_root
        .join(path)
        .canonicalize()
        .map_err(|_| "Extensions MCP executable is unavailable".to_string())?;
    if !executable.starts_with(package_root) || !executable.is_file() {
        return Err("Extensions MCP executable escaped its immutable package".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if executable
            .metadata()
            .map_err(|_| "Extensions MCP executable is unavailable".to_string())?
            .permissions()
            .mode()
            & 0o111
            == 0
        {
            return Err("Extensions MCP executable is not executable".into());
        }
    }
    Ok(executable)
}

fn validate_args(args: Vec<String>) -> Result<Vec<String>, String> {
    if args.len() > MAX_ARGUMENTS
        || args.iter().map(String::len).sum::<usize>() > MAX_ARGUMENT_BYTES
        || args
            .iter()
            .any(|argument| argument.contains('\0') || argument.contains(['\r', '\n']))
    {
        return Err("Extensions MCP arguments exceed safe limits".into());
    }
    Ok(args)
}
