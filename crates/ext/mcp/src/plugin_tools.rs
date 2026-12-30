//! Application ownership and decisions for discovered MCP tools.
//! A single immutable catalog is shared by discovery, the permission editor and dispatch.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Weak;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::BlockReason;
use ash_action_policy::ExecutionDecision;
use ash_config::McpServerId;
use ash_connectors::ConnectedTool;
use ash_connectors::ToolPermissionBinding;
use ash_core::ToolAuthorization;
use ash_core_plugins::BuiltInToolPermission;
use ash_protocol::ActionDigest;
use ash_protocol::ToolDefinition;
use core_api::CoreError;

use crate::composition::McpInvocationAuthority;
use crate::composition::McpToolService;
use crate::runtime::McpRuntimeOwner;

pub struct PluginTool {
    pub binding: ToolPermissionBinding,
    pub installation_id: Option<String>,
    pub definition: ToolDefinition,
    pub title: String,
    pub read_only: bool,
    pub(crate) server: McpServerId,
    pub(crate) service: Weak<McpToolService>,
    file_access: Option<ash_plugin::DirectoryAccess>,
    authority: McpInvocationAuthority,
}

impl PluginTool {
    pub(crate) fn collect(
        service: &Weak<McpToolService>,
        owner: &McpRuntimeOwner,
        authorities: &BTreeMap<McpServerId, McpInvocationAuthority>,
    ) -> BTreeMap<String, Self> {
        owner
            .definitions()
            .iter()
            .filter_map(|definition| {
                let binding = owner.resolve(&definition.name)?;
                let server = binding.remote().server();
                let authority = authorities.get(server)?;
                let fence = authority.runtime_fence.as_ref()?;
                let connector_digest = authority
                    .connector_fence
                    .as_ref()
                    .map(|connector| connector.definition_digest.as_str());
                let (app_id, policy, revision, installation_id) =
                    if let Some(owner) = fence.installed_tool_owner() {
                        // Keep marketplace approvals bound to the reviewed release and service,
                        // even for two servers sharing a connector or remote tool name.
                        let revision = ActionDigest::from_canonical_bytes(
                            serde_json::to_vec(&(
                                &owner.installation_id,
                                server.as_str(),
                                connector_digest,
                            ))
                            .expect("serializing installed tool source"),
                        )
                        .to_string();
                        (
                            owner.package_id.as_str(),
                            &owner.policy,
                            revision,
                            Some(owner.installation_id.clone()),
                        )
                    } else {
                        let owner = fence.built_in_connector()?;
                        (
                            owner.extension_id,
                            owner.policy,
                            connector_digest.unwrap_or(owner.revision).to_owned(),
                            None,
                        )
                    };
                let revision = match &authority.transport {
                    crate::composition::McpInvocationTransport::Executor {
                        environment,
                        incarnation,
                    } => ActionDigest::from_canonical_bytes(
                        serde_json::to_vec(&(revision, environment, incarnation))
                            .expect("executor tool identity"),
                    )
                    .to_string(),
                    _ => revision,
                };
                let title = binding.title().unwrap_or(binding.remote().remote_name());
                let file_access = if let Some(files) = authority.file_tools() {
                    // Never promote unexpected tools or forward a local snapshot to a remote executor.
                    if !matches!(
                        authority.transport,
                        crate::composition::McpInvocationTransport::Stdio { .. }
                    ) || authority.connector_fence.is_some()
                    {
                        return None;
                    }
                    Some(*files.get(binding.remote().remote_name())?)
                } else {
                    None
                };
                let read_only = file_access.map_or_else(
                    || binding.read_only_hint(),
                    |access| access == ash_plugin::DirectoryAccess::Read,
                );
                // Reconnecting an unchanged tool preserves its grant. A different endpoint,
                // schema, description or presentation requires a new decision.
                let digest = ActionDigest::from_canonical_bytes(
                    serde_json::to_vec(&(
                        revision,
                        binding.remote().remote_name(),
                        binding.definition_digest().as_str(),
                        title,
                        read_only,
                    ))
                    .expect("serializing plugin tool identity"),
                )
                .to_string();
                Some((
                    definition.name.to_string(),
                    Self {
                        binding: ToolPermissionBinding::new(app_id, digest, Arc::clone(policy)),
                        installation_id,
                        service: service.clone(),
                        file_access,
                        definition: definition.clone(),
                        title: title.to_owned(),
                        read_only,
                        server: server.clone(),
                        authority: authority.clone(),
                    },
                ))
            })
            .collect()
    }

