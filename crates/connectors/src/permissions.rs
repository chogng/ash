use crate::ConnectedTool;
use crate::RegisteredApp;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::BlockReason;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_core_plugins::BuiltInToolPermission;
use ash_core_plugins::EditorExtensionPolicy;
use ash_core_plugins::EditorExtensionPolicyError;
use std::collections::BTreeMap;
use std::sync::Arc;

/// The grant identity is frozen at discovery. The policy is read again during
/// review and dispatch so a revoked grant cannot survive a catalog refresh.
#[derive(Clone)]
pub struct ToolPermissionBinding {
    pub app_id: String,
    pub digest: String,
    policy: Arc<EditorExtensionPolicy>,
}

impl ToolPermissionBinding {
    pub fn new(app_id: &str, digest: String, policy: Arc<EditorExtensionPolicy>) -> Self {
        Self {
            app_id: app_id.to_owned(),
            digest,
            policy,
        }
    }

    pub fn enabled(&self) -> bool {
        self.policy.is_extension_enabled(&self.app_id)
    }

    pub fn current(&self, name: &str) -> BuiltInToolPermission {
        if self.enabled() {
            self.policy
                .tool_permission(&self.app_id, name, &self.digest)
        } else {
            BuiltInToolPermission::Deny
        }
    }

    fn grant_id(&self) -> GrantId {
        GrantId::new(format!("plugin-tool:{}:{}", self.app_id, self.digest))
    }

    pub fn allows_saved_grant(&self, name: &str, grant_id: &GrantId) -> bool {
        self.current(name) == BuiltInToolPermission::Allow && grant_id == &self.grant_id()
    }

    pub fn decide(&self, name: &str, request: &ActionReviewRequest) -> ExecutionDecision {
        match self.current(name) {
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
}

impl<R> RegisteredApp<R> {
    /// MCP discovery can change without changing the policy revision. Validate
    /// the whole batch against the current app before committing any rule.
    pub fn set_tool_permission<'a>(
        &self,
        policy: &EditorExtensionPolicy,
        connected: impl Iterator<Item = ConnectedTool<'a>>,
        requested: &BTreeMap<String, String>,
        permission: BuiltInToolPermission,
        expected_revision: u64,
    ) -> Result<u64, EditorExtensionPolicyError> {
        set_provider_permission(
            self.id(),
            policy,
            self.tools(policy, connected)
                .ok_or(EditorExtensionPolicyError::InvalidBinding)?,
            requested,
            permission,
            expected_revision,
        )
    }
}

/// Check the whole reviewed batch before changing any saved decision.
pub fn set_provider_permission(
    id: &str,
    policy: &EditorExtensionPolicy,
    tools: Vec<crate::ToolSummary>,
    requested: &BTreeMap<String, String>,
    permission: BuiltInToolPermission,
    expected_revision: u64,
) -> Result<u64, EditorExtensionPolicyError> {
    if requested.is_empty() {
        return Err(EditorExtensionPolicyError::InvalidBinding);
    }
    if requested.len() > tools.len() {
        return Err(EditorExtensionPolicyError::InvalidBinding);
    }
    let definitions = tools
        .into_iter()
        .map(|tool| (tool.name, tool.digest))
        .collect::<BTreeMap<_, _>>();
    for (name, expected) in requested {
        let digest = definitions
            .get(name)
            .ok_or(EditorExtensionPolicyError::InvalidBinding)?;
        if digest != expected {
            return Err(EditorExtensionPolicyError::RevisionConflict);
        }
    }
    policy.set_tool_permission(id, requested, permission, expected_revision)
}
