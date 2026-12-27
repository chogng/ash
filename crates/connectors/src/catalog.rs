use crate::AppCatalog;
use crate::RegisteredApp;
use ash_core_plugins::BuiltInToolPermission;
use ash_core_plugins::EditorExtensionPolicy;
use ash_extension_api::CapabilityToolContribution;
use ash_protocol::ToolSourceProvenance;
use ash_tools::ToolDefinition;
use ash_tools::ToolInvocationKind;
use sha2::Digest;
use std::collections::BTreeMap;

pub enum PackageSource {
    Marketplace,
    Plugin,
}

impl PackageSource {
    /// The digest preserves the full package identity through truncation and
    /// replacement of punctuation that ToolScope does not accept.
    pub fn tool_set(self, id: &str) -> String {
        let source = match self {
            Self::Marketplace => "marketplace",
            Self::Plugin => "plugin",
        };
        let slug: String = id
            .chars()
            .take(56)
            .map(|ch| {
                if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                    ch
                } else {
                    '_'
                }
            })
            .collect();
        let digest = format!("{:x}", sha2::Sha256::digest(id.as_bytes()));
        format!("ash_apps.{source}.{slug}.{}", &digest[..32])
    }
}

impl AppCatalog {
    pub fn reserved_tool_set(&self, id: &str) -> bool {
        id.starts_with("ash_apps.") || self.0.iter().any(|app| app.tool_set == id)
    }

    pub fn native_owner(
        &self,
        contribution: &CapabilityToolContribution,
        definition: &ToolDefinition,
    ) -> Option<&'static str> {
        let set = contribution.executor().tool_set()?;
        self.0
            .iter()
            .find(|app| set == app.tool_set && (app.owns_native)(contribution, definition))
            .map(|app| app.id)
    }

    /// Only a host-bound owner can claim a built-in set. Package membership is
    /// derived from the same generation's authenticated server bindings.
    pub fn mcp_tool_set<'a>(
        &self,
        built_in: Option<&str>,
        packages: &'a BTreeMap<String, String>,
        sources: &[ToolSourceProvenance],
    ) -> Option<&'a str> {
        if let Some(id) = built_in {
            return self
                .0
                .iter()
                .find(|app| app.id == id)
                .map(|app| app.tool_set);
        }
        sources.iter().find_map(|source| match source {
            ToolSourceProvenance::Mcp { server_id, .. } => {
                packages.get(server_id).map(String::as_str)
            }
            _ => None,
        })
    }
}

/// Borrowed from a live transport binding. The owning adapter checks its lease
/// before projecting a tool into the permission editor.
pub struct ConnectedTool<'a> {
    pub app_id: &'a str,
    pub definition: &'a ash_protocol::ToolDefinition,
    pub title: &'a str,
    pub read_only: bool,
    pub digest: &'a str,
}

pub struct ToolSummary {
    pub name: String,
    pub title: Option<String>,
    pub description: String,
    pub read_only: bool,
    pub digest: String,
    pub permission: BuiltInToolPermission,
}

pub struct ToolDetails {
    pub description: String,
    pub input_schema: serde_json::Value,
}

impl ConnectedTool<'_> {
    pub fn summary(&self, policy: &EditorExtensionPolicy) -> ToolSummary {
        ToolSummary {
            name: self.definition.name.to_string(),
            title: Some(self.title.to_owned()),
            description: self.definition.description.clone(),
            read_only: self.read_only,
            permission: policy.tool_permission(
                self.app_id,
                self.definition.name.as_str(),
                self.digest,
            ),
            digest: self.digest.to_owned(),
        }
    }

    pub fn details(&self) -> ToolDetails {
        ToolDetails {
            description: self.definition.description.clone(),
            input_schema: self.definition.parameters.clone(),
        }
    }
}

impl<R> RegisteredApp<R> {
    /// Denied tools must remain editable. Fetch the saved decision for the
    /// current definition without copying every schema into the overview.
    pub fn tools<'a>(
        &self,
        policy: &EditorExtensionPolicy,
        connected: impl Iterator<Item = ConnectedTool<'a>>,
    ) -> Option<Vec<ToolSummary>> {
        let id = self.id();
        let native = self
            .native_tools()?
            .into_iter()
            .map(|(definition, read_only)| {
                let digest = definition.digest().to_string();
                ToolSummary {
                    name: definition.name().to_string(),
                    title: None,
                    description: definition.description().to_owned(),
                    read_only,
                    permission: policy.tool_permission(id, definition.name().as_str(), &digest),
                    digest,
                }
            });
        Some(
            native
                .chain(
                    connected
                        .filter(|tool| tool.app_id == id)
                        .map(|tool| tool.summary(policy)),
                )
                .collect(),
        )
    }

    pub fn tool_details(
        &self,
        name: &str,
        connected: Option<ConnectedTool<'_>>,
    ) -> Option<ToolDetails> {
        if let Some(tool) = connected
            .filter(|tool| tool.app_id == self.id() && tool.definition.name.as_str() == name)
        {
            return Some(tool.details());
        }
        let (definition, _) = self
            .native_tools()?
            .into_iter()
            .find(|(definition, _)| definition.name().as_str() == name)?;
        let ToolInvocationKind::Function { input_schema } = definition.invocation() else {
            return None;
        };
        Some(ToolDetails {
            description: definition.description().to_owned(),
            input_schema: input_schema.as_value().clone(),
        })
    }
}
