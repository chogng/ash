//! The model-visible tool surface frozen for one accepted Turn.

use crate::ToolName;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactKind {
    Docs,
    Sheet,
    Data,
    Slides,
    Design,
    Whiteboard,
    Motion,
}

/// Product surface requesting edits. Host permissions are checked independently.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactOrigin {
    Chat,
    Code,
}

/// The immutable target chosen by the caller. Binding IDs are opaque, never paths or commands.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ArtifactIntent {
    Create {
        kind: ArtifactKind,
        /// Renderer-owned selection of immutable design system snapshots for this turn.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        design_system_grant: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(alias = "slideAssets")]
        #[ts(optional)]
        asset_grant: Option<String>,
    },
    Bound {
        kind: ArtifactKind,
        binding_id: String,
        origin: ArtifactOrigin,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[serde(alias = "slideAssets")]
        #[ts(optional)]
        asset_grant: Option<String>,
    },
    External {
        binding_id: String,
    },
}

impl ArtifactIntent {
    pub fn from_input(input: &[crate::UserInput]) -> Option<&Self> {
        input.iter().find_map(|item| match item {
            crate::UserInput::ToolSelection { artifact, .. } => artifact.as_ref(),
            _ => None,
        })
    }

    /// Opaque renderer grant, scoped to one native artifact turn.
    pub fn asset_grant(&self) -> Option<&str> {
        match self {
            Self::Create { asset_grant, .. } | Self::Bound { asset_grant, .. } => {
                asset_grant.as_deref()
            }
            Self::External { .. } => None,
        }
    }

    pub fn is_valid(&self) -> bool {
        if let Self::Create {
            kind,
            design_system_grant: Some(grant),
            ..
        } = self
            && (!matches!(kind, ArtifactKind::Design | ArtifactKind::Slides)
                || grant.len() != 36
                || !grant.bytes().enumerate().all(|(index, byte)| {
                    if matches!(index, 8 | 13 | 18 | 23) {
                        byte == b'-'
                    } else {
                        byte.is_ascii_hexdigit()
                    }
                }))
        {
            return false;
        }
        if let Some(grant) = self.asset_grant()
            && (!matches!(
                self,
                Self::Create { .. }
                    | Self::Bound {
                        origin: ArtifactOrigin::Chat,
                        ..
                    }
            ) || grant.len() != 36
                || !grant.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'))
        {
            return false;
        }
        match self {
            Self::Create { .. } => true,
            Self::Bound { binding_id, .. } | Self::External { binding_id } => {
                (1..=128).contains(&binding_id.len())
                    && binding_id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            }
        }
    }
}

/// Preserve the submitted selection separately when host restrictions narrow its effective scope.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequestedToolScope {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deep_search: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact: Option<ArtifactIntent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<ToolName>>,
}

/// Semantic capability, independent of a tool's provider and execution host.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS,
)]
#[serde(rename_all = "camelCase")]
pub enum ToolCategory {
    Read,
    Edit,
    Search,
    Execute,
    Browser,
    Web,
    Agent,
    Plan,
    Workbench,
    Sessions,
    Projects,
    Automations,
    App,
    Memory,
    Skills,
    Image,
}

/// A product or caller composes a scope from capability groups and exact tools.
/// An absent scope retains the host catalog; an explicit empty scope permits no tools.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolScope {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    /// Product-authored reusable sets. Category labels never grant membership by themselves.
    #[serde(default)]
    pub sets: Vec<String>,
    /// Optional narrowing filter over the selected sets and exact tools.
    #[serde(default)]
    pub categories: Vec<ToolCategory>,
    #[serde(default)]
    pub tools: Vec<ToolName>,
}

impl ToolScope {
    pub fn validate(&self) -> Result<(), String> {
        if self.profile.as_ref().is_some_and(|id| {
            id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        }) || self.sets.len() > 256
            || self.sets.iter().any(|id| {
                id.is_empty()
                    || id.len() > 128
                    || !id.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')
                    })
            })
            || self
                .sets
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.sets.len()
            || self.tools.len() > 4096
            || self
                .tools
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.tools.len()
            || self
                .categories
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != self.categories.len()
        {
            return Err("Tool scope requires valid profile/set IDs, at most 256 unique sets, unique categories and at most 4096 unique tool names".into());
        }
        Ok(())
    }

    pub fn includes(
        &self,
        name: &ToolName,
        category: Option<ToolCategory>,
        set: Option<&str>,
    ) -> bool {
        (self.tools.contains(name) || set.is_some_and(|set| self.sets.iter().any(|id| id == set)))
            && (self.categories.is_empty()
                || category.is_some_and(|category| self.categories.contains(&category)))
    }
}

/// Declared product composition; planned products never grant tools.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ToolProductStatus {
    Ready,
    Planned,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolProductProfile {
    pub id: String,
    pub sets: Vec<String>,
    pub status: ToolProductStatus,
}

/// Reusable product-authored membership, independent of category and provider grouping.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolSetDefinition {
    pub id: String,
    pub tools: Vec<ToolName>,
}

/// Immutable model-visible tool surface selected for one Turn.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolProfileSnapshot {
    pub id: String,
    pub revision: String,
    pub definition_digest: String,
    pub tool_names: Vec<ToolName>,
    /// User exclusions also apply to deferred discovery, nested calls and delegation.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub disabled_tools: Vec<ToolName>,
    /// Resolved positive scope, including deferred tools, frozen before this Turn starts.
    /// Unlike loading/exposure, this is also a ceiling for search and nested execution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_tools: Option<Vec<ToolName>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub requested: Option<RequestedToolScope>,
    pub parallel_tool_calls: bool,
}

impl ToolProfileSnapshot {
    pub fn artifact(&self) -> Option<&ArtifactIntent> {
        self.requested.as_ref()?.artifact.as_ref()
    }

    pub fn deep_search(&self) -> bool {
        self.requested
            .as_ref()
            .is_some_and(|scope| scope.deep_search)
    }

    pub fn matches_selection(
        &self,
        disabled: &[ToolName],
        allowed: Option<&[ToolName]>,
        artifact: Option<&ArtifactIntent>,
        deep_search: bool,
    ) -> bool {
        let submitted = self
            .requested
            .as_ref()
            .map_or(self.allowed_tools.as_deref(), |scope| {
                scope.allowed.as_deref()
            });
        self.disabled_tools == disabled
            && submitted == allowed
            && self.artifact() == artifact
            && self.deep_search() == deep_search
    }

    pub fn allows_tool(&self, name: &ToolName) -> bool {
        !self.disabled_tools.contains(name)
            && self.allowed_tools.as_ref().is_none_or(|allowed| {
                allowed.contains(name)
                    || (self.artifact().is_none()
                        && !allowed.is_empty()
                        && matches!(name.as_str(), "exec" | "wait"))
            })
    }
}
