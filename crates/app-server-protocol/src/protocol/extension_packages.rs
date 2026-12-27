use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsPackageRefDto {
    /// Source-qualified plugin identity: `<name>@<extension_packages>`.
    pub id: String,
    pub version: String,
    pub digest: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsArtifactHandleDto {
    pub id: String,
    pub package: ExtensionsPackageRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsCapabilityRefDto {
    pub id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsResourceRefDto {
    pub id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsCapabilityKindDto {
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

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsCapabilityDescriptorDto {
    pub reference: ExtensionsCapabilityRefDto,
    pub kind: ExtensionsCapabilityKindDto,
    pub id: String,
    pub contract_version: String,
    pub permissions: Vec<String>,
    pub authentication_provider: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsMcpPreviewDto {
    pub api_url: Option<String>,
    pub mcp_url: Option<String>,
    pub hosting: Option<String>,
    pub label: std::collections::BTreeMap<String, String>,
    pub description: std::collections::BTreeMap<String, String>,
    pub tools: Vec<String>,
    pub connectors: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsAvailableCapabilityDto {
    /// Display only. Never authorizes a connection or a tool call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mcp_preview: Option<ExtensionsMcpPreviewDto>,
    pub kind: ExtensionsCapabilityKindDto,
    pub id: String,
    pub contract_version: String,
    pub permissions: Vec<String>,
    pub authentication_provider: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsPackageSummaryDto {
    /// Source-qualified plugin identity returned unchanged to lifecycle requests.
    pub id: String,
    pub version: String,
    pub package_type: String,
    pub display_name: String,
    /// Manifest fallback when the registry has no localized listing.
    pub description: String,
    /// Single-line list and header descriptions by language tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub localized_descriptions: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub has_icon: Option<bool>,
    /// Signed listing date in YYYY-MM-DD format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub updated_at: Option<String>,
    /// One-based editorial position within the source's recommended packages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recommendation_rank: Option<u32>,
    /// Absent for legacy packages that have not declared their product windows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ui_targets: Option<Vec<ExtensionsUiTargetDto>>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsUiTargetDto {
    Ide,
    Agents,
}

/// Latest catalog summaries for exact source-qualified IDs, independent of search pagination.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsLookupParams {
    pub package_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSearchParams {
    pub query: String,
    pub package_type: Option<String>,
    pub capability_kind: Option<ExtensionsCapabilityKindDto>,
    /// Requires a signed language-server route, excluding static-only language resources.
    pub language_id: Option<String>,
    pub limit: Option<u32>,
    /// Bypass catalog freshness for an explicit refresh of the first page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSearchResult {
    #[serde(default)]
    pub unavailable_sources: Vec<String>,
    pub packages: Vec<ExtensionsPackageSummaryDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsRecommendationPlatformDto {
    Macos,
    Linux,
    Windows,
    Other,
}

/// Read-only facts from the connected execution host; never exposes PATH or executable locations.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsRecommendationEnvironmentResult {
    pub platform: ExtensionsRecommendationPlatformDto,
    pub executables: Vec<String>,
    /// Validated product recommendations used for this probe. Older hosts omit the catalog.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub catalog: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSearchPageParams {
    pub source_id: String,
    pub query: String,
    pub package_type: Option<String>,
    pub capability_kind: Option<ExtensionsCapabilityKindDto>,
    pub language_id: Option<String>,
    pub page_size: u32,
    pub cursor: Option<String>,
    /// Bypass catalog freshness for an explicit refresh of the first page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSearchPageResult {
    pub packages: Vec<ExtensionsPackageSummaryDto>,
    pub total: u64,
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsIconParams {
    pub package_id: String,
    pub version: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsGetParams {
    /// Exact `<name>@<extension_packages>` returned by search; unqualified names are rejected.
    pub package_id: String,
    pub version: Option<String>,
    /// Recheck the registry before reviewing an update.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub force_refresh: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsDeveloperDto {
    pub name: String,
    /// Decided by the host for this exact publisher and signed source.
    pub verified: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsPackageDetailsDto {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub developer: Option<ExtensionsDeveloperDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub updated_at: Option<String>,
    /// Signed ZIP length, excluding separately provisioned runtimes and dependencies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub archive_size_bytes: Option<u64>,
    /// ZIP plus platform dependencies missing from the verified cache.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub download_size_bytes: Option<u64>,
    pub package: ExtensionsPackageRefDto,
    pub package_type: String,
    pub display_name: String,
    /// Manifest fallback when the registry has no localized listing.
    pub description: String,
    /// Single-line list and header descriptions by language tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub localized_descriptions: Option<std::collections::BTreeMap<String, String>>,
    /// Overview body by language tag. Only returned by the detail request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub localized_overviews: Option<std::collections::BTreeMap<String, String>>,
    pub license: String,
    pub source: ExtensionsPackageSourceDto,
    pub upstream: Option<ExtensionsUpstreamReferenceDto>,
    pub capabilities: Vec<ExtensionsAvailableCapabilityDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ui_targets: Option<Vec<ExtensionsUiTargetDto>>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsPackageSourceDto {
    Official,
    ThirdParty,
    Offline,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsUpstreamRegistryDto {
    OfficialMcp,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsUpstreamReferenceDto {
    pub registry: ExtensionsUpstreamRegistryDto,
    pub name: String,
    pub version: String,
    pub record_url: String,
    pub repository_url: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsDownloadParams {
    /// Exact `<name>@<extension_packages>` returned by search; unqualified names are rejected.
    pub package_id: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsInstallParams {
    /// Exact `<name>@<extension_packages>` returned by search; unqualified names are rejected.
    pub package_id: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsUpdateParams {
    pub installation_id: String,
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsUpdatePolicyDto {
    pub auto_check_updates: bool,
    pub auto_update: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsSetUpdatePolicyParams {
    pub policy: ExtensionsUpdatePolicyDto,
    #[ts(type = "number")]
    pub expected_revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsAvailableUpdateDto {
    pub installation_id: String,
    pub current: ExtensionsPackageRefDto,
    pub available: ExtensionsPackageRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsUpdatesResult {
    #[ts(type = "number")]
    pub revision: u64,
    pub policy: ExtensionsUpdatePolicyDto,
    pub can_manage: bool,
    pub checking: bool,
    #[ts(type = "number | null")]
    pub last_checked_at: Option<u64>,
    pub available: Vec<ExtensionsAvailableUpdateDto>,
    pub updated: Vec<ExtensionsPackageRefDto>,
    pub failures: Vec<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsInstallationStateDto {
    Installed,
    PendingRemoval,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsInstalledPackageDto {
    /// First installation in Unix milliseconds, preserved across updates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub first_installed_at: Option<u64>,
    /// Materialized payload and private MCP files, excluding shared caches and interpreters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub installed_size_bytes: Option<u64>,
    /// Official replacement when the publisher changed the package identifier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub successor_id: Option<String>,
    /// Catalog presentation bound to the installed release, available offline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<ExtensionsPackageSummaryDto>,
    pub installation_id: String,
    pub package: ExtensionsPackageRefDto,
    pub state: ExtensionsInstallationStateDto,
    pub capabilities: Vec<ExtensionsCapabilityDescriptorDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsListInstalledResult {
    pub instance_id: String,
    #[ts(type = "number")]
    pub generation: u64,
    pub packages: Vec<ExtensionsInstalledPackageDto>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsEditorExtensionPolicyActionDto {
    Enable,
    Disable,
    Grant,
    Revoke,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsEditorExtensionPolicyParams {
    pub installation_id: String,
    pub package_digest: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub action: ExtensionsEditorExtensionPolicyActionDto,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsEditorExecutionKindDto {
    Node,
    Native,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsEditorExtensionPolicyDto {
    pub installation_id: String,
    pub package: ExtensionsPackageRefDto,
    /// Entry selection does not promise API compatibility. Missing entries remain resources-only.
    pub entrypoint: Option<String>,
    /// Execution host selected by the verified source adapter, never inferred from a filename.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub execution_kind: Option<ExtensionsEditorExecutionKindDto>,
    pub enabled: bool,
    pub granted: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsEditorExtensionsResult {
    #[ts(type = "number")]
    pub revision: u64,
    pub extensions: Vec<ExtensionsEditorExtensionPolicyDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsBuiltInProviderEnablementParams {
    pub id: String,
    pub enabled: bool,
    #[ts(type = "number")]
    pub expected_revision: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsToolPermission {
    Allow,
    Ask,
    Deny,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsToolDetailsParams {
    pub id: String,
    pub tool: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsToolDetailsResult {
    pub description: String,
    #[ts(type = "unknown")]
    pub input_schema: serde_json::Value,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsSetToolPermissionParams {
    pub id: String,
    /// Each decision targets exactly the tool definition the user reviewed.
    pub tools: std::collections::BTreeMap<String, String>,
    pub permission: ExtensionsToolPermission,
    #[ts(type = "number")]
    pub expected_revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsProviderToolDto {
    pub name: String,
    pub definition_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub title: Option<String>,
    pub description: String,
    pub read_only: bool,
    pub permission: ExtensionsToolPermission,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsBuiltInProviderDto {
    /// Set when a catalog connector handles sign-in instead of the provider's account service.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub connector_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tools: Option<Vec<ExtensionsProviderToolDto>>,
    pub id: String,
    pub enabled: bool,
    pub running: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsBuiltInProvidersResult {
    #[ts(type = "number")]
    pub revision: u64,
    /// Whether this authenticated connection may change backend provider enablement.
    pub can_change_enablement: bool,
    pub providers: Vec<ExtensionsBuiltInProviderDto>,
    /// Live marketplace tools by exact installation, sharing the policy revision above.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub installed_tools: Option<std::collections::BTreeMap<String, Vec<ExtensionsProviderToolDto>>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsChanged {
    pub instance_id: String,
    #[ts(type = "number")]
    pub generation: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsUninstallModeDto {
    IfUnused,
    WhenUnused,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsUninstallParams {
    pub installation_id: String,
    pub mode: ExtensionsUninstallModeDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsAcquireCapabilityParams {
    pub capability: ExtensionsCapabilityRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsCapabilityLeaseDto {
    pub id: String,
    pub capability: ExtensionsCapabilityRefDto,
    pub installation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExtensionsActivationSpecDto {
    Skill(ExtensionsSkillActivationSpecDto),
    Mcp(ExtensionsMcpActivationSpecDto),
    Connector(ExtensionsConnectorActivationSpecDto),
    Theme(ExtensionsThemeActivationSpecDto),
    Language(ExtensionsLanguageActivationSpecDto),
    Localization(ExtensionsLocalizationActivationSpecDto),
    Cli(ExtensionsExecutableActivationSpecDto),
    Executable(ExtensionsExecutableActivationSpecDto),
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSkillActivationSpecDto {
    pub contract_version: String,
    pub resource: ExtensionsResourceRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsMcpActivationSpecDto {
    pub contract_version: String,
    pub transport: ExtensionsMcpTransportDto,
    pub network_hosts: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ExtensionsMcpTransportDto {
    Stdio {
        executable: ExtensionsResourceRefDto,
        args: Vec<String>,
    },
    StreamableHttp {
        url: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsConnectorActivationSpecDto {
    pub contract_version: String,
    pub authentication_provider: Option<String>,
    pub mcp: Option<ExtensionsCapabilityRefDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsThemeActivationSpecDto {
    pub contract_version: String,
    pub manifest: ExtensionsResourceRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsLanguageActivationSpecDto {
    pub contract_version: String,
    pub manifest: ExtensionsResourceRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsLocalizationActivationSpecDto {
    pub contract_version: String,
    pub catalog: ExtensionsResourceRefDto,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionsExecutableRuntimeDto {
    Direct,
    Node,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsExecutableActivationSpecDto {
    pub contract_version: String,
    pub runtime: ExtensionsExecutableRuntimeDto,
    pub entrypoint: ExtensionsResourceRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsAcquiredCapabilityDto {
    pub lease: ExtensionsCapabilityLeaseDto,
    pub spec: ExtensionsActivationSpecDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsReleaseCapabilityParams {
    pub lease_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsOpenResourceParams {
    pub lease_id: String,
    pub resource: ExtensionsResourceRefDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsResourceContentDto {
    pub media_type: String,
    pub data_base64: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionRegistryKindDto {
    Ash,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSourceDto {
    pub id: String,
    pub kind: ExtensionRegistryKindDto,
    pub enabled: bool,
    pub product_owned: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSourcesResult {
    #[ts(type = "number")]
    pub revision: u64,
    pub sources: Vec<ExtensionsSourceDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsAddSourceParams {
    pub source_id: String,
    pub metadata_base_url: String,
    pub targets_base_url: String,
    pub trusted_root_json: String,
    #[ts(type = "number")]
    pub expected_revision: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionsSetSourceEnabledParams {
    pub source_id: String,
    pub enabled: bool,
    #[ts(type = "number")]
    pub expected_revision: u64,
}
