//! Application ownership and decisions for discovered MCP tools.
//! A single immutable catalog is shared by discovery, the permission editor and dispatch.

use std::collections::BTreeMap;
use std::sync::Arc;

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
use crate::runtime::McpRuntimeOwner;

pub struct PluginTool {
    pub binding: ToolPermissionBinding,
    pub definition: ToolDefinition,
    pub title: String,
    pub read_only: bool,
    pub(crate) server: McpServerId,
    authority: McpInvocationAuthority,
}

impl PluginTool {
    pub(crate) fn collect(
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
                let plugin = authority.runtime_fence.as_ref()?.built_in_connector()?;
                let title = binding.title().unwrap_or(binding.remote().remote_name());
                let read_only = binding.read_only_hint();
                // Reconnecting an unchanged tool preserves its grant. A different endpoint,
                // schema, description or presentation requires a new decision.
                let digest = ActionDigest::from_canonical_bytes(
                    serde_json::to_vec(&(
                        authority
                            .connector_fence
                            .as_ref()
                            .map_or(plugin.revision, |connector| {
                                connector.definition_digest.as_str()
                            }),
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
                        binding: ToolPermissionBinding::new(
                            plugin.extension_id,
                            digest,
                            Arc::clone(plugin.policy),
                        ),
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

    pub(crate) fn permission(&self) -> BuiltInToolPermission {
        if !self.is_current() {
            return BuiltInToolPermission::Deny;
        }
        self.binding.current(self.definition.name.as_str())
    }

    pub fn connected_tool(&self) -> Option<ConnectedTool<'_>> {
        self.is_current().then_some(ConnectedTool {
            app_id: self.binding.app_id,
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
