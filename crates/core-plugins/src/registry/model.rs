use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageRef {
    pub id: String,
    pub version: String,
    pub digest: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactHandle {
    pub id: String,
    pub package: PackageRef,
}

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapabilityRef {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResourceRef {
    pub id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CapabilityKind {
    Skill,
    Mcp,
    Cli,
    Connector,
    Theme,
    Language,
    Localization,
    Executable,
    EditorExtension,
    Asset,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapabilityDescriptor {
    pub reference: CapabilityRef,
    pub kind: CapabilityKind,
    pub id: String,
    pub contract_version: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authentication_provider: Option<String>,
}

/// Optional signed release metadata. Only the runtime supplies executable tools.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct McpPreview {
    #[serde(rename = "api_url", skip_serializing_if = "Option::is_none")]
    pub api_url: Option<String>,
    #[serde(rename = "mcp_url")]
    pub mcp_url: Option<String>,
    pub hosting: Option<String>,
    pub label: std::collections::BTreeMap<String, String>,
    pub description: std::collections::BTreeMap<String, String>,
    pub tools: Vec<String>,
    pub connectors: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AvailableCapability {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_preview: Option<McpPreview>,
    pub kind: CapabilityKind,
    pub id: String,
    pub contract_version: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authentication_provider: Option<String>,
}

pub use ash_plugin::ExtensionUiTarget;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageSummary {
    #[serde(default)]
    pub has_icon: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recommendation_rank: Option<u32>,
    pub id: String,
    pub version: String,
    pub package_type: String,
    pub display_name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub localized_descriptions: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_targets: Option<Vec<ExtensionUiTarget>>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PackageSource {
    Official,
    ThirdParty,
    /// Installed from a product-pinned offline archive. Never a publisher claim.
    Offline,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpstreamRegistry {
    OfficialMcp,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpstreamReference {
    pub registry: UpstreamRegistry,
    pub name: String,
    pub version: String,
    pub record_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageDeveloper {
    pub name: String,
    pub verified: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageDetails {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub developer: Option<PackageDeveloper>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// Signed ZIP length, excluding separately provisioned runtimes and dependencies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_size_bytes: Option<u64>,
    /// ZIP plus platform dependencies missing from the verified cache.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_size_bytes: Option<u64>,
    pub package: PackageRef,
    pub package_type: String,
    pub display_name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub localized_descriptions: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub localized_overviews: Option<std::collections::BTreeMap<String, String>>,
    pub license: String,
    pub source: PackageSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<UpstreamReference>,
    pub capabilities: Vec<AvailableCapability>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_targets: Option<Vec<ExtensionUiTarget>>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchPackagesRequest {
    /// A refresh is an instruction for this read, not part of the paged query identity.
    #[serde(default)]
    pub force_refresh: bool,
    #[serde(default)]
    pub query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub package_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capability_kind: Option<CapabilityKind>,
    /// Requires an executable with a signed server route for this exact language ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
}

impl SearchPackagesRequest {
    pub(crate) fn is_discovery(&self) -> bool {
        self.package_type.as_deref() == Some("plugin")
            || matches!(
                self.capability_kind,
                Some(CapabilityKind::Skill | CapabilityKind::Mcp | CapabilityKind::Cli)
            )
    }

    /// Order the complete match set before applying a page boundary or a source limit.
    /// Preserve source order for ties and for unrelated extension queries.
    pub(crate) fn order_discovery(&self, packages: &mut [PackageSummary]) {
        if !self.is_discovery() {
            return;
        }
        let query = self.query.trim().to_lowercase();
        packages.sort_by_cached_key(|package| {
            let relevance = if query.is_empty() {
                0
            } else {
                let name = package.display_name.to_lowercase();
                if name == query {
                    0
                } else if name.starts_with(&query) {
                    1
                } else if name.contains(&query) {
                    2
                } else {
                    3
                }
            };
            (
                relevance,
                package.recommendation_rank.unwrap_or(u32::MAX),
                std::cmp::Reverse(package.updated_at.clone()),
            )
        });
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchPackagesResult {
    #[serde(default)]
    pub unavailable_sources: Vec<String>,
    pub packages: Vec<PackageSummary>,
}

/// One exact registry page; its cursor is bound to the query and verified catalog contents.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchPackagesPageRequest {
    pub source_id: String,
    pub search: SearchPackagesRequest,
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchPackagesPageResult {
    pub packages: Vec<PackageSummary>,
    pub total: usize,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GetPackageRequest {
    #[serde(default)]
    pub force_refresh: bool,
    pub package_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DownloadPackageRequest {
    pub package_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallPackageRequest {
    pub package_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdatePackageRequest {
    pub installation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallationState {
    Installed,
    PendingRemoval,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstalledPackage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_installed_at: Option<u64>,
    /// Materialized payload and private MCP files, excluding shared caches and interpreters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<PackageSummary>,
    pub installation_id: String,
    pub package: PackageRef,
    pub state: InstallationState,
    pub capabilities: Vec<CapabilityDescriptor>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListInstalledRequest {}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UninstallMode {
    IfUnused,
    WhenUnused,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UninstallPackageRequest {
    pub installation_id: String,
    pub mode: UninstallMode,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcquireCapabilityRequest {
    pub capability: CapabilityRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CapabilityLease {
    pub id: String,
    pub capability: CapabilityRef,
    pub installation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcquiredCapability {
    pub lease: CapabilityLease,
    pub spec: ActivationSpec,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseCapabilityRequest {
    pub lease_id: String,
}

/// Reports whether releasing the lease committed a deferred package removal.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReleaseCapabilityOutcome {
    pub installation_changed: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ActivationSpec {
    Skill(SkillActivationSpec),
    Mcp(McpActivationSpec),
    Connector(ConnectorActivationSpec),
    Theme(ThemeActivationSpec),
    Language(LanguageActivationSpec),
    Localization(LocalizationActivationSpec),
    Cli(ExecutableActivationSpec),
    Executable(ExecutableActivationSpec),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillActivationSpec {
    pub contract_version: String,
    pub resource: ResourceRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpActivationSpec {
    pub contract_version: String,
    pub transport: McpTransportSpec,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub network_hosts: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum McpTransportSpec {
    Stdio {
        executable: ResourceRef,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        args: Vec<String>,
    },
    StreamableHttp {
        url: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectorActivationSpec {
    pub contract_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authentication_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mcp: Option<CapabilityRef>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThemeActivationSpec {
    pub contract_version: String,
    pub manifest: ResourceRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LanguageActivationSpec {
    pub contract_version: String,
    pub manifest: ResourceRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalizationActivationSpec {
    pub contract_version: String,
    pub catalog: ResourceRef,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutableRuntime {
    Direct,
    Node,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutableActivationSpec {
    pub contract_version: String,
    pub runtime: ExecutableRuntime,
    pub entrypoint: ResourceRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenResourceRequest {
    pub lease_id: String,
    pub resource: ResourceRef,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResourceContent {
    pub media_type: String,
    pub data_base64: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsErrorCode {
    InvalidRequest,
    MethodNotFound,
    PackageNotFound,
    VersionNotFound,
    PackageUntrusted,
    PackageIncompatible,
    CapabilityNotFound,
    CapabilityUnsupported,
    LeaseNotFound,
    ResourceNotFound,
    InstallationNotFound,
    InstallationInUse,
    StorageUnavailable,
    ServiceUnavailable,
}
