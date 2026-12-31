//! Trusted product data only. Discovery and offline export never execute a provider.
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fs::File;
use std::io;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::OnceLock;

use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;

use super::*;
use crate::server::extension_host_runtime::product::Product;

const RESOURCE: &str = "ash-resources/extensions/github/agent/tools.yaml";
const PROGRAM: &str = "ash-github-extension";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Declaration {
    version: u32,
    tool_set: String,
    issue_tool_set: String,
    mcp_issue_tools: Vec<String>,
    schemas: BTreeMap<String, Value>,
    tools: BTreeMap<String, Record>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    description: String,
    input_schema: BTreeMap<String, String>,
    #[serde(default)]
    issue: bool,
}

pub(super) struct Entry {
    pub(super) operation: Operation,
    pub(super) definition: ToolDefinition,
    pub(super) issue: bool,
}

#[derive(Default)]
pub(super) struct Catalog {
    pub(super) tools: Vec<Entry>,
    mcp_issue_tools: BTreeSet<String>,
}

/// Check catalog constraints against the wire contract before publication.
trait CatalogSchema {
    fn accepts_schema(self, field: &str, schema: &Value) -> bool;
}
impl CatalogSchema for Operation {
    // Match the typed request decoder. A bad resource must not replace working
    // definitions, even if it still describes syntactically valid JSON Schema.
    fn accepts_schema(self, field: &str, schema: &Value) -> bool {
        let nullable = match field {
            "account_id" => !self.requires_account(),
            "query" => true,
            "head" => self == Self::PullRequests,
            "title" | "body" | "state" | "labels" | "assignees" => self == Self::UpdateIssue,
            _ => false,
        };
        let kind = match field {
            "page" | "number" | "check_id" => {
                let limit = if field == "page" {
                    u64::from(self.max_page())
                } else {
                    MAX_ID
                };
                if schema["minimum"] != 1
                    || !schema["maximum"]
                        .as_u64()
                        .is_some_and(|n| (1..=limit).contains(&n))
                {
                    return false;
                }
                "integer"
            }
            "labels" | "assignees" => {
                if schema["items"]["type"] != "string" {
                    return false;
                }
                "array"
            }
            "draft" => "boolean",
            _ => "string",
        };
        if nullable {
            schema["type"] == json!([kind, "null"])
        } else {
            schema["type"] == kind
        }
    }
}