    /// Names from the verified package for search only. They convey no invocation authority.
    pub fn search_label(&self) -> Option<&str> {
        self.authority
            .runtime_fence
            .as_ref()?
            .installed_tool_owner()?
            .search_label
            .as_deref()
    }

    pub fn file_access(&self) -> Option<ash_plugin::DirectoryAccess> {
        self.file_access
    }

    pub fn is_current(&self) -> bool {
        self.binding.enabled()
            && self
                .authority
                .runtime_fence
                .as_ref()
                .is_some_and(|fence| fence.authorizes())
            && self
                .authority
                .connector_fence
                .as_ref()
                .is_none_or(|connector| {
                    connector.authority.authorizes(
                        &connector.connector_id,
                        connector.connection_generation,
                        &connector.definition_digest,
                    )
                })
    }

    /// Check both the current installation and the live per-tool policy.
    pub fn is_enabled(&self) -> bool {
        self.permission() != BuiltInToolPermission::Deny
    }

    /// A refresh can replace the whole catalog during a long reader call. Its
    /// result belongs to the same installed tool only while both fences hold.
    pub fn same_enabled_file_tool(&self, current: &Self) -> bool {
        self.file_access.is_some()
            && self.file_access == current.file_access
            && self.installation_id.is_some()
            && self.installation_id == current.installation_id
            && self.server == current.server
            && self.definition.name == current.definition.name
            && self.binding.app_id == current.binding.app_id
            && self.binding.digest == current.binding.digest
            && self.is_enabled()
            && (std::ptr::eq(self, current) || current.is_enabled())
    }

    pub(crate) fn permission(&self) -> BuiltInToolPermission {
        if !self.is_current() {
            return BuiltInToolPermission::Deny;
        }
        self.binding.current(self.definition.name.as_str())
    }

    pub fn connected_tool(&self) -> Option<ConnectedTool<'_>> {
        self.is_current().then_some(ConnectedTool {
            app_id: &self.binding.app_id,
            definition: &self.definition,
            title: &self.title,
            read_only: self.read_only,
            digest: &self.binding.digest,
        })
    }

    pub(crate) fn decide(&self, request: &ActionReviewRequest) -> ExecutionDecision {
        if !self.is_current() {
            return ExecutionDecision::Block(BlockReason::DeterministicRule {
                source: None,
                reason: "plugin connection is no longer authorized".into(),
            });
        }
        self.binding.decide(self.definition.name.as_str(), request)
    }

    pub(crate) fn validate(&self, authorization: &ToolAuthorization) -> Result<(), CoreError> {
        let name = self.definition.name.as_str();
        let allowed = self.is_current()
            && match authorization {
                ToolAuthorization::ApprovedOnce(_) => {
                    self.binding.current(name) != BuiltInToolPermission::Deny
                }
                ToolAuthorization::UnsandboxedGrant { grant_id } => {
                    self.binding.allows_saved_grant(name, grant_id)
                }
                ToolAuthorization::Sandboxed(_)
                | ToolAuthorization::AutoReviewed(_)
                | ToolAuthorization::ExecPolicyGranted(_)
                | ToolAuthorization::PermissionBypassed(_) => false,
            };
        if !allowed {
            return Err(CoreError::Policy(
                "plugin tool requires a current grant".into(),
            ));
        }
        Ok(())
    }
}
