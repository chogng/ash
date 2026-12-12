//! Plugin ownership and decisions for tools discovered on a bundled connector.
//! A single immutable catalog is shared by discovery, the permission editor and dispatch.

use std::collections::BTreeMap;
use std::sync::Arc;

use ash_action_policy::{
    ActionReviewRequest, ApprovalRequest, BlockReason, ExecutionDecision, GrantId,
};
use ash_config::McpServerId;
use ash_core::ToolAuthorization;
use ash_core_plugins::{BuiltInToolPermission, EditorExtensionPolicy};
use ash_protocol::{ActionDigest, ToolDefinition};
use core_api::CoreError;

use crate::composition::{ConnectorInvocationFence, McpInvocationAuthority};
use crate::runtime::McpRuntimeOwner;

pub struct PluginTool {
    pub plugin_id: &'static str,
    pub definition: ToolDefinition,
    pub title: String,
    pub read_only: bool,
    pub digest: String,
    pub(crate) server: McpServerId,
    policy: Arc<EditorExtensionPolicy>,
    connector: Arc<ConnectorInvocationFence>,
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
                let connector = authority.connector_fence.as_ref()?;
                let plugin = authority.runtime_fence.as_ref()?.built_in_connector()?;
                let title = binding.title().unwrap_or(binding.remote().remote_name());
                let read_only = binding.read_only_hint();
                // Reconnecting an unchanged tool preserves its grant. A different endpoint,
                // schema, description or presentation requires a new decision.
                let digest = ActionDigest::from_canonical_bytes(
                    serde_json::to_vec(&(
                        connector.definition_digest.as_str(),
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
                        plugin_id: plugin.extension_id,
                        definition: definition.clone(),
                        title: title.to_owned(),
                        read_only,
                        digest,
                        server: server.clone(),
                        policy: plugin.policy.clone(),
                        connector: connector.clone(),
                    },
                ))
            })
            .collect()
    }

    pub fn is_current(&self) -> bool {
        self.policy.is_extension_enabled(self.plugin_id)
            && self.connector.authority.authorizes(
                &self.connector.connector_id,
                self.connector.connection_generation,
                &self.connector.definition_digest,
            )
    }

    pub(crate) fn permission(&self) -> BuiltInToolPermission {
        if !self.is_current() {
            return BuiltInToolPermission::Deny;
        }
        self.policy
            .tool_permission(self.plugin_id, self.definition.name.as_str(), &self.digest)
    }

    fn grant_id(&self) -> GrantId {
        GrantId::new(format!("plugin-tool:{}:{}", self.plugin_id, self.digest))
    }

    pub(crate) fn decide(&self, request: &ActionReviewRequest) -> ExecutionDecision {
        match self.permission() {
            BuiltInToolPermission::Deny => {
                ExecutionDecision::Block(BlockReason::DeterministicRule {
                    source: None,
                    reason: "tool disabled in plugin permissions".into(),
                })
            }
            BuiltInToolPermission::Allow => ExecutionDecision::RunUnsandboxed {
                grant_id: self.grant_id(),
            },
            BuiltInToolPermission::Ask => ExecutionDecision::AskUser(
                ApprovalRequest::new(
                    request.action().digest().clone(),
                    request.action().required_capabilities().clone(),
                    "plugin tool requires confirmation for each invocation",
                )
                .require_explicit_confirmation(),
            ),
        }
    }

    pub(crate) fn validate(&self, authorization: &ToolAuthorization) -> Result<(), CoreError> {
        let permission = self.permission();
        match authorization {
            ToolAuthorization::ApprovedOnce(_) if permission != BuiltInToolPermission::Deny => {
                Ok(())
            }
            ToolAuthorization::UnsandboxedGrant { grant_id }
                if permission == BuiltInToolPermission::Allow && grant_id == &self.grant_id() =>
            {
                Ok(())
            }
            _ => Err(CoreError::Policy(
                "plugin tool requires a current grant".into(),
            )),
        }
    }
}