fn parse(bytes: &[u8]) -> Result<Catalog, String> {
    let mut data: Declaration =
        serde_saphyr::from_str(std::str::from_utf8(bytes).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if data.version != 1
        || data.tool_set != TOOL_SET
        || data.issue_tool_set != ISSUE_TOOL_SET
        || data.tools.len() != Operation::ALL.len()
    {
        return Err("Invalid GitHub catalog version, tool sets or operation count".into());
    }
    let mut catalog = Catalog::default();
    for name in data.mcp_issue_tools {
        if name.is_empty()
            || !name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
            || !catalog.mcp_issue_tools.insert(name)
        {
            return Err("Invalid GitHub MCP tool name".into());
        }
    }
    for operation in Operation::ALL {
        let (name, fields) = operation.binding();
        let record = data
            .tools
            .remove(name)
            .ok_or_else(|| format!("Missing {name}"))?;
        let account = if operation.requires_account() {
            "selected_account"
        } else {
            "account"
        };
        if record.description.trim().is_empty()
            || record.input_schema.len() != fields.len() + 1
            || record.input_schema.get("account_id").map(String::as_str) != Some(account)
        {
            return Err(format!("Invalid {name} declaration"));
        }
        let mut properties = json!({});
        let mut required = vec!["owner", "repository", "account_id"];
        required.extend_from_slice(fields);
        for &field in &required {
            let key = match field {
                "owner" | "repository" => "text",
                _ => record
                    .input_schema
                    .get(field)
                    .ok_or_else(|| format!("Missing {name}.{field}"))?,
            };
            let schema = data
                .schemas
                .get(key)
                .ok_or_else(|| format!("Unknown GitHub schema {key}"))?;
            if !operation.accepts_schema(field, schema) {
                return Err(format!("Invalid {name}.{field} constraint"));
            }
            properties[field] = schema.clone();
        }
        let definition = ToolDefinition::function(
            ToolName::new(name).map_err(|e| e.to_string())?,
            record.description,
            ToolInputSchema::parse(json!({
                "type":"object", "properties":properties, "required":required, "additionalProperties":false,
            })).map_err(|e| e.to_string())?,
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::Strict,
            ToolLoading::Deferred,
        ).map_err(|e| e.to_string())?;
        catalog.tools.push(Entry {
            operation,
            definition,
            issue: record.issue,
        });
    }
    Ok(catalog)
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    let mut file = File::open(path)
        .map_err(|e| e.to_string())?
        .take(256 * 1024 + 1);
    file.read_to_end(&mut data).map_err(|e| e.to_string())?;
    if data.len() > 256 * 1024 {
        return Err("Oversized GitHub resource".into());
    }
    Ok(data)
}

fn root() -> Result<PathBuf, String> {
    if let Some(layout) = InstallContext::current().package_layout() {
        return Ok(layout
            .package_directory()
            .join("ash-resources/extensions/github"));
    }
    #[cfg(test)]
    return Ok(if std::env::var_os("TEST_SRCDIR").is_some() {
        PathBuf::from("extensions/github")
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../extensions/github")
    });
    #[cfg(not(test))]
    Err("GitHub product resources unavailable".into())
}

pub(crate) fn manifest() -> Result<Value, String> {
    let data = read(&root()?.join("package.json"))?;
    let manifest: Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
    if manifest["name"] != "github"
        || manifest["publisher"] != "ash"
        || manifest["ashRuntime"]["entrypoint"] != PROGRAM
        || manifest["ashAgentPlugin"]["connector"]["toolSet"] != TOOL_SET
    {
        return Err("Invalid GitHub product manifest".into());
    }
    Ok(manifest)
}

pub(crate) fn for_export(path: &Path) -> Result<Vec<ToolDefinition>, String> {
    Ok(parse(&read(path)?)?
        .tools
        .into_iter()
        .map(|t| t.definition)
        .collect())
}

// The installation and the native connector registry are process-wide. Each open
// Directory composes its own policy-filtered view of the same immutable snapshot.
#[derive(Default)]
struct Installed {
    catalog: Arc<Catalog>,
    product: Option<Product>,
    revision: u64,
}

impl Installed {
    fn load() -> Self {
        let install = InstallContext::current();
        let mut state = Installed::default();
        if install.method() == InstallMethod::Development
            && let Some(layout) = install.package_layout()
        {
            match Product::open(layout.package_directory(), "github", PROGRAM, true) {
                Ok(product) => state.product = Some(product),
                Err(error) => log::warn!("GitHub development updates unavailable: {error}"),
            }
        }
        match root()
            .and_then(|dir| read(&dir.join("agent/tools.yaml")))
            .and_then(|bytes| parse(&bytes))
        {
            Ok(catalog) => state.catalog = Arc::new(catalog),
            Err(error) => log::warn!("GitHub tools unavailable: {error}"),
        }
        state.refresh();
        state
    }

    fn refresh(&mut self) {
        let Some(product) = self.product.as_mut() else {
            return;
        };
        let mut candidate = None;
        match product.refresh_with(Some(RESOURCE), |data| {
            candidate = Some(parse(data).map_err(io::Error::other)?);
            Ok(())
        }) {
            Ok(true) => {
                self.catalog = Arc::new(candidate.expect("companion validated before selection"));
                self.revision += 1;
            }
            Ok(false) => {}
            Err(error) => log::warn!("Ignoring GitHub development update: {error}"),
        }
    }
}

fn installed() -> std::sync::MutexGuard<'static, Installed> {
    static INSTALL: OnceLock<Mutex<Installed>> = OnceLock::new();
    INSTALL
        .get_or_init(|| Mutex::new(Installed::load()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

pub(super) fn current() -> Arc<Catalog> {
    installed().catalog.clone()
}

pub(crate) fn is_mcp_issue_tool(name: &str) -> bool {
    current().mcp_issue_tools.contains(name)
}

pub(crate) fn refresh() -> u64 {
    let mut state = installed();
    state.refresh();
    state.revision
}

pub(crate) fn selected_program() -> Option<(PathBuf, Arc<File>)> {
    let state = installed();
    let product = state.product.as_ref()?;
    let lease = product.lease.clone()?;
    Some((
        product
            .directory
            .join(format!("{PROGRAM}{}", std::env::consts::EXE_SUFFIX)),
        lease,
    ))
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
